import type PptxGenJS from "pptxgenjs";
import { slidesIn } from "./render.ts";

/**
 * Slides as PowerPoint slides: text stays text, lists stay lists, tables stay tables and boxes become
 * shapes, each where the browser put it. Only what PowerPoint can't draw becomes a picture: SVG
 * drawings and gradients.
 */
type Slide = PptxGenJS.Slide;
type Look = PptxGenJS.TextPropsOptions;
type Run = { text: string; options: Look };
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Place {
  /** what lies on top is drawn last */
  z: number;
  opacity: number;
}
interface Paint {
  z: number;
  add: (slide: Slide) => void;
}
interface Side {
  width: number;
  color: string;
  style: string;
}

/** 96 pixels to the inch, 72 points to the inch. */
const inches = (px: number) => px / 96;
const points = (px: number) => Math.round(px * 75) / 100;
const px = (value: string) => Number.parseFloat(value) || 0;

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 1;
const pen = canvas.getContext("2d", { willReadFrequently: true })!;
const colors = new Map<string, { hex: string; alpha: number }>();
/** Any colour a style can have, such as oklch(…), as the browser would draw it. */
function colorOf(css: string) {
  let found = colors.get(css);
  if (!found) {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = "#000";
    pen.fillStyle = css;
    pen.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
    found = { hex: [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase(), alpha: a / 255 };
    colors.set(css, found);
  }
  return found;
}
const fillOf = (css: string, opacity = 1) => {
  const { hex, alpha } = colorOf(css);
  return { color: hex, transparency: Math.round((1 - alpha * opacity) * 100) };
};
const seen = (css: string) => colorOf(css).alpha > 0.01;

const GENERIC: Record<string, string> = { serif: "Georgia", monospace: "Consolas", "ui-monospace": "Consolas", "ui-serif": "Georgia", cursive: "Segoe Script" };
const fontOf = (family: string) => {
  const first = family.split(",")[0]!.trim().replace(/^["']|["']$/g, "");
  return GENERIC[first] ?? (/^(?:system-ui|sans-serif|ui-sans-serif|-apple-system|BlinkMacSystemFont)$/i.test(first) ? "Segoe UI" : first);
};

/** At `sharp` times the size it has, which is enough for a big screen. */
function bitmap(image: HTMLImageElement, w: number, h: number, sharp = 3, at: Box = { x: 0, y: 0, w, h }, radius = 0): string {
  const scale = Math.min(sharp, 4096 / Math.max(w, h));
  const sheet = document.createElement("canvas");
  sheet.width = Math.max(1, Math.round(w * scale));
  sheet.height = Math.max(1, Math.round(h * scale));
  const context = sheet.getContext("2d")!;
  context.scale(scale, scale);
  if (radius) {
    context.beginPath();
    context.roundRect(0, 0, w, h, radius);
    context.clip();
  }
  context.drawImage(image, at.x, at.y, at.w, at.h);
  return sheet.toDataURL("image/png");
}
async function drawn(svg: string, w: number, h: number, sharp?: number): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  return bitmap(image, w, h, sharp);
}

const DRAWN =
  "fill stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin fill-rule fill-opacity stroke-opacity opacity color font-family font-size font-weight font-style letter-spacing word-spacing text-anchor dominant-baseline alignment-baseline text-decoration-line visibility display stop-color stop-opacity paint-order vector-effect transform transform-origin transform-box marker-start marker-mid marker-end clip-path mask filter".split(" ");
/** An SVG that no longer needs the page's style. */
function alone(svg: SVGElement, w: number, h: number): string {
  const copy = svg.cloneNode(true) as SVGElement;
  const from = [svg, ...svg.querySelectorAll("*")];
  const to = [copy, ...copy.querySelectorAll("*")];
  const view = svg.ownerDocument.defaultView!;
  from.forEach((el, i) => {
    const style = view.getComputedStyle(el);
    const said = DRAWN.map((name) => `${name}:${style.getPropertyValue(name)}`).join(";");
    to[i]!.setAttribute("style", said.replace(/url\(["']?[^"')#]*(#[^"')]+)["']?\)/g, "url($1)"));
  });
  // the page has placed it already
  for (const [name, value] of [["transform", "none"], ["opacity", "1"], ["display", "block"]]) copy.style.setProperty(name!, value!);
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  // its own size, if it has no viewBox to be scaled by
  if (!copy.hasAttribute("viewBox")) {
    const size = view.getComputedStyle(svg);
    copy.setAttribute("viewBox", `0 0 ${px(size.width) || w} ${px(size.height) || h}`);
  }
  copy.setAttribute("width", String(w));
  copy.setAttribute("height", String(h));
  return new XMLSerializer().serializeToString(copy);
}

const alignOf = ({ textAlign, direction }: CSSStyleDeclaration) =>
  /center/.test(textAlign) ? "center" : textAlign === "justify" ? "justify" : /right/.test(textAlign) || textAlign === "end" || (textAlign === "start" && direction === "rtl") ? "right" : "left";
const NUMBERS = { "lower-alpha": "alphaLcPeriod", "upper-alpha": "alphaUcPeriod", "lower-roman": "romanLcPeriod", "upper-roman": "romanUcPeriod" } as const;
const numbering = (type: string) => NUMBERS[type as keyof typeof NUMBERS] ?? "arabicPeriod";
const DOTS: Record<string, string> = { circle: "25CB", square: "25AA" };
/** The quoted text in a `content`; counters have none that can be read. */
const said = (content: string) => [...content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(([, text]) => text!.replace(/\\(.)/g, "$1")).join("");
const COLOR = /(?:rgba?|oklch|oklab|lch|lab|hsla?|color)\([^)]*\)/;

function shadowOf(css: string, zoom: number, opacity: number): PptxGenJS.ShadowProps | undefined {
  const color = COLOR.exec(css);
  if (!color || css.includes("inset")) return;
  const [x = 0, y = 0, blur = 0] = css.slice(color.index + color[0].length).split(",")[0]!.trim().split(/\s+/).map((n) => px(n) * zoom);
  const { hex, alpha } = colorOf(color[0]);
  if (alpha * opacity < 0.02 || (!x && !y && !blur)) return;
  return {
    type: "outer",
    color: hex,
    opacity: Math.round(alpha * opacity * 100) / 100,
    blur: Math.min(100, points(blur)),
    offset: Math.min(200, points(Math.hypot(x, y))),
    angle: Math.round((Math.atan2(y, x) * 180) / Math.PI + 360) % 360,
  };
}

class Converter {
  readonly paints: Paint[] = [];
  private readonly slide: HTMLElement;
  private readonly view: Window & typeof globalThis;
  private readonly origin: DOMRect;

  constructor(slide: HTMLElement) {
    this.slide = slide;
    this.view = slide.ownerDocument.defaultView as Window & typeof globalThis;
    this.origin = slide.getBoundingClientRect();
  }

  private style = (el: Element, pseudo?: string) => this.view.getComputedStyle(el, pseudo);
  private zoom = (el: Element) => (el as Element & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
  private boxOf = (r: { left: number; top: number; width: number; height: number }): Box => ({ x: r.left - this.origin.left, y: r.top - this.origin.top, w: r.width, h: r.height });
  private place = ({ x, y, w, h }: Box) => ({ x: inches(x), y: inches(y), w: inches(w), h: inches(h) });

  async run() {
    const place = { z: 0, opacity: 1 };
    const style = this.style(this.slide);
    const box = this.boxOf(this.origin);
    // its background is the slide's own, so nobody moves it by accident
    const data = style.backgroundImage === "none" ? undefined : await this.backdrop(style, box, 1, 0);
    this.paints.push({ z: -Infinity, add: (s) => void (s.background = data ? { data } : { color: colorOf(style.backgroundColor).hex }) });
    this.edges(style, box, this.zoom(this.slide), place);
    await this.decorations(this.slide, style, box, place);
    await this.children(this.slide, style, place);
    const notes = [...this.slide.querySelectorAll("aside.notes")].map((el) => el.textContent.replace(/\s*\n\s*/g, "\n").trim()).join("\n");
    if (notes) this.paints.push({ z: Infinity, add: (s) => void s.addNotes(notes) });
  }

  private async visit(el: Element, around: Place) {
    const style = this.style(el);
    const opacity = around.opacity * Number(style.opacity);
    if (style.display === "none" || style.visibility === "hidden" || opacity < 0.01) return;
    const place = { z: around.z + (Number.parseInt(style.zIndex) || 0), opacity };
    const box = this.boxOf(el.getBoundingClientRect());

    if (style.display !== "contents" && box.w && box.h) {
      if (el.localName === "svg") return this.picture(await drawn(alone(el as SVGElement, box.w, box.h), box.w, box.h), box, place);
      if (el.localName === "img") return this.image(el as HTMLImageElement, style, box, place);
      await this.background(style, box, this.zoom(el), place);
      if (el.localName === "table" && this.table(el as HTMLTableElement, place)) return;
      if (/^[uo]l$/.test(el.localName) && this.list(el as HTMLElement, place)) return;
      if (style.display === "list-item") this.marker(el as HTMLElement, style, box, place);
      await this.decorations(el, style, box, place);
    }
    await this.children(el, style, place);
  }

  /** Text and inline elements next to each other are one text box; everything else stands on its own. */
  private async children(el: Element, style: CSSStyleDeclaration, place: Place) {
    let together: Node[] = [];
    const flush = () => {
      if (together.some((node) => node.textContent?.trim())) this.text(together, el, style, place);
      together = [];
    };
    for (const node of el.childNodes) {
      if (node.nodeType === 3) together.push(node);
      else if (node.nodeType === 1) {
        if (this.inline(node as Element)) together.push(node);
        else {
          flush();
          await this.visit(node as Element, place);
        }
      }
    }
    flush();
  }
  private inline(el: Element): boolean {
    if (el.localName === "br") return true;
    const { display, position } = this.style(el);
    return display === "inline" && position !== "absolute" && !/^(?:img|svg)$/.test(el.localName) && [...el.children].every((child) => this.inline(child));
  }

  // ── boxes ──────────────────────────────────────────────────────────────────

  private picture(data: string, box: Box, { z, opacity }: Place) {
    this.paints.push({ z, add: (s) => void s.addImage({ data, ...this.place(box), transparency: Math.round((1 - opacity) * 100) }) });
  }

  /** A background that PowerPoint has no word for, drawn by the browser. A large gradient needs no sharpness, and would be megabytes. */
  private backdrop(style: CSSStyleDeclaration, { w, h }: Box, zoom: number, radius: number) {
    const css = `box-sizing:border-box;width:${w / zoom}px;height:${h / zoom}px;zoom:${zoom};border-radius:${radius / zoom}px;background-color:${style.backgroundColor};background-image:${style.backgroundImage};background-size:${style.backgroundSize};background-position:${style.backgroundPosition};background-repeat:${style.backgroundRepeat}`;
    const quoted = css.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    return drawn(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="${quoted}"></div></foreignObject></svg>`, w, h, style.backgroundImage.includes("url(") ? 2 : w > 640 ? 1 : 2);
  }

  private radius(style: CSSStyleDeclaration, { w, h }: Box, zoom: number) {
    const value = style.borderTopLeftRadius;
    return Math.min(value.includes("%") ? (px(value) / 100) * Math.min(w, h) : px(value) * zoom, w / 2, h / 2);
  }

  private async background(style: CSSStyleDeclaration, box: Box, zoom: number, place: Place) {
    const { z, opacity } = place;
    const radius = this.radius(style, box, zoom);
    const clipped = style.backgroundClip === "text";
    if (style.backgroundImage !== "none" && !clipped) {
      this.picture(await this.backdrop(style, box, zoom, radius), box, place);
      return this.edges(style, box, zoom, place);
    }
    const sides = this.sides(style, zoom);
    const [first] = sides;
    const even = sides.every((side) => side.width === first.width && side.color === first.color && side.style === first.style);
    const filled = !clipped && seen(style.backgroundColor);
    const line = even && first.width > 0 ? first : undefined;
    if (filled || line) {
      // a line lies on the edge in PowerPoint, and inside it here
      const inset = (line?.width ?? 0) / 2;
      const at = { x: box.x + inset, y: box.y + inset, w: box.w - 2 * inset, h: box.h - 2 * inset };
      const round = radius > 2 && radius >= Math.min(box.w, box.h) / 2 - 0.5 && Math.abs(box.w - box.h) < 2;
      const shadow = filled ? shadowOf(style.boxShadow, zoom, opacity) : undefined;
      this.paints.push({
        z,
        add: (s) =>
          void s.addShape((round ? "ellipse" : radius > 0.5 ? "roundRect" : "rect") as PptxGenJS.ShapeType, {
            ...this.place(at),
            ...(filled && { fill: fillOf(style.backgroundColor, opacity) }),
            ...(line && { line: { ...fillOf(line.color, opacity), width: points(line.width), dashType: line.style === "dashed" ? "dash" : line.style === "dotted" ? "sysDot" : "solid" } }),
            ...(!round && radius > 0.5 && { rectRadius: inches(Math.max(0.5, radius - inset)) }),
            ...(shadow && { shadow }),
          }),
      });
    }
    if (!even) this.edges(style, box, zoom, place);
  }

  private sides(style: CSSStyleDeclaration, zoom: number) {
    return (["Top", "Right", "Bottom", "Left"] as const).map((side): Side => {
      const kind = style[`border${side}Style`];
      const color = style[`border${side}Color`];
      const width = kind === "none" || kind === "hidden" || !seen(color) ? 0 : px(style[`border${side}Width`]) * zoom;
      return { width, color: width ? color : "", style: width ? kind : "" };
    }) as [Side, Side, Side, Side];
  }

  /** Borders that aren't the same all around, each as a thin bar. */
  private edges(style: CSSStyleDeclaration, { x, y, w, h }: Box, zoom: number, { z, opacity }: Place) {
    const [top, right, bottom, left] = this.sides(style, zoom);
    const bar = (side: Side, box: Box) => {
      if (side.width) this.paints.push({ z, add: (s) => void s.addShape("rect" as PptxGenJS.ShapeType, { ...this.place(box), fill: fillOf(side.color, opacity) }) });
    };
    bar(top, { x, y, w, h: top.width });
    bar(bottom, { x, y: y + h - bottom.width, w, h: bottom.width });
    bar(left, { x, y, w: left.width, h });
    bar(right, { x: x + w - right.width, y, w: right.width, h });
  }

  private image(img: HTMLImageElement, style: CSSStyleDeclaration, box: Box, place: Place) {
    const [nw, nh] = [img.naturalWidth || box.w, img.naturalHeight || box.h];
    const fitting = style.objectFit;
    const scale = fitting === "cover" ? Math.max(box.w / nw, box.h / nh) : fitting === "none" ? 1 : Math.min(box.w / nw, box.h / nh);
    const size = fitting === "fill" ? { w: box.w, h: box.h } : { w: nw * scale, h: nh * scale };
    const at = { x: (box.w - size.w) / 2, y: (box.h - size.h) / 2, ...size };
    this.picture(bitmap(img, box.w, box.h, 3, at, this.radius(style, box, this.zoom(img))), box, place);
  }

  /** ::before and ::after that are placed by hand, which is how lines, dots and quotes are drawn. */
  private async decorations(el: Element, style: CSSStyleDeclaration, box: Box, around: Place) {
    for (const which of ["::before", "::after"]) {
      const own = this.style(el, which);
      if (own.content === "none" || own.content === "normal" || own.display === "none" || own.position !== "absolute") continue;
      const zoom = this.zoom(el);
      // measured from the nearest ancestor that is placed itself
      let base = el;
      while (base !== this.slide && this.style(base).position === "static") base = base.parentElement!;
      const from = base === el ? { style, box } : { style: this.style(base), box: this.boxOf(base.getBoundingClientRect()) };
      const sum = (names: string[]) => names.reduce((n, name) => n + px(own[name as "left"]), 0);
      const outside = own.boxSizing === "border-box" ? 0 : 1;
      const at = {
        x: from.box.x + (px(from.style.borderLeftWidth) + sum(["left", "marginLeft"])) * zoom,
        y: from.box.y + (px(from.style.borderTopWidth) + sum(["top", "marginTop"])) * zoom,
        w: (px(own.width) + outside * sum(["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"])) * zoom,
        h: (px(own.height) + outside * sum(["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"])) * zoom,
      };
      const moved = /^matrix\((.+)\)$/.exec(own.transform)?.[1]?.split(",").map(Number);
      at.x += (moved?.[4] ?? 0) * zoom;
      at.y += (moved?.[5] ?? 0) * zoom;
      if (!at.w || !at.h) continue;
      const place = { z: around.z + (Number.parseInt(own.zIndex) || 0), opacity: around.opacity * Number(own.opacity) };
      await this.background(own, at, zoom, place);
      const text = said(own.content);
      if (text.trim()) this.textbox([{ text, options: this.look(own, zoom, place.opacity) }], at, { align: "center", valign: "middle", wrap: false }, place);
    }
  }

  // ── text ───────────────────────────────────────────────────────────────────

  private look(style: CSSStyleDeclaration, zoom: number, opacity: number): Look {
    let { color } = style;
    // text with a gradient in it: PowerPoint gets its first colour
    if (!seen(color) && style.backgroundImage !== "none") color = COLOR.exec(style.backgroundImage)?.[0] ?? color;
    const line = style.textDecorationLine;
    const spacing = px(style.letterSpacing) * zoom;
    return {
      fontFace: fontOf(style.fontFamily),
      fontSize: Math.round(points(px(style.fontSize) * zoom) * 10) / 10,
      ...fillOf(color, opacity),
      ...(Number(style.fontWeight) >= 600 && { bold: true }),
      ...(/italic|oblique/.test(style.fontStyle) && { italic: true }),
      ...(line.includes("underline") && { underline: { style: "sng" as const } }),
      ...(line.includes("line-through") && { strike: "sngStrike" as const }),
      ...(Math.abs(spacing) > 0.05 && { charSpacing: points(spacing) }),
    };
  }

  /** Inline content as pieces of text with the same look. Spaces go as they go in a page. `whole`: it is all that `parent` has. */
  private runs(nodes: Iterable<Node>, parent: Element, opacity: number, whole = true): Run[] {
    const out: Run[] = [];
    const add = (text: string, options: Look) => {
      if (text) out.push({ text, options });
    };
    const breakLine = () => {
      const last = out.at(-1);
      if (last && !last.options.breakLine) last.options.breakLine = true;
      else out.push({ text: " ", options: { ...this.look(this.style(parent), this.zoom(parent), opacity), breakLine: true } });
    };
    const words = (value: string, el: Element, more: Look, opacity: number) => {
      const style = this.style(el);
      const kept = /^(?:pre|break-spaces)/.test(style.whiteSpace);
      let text = value;
      if (!kept) {
        text = text.replace(/[ \t\r\n\f]+/g, " ");
        const last = out.at(-1);
        if (!last || last.options.breakLine || last.text.endsWith(" ")) text = text.trimStart();
      }
      if (style.textTransform === "uppercase") text = text.toUpperCase();
      else if (style.textTransform === "lowercase") text = text.toLowerCase();
      else if (style.textTransform === "capitalize") text = text.replace(/(^|\s)\S/g, (c) => c.toUpperCase());
      const look = { ...this.look(style, this.zoom(el), opacity), ...more };
      (kept ? text.replace(/\n$/, "").split("\n") : [text]).forEach((line, i) => {
        if (i) breakLine();
        add(line.replace(/\t/g, "    "), { ...look });
      });
    };
    const walk = (node: Node, el: Element, more: Look, opacity: number) => {
      if (node.nodeType === 3) return words(node.nodeValue!, el, more, opacity);
      if (node.nodeType !== 1) return;
      const at = node as Element;
      if (at.localName === "br") return breakLine();
      const style = this.style(at);
      if (style.display === "none" || style.visibility === "hidden") return;
      const through = opacity * Number(style.opacity);
      const block = !style.display.startsWith("inline") && style.display !== "contents";
      if (block && out.length && !out.at(-1)!.options.breakLine) breakLine();
      const link = at.localName === "a" ? at.getAttribute("href") : null;
      const inner: Look = {
        ...more,
        ...(link && !link.startsWith("#") && { hyperlink: { url: link } }),
        ...(style.verticalAlign === "super" && { superscript: true }),
        ...(style.verticalAlign === "sub" && { subscript: true }),
        ...(!block && seen(style.backgroundColor) && { highlight: colorOf(style.backgroundColor).hex }),
      };
      this.quoted(at, "::before", through, inner, add);
      for (const child of at.childNodes) walk(child, at, inner, through);
      this.quoted(at, "::after", through, inner, add);
    };
    if (whole) this.quoted(parent, "::before", opacity, {}, add);
    for (const node of nodes) walk(node, parent, {}, opacity);
    if (whole) this.quoted(parent, "::after", opacity, {}, add);
    while (out.length && !out.at(-1)!.text.trim()) out.pop();
    const last = out.at(-1);
    if (last) {
      last.text = last.text.trimEnd();
      delete last.options.breakLine;
    }
    return out;
  }
  /** Text that comes from the style, such as an arrow before a link. */
  private quoted(el: Element, which: string, opacity: number, more: Look, add: (text: string, options: Look) => void) {
    const style = this.style(el, which);
    if (style.content === "none" || style.content === "normal" || style.position === "absolute" || style.display === "none") return;
    add(said(style.content), { ...this.look(style, this.zoom(el), opacity), ...more });
  }

  /** Where the lines of some content are. */
  private lines(nodes: Node[]) {
    const range = this.slide.ownerDocument.createRange();
    range.setStartBefore(nodes[0]!);
    range.setEndAfter(nodes.at(-1)!);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5).sort((a, b) => a.top - b.top || a.left - b.left);
    if (!rects.length) return;
    let count = 1;
    let { bottom } = rects[0]!;
    let height = 0;
    const all = { left: Infinity, right: -Infinity, top: rects[0]!.top, bottom };
    for (const r of rects) {
      if (r.top + r.height / 2 > bottom) {
        count++;
        bottom = r.bottom;
      } else bottom = Math.max(bottom, r.bottom);
      height = Math.max(height, r.height);
      all.left = Math.min(all.left, r.left);
      all.right = Math.max(all.right, r.right);
      all.bottom = Math.max(all.bottom, r.bottom);
    }
    return { ...all, count, height };
  }

  private text(nodes: Node[], el: Element, style: CSSStyleDeclaration, place: Place) {
    const at = this.lines(nodes);
    const whole = nodes.length === el.childNodes.length;
    const runs = this.runs(nodes, el, place.opacity, whole);
    if (!at || !runs.length) return;
    const zoom = this.zoom(el);
    const outer = el.getBoundingClientRect();
    // in a flex box or a grid the text has a place of its own, otherwise it has the whole width
    const free = whole && !/flex|grid|table|inline/.test(style.display);
    const left = free ? outer.left + (px(style.borderLeftWidth) + px(style.paddingLeft)) * zoom : at.left;
    const right = free ? outer.right - (px(style.borderRightWidth) + px(style.paddingRight)) * zoom : at.right;
    const align = alignOf(style);
    const lineHeight = style.lineHeight === "normal" ? at.height : px(style.lineHeight) * zoom;
    const one = at.count === 1;
    const above = one ? 0 : (lineHeight - at.height) / 2;
    // PowerPoint measures a little differently, so a line gets some room before it breaks
    const spare = one ? 8 : Math.min(12, (right - left) * 0.015);
    const box = this.boxOf({ left: left - (align === "center" ? spare / 2 : align === "right" ? spare : 0), top: at.top - above, width: right - left + spare, height: at.bottom - at.top + 2 * above });
    this.textbox(runs, box, { align, valign: one ? "middle" : "top", wrap: !one, ...(!one && { lineSpacingMultiple: Math.round((lineHeight / at.height) * 100) / 100 }) }, place);
  }

  private textbox(runs: Run[], box: Box, options: Look, { z }: Place) {
    this.paints.push({ z, add: (s) => void s.addText(runs, { ...this.place(box), margin: 0, fit: "none", ...options }) });
  }

  // ── lists ──────────────────────────────────────────────────────────────────

  private plain(el: Element) {
    const style = this.style(el);
    return !seen(style.backgroundColor) && style.backgroundImage === "none" && this.sides(style, 1).every((side) => !side.width);
  }
  /** A list that PowerPoint can hold as one: nothing in it but text and lists like it. */
  private simple(list: Element): boolean {
    const fits = (child: Element) =>
      this.inline(child) || (child.localName === "p" && [...child.children].every((c) => this.inline(c))) || (/^[uo]l$/.test(child.localName) && this.plain(child) && this.simple(child));
    return [...list.children].every((li) => {
      const style = this.style(li);
      return li.localName === "li" && style.display === "list-item" && style.listStyleType !== "none" && this.style(li, "::before").content === "none" && this.plain(li) && [...li.children].every(fits);
    });
  }

  private list(list: HTMLElement, place: Place): boolean {
    const style = this.style(list);
    if (!list.children.length || style.display !== "block" || !this.simple(list)) return false;
    const zoom = this.zoom(list);
    const runs: Run[] = [];
    const indent = Math.min(40, Math.max(14, points(px(style.paddingLeft) * zoom)));
    let bottom: number | undefined;
    let spacing = 1;
    const add = (inside: Element, level: number) => {
      const ordered = inside.localName === "ol";
      const first = Number(inside.getAttribute("start") ?? 1) || 1;
      [...inside.children].forEach((li, i) => {
        const nested = [...li.children].filter((child) => /^[uo]l$/.test(child.localName));
        const nodes = [...li.childNodes].filter((node) => !nested.includes(node as Element) && node.textContent?.trim());
        const own = this.runs(nodes, li, place.opacity);
        const at = nodes.length ? this.lines(nodes) : undefined;
        if (own.length && at) {
          const look = this.style(li);
          const lineHeight = look.lineHeight === "normal" ? at.height : px(look.lineHeight) * zoom;
          const above = (lineHeight - at.height) / 2;
          spacing = Math.round((lineHeight / at.height) * 100) / 100;
          const gap = bottom === undefined ? 0 : at.top - above - bottom;
          bottom = at.bottom + above;
          const paragraph: Look = {
            bullet: ordered ? { type: "number", numberType: numbering(look.listStyleType), numberStartAt: first + i, indent } : { characterCode: DOTS[look.listStyleType] ?? "2022", indent },
            ...(level && { indentLevel: level }),
            ...(gap > 1 && { paraSpaceBefore: points(gap) }),
          };
          for (const run of own) runs.push({ text: run.text, options: { ...run.options, ...paragraph } });
          runs.at(-1)!.options.breakLine = true;
        }
        for (const child of nested) add(child, level + 1);
      });
    };
    add(list, 0);
    if (!runs.length) return true;
    delete runs.at(-1)!.options.breakLine;
    const outer = list.getBoundingClientRect();
    const left = outer.left + px(style.paddingLeft) * zoom - indent / 0.75;
    const box = this.boxOf({ left, top: outer.top + px(style.paddingTop) * zoom, width: outer.right - left + 8, height: outer.height });
    this.textbox(runs, box, { align: alignOf(style), valign: "top", wrap: true, lineSpacingMultiple: spacing }, place);
    return true;
  }

  /** The dot or number of a list item that stands on its own. */
  private marker(li: HTMLElement, style: CSSStyleDeclaration, box: Box, place: Place) {
    if (style.listStyleType === "none" || style.listStylePosition === "inside" || !li.parentElement) return;
    const zoom = this.zoom(li);
    const size = px(style.fontSize) * zoom;
    const at = this.lines([...li.childNodes]);
    const list = li.parentElement;
    const number = [...list.children].indexOf(li) + (Number(list.getAttribute("start") ?? 1) || 1);
    const text = list.localName === "ol" ? `${number}.` : "•";
    this.textbox([{ text, options: this.look(this.style(li), zoom, place.opacity) }], { x: box.x - size * 1.6, y: at ? at.top - this.origin.top : box.y, w: size * 1.3, h: size * 1.35 }, { align: "right", valign: "top", wrap: false }, place);
  }

  // ── tables ─────────────────────────────────────────────────────────────────

  private table(table: HTMLTableElement, place: Place): boolean {
    const rows = [...table.rows];
    const cells = rows.flatMap((row) => [...row.cells]);
    const whole = this.style(table);
    // spaces between cells have no counterpart
    if (!cells.length || table.querySelector("svg, img, table, ul, ol") || (whole.borderCollapse !== "collapse" && px(whole.borderSpacing) > 0)) return false;
    const zoom = this.zoom(table);
    const sides = cells.map((cell) => cell.getBoundingClientRect()).flatMap((r) => [r.left, r.right]).sort((a, b) => a - b);
    const edges = sides.filter((x, i) => i === 0 || x - sides[i - 1]! > 3);
    const behind = (cell: Element) => {
      for (let el: Element | null = cell; el && el !== table; el = el.parentElement) if (seen(this.style(el).backgroundColor)) return this.style(el).backgroundColor;
    };
    const line = (side: Side): PptxGenJS.BorderProps => (side.width ? { type: side.style === "dashed" ? "dash" : "solid", pt: Math.max(0.5, points(side.width)), color: colorOf(side.color).hex } : { type: "none" });
    const data = rows.map((row) =>
      [...row.cells].map((cell): PptxGenJS.TableCell => {
        const style = this.style(cell);
        const fill = behind(cell);
        const [top, right, bottom, left] = this.sides(style, zoom);
        const around = [row, row.parentElement!].map((el) => this.sides(this.style(el), zoom));
        const inherited = (side: Side, index: 0 | 2) => (side.width ? side : (around.map((of) => of[index]).find((other) => other.width) ?? side));
        const runs = this.runs(cell.childNodes, cell, place.opacity * Number(style.opacity));
        const pad = (value: string) => Math.max(1, points(px(value) * zoom));
        return {
          text: runs.length ? runs : [{ text: " ", options: this.look(style, zoom, 1) as PptxGenJS.TableCellProps }],
          options: {
            align: alignOf(style),
            valign: style.verticalAlign === "middle" ? "middle" : style.verticalAlign === "bottom" ? "bottom" : "top",
            margin: [pad(style.paddingTop), pad(style.paddingRight), pad(style.paddingBottom), pad(style.paddingLeft)],
            border: [line(inherited(top, 0)), line(right), line(inherited(bottom, 2)), line(left)],
            ...(fill && { fill: fillOf(fill, place.opacity) }),
            ...(cell.colSpan > 1 && { colspan: cell.colSpan }),
            ...(cell.rowSpan > 1 && { rowspan: cell.rowSpan }),
          },
        } as PptxGenJS.TableCell;
      }),
    );
    const [left, right] = [edges[0]!, edges.at(-1)!];
    const heights = rows.map((row) => row.getBoundingClientRect().height);
    const box = this.boxOf({ left, top: rows[0]!.getBoundingClientRect().top, width: right - left, height: heights.reduce((a, b) => a + b, 0) });
    this.paints.push({ z: place.z, add: (s) => void s.addTable(data, { ...this.place(box), colW: edges.slice(1).map((x, i) => inches(x - edges[i]!)), rowH: heights.map(inches), autoPage: false }) });
    const { caption } = table;
    if (caption?.textContent.trim()) this.text([...caption.childNodes], caption, this.style(caption), place);
    return true;
  }
}

export async function pptx(name: string, page: Document): Promise<Blob> {
  const [{ default: Deck }, { default: Zip }] = await Promise.all([import("pptxgenjs"), import("jszip")]);
  const deck = new Deck();
  deck.layout = "LAYOUT_WIDE"; // 13.33 by 7.5 inches, which is 1280 by 720 pixels
  deck.title = name;
  const font = fontOf(page.defaultView!.getComputedStyle(page.body).fontFamily);
  deck.theme = { headFontFace: font, bodyFontFace: font };
  for (const el of slidesIn(page)) {
    const converter = new Converter(el);
    await converter.run();
    const slide = deck.addSlide();
    for (const paint of converter.paints.sort((a, b) => (a.z === b.z ? 0 : a.z - b.z))) paint.add(slide);
  }
  // pptxgenjs lists a slide master for every slide, but there is only one. Stricter programs don't open that.
  const zip = await Zip.loadAsync((await deck.write({ outputType: "arraybuffer" })) as ArrayBuffer);
  const types = "[Content_Types].xml";
  const listed = await zip.file(types)!.async("string");
  zip.file(types, listed.replace(/<Override PartName="\/([^"]+)"[^>]*\/>/g, (all, part: string) => (zip.file(part) ? all : "")));
  // and it repeats a paragraph's properties before each of its runs, where they only may come first
  for (const slide of zip.file(/^ppt\/slides\/slide\d+\.xml$/)) zip.file(slide.name, (await slide.async("string")).replace(/(?<=<\/a:r>|<a:br\/>)<a:pPr\b[^>]*?(?:\/>|>.*?<\/a:pPr>)/g, ""));
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
}
