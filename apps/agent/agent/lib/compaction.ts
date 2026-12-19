import { clipped, COMPACT_AT, COMPACT_BY, kept, type Group, type Line, MARKER, perMessage, perResult, roomForRecent, standIn, summarize, TooLong } from "@eve-chat/workbook/compact";
import { CompactionOverflowError, type CompactionStrategy, type StoredHistoryMessage, withoutInjected } from "eve/experimental/compaction";

type Part = { type: string; text?: string; toolName?: string; input?: unknown; output?: unknown };
const partsOf = (m: StoredHistoryMessage): Part[] => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content as Part[]));

function outputText(output: unknown): string {
  const { type, value } = (output ?? {}) as { type?: string; value?: unknown };
  if (typeof value === "string") return value;
  if (type === "content" && Array.isArray(value)) return value.map((v: Part) => v.text ?? "(a file)").join("\n");
  return JSON.stringify(value ?? output ?? "");
}

export function linesOf(messages: readonly StoredHistoryMessage[]): Line[] {
  return messages.flatMap((m): Line[] => {
    if (m.role === "system") return [];
    const said = partsOf(m).flatMap((x) => {
      if (x.type === "text") return x.text ?? [];
      if (x.type === "tool-call") return `(used ${x.toolName}: ${clipped(JSON.stringify(x.input ?? {}), 4_000)})`;
      if (x.type === "tool-result") return `${x.toolName}: ${outputText(x.output)}`;
      return x.type === "image" || x.type === "file" ? "(a picture or file)" : [];
    });
    return said.length ? [{ who: m.role === "user" ? "User" : m.role === "assistant" ? "Agent" : "Tool", text: said.join("\n") }] : [];
  });
}

/** Tool results and giant messages that stay are shortened where they alone would fill the room. */
function shorter(messages: StoredHistoryMessage[], perResult: number, perMessage: number): StoredHistoryMessage[] {
  return messages.map((m) => {
    if (m.role === "tool")
      return {
        ...m,
        content: m.content.map((x) => {
          if (x.type !== "tool-result") return x;
          const text = outputText(x.output);
          return text.length > perResult || x.output.type === "content" ? { ...x, output: { type: "text" as const, value: clipped(text, perResult) } } : x;
        }),
      };
    if (m.role !== "user") return m;
    if (typeof m.content === "string") return { ...m, content: clipped(m.content, perMessage) };
    return { ...m, content: m.content.map((x) => (x.type === "text" ? { ...x, text: clipped(x.text, perMessage) } : x)) };
  });
}

/**
 * eve asks this before every model call, and again when the model said a request was too long. It
 * never fails the turn on its own: without a summary the chat goes on with the user's messages.
 */
export const compaction: CompactionStrategy = async (ctx) => {
  const window = ctx.model.contextWindowTokens ?? 100_000;
  if (!ctx.requested && !ctx.overflow && ctx.tokens < window * COMPACT_AT) return undefined;

  const at = ctx.history.findLastIndex((m) => m.role === "user" && m.kind === "context.compaction" && m.content === MARKER);
  const previous = at < 0 ? undefined : linesOf(ctx.history.slice(at + 1, at + 2))[0]?.text;
  const messages = withoutInjected(ctx.history) as StoredHistoryMessage[];

  const groups: Group[] = [];
  messages.forEach((m, i) => {
    const last = groups.at(-1);
    if (m.role === "tool" && last && !last.user) last.to = i + 1;
    else groups.push({ from: i, to: i + 1, user: m.role === "user" && m.kind === "user", tokens: 0 });
  });
  for (const g of groups) g.tokens = ctx.estimate(messages.slice(g.from, g.to));
  const room = roomForRecent(window, ctx.tokens, ctx.overflow);
  const { asked, recent } = kept(groups, room);
  const first = recent[0]?.from ?? messages.length;
  const older = messages.slice(0, first);
  const stay = [...(asked ? messages.slice(asked.from, asked.to) : []), ...messages.slice(first)];
  const results = stay.reduce((n, m) => n + (m.role === "tool" ? m.content.length : 0), 0);
  const fits = recent.reduce((n, g) => n + g.tokens, 0) <= room;
  const rest = shorter(stay, fits ? Infinity : perResult(room, results), perMessage(ctx.overflow ? Math.min(window, ctx.tokens) * 0.6 : window));

  const lines = linesOf(older);
  let summary: string;
  try {
    summary = await summarize({
      lines,
      previous,
      window,
      signal: ctx.abortSignal,
      ask: async (system, text) => {
        try {
          const answer = await ctx.call({ system, messages: [{ role: "user", kind: "context.compaction", content: text }] });
          return { text: answer.text, cut: answer.finishReason === "length" };
        } catch (e) {
          throw e instanceof CompactionOverflowError ? new TooLong() : e;
        }
      },
    });
  } catch (e) {
    if (ctx.abortSignal.aborted) throw e;
    console.warn("[compaction] no summary:", e instanceof Error ? e.message : e);
    if (!ctx.requested && !ctx.overflow && ctx.tokens < window * COMPACT_BY) return undefined;
    summary = standIn(lines, previous);
  }
  return [{ role: "user", kind: "context.compaction", content: MARKER }, { role: "assistant", content: summary }, ...rest];
};
