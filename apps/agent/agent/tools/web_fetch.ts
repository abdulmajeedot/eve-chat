import { outside, siteOf } from "@eve-chat/workbook/guard";
import { defineTool } from "eve/tools";
import { webFetch } from "eve/tools/web_fetch";
import { mustAsk, sawSite } from "#lib/outward.ts";

export default defineTool({
  ...webFetch,
  approval: {
    request: ({ toolInput }) => (mustAsk(String((toolInput as { url?: unknown } | undefined)?.url ?? "")) ? "user-approval" : "not-applicable"),
    prompt: ({ input }) => `Open this page on ${siteOf((input as { url: string }).url) || "the web"}?`,
  },
  execute(input, ctx) {
    sawSite(input.url);
    return webFetch.execute(input, ctx);
  },
  toModelOutput: (output) => ({ type: "text" as const, value: outside(`the web page ${output.url}`, output.truncated ? `${output.content}\n[truncated]` : output.content) }),
});
