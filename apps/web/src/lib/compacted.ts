import type { Message } from "~/components/Timeline";

/** Where a chat was summed up, drawn as a line between its messages. */
export const mark = (id: string): Message => ({ id: `compacted-${id}`, role: "assistant", parts: [{ type: "data", kind: "compacted", value: true }] }) as unknown as Message;
export const isMark = (message: Message | undefined) => message?.id.startsWith("compacted-") ?? false;

/** Puts the line above what the agent answered in each of these turns. */
export function marked(messages: readonly Message[], turns: ReadonlySet<string>): readonly Message[] {
  if (!turns.size) return messages;
  const out: Message[] = [];
  const left = new Set(turns);
  for (const m of messages) {
    const turn = m.metadata?.turnId;
    if (m.role === "assistant" && turn && left.delete(turn)) out.push(mark(turn));
    out.push(m);
  }
  // nothing was answered yet
  for (const turn of left) if (messages.at(-1)?.metadata?.turnId === turn) out.push(mark(turn));
  return out;
}
