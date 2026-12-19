import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type Asked, clipped, COMPACT_AT, COMPACT_BY, type Group, kept, type Line, MARKER, perMessage, perResult, roomForRecent, standIn, summarize, tokensIn } from "@eve-chat/workbook/compact";

/** A chat that was summed up: the summary stands for the first `at` messages. */
export interface Compacted {
  at: number;
  /** how many messages there were then; the model's counts from before that no longer hold */
  seen: number;
  summary: string;
  /** what the user had asked last, when that is further back */
  asked: number | undefined;
  /** the most characters of a tool result from back then, and of a message */
  result: number | undefined;
  message: number;
}

const size = (m: AgentMessage) =>
  typeof m.content === "string" ? m.content.length : m.content.reduce((n, c) => n + (c.type === "image" ? 6_000 : JSON.stringify(c).length), 0);
const tokens = (messages: readonly AgentMessage[]) => tokensIn(messages.reduce((n, m) => n + size(m), 0));

function lineOf(m: AgentMessage): Line[] {
  if (m.role !== "user" && m.role !== "assistant" && m.role !== "toolResult") return [];
  const parts = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
  const said = parts.flatMap((c) => {
    if (c.type === "text") return c.text;
    if (c.type === "toolCall") return `(used ${c.name}: ${clipped(JSON.stringify(c.arguments), 4_000)})`;
    return c.type === "image" ? "(a picture)" : [];
  });
  const text = said.join("\n");
  return text.trim() ? [{ who: m.role === "user" ? "User" : m.role === "assistant" ? "Agent" : "Tool", text: m.role === "toolResult" ? `${m.toolName}: ${text}` : text }] : [];
}

const shorten = (m: AgentMessage, most: number): AgentMessage =>
  m.role !== "user" && m.role !== "toolResult"
    ? m
    : typeof m.content === "string"
      ? ({ ...m, content: clipped(m.content, most) } as AgentMessage)
      : ({ ...m, content: m.content.map((c) => (c.type === "text" ? { ...c, text: clipped(c.text, most) } : c)) } as AgentMessage);

const NONE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** The messages as the model gets them. pi's own, such as its instructions, always stay. */
export function applied(all: readonly AgentMessage[], done: Compacted | undefined): AgentMessage[] {
  const own = all.filter((m) => m.role === "system");
  const said = all.filter((m) => m.role !== "system");
  if (!done || done.at > said.length) return [...all];
  const short = (m: AgentMessage) => (m.role === "toolResult" ? (done.result === undefined ? m : shorten(m, done.result)) : shorten(m, done.message));
  const reply: AssistantMessage = { role: "assistant", content: [{ type: "text", text: done.summary }], api: "openai-completions", provider: "earlier", model: "earlier", usage: NONE, stopReason: "stop", timestamp: 0 };
  return [
    ...own,
    { role: "user", content: [{ type: "text", text: MARKER }], timestamp: 0 },
    reply,
    ...(done.asked === undefined ? [] : [short(said[done.asked]!)]),
    ...said.slice(done.at, done.seen).map(short),
    ...said.slice(done.seen),
  ];
}

/** What the next request takes: the model's own count where there is one, and a guess for what came since. */
function used(all: readonly AgentMessage[], done: Compacted | undefined, fixed: number): { tokens: number; scale: number } {
  const said = all.filter((m) => m.role !== "system");
  const last = said.findLastIndex((m, i) => i >= (done?.seen ?? 0) && m.role === "assistant" && m.usage.input + m.usage.cacheRead > 0);
  const now = applied(all, done);
  if (last < 0) return { tokens: fixed + tokens(now), scale: 1 };
  const { usage } = said[last] as AssistantMessage;
  const counted = usage.input + usage.cacheRead + usage.cacheWrite;
  const since = said.slice(last);
  const guess = fixed + tokens(now) - tokens(since);
  const scale = Math.min(4, Math.max(0.5, counted / Math.max(1, guess)));
  return { tokens: counted + tokens(since) * scale, scale };
}

/** The new state of the chat, or undefined while it fits. `tooLong`: the model has just refused it. */
export async function compact(p: {
  all: readonly AgentMessage[];
  done: Compacted | undefined;
  window: number;
  /** instructions and tools, in characters */
  fixed: number;
  tooLong: boolean;
  onStart: () => void;
  ask: (system: string, text: string) => Promise<Asked>;
  signal: AbortSignal | undefined;
}): Promise<Compacted | undefined> {
  const { all, done, window } = p;
  const now = used(all, done, tokensIn(p.fixed));
  if (!p.tooLong && now.tokens < window * COMPACT_AT) return;
  p.onStart();
  const said = all.filter((m) => m.role !== "system");
  const groups: Group[] = [];
  said.forEach((m, i) => {
    if (i < (done?.at ?? 0)) return;
    const last = groups.at(-1);
    if (m.role === "toolResult" && last && !last.user) last.to = i + 1;
    else groups.push({ from: i, to: i + 1, user: m.role === "user", tokens: 0 });
  });
  for (const g of groups) g.tokens = tokens(said.slice(g.from, g.to)) * now.scale;
  const room = roomForRecent(window, now.tokens, p.tooLong);
  const { asked, recent } = kept(groups, room);
  const at = recent[0]?.from ?? said.length;
  const stay = said.slice(at);
  const fits = recent.reduce((n, g) => n + g.tokens, 0) <= room;
  const lines = [...(done?.asked === undefined ? [] : lineOf(said[done.asked]!)), ...said.slice(done?.at ?? 0, at).flatMap(lineOf)];
  let summary: string;
  try {
    summary = await summarize({ lines, previous: done?.summary, window, ask: p.ask, signal: p.signal });
  } catch (e) {
    if (p.signal?.aborted) throw e;
    console.warn("The chat couldn't be summed up", e);
    if (!p.tooLong && now.tokens < window * COMPACT_BY) return;
    summary = standIn(lines, done?.summary);
  }
  return {
    at,
    seen: said.length,
    summary,
    // it may have stayed from the time before
    asked: asked?.from ?? (stay.some((m) => m.role === "user") ? undefined : done?.asked),
    result: fits ? undefined : perResult(room, stay.filter((m) => m.role === "toolResult").length),
    message: perMessage(p.tooLong ? Math.min(window, now.tokens) * 0.6 : window),
  };
}
