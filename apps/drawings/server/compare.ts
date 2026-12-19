import type { Box, Change, ChangeKind, Compared, Kind, Layer, Parsed, Part } from "../shared/model.ts";
import { fmt } from "./parse.ts";

/**
 * What another drawing adds, removes and changes against the base.
 *
 * Revisions of one file keep the DWG handles of what wasn't redrawn, so parts are matched by handle
 * first. Two unrelated files have the same handles by chance, so handles only count when most of
 * them hold the same thing. Then the same geometry is the same part, and a part of the same kind on
 * the same layer, of the same size or at the same place, is that part changed. Lines that go with a
 * circle or an outline, such as its centre lines, are listed with it. A part put on another layer is
 * changed too, and so is a layer that is added, removed, turned off or given another colour.
 */
export function compare(base: Parsed, other: Parsed, drawing: string): Compared {
  const size = Math.max(base.box[2] - base.box[0], base.box[3] - base.box[1], other.box[2] - other.box[0], other.box[3] - other.box[1], 1e-9);
  const eps = size * 1e-7;
  const same = (a: Part, b: Part) => a.k === b.k && a.g.length === b.g.length && a.g.every((x, i) => (typeof x === "number" ? Math.abs(x - (b.g[i] as number)) <= eps : x === b.g[i]));

  const byHandle = new Map(base.parts.map((p) => [p.h, p]));
  const paired = other.parts.filter((p) => byHandle.get(p.h)?.k === p.k);
  const trusted = paired.length > 0 && paired.filter((p) => same(byHandle.get(p.h)!, p)).length >= paired.length * 0.3;

  const leftBase = new Set(base.parts);
  const leftOther = new Set(other.parts);
  /** [base, other, of the same geometry] */
  const changed: [Part, Part, boolean][] = [];
  let unchanged = 0;
  const pair = (b: Part, o: Part) => {
    leftBase.delete(b);
    leftOther.delete(o);
    const alike = same(b, o);
    if (alike && b.layer === o.layer) unchanged++;
    else changed.push([b, o, alike]);
  };
  if (trusted) for (const o of paired) pair(byHandle.get(o.h)!, o);

  // the same geometry under another handle: drawn again, or another file; on the same layer, then
  // on another one
  const shape = (p: Part) => `${p.k}|${p.g.map((x) => (typeof x === "number" ? Math.round(x / (eps * 100)) : x)).join(",")}`;
  for (const key of [(p: Part) => `${p.layer}|${shape(p)}`, shape]) {
    const exact = new Map<string, Part[]>();
    for (const b of leftBase) {
      const k = key(b);
      const list = exact.get(k);
      if (list) list.push(b);
      else exact.set(k, [b]);
    }
    for (const o of [...leftOther]) {
      const b = exact.get(key(o))?.find((x) => leftBase.has(x) && same(x, o));
      if (b) pair(b, o);
    }
  }

  // the same kind on the same layer, of the same size or at the same place, close by, or mostly
  // over the same ground
  const near = size * 0.1;
  const pad = eps * 100;
  const overlap = (a: Box, b: Box) => {
    const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + pad;
    const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + pad;
    if (w <= 0 || h <= 0) return 0;
    const area = (x: Box) => (x[2] - x[0] + pad) * (x[3] - x[1] + pad);
    return (w * h) / (area(a) + area(b) - w * h);
  };
  // only parts of the same kind and layer that lie close by are tried, nearest first: two grids of the
  // drawing for each, one of where parts are and one of the ground they cover
  const order = new Map(base.parts.map((p, i) => [p, i]));
  const grids = new Map<string, { points: Grid; areas: Grid }>();
  /** the same by size too: only a part of the same size fits from as far as `near` */
  const sized = new Map<string, Grid>();
  for (const b of leftBase) {
    const of = `${b.k}|${b.layer}`;
    let grid = grids.get(of);
    if (!grid) grids.set(of, (grid = { points: new Grid(base.box, other.box, near / 4), areas: new Grid(base.box, other.box, near / 2) }));
    let same = sized.get(`${of}|${b.value}`);
    if (!same) sized.set(`${of}|${b.value}`, (same = new Grid(base.box, other.box, near / 4)));
    const i = order.get(b)!;
    grid.points.add(i, [b.at[0], b.at[1], b.at[0], b.at[1]]);
    same.add(i, [b.at[0], b.at[1], b.at[0], b.at[1]]);
    grid.areas.add(i, [b.box[0] - pad, b.box[1] - pad, b.box[2] + pad, b.box[3] + pad]);
  }
  for (const o of [...leftOther]) {
    const grid = grids.get(`${o.k}|${o.layer}`);
    if (!grid) continue;
    // the nearest that fits; of two as near, the one listed first in the base
    let found = -1;
    let score = Infinity;
    const tryOne = (i: number) => {
      const b = base.parts[i]!;
      if (!leftBase.has(b)) return;
      const away = Math.hypot(b.at[0] - o.at[0], b.at[1] - o.at[1]);
      if (away > score || (away === score && i >= found)) return;
      const fits = (b.value === o.value && away <= near) || away <= pad || ((b.k === "text" || b.k === "dim") && away <= near / 2) || overlap(b.box, o.box) > 0.5 || (b.k !== "line" && away <= near / 2 && overlap(b.box, o.box) > 0);
      if (fits) {
        found = i;
        score = away;
      }
    };
    // what covers the same ground fits at any distance; of the same size within `near`; a text or a
    // dimension within near / 2; anything at the same place. Ring by ring, until a ring can't hold
    // anything nearer than what was found
    grid.areas.over(o.box, tryOne);
    sized.get(`${o.k}|${o.layer}|${o.value}`)?.rings(o.at[0], o.at[1], near, () => score, tryOne);
    grid.points.rings(o.at[0], o.at[1], o.k === "text" || o.k === "dim" ? near / 2 : pad, () => score, tryOne);
    const best = found < 0 ? undefined : base.parts[found];
    if (best) {
      leftBase.delete(best);
      leftOther.delete(o);
      changed.push([best, o, false]);
    }
  }

  // last, what was put on another layer and changed too: of the same kind, at the same place or over
  // the same ground
  if (leftBase.size && leftOther.size) {
    const across = new Map<Kind, Grid>();
    for (const b of leftBase) {
      let grid = across.get(b.k);
      if (!grid) across.set(b.k, (grid = new Grid(base.box, other.box, near / 8)));
      grid.add(order.get(b)!, [b.box[0] - pad, b.box[1] - pad, b.box[2] + pad, b.box[3] + pad]);
    }
    for (const o of [...leftOther]) {
      let found = -1;
      let score = Infinity;
      across.get(o.k)?.over(o.box, (i) => {
        const b = base.parts[i]!;
        if (!leftBase.has(b)) return;
        const away = Math.hypot(b.at[0] - o.at[0], b.at[1] - o.at[1]);
        if (away > score || (away === score && i >= found)) return;
        if (away <= pad || overlap(b.box, o.box) > 0.5) {
          found = i;
          score = away;
        }
      });
      if (found >= 0) {
        leftBase.delete(base.parts[found]!);
        leftOther.delete(o);
        changed.push([base.parts[found]!, o, false]);
      }
    }
  }

  const items: Item[] = [
    ...[...leftOther].map((o): Item => ({ kind: "added", main: o, base: [], other: [o], move: undefined })),
    ...[...leftBase].map((b): Item => ({ kind: "removed", main: b, base: [b], other: [], move: undefined })),
    ...changed.map(([b, o, alike]): Item => ({ kind: "changed", main: o, was: b, base: [b], other: [o], move: [o.at[0] - b.at[0], o.at[1] - b.at[1]], alike })),
  ];
  const whole: Box = [Math.min(base.box[0], other.box[0]), Math.min(base.box[1], other.box[1]), Math.max(base.box[2], other.box[2]), Math.max(base.box[3], other.box[3])];
  const changes = grouped(items, size, whole).map((item, i) => describeChange(item, `${drawing}:${i}`, eps * 100));
  // from the top left, as one reads a drawing
  changes.sort((a, b) => b.box[3] - a.box[3] || a.box[0] - b.box[0]);
  changes.push(...layerChanges(base, other, drawing, whole));
  return { drawing, same: unchanged, changes };
}

const COLOR_NAMES: Record<number, string> = { 1: "red", 2: "yellow", 3: "green", 4: "cyan", 5: "blue", 6: "magenta", 7: "white", 8: "grey", 9: "light grey" };
const colorName = (l: Layer) => COLOR_NAMES[l.aci] ?? (l.aci >= 1 && l.aci <= 255 ? `colour ${l.aci}` : l.color);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Layers that something is on in either drawing, added, removed, or set otherwise. */
function layerChanges(base: Parsed, other: Parsed, drawing: string, whole: Box): Change[] {
  const tableOf = (p: Parsed) => new Map((p.layers ?? []).map((l) => [l.name.toUpperCase(), l]));
  const a = tableOf(base);
  const b = tableOf(other);
  const found: Omit<Change, "key" | "box">[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(id);
    const now = b.get(id);
    if (!was?.parts && !now?.parts) continue;
    const name = (now ?? was)!.name;
    const state = (l: Layer) => [l.on ? "On" : "Off", upper(colorName(l)), l.lineType].filter(Boolean).join(" · ");
    const common = { layer: name, base: [], other: [], row: `l:${id}`, group: "layers" as const, part: "Layer", where: name, before: was ? state(was) : "" };
    if (!was) found.push({ ...common, kind: "added", text: `Layer ${name} added, with ${now!.parts} part${now!.parts === 1 ? "" : "s"}`, after: "Added" });
    else if (!now) found.push({ ...common, kind: "removed", text: `Layer ${name} removed`, after: "Removed" });
    else {
      const what = [
        was.on !== now.on && (now.on ? "turned on" : "turned off"),
        (was.aci !== now.aci || was.color !== now.color) && `${colorName(was)} → ${colorName(now)}`,
        // a line type that one file doesn't say isn't changed
        !!was.lineType && !!now.lineType && was.lineType.toUpperCase() !== now.lineType.toUpperCase() && `line type ${was.lineType} → ${now.lineType}`,
      ].filter((x): x is string => !!x);
      if (what.length) found.push({ ...common, kind: "changed", text: `Layer ${name} ${what.join(", ")}`, after: upper(what.join(", ")) });
    }
  }
  if (!found.length) return [];
  // what is on each, to fly to
  const boxes = new Map<string, Box>();
  for (const p of [...base.parts, ...other.parts]) {
    const id = p.layer.toUpperCase();
    const box = boxes.get(id);
    if (!box) boxes.set(id, [...p.box]);
    else {
      if (p.box[0] < box[0]) box[0] = p.box[0];
      if (p.box[1] < box[1]) box[1] = p.box[1];
      if (p.box[2] > box[2]) box[2] = p.box[2];
      if (p.box[3] > box[3]) box[3] = p.box[3];
    }
  }
  return found.sort((x, y) => x.layer.localeCompare(y.layer)).map((c, i) => ({ ...c, key: `${drawing}:L${i}`, box: boxes.get(c.layer.toUpperCase()) ?? whole }));
}

/**
 * Numbers (indexes of parts) by the squares of the drawing they lie on, so that what lies near a
 * place can be found without trying everything.
 */
/** Squares one box may be put on; a box over more goes on a list that is always tried. */
const BIG = 256;

class Grid {
  private readonly cells = new Map<number, number[]>();
  private readonly x0: number;
  private readonly y0: number;
  private readonly cell: number;
  private readonly most: number;
  constructor(a: Box, b: Box, cell: number) {
    this.x0 = Math.min(a[0], b[0]);
    this.y0 = Math.min(a[1], b[1]);
    const span = Math.max(Math.max(a[2], b[2]) - this.x0, Math.max(a[3], b[3]) - this.y0, 1e-9);
    // never more than 200 squares a side, however small `cell` is
    this.cell = Math.max(cell, span / 200, 1e-12);
    this.most = Math.ceil(span / this.cell) + 1;
  }
  private span(lo: number, hi: number, from: number): [number, number] {
    const clamp = (n: number) => Math.min(this.most, Math.max(0, Math.floor((n - from) / this.cell)));
    return [clamp(lo), clamp(hi)];
  }
  /** Points off the grid, such as a block inserted far from what it draws: always tried. */
  private readonly strays: number[] = [];
  /** Boxes over many squares, such as a frame round the whole sheet: always tried, not put on each square. */
  private readonly big: number[] = [];
  add(i: number, [l, b, r, t]: Box) {
    if (l === r && b === t && !this.inside(l, b)) return void this.strays.push(i);
    const [x1, x2] = this.span(l, r, this.x0);
    const [y1, y2] = this.span(b, t, this.y0);
    if ((x2 - x1 + 1) * (y2 - y1 + 1) > BIG) return void this.big.push(i);
    for (let x = x1; x <= x2; x++)
      for (let y = y1; y <= y2; y++) {
        const at = x * 1024 + y;
        const list = this.cells.get(at);
        if (!list) this.cells.set(at, [i]);
        else if (list[list.length - 1] !== i) list.push(i);
      }
  }
  private inside(x: number, y: number) {
    const ix = Math.floor((x - this.x0) / this.cell);
    const iy = Math.floor((y - this.y0) / this.cell);
    return ix >= 0 && iy >= 0 && ix <= this.most && iy <= this.most;
  }
  /**
   * Each point within `reach` of (x, y), ring of squares by ring, nearest rings first; stops once the
   * next ring lies further away than `within()`.
   */
  rings(x: number, y: number, reach: number, within: () => number, visit: (i: number) => void) {
    for (const i of this.strays) visit(i);
    for (const i of this.big) visit(i);
    const cx = Math.floor((x - this.x0) / this.cell);
    const cy = Math.floor((y - this.y0) / this.cell);
    const last = Math.floor(reach / this.cell) + 1;
    for (let r = 0; r <= last; r++) {
      if ((r - 1) * this.cell > within()) return;
      for (let ix = cx - r; ix <= cx + r; ix++) {
        if (ix < 0 || ix > this.most) continue;
        const edge = ix === cx - r || ix === cx + r;
        for (let iy = cy - r; iy <= cy + r; iy += edge ? 1 : 2 * r) {
          if (iy >= 0 && iy <= this.most) for (const i of this.cells.get(ix * 1024 + iy) ?? []) visit(i);
          if (r === 0) break;
        }
      }
    }
  }
  /** Each that lies on the squares of a box, some more than once. */
  over([l, b, r, t]: Box, visit: (i: number) => void) {
    const [x1, x2] = this.span(l, r, this.x0);
    const [y1, y2] = this.span(b, t, this.y0);
    for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (const i of this.cells.get(x * 1024 + y) ?? []) visit(i);
    for (const i of this.big) visit(i);
  }
  /** What lies on the squares of these boxes, each once and in order. */
  near(...boxes: Box[]): number[] {
    const found = new Set<number>(this.big);
    for (const [l, b, r, t] of boxes) {
      const [x1, x2] = this.span(l, r, this.x0);
      const [y1, y2] = this.span(b, t, this.y0);
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (const i of this.cells.get(x * 1024 + y) ?? []) found.add(i);
    }
    return [...found].sort((a, b) => a - b);
  }
}

interface Item {
  kind: ChangeKind;
  main: Part;
  was?: Part;
  base: Part[];
  other: Part[];
  move: [number, number] | undefined;
  /** changed only in its layer */
  alike?: boolean;
  lines?: number;
}

/** Circles, outlines and the like come first; lines join the one they cross. */
const LEAD: Kind[] = ["circle", "arc", "ellipse", "poly", "spline", "insert", "hatch", "solid"];

function grouped(items: Item[], size: number, box: Box): Item[] {
  const pad = size * 0.01;
  const touches = (a: Box, b: Box) => a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];
  const leads = items.filter((i) => LEAD.includes(i.main.k));
  const grid = new Grid(box, box, size * 0.05);
  leads.forEach((l, i) => grid.add(i, [l.main.box[0] - pad, l.main.box[1] - pad, l.main.box[2] + pad, l.main.box[3] + pad]));
  const rest: Item[] = [];
  for (const item of items) {
    if (item.main.k !== "line") {
      if (!LEAD.includes(item.main.k)) rest.push(item);
      continue;
    }
    // a centre line moves along with its hole, by the same amount; the first lead that fits, as listed
    const found = grid.near(item.main.box).find((i) => {
      const l = leads[i]!;
      return l.kind === item.kind && touches(l.main.box, item.main.box) && (item.kind !== "changed" || sameMove(l.move, item.move, pad));
    });
    const lead = found === undefined ? undefined : leads[found];
    if (!lead) {
      rest.push(item);
      continue;
    }
    lead.base.push(...item.base);
    lead.other.push(...item.other);
    lead.lines = (lead.lines ?? 0) + 1;
  }
  return [...leads, ...rest];
}

const sameMove = (a: [number, number] | undefined, b: [number, number] | undefined, pad: number) => !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) <= pad;

const moved = ([dx, dy]: [number, number], eps: number) => {
  const parts = [Math.abs(dx) > eps && `${fmt(Math.abs(dx))} ${dx > 0 ? "right" : "left"}`, Math.abs(dy) > eps && `${fmt(Math.abs(dy))} ${dy > 0 ? "up" : "down"}`].filter(Boolean);
  return parts.length ? `moved ${parts.join(" and ")}` : "";
};

function describeChange(item: Item, key: string, eps: number): Change {
  const { main, was } = item;
  // where it is, or for a change where it was, for what has a place of its own
  const from = was ?? main;
  const place = main.k !== "line" && main.k !== "dim" && main.k !== "hatch" && main.k !== "solid" && main.k !== "text" ? ` at ${fmt(from.at[0])}, ${fmt(from.at[1])}` : "";
  const name = main.label.split(" ")[0]!;
  // put on another layer
  const relayered = was && was.layer !== main.layer ? main.layer : undefined;
  const onto = relayered ? `moved to layer ${relayered}` : "";
  let text: string;
  if (item.kind === "changed" && was) {
    const sized = was.value !== main.value;
    const shift = item.move ? moved(item.move, eps) : "";
    // a text, dimension or outline that says or measures something else has moved with it
    const words = main.k === "text" || main.k === "dim" || main.k === "poly" || main.k === "hatch";
    if (!sized) text = `${main.label}${place} ${[item.alike ? "" : shift || "changed shape", onto].filter(Boolean).join(", ")}`;
    else text = `${name} ${was.value} → ${main.value}${place}${!words && shift ? `, ${shift}` : ""}${onto ? `, ${onto}` : ""}`;
  } else text = `${main.label}${main.k === "text" ? ` at ${fmt(from.at[0])}, ${fmt(from.at[1])}` : place}`;
  if (item.lines) text += ` (with ${item.lines} line${item.lines === 1 ? "" : "s"})`;
  const parts = [...item.base, ...item.other];
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { box: b } of parts) {
    if (b[0] < box[0]) box[0] = b[0];
    if (b[1] < box[1]) box[1] = b[1];
    if (b[2] > box[2]) box[2] = b[2];
    if (b[3] > box[3]) box[3] = b[3];
  }

  // for the table: one row per part of the base, or per part that drawings add at the same place
  const shift = item.move ? moved(item.move, eps) : "";
  const words = main.k === "text" || main.k === "dim" || main.k === "poly" || main.k === "hatch";
  const kept =
    item.kind === "removed" ? "Removed" : item.kind === "added" ? (main.value ? `${main.value} added` : "Added") : item.alike ? "" : was && was.value !== main.value ? `${main.value}${!words && shift ? `, ${shift}` : ""}` : shift || "Changed shape";
  const after = relayered ? (kept ? `${kept}, layer ${relayered}` : `Layer ${relayered}`) : kept;
  const row = item.kind === "added" ? `a:${main.k}:${main.layer}:${main.value}:${fmt(main.at[0])},${fmt(main.at[1])}` : `b:${from.h}`;
  return {
    key,
    kind: item.kind,
    text,
    layer: main.layer,
    ...(relayered && { fromLayer: from.layer }),
    box,
    base: item.base.map((p) => p.h),
    other: item.other.map((p) => p.h),
    row,
    group: main.k === "dim" ? "dims" : main.k === "text" ? "notes" : "shapes",
    part: name,
    where: `${fmt(from.at[0])}, ${fmt(from.at[1])}`,
    before: item.kind === "added" ? "" : from.value,
    after,
    ...(item.lines && { lines: item.lines }),
  };
}
