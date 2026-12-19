import { generateText, type LanguageModelMiddleware } from "ai";
import type { Space } from "@eve-chat/workbook/account";
import { clipped, type Group, isStandIn, isSummaryRequest, kept, type Line, MARKER, perMessage, perResult, roomForRecent, summarize, tokensIn, TooLong } from "@eve-chat/workbook/compact";
import { chatStore, gatewayModel } from "#lib/gateway.ts";
import { contextOf } from "#lib/models.ts";

/**
 * A chat is one conversation in the gateway's store, and Eve and the Browser agent take turns in it.
 * When Eve joins a chat that has already begun, this session has none of it, so each request names
 * the chat and its last message before Eve came in, and everything up to there goes to the model
 * first. It is sent under the chat's own thread id, so the store keeps one conversation.
 */
export const FROM_HEADER = "x-eve-chat-from";
export const CHAT_ID = /^(?:browser-[0-9a-f-]{36}|session_[0-9A-Za-z]{10,64})$/;
export const MESSAGE_ID = /^[0-9a-f-]{36}$/;

export interface From {
  chat: string;
  /** the id of the last message before this session */
  after: string;
}
export function fromOf(value: unknown): From | undefined {
  const [chat = "", after = "", more] = typeof value === "string" ? value.split("/") : [];
  return more === undefined && CHAT_ID.test(chat) && MESSAGE_ID.test(after) ? { chat, after } : undefined;
}

type Prompt = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"]["prompt"];
type PromptMessage = Prompt[number];
type UserPart = Extract<PromptMessage, { role: "user" }>["content"][number];

interface Stored {
  role: string;
  content: unknown;
  tool_calls: { id: string; function: { name: string; arguments: string } }[] | null;
  tool_call_id: string | null;
}

/** For the model only; the web app has the same words for the Browser agent (lib/history.ts). */
const NOTE =
  "This chat began before you joined it: the messages up to now were answered by another agent or in an earlier session. Go on from there as if you had answered them. " +
  "Tools, files and tabs used there may not be available to you; use only the tools you have now.";

/** What eve adds about an attached file. The file was in a sandbox that this session doesn't have. */
const ATTACHED = /\s*Attached file:? \/workspace\/\.eve\/attachments\/.*$/s;

function userParts(content: unknown, images: boolean): UserPart[] {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as { text?: unknown; image_url?: { url?: unknown } }[]) : [];
  return parts.flatMap((part): UserPart[] => {
    if ("text" in part && typeof part.text === "string") {
      const text = part.text.replace(ATTACHED, "");
      return text.trim() ? [{ type: "text", text }] : [];
    }
    const [, mediaType, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(String((part as { image_url?: { url?: unknown } }).image_url?.url ?? "")) ?? [];
    if (!mediaType || !data) return [];
    return images ? [{ type: "file", mediaType, data: { type: "data", data } }] : [{ type: "text", text: "(a picture)" }];
  });
}

const textIn = (content: unknown) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (typeof part?.text === "string" ? part.text : "(a picture)")).join("\n") : "";

function inputOf(json: string): unknown {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return {}; // the reply was stopped halfway through the call
  }
}

/** The store's messages in the AI SDK's form. Every call gets a result, or the provider refuses the request. */
function toPrompt(messages: Stored[], images: boolean): PromptMessage[] {
  const out: PromptMessage[] = [];
  const results = new Map(messages.flatMap((m) => (m.role === "tool" && m.tool_call_id ? [[m.tool_call_id, textIn(m.content)] as const] : [])));
  for (const m of messages) {
    if (m.role === "user") {
      const content = userParts(m.content, images);
      if (content.length) out.push({ role: "user", content });
    } else if (m.role === "assistant") {
      const text = textIn(m.content);
      const calls = m.tool_calls ?? [];
      if (text.trim() || calls.length)
        out.push({
          role: "assistant",
          content: [
            ...(text.trim() ? [{ type: "text" as const, text }] : []),
            ...calls.map((c) => ({ type: "tool-call" as const, toolCallId: c.id, toolName: c.function.name, input: inputOf(c.function.arguments) })),
          ],
        });
      if (calls.length)
        out.push({
          role: "tool",
          content: calls.map((c) => ({
            type: "tool-result" as const,
            toolCallId: c.id,
            toolName: c.function.name,
            output: { type: "text" as const, value: results.get(c.id) || "(no result)" },
          })),
        });
    }
  }
  return out;
}

/** About four characters to a token; a picture counts as much as a few pages. */
const sizeOf = (message: PromptMessage): number =>
  typeof message.content === "string" ? message.content.length : message.content.reduce((n, part) => n + (part.type === "file" ? 6_000 : JSON.stringify(part).length), 0);

/** When it can't be summed up. Leaves most of the model's room to this session: old tool results go first, then the oldest messages. */
function fitted(prompt: PromptMessage[], limit: number): PromptMessage[] {
  let over = prompt.reduce((n, m) => n + sizeOf(m), 0) - limit;
  if (over <= 0) return prompt;
  const shorter = prompt.map((m): PromptMessage => {
    const size = sizeOf(m);
    if (over <= 0 || m.role !== "tool" || size < 600) return m;
    const less: PromptMessage = {
      ...m,
      content: m.content.map((part) => (part.type === "tool-result" ? { ...part, output: { type: "text", value: "(An older result, left out to save room.)" } } : part)),
    };
    over -= size - sizeOf(less);
    return less;
  });
  let first = 0;
  // a request can't begin with the result of a call it doesn't have
  while (first < shorter.length - 1 && (over > 0 || shorter[first]!.role !== "user")) over -= sizeOf(shorter[first++]!);
  return shorter.slice(first);
}

export interface History {
  prompt: PromptMessage[];
  tokens: number;
}

/** What came before never changes, and every model call needs it again. */
const known = new Map<string, Promise<History>>();

export function historyOf(space: Space, { chat, after }: From, model: { id: string; images: boolean; contextTokens: number; thinks: boolean }): Promise<History> {
  const window = contextOf(model);
  const key = `${space}/${chat}/${after}/${model.id}/${window}`;
  const had = known.get(key);
  if (had) return had;
  const loading = (async (): Promise<History> => {
    const found = await chatStore(space, chat, `/messages?leaf=${after}`);
    if (!found.ok) throw new Error(`The first part of this chat couldn't be read from the LLM gateway (${found.status}).`);
    const { messages } = (await found.json()) as { messages: Stored[] };
    let prompt = toPrompt(messages, model.images);
    if (tokensOf(prompt) > window * 0.4) prompt = await summed(prompt, window, gatewayModel(model, space, chat)).catch((e: unknown) => {
      console.warn("[history] no summary:", e instanceof Error ? e.message : e);
      return fitted(prompt, window * 1.2);
    });
    return { prompt, tokens: tokensOf(prompt) };
  })();
  known.set(key, loading);
  if (known.size > 30) known.delete(known.keys().next().value!);
  loading.catch(() => known.delete(key));
  return loading;
}

const sizesOf = (prompt: readonly PromptMessage[]) => prompt.reduce((n, m) => n + sizeOf(m), 0);
const tokensOf = (prompt: readonly PromptMessage[]) => tokensIn(sizesOf(prompt));

/** A part that would fill the context on its own goes to the agent as a summary and its newest messages. */
async function summed(prompt: PromptMessage[], window: number, model: Parameters<typeof generateText>[0]["model"]): Promise<PromptMessage[]> {
  const groups: Group[] = [];
  prompt.forEach((m, i) => {
    const last = groups.at(-1);
    if (m.role === "tool" && last && !last.user) last.to = i + 1;
    else groups.push({ from: i, to: i + 1, user: m.role === "user", tokens: 0 });
  });
  for (const g of groups) g.tokens = tokensOf(prompt.slice(g.from, g.to));
  const room = roomForRecent(window, 0, false);
  const { asked, recent } = kept(groups, room);
  const first = recent[0]?.from ?? prompt.length;
  const stay = [...(asked ? prompt.slice(asked.from, asked.to) : []), ...prompt.slice(first)];
  const results = stay.reduce((n, m) => n + (m.role === "tool" ? m.content.length : 0), 0);
  const summary = await summarize({
    lines: prompt.slice(0, first).flatMap(lineOf),
    window,
    ask: async (system, text) => {
      try {
        const answer = await generateText({ model, system, prompt: text, reasoning: "none", maxRetries: 2, abortSignal: AbortSignal.timeout(300_000) });
        return { text: answer.text, cut: answer.finishReason === "length" };
      } catch (e) {
        throw /context_length_exceeded|context window/.test(`${e instanceof Error ? e.message : ""} ${(e as { responseBody?: string })?.responseBody ?? ""}`) ? new TooLong() : e;
      }
    },
  });
  const short = stay.map((m): PromptMessage => {
    if (m.role === "user") return { ...m, content: m.content.map((x) => (x.type === "text" ? { ...x, text: clipped(x.text, perMessage(window)) } : x)) };
    if (m.role !== "tool") return m;
    return { ...m, content: m.content.map((x) => (x.type === "tool-result" ? { ...x, output: { type: "text", value: clipped(resultOf(x), perResult(room, results)) } } : x)) };
  });
  return [{ role: "user", content: [{ type: "text", text: MARKER }] }, { role: "assistant", content: [{ type: "text", text: summary }] }, ...short];
}

type ToolPart = Extract<PromptMessage, { role: "tool" }>["content"][number];
const resultOf = (part: ToolPart) => (part.type === "tool-result" && part.output.type === "text" ? part.output.value : "");
function lineOf(m: PromptMessage): Line[] {
  if (m.role === "system") return [];
  const said = m.content.map((x) => {
    if (x.type === "text") return x.text;
    if (x.type === "tool-call") return `(used ${x.toolName}: ${clipped(JSON.stringify(x.input ?? {}), 4_000)})`;
    if (x.type === "tool-result") return `${x.toolName}: ${resultOf(x)}`;
    return x.type === "file" ? "(a picture)" : "";
  });
  return [{ who: m.role === "user" ? "User" : m.role === "assistant" ? "Agent" : "Tool", text: said.join("\n") }];
}

const textIs = (m: PromptMessage | undefined, role: "user" | "assistant") =>
  m?.role === role ? m.content.map((x) => (x.type === "text" ? x.text : "")).join("") : undefined;

/** Whether this session was summed up since, so that the summary has the first part too. */
function coversIt(prompt: Prompt): boolean {
  const [system] = prompt;
  if (system?.role === "system" && isSummaryRequest(system.content)) return textIs(prompt.at(-1), "user")?.startsWith("<summary-so-far>") ?? false;
  const at = prompt.findIndex((m) => textIs(m, "user") === MARKER);
  return at >= 0 && !isStandIn(textIs(prompt[at + 1], "assistant") ?? "");
}

/** Puts the first part of the chat between the instructions and this session's own messages. */
export const continued = ({ prompt: before }: History): LanguageModelMiddleware => ({
  transformParams: async ({ params }) => {
    if (coversIt(params.prompt)) return params;
    const at = params.prompt.findIndex((m) => m.role !== "system");
    const start = at < 0 ? params.prompt.length : at;
    return { ...params, prompt: [...params.prompt.slice(0, start), { role: "system", content: NOTE }, ...before, ...params.prompt.slice(start)] };
  },
  // eve doesn't know about the first part, and its count decides when to sum up: it gets only its own share
  wrapStream: async ({ doStream, params }) => {
    const { stream, ...rest } = await doStream();
    const at = params.prompt.findIndex((m) => m.role === "system" && m.content === NOTE);
    if (at < 0) return { stream, ...rest };
    const share = 1 - sizesOf(before) / sizesOf(params.prompt);
    const own = (n: number | undefined) => n && Math.ceil(n * share);
    const count = new TransformStream({
      transform(part, out) {
        if (part.type !== "finish") return out.enqueue(part);
        const { total, noCache, cacheRead, cacheWrite } = part.usage.inputTokens;
        out.enqueue({ ...part, usage: { ...part.usage, inputTokens: { total: own(total), noCache: own(noCache), cacheRead: own(cacheRead), cacheWrite: own(cacheWrite) } } });
      },
    } satisfies Transformer<StreamPart, StreamPart>);
    return { stream: stream.pipeThrough(count), ...rest };
  },
});
type StreamResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer T> ? T : never;
