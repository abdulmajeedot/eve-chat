import { type BorderArea, columnNameFromNumber, columnNumberFromName, type CfRuleInput, type ClipboardData, type Dxf, quoteName, UserModel } from "@ironcalc/nodejs";
import type { Answer, Cell, ToolName } from "../shared/tools.ts";
import type { Book, Shelf } from "./books.ts";
import { REACHES_OUT } from "../shared/guard.ts";
import { cellName, parseRange, type Range, rangeName, sheetIndex, sheetNames, shifted, sizeOf, usedRange } from "./ranges.ts";

interface Args {
  workbook: string;
  range: string;
  cell: string;
  name: string;
  sheets?: string[];
  rows: Cell[][];
  /** the rows are data from a file or Windchill: nothing in them is a formula, and codes stay as they are */
  raw?: boolean;
  /** answer with the values instead of a table for the model */
  values?: boolean;
  [more: string]: unknown;
}

/** What the model gets to read at most; it can ask for another part. */
const SHOWN = 16_000;
const MOST = 400_000;
const limit = (cells: number) => {
  if (cells > MOST) throw new Error(`That is ${cells.toLocaleString("en")} cells. Use at most ${MOST.toLocaleString("en")} at once.`);
};
const needed = <T>(value: T | undefined | null, name: string): T => {
  if (value === undefined || value === null || value === "") throw new Error(`Give ${name}.`);
  return value;
};
const isFormula = (content: string) => content.startsWith("=");


/** What to type into a cell to get this value. IronCalc would turn 00123 and 12E5 into numbers. */
function typed(value: Cell, raw: boolean): string {
  if (value === null) return "";
  if (typeof value !== "string") return String(value);
  if (raw) {
    const plain = String(Number(value)) === value || /^\d{4}-\d\d-\d\d$/.test(value);
    // what IronCalc could take for a formula, a number, an amount or yes and no
    return !plain && /^\s*[-=+@#$€£¥'.\d]|^(true|false)$/i.test(value) ? `'${value}` : value;
  }
  if (/^[\s]*[=+@-]/.test(value) && REACHES_OUT.test(value)) throw new Error("That formula would fetch or send something when the file is opened elsewhere, so it can't be written.");
  const code = /^[+-]?0\d+$/.test(value) || /^\d{16,}$/.test(value) || /^\d+(\.\d+)?e[+-]?\d+$/i.test(value);
  return code ? `'${value}` : value;
}

function write(model: UserModel, sheet: number, row: number, column: number, rows: Cell[][], raw: boolean): Range {
  // a loop, not a spread: a very long list would overflow the stack before the limit could refuse it
  let width = 0;
  for (const r of rows) if (r.length > width) width = r.length;
  limit(rows.length * width);
  const text = rows
    .map((cells, r) =>
      Array.from({ length: width }, (_, c) => {
        const value = cells[c];
        const entry = value === null || value === undefined ? (raw ? "" : model.getCellContent(sheet, row + r, column + c)) : typed(value, raw);
        return `"${entry.replace(/"/g, '""')}"`;
      }).join("\t"),
    )
    .join("\n");
  const range = { sheet, row, column, lastRow: row + rows.length - 1, lastColumn: column + width - 1 };
  // pasting is the only way to write a block at once, and it goes where the cursor is
  model.setSelectedSheet(sheet);
  model.setSelectedCell(row, column);
  model.pasteCsvString(sheet, row, column, range.lastRow, range.lastColumn, text);
  return range;
}

/** With formulas and formats, within one workbook. */
function copyAll(model: UserModel, from: Range, at: Range): Range {
  const contents: string[][] = [];
  for (const [row, column] of cellsOf(from)) {
    if (column === from.column) contents.push([]);
    const content = model.getCellContent(from.sheet, row, column);
    contents.at(-1)!.push(isFormula(content) ? shifted(content, at.row - from.row, at.column - from.column) : content);
  }
  // in the Node package this pastes the formats but no contents, and its keys must be numbers
  model.setSelectedSheet(from.sheet);
  model.setSelectedCell(from.row, from.column);
  model.setSelectedRange(from.row, from.column, from.lastRow, from.lastColumn);
  const numbered = <T, U>(it: Record<string, T>, as: (value: T) => U) => new Map(Object.entries(it).map(([key, value]) => [Number(key), as(value)]));
  const data = numbered(model.copyToClipboard().data, (row) => numbered(row, (cell) => cell));
  model.setSelectedSheet(at.sheet);
  model.setSelectedCell(at.row, at.column);
  model.pasteFromClipboard(from.sheet, [from.row, from.column, from.lastRow, from.lastColumn], data as unknown as ClipboardData, false);
  return write(model, at.sheet, at.row, at.column, contents, false);
}

function* cellsOf(r: Range) {
  for (let row = r.row; row <= r.lastRow; row++) for (let column = r.column; column <= r.lastColumn; column++) yield [row, column] as const;
}

function values(model: UserModel, r: Range): Cell[][] {
  limit(sizeOf(r));
  // a formula's value with all its digits, not as its format shows it
  let exact: UserModel | undefined;
  const exactly = () => {
    if (!exact) {
      exact = UserModel.fromBytes(model.toBytes(), "en");
      exact.updateRangeStyle(r.sheet, r.row, r.column, r.lastRow, r.lastColumn, "num_fmt", "0.00000000000000E+00");
    }
    return exact;
  };
  const rows: Cell[][] = [];
  for (const [row, column] of cellsOf(r)) {
    if (column === r.column) rows.push([]);
    let content = model.getCellContent(r.sheet, row, column);
    const type = model.getCellType(r.sheet, row, column) as number;
    if (isFormula(content)) content = (type === 1 ? exactly() : model).getFormattedCellValue(r.sheet, row, column);
    // a date's content is its text, which is what people want to see
    const number = type === 1 ? Number(content) : Number.NaN;
    rows.at(-1)!.push(content === "" ? null : type === 4 ? content === "TRUE" : Number.isNaN(number) ? content.replace(/^'/, "") : number);
  }
  return rows;
}

function table(model: UserModel, r: Range): string {
  const head = ["", ...Array.from({ length: r.lastColumn - r.column + 1 }, (_, i) => columnNameFromNumber(r.column + i))].join("\t");
  const lines = [head];
  let size = head.length;
  for (let row = r.row; row <= r.lastRow; row++) {
    const cells: string[] = [];
    for (let column = r.column; column <= r.lastColumn; column++) {
      const content = model.getCellContent(r.sheet, row, column);
      const shown = content === "" ? "" : model.getFormattedCellValue(r.sheet, row, column);
      cells.push((isFormula(content) ? `${content} {${shown}}` : shown).replace(/[\t\n]/g, " "));
    }
    const line = `${row}\t${cells.join("\t")}`;
    size += line.length + 1;
    if (size > SHOWN && row > r.row) {
      lines.push(`…(rows ${row} to ${r.lastRow} left out. Read them with another range, or use formulas to work with all of them.)`);
      break;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/** Formulas that went wrong, so the agent can repair them. */
function problems(model: UserModel, r: Range): string {
  const bad: string[] = [];
  for (const [row, column] of cellsOf(r)) {
    if ((model.getCellType(r.sheet, row, column) as number) !== 16) continue;
    bad.push(`${cellName(row, column)} ${model.getFormattedCellValue(r.sheet, row, column)} from ${model.getCellContent(r.sheet, row, column)}`);
    if (bad.length === 8) break;
  }
  return bad.length ? ` These cells show an error: ${bad.join("; ")}.` : "";
}

function inspect(it: Book): string {
  const { model } = it;
  const sheets = model.getWorksheetsProperties().map((s, i) => {
    const used = usedRange(model, i);
    const first = used && table(model, { ...used, lastRow: used.row }).split("\n")[1]!.slice(0, 600);
    const [rows, columns] = [model.getFrozenRowsCount(i), model.getFrozenColumnsCount(i)];
    const rules = model.getConditionalFormattingList(i);
    return [
      `${quoteName(s.name)}${s.state === "visible" ? "" : " (hidden)"}: ${used ? `cells in use ${rangeName(model, used, false)}; first row: ${first}` : "empty"}`,
      rows || columns ? `  frozen: ${rows} rows, ${columns} columns` : "",
      rules.length ? `  highlight rules: ${rules.map((r) => `${r.cf_rule.type} on ${r.range}`).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  const names = model.getDefinedNameList().map((n) => `${n.name} = ${n.formula}`);
  return `${it.meta.name} (${it.meta.id})\n${sheets.join("\n")}${names.length ? `\nNamed ranges: ${names.join(", ")}` : ""}`;
}

/** The line that goes with a request: which workbook is open, and what is selected in it. */
export function summary(it: Book): string {
  const names = sheetNames(it.model);
  const sheet = it.view && names[it.view.sheet] !== undefined ? it.view.sheet : 0;
  const used = usedRange(it.model, sheet);
  const [row, column, lastRow, lastColumn] = it.view?.range ?? [1, 1, 1, 1];
  const selected = it.view ? `, selected ${rangeName(it.model, { sheet, row, column, lastRow, lastColumn }, false)}` : "";
  return `${it.meta.name} (${it.meta.id}), sheet ${quoteName(names[sheet]!)} ${used ? `with cells in use ${rangeName(it.model, used, false)}` : "(empty)"}${selected}. All sheets: ${names.join(", ")}`;
}

const STYLES = {
  bold: "font.b",
  italic: "font.i",
  underline: "font.u",
  strikethrough: "font.strike",
  font_size: "font.size",
  font_color: "font.color",
  fill_color: "fill.color",
  number_format: "num_fmt",
  align: "alignment.horizontal",
  vertical_align: "alignment.vertical",
  wrap_text: "alignment.wrap_text",
};

function format(model: UserModel, r: Range, args: Args) {
  const at = [r.sheet, r.row, r.column, r.lastRow, r.lastColumn] as const;
  if (args.clear_format) model.rangeClearFormatting(...at);
  for (const [name, path] of Object.entries(STYLES)) if (args[name] !== undefined) model.updateRangeStyle(...at, path, String(args[name]));
  if (args.border) model.setAreaWithBorder(...at, { item: { style: "thin", color: (args.border_color as string) ?? "#9E9E9E" }, type: args.border as BorderArea["type"] });
  if (args.column_width !== undefined) model.setColumnsWidth(r.sheet, r.column, r.lastColumn, Math.min(1000, Math.max(10, Number(args.column_width))));
}

/** In a formula a word needs quotes to be text; a number, a cell and a function don't. */
function operand(value: unknown, name: string): string {
  const text = String(needed(value, name)).replace(/^=/, "");
  const bare = /^".*"$/.test(text) || !Number.isNaN(Number(text)) || /^(TRUE|FALSE)$/i.test(text) || /^(?:(?:'[^']+'|\w+)!)?\$?[A-Z]{1,3}\$?\d+$/.test(text) || /^[A-Z.]+\(/.test(text);
  return bare ? text : `"${text.replace(/"/g, '""')}"`;
}

function ruleOf(args: Args): CfRuleInput {
  const font = { ...(args.font_color ? { color: String(args.font_color) } : {}), ...(args.bold === undefined ? {} : { b: Boolean(args.bold) }) };
  const plain = !Object.keys(font).length;
  const format: Dxf = { ...(plain ? {} : { font }), ...(args.fill_color || plain ? { fill: { color: String(args.fill_color ?? "#FFEB9C") } } : {}) };
  const base = { format, stop_if_true: false };
  const compare = { equal: "Equal", not_equal: "NotEqual", greater: "GreaterThan", less: "LessThan", between: "Between" } as const;
  const kind = String(args.rule);
  switch (kind) {
    case "equal":
    case "not_equal":
    case "greater":
    case "less":
    case "between":
      return { type: "CellIs", operator: compare[kind], formula: operand(args.value, "value"), formula2: kind === "between" ? operand(args.value2, "value2") : null, ...base };
    case "contains":
      return { type: "Text", operator: "Contains", value: String(needed(args.value, "value")), ...base };
    case "formula":
      return { type: "Formula", formula: String(needed(args.value, "value")).replace(/^=/, ""), ...base };
    case "duplicates":
      return { type: "DuplicateValues", ...base };
    case "unique":
      return { type: "UniqueValues", ...base };
    case "blanks":
      return { type: "Blanks", ...base };
    case "errors":
      return { type: "Errors", ...base };
    case "color_scale":
      return { type: "ColorScale", thresholds: [{ cfvo: "Min", color: "#F8696B" }, { cfvo: { Percentile: 50 }, color: "#FFEB84" }, { cfvo: "Max", color: "#63BE7B" }] };
    case "data_bar":
      return { type: "DataBar", min: "Min", max: "Max", positive_color: String(args.fill_color ?? "#638EC6"), negative_color: "#FF0000", is_gradient: true, show_value: true };
    default:
      throw new Error(`There is no rule "${kind}".`);
  }
}

function arrange(model: UserModel, r: Range, args: Args): string {
  const body = { ...r, row: r.row + (args.header === false ? 0 : 1) };
  if (body.row > body.lastRow) throw new Error("There are no rows under the header.");
  limit(sizeOf(body));
  const rows: string[][] = [];
  for (const [row, column] of cellsOf(body)) {
    if (column === body.column) rows.push([]);
    const content = model.getCellContent(body.sheet, row, column);
    if (isFormula(content)) throw new Error(`${cellName(row, column)} has a formula, and moving rows would break it. Arrange the cells it is made from, or copy the values to another sheet first.`);
    rows.at(-1)!.push(content);
  }
  const by = ((args.by as string[] | undefined) ?? []).map((name) => {
    const column = columnNumberFromName(String(name).trim().toUpperCase()) - body.column;
    if (column < 0 || column > body.lastColumn - body.column) throw new Error(`Column ${name} is outside the range.`);
    return column;
  });
  let out: string[][];
  if (args.action === "sort") {
    if (!by.length) throw new Error("Give by: the columns to sort by.");
    const turn = args.descending ? -1 : 1;
    const compare = (a: string, b: string) => {
      if (a === "" || b === "") return a === b ? 0 : a === "" ? 1 : -1; // empty ones always last
      const [x, y] = [Number(a), Number(b)];
      if (!Number.isNaN(x) && !Number.isNaN(y)) return (x - y) * turn;
      return a.replace(/^'/, "").localeCompare(b.replace(/^'/, ""), "en", { numeric: true, sensitivity: "base" }) * turn;
    };
    out = [...rows].sort((a, b) => by.map((c) => compare(a[c]!, b[c]!)).find(Boolean) ?? 0);
  } else {
    const seen = new Set<string>();
    out = rows.filter((row) => {
      const key = JSON.stringify((by.length ? by.map((c) => row[c]!) : row).map((v) => v.toLowerCase()));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const removed = rows.length - out.length;
  write(model, body.sheet, body.row, body.column, [...out, ...Array.from({ length: removed }, () => rows[0]!.map(() => ""))], false);
  return args.action === "sort" ? `Sorted ${rows.length} rows.` : `Removed ${removed} repeated rows, ${out.length} are left.`;
}

function changeSheet(it: Book, model: UserModel, args: Args): string {
  const sheet = () => sheetIndex(model, args.sheet as string | undefined);
  const lines = (kind: "rows" | "columns"): [number, number, number] => {
    const given = String(needed(args.range, "range"));
    const index = given.includes("!") ? parseRange(model, given).sheet : sheet();
    const r = parseRange(model, `${quoteName(sheetNames(model)[index]!)}!${given.replace(/^.*!/, "")}`);
    return kind === "rows" ? [index, r.row, r.lastRow - r.row + 1] : [index, r.column, r.lastColumn - r.column + 1];
  };
  const added = (make: () => void): string => {
    const before = new Set(model.getWorksheetsProperties().map((s) => s.sheet_id));
    make();
    const index = model.getWorksheetsProperties().findIndex((s) => !before.has(s.sheet_id));
    if (args.name) model.renameSheet(index, args.name);
    return sheetNames(model)[index]!;
  };
  switch (String(args.action)) {
    case "add_sheet":
      return `Added the sheet ${added(() => model.newSheet())}.`;
    case "duplicate_sheet": {
      const from = sheet();
      return `Copied it to the sheet ${added(() => model.duplicateSheet(from))}.`;
    }
    case "rename_sheet":
      model.renameSheet(sheet(), needed(args.name, "name"));
      return `Renamed the sheet to ${args.name}.`;
    case "delete_sheet":
      needed(args.sheet, "sheet");
      model.deleteSheet(sheet());
      return `Deleted the sheet ${args.sheet}.`;
    case "move_sheet":
      model.moveSheet(sheet(), Math.min(sheetNames(model).length, Math.max(1, Number(needed(args.position, "position")))) - 1);
      return `The sheets are now: ${sheetNames(model).join(", ")}.`;
    case "hide_sheet":
      model.hideSheet(sheet());
      return `Hid ${args.sheet}.`;
    case "show_sheet":
      model.unhideSheet(sheet());
      return `${args.sheet} shows again.`;
    case "insert_rows":
      model.insertRows(...lines("rows"));
      return `Inserted rows ${args.range}.`;
    case "delete_rows":
      model.deleteRows(...lines("rows"));
      return `Deleted rows ${args.range}.`;
    case "insert_columns":
      model.insertColumns(...lines("columns"));
      return `Inserted columns ${args.range}.`;
    case "delete_columns":
      model.deleteColumns(...lines("columns"));
      return `Deleted columns ${args.range}.`;
    case "freeze":
      if (args.rows === undefined && args.columns === undefined) throw new Error("Give rows or columns.");
      if (args.rows !== undefined) model.setFrozenRowsCount(sheet(), Number(args.rows));
      if (args.columns !== undefined) model.setFrozenColumnsCount(sheet(), Number(args.columns));
      return "Set the frozen panes.";
    case "clear": {
      const r = parseRange(model, needed(args.range, "range"));
      limit(sizeOf(r));
      model.rangeClearContents(r.sheet, r.row, r.column, r.lastRow, r.lastColumn);
      return `Emptied ${rangeName(model, r)}.`;
    }
    case "rename_workbook":
      it.rename(needed(args.name, "name"));
      return `The workbook is now called ${it.meta.name}.`;
    default:
      throw new Error(`There is no action "${args.action}".`);
  }
}

/** Said when the new one couldn't have the name that was asked for: else the agent goes on with that name, and changes the other one. */
const takenNote = (asked = "", given: string) =>
  / \d+$/.test(given) && given.replace(/ \d+$/, "") === asked.replace(/\s+/g, " ").trim().slice(0, 100) ? ` Another workbook is already called ${asked.trim()}, so this one is ${given}: use that name from now on.` : "";

export function run(shelf: Shelf, tool: ToolName, args: Args, who: { run: string; label: string }): Answer {
  const about = (it: Book, text: string, summary: string): Answer => ({ text, summary, workbook: { id: it.meta.id, name: it.meta.name } });
  if (tool === "list_workbooks") {
    const all = shelf.list();
    return {
      text: all.slice(0, 100).map((m) => `${m.name} (${m.id}), changed ${m.updated.slice(0, 16).replace("T", " ")} UTC`).join("\n") || "There are no workbooks yet.",
      summary: `Found ${all.length} workbook${all.length === 1 ? "" : "s"}`,
    };
  }
  if (tool === "create_workbook") {
    const it = shelf.create(needed(args.name, "name"), args.sheets);
    return about(it, `Made the workbook ${it.meta.name} (${it.meta.id}) with: ${sheetNames(it.model).join(", ")}.${takenNote(args.name, it.meta.name)}`, `Made ${it.meta.name}`);
  }

  const it = shelf.find(needed(args.workbook, "workbook"));
  const { name } = it.meta;
  const change = <T>(work: (model: UserModel) => T) => it.change(who.run, who.label, work);
  switch (tool) {
    case "inspect_workbook":
      return about(it, inspect(it), `Looked at ${name}`);
    case "read_cells": {
      const r = parseRange(it.model, needed(args.range, "range"));
      const label = rangeName(it.model, r);
      return args.values ? { ...about(it, label, `Read ${label}`), rows: values(it.model, r) } : about(it, `${label}\n${table(it.model, r)}`, `Read ${label}`);
    }
    case "write_cells": {
      const { rows } = args;
      if (!Array.isArray(rows) || !rows.every(Array.isArray) || !rows.some((r) => r.length)) throw new Error("rows must be a list of rows, each a list of cells.");
      return change((model) => {
        const at = parseRange(model, needed(args.cell, "cell"));
        const r = write(model, at.sheet, at.row, at.column, rows, args.raw === true);
        return about(it, `Wrote ${rangeName(model, r)}.${problems(model, r)}`, `Wrote ${rangeName(model, r)}`);
      });
    }
    case "copy_cells": {
      const to = args.to_workbook ? shelf.find(String(args.to_workbook)) : it;
      if (args.formulas && to !== it) throw new Error("Formulas can only be copied within one workbook. Leave formulas out to copy the values.");
      const from = parseRange(it.model, needed(args.range, "range"));
      limit(sizeOf(from));
      const rows = args.formulas ? undefined : values(it.model, from);
      return to.change(who.run, who.label, (model) => {
        const at = parseRange(model, needed(args.to_cell as string, "to_cell"));
        const r = rows ? write(model, at.sheet, at.row, at.column, rows, true) : copyAll(model, from, at);
        return about(to, `Copied ${sizeOf(from)} cells to ${rangeName(model, r)} in ${to.meta.name}.${problems(model, r)}`, `Copied cells to ${rangeName(model, r)}`);
      });
    }
    case "format_cells":
      return change((model) => {
        const r = parseRange(model, needed(args.range, "range"));
        limit(sizeOf(r));
        format(model, r, args);
        return about(it, `Formatted ${rangeName(model, r)}.`, `Formatted ${rangeName(model, r)}`);
      });
    case "highlight_cells":
      return change((model) => {
        const r = parseRange(model, needed(args.range, "range"));
        limit(sizeOf(r));
        const where = rangeName(model, r, false);
        if (args.rule === "clear") {
          const mine = model.getConditionalFormattingList(r.sheet).filter((c) => c.range.replace(/\$/g, "") === where);
          for (const { index } of [...mine].sort((a, b) => b.index - a.index)) model.deleteConditionalFormatting(r.sheet, index);
          return about(it, `Removed ${mine.length} rules.`, `Removed highlights from ${where}`);
        }
        model.addConditionalFormatting(r.sheet, where, ruleOf(args));
        return about(it, `Added the rule to ${rangeName(model, r)}.`, `Highlighted ${rangeName(model, r)}`);
      });
    case "arrange_cells":
      return change((model) => {
        const text = arrange(model, parseRange(model, needed(args.range, "range")), args);
        return about(it, text, text.replace(/\.$/, ""));
      });
    case "change_sheet":
      return change((model) => {
        const text = changeSheet(it, model, args);
        return about(it, text, text.replace(/\.$/, ""));
      });
    case "undo_changes":
      it.undoAgent();
      return about(it, "Undone. The workbook is as it was before those changes.", `Undid the changes in ${name}`);
    default:
      throw new Error(`There is no tool "${tool}".`);
  }
}
