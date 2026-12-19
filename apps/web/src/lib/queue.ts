import type { Picture } from "~/components/Composer";
import { keepSent } from "~/lib/pictures";

/**
 * Messages written while the agent works. eve has a queue of its own, but a message in it can't be
 * changed, removed or sent early, so they wait here until their turn comes.
 */
export interface Queued {
  id: string;
  text: string;
  pictures: Picture[];
  /** the model picked when it was written */
  model: string | null;
}

export const MODEL_HEADER = "x-eve-chat-model";
/** `<chat>/<message>`: the chat a session goes on with, and the last message before it. See the agent's lib/history.ts. */
export const FROM_HEADER = "x-eve-chat-from";

/** What eve takes as a message. */
export const messageOf = ({ text, pictures }: Pick<Queued, "text" | "pictures">) =>
  pictures.length ? [...(text ? [{ type: "text" as const, text }] : []), ...pictures.map((x) => ({ type: "file" as const, ...x }))] : text;

/** Queues that were paused when their chat was left, by session. They wait there until it is opened again. */
export const paused = new Map<string, Queued[]>();

/** Queues eve took over, by session, to show until it sends them. `after` counts your messages before them. */
export const taken = new Map<string, { queue: Queued[]; after: number }>();

/** eve joins waiting messages into one turn anyway, and one request can't arrive out of order. */
const handOverBody = (queue: Queued[]) =>
  JSON.stringify({
    message: messageOf({
      text: queue.flatMap((q) => (q.text ? [q.text] : [])).join("\n\n"),
      pictures: queue.flatMap((q) => q.pictures),
    }),
    turnPolicy: "queue",
  });

/** Browsers finish at most 64 KB of requests for a page that is closing. */
export const tooBigToLeave = (queue: Queued[]) => new Blob([handOverBody(queue)]).size > 60_000;

/**
 * Gives the queue to eve's own, which sends it after this reply even if nobody is watching. If eve
 * can't take it, the queue waits paused again, so it is there to send when the chat is opened.
 */
export function handOver(sessionId: string, queue: Queued[], closing: boolean, from: Record<string, string>) {
  const model = queue[0]!.model;
  for (const q of queue) q.pictures.forEach(keepSent);
  const failed = () => {
    if (taken.get(sessionId)?.queue === queue) taken.delete(sessionId);
    paused.set(sessionId, [...queue, ...(paused.get(sessionId) ?? [])]);
  };
  fetch(`/eve/v1/session/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...from, ...(model && { [MODEL_HEADER]: model }) },
    body: handOverBody(queue),
    keepalive: closing,
  }).then((res) => res.ok || failed(), failed);
}
