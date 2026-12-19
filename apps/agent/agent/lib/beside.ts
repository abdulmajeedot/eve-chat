import { sign } from "@eve-chat/workbook/account";
import { callDocuments, TOOLS as DOCUMENTS, type ToolName as DocumentTool } from "@eve-chat/documents/tools";
import { callDrawings, TOOLS as DRAWINGS, type ToolName as DrawingTool } from "@eve-chat/drawings/tools";
import { outside } from "@eve-chat/workbook/guard";
import { callWorkbook, TOOLS as WORKBOOKS, type ToolName as WorkbookTool } from "@eve-chat/workbook/tools";
import { defineTool, type ToolContext } from "eve/tools";
import { login, spaceOf } from "#lib/auth.ts";
import { sawOwn } from "#lib/outward.ts";

/** What goes with a call to one of the servers beside the chat: which request it is for, and whose things it may touch. */
function from(ctx: ToolContext) {
  const settings = login();
  const space = spaceOf(ctx.session.auth.current);
  // says whose they are, for this one call
  const token = settings && sign(settings, "agent", { space, account: "", username: "", name: "Eve", until: Date.now() / 1000 + 60 });
  return [{ run: `${ctx.session.id}/${ctx.session.turn.id}`, label: "Eve's changes" }, ctx.abortSignal, token] as const;
}
/** The chat gets the whole answer, with which one it was about; the model its text. */
const toModelOutput = (name: string) => (output: { text: string }) => ({ type: "text" as const, value: READS.test(name) ? outside("the user's files", output.text) : output.text });
/** Their answers have what is in the workbook or document; the others only say what was done. */
const READS = /^(?:read|inspect|list)_/;

/** One of the workbook tools; the work is done by the workbook server (apps/workbook). */
export const workbookTool = (name: WorkbookTool) =>
  defineTool({
    description: WORKBOOKS[name].description,
    inputSchema: WORKBOOKS[name].inputSchema as unknown as Record<string, string>, // plain JSON Schema
    execute: (input: object, ctx) => (sawOwn(), callWorkbook(name, input, ...from(ctx))),
    toModelOutput: toModelOutput(name),
  });

/** The same for the document tools (apps/documents). */
export const documentTool = (name: DocumentTool) =>
  defineTool({
    description: DOCUMENTS[name].description,
    inputSchema: DOCUMENTS[name].inputSchema as unknown as Record<string, string>,
    execute: (input: object, ctx) => (sawOwn(), callDocuments(name, input, ...from(ctx))),
    toModelOutput: toModelOutput(name),
  });

/** The same for the drawing comparisons (apps/drawings). */
export const comparisonTool = (name: DrawingTool) =>
  defineTool({
    description: DRAWINGS[name].description,
    inputSchema: DRAWINGS[name].inputSchema as unknown as Record<string, string>,
    execute: (input: object, ctx) => (sawOwn(), callDrawings(name, input, ...from(ctx))),
    toModelOutput: toModelOutput(name),
  });
