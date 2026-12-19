import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Get the current date and time, optionally in a given IANA time zone.",
  inputSchema: z.object({
    timeZone: z.string().optional().describe("IANA time zone such as Asia/Kolkata. Defaults to the server's."),
  }),
  async execute({ timeZone }) {
    const now = new Date();
    const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      iso: now.toISOString(),
      timeZone: zone,
      local: now.toLocaleString("en-GB", { timeZone: zone, dateStyle: "full", timeStyle: "long" }),
    };
  },
});
