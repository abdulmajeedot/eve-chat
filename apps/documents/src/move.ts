import { HEIGHT, WIDTH } from "../shared/tools.ts";
import { boxesOf, slidesIn } from "./render.ts";

/**
 * Moving and resizing the boxes on a slide. Like everything in the frame it is done from out here:
 * this changes how a box looks on the screen, and tells the editor what to write into the source.
 */
export type Look = Record<string, string>;
export interface Moves {
  scale: () => number;
  /** writes new places into the source; `now` is false for small steps that come in a row */
  write: (changes: [HTMLElement, Look][], now: boolean) => void;
  remove: (boxes: HTMLElement[]) => void;
  /** a press on a text began to move its box, so it isn't for typing */
  notTyping: () => void;
}

interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
  /** in radians */
  turn: number;
}
interface Action {
  from: [number, number];
  handle: [number, number] | undefined;
  start: Map<HTMLElement, Place>;
  moved: boolean;
  /** pressed on a text: only a real move counts, otherwise it is a click to type */
  onText: boolean;
  pointer: number;
  /** pressed with Shift on what was selected already: a click takes it out again */
  drop: HTMLElement | undefined;
  /** where each box was in the page and on its slide, to put it back when the move is called off */
  home: Map<HTMLElement, [Element, Node | null, Place]>;
}

const COLOR = "#2f7bf6";
const GUIDE = "#e8467c";
const HANDLES: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const CURSORS = ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"];
/** Nobody moves anything by less than this on purpose, in pixels of the screen. */
const SLACK = 4;
const NEAR = 6;
const SMALLEST = 12;
const MARGIN = 64;
const whole = (n: number) => `${Math.round(n)}px`;

export class Mover {
  private chosen: HTMLElement[] = [];
  private action: Action | undefined;
  private readonly drawn: HTMLElement[] = [];
  private readonly guides: HTMLElement[] = [];
  private readonly ended = new AbortController();

  private readonly page: Document;
  private readonly moves: Moves;
  constructor(page: Document, moves: Moves) {
    this.page = page;
    this.moves = moves;
    const { signal } = this.ended;
    page.addEventListener("pointermove", (e) => this.move(e), { signal });
    page.addEventListener("pointerup", (e) => this.drop(e), { signal });
    page.addEventListener("pointercancel", () => this.cancel(), { signal });
  }
  end() {
    this.ended.abort();
    this.select([]);
  }
  /** Something is being moved, so the document must stay as it is for now. */
  get busy() {
    return Boolean(this.action?.moved);
  }
  get any() {
    return this.chosen.length > 0;
  }

  /** The selection, to find it again in a newer version of the document. */
  remember(): [number, number][] {
    const slides = slidesIn(this.page);
    return this.chosen.map((el) => [slides.indexOf(el.parentElement!), boxesOf(el.parentElement!).indexOf(el)]);
  }
  recall(places: [number, number][]) {
    const slides = slidesIn(this.page);
    this.select(places.map(([slide, box]) => slides[slide] && boxesOf(slides[slide])[box]).filter((el) => el !== undefined));
  }
  select(boxes: HTMLElement[]) {
    this.chosen = boxes;
    this.draw();
  }

  /** True when the press was for this, not for the text under it. `typing` is the box being typed in. */
  press(e: PointerEvent, text: boolean, typing: Element | null): boolean {
    const target = e.target as HTMLElement;
    // a document could have elements that are called like these
    const own = this.drawn.some((frame) => frame.contains(target));
    const handle = own ? target.closest<HTMLElement>("eve-mark[data-handle]") : null;
    const edge = own ? target.closest("eve-mark[data-edge]") : null;
    const box = own ? null : target.closest<HTMLElement>("section[data-slide] > [data-placed]");
    if (!handle && !edge) {
      if (!box) {
        this.select([]);
        return false;
      }
      if (text && box.contains(typing)) return false;
    }
    let drop: HTMLElement | undefined;
    if (box) {
      const known = this.chosen.includes(box);
      if (e.shiftKey) {
        // things on two slides can't move together
        if (known) drop = box;
        else this.select([...this.chosen.filter((el) => el.parentElement === box.parentElement), box]);
      } else if (!known) this.select([box]);
    }
    this.action = {
      from: [e.clientX, e.clientY],
      handle: handle ? (handle.dataset.handle!.split(",").map(Number) as [number, number]) : undefined,
      start: new Map(this.chosen.map((el) => [el, this.placeOf(el)])),
      moved: false,
      onText: text && !e.shiftKey && !handle && !edge,
      pointer: e.pointerId,
      drop,
      home: new Map(this.chosen.map((el) => [el, [el.parentElement!, el.nextSibling, this.placeOf(el)]])),
    };
    return !this.action.onText;
  }

  private placeOf(el: HTMLElement): Place {
    const { left, top, width, height, transform } = this.page.defaultView!.getComputedStyle(el);
    const [a = 1, b = 0] = /^matrix\(([^)]*)\)/.exec(transform)?.[1]?.split(",").map(Number) ?? [];
    return { x: parseFloat(left), y: parseFloat(top), w: parseFloat(width), h: parseFloat(height), turn: Math.atan2(b, a) };
  }
  /** The room it takes on the slide, also when it is turned. */
  private room({ x, y, w, h, turn }: Place) {
    const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
    const [wide, high] = [w * cos + h * sin, w * sin + h * cos];
    return { left: x + w / 2 - wide / 2, right: x + w / 2 + wide / 2, top: y + h / 2 - high / 2, bottom: y + h / 2 + high / 2 };
  }

  private move(e: PointerEvent) {
    const { action } = this;
    if (!action || e.pointerId !== action.pointer) return;
    const scale = this.moves.scale();
    const [dx, dy] = [e.clientX - action.from[0], e.clientY - action.from[1]];
    if (!action.moved) {
      if (Math.hypot(dx, dy) * scale < SLACK) return;
      action.moved = true;
      this.page.documentElement.setAttribute("data-moving", "");
      this.page.documentElement.setPointerCapture(e.pointerId);
      if (action.onText) this.moves.notTyping();
    }
    this.page.getSelection()?.removeAllRanges();
    const near = e.altKey ? 0 : NEAR / scale;
    if (action.handle) this.resize(action, action.handle, dx, dy, near, e.shiftKey);
    else {
      // dragged onto another slide: it goes into that one, where it is under the pointer
      const over = this.slideAt(e.clientY);
      if (over && over !== this.chosen[0]?.parentElement) this.carry(action, over);
      const places = [...action.start.values()].map((place) => this.room(place));
      const all = { left: Math.min(...places.map((p) => p.left)), right: Math.max(...places.map((p) => p.right)), top: Math.min(...places.map((p) => p.top)), bottom: Math.max(...places.map((p) => p.bottom)) };
      const lines = this.lines();
      const x = snap([all.left + dx, (all.left + all.right) / 2 + dx, all.right + dx], lines.x, near);
      const y = snap([all.top + dy, (all.top + all.bottom) / 2 + dy, all.bottom + dy], lines.y, near);
      for (const [el, place] of action.start) this.show(el, { left: whole(place.x + dx + x.by), top: whole(place.y + dy + y.by) });
      this.guide(x.at, y.at);
    }
    this.draw(false);
  }

  /** The slide at this height on the screen, if any: they lie under each other. */
  private slideAt(y: number) {
    return slidesIn(this.page).find((slide) => {
      const { top, bottom } = slide.getBoundingClientRect();
      return y >= top && y < bottom;
    });
  }
  /** Moves the boxes into another slide, and counts their places from that slide's corner from now on. */
  private carry(action: Action, to: HTMLElement) {
    const from = this.chosen[0]!.parentElement!.getBoundingClientRect();
    const there = to.getBoundingClientRect();
    for (const [el, place] of action.start) {
      to.append(el);
      action.start.set(el, { ...place, x: place.x + from.left - there.left, y: place.y + from.top - there.top });
    }
  }

  private resize({ start }: Action, [sx, sy]: [number, number], dx: number, dy: number, near: number, shift: boolean) {
    const [el, { x, y, w, h, turn }] = [...start][0]!;
    const lines = turn ? undefined : this.lines();
    const snapped = { x: lines && sx ? snap([(sx > 0 ? x + w : x) + dx], lines.x, near) : undefined, y: lines && sy ? snap([(sy > 0 ? y + h : y) + dy], lines.y, near) : undefined };
    const [mx, my] = [dx + (snapped.x?.by ?? 0), dy + (snapped.y?.by ?? 0)];
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    let wide = Math.max(SMALLEST, w + sx * (mx * cos + my * sin));
    let high = Math.max(SMALLEST, h + sy * (my * cos - mx * sin));
    const keeps = Boolean(sx && sy) && (shift || (el.childElementCount === 1 && el.firstElementChild!.matches("img, svg[viewBox]")) || el.matches("img, svg"));
    if (keeps && w && h) {
      const by = Math.max(wide / w, high / h);
      [wide, high] = [w * by, h * by];
    }
    if (!sx) wide = w;
    if (!sy) high = h;
    // the other side stays where it is
    const [ox, oy] = [(sx * (wide - w)) / 2, (sy * (high - h)) / 2];
    const [cx, cy] = [x + w / 2 + ox * cos - oy * sin, y + h / 2 + ox * sin + oy * cos];
    const [left, top] = [Math.round(cx - wide / 2), Math.round(cy - high / 2)];
    const look: Look = {};
    if (sx) look.width = turn || keeps ? whole(wide) : whole(sx > 0 ? x + wide - left : x + w - left);
    if (sy) look.height = turn || keeps ? whole(high) : whole(sy > 0 ? y + high - top : y + h - top);
    if (sx < 0 || turn) look.left = `${left}px`;
    if (sy < 0 || turn) look.top = `${top}px`;
    this.show(el, look);
    this.guide(keeps ? undefined : snapped.x?.at, keeps ? undefined : snapped.y?.at);
  }

  private readonly looks = new Map<HTMLElement, Look>();
  private show(el: HTMLElement, look: Look) {
    for (const [name, value] of Object.entries(look)) el.style.setProperty(name, value);
    this.looks.set(el, { ...this.looks.get(el), ...look });
  }

  private drop(e: PointerEvent) {
    const { action } = this;
    if (!action || e.pointerId !== action.pointer) return;
    this.finish();
    if (!action.moved) {
      if (action.drop) this.select(this.chosen.filter((el) => el !== action.drop));
      return;
    }
    const changes = [...this.looks];
    this.looks.clear();
    this.moves.write(changes, true);
    this.draw();
  }
  private finish() {
    this.action = undefined;
    this.guide();
    this.page.documentElement.removeAttribute("data-moving");
  }
  private cancel() {
    const { action } = this;
    if (!action) return;
    this.finish();
    // back on its own slide, where it was among the others
    for (const [el, [parent, next, { x, y, w, h }]] of action.home) {
      if (el.parentElement !== parent) parent.insertBefore(el, next?.parentNode === parent ? next : null);
      if (this.looks.has(el)) for (const [name, value] of Object.entries({ left: x, top: y, width: w, height: h })) if (name in this.looks.get(el)!) el.style.setProperty(name, `${value}px`);
    }
    this.looks.clear();
    this.draw();
  }

  /** True when the key was for the selection. */
  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape" && this.action?.moved) {
      this.cancel();
      return true;
    }
    if (!this.chosen.length || this.action) return false;
    if (e.key === "Escape") this.select([]);
    else if (e.key === "Delete" || e.key === "Backspace") {
      const boxes = this.chosen;
      this.select([]);
      this.moves.remove(boxes);
    } else {
      const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] ?? [0, 0];
      if (!x && !y) return false;
      const step = e.shiftKey ? 10 : 1;
      for (const el of this.chosen) {
        const place = this.placeOf(el);
        this.show(el, x ? { left: whole(place.x + x * step) } : { top: whole(place.y + y! * step) });
      }
      const changes = [...this.looks];
      this.looks.clear();
      this.moves.write(changes, false);
      this.draw(false);
    }
    return true;
  }

  /** What an edge can snap to: the slide, its margins and middle, and the other boxes. */
  private lines() {
    const others = boxesOf(this.chosen[0]!.parentElement!).filter((el) => !this.chosen.includes(el)).map((el) => this.room(this.placeOf(el)));
    return {
      x: [0, MARGIN, WIDTH / 2, WIDTH - MARGIN, WIDTH, ...others.flatMap(({ left, right }) => [left, (left + right) / 2, right])],
      y: [0, HEIGHT / 2, HEIGHT, ...others.flatMap(({ top, bottom }) => [top, (top + bottom) / 2, bottom])],
    };
  }

  // --- what is drawn on top of the slide

  /** Beside the body, so it is never taken for a part of the document. */
  private element(css: Look, into: Element = this.page.documentElement) {
    const el = this.page.createElement("eve-mark");
    this.css(el, { all: "initial", position: "absolute", "z-index": "2147483646", "box-sizing": "border-box", "pointer-events": "none", ...css });
    into.append(el);
    return el;
  }
  private css(el: HTMLElement, css: Look) {
    for (const [name, value] of Object.entries(css)) el.style.setProperty(name, value, "important");
  }
  private corner() {
    const { scrollX, scrollY } = this.page.defaultView!;
    const { left, top } = this.chosen[0]!.parentElement!.getBoundingClientRect();
    return [left + scrollX, top + scrollY] as const;
  }

  /** The frames around what is selected, with handles when it is one thing. */
  draw(handles = true) {
    for (const el of this.drawn.splice(0)) el.remove();
    this.chosen = this.chosen.filter((el) => el.isConnected);
    if (!this.chosen.length) return;
    const [left, top] = this.corner();
    const one = 1 / this.moves.scale();
    for (const el of this.chosen) {
      const { x, y, w, h, turn } = this.placeOf(el);
      const frame = this.element({ left: `${left + x}px`, top: `${top + y}px`, width: `${w}px`, height: `${h}px`, ...(turn && { transform: `rotate(${turn}rad)` }), outline: `${1.5 * one}px solid ${COLOR}` });
      this.drawn.push(frame);
      if (!handles && this.action) continue;
      // the edge can be taken with the mouse, where the whole box is text
      const sides: Look[] = [{ left: "0", right: "0", top: `${-4 * one}px`, height: `${8 * one}px` }, { left: "0", right: "0", bottom: `${-4 * one}px`, height: `${8 * one}px` }, { top: "0", bottom: "0", left: `${-4 * one}px`, width: `${8 * one}px` }, { top: "0", bottom: "0", right: `${-4 * one}px`, width: `${8 * one}px` }];
      for (const side of sides) this.element({ ...side, "pointer-events": "auto", cursor: "move" }, frame).setAttribute("data-edge", "");
      if (this.chosen.length > 1) continue;
      const table = el.matches("table") || (el.childElementCount === 1 && el.firstElementChild!.matches("table") && !el.style.height);
      for (const [sx, sy] of HANDLES) {
        // a table is as high as its rows, and a line has only one direction
        if ((table && sy) || (w < 2 && sx) || (h < 2 && sy)) continue;
        if ((!sx && w * this.moves.scale() < 30) || (!sy && h * this.moves.scale() < 30)) continue;
        const way = (Math.round((Math.atan2(sx, -sy) + turn) / (Math.PI / 4)) + 8) % 4;
        const size = 9 * one;
        const handle = this.element({ left: `calc(${(sx + 1) * 50}% - ${size / 2}px)`, top: `calc(${(sy + 1) * 50}% - ${size / 2}px)`, width: `${size}px`, height: `${size}px`, border: `${1.5 * one}px solid ${COLOR}`, "border-radius": `${2 * one}px`, background: "#fff", "pointer-events": "auto", cursor: CURSORS[way]! }, frame);
        handle.setAttribute("data-handle", `${sx},${sy}`);
      }
    }
  }
  private guide(x?: number, y?: number) {
    for (const el of this.guides.splice(0)) el.remove();
    if (!this.chosen.length || (x === undefined && y === undefined)) return;
    const [left, top] = this.corner();
    const thin = 1 / this.moves.scale();
    if (x !== undefined) this.guides.push(this.element({ left: `${left + x - thin / 2}px`, top: `${top}px`, width: `${thin}px`, height: `${HEIGHT}px`, background: GUIDE }));
    if (y !== undefined) this.guides.push(this.element({ left: `${left}px`, top: `${top + y - thin / 2}px`, width: `${WIDTH}px`, height: `${thin}px`, background: GUIDE }));
  }
}

/** The smallest step that brings one of these edges to one of these lines. */
function snap(edges: number[], lines: number[], near: number): { by: number; at: number | undefined } {
  let best = { by: 0, at: undefined as number | undefined };
  for (const edge of edges)
    for (const line of lines) {
      const by = line - edge;
      if (Math.abs(by) <= near && (best.at === undefined || Math.abs(by) < Math.abs(best.by))) best = { by, at: line };
    }
  return best;
}
