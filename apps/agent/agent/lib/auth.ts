import { ORIGINS as OUR_ORIGINS } from "@eve-chat/workbook/hosts";
import { cookie, isSpace, LOCAL, loginFrom, SESSION_COOKIE, type Session, type Space, verify } from "@eve-chat/workbook/account";
import { type AuthFn, ForbiddenError, localDev, UnauthenticatedError } from "eve/channels/auth";
import { FROM_HEADER } from "#lib/history.ts";
import { MODEL_HEADER, modelOrDefault } from "#lib/models.ts";

/** The message comes with a note about the workbook or document that is open beside the chat. */
const BESIDE_HEADER = "x-eve-chat-beside";

/** Undefined: no accounts. Set up in apps/agent/.env. */
export const login = () => loginFrom(process.env);

const local = localDev();
/** localDev() takes pages of any port on this machine. Only nginx on port 80 is ours (@eve-chat/workbook/hosts). */
const ORIGINS = new Set(OUR_ORIGINS);

/** This machine only: no other devices, no other websites, and no other local page. */
export async function fromHere(request: Request, also: string[] = []) {
  const origin = request.headers.get("origin");
  if (origin && !also.includes(origin) && !ORIGINS.has(origin)) throw new ForbiddenError({ message: "Only Eve Chat's own page may use this." });
  return local(request);
}

export const sessionOf = (request: Request): Session | undefined => {
  const settings = login();
  return settings && verify(settings, "session", cookie(request.headers.get("cookie"), SESSION_COOKIE));
};

/**
 * Who sends a request. Without accounts that is whoever uses this machine. With them it is the person
 * signed in through the LLM gateway, and eve lets only the one who began a session into it.
 * The chosen model, and the chat that this session goes on with, travel along, where agent.ts reads them.
 */
export const localUser: AuthFn<Request> = async (request) => {
  const auth = await fromHere(request);
  if (!auth) return auth;
  const model = modelOrDefault(request.headers.get(MODEL_HEADER)).id;
  const from = request.headers.get(FROM_HEADER);
  const asked = { model, ...(from && { from }), ...(request.headers.has(BESIDE_HEADER) && { beside: "yes" }) };
  const settings = login();
  if (!settings) return { ...auth, attributes: { ...auth.attributes, ...asked, space: LOCAL } };
  const session = sessionOf(request);
  if (!session) throw new UnauthenticatedError({ message: "Sign in to Eve Chat first." });
  // not localDev()'s own answer, because eve lets that one into everybody's sessions
  return {
    attributes: { ...asked, space: session.space },
    authenticator: "llm-gateway",
    issuer: settings.issuer,
    principalId: `llm-gateway:${session.account}`,
    principalType: "user",
    subject: session.account,
  };
};

/** Whose chats, files and workbooks a request or a running turn may touch. */
export function spaceOf(auth: { attributes: Readonly<Record<string, unknown>> } | null | undefined): Space {
  const space = auth?.attributes.space;
  if (isSpace(space)) return space;
  if (!login()) return LOCAL;
  throw new UnauthenticatedError({ message: "Sign in to Eve Chat first." });
}
