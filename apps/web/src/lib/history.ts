import { MARKER } from "@eve-chat/workbook/compact";
import { describeCall } from "~/browser/calls";
import type { Message, Part, ToolPart } from "~/components/Timeline";
import { type AgentKind, kindOf } from "~/lib/agent";
import { allMessages, chatAgent, chatMessages, inputOf, type Past, picturesOf, RequestFailed, type StoredMessage, textOf } from "~/lib/chats";
import { mark } from "~/lib/compacted";
import { unmarked } from "@eve-chat/workbook/guard";
import { storedAnswer } from "~/lib/panel";

/** The part of a chat that is open: one agent's session, and what came before it. */
export interface ChatPart {
  kind: AgentKind;
  /** null until its first message */
  session: string | null;
  /** the last stored message before it; null when the chat begins with it */
  after: string | null;
  past: Past[];
  before: StoredMessage[];
  /** `before` as the chat draws it */
  earlier: Message[];
  /** the part that was open when you picked the other agent, until a message is sent */
  back?: ChatPart | undefined;
}

export const newPart = (kind: AgentKind, session: string | null = null): ChatPart => ({ kind, session, after: null, past: [], before: [], earlier: [] });

export async function openPart(chat: string): Promise<ChatPart> {
  const agent = await chatAgent(chat).catch((e: unknown) => {
    // it has only just begun, or it isn't in the store at all; its agent knows
    if (e instanceof RequestFailed && e.status === 404) return undefined;
    throw e;
  });
  if (!agent) return newPart(kindOf(chat), chat);
  const before = await chatMessages(chat, agent.after);
  return { ...agent, before, earlier: await drawn(chat, before) };
}

const asked = (messages: readonly Message[]) => messages.filter((m) => m.role === "user").length;

/**
 * A new part, answered by `kind`, after everything in the store. The gateway writes a moment after
 * a reply ends, so this waits until `seen`, your messages on screen, and the last answer are there.
 */
export async function nextPart(chat: string, from: ChatPart, kind: AgentKind, seen: number, finished: boolean): Promise<ChatPart | undefined> {
  let before: StoredMessage[] = [];
  let earlier: Message[] = [];
  for (const until = Date.now() + (finished ? 4000 : 1500); ; ) {
    before = await chatMessages(chat).catch((e: unknown) => {
      if (e instanceof RequestFailed && e.status === 404) return [];
      throw e;
    });
    earlier = await drawn(chat, before);
    const last = before.at(-1);
    if ((asked(earlier) >= seen && last?.role === "assistant" && !last.tool_calls?.length) || Date.now() > until) break;
    await new Promise((done) => setTimeout(done, 250));
  }
  if (!before.length) return;
  const past = from.session ? [...from.past, { kind: from.kind, session: from.session, asked: asked(earlier) }].slice(-60) : from.past;
  return { kind, session: null, after: before.at(-1)!.id, past, before, earlier };
}

/** Where another agent took over, by the message it starts with, and whether the open part is such a place. */
export function handovers({ kind, past, earlier }: ChatPart): { at: Map<string, AgentKind>; now: AgentKind | undefined } {
  const at = new Map<string, AgentKind>();
  const questions = earlier.filter((m) => m.role === "user");
  past.forEach((part, i) => {
    const previous = past[i - 1];
    const first = previous && previous.kind !== part.kind ? questions[previous.asked] : undefined;
    if (first) at.set(first.id, part.kind);
  });
  const last = past.at(-1);
  return { at, now: last && last.kind !== kind ? kind : undefined };
}

/** The model only gets the summary of a long chat; you still see all of it. */
async function drawn(chat: string, before: StoredMessage[]): Promise<Message[]> {
  return drawStored(before.some(isMarker) ? whole(await allMessages(chat), before) : before);
}
const isMarker = (m: StoredMessage) => m.role === "user" && textOf(m.content) === MARKER;

const same = (a: StoredMessage, b: StoredMessage) => {
  if (a.role !== b.role) return false;
  if (a.role === "tool") return a.tool_call_id === b.tool_call_id;
  if (a.tool_calls?.length || b.tool_calls?.length) return a.tool_calls?.[0]?.id === b.tool_calls?.[0]?.id;
  return textOf(a.content).slice(0, 200) === textOf(b.content).slice(0, 200);
};

/**
 * After a summary the store has a new branch: the summary, the newest messages again, and what
 * follows. In front of it goes the branch from before, without the messages that are in both.
 */
export function whole(all: readonly StoredMessage[], branch: readonly StoredMessage[]): StoredMessage[] {
  const at = branch.findIndex(isMarker);
  if (at < 0) return [...branch];
  const marker = branch[at]!;
  // every summary of a chat can hang under the same first line, so only the summary itself has a time of its own
  const summary = branch[at + 1];
  if (!summary) return [...branch];
  const inBranch = new Set(branch.map((m) => m.id));
  const byId = new Map(all.map((m) => [m.id, m]));
  let leaf = all.findLast((m) => m.created_at < summary.created_at && !inBranch.has(m.id));
  const older: StoredMessage[] = [];
  for (; leaf && older.length < all.length; leaf = leaf.parent_id ? byId.get(leaf.parent_id) : undefined) older.unshift(leaf);
  const before = whole(all.filter((m) => m.created_at < summary.created_at), older).filter((m) => m.role !== "system");

  // what both have is at the end of the one and, with gaps, at the start of the other
  const after = branch.slice(at + 2).filter((m) => m.role !== "user" || textOf(m.content).trim() || picturesOf(m.content).length);
  let shared = after.length;
  for (; shared > 0; shared--) {
    let i = before.length - 1;
    if (i < 0 || !same(after[shared - 1]!, before[i]!)) continue;
    let k = shared - 1;
    for (; k >= 0 && i >= 0; i--) if (same(after[k]!, before[i]!)) k--;
    if (k < 0) break;
  }
  return [...before, marker, summary, ...after.slice(shared)];
}

/** The store's messages as the chat draws them. How long each answer took isn't in there. */
export function drawStored(messages: readonly StoredMessage[]): Message[] {
  const out: Message[] = [];
  let parts: Part[] | undefined;
  /** the next message is the summary itself */
  let summary = false;
  const calls = new Map<string, { parts: Part[]; at: number }>();
  const named = new Map<string, string>();
  for (const m of messages) {
    if (summary) {
      summary = false;
      out.push(mark(m.id));
      continue;
    }
    if (isMarker(m)) {
      parts = undefined;
      summary = true;
    } else if (m.role === "user") {
      const text = textOf(m.content);
      const pictures = picturesOf(m.content);
      if (!text.trim() && !pictures.length) continue; // what eve adds for one turn
      parts = undefined;
      out.push({
        id: m.id,
        role: "user",
        metadata: { status: "complete" },
        parts: [
          ...pictures.map((p): Part => ({ type: "file", mediaType: /^data:([^;]+)/.exec(p.src ?? "")?.[1] ?? "image/png", filename: p.name, url: p.src! })),
          ...(text.trim() ? [{ type: "text", id: m.id, text, state: "done" } satisfies Part] : []),
        ],
      });
    } else if (m.role === "assistant") {
      const text = typeof m.content === "string" ? m.content : textOf(m.content);
      if (!parts) out.push({ id: m.id, role: "assistant", metadata: { status: "complete" }, parts: (parts = []) });
      if (m.reasoning_content?.trim()) parts.push({ type: "reasoning", id: `r${m.id}`, text: m.reasoning_content, state: "done" });
      if (text.trim()) parts.push({ type: "text", id: m.id, text, state: "done" });
      for (const { id, function: f } of m.tool_calls ?? []) {
        const input = inputOf(f.arguments);
        calls.set(id, { parts, at: parts.length });
        parts.push({ type: "tool", kind: "tool", stepIndex: 0, callId: id, name: f.name, label: describeCall(f.name, input, {}), input, state: "failed", error: { code: "stopped", message: "Stopped" } });
      }
    } else if (m.role === "tool") {
      const call = calls.get(m.tool_call_id ?? "");
      if (!call) continue;
      const { stepIndex, kind, callId, name, label, input } = call.parts[call.at] as ToolPart;
      const text = typeof m.content === "string" ? m.content : textOf(m.content);
      const image = picturesOf(m.content)[0]?.src;
      const output = image ? { image } : (storedAnswer(name, input, text, named) ?? outputOf(unmarked(text)));
      call.parts[call.at] = { type: "tool", stepIndex, kind, callId, name, label, input, state: "completed", output } as ToolPart;
    }
  }
  return out.filter((m) => m.parts.length);
}

/** Eve's tools answer with objects, which the store has as JSON. */
function outputOf(text: string): unknown {
  if (!text.startsWith("{")) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
