import type { TurnObservation } from "eve/events";
import type { Picture } from "~/components/Composer";
import type { ChatFiles } from "~/components/ChatFiles";
import type { Message } from "~/components/Timeline";
import type { Queued } from "~/lib/queue";

/** Who answers: the eve agent on the server, or the pi agent that runs in this page. */
export type AgentKind = "eve" | "browser";

/** Eve Chat is in the extension's side panel, beside the page you work on. */
export const inPanel = new URLSearchParams(location.search).has("panel");

const BROWSER = "browser-";
export const newBrowserId = () => BROWSER + crypto.randomUUID();
export const kindOf = (chatId: string | null | undefined): AgentKind => (chatId?.startsWith(BROWSER) ? "browser" : "eve");

/** Something the agent needs from you before it goes on. */
export interface Ask {
  interactionId: string;
  request: { prompt: string; options?: readonly { id: string; label: string }[] };
  call?: { name: string; input?: unknown };
}
export type Answer = { interactionId: string; optionId: string } | { interactionId: string; text: string };

/** What the chat page needs from an agent, whichever one it is. */
export interface ChatAgent {
  status: "ready" | "busy" | "resuming";
  messages: readonly Message[];
  turns: readonly TurnObservation[];
  /** it sums up what was said so far, to make room */
  compacting: boolean;
  /** the agent has picked the message up, so it can be stopped */
  started: boolean;
  questions: readonly Ask[];
  ended: boolean;
  /** it no longer has this session; the chat goes on in a new one, from the gateway's copy */
  gone: boolean;
  error: string | undefined;
  /** what the agent made; an answer that names one offers it as a download */
  files?: ChatFiles;
  /** starts a reply, or steers the running one */
  send: (message: { text: string; pictures: Picture[]; model: string | null }) => void;
  answer: (answer: Answer) => void;
  stop: () => void;
  /** messages that were still waiting when this chat was left */
  waiting: () => Queued[];
  /** the page shows the chat, so it keeps the queue itself from now on */
  enter: () => void;
  /** `held`: it was paused, so it must not go out by itself */
  leave: (queue: Queued[], held: boolean, closing: boolean) => void;
  /** closing the page now would lose some of these */
  losesOnClose: (queue: Queued[], held: boolean) => boolean;
}

/** Browser chats that are working, also the ones you are not looking at. */
let working: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
export const runningChats = {
  get: () => working,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  set: (id: string, on: boolean) => {
    if (working.has(id) === on) return;
    const next = new Set(working);
    if (on) next.add(id);
    else next.delete(id);
    working = next;
    for (const listener of listeners) listener();
  },
};
