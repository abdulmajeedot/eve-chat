import type { Finding, Work } from "../server/check.ts";
import { boxesOf, slidesIn, unseen } from "./render.ts";

/** The layout check: this page is opened by the server, measures slides and sends back what is wrong. */
interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** Less than this is nothing anybody sees. */
const NEAR = 3;

const areaOf = ({ left, top, right, bottom }: DOMRect): Area => ({ left, top, right, bottom });
const around = (areas: Area[]): Area | undefined =>
  areas.length ? { left: Math.min(...areas.map((a) => a.left)), top: Math.min(...areas.map((a) => a.top)), right: Math.max(...areas.map((a) => a.right)), bottom: Math.max(...areas.map((a) => a.bottom)) } : undefined;
const meet = (a: Area, b: Area) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > NEAR && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > NEAR;
const within = (a: Area, b: Area) => a.left >= b.left - NEAR && a.top >= b.top - NEAR && a.right <= b.right + NEAR && a.bottom <= b.bottom + NEAR;

/** Each line of text, about as high as its letters. */
function linesIn(el: Element): Area[] {
  const page = el.ownerDocument;
  const walker = page.createTreeWalker(el, 4);
  const range = page.createRange();
  const lines: Area[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue!.trim() || node.parentElement!.closest("style, title, desc, aside.notes")) continue;
    range.selectNode(node);
    for (const rect of range.getClientRects()) {
      const inset = rect.height * 0.14;
      if (rect.width > 1 && rect.height) lines.push({ left: rect.left, top: rect.top + inset, right: rect.right, bottom: rect.bottom - inset });
    }
  }
  return lines;
}

const seen = (el: Element) => {
  const { backgroundColor, backgroundImage, borderTopWidth, borderTopStyle, borderBottomWidth, borderBottomStyle, borderLeftWidth, borderLeftStyle, borderRightWidth, borderRightStyle } = getComputedStyle(el);
  const filled = !/, 0\)$|^transparent$/.test(backgroundColor) || backgroundImage !== "none";
  const framed = [[borderTopWidth, borderTopStyle], [borderBottomWidth, borderBottomStyle], [borderLeftWidth, borderLeftStyle], [borderRightWidth, borderRightStyle]].every(([width, style]) => parseFloat(width!) > 0 && style !== "none");
  return { filled, framed };
};

const short = (text: string | Element) => {
  if (typeof text !== "string") return short((text as HTMLElement).innerText ?? text.textContent ?? "");
  const words = text.replace(/\s+/g, " ").trim();
  return words.length > 40 ? `${words.slice(0, 38).trimEnd()}…` : words;
};
const px = (n: number) => `${Math.ceil(n)} px`;

function look(slide: HTMLElement, number: number, { boxes: wanted }: Work): Finding[] {
  const findings: Finding[] = [];
  const say = (key: string, text: string) => findings.push({ key, slide: number, text });
  const edge = slide.getBoundingClientRect();
  const boxes = boxesOf(slide);
  const exact = slide.hasAttribute("data-exact");
  const empty: { name: string; height: number }[] = [];

  if (!boxes.length) {
    const zoom = Number(slide.style.zoom) || 1;
    if (zoom < 0.9) say("small", `there is too much on it, so it is drawn at ${Math.round(zoom * 100)} %.`);
  }
  if (wanted && !exact) {
    const loose = [...slide.children].filter((el) => !el.matches("aside.notes, [data-placed], style") && getComputedStyle(el).position !== "absolute");
    if (loose.length) say("loose", `${loose.slice(0, 4).map((el) => `<${el.localName}>${el.textContent?.trim() ? ` “${short(el)}”` : ""}`).join(", ")} ${loose.length === 1 ? "isn't" : "aren't"} in a box. Put everything into <div class="box" style="left; top; width; height"> directly in the section.`);
  }

  const things = boxes.map((el, i) => {
    const words = short(el);
    const { transform } = el.style;
    // a turned box is measured as if it weren't
    el.style.setProperty("transform", "none", "important");
    const straight = areaOf(el.getBoundingClientRect());
    const lines = linesIn(el);
    const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(el);
    const inner: Area = { left: straight.left + parseFloat(paddingLeft), top: straight.top + parseFloat(paddingTop), right: straight.right - parseFloat(paddingRight), bottom: straight.bottom - parseFloat(paddingBottom) };
    const content = around([...lines, ...[...el.querySelectorAll("table, img, .card")].map((part) => areaOf(part.getBoundingClientRect()))]);
    const name = `box ${words ? `“${words}”` : i + 1} (left ${Math.round(straight.left - edge.left)}, top ${Math.round(straight.top - edge.top)})`;
    const key = words || String(i);
    const size = { width: straight.right - straight.left, height: straight.bottom - straight.top };
    if (content) {
      const over = Math.max(0, inner.top - content.top) + Math.max(0, content.bottom - inner.bottom);
      const wide = Math.max(0, inner.left - content.left) + Math.max(0, content.right - inner.right);
      if (over > NEAR) say(`high ${key}`, `${name} is ${px(size.height)} high, but what is in it needs ${px(size.height + over)}.`);
      if (wide > NEAR) say(`wide ${key}`, `${name} is ${px(size.width)} wide, but what is in it needs ${px(size.width + wide)}.`);
    }
    // looks unfinished, and nobody sees it in the source
    const text = around([...lines, ...[...el.querySelectorAll("table, img, svg, .card")].map((part) => areaOf(part.getBoundingClientRect()))]);
    const spare = text && seen(el).filled ? inner.bottom - inner.top - (text.bottom - text.top) : 0;
    if (!exact && spare > 90 && spare > (size.height - spare) * 0.55) empty.push({ name, height: size.height - spare });
    for (const part of el.matches(".big") ? [el] : el.querySelectorAll<HTMLElement>(".big")) {
      const font = parseFloat(getComputedStyle(part).fontSize);
      if (!exact && font < 36) say(`big ${short(part)}`, `the .big “${short(part)}” is only ${px(font)}, because another rule of the style wins, such as ".card p". Write .card .big for it.`);
    }
    // a panel inside of it
    for (const part of el.querySelectorAll("*")) {
      if (part.closest("svg")) continue;
      const { filled, framed } = seen(part);
      if (!filled && !framed) continue;
      const text = around(linesIn(part));
      if (text && !within(text, areaOf(part.getBoundingClientRect()))) say(`panel ${short(part)}`, `in ${name}, the text “${short(part)}” is larger than its panel.`);
    }
    // the letters in a drawing
    for (const svg of el.querySelectorAll("svg")) {
      const text = around(linesIn(svg));
      if (text && !exact && !within(text, areaOf(svg.getBoundingClientRect()))) say(`drawing ${key}`, `in ${name}, words of the <svg> are cut off at its edge.`);
    }
    if (transform) el.style.setProperty("transform", transform);
    else el.style.removeProperty("transform");
    const { filled, framed } = seen(el);
    const turned = /rotate/.test(transform);
    return { name, words, lines: turned ? linesIn(el) : lines, area: areaOf(el.getBoundingClientRect()), filled, framed, turned, key };
  });

  if (empty.length) {
    const high = Math.max(...empty.map(({ height }) => height));
    say(`empty ${empty.map(({ name }) => name).join()}`, `${empty.map(({ name }) => name).join(", ")} ${empty.length === 1 ? "is" : "are"} half empty; the content needs about ${px(high)}. Make the box lower, or its text and numbers larger, and use the space below for something that helps.`);
  }
  for (const { name, key, lines } of things) {
    const text = around(lines);
    if (text && !within(text, edge)) say(`edge ${key}`, `the text of ${name} goes over the edge of the slide.`);
  }
  things.forEach((a, i) =>
    things.slice(i + 1).forEach((b) => {
      const pair = `${a.key} ${b.key}`;
      if (a.lines.some((line) => b.lines.some((other) => meet(line, other)))) return say(`over ${pair}`, `the texts of ${a.name} and ${b.name} lie on each other.`);
      for (const [text, panel] of [[a, b], [b, a]] as const) {
        if ((!panel.filled && !panel.framed) || panel.turned) continue;
        const hit = text.lines.filter((line) => meet(line, panel.area));
        if (!hit.length) continue;
        if (panel === b && panel.filled) return say(`behind ${pair}`, `${b.name} covers text of ${a.name}.`);
        if (hit.some((line) => !within(line, panel.area))) return say(`across ${pair}`, `the text of ${text.name} runs over the edge of ${panel.name}.`);
      }
    }),
  );
  return findings;
}

const address = `${import.meta.env.BASE_URL}check/${location.hash.slice(1)}`;
const work = (await (await fetch(address)).json()) as Work;
const all = (slides: string[]) => ({ kind: "presentation", format: "html", style: work.style, source: slides.join("\n\n") }) as const;
const measured = (slides: { number: number; source: string }[]) =>
  slides.length ? unseen(all(slides.map(({ source }) => source)), (page) => slidesIn(page).flatMap((slide, i) => look(slide, slides[i]?.number ?? 0, work))) : Promise.resolve([]);
const old = new Set((await measured(work.before.map((source) => ({ number: 0, source })))).map(({ key }) => key));
const fresh = (await measured(work.now)).filter(({ key }) => !old.has(key));
await fetch(address, { method: "POST", body: JSON.stringify(fresh) });
