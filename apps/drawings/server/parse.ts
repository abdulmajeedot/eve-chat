import { Dwg_File_Type, LibreDwg } from "@mlightcad/libredwg-web";

/** From one angle round to the other, more than nothing; a broken angle draws the whole circle, and never loops. */
function arcSpan(from: number, to: number): number {
  const span = to - from;
  if (!Number.isFinite(span)) return 2 * Math.PI;
  if (span > 0) return span;
  return (((span % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) || 2 * Math.PI;
}
import { type Box, type Kind, type Label, type Layer, PARSER, type Parsed, type Part } from "../shared/model.ts";

/**
 * Turns a DWG or DXF file into parts the page can draw and the comparison can match. Only model space
 * is read, in 2D. Blocks and dimensions are drawn from their own geometry; what can't be drawn is counted.
 * The file comes from the user and may be broken or made to hurt: everything has limits.
 */
export { PARSER };
const MOST_PARTS = 200_000;
/** line pieces and points over the whole drawing, nested blocks included */
const MOST_WORK = 4_000_000;
const DEEPEST = 12;

type P = { x: number; y: number; z?: number };
type E = Record<string, any> & { type: string; handle: string; layer?: string };
/** x' = a x + c y + e, y' = b x + d y + f */
type T = [number, number, number, number, number, number];
const I: T = [1, 0, 0, 1, 0, 0];
const MIRROR: T = [-1, 0, 0, 1, 0, 0];

const mul = ([a1, b1, c1, d1, e1, f1]: T, [a2, b2, c2, d2, e2, f2]: T): T => [a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1];
const apply = ([a, b, c, d, e, f]: T, x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];
const det = ([a, b, c, d]: T) => a * d - b * c;
const turn = (r: number): T => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
const move = (x: number, y: number): T => [1, 0, 0, 1, x, y];
const scale = (x: number, y: number): T => [x, 0, 0, y, 0, 0];
/** Turns and one size for both directions, so a circle stays a circle. */
const similar = ([a, b, c, d]: T) => {
  const eps = 1e-9 * (Math.abs(a) + Math.abs(b) + 1);
  return (Math.abs(a - d) < eps && Math.abs(b + c) < eps) || (Math.abs(a + d) < eps && Math.abs(b - c) < eps);
};
/** A drawing's own coordinates when it lies upside down (extrusion -Z). */
const ocs = (e: E): T => ((e.extrusionDirection?.z ?? 1) < 0 ? MIRROR : I);

const num = (n: number) => String(Math.round(n * 1e4) / 1e4);
export const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const finite = (...ns: number[]) => ns.every((n) => Number.isFinite(n) && Math.abs(n) < 1e12);

class TooMuch extends Error {}

/** A path in drawing units with its box. */
class Pen {
  d: string[] = [];
  box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  work: { n: number };
  constructor(work: { n: number }) {
    this.work = work;
  }
  private count(n = 1) {
    this.work.n += n;
    if (this.work.n > MOST_WORK) throw new TooMuch();
  }
  grow(x: number, y: number) {
    const b = this.box;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  to(t: T, x: number, y: number, first: boolean) {
    if (!finite(x, y)) return;
    const [X, Y] = apply(t, x, y);
    this.count();
    this.grow(X, Y);
    this.d.push(`${first ? "M" : "L"}${num(X)} ${num(Y)}`);
  }
  line(t: T, pts: [number, number][], closed = false) {
    pts.forEach(([x, y], i) => this.to(t, x, y, i === 0));
    if (closed && pts.length > 2) this.d.push("Z");
  }
  /** From angle a0 by `span` radians, counter-clockwise when positive. `first` starts a new line. */
  arc(t: T, cx: number, cy: number, r: number, a0: number, span: number, first: boolean) {
    if (!finite(cx, cy, r, a0, span) || r <= 0) return;
    span = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, span));
    // for the box and for anything that isn't a plain turn and size
    const steps = Math.max(8, Math.ceil((Math.abs(span) / (2 * Math.PI)) * 64));
    if (!similar(t)) {
      for (let i = 0; i <= steps; i++) this.to(t, cx + r * Math.cos(a0 + (span * i) / steps), cy + r * Math.sin(a0 + (span * i) / steps), first && i === 0);
      return;
    }
    for (let i = 0; i <= 16; i++) {
      const [X, Y] = apply(t, cx + r * Math.cos(a0 + (span * i) / 16), cy + r * Math.sin(a0 + (span * i) / 16));
      this.grow(X, Y);
    }
    this.count(4);
    const R = r * Math.sqrt(Math.abs(det(t)));
    const at = (a: number) => apply(t, cx + r * Math.cos(a), cy + r * Math.sin(a));
    const [sx, sy] = at(a0);
    this.d.push(`${first ? "M" : "L"}${num(sx)} ${num(sy)}`);
    // SVG can't draw a whole circle in one arc
    const pieces = Math.abs(span) > Math.PI * 1.5 ? 2 : 1;
    for (let p = 1; p <= pieces; p++) {
      const [x, y] = at(a0 + (span * p) / pieces);
      const sweep = (span > 0) === det(t) > 0 ? 1 : 0;
      this.d.push(`A${num(R)} ${num(R)} 0 ${Math.abs(span / pieces) > Math.PI ? 1 : 0} ${sweep} ${num(x)} ${num(y)}`);
    }
  }
  /** A polyline's piece from p to q that bends by `bulge`. */
  bulge(t: T, p: [number, number], q: [number, number], bulge: number) {
    if (!bulge || !finite(bulge)) return this.to(t, q[0], q[1], false);
    const [x1, y1] = p;
    const [x2, y2] = q;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const chord = Math.hypot(dx, dy);
    if (!chord) return;
    const r = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
    const h = r - (Math.abs(bulge) * chord) / 2;
    const s = Math.sign(bulge);
    const cx = (x1 + x2) / 2 - (s * h * dy) / chord;
    const cy = (y1 + y2) / 2 + (s * h * dx) / chord;
    this.arc(t, cx, cy, r, Math.atan2(y1 - cy, x1 - cx), 4 * Math.atan(bulge), false);
  }
}

/** Text as AutoCAD writes it, as it reads. */
const plain = (s: string) =>
  String(s ?? "")
    .replace(/%%[cC]/g, "Ø")
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%%/g, "%")
    .replace(/%%[uUoOkK]/g, "");
const unformatted = (s: string) =>
  plain(s)
    .replace(/\\[Pp]/g, "\n")
    .replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, "$1/$2")
    .replace(/\\[ACFHQTWfacpLlOoKk][^;\\{}]*;?/g, "")
    .replace(/\\[~]/g, " ")
    .replace(/\\(.)/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

/** Where a text of `n` lines starts and how it hangs, for MTEXT's nine attachment points. */
const ATTACH: Record<number, [Label["ax"], "top" | "middle" | "bottom"]> = {
  1: [0, "top"], 2: [1, "top"], 3: [2, "top"],
  4: [0, "middle"], 5: [1, "middle"], 6: [2, "middle"],
  7: [0, "bottom"], 8: [1, "bottom"], 9: [2, "bottom"],
};

interface Drawn {
  pen: Pen;
  labels: Label[];
  fills: string[];
}

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
const FIRST = ["#000000", "#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ffffff", "#808080", "#c0c0c0"];
const GREYS = ["#333333", "#5b5b5b", "#848484", "#adadad", "#d6d6d6", "#ffffff"];
/**
 * The colour of an AutoCAD colour number: 1 to 9 are named, 10 to 249 go round the colour wheel in
 * steps of 15°, ten shades each, and 250 to 255 are greys.
 */
export function aciColor(aci: number): string {
  if (aci < 10) return FIRST[Math.max(0, aci)] ?? "#ffffff";
  if (aci >= 250) return GREYS[Math.min(5, aci - 250)]!;
  const hue = Math.floor((aci - 10) / 10) * 15;
  const shade = aci % 10;
  const value = [1, 1, 0.65, 0.65, 0.5, 0.5, 0.3, 0.3, 0.15, 0.15][shade]!;
  const sat = shade % 2 ? 0.5 : 1;
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return Math.round(255 * value * (1 - sat * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return hex((f(5) << 16) | (f(3) << 8) | f(1));
}

interface RawLayer {
  aci: number;
  on: boolean;
  lineType?: string;
  color?: string;
}
/**
 * The layer table as a DXF file has it. libredwg reads the colour of a layer that is off, which a DXF
 * file writes as less than 0, as 256 less: as if it were on, and grey.
 */
function dxfLayers(bytes: ArrayBuffer): Map<string, RawLayer> {
  const found = new Map<string, RawLayer>();
  const head = new Uint8Array(bytes, 0, Math.min(22, bytes.byteLength));
  if (String.fromCharCode(...head).startsWith("AutoCAD Binary DXF")) return found;
  // the tables come before the drawing itself, so only that much is read
  const text = new TextDecoder().decode(bytes);
  const end = text.search(/\nSECTION\s*\r?\n\s*2\s*\r?\n(BLOCKS|ENTITIES)\s*\r?\n/);
  const lines = (end < 0 ? text : text.slice(0, end)).split(/\r?\n/);
  let at: { name?: string; raw: RawLayer } | undefined;
  const done = () => at?.name && found.set(at.name.toUpperCase(), at.raw);
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i]!.trim();
    const value = lines[i + 1]!.trim();
    if (code === "0") {
      done();
      at = value === "LAYER" ? { raw: { aci: 7, on: true } } : undefined;
      if (value === "ENDTAB" && found.size) break;
      continue;
    }
    if (!at) continue;
    if (code === "2") at.name = lines[i + 1]!.replace(/^\s+|\s+$/g, "");
    else if (code === "62") {
      const n = Number(value);
      at.raw.aci = Math.abs(n) || 7;
      at.raw.on &&= n >= 0;
    } else if (code === "70") at.raw.on &&= (Number(value) & 1) === 0;
    else if (code === "6") at.raw.lineType = value;
    else if (code === "420") at.raw.color = hex(Number(value));
  }
  return found;
}

class Reader {
  blocks = new Map<string, E[]>();
  bases = new Map<string, P>();
  /** layers that are off or frozen, in capitals: AutoCAD doesn't tell OBJECT from Object */
  hidden = new Set<string>();
  layers = new Map<string, Layer>();
  skipped: Record<string, number> = {};
  work = { n: 0 };
  units?: string;
  constructor(db: any, raw: Map<string, RawLayer>) {
    for (const b of db.tables?.BLOCK_RECORD?.entries ?? []) {
      this.blocks.set(String(b.name).toUpperCase(), b.entities ?? []);
      this.bases.set(String(b.name).toUpperCase(), b.basePoint ?? { x: 0, y: 0 });
    }
    for (const l of db.tables?.LAYER?.entries ?? []) {
      const name = String(l.name ?? "");
      if (!name) continue;
      const file = raw.get(name.toUpperCase());
      const on = file ? file.on : !(l.off || l.frozen || l.colorIndex < 0);
      if (!on) this.hidden.add(name.toUpperCase());
      const aci = file?.aci ?? Math.min(255, Math.abs(Number(l.colorIndex) || 7));
      // libredwg says white for every layer: the colour comes from its number, unless the file has its own
      const color = file?.color ?? aciColor(aci);
      this.layers.set(name.toUpperCase(), { name, aci, color, lineType: String(file?.lineType || l.lineType || ""), on, parts: 0 });
    }
    this.units = UNITS[db.header?.INSUNITS as number];
  }
  skip(type: string) {
    this.skipped[type] = (this.skipped[type] ?? 0) + 1;
  }

  label(into: Drawn, t: T, x: number, y: number, h: number, rot: number, s: string, ax: Label["ax"], ay: Label["ay"]) {
    if (!s.trim() || !finite(x, y, h, rot) || h <= 0) return;
    const [X, Y] = apply(t, x, y);
    const k = Math.sqrt(Math.abs(det(t)));
    // a mirrored block reads left to right all the same, as AutoCAD shows it with MIRRTEXT off
    const r = (rot * 180) / Math.PI + (Math.atan2(t[1], t[0]) * 180) / Math.PI;
    into.labels.push({ x: Number(num(X)), y: Number(num(Y)), h: Number(num(h * k)), r: Number(num(r)), s: s.slice(0, 500), ax, ay });
    into.pen.grow(X, Y);
    const [X2, Y2] = apply(t, x + Math.cos(rot) * h * 0.6 * s.length, y + Math.sin(rot) * h * 0.6 * s.length + h);
    into.pen.grow(X2, Y2);
  }

  text(into: Drawn, e: E, t: T) {
    const h = e.textHeight ?? 2.5;
    const aligned = (e.halign ?? 0) !== 0 || (e.valign ?? 0) !== 0;
    const p: P = aligned && e.endPoint && (e.halign === 3 || e.halign === 5) === false ? e.endPoint : e.startPoint ?? { x: 0, y: 0 };
    const ax = ({ 1: 1, 2: 2, 4: 1 } as Record<number, Label["ax"]>)[e.halign as number] ?? 0;
    const ay = e.halign === 4 ? 1 : (({ 1: 3, 2: 1, 3: 2 } as Record<number, Label["ay"]>)[e.valign as number] ?? 0);
    this.label(into, t, p.x, p.y, h, e.rotation ?? 0, plain(e.text), ax, ay);
  }

  mtext(into: Drawn, e: E, t: T) {
    const h = e.textHeight ?? 2.5;
    const lines = unformatted(e.text).split("\n").slice(0, 200);
    const dir = e.direction;
    const rot = dir && (dir.x || dir.y) ? Math.atan2(dir.y, dir.x) : (e.rotation ?? 0);
    const [ax, v] = ATTACH[e.attachmentPoint as number] ?? [0, "top"];
    const lh = h * 1.667 * (e.lineSpacing || 1);
    const shift = v === "top" ? 0 : v === "middle" ? ((lines.length - 1) * lh) / 2 : (lines.length - 1) * lh;
    const ay: Label["ay"] = v === "top" ? 2 : v === "middle" ? 1 : 3;
    lines.forEach((line, i) => {
      const down = shift - i * lh;
      const p = e.insertionPoint ?? { x: 0, y: 0 };
      this.label(into, t, p.x - Math.sin(rot) * down, p.y + Math.cos(rot) * down, h, rot, line, ax, lines.length === 1 ? ay : ay === 1 ? 1 : ay);
    });
  }

  /** Draws one entity into `into`. Returns false for what it can't draw. */
  draw(into: Drawn, e: E, outer: T, depth: number): boolean {
    if (e.isVisible === false) return true;
    // in a block, what lies on a layer that is off isn't seen; what lies on layer 0 goes with the block
    if (depth > 0 && e.layer && e.layer !== "0" && this.hidden.has(String(e.layer).toUpperCase())) return true;
    const pen = into.pen;
    const t = mul(outer, ocs(e));
    switch (e.type) {
      case "LINE":
        pen.line(outer, [[e.startPoint.x, e.startPoint.y], [e.endPoint.x, e.endPoint.y]]);
        return true;
      case "CIRCLE":
        pen.arc(t, e.center.x, e.center.y, e.radius, 0, 2 * Math.PI, true);
        return true;
      case "ARC": {
        const span = arcSpan(e.startAngle, e.endAngle);
        pen.arc(t, e.center.x, e.center.y, e.radius, e.startAngle, span, true);
        return true;
      }
      case "ELLIPSE": {
        const c = e.center;
        const m = e.majorAxisEndPoint;
        const ratio = e.axisRatio;
        const span = arcSpan(e.startAngle, e.endAngle);
        const steps = Math.max(12, Math.ceil((span / (2 * Math.PI)) * 72));
        const pts: [number, number][] = [];
        for (let i = 0; i <= steps; i++) {
          const a = e.startAngle + (span * i) / steps;
          pts.push([c.x + m.x * Math.cos(a) - m.y * ratio * Math.sin(a), c.y + m.y * Math.cos(a) + m.x * ratio * Math.sin(a)]);
        }
        pen.line(outer, pts);
        return true;
      }
      case "LWPOLYLINE":
      case "POLYLINE2D": {
        if (e.type === "POLYLINE2D" && e.flag & (16 | 64)) return false;
        const vs = (e.vertices ?? []).filter((v: P) => finite(v.x, v.y));
        if (!vs.length) return true;
        const closed = isClosed(e);
        pen.to(t, vs[0].x, vs[0].y, true);
        const n = closed ? vs.length : vs.length - 1;
        for (let i = 0; i < n; i++) {
          const p = vs[i];
          const q = vs[(i + 1) % vs.length];
          pen.bulge(t, [p.x, p.y], [q.x, q.y], p.bulge ?? 0);
        }
        if (closed) pen.d.push("Z");
        return true;
      }
      case "POLYLINE3D":
        pen.line(outer, (e.vertices ?? []).map((v: P) => [v.x, v.y]), isClosed(e));
        return true;
      case "LEADER":
        pen.line(outer, (e.vertices ?? []).map((v: P) => [v.x, v.y]));
        return true;
      case "SPLINE":
        pen.line(outer, splinePoints(e));
        return true;
      case "SOLID":
      case "TRACE": {
        const c = [e.corner1, e.corner2, e.corner4 ?? e.corner3, e.corner3].filter(Boolean);
        const fill = new Pen(this.work);
        fill.line(t, c.map((p: P) => [p.x, p.y]), true);
        into.fills.push(fill.d.join(""));
        for (const [x, y] of c.map((p: P) => apply(t, p.x, p.y))) pen.grow(x, y);
        return true;
      }
      case "HATCH": {
        const fill = new Pen(this.work);
        for (const path of e.boundaryPaths ?? []) hatchPath(fill, t, path);
        if (e.solidFill === 1) into.fills.push(fill.d.join(""));
        // one by one: a hatch can have more pieces than a call can take
        else for (const piece of fill.d) pen.d.push(piece);
        const [l, b, r, tp] = fill.box;
        if (l <= r) (pen.grow(l, b), pen.grow(r, tp));
        return true;
      }
      case "TEXT":
      case "ATTRIB":
        this.text(into, e, t);
        return true;
      case "ATTDEF":
        return true;
      case "MTEXT":
        this.mtext(into, e, t);
        return true;
      case "POINT":
        if (e.position && finite(e.position.x, e.position.y)) pen.grow(...apply(outer, e.position.x, e.position.y));
        return true;
      case "DIMENSION": {
        const block = this.blocks.get(String(e.name ?? "").toUpperCase());
        if (block && depth < DEEPEST) {
          for (const inner of block) this.draw(into, inner, outer, depth + 1);
          return true;
        }
        const p1 = e.subDefinitionPoint1 ?? e.definitionPoint;
        const p2 = e.subDefinitionPoint2 ?? e.definitionPoint;
        if (p1 && p2) pen.line(outer, [[p1.x, p1.y], [p2.x, p2.y]]);
        if (e.textPoint) this.label(into, outer, e.textPoint.x, e.textPoint.y, 2.5, 0, dimText(e, undefined), 1, 1);
        return true;
      }
      case "INSERT": {
        const name = String(e.name ?? "").toUpperCase();
        const block = this.blocks.get(name);
        if (!block) return false;
        if (depth >= DEEPEST) return true;
        const base = this.bases.get(name) ?? { x: 0, y: 0 };
        const ins = e.insertionPoint ?? { x: 0, y: 0 };
        const cols = Math.min(100, Math.max(1, e.columnCount ?? 1));
        const rows = Math.min(100, Math.max(1, e.rowCount ?? 1));
        for (let r = 0; r < rows; r++)
          for (let c = 0; c < cols; c++) {
            const local = mul(mul(mul(mul(move(ins.x, ins.y), turn(e.rotation ?? 0)), move(c * (e.columnSpacing ?? 0), r * (e.rowSpacing ?? 0))), scale(e.xScale || 1, e.yScale || 1)), move(-base.x, -base.y));
            for (const inner of block) this.draw(into, inner, mul(t, local), depth + 1);
          }
        for (const a of e.attribs ?? []) this.draw(into, a, outer, depth + 1);
        return true;
      }
      case "VIEWPORT":
        return true;
      default:
        return false;
    }
  }
}

/** DXF says closed with 1, a DWG's LWPOLYLINE with 512. */
const isClosed = (e: E) => ((e.flag ?? 0) & (e.type === "LWPOLYLINE" ? 513 : 1)) !== 0;

const UNITS: Record<number, string> = { 1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m", 14: "dm" };

/** Points along a B-spline, from its fit points when it has them. */
function splinePoints(e: E): [number, number][] {
  const fit: P[] = e.fitPoints ?? [];
  const ctrl: P[] = e.controlPoints ?? [];
  const p = e.degree ?? 3;
  const knots: number[] = e.knots ?? [];
  if (ctrl.length < 2 || knots.length !== ctrl.length + p + 1) return fit.map((q) => [q.x, q.y]);
  const w: number[] = e.weights?.length === ctrl.length ? e.weights : ctrl.map(() => 1);
  const lo = knots[p]!;
  const hi = knots[knots.length - p - 1]!;
  const steps = Math.min(2000, ctrl.length * 16);
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const u = lo + ((hi - lo) * i) / steps;
    let k = p;
    while (k < ctrl.length - 1 && u >= knots[k + 1]!) k++;
    // de Boor, with weights
    const d = Array.from({ length: p + 1 }, (_, j) => {
      const c = ctrl[k - p + j]!;
      const wj = w[k - p + j]!;
      return [c.x * wj, c.y * wj, wj];
    });
    for (let r = 1; r <= p; r++)
      for (let j = p; j >= r; j--) {
        const a0 = knots[j + k - p]!;
        const a1 = knots[j + 1 + k - r]!;
        const alpha = a1 === a0 ? 0 : (u - a0) / (a1 - a0);
        d[j] = d[j]!.map((v, n) => (1 - alpha) * d[j - 1]![n]! + alpha * v);
      }
    const [x, y, ww] = d[p]!;
    out.push([x! / ww!, y! / ww!]);
  }
  return out;
}

function hatchPath(pen: Pen, t: T, path: any) {
  if (path.vertices) {
    const vs = path.vertices;
    if (!vs.length) return;
    pen.to(t, vs[0].x, vs[0].y, true);
    for (let i = 0; i < vs.length; i++) {
      const q = vs[(i + 1) % vs.length];
      if (i === vs.length - 1 && !path.isClosed) break;
      pen.bulge(t, [vs[i].x, vs[i].y], [q.x, q.y], path.hasBulge ? vs[i].bulge : 0);
    }
    pen.d.push("Z");
    return;
  }
  let first = true;
  for (const edge of path.edges ?? []) {
    if (edge.start && edge.end) {
      pen.to(t, edge.start.x, edge.start.y, first);
      pen.to(t, edge.end.x, edge.end.y, false);
    } else if (edge.center && edge.radius) {
      const span = arcSpan(edge.startAngle, edge.endAngle);
      pen.arc(t, edge.center.x, edge.center.y, edge.radius, edge.isCCW === false ? -edge.startAngle : edge.startAngle, edge.isCCW === false ? -span : span, first);
    } else if (edge.controlPoints) {
      pen.line(t, splinePoints({ ...edge, type: "SPLINE", handle: "" }));
    }
    first = false;
  }
  if (!first) pen.d.push("Z");
}

/** What a dimension shows: the words of its block, or its measurement. */
function dimText(e: E, shown: string | undefined): string {
  if (shown?.trim()) return shown.trim();
  let m = e.measurement;
  if (!m) {
    const a = e.subDefinitionPoint1;
    const b = e.subDefinitionPoint2;
    if (a && b) {
      const type = (e.dimensionType ?? 0) & 15;
      const r = e.rotationAngle ?? 0;
      m = type === 0 ? Math.abs((b.x - a.x) * Math.cos(r) + (b.y - a.y) * Math.sin(r)) : Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  const value = m ? fmt(m) : "";
  const text = plain(e.text ?? "");
  return (!text || text === "<>" ? value : text.replace("<>", value)).trim();
}

const NAMES: Record<string, Kind> = {
  LINE: "line", CIRCLE: "circle", ARC: "arc", ELLIPSE: "ellipse", LWPOLYLINE: "poly", POLYLINE2D: "poly", POLYLINE3D: "poly", LEADER: "poly",
  SPLINE: "spline", TEXT: "text", MTEXT: "text", DIMENSION: "dim", INSERT: "insert", HATCH: "hatch", SOLID: "solid", TRACE: "solid", POINT: "point",
};

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** What is compared, where it is and what it is called. */
function describe(e: E, kind: Kind, drawn: Drawn): Pick<Part, "g" | "at" | "value" | "label"> {
  const [l, b, r, t] = drawn.pen.box;
  const w = r - l;
  const h = t - b;
  const words = drawn.labels.map((x) => x.s).join(" ");
  switch (kind) {
    case "line": {
      const { startPoint: s, endPoint: en } = e;
      const len = Math.hypot(en.x - s.x, en.y - s.y);
      // the same line drawn the other way round
      const [p, q] = s.x < en.x || (s.x === en.x && s.y <= en.y) ? [s, en] : [en, s];
      return { g: [p.x, p.y, q.x, q.y], at: [(s.x + en.x) / 2, (s.y + en.y) / 2], value: `${fmt(len)} long`, label: `Line ${fmt(len)} long` };
    }
    case "circle":
      return { g: [e.center.x, e.center.y, e.radius], at: [e.center.x, e.center.y], value: `Ø${fmt(2 * e.radius)}`, label: `Circle Ø${fmt(2 * e.radius)}` };
    case "arc": {
      const deg = (((e.endAngle - e.startAngle) * 180) / Math.PI + 360) % 360 || 360;
      return { g: [e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle], at: [e.center.x, e.center.y], value: `R${fmt(e.radius)}`, label: `Arc R${fmt(e.radius)}, ${fmt(deg)}°` };
    }
    case "ellipse":
      return { g: [e.center.x, e.center.y, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle], at: [e.center.x, e.center.y], value: `${fmt(w)} × ${fmt(h)}`, label: `Ellipse ${fmt(w)} × ${fmt(h)}` };
    case "poly": {
      const vs = (e.vertices ?? []) as (P & { bulge?: number })[];
      const closed = isClosed(e);
      const g = vs.flatMap((v) => [v.x, v.y, v.bulge ?? 0]);
      if (closed) return { g: [1, ...g], at: [l, b], value: `${fmt(w)} × ${fmt(h)}`, label: `Outline ${fmt(w)} × ${fmt(h)}` };
      let len = 0;
      for (let i = 1; i < vs.length; i++) len += Math.hypot(vs[i]!.x - vs[i - 1]!.x, vs[i]!.y - vs[i - 1]!.y);
      return { g: [0, ...g], at: [l, b], value: `${fmt(len)} long`, label: `Polyline ${fmt(len)} long` };
    }
    case "spline":
      return { g: [...(e.controlPoints ?? []), ...(e.fitPoints ?? [])].flatMap((p: P) => [p.x, p.y]), at: [l, b], value: `${fmt(w)} × ${fmt(h)}`, label: `Curve ${fmt(w)} × ${fmt(h)}` };
    case "text": {
      const p = (e.type === "MTEXT" ? e.insertionPoint : e.startPoint) ?? { x: 0, y: 0 };
      const s = (e.type === "MTEXT" ? unformatted(e.text) : plain(e.text)).replace(/\s+/g, " ");
      return { g: [p.x, p.y, e.textHeight ?? 0, e.rotation ?? 0, s], at: [p.x, p.y], value: `“${s.slice(0, 80)}”`, label: `Text “${s.slice(0, 80)}”` };
    }
    case "dim": {
      const s = dimText(e, words);
      const pts = [e.definitionPoint, e.subDefinitionPoint1, e.subDefinitionPoint2, e.centerPoint].filter(Boolean) as P[];
      return { g: [(e.dimensionType ?? 0) & 15, ...pts.flatMap((p) => [p.x, p.y]), s], at: e.textPoint ? [e.textPoint.x, e.textPoint.y] : [l, b], value: s, label: `Dimension ${s}` };
    }
    case "insert": {
      const name = String(e.name ?? "");
      const ins = e.insertionPoint ?? { x: 0, y: 0 };
      const attribs = (e.attribs ?? []).map((a: E) => plain(a.text));
      const sized = (e.xScale ?? 1) !== 1 || (e.yScale ?? 1) !== 1 ? ` at ${fmt(e.xScale ?? 1)}×` : "";
      const named = name.startsWith("*") ? "Group" : `Block “${name}”`;
      return { g: [name, ins.x, ins.y, e.xScale ?? 1, e.yScale ?? 1, e.rotation ?? 0, ...attribs], at: [ins.x, ins.y], value: `${name}${sized}${attribs.length ? ` ${attribs.join(", ")}` : ""}`, label: `${named}${sized}` };
    }
    case "hatch":
    case "solid":
      return { g: [e.patternName ?? "", ...drawn.fills, ...drawn.pen.d].map((x) => (typeof x === "string" ? x : r6(x))), at: [l, b], value: `${fmt(w)} × ${fmt(h)}`, label: `${kind === "hatch" ? "Hatch" : "Filled area"} ${fmt(w)} × ${fmt(h)}` };
    case "point":
      return { g: [e.position?.x ?? 0, e.position?.y ?? 0], at: [e.position?.x ?? 0, e.position?.y ?? 0], value: "", label: "Point" };
  }
}

/** The part of a parsed file that can be read, or an error that says why not. */
export async function parse(bytes: ArrayBuffer, dxf: boolean): Promise<Parsed> {
  const raw = dxf ? dxfLayers(bytes) : new Map<string, RawLayer>();
  const lib = await LibreDwg.create();
  const data = lib.dwg_read_data(bytes, dxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (!data) throw new Error(`This ${dxf ? "DXF" : "DWG"} file can't be read. It may be broken or of a version that isn't supported; saving it again as DWG 2018 or older, or as DXF, can help.`);
  let db: any;
  try {
    db = lib.convert(data);
  } finally {
    lib.dwg_free(data);
  }
  const reader = new Reader(db, raw);
  const model = reader.blocks.get("*MODEL_SPACE");
  const all: E[] = model?.length ? model : (db.entities ?? []);
  const parts: Part[] = [];
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  let cut: number | undefined;
  for (const [i, e] of all.entries()) {
    const kind = NAMES[e.type];
    if (!kind) {
      if (e.type !== "VIEWPORT") reader.skip(e.type);
      continue;
    }
    if (parts.length >= MOST_PARTS) {
      cut = all.length - i;
      break;
    }
    const drawn: Drawn = { pen: new Pen(reader.work), labels: [], fills: [] };
    try {
      if (!reader.draw(drawn, e, I, 0)) {
        reader.skip(e.type);
        continue;
      }
    } catch (error) {
      if (!(error instanceof TooMuch)) {
        reader.skip(e.type);
        continue;
      }
      cut = all.length - i;
      break;
    }
    const b = drawn.pen.box;
    if (!(b[0] <= b[2])) continue; // nothing to see, such as an empty text
    const described = describe(e, kind, drawn);
    // parts on layers that are off are read too: the page hides them, and a layer turned off in one
    // drawing is one change rather than all that is on it
    const layer = String(e.layer ?? "0");
    const known = reader.layers.get(layer.toUpperCase());
    if (known) known.parts++;
    else reader.layers.set(layer.toUpperCase(), { name: layer, aci: 7, color: aciColor(7), lineType: "", on: true, parts: 1 });
    parts.push({
      h: String(e.handle),
      k: kind,
      layer: known?.name ?? layer,
      d: drawn.pen.d.join(""),
      ...(drawn.labels.length && { t: drawn.labels }),
      ...(drawn.fills.length && { fill: drawn.fills.join("") }),
      box: b.map((n) => Number(num(n))) as Box,
      ...described,
      g: described.g.map((x) => (typeof x === "number" ? r6(x) : x)),
      at: [r6(described.at[0]), r6(described.at[1])],
    });
    box[0] = Math.min(box[0], b[0]);
    box[1] = Math.min(box[1], b[1]);
    box[2] = Math.max(box[2], b[2]);
    box[3] = Math.max(box[3], b[3]);
  }
  if (!parts.length) throw new Error(`There is nothing in this file's model space that can be compared${Object.keys(reader.skipped).length ? ` (it has only ${Object.keys(reader.skipped).join(", ")})` : ""}.`);
  return { v: PARSER, parts, layers: [...reader.layers.values()], box, skipped: reader.skipped, ...(cut && { cut }), ...(reader.units && { units: reader.units }) };
}
