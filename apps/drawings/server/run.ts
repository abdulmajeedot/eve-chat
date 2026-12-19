import type { Change, Compared, Drawing, Meta } from "../shared/model.ts";
import type { Answer, ToolName } from "../shared/tools.ts";
import { type Comparison, type Shelf } from "./store.ts";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const named = (m: Meta) => `comparison ${m.name} (${m.id})`;
const drawn = (d: Drawing) => `${d.label} (${d.file}, ${plural(d.count, "part")}${d.units ? `, in ${d.units}` : ""})`;
const limits = (d: Drawing) =>
  [d.cut && `${d.cut} more parts weren't read, it has too many`, Object.keys(d.skipped).length && `not compared: ${Object.entries(d.skipped).map(([type, n]) => `${n} ${type}`).join(", ")}`].filter(Boolean).join("; ");

const KINDS: Change["kind"][] = ["changed", "added", "removed"];
/** About 6,000 tokens: what a model reads of a comparison at once. */
const MOST_TEXT = 24_000;
function listed(c: Compared, d: Drawing, most = 150): string {
  const lines = KINDS.flatMap((kind) => {
    const of = c.changes.filter((x) => x.kind === kind);
    return of.length ? [`${kind[0]!.toUpperCase()}${kind.slice(1)}:`, ...of.slice(0, most).map((x) => `- ${x.text}${x.group === "layers" ? "" : ` [layer ${x.fromLayer ? `${x.fromLayer} → ` : ""}${x.layer}]`}`), ...(of.length > most ? [`- and ${of.length - most} more`] : [])] : [];
  });
  const note = limits(d);
  return [`## ${drawn(d)}: ${c.changes.length ? plural(c.changes.length, "change") : "the same as the base"}, ${c.same} parts the same${note ? `. ${note}` : ""}`, ...lines].join("\n");
}

/** How many changes each layer has, the most first: where to look next. */
function byLayer(all: Compared[]): string {
  const counts = new Map<string, number>();
  for (const c of all) for (const x of c.changes) counts.set(x.layer, (counts.get(x.layer) ?? 0) + 1);
  if (counts.size < 2) return "";
  return `Changes by layer: ${[...counts].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}`).join(", ")}.`;
}

/** The changes the user pointed at, as each drawing has them, for the line that goes with their message. */
export function marked(it: Comparison, changes: Compared[]): { label: string; source: string }[] {
  return it.marks.flatMap(({ label, row }) => {
    const found = changes.flatMap((c) => c.changes.filter((x) => x.row === row).map((x) => [it.meta.drawings.find((d) => d.id === c.drawing)?.label ?? c.drawing, x] as const));
    const [first] = found;
    if (!first) return [];
    const x = first[1];
    const on = x.group === "layers" ? "" : ` [layer ${x.fromLayer ? `${x.fromLayer} → ` : ""}${x.layer}]`;
    return [{ label, source: [`${x.part} at ${x.where}${on}. In the base: ${x.before || "not there"}.`, ...found.map(([d, y]) => `- ${d}: ${y.text}`)].join("\n") }];
  });
}

/** What the comparison is, in a line, for the agent and the chat. */
export function summary(it: Comparison, changes?: Compared[]): string {
  const { meta } = it;
  const base = meta.drawings.find((d) => d.id === meta.base);
  if (!base) return `${named(meta)}, with no drawings yet.`;
  const others = meta.drawings.filter((d) => d !== base);
  const counts = changes ? others.map((d) => `${d.label}: ${plural(changes.find((c) => c.drawing === d.id)?.changes.length ?? 0, "change")}`) : others.map((d) => d.label);
  return `${named(meta)}. Base: ${base.label} (${base.file}). ${others.length ? `Compared with it: ${counts.join("; ")}.` : "No other drawing yet."}`;
}

export async function run(shelf: Shelf, tool: ToolName, args: Record<string, any>): Promise<Answer> {
  switch (tool) {
    case "list_comparisons": {
      const all = shelf.list();
      if (!all.length) return { text: "There are no drawing comparisons yet. The user makes one by dropping DWG or DXF files into the drawing comparisons.", summary: "No comparisons yet" };
      const text = all.slice(0, 50).map((m) => `${m.name} (${m.id}): ${m.drawings.map((d) => `${d.label}${d.id === m.base ? " [base]" : ""}`).join(", ") || "no drawings"}, changed ${m.updated.slice(0, 16).replace("T", " ")}`).join("\n");
      return { text, summary: `${plural(all.length, "comparison")}` };
    }
    case "read_comparison": {
      const it = shelf.find(args.comparison);
      const changes = await it.changes();
      const only = args.drawing ? it.drawing(args.drawing) : undefined;
      if (only && only.id === it.meta.base) throw new Error(`${only.label} is the base: the others are compared with it. Read the comparison without "drawing", or name another drawing.`);
      const base = it.meta.drawings.find((d) => d.id === it.meta.base);
      const layer = typeof args.layer === "string" && args.layer.trim() ? args.layer.trim().toUpperCase() : undefined;
      const onLayer = (x: Change) => !layer || x.layer.toUpperCase() === layer || x.fromLayer?.toUpperCase() === layer;
      const picked = changes.filter((c) => !only || only.id === c.drawing).map((c) => ({ ...c, changes: c.changes.filter(onLayer) }));
      if (layer && !picked.some((c) => c.changes.length)) {
        const layers = [...new Set(changes.flatMap((c) => c.changes.map((x) => x.layer)))];
        throw new Error(`Nothing changes on a layer "${args.layer}". ${layers.length ? `The layers with changes are: ${layers.join(", ")}.` : "Nothing changes at all."}`);
      }
      const spread = layer ? "" : byLayer(picked);
      const head = [summary(it, changes), ...(base && limits(base) ? [`Base: ${limits(base)}.`] : []), ...(spread ? [spread] : []), ...(layer ? [`Only layer ${args.layer.trim()}:`] : [])];
      const read = picked.map((c) => [c, it.meta.drawings.find((x) => x.id === c.drawing)!] as const);
      // fewer of each kind for each drawing until all of it fits
      let most = 150;
      let lists = read.map(([c, d]) => listed(c, d, most));
      while (most > 10 && lists.join("").length > MOST_TEXT) lists = read.map(([c, d]) => listed(c, d, (most = Math.max(10, Math.floor(most / 2)))));
      const cut = lists.some((l) => / more$/m.test(l)) && !only && read.length > 1 ? ["Some changes are left out. Read one drawing at a time, with `drawing`, or one layer, with `layer`, to see more."] : [];
      const tail = "Coordinates are in drawing units, x to the right and y up. Moved means by that much against the base.";
      return { text: [...head, ...lists, ...cut, tail].join("\n\n"), summary: `Read ${it.meta.name}`, comparison: { id: it.meta.id, name: it.meta.name } };
    }
    case "edit_comparison": {
      const it = shelf.find(args.comparison);
      if (typeof args.name === "string" && args.name.trim()) shelf.rename(it.meta.id, args.name);
      if (args.base !== undefined || Array.isArray(args.labels)) it.edit({ ...(typeof args.base === "string" && { base: args.base }), ...(Array.isArray(args.labels) && { labels: args.labels }) });
      return { text: `Changed. Now: ${summary(it, await it.changes())}`, summary: `Changed ${it.meta.name}`, comparison: { id: it.meta.id, name: it.meta.name } };
    }
  }
}
