import { HERE } from "./hosts.ts";

/** How the pages beside the chat ask their own server, and where people sign in when there are accounts. */
export const EVE_CHAT = HERE;
/** This app's own path behind nginx, such as /workbook/. */
const BASE = import.meta.env.BASE_URL;

/** A sign-in lasts an hour. Eve Chat renews it; its answer can't be read from here, but its cookie counts. */
let renewing: Promise<unknown> | undefined;
let renewed = 0;
const renew = () => {
  if (!renewing && Date.now() - renewed < 5000) return Promise.resolve();
  return (renewing ??= fetch(`${EVE_CHAT}/eve/v1/account/renew`, { method: "POST", mode: "no-cors", credentials: "include" })
    .catch(() => {})
    .finally(() => {
      renewed = Date.now();
      renewing = undefined;
    }));
};

async function ask(path: string, init: RequestInit & { json?: unknown }): Promise<Response> {
  const { json, ...rest } = init;
  const once = () => fetch(`${BASE}api/${path}`, json === undefined ? rest : { ...rest, body: JSON.stringify(json), headers: { "content-type": "application/json" } });
  let res = await once();
  if (res.status === 401) {
    // the sign-in is for this address only
    if (location.hostname === "localhost") location.replace(location.href.replace("localhost", "127.0.0.1"));
    await renew();
    res = await once();
    if (res.status === 401) throw Object.assign(new Error("Sign in to Eve Chat first."), { signedOut: true });
  }
  if (res.ok) return res;
  const { error } = (await res.json().catch(() => ({}))) as { error?: string };
  throw Object.assign(new Error(error ?? res.statusText), { refused: true });
}

/** Asks the server; a refusal comes back as an Error with its words. */
export const api = async <T>(path: string, init: RequestInit & { json?: unknown } = {}) => (await (await ask(path, init)).json()) as T;
/** The same for a file. */
export const apiFile = async (path: string, init: RequestInit = {}) => (await ask(path, init)).blob();
