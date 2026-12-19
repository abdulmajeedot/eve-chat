import { HERE, ourAddress } from "@eve-chat/workbook/hosts";

/**
 * The workbook tools as both agents see them, and how they reach the workbook server. Eve uses them
 * from her own server (apps/agent), the browser agent from the chat page (apps/web).
 */
/** Where nginx serves the workbooks, beside Eve Chat on port 80 (nginx/eve-chat.conf). */
export const WORKBOOK_PATH = "/workbook";
export const WORKBOOK_URL = `${HERE}${WORKBOOK_PATH}`;

/** A workbook's own page, and the other way round. */
export const workbookPage = (id: string) => `${WORKBOOK_URL}/${id}`;
const WORKBOOK_IN = new RegExp(`${ourAddress("/workbook/")}(wb_[a-z0-9]{10})`);
export const workbookIn = (text: string) => WORKBOOK_IN.exec(text)?.[1];

/** Cells as you point at them in a message: @[Costs]Sheet1!A1:B2, written as Excel does. */
export const mention = (workbook: string, cells: string) => `@[${workbook}]${cells}`;
export const MENTION = /@\[[^\]\r\n]+\](?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!\$?[A-Z\d]+(?::\$?[A-Z\d]+)?(?![\p{L}\p{N}_])/gu;

/** What you have selected on a page: "Sheet1!A1:B2", "Sheet1!D:D" or "Sheet1!3:5". */
export function cellsName(sheet: string, [row, column, lastRow, lastColumn]: readonly number[]): string {
  const letters = (n: number): string => (n > 0 ? letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : "");
  const [left, right] = [letters(column!), letters(lastColumn!)];
  const range = row === 1 && lastRow === 1_048_576 ? `${left}:${right}` : column === 1 && lastColumn === 16_384 ? `${row}:${lastRow}` : row === lastRow && column === lastColumn ? `${left}${row}` : `${left}${row}:${right}${lastRow}`;
  return `${/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`}!${range}`;
}

export interface Answer {
  /** for the model */
  text: string;
  /** a few words for the chat */
  summary: string;
  /** the one it was about, so the chat can show it */
  workbook?: { id: string; name: string };
  /** the cells as values, when asked for with `values` */
  rows?: Cell[][];
}
export type Cell = string | number | boolean | null;

const string = { type: "string" };
const boolean = { type: "boolean" };
const integer = { type: "integer" };
const workbook = { type: "string", description: "The workbook's name or id." };
const range = { type: "string", description: "Such as Sheet1!A1:C10, 'My sheet'!D:F, Sheet1!3:5, or only a sheet's name for all of it." };
const color = { type: "string", description: "Like #1F6FEB." };

const tool = (description: string, properties: Record<string, object>, required: string[] = []) => ({
  description,
  inputSchema: { type: "object" as const, properties, required },
});

export const TOOLS = {
  list_workbooks: tool("List the user's workbooks (spreadsheets), newest first.", {}),
  create_workbook: tool("Make a new empty workbook. The user sees it beside the chat.", {
    name: string,
    sheets: { type: "array", items: string, description: "The sheets' names. Without it there is one, Sheet1." },
  }, ["name"]),
  inspect_workbook: tool("See what is in a workbook: its sheets with the cells in use and their first row, frozen panes, highlight rules and named ranges.", { workbook }, ["workbook"]),
  read_cells: tool("Read cells as a table. Cells with a formula show the formula and then its value in braces.", { workbook, range }, ["workbook", "range"]),
  write_cells: tool("Write a block of values and formulas, starting at one cell and replacing what is there. Use it once for a whole block, not once per cell.", {
    workbook,
    cell: { type: "string", description: "The block's top left cell, such as Sheet1!B2." },
    rows: {
      type: "array",
      items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } },
      description: 'Rows of cells. Formulas start with "=" and are in English with commas: =SUM(B2:B9). null leaves a cell as it is, "" empties it. Give numbers as numbers and codes such as "00123" as strings.',
    },
  }, ["workbook", "cell", "rows"]),
  copy_cells: tool("Copy cells to another place in the same or another workbook. Use this instead of reading and writing them again.", {
    workbook: { type: "string", description: "Where the cells are now: name or id." },
    range,
    to_workbook: { type: "string", description: "Leave it out for the same workbook." },
    to_cell: { type: "string", description: "The new top left cell, such as Prices!A1." },
    formulas: { type: "boolean", description: "Also copy formulas and formats, only within one workbook. Otherwise the values are copied." },
  }, ["workbook", "range", "to_cell"]),
  format_cells: tool("Change how cells look. Only what you give is changed.", {
    workbook,
    range,
    bold: boolean,
    italic: boolean,
    underline: boolean,
    strikethrough: boolean,
    font_size: integer,
    font_color: color,
    fill_color: color,
    number_format: { type: "string", description: "Such as #,##0.00 or 0% or yyyy-mm-dd or general." },
    align: { type: "string", enum: ["left", "center", "right", "general"] },
    vertical_align: { type: "string", enum: ["top", "center", "bottom"] },
    wrap_text: boolean,
    border: { type: "string", enum: ["All", "Inner", "Outer", "Top", "Right", "Bottom", "Left", "None"] },
    border_color: color,
    column_width: { type: "integer", description: "In pixels; a new column has about 90." },
    clear_format: { type: "boolean", description: "First remove all formatting." },
  }, ["workbook", "range"]),
  highlight_cells: tool("Colour cells by a rule that stays live (conditional formatting). clear removes the rules on exactly that range.", {
    workbook,
    range,
    rule: { type: "string", enum: ["equal", "not_equal", "greater", "less", "between", "contains", "formula", "duplicates", "unique", "blanks", "errors", "color_scale", "data_bar", "clear"] },
    value: { type: "string", description: 'What to compare with: a number, text or a cell such as $B$1. For "formula", one written for the top left cell, such as =$C2<>$D2.' },
    value2: { type: "string", description: "The upper end, for between." },
    fill_color: color,
    font_color: color,
    bold: boolean,
  }, ["workbook", "range", "rule"]),
  arrange_cells: tool("Sort rows or remove repeated rows in a block without formulas.", {
    workbook,
    range,
    action: { type: "string", enum: ["sort", "remove_duplicates"] },
    by: { type: "array", items: string, description: 'Column letters, the most important first, such as ["B", "A"]. For remove_duplicates, the columns that must match; all when left out.' },
    descending: boolean,
    header: { type: "boolean", description: "The first row is a header and stays (default true)." },
  }, ["workbook", "range", "action"]),
  change_sheet: tool("Change a workbook's sheets, rows and columns, or empty cells.", {
    workbook,
    action: {
      type: "string",
      enum: ["add_sheet", "rename_sheet", "duplicate_sheet", "delete_sheet", "move_sheet", "hide_sheet", "show_sheet", "insert_rows", "delete_rows", "insert_columns", "delete_columns", "freeze", "clear", "rename_workbook"],
    },
    sheet: { type: "string", description: "The sheet's name." },
    name: { type: "string", description: "The new name, for add, rename and duplicate." },
    range: { type: "string", description: "For insert and delete: the rows 3:5 or the columns B:C on `sheet`. For clear: a range." },
    position: { type: "integer", description: "For move_sheet: the new place, from 1." },
    rows: { type: "integer", description: "For freeze: how many rows on top stay; 0 for none." },
    columns: { type: "integer", description: "For freeze: how many columns on the left stay." },
  }, ["workbook", "action"]),
  undo_changes: tool("Undo everything you changed in a workbook for your latest request.", { workbook }, ["workbook"]),
};
export type ToolName = keyof typeof TOOLS;

/** For both agents. apps/agent/agent/instructions.md has a copy. */
export const INSTRUCTIONS = `You can make and edit the user's workbooks (spreadsheets) with the workbook tools. The user sees each change at once and can edit at the same time.
- When the user has a workbook open, a line with the request names it and what they have selected. "This sheet" or "the workbook" means that one. Otherwise find it with list_workbooks; make a new one only when that is what they want.
- The user can point at cells in a message: @[Costs]Sheet1!A1:B2 means the range Sheet1!A1:B2 in the workbook Costs. Work on exactly those cells.
- Look before you change: inspect_workbook, then read_cells for what you need.
- Calculate with formulas in the sheet, so the numbers stay live; don't work them out yourself. Formulas can use other sheets (=Prices!B2) but not other workbooks: bring that data in with copy_cells, on its own sheet.
- Make a new table readable: bold header, number formats, fitting column widths, frozen header row. Don't restyle what the user made.
- Workbooks have no charts, PivotTables, filters, dropdown lists, notes or sheet protection here. Say so when asked, and offer what is possible, such as a summary with SUMIFS.
- Don't repeat a whole table in your answer. Say briefly what you did and where.`;

/**
 * `run` names one request, so that all its changes can be undone together. Eve's server sends a
 * `token` that says whose workbooks these are; the page sends its sign-in cookie.
 */
export async function callWorkbook(tool: ToolName, args: object, who: { run: string; label: string }, signal?: AbortSignal, token?: string): Promise<Answer> {
  const res = await fetch(`${WORKBOOK_URL}/api/tools`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ tool, args, ...who }),
    signal: signal ?? null,
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new Error("The workbook server isn't running. Ask the user to stop Eve Chat and start it again (pnpm dev or pnpm start).");
  });
  const body = (await res.json()) as Answer | { error: string };
  if ("error" in body) throw new Error(body.error);
  return body;
}
