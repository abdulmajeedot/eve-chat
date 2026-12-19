import type { Cell } from "@eve-chat/workbook/tools";

/** Between the sandbox's files and a workbook's cells. */

/** Text, commas and quotes as a CSV has them. */
function fromCsv(text: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  for (const [all, quoted, plain, end] of text.replace(/^﻿/, "").matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    if (all === "" && !row.length) break;
    row.push(quoted !== undefined ? quoted.replace(/""/g, '"') : (plain ?? ""));
    if (end === ",") continue;
    rows.push(row);
    row = [];
  }
  return rows;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Windchill nests things: State is { Value, Display }, and a BOM row has its part under Uses. */
function flat(item: Record<string, unknown>, before = "", out: Record<string, Cell> = {}): Record<string, Cell> {
  for (const [key, value] of Object.entries(item)) {
    if (key.includes("@odata")) continue;
    if (isObject(value) && "Display" in value && "Value" in value) out[before + key] = String(value.Display ?? value.Value ?? "");
    else if (isObject(value)) flat(value, `${before}${key}.`, out);
    else out[before + key] = value === undefined || value === null ? null : typeof value === "object" ? JSON.stringify(value) : (value as Cell);
  }
  return out;
}

/** A CSV, or JSON with a list of objects (their names become the header row) or of rows. */
export function rowsOfFile(name: string, text: string): Cell[][] {
  if (!/\.json$/i.test(name)) return fromCsv(text);
  let data: unknown = JSON.parse(text);
  if (isObject(data) && Array.isArray(data.value)) data = data.value;
  if (!Array.isArray(data)) throw new Error(`${name} must hold a list of objects or of rows.`);
  if (data.every(Array.isArray)) return data as Cell[][];
  const items = data.map((item: unknown) => flat(isObject(item) ? item : { Value: item }));
  const head = [...new Set(items.flatMap((item) => Object.keys(item)))];
  return [head, ...items.map((item) => head.map((key) => item[key] ?? null))];
}

/** The other way round: the first row has the names. */
export function fileOfRows(name: string, rows: Cell[][]): string {
  if (!/\.json$/i.test(name)) return rows.map((row) => row.map((v) => (/[",\r\n]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""))).join(",")).join("\n");
  const [head = [], ...rest] = rows;
  return JSON.stringify(rest.map((row) => Object.fromEntries(head.map((key, i) => [String(key ?? `Column ${i + 1}`), row[i]]))), null, 1);
}
