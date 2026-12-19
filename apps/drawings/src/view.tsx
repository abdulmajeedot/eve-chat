import { type CSSProperties, memo, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Box, Change, Label, Shape } from "../shared/model.ts";

/** Where you look: the middle of what you see in drawing units, how close, and for 3D how it is turned. */
export interface Camera {
  cx: number;
  cy: number;
  /** 1 shows everything */
  zoom: number;
  rx: number;
  rz: number;
  /** in 3D, how large the sheets are: 1 fits them in */
  size: number;
}
export const fitted = (box: Box, keep?: Camera): Camera => ({ cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, zoom: 1, rx: keep?.rx ?? 52, rz: keep?.rz ?? -32, size: 1 });

/** One variant as it is drawn: its colour and what it changes against the base. */
export interface Variant {
  id: string;
  label: string;
  color: string;
  shapes: Shape[] | undefined;
  changes: Change[];
}
/** A numbered row of the table, as a marker on the drawing. */
export interface Marker {
  id: string;
  n: number;
  box: Box;
  /** the colours of the variants that change it */
  colors: string[];
}

const BASELINE = ["alphabetic", "central", "hanging", "text-after-edge"] as const;
const ANCHOR = ["start", "middle", "end"] as const;
const MOST_TEXTS = 3000;

function Texts({ labels }: { labels: Label[] }) {
  return (
    <>
      {labels.slice(0, MOST_TEXTS).map((l, i) => (
        <text key={i} transform={`translate(${l.x} ${l.y}) scale(1 -1) rotate(${-l.r})`} fontSize={l.h} textAnchor={ANCHOR[l.ax]} dominantBaseline={BASELINE[l.ay]}>
          {l.s}
        </text>
      ))}
    </>
  );
}

/** Shapes as few paths as possible: one for the lines, one for what is filled, and their texts. */
function Ink({ shapes, className }: { shapes: Shape[]; className: string }) {
  const d = shapes.map((s) => s.d).join("");
  const fill = shapes.map((s) => s.fill ?? "").join("");
  const labels = shapes.flatMap((s) => s.t ?? []);
  return (
    <g className={className}>
      {d && <path d={d} />}
      {fill && <path className="fill" d={fill} />}
      {labels.length > 0 && <Texts labels={labels} />}
    </g>
  );
}

const BaseInk = memo(function BaseInk({ shapes }: { shapes: Shape[] }) {
  return <Ink shapes={shapes} className="base" />;
});

/** What one variant changes: what it was, dashed, and what it is now, solid, both in its colour. */
const Changes = memo(function Changes({ variant, base, ghost }: { variant: Variant; base: Shape[]; ghost?: boolean }) {
  const shapes = variant.shapes;
  if (!shapes) return null;
  const inBase = new Map(base.map((s) => [s.h, s]));
  const inOther = new Map(shapes.map((s) => [s.h, s]));
  const pick = (map: Map<string, Shape>, handles: string[]) => handles.flatMap((h) => map.get(h) ?? []);
  const touched = new Set(variant.changes.flatMap((c) => c.other));
  return (
    <g className="variant" style={{ "--c": variant.color } as CSSProperties}>
      {ghost && <Ink shapes={shapes.filter((s) => !touched.has(s.h))} className="ghost" />}
      {variant.changes.map((c) => (
        <g key={c.key} className="chg" data-row={c.row}>
          {c.base.length > 0 && <Ink shapes={pick(inBase, c.base)} className="old" />}
          {c.other.length > 0 && <Ink shapes={pick(inOther, c.other)} className="new" />}
        </g>
      ))}
    </g>
  );
});

/** Keeps the size of what holds it. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Dragging, pinching and the wheel, as moves of the camera. `turn` is for the 3D view. */
function useGestures(el: RefObject<HTMLElement | null>, perPixel: number, onCamera: (f: (c: Camera) => Camera) => void, onTap: (target: Element) => void, turn = false) {
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const last = useRef<{ x: number; y: number; d: number } | null>(null);
  const moved = useRef(false);
  const scale = useRef(perPixel);
  scale.current = perPixel;
  const middle = () => {
    const all = [...pointers.current.values()];
    if (all.length === 1) return { x: all[0]!.x, y: all[0]!.y, d: 0 };
    return { x: (all[0]!.x + all[1]!.x) / 2, y: (all[0]!.y + all[1]!.y) / 2, d: Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y) };
  };
  /** what is under (x, y) on the screen stays there */
  const zoomAt = (c: Camera, by: number, x: number, y: number): Camera => {
    const zoom = Math.min(500, Math.max(0.5, c.zoom * by));
    const r = el.current!.getBoundingClientRect();
    if (turn && (c.rx > 1 || Math.abs(c.rz % 360) > 1)) return { ...c, zoom };
    const k = scale.current * (1 - c.zoom / zoom);
    return { ...c, zoom, cx: c.cx + (x - r.left - r.width / 2) * k, cy: c.cy - (y - r.top - r.height / 2) * k };
  };
  const pan = (c: Camera, dx: number, dy: number): Camera => {
    if (!turn) return { ...c, cx: c.cx - dx * scale.current, cy: c.cy + dy * scale.current };
    const r = (c.rz * Math.PI) / 180;
    const tilt = Math.max(0.2, Math.cos((c.rx * Math.PI) / 180));
    const along = dx * Math.cos(r) + (dy / tilt) * Math.sin(r);
    const across = -dx * Math.sin(r) + (dy / tilt) * Math.cos(r);
    return { ...c, cx: c.cx - along * scale.current, cy: c.cy + across * scale.current };
  };
  // the wheel is listened to once; it zooms by what this render knows
  const onWheel = useRef((_: WheelEvent) => {});
  onWheel.current = (e) => {
    const by = Math.exp(-e.deltaY * 0.0015);
    // in 3D the wheel on a sheet zooms into the drawing, and around them makes the sheets larger or smaller
    if (turn && !(e.target as Element).closest(".plane")) onCamera((c) => ({ ...c, size: Math.min(4, Math.max(0.3, c.size * by)) }));
    else onCamera((c) => zoomAt(c, by, e.clientX, e.clientY));
  };
  useEffect(() => {
    const node = el.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      onWheel.current(e);
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [el]);
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if ((e.target as Element).closest("button, input")) return;
      el.current!.setPointerCapture(e.pointerId);
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last.current = middle();
      moved.current = false;
      el.current!.classList.add("dragging");
    },
    onPointerMove: (e: ReactPointerEvent) => {
      if (!pointers.current.has(e.pointerId) || !last.current) return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const m = middle();
      const was = last.current;
      const dx = m.x - was.x;
      const dy = m.y - was.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved.current = true;
      if (pointers.current.size > 1) onCamera((c) => (was.d ? zoomAt(pan(c, dx, dy), m.d / was.d, m.x, m.y) : pan(c, dx, dy)));
      else if (turn && !e.shiftKey && e.buttons === 1) onCamera((c) => ({ ...c, rz: c.rz - dx * 0.4, rx: Math.min(89, Math.max(0, c.rx - dy * 0.4)) }));
      else onCamera((c) => pan(c, dx, dy));
      last.current = m;
    },
    onPointerUp: (e: ReactPointerEvent) => {
      pointers.current.delete(e.pointerId);
      last.current = pointers.current.size ? middle() : null;
      if (!pointers.current.size) el.current?.classList.remove("dragging");
      if (!moved.current && e.type === "pointerup") onTap(e.target as Element);
    },
    onPointerCancel: (e: ReactPointerEvent) => {
      pointers.current.delete(e.pointerId);
      last.current = null;
      el.current?.classList.remove("dragging");
    },
    onContextMenu: (e: MouseEvent) => e.preventDefault(),
  };
}

/** Where each marker goes: at the top right of what it numbers, moved along to the right off the others. */
function placeMarkers(markers: Marker[], r: number): [number, number][] {
  // the markers placed so far, by squares as wide as two of them, so only those close by are looked at
  const size = r * 2.2;
  const squares = new Map<string, [number, number][]>();
  const near = (x: number, y: number) => {
    const sx = Math.floor(x / size);
    const sy = Math.floor(y / size);
    for (let i = sx - 1; i <= sx + 1; i++) for (let j = sy - 1; j <= sy + 1; j++) for (const [px, py] of squares.get(`${i} ${j}`) ?? []) if (Math.hypot(px - x, py - y) < r * 2.1) return true;
    return false;
  };
  return markers.map((m) => {
    let x = m.box[2] + r * 0.6;
    const y = m.box[3] + r * 0.6;
    // three places along at most: where parts crowd, markers lie on each other rather than far from what they number
    for (let moves = 0; moves < 3 && near(x, y); moves++) x += size;
    const at = `${Math.floor(x / size)} ${Math.floor(y / size)}`;
    squares.set(at, [...(squares.get(at) ?? []), [x, y]]);
    return [x, y];
  });
}

/** Numbered markers at the top right of what changed, kept apart, of one size at any zoom. */
const Markers = memo(function Markers({ markers, perPixel, selected }: { markers: Marker[]; perPixel: number; selected: string | null }) {
  const r = 9 * perPixel;
  // moving the drawing keeps them where they are; only zooming places them again
  const placed = useMemo(() => placeMarkers(markers, r), [markers, r]);
  return (
    <g className="markers">
      {markers.map((m, i) => {
        const [x, y] = placed[i]!;
        const dot = 2.6 * perPixel;
        return (
          <g key={m.id} className={m.id === selected ? "marker on" : "marker"} data-row={m.id} transform={`translate(${x} ${y})`}>
            <title>{`Row ${m.n}`}</title>
            <circle r={r} />
            <text transform="scale(1 -1)" fontSize={10.5 * perPixel} textAnchor="middle" dominantBaseline="central">
              {m.n}
            </text>
            {m.colors.map((c, i) => (
              <circle key={i} className="dot" r={dot} cx={(i - (m.colors.length - 1) / 2) * dot * 2.6} cy={-r - dot * 1.8} style={{ fill: c }} />
            ))}
          </g>
        );
      })}
    </g>
  );
});

interface SheetProps {
  box: Box;
  camera: Camera;
  onCamera: (f: (c: Camera) => Camera) => void;
  base: Shape[] | undefined;
  variants: Variant[];
  markers: Marker[];
  selected: string | null;
  onSelect: (row: string | null) => void;
  fadeBase: boolean;
  title?: ReactNode;
}

/** The drawing from above: the base in grey and each variant's changes in its colour. */
export function Sheet({ box, camera, onCamera, base, variants, markers, selected, onSelect, fadeBase, title }: SheetProps) {
  const [ref, size] = useSize<HTMLDivElement>();
  const w = (box[2] - box[0]) / camera.zoom;
  const h = (box[3] - box[1]) / camera.zoom;
  const perPixel = size.w && size.h ? Math.max(w / size.w, h / size.h) : 1;
  const gestures = useGestures(ref, perPixel, onCamera, (target) => onSelect(target.closest("[data-row]")?.getAttribute("data-row") ?? null));
  // a layer's own row has nothing of its own to light up
  const focusing = useMemo(() => selected !== null && variants.some((v) => v.changes.some((c) => c.row === selected && c.base.length + c.other.length > 0)), [selected, variants]);
  // what a shown variant changes is drawn in its colour instead, dashed where it was
  const shown = useMemo(() => {
    const touched = new Set(variants.flatMap((v) => v.changes.flatMap((c) => c.base)));
    return base?.filter((s) => !touched.has(s.h));
  }, [base, variants]);
  return (
    <div ref={ref} className={`sheet${focusing ? " focusing" : ""}${fadeBase ? " faded" : ""}`} {...gestures}>
      {title}
      {size.w > 0 && (
        <svg viewBox={`${camera.cx - w / 2} ${-(camera.cy + h / 2)} ${w} ${h}`} preserveAspectRatio="xMidYMid meet">
          <g transform="scale(1 -1)">
            {shown && <BaseInk shapes={shown} />}
            {base && variants.map((v) => <Changes key={v.id} variant={v} base={base} />)}
            {focusing && <style>{`.sheet.focusing :is(.chg, .marker):not([data-row="${CSS.escape(selected!)}"]) :is(path, text, circle) { fill-opacity: 0.12; stroke-opacity: 0.12; }`}</style>}
            <Markers markers={markers} perPixel={perPixel} selected={selected} />
          </g>
        </svg>
      )}
    </div>
  );
}

/** The base with each variant floating above it, to turn and look at from the side. */
export function Stack({ box, camera, onCamera, base, baseLabel, variants, gap }: { box: Box; camera: Camera; onCamera: (f: (c: Camera) => Camera) => void; base: Shape[] | undefined; baseLabel: string; variants: Variant[]; gap: number }) {
  const [ref, room] = useSize<HTMLDivElement>();
  const fullW = box[2] - box[0];
  const fullH = box[3] - box[1];
  const aspect = fullW / fullH || 1;
  const k = camera.rx > 5 ? 0.6 : 0.9;
  const width = Math.max(120, Math.min(room.w * k, room.h * k * aspect)) * camera.size;
  const w = fullW / camera.zoom;
  const h = fullH / camera.zoom;
  const gestures = useGestures(ref, w / width, onCamera, () => {}, true);
  // straight from above the layers lie on each other; tilted, they part, and the stack stays in the middle
  const spread = gap * Math.min(1, camera.rx / 35);
  const lift = (variants.length * spread * Math.sin((camera.rx * Math.PI) / 180)) / 2;
  const viewBox = `${camera.cx - w / 2} ${-(camera.cy + h / 2)} ${w} ${h}`;
  const plane = (key: string, i: number, label: string, color: string | undefined, inside: ReactNode) => (
    <div key={key} className="plane" style={{ transform: `translateZ(${i * spread}px)`, ...(color && { borderColor: color }) }}>
      <span style={color ? { color } : undefined}>{label}</span>
      <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
        <g transform="scale(1 -1)">{inside}</g>
      </svg>
    </div>
  );
  return (
    <div ref={ref} className="stage3d" {...gestures} role="img" aria-label="The base with each variant above it: drag to turn, Shift-drag to move, scroll on a sheet to zoom into it, around the sheets to make them larger">
      <div className="stack" style={{ width, height: width / aspect, transform: `translateY(${lift}px) rotateX(${camera.rx}deg) rotateZ(${camera.rz}deg)` }}>
        {plane("base", 0, baseLabel, undefined, base && <BaseInk shapes={base} />)}
        {variants.map((v, i) => plane(v.id, i + 1, v.label, v.color, base && <Changes variant={v} base={base} ghost />))}
      </div>
    </div>
  );
}
