import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Who is signed in, for the two servers of Eve Chat: the agent (apps/agent), which signs people in
 * through the LLM gateway, and the workbook server, which believes what the agent has signed.
 * Server side only.
 */

/** Whose things these are: an account's id, or "local" for this machine without accounts. */
export type Space = string;
export const LOCAL: Space = "local";
const ACCOUNT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** It becomes part of a path, so nothing else gets through. */
export const isSpace = (value: unknown): value is Space => typeof value === "string" && (value === LOCAL || ACCOUNT.test(value));

export interface Login {
  /** the gateway, as browsers reach it */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** the username of the admin who keeps what was made here before there were accounts */
  owner: string | undefined;
}

/** undefined: no accounts, and everything belongs to whoever uses this machine. */
export function loginFrom(env: Record<string, string | undefined>): Login | undefined {
  const clientId = env.EVE_LOGIN_CLIENT_ID?.trim();
  if (!clientId) return;
  const clientSecret = env.EVE_LOGIN_CLIENT_SECRET?.trim() ?? "";
  const issuer = (env.EVE_LOGIN_ISSUER?.trim() || env.LLM_GATEWAY_URL?.trim().replace(/\/v1\/?$/, "") || "").replace(/\/+$/, "");
  // half a setup must not turn into no login
  if (clientSecret.length < 16 || !issuer) throw new Error("EVE_LOGIN_CLIENT_ID is set, so EVE_LOGIN_CLIENT_SECRET (16 characters or more) and LLM_GATEWAY_URL or EVE_LOGIN_ISSUER must be too, in apps/agent/.env");
  return { issuer, clientId, clientSecret, owner: env.EVE_LOGIN_OWNER?.trim().toLowerCase() || undefined };
}

export const SESSION_COOKIE = "eve_chat_session";
export function cookie(header: string | null | undefined, name: string): string | undefined {
  for (const pair of header?.split(";") ?? []) {
    const at = pair.indexOf("=");
    if (pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
}

export interface Session {
  space: Space;
  /** the gateway's id of the account */
  account: string;
  username: string;
  name: string;
  /** when it ends, in seconds */
  until: number;
}
/** "session" is a person's cookie, "agent" is Eve working for them. One can't be used as the other. */
type Use = "session" | "agent";

const keyFor = (login: Login, use: string) => createHmac("sha256", login.clientSecret).update(`eve-chat ${use}`).digest();
const signature = (login: Login, use: Use, body: string) => createHmac("sha256", keyFor(login, use)).update(body).digest();

export function sign(login: Login, use: Use, session: Session): string {
  const body = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${body}.${signature(login, use, body).toString("base64url")}`;
}
export function verify(login: Login, use: Use, token: string | undefined): Session | undefined {
  const [body = "", given = "", more] = token?.split(".") ?? [];
  const wanted = signature(login, use, body);
  const got = Buffer.from(given, "base64url");
  if (more !== undefined || got.length !== wanted.length || !timingSafeEqual(got, wanted)) return;
  const session = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
  return isSpace(session.space) && session.until > Date.now() / 1000 ? session : undefined;
}

/** Hidden as well as signed: for what the browser keeps but must not read. `use` ties it to one purpose. */
export function seal(login: Login, use: string, value: unknown): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(login, `seal ${use}`), nonce);
  const text = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), text]).toString("base64url");
}
export function unseal<T>(login: Login, use: string, sealed: string | undefined): T | undefined {
  try {
    const bytes = Buffer.from(sealed ?? "", "base64url");
    const decipher = createDecipheriv("aes-256-gcm", keyFor(login, `seal ${use}`), bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()) as T;
  } catch {
    return; // made up, changed, or from before the secret changed
  }
}
