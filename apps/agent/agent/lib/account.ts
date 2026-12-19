import { createHash, randomBytes } from "node:crypto";
import { cookie, isSpace, LOCAL, type Login, seal, type Session, SESSION_COOKIE, sign, unseal } from "@eve-chat/workbook/account";

/**
 * Signing in with the LLM gateway's accounts: OpenID Connect, code flow with PKCE. The page only ever
 * holds cookies it can't read: who is signed in (an hour), and what renews that (a month).
 */
export const HOME = "http://127.0.0.1";
export const PATH = "/eve/v1/account";
const CALLBACK = `${HOME}${PATH}/callback`;
const FLOW = "eve_chat_sign_in";
const RENEW = "eve_chat_renew";

interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  to: string;
}
interface Renew {
  refresh: string;
  idToken: string;
}
interface Tokens {
  id_token: string;
  refresh_token: string;
  expires_in: number;
}

const put = (name: string, value: string, seconds: number, path: string) => `${name}=${value}; Path=${path}; Max-Age=${seconds}; HttpOnly; SameSite=Lax`;
// one origin behind nginx, so the workbook, document and drawing servers get the first one too, as they must
const signedIn = (login: Login, session: Session, { id_token, refresh_token }: Tokens) => [
  put(SESSION_COOKIE, sign(login, "session", session), Math.floor(session.until - Date.now() / 1000), "/"),
  put(RENEW, seal(login, "renew", { refresh: refresh_token, idToken: id_token } satisfies Renew), 30 * 86_400, PATH),
];
export const signedOut = [put(SESSION_COOKIE, "", 0, "/"), put(RENEW, "", 0, PATH)];

const random = () => randomBytes(32).toString("base64url");
/** Only an address in this app. */
const inHere = (to: string | null) => {
  const url = URL.canParse(to ?? "", HOME) ? new URL(to ?? "", HOME) : new URL(HOME);
  return url.origin === HOME && !url.pathname.startsWith("/eve/") ? url.href : `${HOME}/`;
};

export function beginSignIn(login: Login, to: string | null): { location: string; cookies: string[] } {
  const flow: Flow = { state: random(), nonce: random(), verifier: random(), to: inHere(to) };
  const query = new URLSearchParams({
    response_type: "code",
    client_id: login.clientId,
    redirect_uri: CALLBACK,
    scope: "openid profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return { location: `${login.issuer}/oauth/authorize?${query}`, cookies: [put(FLOW, seal(login, "flow", flow), 900, PATH)] };
}

/** `status` is the gateway's; 502 when it doesn't answer. */
export class SignInFailed extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function post(login: Login, path: string, body: Record<string, string>): Promise<Response> {
  const credentials = `${encodeURIComponent(login.clientId)}:${encodeURIComponent(login.clientSecret)}`;
  try {
    return await fetch(`${login.issuer}/oauth/${path}`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(credentials).toString("base64")}` },
      body: new URLSearchParams(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new SignInFailed(`The LLM gateway at ${login.issuer} isn't answering.`, 502);
  }
}

async function tokens(login: Login, body: Record<string, string>): Promise<Tokens> {
  const res = await post(login, "token", body);
  const answer = (await res.json().catch(() => null)) as (Tokens & { error_description?: string }) | null;
  if (!res.ok || !answer?.id_token || !answer.refresh_token) throw new SignInFailed(answer?.error_description ?? `The LLM gateway refused (${res.status}).`, res.status >= 500 ? 502 : 400);
  return answer;
}

/**
 * Who an ID token is about. It came straight from the gateway's token endpoint, not through the
 * browser, so its signature adds nothing; what it says must still be for this app and this sign-in.
 */
function sessionFrom(login: Login, { id_token, expires_in }: Tokens, nonce?: string): Session {
  const claims = JSON.parse(Buffer.from(id_token.split(".")[1] ?? "", "base64url").toString()) as Record<string, unknown>;
  const now = Date.now() / 1000;
  if (claims.iss !== login.issuer || claims.aud !== login.clientId || (nonce && claims.nonce !== nonce) || typeof claims.exp !== "number" || claims.exp < now - 60)
    throw new SignInFailed("The LLM gateway's answer isn't for this sign-in.");
  const account = claims.sub;
  if (!isSpace(account) || account === LOCAL) throw new SignInFailed("The LLM gateway sent no account.");
  const username = String(claims.preferred_username ?? "");
  // the username alone isn't enough: with open sign-up somebody could take it
  const owner = login.owner !== undefined && username.toLowerCase() === login.owner && claims.role === "admin";
  return { space: owner ? LOCAL : account, account, username, name: String(claims.name ?? username).slice(0, 100), until: Math.floor(now + Math.min(expires_in || 3600, 3600)) };
}

export async function finishSignIn(login: Login, request: Request): Promise<{ location: string; cookies: string[] }> {
  const query = new URL(request.url).searchParams;
  const flow = unseal<Flow>(login, "flow", cookie(request.headers.get("cookie"), FLOW));
  // without this, a link could sign you in to somebody else's account
  if (!flow || query.get("state") !== flow.state) throw new SignInFailed("This sign-in is too old, or another one was started after it.");
  if (query.get("iss") !== login.issuer) throw new SignInFailed(`The answer came from ${query.get("iss")}, not from ${login.issuer}. Set EVE_LOGIN_ISSUER to the gateway's auth.public_url.`);
  if (query.has("error")) throw new SignInFailed(query.get("error_description") ?? "The LLM gateway refused.");
  const got = await tokens(login, { grant_type: "authorization_code", code: query.get("code") ?? "", redirect_uri: CALLBACK, code_verifier: flow.verifier });
  return { location: flow.to, cookies: [...signedIn(login, sessionFrom(login, got, flow.nonce), got), put(FLOW, "", 0, PATH)] };
}

/** A refresh token works once, so pages that ask at the same time share one answer. */
const renewing = new Map<string, Promise<{ session: Session; cookies: string[] }>>();
export async function renew(login: Login, request: Request): Promise<{ session: Session; cookies: string[] } | undefined> {
  const held = unseal<Renew>(login, "renew", cookie(request.headers.get("cookie"), RENEW));
  if (!held) return;
  let running = renewing.get(held.refresh);
  if (!running) {
    running = tokens(login, { grant_type: "refresh_token", refresh_token: held.refresh }).then((got) => {
      const session = sessionFrom(login, got);
      return { session, cookies: signedIn(login, session, got) };
    });
    renewing.set(held.refresh, running);
    const forget = () => void renewing.delete(held.refresh);
    running.then(() => setTimeout(forget, 60_000).unref(), forget);
  }
  return running;
}

/** Ends it here, and gives the address that ends it at the gateway. */
export async function signOut(login: Login, request: Request): Promise<string> {
  const held = unseal<Renew>(login, "renew", cookie(request.headers.get("cookie"), RENEW));
  if (!held) return `${HOME}/`;
  await post(login, "revoke", { token: held.refresh }).catch(() => {});
  return `${login.issuer}/oauth/logout?${new URLSearchParams({ client_id: login.clientId, id_token_hint: held.idToken, post_logout_redirect_uri: `${HOME}/` })}`;
}
