import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import { inputOf, type StoredMessage, withoutAttached } from "~/lib/chats";

/** For the model only; the agent server has the same words for Eve (lib/history.ts). */
export const NOTE =
  "This chat began before you joined it: its first messages were answered by another agent or in an earlier session. Go on from there as if you had answered them. " +
  "Tools, files and tabs used there may not be available to you; use only the tools you have now.";

function partsOf(content: unknown): (TextContent | ImageContent)[] {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  return parts.flatMap((part): (TextContent | ImageContent)[] => {
    if (typeof part?.text === "string") return withoutAttached(part.text).trim() ? [{ type: "text", text: withoutAttached(part.text) }] : [];
    const [, mimeType, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(String(part?.image_url?.url ?? "")) ?? [];
    return mimeType && data ? [{ type: "image", mimeType, data }] : [];
  });
}

/** What was said in a chat before this agent came in, as pi's messages. pi adds results that are missing. */
export function earlierFor(messages: readonly StoredMessage[]): AgentMessage[] {
  const tools = new Map<string, string>();
  return messages.flatMap((m): AgentMessage[] => {
    const timestamp = Date.parse(m.created_at);
    const content = partsOf(m.content);
    if (m.role === "user") return content.length ? [{ role: "user", timestamp, content }] : [];
    if (m.role === "tool") {
      const toolName = tools.get(m.tool_call_id ?? "");
      return toolName ? [{ role: "toolResult", toolCallId: m.tool_call_id!, toolName, content, isError: false, timestamp }] : [];
    }
    if (m.role !== "assistant") return [];
    const calls = m.tool_calls ?? [];
    for (const c of calls) tools.set(c.id, c.function.name);
    const texts = content.filter((c) => c.type === "text");
    if (!texts.length && !calls.length) return [];
    const reply: AssistantMessage = {
      role: "assistant",
      content: [...texts, ...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.function.name, arguments: inputOf(c.function.arguments) as ToolCall["arguments"] }))],
      api: "openai-completions",
      provider: "earlier",
      model: "earlier",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: calls.length ? "toolUse" : "stop",
      timestamp,
    };
    return [reply];
  });
}
