import { all, attr, type Color, colorIn, css, esc, kid, kids, num, round, type Scheme } from "./office.ts";

/** A chart from an Office file, drawn from the numbers it keeps: bars, lines, areas, pies and points. */
interface Series {
  name: string;
  labels: string[];
  values: (number | undefined)[];
  color: string;
  /** own colours of single bars or pieces */
  points: Map<number, string>;
  kind: string;
  across: boolean;
  stacked: string;
}

function cached(el: Element | undefined): string[] {
  const cache = [...kids(el), ...kids(kids(el)[0])].find((child) => /(?:Cache|Lit)$/.test(child.localName));
  const list: string[] = [];
  for (const pt of kids(cache?.localName === "multiLvlStrCache" ? kid(cache, "lvl") : cache, "pt")) list[num(pt, "idx") ?? list.length] = kid(pt, "v")?.textContent ?? "";
  return Array.from({ length: Math.min(2000, num(kid(cache, "ptCount"), "val") ?? list.length) }, (_, i) => list[i] ?? "");
}

/** A round distance between two lines of the grid. */
function step(span: number): number {
  const rough = span / 5;
  const ten = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= rough * 0.999) ?? rough;
}
function short(n: number): string {
  const size = Math.abs(n);
  return size >= 1e9 ? `${round(n / 1e9)}B` : size >= 1e6 ? `${round(n / 1e6)}M` : size >= 10_000 ? `${round(n / 1e3)}K` : String(Number(n.toPrecision(Number.isInteger(n) ? 6 : 4)));
}

export function chartSvg(doc: Document, scheme: Scheme, w: number, h: number, ink: string, font: number): string | undefined {
  const chart = kid(doc.documentElement, "chart");
  const area = kid(chart, "plotArea");
  const accent = (i: number) => {
    const dark = Math.floor(i / 6) % 2 ? 0.6 : 1;
    return css({ rgb: (scheme(`accent${(i % 6) + 1}`) ?? [68, 114, 196]).map((n) => n * dark) as Color["rgb"], alpha: 1 });
  };
  const paint = (el: Element | undefined) => {
    const color = colorIn(kid(el, "spPr", "solidFill"), scheme) ?? colorIn(kid(el, "spPr", "ln", "solidFill"), scheme);
    return color && css(color);
  };
  const series: Series[] = [];
  for (const plot of kids(area).filter((el) => /Chart$/.test(el.localName))) {
    const type = plot.localName.replace(/3D|Chart$/g, "").replace("ofPie", "pie");
    for (const ser of kids(plot, "ser")) {
      const i = num(kid(ser, "idx"), "val") ?? series.length;
      const values = cached(kid(ser, "val") ?? kid(ser, "yVal")).map((v) => (v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v)));
      if (!values.some((v) => v !== undefined)) continue;
      const grouping = attr(kid(plot, "grouping"), "val") ?? "";
      series.push({
        name: cached(kid(ser, "tx"))[0] ?? kid(ser, "tx", "v")?.textContent ?? "",
        labels: cached(kid(ser, "cat") ?? kid(ser, "xVal")),
        values,
        color: paint(ser) ?? accent(i),
        points: new Map(kids(ser, "dPt").map((pt): [number, string] => [num(kid(pt, "idx"), "val") ?? 0, paint(pt) ?? ""]).filter(([, color]) => color)),
        kind: /^(?:bar|area|scatter|bubble|pie|doughnut)$/.test(type) ? type : "line",
        across: attr(kid(plot, "barDir"), "val") === "bar",
        stacked: /tacked$/.test(grouping) ? grouping : "",
      });
    }
  }
  const [first] = series;
  if (!first) return;

  const out: string[] = [];
  const text = (x: number, y: number, words: string, { anchor = "middle", size = font, color = ink, more = "" } = {}) =>
    out.push(`<text x="${round(x)}" y="${round(y)}" font-size="${round(size)}" text-anchor="${anchor}" fill="${color}"${more}>${esc(words)}</text>`);
  const wide = (words: string) => words.length * font * 0.55;
  const shows = (name: string) => all(area, name).some((el) => attr(el, "val") === "1");

  const title = kid(chart, "title");
  const name = all(title, "t").map((t) => t.textContent).join("") || (title && series.length === 1 ? first.name : "");
  let top = font * 0.6;
  let bottom = h - font * 0.6;
  if (name) {
    text(w / 2, top + font * 1.3, name, { size: font * 1.3, more: ' font-weight="600"' });
    top += font * 2.2;
  }
  const round_ = /^(?:pie|doughnut)$/.test(first.kind);
  const pieceColor = (i: number) => first.points.get(i) ?? accent(i);
  const entries = round_ ? first.labels.map((label, i): [string, string] => [label, pieceColor(i)]) : series.map((s): [string, string] => [s.name, s.color]);
  if (kid(chart, "legend") && entries.some(([label]) => label)) {
    const rows: [string, string][][] = [[]];
    let used = 0;
    for (const entry of entries.slice(0, 24)) {
      const need = wide(entry[0]) + font * 2.4;
      if (used + need > w - font && rows.at(-1)!.length) {
        rows.push([]);
        used = 0;
      }
      rows.at(-1)!.push(entry);
      used += need;
    }
    bottom -= rows.length * font * 1.6;
    rows.forEach((row, n) => {
      let x = (w - row.reduce((sum, [label]) => sum + wide(label) + font * 2.4, 0)) / 2 + font * 0.5;
      const y = bottom + (n + 1) * font * 1.6 - font * 0.3;
      for (const [label, color] of row) {
        out.push(`<rect x="${round(x)}" y="${round(y - font * 0.8)}" width="${round(font * 0.8)}" height="${round(font * 0.8)}" fill="${color}"/>`);
        text(x + font * 1.1, y, label, { anchor: "start" });
        x += wide(label) + font * 2.4;
      }
    });
  }

  if (round_) {
    const total = first.values.reduce<number>((sum, v) => sum + Math.max(0, v ?? 0), 0) || 1;
    const [cx, cy] = [w / 2, (top + bottom) / 2];
    const r = Math.max(4, Math.min(w, bottom - top) / 2 - font * 0.5);
    const hole = first.kind === "doughnut" ? (r * (num(all(area, "holeSize")[0], "val") ?? 50)) / 100 : 0;
    const at = (a: number, d: number) => `${round(cx + d * Math.cos(a))} ${round(cy + d * Math.sin(a))}`;
    let angle = -Math.PI / 2;
    first.values.forEach((v, i) => {
      const part = Math.max(0, v ?? 0) / total;
      if (!part) return;
      const to = angle + Math.min(part, 0.9999) * 2 * Math.PI;
      const large = part > 0.5 ? 1 : 0;
      const back = hole ? `L${at(to, hole)}A${round(hole)} ${round(hole)} 0 ${large} 0 ${at(angle, hole)}` : `L${round(cx)} ${round(cy)}`;
      out.push(`<path d="M${at(angle, r)}A${round(r)} ${round(r)} 0 ${large} 1 ${at(to, r)}${back}Z" fill="${pieceColor(i)}" stroke="#fff"/>`);
      if ((shows("showVal") || shows("showPercent")) && part > 0.03) {
        const middle = (angle + to) / 2;
        const d = hole ? (r + hole) / 2 : r * 0.65;
        text(cx + d * Math.cos(middle), cy + d * Math.sin(middle) + font * 0.35, shows("showPercent") ? `${Math.round(part * 100)}%` : short(v!), { color: "#fff" });
      }
      angle = to;
    });
  } else {
    const flat = series.every((s) => s.kind === "bar" && s.across);
    const dots = series.some((s) => /scatter|bubble/.test(s.kind));
    const percent = series.some((s) => s.stacked === "percentStacked");
    const count = Math.max(...series.map((s) => s.values.length));
    const bars = series.filter((s) => s.kind === "bar");
    const sums = new Map<string, number>();
    /** from where to where each value goes */
    const spans = series.map((s) =>
      s.values.map((v, i): [number, number] | undefined => {
        if (v === undefined) return;
        if (!s.stacked) return [0, v];
        const whole = percent ? series.filter((o) => o.kind === s.kind).reduce((sum, o) => sum + Math.abs(o.values[i] ?? 0), 0) / 100 || 1 : 1;
        const key = `${s.kind} ${i} ${v < 0}`;
        const from = sums.get(key) ?? 0;
        sums.set(key, from + v / whole);
        return [from, from + v / whole];
      }),
    );
    const values = spans.flat().flatMap((s) => (s ? [s[1]] : []));
    const axis = kids(area, "valAx")[dots ? 1 : 0];
    const said = (what: string) => num(kid(axis, "scaling", what), "val");
    const lowest = Math.min(...values);
    const highest = Math.max(...values, bars.length ? 0 : lowest);
    let least = said("min") ?? (lowest >= 0 && (bars.length || lowest < highest * 0.8) ? 0 : lowest);
    let most = said("max") ?? (percent ? 100 : highest);
    const by = num(kid(axis, "majorUnit"), "val") || step(most - least || Math.abs(most) || 1);
    least = said("min") ?? Math.floor(least / by + 1e-9) * by;
    most = said("max") ?? Math.ceil(most / by - 1e-9) * by;
    if (most <= least) most = least + by;
    const ticks = Array.from({ length: Math.min(21, Math.floor((most - least) / by + 1e-6) + 1) }, (_, i) => least + i * by);
    const unit = percent ? "%" : "";

    const labels = series.find((s) => s.labels.length)?.labels ?? [];
    const names = Array.from({ length: count }, (_, i) => labels[i] || String(i + 1));
    const beside = flat ? Math.min(w * 0.35, Math.max(...names.map(wide)) + font) : Math.max(...ticks.map((t) => wide(short(t) + unit))) + font * 1.2;
    const [x0, x1, y0, y1] = [beside + font * 0.4, w - font * 1.2, top + font * 0.5, bottom - font * 1.7];
    const along = (v: number) => {
      const part = (Math.max(least, Math.min(most, v)) - least) / (most - least);
      return flat ? x0 + part * (x1 - x0) : y1 - part * (y1 - y0);
    };
    for (const t of ticks) {
      const at = round(along(t));
      out.push(`<path d="${flat ? `M${at} ${round(y0)}V${round(y1)}` : `M${round(x0)} ${at}H${round(x1)}`}" stroke="${ink}" stroke-opacity=".15"/>`);
      if (flat) text(at, y1 + font * 1.3, short(t) + unit);
      else text(x0 - font * 0.5, at + font * 0.35, short(t) + unit, { anchor: "end" });
    }

    const numbers = dots ? series.flatMap((s) => s.labels.map(Number)).filter(Number.isFinite) : [];
    const across = numbers.length ? { from: Math.min(...numbers), span: Math.max(...numbers) - Math.min(...numbers) || 1 } : undefined;
    const slot = ((flat ? y1 - y0 : x1 - x0) || 1) / count;
    const middle = (i: number) => (flat ? y0 : x0) + slot * (i + 0.5);
    if (across) for (const t of [0, 0.25, 0.5, 0.75, 1]) text(x0 + t * (x1 - x0), y1 + font * 1.3, short(across.from + t * across.span));
    else {
      const longest = flat ? Math.floor(beside / (font * 0.55)) : 24;
      const cut = names.map((label) => (label.length > longest ? `${label.slice(0, longest - 1)}…` : label));
      // when they don't fit side by side, only some are named
      const every = Math.max(1, Math.ceil((flat ? font * 1.3 : Math.max(...cut.map(wide)) + font * 0.4) / slot));
      cut.forEach((label, i) => {
        if (i % every) return;
        if (flat) text(x0 - font * 0.5, middle(i) + font * 0.35, label, { anchor: "end" });
        else text(middle(i), y1 + font * 1.3, label);
      });
    }

    const lanes = bars.some((s) => s.stacked) ? 1 : Math.max(1, bars.length);
    const labelled = shows("showVal") && (flat ? font * 1.1 : Math.max(...series.flatMap((s) => s.values.map((v) => (v === undefined ? 0 : wide(short(v))))))) < slot / lanes;
    const thick = slot / (lanes + (num(all(area, "gapWidth")[0], "val") ?? 150) / 100);
    series.forEach((s, n) => {
      const span = spans[n]!;
      if (s.kind === "bar") {
        const lane = s.stacked ? 0 : bars.indexOf(s);
        span.forEach((v, i) => {
          if (!v) return;
          const [a, b] = [along(v[0]), along(v[1])];
          const start = middle(i) - (thick * lanes) / 2 + lane * thick;
          const [x, y, bw, bh] = flat ? [Math.min(a, b), start, Math.abs(b - a), thick] : [start, Math.min(a, b), thick, Math.abs(b - a)];
          out.push(`<rect x="${round(x)}" y="${round(y)}" width="${round(bw)}" height="${round(bh)}" fill="${s.points.get(i) ?? s.color}"/>`);
          if (!labelled) return;
          const words = short(s.values[i]!);
          if (s.stacked) text(x + bw / 2, y + bh / 2 + font * 0.35, words);
          else if (flat) text(b + font * 0.3, y + bh / 2 + font * 0.35, words, { anchor: "start" });
          else text(x + bw / 2, b - font * 0.3, words);
        });
        return;
      }
      const points = span.flatMap((v, i) => (v ? [{ x: across ? x0 + ((Number(s.labels[i]) - across.from) / across.span) * (x1 - x0) : middle(i), y: along(v[1]), from: along(v[0]), value: s.values[i]! }] : []));
      const line = points.map(({ x, y }) => `${round(x)} ${round(y)}`);
      if (s.kind === "area") out.push(`<path d="M${[...line, ...[...points].reverse().map(({ x, from }) => `${round(x)} ${round(from)}`)].join("L")}Z" fill="${s.color}" fill-opacity=".75"/>`);
      if (s.kind === "line") out.push(`<path d="M${line.join("L")}" fill="none" stroke="${s.color}" stroke-width="${round(font / 5)}" stroke-linejoin="round"/>`);
      if (/scatter|bubble/.test(s.kind) || (s.kind === "line" && points.length <= 30)) for (const { x, y } of points) out.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(font / 4)}" fill="${s.color}"/>`);
      if (labelled && s.kind === "line") for (const { x, y, value } of points) text(x, y - font * 0.5, short(value));
    });
    const zero = round(along(0));
    out.push(`<path d="${flat ? `M${zero} ${round(y0)}V${round(y1)}` : `M${round(x0)} ${zero}H${round(x1)}`}" stroke="${ink}" stroke-opacity=".5"/>`);
  }
  return `<svg viewBox="0 0 ${round(w)} ${round(h)}" width="${round(w)}" height="${round(h)}" role="img" aria-label="${esc(name || "Chart")}">\n${out.join("\n")}\n</svg>`;
}
