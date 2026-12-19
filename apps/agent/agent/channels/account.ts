import { defineChannel, GET, POST } from "eve/channels";
import { routeAuth } from "eve/channels/auth";
import { beginSignIn, finishSignIn, PATH, renew, SignInFailed, signedOut, signOut } from "#lib/account.ts";
import { fromHere, login, sessionOf } from "#lib/auth.ts";
import type { Login, Session } from "@eve-chat/workbook/account";

/** Signing in and out with the LLM gateway's accounts; lib/account.ts does the work. */
const answer = (body: BodyInit | null, status: number, headers: Record<string, string>, cookies: string[] = []) => {
  const res = new Response(body, { status, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer", ...headers } });
  for (const cookie of cookies) res.headers.append("set-cookie", cookie);
  return res;
};
const json = (value: unknown, status = 200, cookies?: string[]) => answer(JSON.stringify(value), status, { "content-type": "application/json" }, cookies);
const redirect = (location: string, cookies?: string[]) => answer(null, 302, { location }, cookies);

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const failed = (message: string) =>
  answer(
    `<!doctype html><meta charset="utf-8"><title>Eve Chat</title><body style="font:15px/1.6 system-ui;max-width:26rem;margin:15vh auto;padding:0 1rem;color-scheme:light dark"><h1 style="font-size:1.2rem">You aren't signed in</h1><p>${escaped(message)}</p><p><a href="${PATH}/login">Try again</a></p>`,
    400,
    { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  );

/** What the page may know. */
const shown = ({ space, username, name, until }: Session) => ({ login: true, user: { space, username, name }, until });

const route = (run: (request: Request, settings: Login) => Response | Promise<Response>, also: string[] = []) => async (request: Request) => {
  const auth = await routeAuth(request, [(r: Request) => fromHere(r, also)]);
  if (auth instanceof Response) return auth;
  const settings = login();
  return settings ? run(request, settings) : json({ login: false });
};

export default defineChannel({
  routes: [
    GET(`${PATH}/me`, route((request) => {
      const session = sessionOf(request);
      return json(session ? shown(session) : { login: true });
    })),
    GET(`${PATH}/login`, route((request, settings) => {
      const { location, cookies } = beginSignIn(settings, new URL(request.url).searchParams.get("to"));
      return redirect(location, cookies);
    })),
    GET(`${PATH}/callback`, route(async (request, settings) => {
      try {
        const { location, cookies } = await finishSignIn(settings, request);
        return redirect(location, cookies);
      } catch (error) {
        if (error instanceof SignInFailed) return failed(error.message);
        throw error;
      }
    })),
    // the pages beside the chat have no sign-in of their own, so they ask here too
    POST(`${PATH}/renew`, route(async (request, settings) => {
      try {
        const renewed = await renew(settings, request);
        return renewed ? json(shown(renewed.session), 200, renewed.cookies) : json({ error: "Sign in to Eve Chat first." }, 401);
      } catch (error) {
        if (!(error instanceof SignInFailed)) throw error;
        // a gateway that is down hasn't signed anybody out
        return error.status === 502 ? json({ error: error.message }, 502) : json({ error: error.message }, 401, signedOut);
      }
    })),
    POST(`${PATH}/logout`, route(async (request, settings) => {
      if (request.headers.get("origin") === null) return json({ error: "Only from the page" }, 403);
      return json({ to: await signOut(settings, request) }, 200, signedOut);
    })),
  ],
});
