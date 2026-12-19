/**
 * Who is signed in. The agent keeps that in cookies this page can't read (apps/agent/agent/channels/account.ts);
 * without accounts set up there, everything here belongs to "local".
 */
export interface User {
  /** what their chats, files and workbooks are kept under */
  space: string;
  username: string;
  name: string;
}
interface Account {
  /** "ended": signed in, but not any more; the page stays as it is until they are back */
  status: "loading" | "waiting" | "in" | "out" | "ended";
  user: User | undefined;
}
interface Answer {
  login: boolean;
  user?: User;
  until?: number;
}

let account: Account = { status: "loading", user: undefined };
const listeners = new Set<() => void>();
const set = (next: Account) => {
  account = next;
  for (const listener of listeners) listener();
};
export const accounts = {
  get: () => account,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** Names something kept in this browser, so that people who share it don't share that. */
export const mine = (name: string) => (account.user && account.user.space !== "local" ? `${name}-${account.user.space}` : name);

const PATH = "/eve/v1/account";
const tabs = new BroadcastChannel("eve-chat-account");
tabs.onmessage = ({ data }: MessageEvent<string | null>) => {
  const now = account.user?.space ?? null;
  if (data !== now && now !== null) location.reload(); // somebody else, or nobody
  else if (account.status !== "in") void look();
};

const signedIn = ({ user, until }: Answer) => {
  if (account.user && user && account.user.space !== user.space) return location.reload();
  if (account.status !== "in") {
    set({ status: "in", user });
    if (user) tabs.postMessage(user.space);
  }
  if (!until) return;
  clearTimeout(timer);
  timer = setTimeout(look, Math.max(5_000, (until - AHEAD) * 1000 - Date.now()));
};
/** Renewed this many seconds before it ends. */
const AHEAD = 300;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Asks who is signed in, and renews it when it is about to end. */
async function look(): Promise<void> {
  try {
    // one tab at a time: what renews a sign-in works once. navigator.locks is only there on https or
    // 127.0.0.1, not over http on a network address; there two tabs could renew at once, rarely.
    const oneAtATime = (run: () => Promise<void>) => (navigator.locks ? navigator.locks.request("eve-chat-account", run) : run());
    await oneAtATime(async () => {
      const me = await fetch(`${PATH}/me`, { cache: "no-store" });
      if (!me.ok) throw new Error();
      const now = (await me.json()) as Answer;
      if (!now.login) return signedIn(now);
      if (now.until && now.until - AHEAD > Date.now() / 1000) return signedIn(now);
      const renewed = await fetch(`${PATH}/renew`, { method: "POST" });
      if (renewed.ok) return signedIn((await renewed.json()) as Answer);
      if (renewed.status !== 401) throw new Error();
      set({ status: account.user ? "ended" : "out", user: account.user });
    });
    failures = 0;
  } catch {
    if (account.status === "loading") set({ status: "waiting", user: undefined });
    clearTimeout(timer);
    // 2 seconds, then longer, up to a minute; a hidden tab waits until it is shown again
    if (document.hidden) return void addEventListener("visibilitychange", () => void look(), { once: true });
    timer = setTimeout(look, Math.min(60_000, 2000 * 2 ** failures++));
  }
}
let failures = 0;
void look();
// a laptop that slept missed its timer; and the sign-in may have happened in another tab
addEventListener("focus", () => void look());

const inPanel = new URLSearchParams(location.search).has("panel");
/** The gateway's sign-in page can't be shown in a frame, and "ended" keeps what is on this page. */
export function signIn() {
  if (location.hostname === "localhost") return location.replace(location.href.replace("localhost", "127.0.0.1"));
  const there = `${PATH}/login?to=${encodeURIComponent(inPanel || account.status === "ended" ? "/" : location.pathname + location.search + location.hash)}`;
  if (inPanel || account.status === "ended") window.open(there, "_blank");
  else location.assign(there);
}

export async function signOut() {
  const res = await fetch(`${PATH}/logout`, { method: "POST" });
  if (!res.ok) return;
  const { to } = (await res.json()) as { to: string };
  tabs.postMessage(null);
  if (!inPanel) return location.assign(to);
  window.open(to, "_blank");
  location.reload();
}
