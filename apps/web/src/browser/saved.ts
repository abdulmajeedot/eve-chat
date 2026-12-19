import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TurnObservation } from "eve/events";
import type { Compacted } from "~/browser/compact";
import type { Grants } from "~/browser/gate";
import type { Files } from "~/browser/sandbox";
import { mine } from "~/lib/account";

/** A browser agent chat as this browser keeps it, so it can go on after a reload. */
export interface Saved {
  id: string;
  log: { turnId: string; message: AgentMessage }[];
  turns: TurnObservation[];
  skills: string[];
  tab: number | undefined;
  /** missing in chats from before the sandbox */
  files?: Files;
  /** missing in chats from before it was kept */
  grants?: Grants;
  /** missing until the chat gets long */
  compacted?: Compacted | undefined;
  /** the turns it was summed up in */
  summed?: string[];
}

const STORE = "chats";
let opening: Promise<IDBDatabase> | undefined;

const ended = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, failed) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });

function store(mode: IDBTransactionMode) {
  if (!opening) {
    const request = indexedDB.open(mine("eve-chat-browser-agent"), 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    opening = ended(request);
  }
  return opening.then((db) => db.transaction(STORE, mode).objectStore(STORE));
}

/** Storage can be blocked or full; then a chat only lasts as long as the page. */
export const load = (id: string): Promise<Saved | undefined> =>
  store("readonly").then(
    (s) => ended(s.get(id)),
    () => undefined,
  );
export const save = (chat: Saved) =>
  void store("readwrite")
    .then((s) => ended(s.put(chat)))
    .catch((e: unknown) => console.warn("This chat couldn't be saved in the browser", e));
