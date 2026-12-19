import { attr, kid, kids, num, round } from "./office.ts";

/** The outlines of PowerPoint's shapes, as paths of an SVG. */

/** Works out the formulas that a shape's points are given with. */
function guides(geometry: Element, w: number, h: number): (name: string | undefined) => number {
  const least = Math.min(w, h);
  const known = new Map<string, number>(Object.entries({ l: 0, t: 0, r: w, b: h, w, h, hc: w / 2, vc: h / 2, ss: least, ls: Math.max(w, h), cd2: 10_800_000, cd4: 5_400_000, cd8: 2_700_000, "3cd4": 16_200_000, "3cd8": 8_100_000, "5cd8": 13_500_000, "7cd8": 18_900_000 }));
  for (let n = 2; n <= 32; n++) {
    known.set(`wd${n}`, w / n);
    known.set(`hd${n}`, h / n);
    known.set(`ssd${n}`, least / n);
  }
  const value = (name: string | undefined): number => known.get(name ?? "") ?? (Number(name) || 0);
  const turn = (n: number) => (n / 60_000) * (Math.PI / 180);
  for (const gd of [...kids(kid(geometry, "avLst"), "gd"), ...kids(kid(geometry, "gdLst"), "gd")]) {
    const [op, ...names] = (attr(gd, "fmla") ?? "").trim().split(/\s+/);
    const [x = 0, y = 0, z = 0] = names.map(value);
    const result: Record<string, () => number> = {
      val: () => x,
      "*/": () => (x * y) / z,
      "+-": () => x + y - z,
      "+/": () => (x + y) / z,
      "?:": () => (x > 0 ? y : z),
      abs: () => Math.abs(x),
      min: () => Math.min(x, y),
      max: () => Math.max(x, y),
      pin: () => Math.max(x, Math.min(y, z)),
      sqrt: () => Math.sqrt(x),
      mod: () => Math.hypot(x, y, z),
      sin: () => x * Math.sin(turn(y)),
      cos: () => x * Math.cos(turn(y)),
      tan: () => x * Math.tan(turn(y)),
      at2: () => (Math.atan2(y, x) * 180 * 60_000) / Math.PI,
      cat2: () => x * Math.cos(Math.atan2(z, y)),
      sat2: () => x * Math.sin(Math.atan2(z, y)),
    };
    const found = result[op ?? ""]?.() ?? 0;
    known.set(attr(gd, "name") ?? "", Number.isFinite(found) ? found : 0);
  }
  return value;
}

/** A shape drawn by hand. `w` and `h` are in EMU; `k` makes them pixels. */
export function customPath(geometry: Element, w: number, h: number, k: number): string {
  const value = guides(geometry, w, h);
  let out = "";
  for (const path of kids(kid(geometry, "pathLst"), "path")) {
    const sx = (k * w) / (num(path, "w") || w || 1);
    const sy = (k * h) / (num(path, "h") || h || 1);
    let x = 0;
    let y = 0;
    const point = (pt: Element | undefined) => {
      x = value(attr(pt, "x"));
      y = value(attr(pt, "y"));
      return `${round(x * sx)} ${round(y * sy)}`;
    };
    for (const step of kids(path)) {
      const name = step.localName;
      const points = kids(step, "pt");
      if (name === "moveTo") out += `M${point(points[0])}`;
      else if (name === "lnTo") out += `L${point(points[0])}`;
      else if (name === "cubicBezTo") out += `C${points.map(point).join(" ")}`;
      else if (name === "quadBezTo") out += `Q${points.map(point).join(" ")}`;
      else if (name === "close") out += "Z";
      else if (name === "arcTo") {
        const [rx, ry, from, by] = ["wR", "hR", "stAng", "swAng"].map((a) => value(attr(step, a))) as [number, number, number, number];
        // the angles are those of a circle that was then squeezed
        const at = (angle: number) => {
          const a = (angle / 60_000) * (Math.PI / 180);
          const t = Math.atan2(rx * Math.sin(a), ry * Math.cos(a));
          return [rx * Math.cos(t), ry * Math.sin(t)] as const;
        };
        const [cx, cy] = [x - at(from)[0], y - at(from)[1]];
        // a whole circle needs two arcs
        const whole = Math.abs(by) >= 21_540_000;
        for (const part of whole ? [by / 2, by] : [by]) {
          const [ex, ey] = at(from + part);
          [x, y] = [cx + ex, cy + ey];
          out += `A${round(rx * sx)} ${round(ry * sy)} 0 ${!whole && Math.abs(by) > 10_800_000 ? 1 : 0} ${by > 0 ? 1 : 0} ${round(x * sx)} ${round(y * sy)}`;
        }
      }
    }
  }
  return out;
}

const adjusted = (geometry: Element, name: string): number | undefined => {
  const gd = kids(kid(geometry, "avLst"), "gd").find((g) => attr(g, "name") === name);
  const n = Number(/^val (-?\d+)/.exec(attr(gd, "fmla") ?? "")?.[1]);
  return Number.isFinite(n) ? n : undefined;
};

/** Shapes that are a box with round corners, as a CSS border-radius. */
export function radius(name: string, geometry: Element, w: number, h: number): string | undefined {
  const px = (adj: string, usual: number) => `${round((Math.min(50_000, adjusted(geometry, adj) ?? usual) / 100_000) * Math.min(w, h))}px`;
  switch (name) {
    case "ellipse":
    case "flowChartConnector":
      return "50%";
    case "roundRect":
    case "flowChartAlternateProcess":
      return px("adj", 16_667);
    case "wedgeRoundRectCallout":
      return px("adj3", 16_667);
    case "flowChartTerminator":
      return px("", 50_000);
    case "round1Rect":
      return `0 ${px("adj", 16_667)} 0 0`;
    case "round2SameRect":
      return `${px("adj1", 16_667)} ${px("adj1", 16_667)} ${px("adj2", 0)} ${px("adj2", 0)}`;
    case "round2DiagRect":
      return `${px("adj1", 16_667)} ${px("adj2", 0)} ${px("adj1", 16_667)} ${px("adj2", 0)}`;
  }
}

const poly = (w: number, h: number, points: number[][]) => `M${points.map(([x, y]) => `${round(x! * w)} ${round(y! * h)}`).join("L")}Z`;
const around = (degrees: number, r: number) => [0.5 + r * Math.cos((degrees * Math.PI) / 180), 0.5 + r * Math.sin((degrees * Math.PI) / 180)];
const star = (w: number, h: number, count: number, inner: number) => poly(w, h, Array.from({ length: count * 2 }, (_, i) => around(-90 + (i * 180) / count, i % 2 ? inner : 0.5)));
const regular = (w: number, h: number, count: number, turn: number) => poly(w, h, Array.from({ length: count }, (_, i) => around(turn + (i * 360) / count, 0.5)));
const flipped = (points: number[][]) => points.map(([x, y]) => [y!, x!]);

/** The other shapes that decks use; undefined is a plain rectangle. `open` ones have no inside. */
export function presetPath(name: string, geometry: Element, w: number, h: number): { d: string; open?: boolean } | undefined {
  const least = Math.min(w, h);
  const adj = (n: string, usual: number) => (adjusted(geometry, n) ?? usual) / 100_000;
  const [W, H] = [round(w), round(h)];
  /** pointing to the right in a box of `long` by `wide` */
  const arrow = (long: number, wide: number): number[][] => {
    const head = Math.min(1, (adj("adj2", 50_000) * Math.min(long, wide)) / long);
    const half = Math.min(1, adj("adj1", 50_000)) / 2;
    return [[0, 0.5 - half], [1 - head, 0.5 - half], [1 - head, 0], [1, 0.5], [1 - head, 1], [1 - head, 0.5 + half], [0, 0.5 + half]];
  };
  const shape = (points: number[][]) => ({ d: poly(w, h, points) });
  switch (name) {
    case "line":
    case "straightConnector1":
      return { d: `M0 0L${W} ${H}`, open: true };
    case "bentConnector2":
      return { d: `M0 0H${W}V${H}`, open: true };
    case "bentConnector3":
    case "bentConnector4":
    case "bentConnector5":
      return { d: `M0 0H${round(w * adj("adj1", 50_000))}V${H}H${W}`, open: true };
    case "curvedConnector2":
      return { d: `M0 0Q${W} 0 ${W} ${H}`, open: true };
    case "curvedConnector3":
    case "curvedConnector4":
    case "curvedConnector5":
      return { d: `M0 0C${round(w / 2)} 0 ${round(w / 2)} ${H} ${W} ${H}`, open: true };
    case "triangle":
    case "flowChartExtract":
      return shape([[adj("adj", 50_000), 0], [1, 1], [0, 1]]);
    case "flowChartMerge":
      return shape([[0, 0], [1, 0], [0.5, 1]]);
    case "rtTriangle":
      return shape([[0, 0], [1, 1], [0, 1]]);
    case "diamond":
    case "flowChartDecision":
      return shape([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]);
    case "parallelogram":
    case "flowChartInputOutput": {
      const by = name === "parallelogram" ? Math.min(1, (adj("adj", 25_000) * least) / w) : 0.2;
      return shape([[by, 0], [1, 0], [1 - by, 1], [0, 1]]);
    }
    case "trapezoid": {
      const by = Math.min(0.5, (adj("adj", 25_000) * least) / w);
      return shape([[by, 0], [1 - by, 0], [1, 1], [0, 1]]);
    }
    case "hexagon":
    case "flowChartPreparation": {
      const by = Math.min(0.5, (adj("adj", 25_000) * least) / w);
      return shape([[by, 0], [1 - by, 0], [1, 0.5], [1 - by, 1], [by, 1], [0, 0.5]]);
    }
    case "octagon": {
      const part = Math.min(0.5, adj("adj", 29_289)) * least;
      const [x, y] = [part / w, part / h];
      return shape([[x, 0], [1 - x, 0], [1, y], [1, 1 - y], [1 - x, 1], [x, 1], [0, 1 - y], [0, y]]);
    }
    case "pentagon":
      return { d: regular(w, h, 5, -90) };
    case "heptagon":
      return { d: regular(w, h, 7, -90) };
    case "decagon":
      return { d: regular(w, h, 10, 0) };
    case "dodecagon":
      return { d: regular(w, h, 12, 15) };
    case "homePlate": {
      const by = Math.min(1, (adj("adj", 50_000) * least) / w);
      return shape([[0, 0], [1 - by, 0], [1, 0.5], [1 - by, 1], [0, 1]]);
    }
    case "chevron": {
      const by = Math.min(1, (adj("adj", 50_000) * least) / w);
      return shape([[0, 0], [1 - by, 0], [1, 0.5], [1 - by, 1], [0, 1], [by, 0.5]]);
    }
    case "rightArrow":
      return shape(arrow(w, h));
    case "leftArrow":
      return shape(arrow(w, h).map(([x, y]) => [1 - x!, y!]));
    case "downArrow":
      return shape(flipped(arrow(h, w)));
    case "upArrow":
      return shape(flipped(arrow(h, w)).map(([x, y]) => [x!, 1 - y!]));
    case "leftRightArrow":
    case "upDownArrow": {
      const across = name === "leftRightArrow";
      const head = Math.min(0.5, (adj("adj2", 50_000) * least) / (across ? w : h));
      const half = adj("adj1", 50_000) / 2;
      const points = [[0, 0.5], [head, 0], [head, 0.5 - half], [1 - head, 0.5 - half], [1 - head, 0], [1, 0.5], [1 - head, 1], [1 - head, 0.5 + half], [head, 0.5 + half], [head, 1]];
      return shape(across ? points : flipped(points));
    }
    case "plus":
    case "mathPlus": {
      const part = name === "plus" ? Math.min(0.5, adj("adj", 25_000)) * least : 0.38 * least;
      const [x, y] = [part / w, part / h];
      return shape([[x, 0], [1 - x, 0], [1 - x, y], [1, y], [1, 1 - y], [1 - x, 1 - y], [1 - x, 1], [x, 1], [x, 1 - y], [0, 1 - y], [0, y], [x, y]]);
    }
    case "star4":
      return { d: star(w, h, 4, adj("adj", 12_500)) };
    case "star5":
      return { d: star(w, h, 5, adj("adj", 19_098)) };
    case "star6":
      return { d: star(w, h, 6, adj("adj", 28_868)) };
    case "star7":
    case "star8":
    case "star10":
    case "star12":
    case "star16":
    case "star24":
    case "star32":
      return { d: star(w, h, Number(name.slice(4)), adj("adj", 37_500)) };
    case "donut": {
      const by = adj("adj", 25_000) * least;
      const ring = (x: number, y: number, turn: number) => `M${round(w / 2 - x)} ${round(h / 2)}a${round(x)} ${round(y)} 0 1 ${turn} ${round(2 * x)} 0a${round(x)} ${round(y)} 0 1 ${turn} ${round(-2 * x)} 0Z`;
      return { d: ring(w / 2, h / 2, 1) + ring(w / 2 - by, h / 2 - by, 0) };
    }
    case "arc":
    case "pie":
    case "chord": {
      const [from, to] = name === "arc" ? [16_200_000, 0] : name === "pie" ? [0, 16_200_000] : [2_700_000, 16_200_000];
      const [a, b] = [adjusted(geometry, "adj1") ?? from!, adjusted(geometry, "adj2") ?? to!].map((n) => n / 60_000) as [number, number];
      const at = (n: number) => {
        const r = (n * Math.PI) / 180;
        const t = Math.atan2(w * Math.sin(r), h * Math.cos(r));
        return `${round(w / 2 + (w / 2) * Math.cos(t))} ${round(h / 2 + (h / 2) * Math.sin(t))}`;
      };
      const d = `M${at(a)}A${round(w / 2)} ${round(h / 2)} 0 ${(b - a + 360) % 360 > 180 ? 1 : 0} 1 ${at(b)}`;
      return name === "arc" ? { d, open: true } : { d: name === "pie" ? `${d}L${round(w / 2)} ${round(h / 2)}Z` : `${d}Z` };
    }
    case "can":
    case "flowChartMagneticDisk": {
      const r = round(Math.min(h / 4, (adj("adj", 25_000) * least) / 2));
      const x = round(w / 2);
      return { d: `M0 ${r}A${x} ${r} 0 0 1 ${W} ${r}V${round(h - r)}A${x} ${r} 0 0 1 0 ${round(h - r)}ZM0 ${r}A${x} ${r} 0 0 0 ${W} ${r}` };
    }
    case "leftBracket":
    case "rightBracket": {
      const r = Math.min(h / 2, w);
      const [near, far] = name === "leftBracket" ? [W, 0] : [0, W];
      return { d: `M${near} 0Q${far} 0 ${far} ${round(r)}V${round(h - r)}Q${far} ${H} ${near} ${H}`, open: true };
    }
    case "leftBrace":
    case "rightBrace": {
      const r = Math.min(h / 4, w / 2);
      const x = (n: number) => round(name === "leftBrace" ? w - n : n);
      return { d: `M${x(0)} 0Q${x(w / 2)} 0 ${x(w / 2)} ${round(r)}V${round(h / 2 - r)}Q${x(w / 2)} ${round(h / 2)} ${x(w)} ${round(h / 2)}Q${x(w / 2)} ${round(h / 2)} ${x(w / 2)} ${round(h / 2 + r)}V${round(h - r)}Q${x(w / 2)} ${H} ${x(0)} ${H}`, open: true };
    }
    case "snip1Rect": {
      const part = adj("adj", 16_667) * least;
      return shape([[0, 0], [1 - part / w, 0], [1, part / h], [1, 1], [0, 1]]);
    }
    case "snip2SameRect": {
      const part = adj("adj1", 16_667) * least;
      return shape([[part / w, 0], [1 - part / w, 0], [1, part / h], [1, 1], [0, 1], [0, part / h]]);
    }
    case "wedgeRectCallout":
    case "wedgeEllipseCallout": {
      const tip = [0.5 + adj("adj1", -20_833), 0.5 + adj("adj2", 62_500)];
      const [x, y] = [round(w / 2), round(h / 2)];
      const body = name === "wedgeRectCallout" ? poly(w, h, [[0, 0], [1, 0], [1, 1], [0, 1]]) : `M0 ${y}a${x} ${y} 0 1 1 ${W} 0a${x} ${y} 0 1 1 ${-W} 0Z`;
      return { d: `${body}${poly(w, h, [[0.4, 0.5], tip, [0.6, 0.5]])}` };
    }
    case "cloud":
    case "cloudCallout": {
      const p = (x: number, y: number) => `${round(w * x)} ${round(h * y)}`;
      return { d: `M${p(0.2, 0.85)}C${p(-0.06, 0.85)} ${p(-0.04, 0.42)} ${p(0.14, 0.4)}C${p(0.12, 0.08)} ${p(0.42, -0.04)} ${p(0.5, 0.16)}C${p(0.64, -0.04)} ${p(0.9, 0.06)} ${p(0.86, 0.36)}C${p(1.04, 0.42)} ${p(1.04, 0.82)} ${p(0.8, 0.84)}C${p(0.7, 1.04)} ${p(0.36, 1.04)} ${p(0.2, 0.85)}Z` };
    }
    case "heart": {
      const p = (x: number, y: number) => `${round(w * x)} ${round(h * y)}`;
      return { d: `M${p(0.5, 0.25)}C${p(0.65, -0.15)} ${p(1.2, 0.2)} ${p(0.5, 1)}C${p(-0.2, 0.2)} ${p(0.35, -0.15)} ${p(0.5, 0.25)}Z` };
    }
    case "mathMinus":
      return shape([[0.13, 0.38], [0.87, 0.38], [0.87, 0.62], [0.13, 0.62]]);
    case "teardrop": {
      const [x, y] = [round(w / 2), round(h / 2)];
      return { d: `M0 ${y}A${x} ${y} 0 0 1 ${x} 0H${W}V${y}A${x} ${y} 0 0 1 0 ${y}Z` };
    }
  }
}
