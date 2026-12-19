// Runs in the sandbox (agent/sandbox.ts), never on this machine.
import { outside } from "@eve-chat/workbook/guard";
import bash from "eve/tools/bash";

/**
 * Eve's own bash, but what it prints is marked as outside text: it works on pages it fetched and
 * files you uploaded, so its output can carry their words.
 */
export default {
  ...bash,
  toModelOutput: async (...args: Parameters<NonNullable<typeof bash.toModelOutput>>) => {
    const said = await bash.toModelOutput!(...args);
    return said.type === "text" ? { type: "text" as const, value: outside("the sandbox, whose files can hold text from web pages and uploads", said.value) } : said;
  },
} satisfies typeof bash;
