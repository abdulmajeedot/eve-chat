import { columnNameFromNumber, columnNumberFromName, quoteName, type UserModel } from "@ironcalc/nodejs";

export interface Range {
  sheet: number;
  row: number;
  column: number;
  lastRow: number;
  lastColumn: number;
}

const LAST_ROW = 1_048_576;
const LAST_COLUMN = 16_384;

export const sheetNames = (model: UserModel) => model.getWorksheetsProperties().map((s) => s.name);

export function sheetIndex(model: UserModel, name: string | undefined): number {
  const names = sheetNames(model);
  if (name === undefined) {
    if (names.length === 1) return 0;
    throw new Error(`Say which sheet, such as ${quoteName(names[0]!)}!A1. The sheets are: ${names.join(", ")}.`);
  }
  const index = names.findIndex((n) => n.toLowerCase() === name.trim().toLowerCase());
  if (index < 0) throw new Error(`There is no sheet "${name}". The sheets are: ${names.join(", ")}.`);
  return index;
}

/** The cells in use, or null for an empty sheet. */
export function usedRange(model: UserModel, sheet: number): Range | null {
  const [row, lastRow, column, lastColumn] = model.getSheetDimensions(sheet);
  if (row === lastRow && column === lastColumn && model.getCellContent(sheet, row, column) === "") return null;
  return { sheet, row, column, lastRow, lastColumn };
}

/**
 * "B2", "A1:C10", "D:F" or "3:5", with "Sheet2!" or "'My sheet'!" before it. A sheet's name alone is
 * all of its cells. Whole columns and rows end where the data ends.
 */
export function parseRange(model: UserModel, text: string): Range {
  const trimmed = text.trim().replace(/^@?\[[^\]]*\](?=.)/, ""); // the workbook's name in front, as in a message
  const named = /^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/.exec(trimmed);
  const cells = (named ? named[3]! : trimmed).trim();
  const match = /^\$?([A-Z]{1,3})?\$?(\d{1,7})?(?::\$?([A-Z]{1,3})?\$?(\d{1,7})?)?$/i.exec(cells);
  if (!named && !match?.[2] && sheetNames(model).some((n) => n.toLowerCase() === trimmed.toLowerCase())) {
    const sheet = sheetIndex(model, trimmed);
    return usedRange(model, sheet) ?? { sheet, row: 1, column: 1, lastRow: 1, lastColumn: 1 };
  }
  const sheet = sheetIndex(model, named ? (named[1]?.replace(/''/g, "'") ?? named[2]) : undefined);
  const bad = () => new Error(`"${text}" is not a range. Use a form like A1, Sheet2!A1:C10, D:F or 3:5.`);
  if (!match) throw bad();
  const [, c1, r1, c2, r2] = match;
  const colon = cells.includes(":");
  const col = (name: string) => columnNumberFromName(name.toUpperCase());
  const used = usedRange(model, sheet);
  let out: Range;
  if (c1 && r1 && !colon) out = { sheet, row: +r1, column: col(c1), lastRow: +r1, lastColumn: col(c1) };
  else if (c1 && r1 && c2 && r2) out = { sheet, row: +r1, column: col(c1), lastRow: +r2, lastColumn: col(c2) };
  else if (colon && c1 && c2 && !r1 && !r2) out = { sheet, row: 1, column: col(c1), lastRow: used?.lastRow ?? 1, lastColumn: col(c2) };
  else if (colon && r1 && r2 && !c1 && !c2) out = { sheet, row: +r1, column: 1, lastRow: +r2, lastColumn: used?.lastColumn ?? 1 };
  else throw bad();
  if (out.row > out.lastRow) [out.row, out.lastRow] = [out.lastRow, out.row];
  if (out.column > out.lastColumn) [out.column, out.lastColumn] = [out.lastColumn, out.column];
  if (out.row < 1 || out.lastRow > LAST_ROW || out.lastColumn > LAST_COLUMN) throw new Error(`"${text}" is outside the sheet.`);
  return out;
}

export const cellName = (row: number, column: number) => `${columnNameFromNumber(column)}${row}`;
export const sizeOf = (r: Range) => (r.lastRow - r.row + 1) * (r.lastColumn - r.column + 1);
export function rangeName(model: UserModel, r: Range, withSheet = true): string {
  const start = cellName(r.row, r.column);
  const end = cellName(r.lastRow, r.lastColumn);
  return `${withSheet ? `${quoteName(sheetNames(model)[r.sheet]!)}!` : ""}${start === end ? start : `${start}:${end}`}`;
}

/**
 * The formula as it must be `down` rows and `right` columns further: A1 moves along, $A$1 doesn't.
 * Text, sheet names and functions such as LOG10( are left alone.
 */
export function shifted(formula: string, down: number, right: number): string {
  const column = (fixed: string, name: string) => {
    if (fixed) return fixed + name;
    const n = columnNumberFromName(name.toUpperCase()) + right;
    return n < 1 || n > LAST_COLUMN ? null : columnNameFromNumber(n);
  };
  const row = (fixed: string, name: string) => {
    if (fixed) return fixed + name;
    const n = Number(name) + down;
    return n < 1 || n > LAST_ROW ? null : String(n);
  };
  const ref = (...parts: (string | null)[]) => (parts.includes(null) ? "#REF!" : parts.join(""));
  return formula.replace(
    /"(?:[^"]|"")*"|'(?:[^']|'')*'!|(?<![\w.$])(?:(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\w.(!])|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\w.(!])|(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\w.(!]))/gi,
    (all, ac, a, ar, r, bc, b, cc, c, dr, d, er, e) => {
      if (a) return ref(column(ac, a), row(ar, r));
      if (b) return ref(column(bc, b), ":", column(cc, c));
      if (d) return ref(row(dr, d), ":", row(er, e));
      return all;
    },
  );
}
