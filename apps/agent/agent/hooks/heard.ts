import { defineHook } from "eve/hooks";
import { heard } from "#lib/outward.ts";

/** Each message of yours, before the model reads it. */
export default defineHook({
  events: {
    "delivery.consumed"(event, ctx) {
      const { parts } = event.data;
      const asked = ctx.session.auth.current?.attributes;
      heard({
        texts: parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])),
        files: parts.some((p) => p.kind === "file"),
        // a workbook or document goes with it, or this session goes on with a chat it hasn't seen
        beside: asked?.beside !== undefined || asked?.from !== undefined,
      });
    },
  },
});
