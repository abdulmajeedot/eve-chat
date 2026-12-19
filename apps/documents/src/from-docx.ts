import { all, attr, bulletStyle, css, esc, fontStack, hex, isOn, isWeb, type Item, kid, kids, listHtml, type Look, num, Package, type Relation, round, type Run, runsHtml, shared, signOf, styleAttr, styled, without } from "./office.ts";

/**
 * A Word file as a page. Headings, lists, tables and pictures become what they are in HTML, and the
 * look of the styles goes into the page's own style, so that the text itself stays easy to read.
 */

/** 20 to the point; a point is 4/3 of a pixel. */
const twips = (n: number) => `${round(n / 15)}px`;
const EMU = 9525;

interface Style {
  id: string;
  name: string;
  type: string;
  base: string | undefined;
  pPr: Element | undefined;
  rPr: Element | undefined;
  el: Element;
}
interface Level {
  format: string;
  text: string;
  start: number;
  pPr: Element | undefined;
  rPr: Element | undefined;
}
/** A list item, with how far in it is. */
type Indented = Item & { left: number };
interface Place {
  relations: Map<string, Relation>;
}

const BLACK = "#000000";
const HIGHLIGHT: Record<string, string> = { yellow: "#ffff00", green: "#00ff00", cyan: "#00ffff", magenta: "#ff00ff", blue: "#0000ff", red: "#ff0000", darkBlue: "#000080", darkCyan: "#008080", darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000", darkGray: "#808080", lightGray: "#c0c0c0", black: "#000000", white: "#ffffff" };

export async function fromDocx(file: File) {
  const zip = await Package.open(file, "word/document.xml");
  return new Letter(zip).convert();
}

class Letter {
  private styles = new Map<string, Style>();
  private usual: Style | undefined;
  private defaults: { pPr: Element | undefined; rPr: Element | undefined } = { pPr: undefined, rPr: undefined };
  private readonly levels = new Map<string, Level[]>();
  private readonly counts = new Map<string, number[]>();
  private readonly abstract = new Map<string, string>();
  private fonts = { major: "Calibri", minor: "Calibri" };
  private colors = new Map<string, string>();
  private base: Look = {};
  /** what each tag looks like in this document's style */
  private readonly looks = new Map<string, Look>();
  private readonly classes = new Map<string, string>();
  private readonly notes: string[] = [];
  private footnotes: Document | undefined;
  private endnotes: Document | undefined;
  private notePlace: Place = { relations: new Map() };

  private readonly zip: Package;
  constructor(zip: Package) {
    this.zip = zip;
  }

  async convert() {
    const path = "word/document.xml";
    const [doc, styles, numbering, theme, footnotes, endnotes, relations] = await Promise.all([this.zip.xml(path), this.zip.xml("word/styles.xml"), this.zip.xml("word/numbering.xml"), this.zip.xml("word/theme/theme1.xml"), this.zip.xml("word/footnotes.xml"), this.zip.xml("word/endnotes.xml"), this.zip.relations(path)]);
    const body = kid(doc?.documentElement, "body");
    if (!body) throw new Error("This Word file can't be read.");
    this.footnotes = footnotes;
    this.endnotes = endnotes;
    this.notePlace = { relations: await this.zip.relations("word/footnotes.xml") };
    this.readTheme(theme);
    this.readStyles(styles);
    this.readNumbering(numbering);

    const html = await this.blocks(kids(body), { relations });
    if (this.notes.length) html.push(`<hr>\n<ol class="footnotes">${this.notes.map((note, i) => `<li id="note-${i + 1}">${note}</li>`).join("\n")}</ol>`);
    if (!html.length) html.push("<p><br></p>");

    const size = kid(body, "sectPr", "pgSz");
    const margin = kid(body, "sectPr", "pgMar");
    const [w, left, right] = [num(size, "w") ?? 11_906, num(margin, "left") ?? 1440, num(margin, "right") ?? 1440];
    const rules = [
      `body { ${styled({ ...this.base, "max-width": twips(Math.max(4000, w)), padding: `56px ${twips(right)} 80px ${twips(left)}` })} }`,
      "body > * + * { margin-top: 0 }",
      ":is(h1, h2, h3, h4, h5, h6) { text-wrap: wrap }",
      ...[...this.looks].map(([name, look]) => (styled(look) ? `${name} { ${styled(look)} }` : "")).filter(Boolean),
      "blockquote { padding: 0; border: 0; color: inherit }",
      `body > :is(ul, ol) { margin-bottom: ${this.looks.get("p")?.["margin-bottom"] ?? "0"} }`,
      "li + li, li > :is(ul, ol) { margin-top: 0 }",
      `table { width: auto; font-size: inherit; margin: 0 0 8px }`,
      "th, td { padding: 0 7px; border: 0; vertical-align: top } th { color: inherit; font-weight: inherit }",
      "td > p:last-child, th > p:last-child { margin-bottom: 0 }",
      "hr { margin: 24px 0 } .footnotes { font-size: .85em }",
    ];
    return { kind: "page" as const, format: "html" as const, source: html.join("\n"), style: rules.join("\n") };
  }

  // --- what the other files say

  private readTheme(theme: Document | undefined) {
    const elements = kid(theme?.documentElement, "themeElements");
    const font = (name: string) => attr(kid(elements, "fontScheme", name, "latin"), "typeface") || "Calibri";
    this.fonts = { major: font("majorFont"), minor: font("minorFont") };
    for (const el of kids(kid(elements, "clrScheme"))) this.colors.set(el.localName, attr(kids(el)[0], "lastClr") ?? attr(kids(el)[0], "val") ?? "000000");
  }

  private readStyles(doc: Document | undefined) {
    const root = doc?.documentElement;
    this.defaults = { pPr: kid(root, "docDefaults", "pPrDefault", "pPr"), rPr: kid(root, "docDefaults", "rPrDefault", "rPr") };
    for (const el of kids(root, "style")) {
      const style: Style = { id: attr(el, "styleId") ?? "", name: (attr(kid(el, "name"), "val") ?? "").toLowerCase(), type: attr(el, "type") ?? "paragraph", base: attr(kid(el, "basedOn"), "val"), pPr: kid(el, "pPr"), rPr: kid(el, "rPr"), el };
      this.styles.set(style.id, style);
      if (style.type === "paragraph" && isOn(attr(el, "default"))) this.usual = style;
    }
    const text = this.textLook([...this.chain(this.usual).map((s) => s.rPr), this.defaults.rPr]);
    const usual = this.paragraphLook(this.chain(this.usual).map((s) => s.pPr));
    this.base = { ...text, "line-height": usual["line-height"] ?? "1.2" };
    this.looks.set("p", without({ "margin-bottom": "0", ...usual }, this.base));
    for (let n = 1; n <= 6; n++) {
      const style = [...this.styles.values()].find((s) => s.name === `heading ${n}`);
      if (style) this.looks.set(`h${n}`, this.lookOf(style));
    }
  }
  private chain(style: Style | undefined): Style[] {
    const list: Style[] = [];
    for (let at = style; at && !list.includes(at); at = this.styles.get(at.base ?? "")) list.push(at);
    return list;
  }
  private lookOf(style: Style): Look {
    const chain = this.chain(style);
    return { "margin-top": "0", "margin-bottom": "0", ...this.textLook([...chain.map((s) => s.rPr), this.defaults.rPr]), ...this.paragraphLook(chain.map((s) => s.pPr)) };
  }

  private readNumbering(doc: Document | undefined) {
    const root = doc?.documentElement;
    const abstract = new Map(kids(root, "abstractNum").map((el) => [attr(el, "abstractNumId") ?? "", el]));
    const levelOf = (el: Element): Level => ({ format: attr(kid(el, "numFmt"), "val") ?? "decimal", text: attr(kid(el, "lvlText"), "val") ?? "", start: num(kid(el, "start"), "val") ?? 1, pPr: kid(el, "pPr"), rPr: kid(el, "rPr") });
    for (const el of kids(root, "num")) {
      const id = attr(el, "numId") ?? "";
      const from = attr(kid(el, "abstractNumId"), "val") ?? "";
      let source = abstract.get(from);
      // a list style points at another one
      const link = attr(kid(source, "numStyleLink"), "val");
      if (link) source = [...abstract.values()].find((a) => attr(kid(a, "styleLink"), "val") === link) ?? source;
      const levels: Level[] = [];
      for (const lvl of kids(source, "lvl")) levels[num(lvl, "ilvl") ?? 0] = levelOf(lvl);
      let own = false;
      for (const over of kids(el, "lvlOverride")) {
        const i = num(over, "ilvl") ?? 0;
        const whole = kid(over, "lvl");
        const start = num(kid(over, "startOverride"), "val");
        if (whole) levels[i] = levelOf(whole);
        if (start !== undefined && levels[i]) levels[i] = { ...levels[i], start };
        own ||= start !== undefined;
      }
      this.levels.set(id, levels);
      // lists made from the same one go on counting
      this.abstract.set(id, own ? `num ${id}` : from);
    }
  }

  /** Counts this item and gives its number, and its whole text such as "2.1". */
  private count(id: string, level: number): { n: number; text: string } {
    const key = this.abstract.get(id) ?? id;
    const levels = this.levels.get(id) ?? [];
    const counts = this.counts.get(key) ?? [];
    this.counts.set(key, counts);
    counts[level] = (counts[level] ?? (levels[level]?.start ?? 1) - 1) + 1;
    counts.length = level + 1;
    const text = (levels[level]?.text ?? "").replace(/%(\d)/g, (_, d: string) => {
      const i = Number(d) - 1;
      return figure(counts[i] ?? levels[i]?.start ?? 1, levels[i]?.format ?? "decimal");
    });
    return { n: counts[level]!, text };
  }

  // --- looks

  private color(el: Element | undefined, name = "val"): string | undefined {
    const value = attr(el, name);
    if (value && /^[0-9a-f]{6}$/i.test(value)) return `#${value.toLowerCase()}`;
    const themed = attr(el, name === "fill" ? "themeFill" : "themeColor");
    const key = themed && { text1: "dk1", background1: "lt1", text2: "dk2", background2: "lt2", dark1: "dk1", light1: "lt1", dark2: "dk2", light2: "lt2", hyperlink: "hlink", followedHyperlink: "folHlink" }[themed];
    const found = themed && this.colors.get(key || themed);
    return found ? css({ rgb: hex(found), alpha: 1 }) : undefined;
  }

  /** The nearest to the text first. */
  private textLook(from: (Element | undefined)[]): Look {
    const props = from.filter((el) => el !== undefined);
    const find = (name: string) => props.map((el) => kid(el, name)).find(Boolean);
    const on = (name: string) => {
      const el = find(name);
      return Boolean(el) && isOn(attr(el, "val") ?? "1");
    };
    const fonts = find("rFonts");
    const theme = attr(fonts, "asciiTheme") ?? attr(fonts, "hAnsiTheme");
    const face = theme ? (/major/i.test(theme) ? this.fonts.major : this.fonts.minor) : (attr(fonts, "ascii") ?? attr(fonts, "hAnsi") ?? "Times New Roman");
    const size = Number(attr(find("sz"), "val") ?? 20) / 2;
    const raised = attr(find("vertAlign"), "val");
    const lines = [!/^(?:none)?$/.test(attr(find("u"), "val") ?? "") && "underline", (on("strike") || on("dstrike")) && "line-through"].filter(Boolean).join(" ");
    const highlight = HIGHLIGHT[attr(find("highlight"), "val") ?? ""] ?? this.color(find("shd"), "fill");
    return {
      "font-family": fontStack(face),
      "font-size": `${round((size * 4) / 3)}px`,
      "font-weight": on("b") ? "700" : "400",
      "font-style": on("i") ? "italic" : "normal",
      color: this.color(find("color")) ?? BLACK,
      "text-decoration": lines || "none",
      ...(raised && raised !== "baseline" && { "vertical-align": raised === "superscript" ? "super" : "sub", "font-size": ".7em" }),
      ...(highlight && { background: highlight }),
      ...(on("caps") && { "text-transform": "uppercase" }),
      ...(on("smallCaps") && { "font-variant": "small-caps" }),
    };
  }

  private paragraphLook(from: (Element | undefined)[]): Look {
    const props = [...from, this.defaults.pPr].filter((el) => el !== undefined);
    // each of its sides is said on its own
    const find = (name: string, ...sides: string[]) => {
      for (const el of props) for (const side of sides) {
        const value = attr(kid(el, name), side);
        if (value !== undefined) return value;
      }
    };
    const look: Look = {};
    const align = find("jc", "val");
    look["text-align"] = align === "center" ? "center" : align === "right" || align === "end" ? "right" : align === "both" || align === "distribute" ? "justify" : "left";
    look["margin-top"] = twips(Number(find("spacing", "before") ?? 0));
    look["margin-bottom"] = twips(Number(find("spacing", "after") ?? 0));
    const line = Number(find("spacing", "line") ?? 240);
    look["line-height"] = /^(?:exact|atLeast)$/.test(find("spacing", "lineRule") ?? "") ? twips(line) : String(Math.round((line / 240) * 120) / 100);
    const left = Number(find("ind", "left", "start") ?? 0);
    const right = Number(find("ind", "right", "end") ?? 0);
    const first = Number(find("ind", "firstLine") ?? 0) - Number(find("ind", "hanging") ?? 0);
    if (left) look["padding-left"] = twips(left);
    if (right) look["padding-right"] = twips(right);
    if (first) look["text-indent"] = twips(first);
    const fill = this.color(props.map((el) => kid(el, "shd")).find(Boolean), "fill");
    if (fill) look.background = fill;
    const border = props.map((el) => kid(el, "pBdr")).find(Boolean);
    for (const side of ["top", "bottom", "left", "right"]) {
      const said = this.border(kid(border, side));
      if (said) look[`border-${side}`] = said;
    }
    if (kid(props[0], "bidi")) look.direction = "rtl";
    return look;
  }
  private border(el: Element | undefined): string | undefined {
    const kind = attr(el, "val");
    if (!el || !kind || /^(?:nil|none)$/.test(kind)) return;
    return `${Math.max(1, Math.round((num(el, "sz") ?? 4) / 6))}px ${/dash/i.test(kind) ? "dashed" : /dot/i.test(kind) ? "dotted" : kind === "double" ? "double" : "solid"} ${this.color(el, "color") ?? BLACK}`;
  }

  // --- the text

  private async blocks(elements: Element[], place: Place): Promise<string[]> {
    const out: string[] = [];
    let items: Indented[] = [];
    const flush = () => {
      // Word has a style for each depth, so only how far in they are tells which is inside which
      const outer: number[] = [];
      for (const item of items) {
        while (outer.length && item.left < outer.at(-1)! - 4) outer.pop();
        if (!outer.length || item.left > outer.at(-1)! + 4) outer.push(item.left);
        item.level = outer.length - 1;
        item.look = { "padding-left": `${round(Math.max(18, item.left - (outer.at(-2) ?? 0)))}px` };
      }
      if (items.length) out.push(listHtml(items));
      items = [];
    };
    for (const el of elements) {
      switch (el.localName) {
        case "p": {
          const { html, item } = await this.paragraph(el, place);
          if (item) items.push(item);
          else {
            flush();
            if (html) out.push(html);
          }
          break;
        }
        case "tbl":
          flush();
          out.push(await this.table(el, place));
          break;
        // a frame around other things, such as a table of contents
        case "sdt":
          flush();
          out.push(...(await this.blocks(kids(kid(el, "sdtContent")), place)));
          break;
        case "ins":
        case "moveTo":
        case "customXml":
        case "smartTag":
          flush();
          out.push(...(await this.blocks(kids(el), place)));
          break;
        case "AlternateContent":
          flush();
          out.push(...(await this.blocks(kids(kid(el, "Choice") ?? kid(el, "Fallback")), place)));
          break;
      }
    }
    flush();
    return out;
  }

  private async paragraph(el: Element, place: Place): Promise<{ html: string; item?: Indented }> {
    const own = kid(el, "pPr");
    const style = this.styles.get(attr(kid(own, "pStyle"), "val") ?? "") ?? this.usual;
    const chain = this.chain(style);
    const heading = Number(chain.map((s) => /^heading ([1-6])$/.exec(s.name)?.[1]).find(Boolean) ?? (style?.name === "title" ? 1 : 0));
    const numbered = [own, ...chain.map((s) => s.pPr)].map((p) => kid(p, "numPr")).find(Boolean);
    const id = attr(kid(numbered, "numId"), "val") ?? "0";
    const depth = num(kid(numbered, "ilvl"), "val") ?? 0;
    const level = this.levels.get(id)?.[depth];

    const boxes: string[] = [];
    const runs = await this.runs(kids(el), chain, place, boxes);
    const empty = !runs.some((run) => run.html !== undefined || run.text.trim());

    const look = { ...(empty ? this.textLook([kid(own, "rPr"), ...chain.map((s) => s.rPr), this.defaults.rPr]) : shared(runs.map((run) => run.look))), ...this.paragraphLook([own, ...(level ? [level.pPr] : []), ...chain.map((s) => s.pPr)]) };
    for (const run of runs) run.look = { ...look, ...run.look };

    // a paragraph with its own line below is a line
    if (empty && look["border-bottom"] && !boxes.length) return { html: `<hr style="border-top: ${look["border-bottom"]}">` };
    const break_ = all(el, "br").some((br) => attr(br, "type") === "page") && empty;
    if (break_) return { html: boxes.join("\n") };

    const list = level && !heading && level.format !== "none" && !empty;
    if (list) {
      const { n } = this.count(id, depth);
      const bullet = level.format === "bullet";
      const before = { ...this.base, ...this.looks.get("p") };
      const item = without(look, before);
      // the list itself sets them in
      for (const name of ["padding-left", "text-indent", "margin-top"]) delete item[name];
      if (this.looks.get("p")?.["margin-bottom"] && ![own, ...chain.map((s) => s.pPr)].some((p) => kid(p, "contextualSpacing"))) item["margin-bottom"] = look["margin-bottom"]!;
      else delete item["margin-bottom"];
      const marker = bullet ? bulletStyle(signOf(level.text, attr(kid(level.rPr, "rFonts"), "ascii"))) : /^%\d[.)]?$/.test(level.text) || !level.text ? (FORMATS[level.format] ?? "decimal") : "decimal";
      return { html: "", item: { level: 0, left: Number.parseFloat(look["padding-left"] ?? "") || 32, marker, ordered: !bullet, start: n, look: {}, item, html: runsHtml(runs, { ...before, ...look }) + boxes.join("") } };
    }

    let tag = heading ? `h${heading}` : /quote/.test(style?.name ?? "") ? "blockquote" : "p";
    let name = "";
    // other styles of the document become classes
    if (style && style !== this.usual && !(heading && style.name.startsWith("heading")) && !empty) {
      name = this.classes.get(style.id) ?? style.name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^(?=\d)/, "s-") ?? "";
      if (name) {
        this.classes.set(style.id, name);
        if (!this.looks.has(`.${name}`)) this.looks.set(`.${name}`, this.lookOf(style));
      }
    }
    const usual = { ...this.base, ...(name ? this.looks.get(`.${name}`) : this.looks.get(tag === "blockquote" ? "p" : tag)) };
    let inner = runsHtml(runs, { ...usual, ...look });
    if (level && heading && level.format !== "none" && !empty) {
      const { text } = this.count(id, depth);
      if (text) inner = `${esc(text)} ${inner}`;
    }
    if (empty && heading) tag = "p";
    if (empty && boxes.length) return { html: boxes.join("\n") };
    // what isn't in a style is said here; what the style has and this one hasn't is taken back
    const said = without(look, usual);
    for (const gone of ["padding-left", "padding-right", "text-indent", "background", "border-bottom", "border-top"]) if (usual[gone] && !look[gone]) said[gone] = gone === "background" ? "none" : "0";
    return { html: `<${tag}${name ? ` class="${name}"` : ""}${styleAttr(said)}>${inner || "<br>"}</${tag}>${boxes.join("\n")}` };
  }

  private async runs(elements: Element[], chain: Style[], place: Place, boxes: string[], href?: string): Promise<Run[]> {
    const out: Run[] = [];
    // a field has its instruction first and then what it shows
    let field = 0;
    let shown = true;
    let link: string | undefined;
    let said = "";
    for (const el of elements) {
      switch (el.localName) {
        case "hyperlink": {
          const to = place.relations.get([...el.attributes].find((a) => a.localName === "id" && a.prefix)?.value ?? "");
          out.push(...(await this.runs(kids(el), chain, place, boxes, isWeb(to?.target) ? to.target : undefined)));
          break;
        }
        case "ins":
        case "moveTo":
        case "smartTag":
        case "fldSimple":
        case "customXml":
        case "dir":
        case "bdo":
          out.push(...(await this.runs(kids(el), chain, place, boxes, href)));
          break;
        case "sdt":
          out.push(...(await this.runs(kids(kid(el, "sdtContent")), chain, place, boxes, href)));
          break;
        case "oMath":
        case "oMathPara":
          out.push({ text: all(el, "t").map((t) => t.textContent).join(""), look: { ...this.textLook([...chain.map((s) => s.rPr), this.defaults.rPr]), "font-style": "italic" } });
          break;
        case "r": {
          const rPr = kid(el, "rPr");
          if (isOn(attr(kid(rPr, "vanish"), "val") ?? (kid(rPr, "vanish") ? "1" : "0"))) break;
          const named = this.chain(this.styles.get(attr(kid(rPr, "rStyle"), "val") ?? ""));
          const look = this.textLook([rPr, ...named.map((s) => s.rPr), ...chain.map((s) => s.rPr), this.defaults.rPr]);
          for (const part of kids(el)) {
            const add = (run: Omit<Run, "look" | "href">) => shown && out.push({ ...run, look: { ...look }, href: href ?? link });
            switch (part.localName) {
              case "fldChar": {
                const type = attr(part, "fldCharType");
                if (type === "begin") {
                  field++;
                  shown = false;
                  said = "";
                } else if (type === "separate") {
                  shown = true;
                  const to = /HYPERLINK\s+"([^"]+)"/.exec(said)?.[1];
                  link = isWeb(to) ? to : undefined;
                } else {
                  field = Math.max(0, field - 1);
                  shown = true;
                  link = undefined;
                }
                break;
              }
              case "instrText":
                said += part.textContent;
                break;
              case "t":
                add({ text: part.textContent ?? "" });
                break;
              case "tab":
                add({ text: "\t" });
                break;
              case "noBreakHyphen":
                add({ text: "‑" });
                break;
              case "sym":
                add({ text: signOf(String.fromCharCode(Number.parseInt(attr(part, "char") ?? "2022", 16)), attr(part, "font")) });
                break;
              case "br":
              case "cr":
                if (!/^(?:page|column)$/.test(attr(part, "type") ?? "")) add({ text: "", html: "<br>" });
                break;
              case "footnoteReference":
              case "endnoteReference": {
                const id = attr(part, "id");
                const doc = part.localName === "footnoteReference" ? this.footnotes : this.endnotes;
                const note = kids(doc?.documentElement).find((n) => attr(n, "id") === id);
                if (!note) break;
                this.notes.push("");
                const n = this.notes.length;
                this.notes[n - 1] = (await this.blocks(kids(note), this.notePlace)).join("");
                out.push({ text: "", html: `<sup><a href="#note-${n}">${n}</a></sup>`, look: { ...look, "vertical-align": "", "font-size": "" } });
                break;
              }
              case "drawing":
              case "pict":
              case "object":
              case "AlternateContent": {
                const from = part.localName === "AlternateContent" ? (kid(part, "Choice") ?? kid(part, "Fallback")) : part;
                for (const box of all(from, "txbxContent")) boxes.push(`<div class="card">${(await this.blocks(kids(box), place)).join("\n")}</div>`);
                const picture = await this.picture(from, place);
                if (picture) add({ text: "", html: picture });
                break;
              }
            }
          }
          break;
        }
      }
    }
    return out;
  }

  private async picture(el: Element | undefined, { relations }: Place): Promise<string | undefined> {
    const blip = all(el, "blip")[0];
    const old = all(el, "imagedata")[0];
    if (!blip && !old) return;
    const id = [...((blip ?? old)?.attributes ?? [])].find((a) => /^(?:embed|id)$/.test(a.localName) && a.prefix)?.value;
    const target = relations.get(id ?? "");
    const crop = all(el, "srcRect")[0];
    const data = target && !target.outside ? await this.zip.picture(target.target, ["l", "t", "r", "b"].map((side) => (num(crop, side) ?? 0) / 100_000) as [number, number, number, number]) : undefined;
    const extent = all(el, "extent")[0];
    const width = (num(extent, "cx") ?? 0) / EMU;
    const said = attr(all(el, "docPr")[0], "descr") ?? "";
    const anchor = all(el, "anchor")[0];
    const side = anchor && (all(anchor, "wrapSquare")[0] || all(anchor, "wrapTight")[0]) ? (/right/.test(kid(anchor, "positionH", "align")?.textContent ?? "") ? "right" : "left") : undefined;
    return `<img${data ? ` src="${data}"` : ""} alt="${esc(said || (data ? "" : "A picture of a kind that can't be shown"))}"${styleAttr({ ...(width && { width: `${round(width)}px` }), height: "auto", "max-height": "none", ...(side && { float: side, margin: side === "right" ? "4px 0 8px 16px" : "4px 16px 8px 0" }) })}>`;
  }

  private async table(el: Element, place: Place): Promise<string> {
    const props = kid(el, "tblPr");
    const style = this.chain(this.styles.get(attr(kid(props, "tblStyle"), "val") ?? ""));
    const has = (name: string, bit: number) => {
      const own = attr(kid(props, "tblLook"), name);
      return own !== undefined ? isOn(own) : Boolean(Number.parseInt(attr(kid(props, "tblLook"), "val") ?? "0", 16) & bit);
    };
    const borders = [props, ...style.map((s) => kid(s.el, "tblPr"))].map((p) => kid(p, "tblBorders")).find(Boolean);
    const rows = kids(el).flatMap((child) => (child.localName === "tr" ? [child] : child.localName === "sdt" || child.localName === "ins" ? all(child, "tr") : []));
    const widths = kids(kid(el, "tblGrid"), "gridCol").map((col) => num(col, "w") ?? 0);
    const total = widths.reduce((sum, w) => sum + w, 0);

    // cells that go on below are found by their column
    const grid = rows.map((tr) => {
      let at = num(kid(tr, "trPr", "gridBefore"), "val") ?? 0;
      return kids(tr).flatMap((child) => (child.localName === "tc" ? [child] : child.localName === "sdt" ? all(child, "tc") : [])).map((tc) => {
        const tcPr = kid(tc, "tcPr");
        const span = num(kid(tcPr, "gridSpan"), "val") ?? 1;
        const merge = kid(tcPr, "vMerge");
        const cell = { tc, tcPr, at, span, goesOn: Boolean(merge) && attr(merge, "val") !== "restart" };
        at += span;
        return cell;
      });
    });
    const out: string[] = [];
    for (const [r, row] of grid.entries()) {
      const head = r === 0 && has("firstRow", 0x20);
      const cells: string[] = [];
      for (const [c, { tc, tcPr, at, span, goesOn }] of row.entries()) {
        if (goesOn) continue;
        let down = 1;
        while (grid[r + down]?.some((cell) => cell.at === at && cell.goesOn)) down++;
        const parts = [head && "firstRow", r === rows.length - 1 && has("lastRow", 0x40) && "lastRow", c === 0 && has("firstColumn", 0x80) && "firstCol", c === row.length - 1 && has("lastColumn", 0x100) && "lastCol", !has("noHBand", 0x200) && !head && ((r - (has("firstRow", 0x20) ? 1 : 0)) % 2 ? "band2Horz" : "band1Horz")];
        const from = parts.flatMap((name) => (name ? style.flatMap((s) => kids(s.el, "tblStylePr").filter((p) => attr(p, "type") === name)) : []));
        const look: Look = {};
        const fill = [tcPr, ...from.map((p) => kid(p, "tcPr")), ...style.map((s) => kid(s.el, "tcPr"))].map((p) => kid(p, "shd")).map((shd) => (shd ? (this.color(shd, "fill") ?? "") : undefined)).find((f) => f !== undefined);
        if (fill) look.background = fill;
        for (const [side, between] of [["top", r ? "insideH" : "top"], ["bottom", r + down < rows.length ? "insideH" : "bottom"], ["left", c ? "insideV" : "left"], ["right", c < row.length - 1 ? "insideV" : "right"]] as const) {
          const own = [kid(tcPr, "tcBorders", side), ...from.map((p) => kid(p, "tcPr", "tcBorders", side)), kid(borders, between)].find(Boolean);
          const line = this.border(own);
          if (line) look[`border-${side}`] = line;
        }
        const valign = attr(kid(tcPr, "vAlign"), "val");
        if (valign === "center" || valign === "bottom") look["vertical-align"] = valign === "center" ? "middle" : "bottom";
        const runs = from.map((p) => kid(p, "rPr")).filter((p) => p !== undefined);
        if (runs.length) Object.assign(look, without(this.textLook([...runs, this.defaults.rPr]), this.textLook([this.defaults.rPr])));
        const html = (await this.blocks(kids(tc), place)).join("\n");
        // one plain paragraph is simply the cell's text
        const only = /^<p(?: style="([^"]*)")?>((?:(?!<\/?p[ >])[\s\S])*)<\/p>$/.exec(html);
        const margin = this.looks.get("p")?.["margin-bottom"];
        const tag = head ? "th" : "td";
        const simple = only && (!only[1] || /^text-align: \w+$/.test(only[1]) || (only[1] === "margin-bottom: 0px" && margin));
        if (simple && only[1]?.startsWith("text-align")) look["text-align"] = only[1].split(": ")[1]!;
        cells.push(`<${tag}${span > 1 ? ` colspan="${span}"` : ""}${down > 1 ? ` rowspan="${down}"` : ""}${styleAttr(look)}>${simple ? only[2] : html}</${tag}>`);
      }
      out.push(`<tr>${cells.join("")}</tr>`);
    }
    const align = attr(kid(props, "jc"), "val");
    const look: Look = { ...(total && { width: twips(total) }), "max-width": "100%", ...(align === "center" && { "margin-left": "auto", "margin-right": "auto" }) };
    const cols = total ? `<colgroup>${widths.map((w) => `<col style="width: ${round((100 * w) / total)}%">`).join("")}</colgroup>\n` : "";
    return `<table${styleAttr(look)}>\n${cols}${out.join("\n")}\n</table>`;
  }
}

const FORMATS: Record<string, string> = { lowerLetter: "lower-alpha", upperLetter: "upper-alpha", lowerRoman: "lower-roman", upperRoman: "upper-roman", decimalZero: "decimal-leading-zero" };
function figure(n: number, format: string): string {
  if (/Letter$/.test(format)) {
    const letter = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
    return format === "upperLetter" ? letter.toUpperCase() : letter;
  }
  if (/Roman$/.test(format)) {
    let out = "";
    for (const [value, sign] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as const) for (; n >= value; n -= value) out += sign;
    return format === "upperRoman" ? out.toUpperCase() : out;
  }
  return format === "decimalZero" ? String(n).padStart(2, "0") : format === "none" || format === "bullet" ? "" : String(n);
}
