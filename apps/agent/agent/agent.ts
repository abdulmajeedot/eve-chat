import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { spaceOf } from "#lib/auth.ts";
import { compaction } from "#lib/compaction.ts";
import { gatewayModel } from "#lib/gateway.ts";
import { fromOf, historyOf } from "#lib/history.ts";
import { contextOf, modelOrDefault } from "#lib/models.ts";

export default defineAgent({
  // Only the tools in agent/tools/; bash runs in the sandbox set up in agent/sandbox.ts.
  defaultTools: false,
  experimental: { compaction },
  // Built before each model call: the model is the person's choice, and the thread is this session's,
  // or the chat's that it goes on with.
  model: defineDynamic(async (ctx) => {
    const asked = ctx.session.auth.current?.attributes;
    const space = spaceOf(ctx.session.auth.current);
    const model = modelOrDefault(asked?.model);
    const from = fromOf(asked?.from);
    const before = from && (await historyOf(space, from, model));
    return {
      model: gatewayModel(model, space, from?.chat ?? ctx.session.id, before),
      // not in eve's model catalog, so eve has to be told when to compact
      modelContextWindowTokens: contextOf(model) - (before?.tokens ?? 0),
      // forceReasoning: the SDK doesn't know this model thinks. store: the gateway keeps the chat.
      ...(model.thinks && {
        modelOptions: { providerOptions: { openai: { forceReasoning: true, reasoningSummary: "auto", store: false } } },
      }),
    };
  }),
});
