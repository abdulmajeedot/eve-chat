import { readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { cookie, LOCAL, type Login, loginFrom, type Session, SESSION_COOKIE, verify } from "../shared/account.ts";
import { Refused } from "./refused.ts";

// The agent's settings say whether people sign in. Read from the same file, so the two servers agree.
const SETTINGS = join(import.meta.dirname, "..", "..", "agent", ".env");
let read = { changed: -1, login: undefined as Login | undefined };

function login(): Login | undefined {
  const changed = statSync(SETTINGS, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (changed !== read.changed) read = { changed, login: loginFrom({ ...(changed ? parseEnv(readFileSync(SETTINGS, "utf8")) : {}), ...process.env }) };
  return read.login;
}

/** Whose workbooks a request is about: the signed-in person's, or with Eve's token those of who she works for. */
export function whoIs({ headers }: IncomingMessage): Pick<Session, "space" | "until"> {
  const settings = login();
  if (!settings) return { space: LOCAL, until: Infinity };
  const bearer = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
  const session = bearer ? verify(settings, "agent", bearer) : verify(settings, "session", cookie(headers.cookie, SESSION_COOKIE));
  if (!session) throw new Refused(401, "Sign in to Eve Chat first.");
  return session;
}
