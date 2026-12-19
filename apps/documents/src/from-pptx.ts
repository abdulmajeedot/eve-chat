import { HEIGHT, WIDTH } from "../shared/tools.ts";
import { chartSvg } from "./charts.ts";
import { all, attr, bulletStyle, type Color, colorIn, css, esc, fontStack, hex, isOn, isWeb, type Item, kid, kids, listHtml, type Look, num, Package, type Relation, round, type Run, runsHtml, type Scheme, shared, signOf, styleAttr, styled, without } from "./office.ts";
import { customPath, presetPath, radius } from "./shapes.ts";

/**
 * A PowerPoint file as HTML slides. Everything stays where it was, as a box at a fixed place, but text
 * is text, lists are lists and tables are tables, so that you and an agent can go on with it.
 */

const MOST_SLIDES = 300;
/** In EMU; a point has 12,700. */
const POINT = 12_700;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  turn: number;
  flipH: boolean;
  flipV: boolean;
}
/** From the units inside a group to those of the slide. */
interface Frame {
  x: number;
  y: number;
  sx: number;
  sy: number;
}
interface Part {
  path: string;
  root: Element;
  relations: Map<string, Relation>;
}
interface Theme {
  colors: Map<string, [number, number, number]>;
  fonts: { major: string; minor: string };
  fills: Element[];
  backs: Element[];
  lines: Element[];
}
interface Context {
  part: Part;
  theme: Theme;
  scheme: Scheme;
  layout?: Part;
  master?: Part;
  number: number;
  /** what a:grpFill means */
  group?: string;
}

const BLACK: Color = { rgb: [0, 0, 0], alpha: 1 };
/** What a part of a fixed-place slide looks like when nothing is said. */
const STYLE = (look: Look) => `section { display: block; padding: 0; ${styled(look)} }
.box { position: absolute; display: flex; flex-direction: column; overflow-wrap: break-word }
.box > svg { position: absolute; left: 0; top: 0; max-width: none; overflow: visible }
.box > :not(svg) { position: relative }
.box > img { width: 100%; height: 100%; max-width: none; max-height: none; object-fit: fill }
.box :is(h1, h2, h3, p, li, ul, ol, table) { margin: 0; font-size: inherit; line-height: inherit; text-wrap: wrap }
.box :is(h1, h2, h3) { font-weight: inherit }
.box li + li, .box li > :is(ul, ol) { margin-top: 0 }
.box th { color: inherit; font-weight: inherit; text-align: inherit }
.box :is(th, td) { border: 0; padding: 0; vertical-align: top }`;

export async function fromPptx(file: File) {
  const zip = await Package.open(file, "ppt/presentation.xml");
  return new Deck(zip).convert();
}

/** A CSS background for a shape in an SVG, which says gradients and pictures in its own way. */
function svgFill(fill: string, id: string, path: string, w: number, h: number): { defs: string; under: string; fill: string } {
  const picture = /^url\(([^)]+)\)/.exec(fill)?.[1];
  if (picture) return { defs: `<clipPath id="${id}c"><path d="${path}"/></clipPath>`, under: `<image href="${picture}" width="${w}" height="${h}" preserveAspectRatio="none" clip-path="url(#${id}c)"/>`, fill: "none" };
  const stops = [...fill.matchAll(/(#[0-9a-f]{6}|rgb\([^)]*\)) ([\d.]+)%/g)].map(([, color, at]) => `<stop offset="${at}%" stop-color="${color}"/>`).join("");
  if (!stops) return { defs: "", under: "", fill: fill.startsWith("repeating") ? (/#[0-9a-f]{6}/.exec(fill)?.[0] ?? "none") : fill };
  if (fill.startsWith("radial")) return { defs: `<radialGradient id="${id}f">${stops}</radialGradient>`, under: "", fill: `url(#${id}f)` };
  const turn = (Number(/\((\d+)deg/.exec(fill)?.[1] ?? 180) * Math.PI) / 180;
  const [x, y] = [Math.sin(turn) / 2, -Math.cos(turn) / 2].map((n) => Math.round(n * 1000) / 1000) as [number, number];
  return { defs: `<linearGradient id="${id}f" x1="${0.5 - x}" y1="${0.5 - y}" x2="${0.5 + x}" y2="${0.5 + y}">${stops}</linearGradient>`, under: "", fill: `url(#${id}f)` };
}

/** PowerPoint says where a list starts, on every line of it. */
function numbered(items: Item[]) {
  const at: { n: number; from: number }[] = [];
  for (const item of items) {
    at.length = Math.min(at.length, item.level + 1);
    const before = at[item.level];
    at[item.level] = before && before.from === item.start && item.ordered ? { n: before.n + 1, from: item.start } : { n: item.start, from: item.start };
    item.start = at[item.level]!.n;
  }
}

class Deck {
  private k = 1;
  private left = 0;
  private top = 0;
  private base: Look = {};
  private defaults: Element | undefined;
  private tables: Element | undefined;
  private readonly parts = new Map<string, Promise<Part | undefined>>();
  private readonly themes = new Map<string, Promise<Theme>>();

  private readonly zip: Package;
  constructor(zip: Package) {
    this.zip = zip;
  }

  private part(path: string | undefined): Promise<Part | undefined> {
    if (!path) return Promise.resolve(undefined);
    let found = this.parts.get(path);
    if (!found) {
      found = (async () => {
        const doc = await this.zip.xml(path);
        return doc && { path, root: doc.documentElement, relations: await this.zip.relations(path) };
      })();
      this.parts.set(path, found);
    }
    return found;
  }
  private related = (part: Part | undefined, type: string) => this.part([...(part?.relations.values() ?? [])].find((r) => r.type === type && !r.outside)?.target);

  private theme(master: Part | undefined): Promise<Theme> {
    const path = [...(master?.relations.values() ?? [])].find((r) => r.type === "theme")?.target ?? "ppt/theme/theme1.xml";
    let found = this.themes.get(path);
    if (!found) {
      found = (async () => {
        const elements = kid((await this.zip.xml(path))?.documentElement, "themeElements");
        const format = kid(elements, "fmtScheme");
        const font = (name: string) => attr(kid(elements, "fontScheme", name, "latin"), "typeface") || "Calibri";
        return {
          colors: new Map(kids(kid(elements, "clrScheme")).flatMap((el) => {
            const color = colorIn(el, () => undefined);
            return color ? [[el.localName, color.rgb] as const] : [];
          })),
          fonts: { major: font("majorFont"), minor: font("minorFont") },
          fills: kids(kid(format, "fillStyleLst")),
          backs: kids(kid(format, "bgFillStyleLst")),
          lines: kids(kid(format, "lnStyleLst")),
        };
      })();
      this.themes.set(path, found);
    }
    return found;
  }

  async convert() {
    const main = (await this.part("ppt/presentation.xml"))!;
    const size = kid(main.root, "sldSz");
    const [w, h] = [num(size, "cx") || 12_192_000, num(size, "cy") || 6_858_000];
    this.k = Math.min(WIDTH / w, HEIGHT / h);
    this.left = (WIDTH - w * this.k) / 2;
    this.top = (HEIGHT - h * this.k) / 2;
    this.defaults = kid(main.root, "defaultTextStyle");
    this.tables = (await this.related(main, "tableStyles"))?.root;

    const paths = kids(kid(main.root, "sldIdLst"), "sldId").map((el) => main.relations.get(el.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? attr(el, "r:id") ?? "")?.target);
    if (!paths.length) throw new Error("There are no slides in this file.");
    if (paths.length > MOST_SLIDES) throw new Error(`This presentation has ${paths.length} slides. Up to ${MOST_SLIDES} can be opened.`);
    const first = await this.part(paths[0]);
    const theme = await this.theme(await this.related(await this.related(first, "slideLayout"), "slideMaster"));
    this.base = { "font-family": fontStack(theme.fonts.minor), "font-size": this.points(18), color: css({ rgb: theme.colors.get("dk1") ?? [0, 0, 0], alpha: 1 }), "font-weight": "400", "font-style": "normal", "text-decoration": "none", "text-align": "left", "line-height": "1.2", "letter-spacing": "normal" };

    const slides: string[] = [];
    for (const [i, path] of paths.entries()) {
      const slide = await this.part(path);
      // one that can't be read keeps its place
      slides.push(slide ? await this.slide(slide, i + 1) : `<section data-exact>\n<div class="box" style="left: 64px; top: 64px"><p>Slide ${i + 1} could not be read.</p></div>\n</section>`);
      // the page stays alive meanwhile
      await new Promise((done) => setTimeout(done, 0));
    }
    return { kind: "presentation" as const, format: "html" as const, source: slides.join("\n\n"), style: STYLE(this.base) };
  }

  private px = (emu: number) => emu * this.k;
  private points = (pt: number) => `${round(pt * POINT * this.k)}px`;

  // --- a slide

  private async slide(part: Part, number: number): Promise<string> {
    const layout = await this.related(part, "slideLayout");
    const master = await this.related(layout, "slideMaster");
    const theme = await this.theme(master);
    const map = new Map([...(kid(master?.root, "clrMap")?.attributes ?? [])].map((a) => [a.localName, a.value]));
    for (const own of [layout, part]) for (const a of kid(own?.root, "clrMapOvr", "overrideClrMapping")?.attributes ?? []) map.set(a.localName, a.value);
    const usual: Record<string, string> = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
    const scheme: Scheme = (name) => theme.colors.get(map.get(name) ?? usual[name] ?? name);
    const context: Context = { part, theme, scheme, number, ...(layout && { layout }), ...(master && { master }) };

    const from = [part, layout, master].filter((p) => p !== undefined);
    const look: Look = {};
    for (const own of from) {
      const bg = kid(own.root, "cSld", "bg");
      if (!bg) continue;
      const fill = await this.background(bg, { ...context, part: own });
      if (fill) look.background = fill;
      break;
    }
    const text = scheme("tx1");
    if (text && css({ rgb: text, alpha: 1 }) !== this.base.color) look.color = css({ rgb: text, alpha: 1 });

    const out: string[] = [];
    const whole: Frame = { x: 0, y: 0, sx: 1, sy: 1 };
    const behind = attr(part.root, "showMasterSp") !== "0";
    if (behind && layout && attr(layout.root, "showMasterSp") !== "0" && master) out.push(...(await this.tree(kid(master.root, "cSld", "spTree"), { ...context, part: master }, whole, true)));
    if (behind && layout) out.push(...(await this.tree(kid(layout.root, "cSld", "spTree"), { ...context, part: layout }, whole, true)));
    out.push(...(await this.tree(kid(part.root, "cSld", "spTree"), context, whole, false)));

    const notes = await this.related(part, "notesSlide");
    const spoken = all(kid(notes?.root, "cSld", "spTree"), "sp")
      .filter((sp) => attr(kid(sp, "nvSpPr", "nvPr", "ph"), "type") === "body")
      .flatMap((sp) => kids(kid(sp, "txBody"), "p").map((p) => all(p, "t").map((t) => t.textContent).join("")))
      .filter((line) => line.trim());
    if (spoken.length) out.push(`<aside class="notes">${spoken.map((line) => `<p>${esc(line)}</p>`).join("")}</aside>`);
    return `<section data-exact${styleAttr(look)}>\n${out.join("\n")}\n</section>`;
  }

  private async background(bg: Element, context: Context): Promise<string | undefined> {
    const own = kid(bg, "bgPr");
    if (own) return this.fill(own, context, undefined);
    const ref = kid(bg, "bgRef");
    return this.themed(ref, context);
  }
  /** A fill that only says which one of the theme it is. */
  private async themed(ref: Element | undefined, context: Context): Promise<string | undefined> {
    const idx = num(ref, "idx") ?? 0;
    if (!ref || !idx || idx === 1000) return;
    const el = idx > 1000 ? context.theme.backs[idx - 1001] : context.theme.fills[idx - 1];
    if (!el) return;
    return this.fillOf(el, { ...context, part: { ...context.part, relations: new Map() } }, colorIn(ref, context.scheme));
  }

  /** A CSS background, "" for none, or undefined when nothing is said about it. */
  private async fill(el: Element | undefined, context: Context, own: Color | undefined): Promise<string | undefined> {
    const said = kids(el).find((child) => /^(?:no|solid|grad|blip|patt|grp)Fill$/.test(child.localName));
    return said && this.fillOf(said, context, own);
  }
  private async fillOf(el: Element, context: Context, own: Color | undefined): Promise<string | undefined> {
    const color = (of: Element | undefined) => colorIn(of, context.scheme, own);
    switch (el.localName) {
      case "noFill":
        return "";
      case "grpFill":
        return context.group ?? "";
      case "solidFill": {
        const found = color(el);
        return found && css(found);
      }
      case "pattFill": {
        const [front, back] = [color(kid(el, "fgClr")), color(kid(el, "bgClr"))];
        return front && back ? `repeating-linear-gradient(45deg, ${css(front)} 0 2px, ${css(back)} 2px 8px)` : undefined;
      }
      case "gradFill": {
        const stops = kids(kid(el, "gsLst"), "gs")
          .map((gs) => ({ at: (num(gs, "pos") ?? 0) / 1000, color: color(gs) }))
          .filter((stop) => stop.color)
          .sort((a, b) => a.at - b.at)
          .map((stop) => `${css(stop.color!)} ${round(stop.at)}%`);
        if (stops.length < 2) return stops[0]?.split(" ")[0];
        if (kid(el, "path")) return `radial-gradient(circle, ${stops.join(", ")})`;
        return `linear-gradient(${Math.round((num(kid(el, "lin"), "ang") ?? 5_400_000) / 60_000 + 90) % 360}deg, ${stops.join(", ")})`;
      }
      case "blipFill": {
        const data = await this.picture(el, context);
        return data && `url(${data}) center / ${kid(el, "tile") ? "auto" : "100% 100% no-repeat"}`;
      }
    }
  }
  private picture(el: Element, { part }: Context): Promise<string | undefined> {
    const id = kid(el, "blip")?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed") ?? "";
    const relation = part.relations.get(id);
    const crop = kid(el, "srcRect");
    const sides = ["l", "t", "r", "b"].map((side) => (num(crop, side) ?? 0) / 100_000) as [number, number, number, number];
    return relation && !relation.outside ? this.zip.picture(relation.target, sides) : Promise.resolve(undefined);
  }

  private line(el: Element | undefined, ref: Element | undefined, context: Context): { width: number; color: string; dash: string; ends: [boolean, boolean] } | undefined {
    const idx = num(ref, "idx") ?? 0;
    const usual = idx ? context.theme.lines[idx - 1] : undefined;
    if (kid(el, "noFill") || (!usual && !kid(el, "solidFill") && !kid(el, "gradFill"))) return;
    const own = colorIn(ref, context.scheme);
    const of = (ln: Element | undefined) => colorIn(kid(ln, "solidFill"), context.scheme, own) ?? colorIn(kid(ln, "gradFill", "gsLst", "gs"), context.scheme, own);
    const color = of(el) ?? own ?? of(usual);
    if (!color || color.alpha < 0.01) return;
    const end = (name: string) => !/^(?:none)?$/.test(attr(kid(el, name), "type") ?? "");
    return { width: Math.max(1, round(this.px(num(el, "w") ?? num(usual, "w") ?? 9525))), color: css(color), dash: attr(kid(el, "prstDash") ?? kid(usual, "prstDash"), "val") ?? "solid", ends: [end("headEnd"), end("tailEnd")] };
  }

  // --- what is on it

  /** `behind`: the things of a layout or master, where placeholders are only examples. */
  private async tree(el: Element | undefined, context: Context, frame: Frame, behind: boolean): Promise<string[]> {
    const out: string[] = [];
    for (const given of kids(el)) {
      let child: Element | undefined = given;
      // what old programs show instead is easier to read than what new ones can do
      if (given.localName === "AlternateContent") child = kids(kid(given, "Fallback"))[0] ?? kids(kid(given, "Choice"))[0];
      if (!child || attr(kids(kids(child)[0], "cNvPr")[0], "hidden") === "1") continue;
      const html = await this.thing(child, context, frame, behind).catch(() => undefined);
      if (html) out.push(html);
    }
    return out;
  }

  private async thing(el: Element, context: Context, frame: Frame, behind: boolean): Promise<string | undefined> {
    const ph = kid(kids(el)[0], "nvPr", "ph");
    if (behind && ph) return;
    switch (el.localName) {
      case "sp":
      case "cxnSp":
        return this.shape(el, ph, context, frame);
      case "pic":
        return this.pic(el, ph, context, frame);
      case "graphicFrame":
        return this.graphic(el, context, frame);
      case "grpSp": {
        const props = kid(el, "grpSpPr");
        const xfrm = kid(props, "xfrm");
        const [off, ext, chOff, chExt] = ["off", "ext", "chOff", "chExt"].map((name) => kid(xfrm, name));
        const sx = (num(ext, "cx") ?? 1) / (num(chExt, "cx") || num(ext, "cx") || 1);
        const sy = (num(ext, "cy") ?? 1) / (num(chExt, "cy") || num(ext, "cy") || 1);
        const inner: Frame = { sx: frame.sx * sx, sy: frame.sy * sy, x: frame.x + frame.sx * ((num(off, "x") ?? 0) - (num(chOff, "x") ?? 0) * sx), y: frame.y + frame.sy * ((num(off, "y") ?? 0) - (num(chOff, "y") ?? 0) * sy) };
        const group = (await this.fill(props, context, undefined)) ?? context.group;
        const parts = await this.tree(el, { ...context, ...(group !== undefined && { group }) }, inner, behind);
        const turn = (num(xfrm, "rot") ?? 0) / 60_000;
        if (!parts.length) return;
        if (!turn) return parts.join("\n");
        // turned as one, around its middle
        const box = this.place({ x: num(off, "x") ?? 0, y: num(off, "y") ?? 0, w: num(ext, "cx") ?? 0, h: num(ext, "cy") ?? 0, turn, flipH: false, flipV: false }, frame);
        const origin = `${round(box.x + box.w / 2)}px ${round(box.y + box.h / 2)}px`;
        return `<div style="position: absolute; left: 0; top: 0; transform: rotate(${round(turn)}deg); transform-origin: ${origin}">\n${parts.join("\n")}\n</div>`;
      }
    }
  }

  /** The same placeholder on the layout and the master, from which a slide takes what it doesn't say. */
  private above(ph: Element | undefined, { layout, master }: Context): Element[] {
    if (!ph) return [];
    const type = attr(ph, "type") ?? "body";
    const idx = attr(ph, "idx");
    const family = (t: string) => (/title/i.test(t) ? "title" : /^(?:dt|ftr|sldNum|hdr)$/.test(t) ? t : "body");
    const find = (part: Part | undefined, fits: (other: Element) => boolean) => kids(kid(part?.root, "cSld", "spTree"), "sp").find((sp) => {
      const other = kid(sp, "nvSpPr", "nvPr", "ph");
      return other && fits(other);
    });
    const kind = (other: Element) => attr(other, "type") ?? "body";
    const mid = (idx && find(layout, (o) => attr(o, "idx") === idx)) || find(layout, (o) => kind(o) === type) || find(layout, (o) => family(kind(o)) === family(type) && family(type) !== "body");
    const top = find(master, (o) => family(kind(o)) === family(mid ? (attr(kid(mid, "nvSpPr", "nvPr", "ph"), "type") ?? type) : type));
    return [mid, top].filter((sp) => sp !== undefined);
  }

  private boxOf(xfrm: Element | undefined, frame: Frame): Box | undefined {
    const [off, ext] = [kid(xfrm, "off"), kid(xfrm, "ext")];
    if (!off || !ext) return;
    return this.place({ x: num(off, "x") ?? 0, y: num(off, "y") ?? 0, w: num(ext, "cx") ?? 0, h: num(ext, "cy") ?? 0, turn: (num(xfrm, "rot") ?? 0) / 60_000, flipH: attr(xfrm, "flipH") === "1", flipV: attr(xfrm, "flipV") === "1" }, frame);
  }
  private place = (box: Box, f: Frame): Box => ({ ...box, x: this.left + this.px(f.x + box.x * f.sx), y: this.top + this.px(f.y + box.y * f.sy), w: this.px(box.w * f.sx), h: this.px(box.h * f.sy) });
  private placed = ({ x, y, w, h, turn }: Box): Look => ({ left: `${round(x)}px`, top: `${round(y)}px`, width: `${round(w)}px`, height: `${round(h)}px`, ...(turn && { transform: `rotate(${round(turn)}deg)` }) });

  private async shape(el: Element, ph: Element | undefined, context: Context, frame: Frame): Promise<string | undefined> {
    const above = this.above(ph, context);
    const props = [el, ...above].map((sp) => kid(sp, "spPr"));
    const style = kid(el, "style");
    const box = props.map((p) => this.boxOf(kid(p, "xfrm"), frame)).find(Boolean);
    const body = kid(el, "txBody");
    if (!box) return;

    let fill: string | undefined;
    for (const own of props) if ((fill = await this.fill(own, context, undefined)) !== undefined) break;
    fill ??= await this.themed(kid(style, "fillRef"), context);
    const line = this.line(props.map((p) => kid(p, "ln")).find(Boolean), kid(style, "lnRef"), context);
    const text = body && (await this.text(body, above, ph, style, context));
    // an empty placeholder only says "click to add text"
    if (!text?.html && !fill && !line) return;

    const look: Look = this.placed(box);
    const geometry = kid(props[0], "custGeom") ?? props.map((p) => kid(p, "prstGeom")).find(Boolean);
    const name = geometry?.localName === "custGeom" ? "custom" : (attr(geometry, "prst") ?? "rect");
    const path = !geometry ? undefined : name === "custom" ? { d: customPath(geometry, box.w / this.k, box.h / this.k, this.k) } : presetPath(name, geometry, box.w, box.h);
    const inner: string[] = [];
    if (path?.d && (fill || line)) {
      const flat = (path as { open?: boolean }).open;
      const id = `g${crypto.randomUUID().slice(0, 8)}`;
      const paint = fill && !flat ? svgFill(fill, id, path.d, round(box.w), round(box.h)) : { defs: "", under: "", fill: "none" };
      const marker = line?.ends.some(Boolean) ? `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="${line.color}"/></marker>` : "";
      const turned = box.flipH || box.flipV ? ` transform="translate(${box.flipH ? round(box.w) : 0} ${box.flipV ? round(box.h) : 0}) scale(${box.flipH ? -1 : 1} ${box.flipV ? -1 : 1})"` : "";
      const stroke = line ? ` stroke="${line.color}" stroke-width="${line.width}"${line.dash === "solid" ? "" : ` stroke-dasharray="${/ot$/i.test(line.dash) && !/dash/i.test(line.dash) ? `${line.width} ${line.width * 2}` : `${line.width * 4} ${line.width * 3}`}"`}${line.ends[0] ? ` marker-start="url(#${id})"` : ""}${line.ends[1] ? ` marker-end="url(#${id})"` : ""}` : "";
      const defs = paint.defs || marker ? `<defs>${paint.defs}${marker}</defs>` : "";
      // it grows with its box; a line has only one direction to grow in
      const [w, h] = [Math.max(1, round(box.w)), Math.max(1, round(box.h))];
      inner.push(`<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none" style="width: ${w > 1 ? "100%" : "1px"}; height: ${h > 1 ? "100%" : "1px"}">${defs}<g${turned}>${paint.under}<path d="${path.d}" fill="${paint.fill}"${stroke}${stroke && ' vector-effect="non-scaling-stroke"'}/></g></svg>`);
    } else if (!path) {
      if (fill) look.background = fill;
      if (line) look.border = `${line.width}px ${line.dash === "solid" ? "solid" : /ot$/i.test(line.dash) && !/dash/i.test(line.dash) ? "dotted" : "dashed"} ${line.color}`;
      const round_ = geometry && radius(name, geometry, box.w, box.h);
      if (round_) look["border-radius"] = round_;
    }
    const shadow = kid(props[0], "effectLst", "outerShdw");
    const dark = colorIn(shadow, context.scheme);
    if (dark && fill && !path) {
      const [far, way] = [this.px(num(shadow, "dist") ?? 0), ((num(shadow, "dir") ?? 0) / 60_000) * (Math.PI / 180)];
      look["box-shadow"] = `${round(far * Math.cos(way))}px ${round(far * Math.sin(way))}px ${round(this.px(num(shadow, "blurRad") ?? 0))}px ${css(dark)}`;
    }
    const own = text?.html ? this.boxOf(kid(el, "txXfrm"), frame) : undefined;
    if (text?.html && own) {
      // in SmartArt the text has a place of its own
      return `<div class="box"${styleAttr(look)}>${inner.join("")}</div>\n<div class="box"${styleAttr({ ...this.placed(own), ...text.box })}>${text.html}</div>`;
    }
    if (text?.html) {
      Object.assign(look, text.box);
      inner.push(text.html);
    }
    return `<div class="box"${styleAttr(look)}>${inner.join("")}</div>`;
  }

  private async pic(el: Element, ph: Element | undefined, context: Context, frame: Frame): Promise<string | undefined> {
    const props = kid(el, "spPr");
    const box = [props, ...this.above(ph, context).map((sp) => kid(sp, "spPr"))].map((p) => this.boxOf(kid(p, "xfrm"), frame)).find(Boolean);
    if (!box) return;
    const fill = kid(el, "blipFill");
    const data = fill && (await this.picture(fill, context));
    const said = kid(kids(el)[0], "cNvPr");
    // a file name says nothing
    const alt = [attr(said, "descr"), attr(said, "title")].find((words) => words && !/\.(?:png|jpe?g|gif|emf|wmf)$/i.test(words)) ?? "";
    const look = this.placed(box);
    const geometry = kid(props, "prstGeom");
    const round_ = geometry && radius(attr(geometry, "prst") ?? "", geometry, box.w, box.h);
    const line = this.line(kid(props, "ln"), undefined, context);
    if (line) look.border = `${line.width}px solid ${line.color}`;
    if (round_) Object.assign(look, { "border-radius": round_, overflow: "hidden" });
    const alpha = num(kid(fill, "blip", "alphaModFix"), "amt");
    if (alpha !== undefined && alpha < 100_000) look.opacity = String(alpha / 100_000);
    if (box.flipH || box.flipV) look.transform = `${look.transform ?? ""} scale(${box.flipH ? -1 : 1}, ${box.flipV ? -1 : 1})`.trim();
    return `<div class="box"${styleAttr(look)}><img${data ? ` src="${data}"` : ""} alt="${esc(alt || (data ? "" : "A picture of a kind that can't be shown"))}"></div>`;
  }

  private async graphic(el: Element, context: Context, frame: Frame): Promise<string | undefined> {
    const box = this.boxOf(kid(el, "xfrm"), frame);
    const data = kid(el, "graphic", "graphicData");
    if (!box || !data) return;
    const table = kid(data, "tbl");
    if (table) return this.table(table, box, context);
    const what = kids(data)[0];
    const id = (name: string, on = what) => [...(on?.attributes ?? [])].find((a) => a.localName === name)?.value ?? "";
    if (what?.localName === "chart") {
      const target = context.part.relations.get(id("id"));
      const doc = target && (await this.zip.xml(target.target));
      const ink = css({ rgb: context.scheme("tx1") ?? BLACK.rgb, alpha: 1 });
      const said = num(all(kid(doc?.documentElement, "txPr"), "defRPr")[0], "sz");
      const svg = doc && chartSvg(doc, context.scheme, box.w, box.h, ink, said ? (said / 100) * POINT * this.k : Math.max(10, Math.min(16, box.h / 22)));
      return `<div class="box"${styleAttr(this.placed(box))}>${svg ?? `<img alt="A chart of a kind that can't be shown">`}</div>`;
    }
    // SmartArt keeps a drawing of itself
    if (what?.localName === "relIds") {
      const model = context.part.relations.get(id("dm"));
      const own = model && (await this.part(model.target));
      const ref = attr(all(own?.root, "dataModelExt")[0], "relId");
      const drawing = await this.part(context.part.relations.get(ref ?? "")?.target ?? model?.target.replace(/data(\d*\.xml)$/, "drawing$1"));
      const tree = kid(drawing?.root, "spTree");
      if (drawing && tree) return (await this.tree(tree, { ...context, part: drawing }, { ...frame, x: frame.x + (num(kid(el, "xfrm", "off"), "x") ?? 0) * frame.sx, y: frame.y + (num(kid(el, "xfrm", "off"), "y") ?? 0) * frame.sy }, false)).join("\n");
    }
    // an embedded file shows its picture
    const pic = all(data, "pic")[0];
    const fill = kid(pic, "blipFill");
    const shown = fill && (await this.picture(fill, context));
    return `<div class="box"${styleAttr(this.placed(box))}><img${shown ? ` src="${shown}"` : ""} alt="${shown ? "" : "An embedded object that can't be shown"}"></div>`;
  }

  // --- text

  private async text(body: Element, above: Element[], ph: Element | undefined, style: Element | undefined, context: Context): Promise<{ html: string; box: Look } | undefined> {
    const paragraphs = kids(body, "p");
    if (!paragraphs.some((p) => all(p, "t").some((t) => t.textContent) || all(p, "fld").length)) return;
    const type = attr(ph, "type") ?? (ph ? "body" : "");
    const title = /title/i.test(type);
    const bodies = [body, ...above.map((sp) => kid(sp, "txBody"))].map((b) => kid(b, "bodyPr"));
    const said = (name: string) => bodies.map((b) => attr(b, name)).find((v) => v !== undefined);
    const styles = kid(context.master?.root, "txStyles");
    // from the most general to the most particular
    const lists = [this.defaults, ph ? kid(styles, title ? "titleStyle" : /^(?:dt|ftr|sldNum|hdr)$/.test(type) ? "otherStyle" : "bodyStyle") : kid(styles, "otherStyle"), ...above.map((sp) => kid(sp, "txBody", "lstStyle")).reverse(), kid(body, "lstStyle")];
    const font = kid(style, "fontRef");
    const ink = colorIn(font, context.scheme);
    const fit = kid(bodies[0], "normAutofit");
    const scale = (num(fit, "fontScale") ?? 100_000) / 100_000;
    const tighter = (num(fit, "lnSpcReduction") ?? 0) / 100_000;

    const lines = paragraphs.map((p, i) => this.paragraph(p, lists, ink, context, scale, tighter, i === 0));
    const common = shared(lines.map((line) => line.look));
    const vertical = attr(bodies[0], "vert");
    const inset = (name: string, usual: number) => `${round(this.px(Number(said(name) ?? usual)))}px`;
    const anchor = said("anchor");
    const box: Look = {
      padding: `${inset("tIns", 45_720)} ${inset("rIns", 91_440)} ${inset("bIns", 45_720)} ${inset("lIns", 91_440)}`.replace(/^(\S+) (\S+) \1 \2$/, "$1 $2"),
      ...(anchor === "ctr" && { "justify-content": "center" }),
      ...(anchor === "b" && { "justify-content": "flex-end" }),
      ...(said("wrap") === "none" && { "white-space": "nowrap", ...(common["text-align"] === "center" && { "align-items": "center" }), ...(common["text-align"] === "right" && { "align-items": "flex-end" }) }),
      ...(vertical && vertical !== "horz" && { "writing-mode": vertical === "vert270" ? "sideways-lr" : "vertical-rl" }),
      ...without(common, this.base),
    };
    const around = { ...this.base, ...common };
    const out: string[] = [];
    let items: Item[] = [];
    const flush = () => {
      numbered(items);
      if (items.length) out.push(listHtml(items));
      items = [];
    };
    lines.forEach((line) => {
      const own = without(line.look, around);
      const html = runsHtml(line.runs, { ...around, ...line.look }) || "<br>";
      if (line.bullet) return items.push({ ...line.bullet, item: { ...own, ...line.space }, html });
      flush();
      const tag = title && lines.length === 1 ? (type === "ctrTitle" ? "h1" : "h2") : title && line === lines[0] ? "h2" : "p";
      out.push(`<${tag}${styleAttr({ ...own, ...line.space, ...line.indent })}>${html}</${tag}>`);
    });
    flush();
    return { html: out.join("\n"), box };
  }

  private paragraph(p: Element, lists: (Element | undefined)[], ink: Color | undefined, context: Context, scale: number, tighter: number, first: boolean) {
    const own = kid(p, "pPr");
    const level = num(own, "lvl") ?? 0;
    const props = [...lists.flatMap((list) => [kid(list, "defPPr"), kid(list, `lvl${level + 1}pPr`)]), own].filter((el) => el !== undefined).reverse();
    const said = (name: string) => props.map((el) => attr(el, name)).find((v) => v !== undefined);
    const child = (names: RegExp) => {
      for (const el of props) {
        const found = kids(el).find((c) => names.test(c.localName));
        if (found) return found;
      }
    };
    const runs = props.map((el) => kid(el, "defRPr")).filter((el) => el !== undefined);
    const lookOf = (rPr: Element | undefined): Look => {
      const from = rPr ? [rPr, ...runs] : runs;
      const value = (name: string) => from.map((el) => attr(el, name)).find((v) => v !== undefined);
      const link = kid(rPr, "hlinkClick");
      let color: Color | undefined;
      const fills = from.map((el) => kids(el).find((c) => /^(?:solid|grad)Fill$/.test(c.localName)));
      const colour = (fill: Element | undefined) => fill && (colorIn(fill, context.scheme) ?? colorIn(kid(fill, "gsLst", "gs"), context.scheme));
      // the shape's own colour for its text comes before that of the theme
      color = colour(fills[0] && rPr ? fills[0] : undefined) ?? (link && context.scheme("hlink") ? { rgb: context.scheme("hlink")!, alpha: 1 } : undefined) ?? ink ?? fills.map(colour).find(Boolean) ?? { rgb: context.scheme("tx1") ?? BLACK.rgb, alpha: 1 };
      let face = from.map((el) => attr(kid(el, "latin"), "typeface")).find(Boolean) ?? "+mn-lt";
      if (face.startsWith("+")) face = face.startsWith("+mj") ? context.theme.fonts.major : context.theme.fonts.minor;
      const base = Number(value("baseline") ?? 0);
      const size = (Number(value("sz") ?? 1800) / 100) * scale;
      const lines = [!/^(?:none)?$/.test(value("u") ?? (link ? "sng" : "")) && "underline", /Strike$/.test(value("strike") ?? "") && "line-through"].filter(Boolean).join(" ");
      const apart = Number(value("spc") ?? 0);
      return {
        "font-family": fontStack(face),
        "font-size": base ? "0.65em" : this.points(size),
        "font-weight": isOn(value("b")) ? "700" : "400",
        "font-style": isOn(value("i")) ? "italic" : "normal",
        color: css(color),
        "text-decoration": lines || "none",
        "letter-spacing": apart ? this.points(apart / 100) : "normal",
        ...(base && { "vertical-align": base > 0 ? "super" : "sub" }),
        ...(value("cap") === "all" && { "text-transform": "uppercase" }),
      };
    };

    const parts: Run[] = [];
    for (const child_ of kids(p)) {
      const rPr = kid(child_, "rPr");
      if (child_.localName === "br") parts.push({ text: "", html: "<br>", look: lookOf(rPr) });
      else if (child_.localName === "r" || child_.localName === "fld") {
        const text = attr(child_, "type") === "slidenum" ? String(context.number) : (kid(child_, "t")?.textContent ?? "");
        const link = kid(rPr, "hlinkClick");
        const to = context.part.relations.get([...(link?.attributes ?? [])].find((a) => a.localName === "id")?.value ?? "");
        if (text) parts.push({ text, look: lookOf(rPr), href: to?.outside && isWeb(to.target) ? to.target : undefined });
      } else if (all(child_, "t").length) parts.push({ text: all(child_, "t").map((t) => t.textContent).join(""), look: lookOf(undefined) }); // a formula
    }
    const look: Look = parts.length ? shared(parts.map((run) => run.look)) : lookOf(kid(p, "endParaRPr"));
    // shared took them out of the runs, and the runs compare with what is around them
    for (const run of parts) run.look = { ...look, ...run.look };

    const size = Math.max(...(parts.length ? parts.map((run) => Number.parseFloat(run.look["font-size"]!)) : [Number.parseFloat(look["font-size"]!)]).filter((n) => n > 1), 1);
    const gap = (name: RegExp) => {
      const el = child(name);
      const percent = num(kid(el, "spcPct"), "val");
      const points = num(kid(el, "spcPts"), "val");
      return percent !== undefined ? (percent / 100_000) * size * 1.2 : points !== undefined ? (points / 100) * POINT * this.k * scale : 0;
    };
    const align = said("algn");
    look["text-align"] = align === "ctr" ? "center" : align === "r" ? "right" : align === "just" || align === "dist" ? "justify" : "left";
    const between = child(/^lnSpc$/);
    const exact = num(kid(between, "spcPts"), "val");
    look["line-height"] = exact !== undefined ? this.points((exact / 100) * scale) : String(Math.round(120 * Math.max(0.5, (num(kid(between, "spcPct"), "val") ?? 100_000) / 100_000 - tighter)) / 100);
    if (said("rtl") === "1") look.direction = "rtl";

    const before = first ? 0 : gap(/^spcBef$/);
    const after = gap(/^spcAft$/);
    const space: Look = { ...(before > 0.5 && { "margin-top": `${round(before)}px` }), ...(after > 0.5 && { "margin-bottom": `${round(after)}px` }) };
    const margin = this.px(Number(said("marL") ?? 0));
    const hang = this.px(Number(said("indent") ?? 0));

    const sign = child(/^bu(?:None|Char|AutoNum|Blip)$/);
    let bullet: Omit<Item, "item" | "html"> | undefined;
    if (sign && sign.localName !== "buNone" && parts.length) {
      const number = sign.localName === "buAutoNum" ? (attr(sign, "type") ?? "arabicPeriod") : undefined;
      const marker = number ? (/^alphaLc/.test(number) ? "lower-alpha" : /^alphaUc/.test(number) ? "upper-alpha" : /^romanLc/.test(number) ? "lower-roman" : /^romanUc/.test(number) ? "upper-roman" : "decimal") : sign.localName === "buBlip" ? "disc" : bulletStyle(signOf(attr(sign, "char") ?? "•", attr(child(/^buFont$/), "typeface")));
      bullet = { level, marker, ordered: Boolean(number), start: num(sign, "startAt") ?? 1, look: { "padding-left": `${round(level ? Math.max(18, margin / (level + 1)) : Math.max(margin, 18))}px` } };
    }
    const indent: Look = { ...(margin > 0.5 && { "padding-left": `${round(margin)}px` }), ...(Math.abs(hang) > 0.5 && { "text-indent": `${round(hang)}px` }) };
    return { look, runs: parts, bullet, space, indent };
  }

  // --- tables

  private async table(table: Element, box: Box, context: Context): Promise<string> {
    const props = kid(table, "tblPr");
    const has = (name: string) => isOn(attr(props, name));
    const id = kid(props, "tableStyleId")?.textContent?.trim() ?? "";
    const style = kids(this.tables, "tblStyle").find((el) => attr(el, "styleId") === id);
    const accent = css({ rgb: context.scheme("accent1") ?? hex("4472C4"), alpha: 1 });
    // PowerPoint leaves out of the file what its own styles look like. Most tables have the first of these
    const plain = !id || id === "{2D5ABB26-0587-4C30-8999-92F81FD0307C}";
    const grid = id === "{5940675A-B579-460E-94D1-54222C63F5DA}";
    const usual = !style && !plain && !grid;
    const widths = kids(kid(table, "tblGrid"), "gridCol").map((col) => num(col, "w") ?? 0);
    const total = widths.reduce((sum, w) => sum + w, 0) || 1;
    const rows = kids(table, "tr");
    const tint = (by: number) => {
      const color = colorIn(new DOMParser().parseFromString(`<f><schemeClr val="accent1"><tint val="${by}"/></schemeClr></f>`, "application/xml").documentElement, context.scheme);
      return color && css(color);
    };
    const sides = { lnL: "border-left", lnR: "border-right", lnT: "border-top", lnB: "border-bottom" };

    const cells: { tag: string; look: Look; html: string; more: string; row: number }[] = [];
    for (const [r, tr] of rows.entries()) {
      const inRow = kids(tr, "tc");
      for (const [c, tc] of inRow.entries()) {
        if (attr(tc, "hMerge") === "1" || attr(tc, "vMerge") === "1") continue;
        const head = r === 0 && has("firstRow");
        const parts = [head && "firstRow", r === rows.length - 1 && has("lastRow") && "lastRow", c === 0 && has("firstCol") && "firstCol", c === inRow.length - 1 && has("lastCol") && "lastCol", has("bandRow") && !head && ((r - (has("firstRow") ? 1 : 0)) % 2 ? "band2H" : "band1H"), "wholeTbl"].filter((name): name is string => Boolean(name));
        const from = parts.map((name) => kid(style, name)).filter((el) => el !== undefined);
        const tcPr = kid(tc, "tcPr");
        const look: Look = {};
        let fill = await this.fill(tcPr, context, undefined);
        for (const el of from) fill ??= await this.fill(kid(el, "tcStyle", "fill"), context, undefined);
        if (usual) fill ??= head || (c === 0 && has("firstCol")) ? accent : tint(parts.includes("band1H") ? 40_000 : 20_000);
        if (fill) look.background = fill;
        for (const [name, side] of Object.entries(sides)) {
          const own = kid(tcPr, name);
          const line = this.line(own, undefined, context) ?? (own ? undefined : from.map((el) => this.line(kid(el, "tcStyle", "tcBdr", { lnL: r || c ? "insideV" : "left", lnR: "insideV", lnT: r ? "insideH" : "top", lnB: "insideH" }[name]!, "ln"), undefined, context)).find(Boolean));
          if (line) look[side] = `${line.width}px solid ${line.color}`;
          else if (grid) look[side] = "1px solid #000";
          else if (usual) look[side] = "1px solid #fff";
        }
        const anchor = attr(tcPr, "anchor");
        if (anchor === "ctr") look["vertical-align"] = "middle";
        if (anchor === "b") look["vertical-align"] = "bottom";
        const inset = (name: string, by: number) => `${round(this.px(num(tcPr, name) ?? by))}px`;
        look.padding = `${inset("marT", 45_720)} ${inset("marR", 91_440)} ${inset("marB", 45_720)} ${inset("marL", 91_440)}`.replace(/^(\S+) (\S+) \1 \2$/, "$1 $2");

        const words = from.map((el) => kid(el, "tcTxStyle")).filter((el) => el !== undefined);
        const bold = usual ? head || (c === 0 && has("firstCol")) : words.some((el) => attr(el, "b") === "on");
        const ink = words.map((el) => colorIn(el, context.scheme)).find(Boolean) ?? (usual && bold ? { rgb: context.scheme("lt1") ?? [255, 255, 255], alpha: 1 } : undefined);
        const lists = [this.defaults, kid(tc, "txBody", "lstStyle")];
        const lines = kids(kid(tc, "txBody"), "p").map((p, i) => this.paragraph(p, lists, ink, context, 1, 0, i === 0));
        if (bold) for (const line of lines) {
          // unless the text says otherwise itself
          if (line.look["font-weight"] === "400") line.look["font-weight"] = "700";
          for (const run of line.runs) if (run.look["font-weight"] === "400") run.look["font-weight"] = "700";
        }
        const common = shared(lines.map((line) => line.look));
        Object.assign(look, common);
        const around = { ...this.base, ...common };
        const items: Item[] = [];
        const html = lines
          .map((line) => {
            const inner = runsHtml(line.runs, { ...around, ...line.look });
            const own = { ...without(line.look, around), ...line.space };
            if (line.bullet && lines.every((l) => l.bullet)) {
              items.push({ ...line.bullet, item: own, html: inner });
              return "";
            }
            return lines.length === 1 && !styled(own) ? inner : `<p${styleAttr(own)}>${inner || "<br>"}</p>`;
          })
          .join("");
        const [across, down] = [num(tc, "gridSpan") ?? 1, num(tc, "rowSpan") ?? 1];
        cells.push({ tag: head ? "th" : "td", look, html: items.length ? (numbered(items), listHtml(items)) : html, more: `${across > 1 ? ` colspan="${across}"` : ""}${down > 1 ? ` rowspan="${down}"` : ""}`, row: r });
      }
    }
    const common = shared(cells.map((cell) => cell.look));
    // these don't come down to the cells by themselves
    const own: Look = {};
    for (const name of Object.keys(common)) if (/^(?:background|border|padding|vertical-align)/.test(name)) {
      own[name] = common[name]!;
      delete common[name];
    }
    const width = box.w || this.px(total);
    const html = rows
      .map((tr, r) => `<tr style="height: ${round(this.px(num(tr, "h") ?? 0))}px">${cells.filter((cell) => cell.row === r).map(({ tag, look, html: inner, more }) => `<${tag}${more}${styleAttr({ ...own, ...without(look, { ...this.base, ...common }) })}>${inner}</${tag}>`).join("")}</tr>`)
      .join("\n");
    const cols = `<colgroup>${widths.map((w) => `<col style="width: ${round((100 * w) / total)}%">`).join("")}</colgroup>`;
    return `<div class="box"${styleAttr({ left: `${round(box.x)}px`, top: `${round(box.y)}px`, width: `${round(width)}px` })}><table${styleAttr({ "table-layout": "fixed", ...without(common, this.base) })}>\n${cols}\n${html}\n</table></div>`;
  }
}
