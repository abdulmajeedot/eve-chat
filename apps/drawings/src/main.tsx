import "@eve-chat/workbook/polyfill"; // first: randomUUID over http on a network address
import { api } from "@eve-chat/workbook/page";
import { embedded, type Item, Menu, Name, Notice, Shell, tellParent } from "@eve-chat/workbook/shell";
import { ChevronDownIcon, ExternalLinkIcon, FilePlusIcon, LayersIcon, LoaderCircleIcon, MaximizeIcon, MoreHorizontalIcon, PanelLeftIcon, PlusIcon, TriangleAlertIcon, UploadIcon } from "lucide-react";
import { type CSSProperties, type DragEvent, memo, type PointerEvent as ReactPointerEvent, StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Box, type Change, type Compared, type Drawing, type Drawn, type Layer, type Meta, PARSER } from "../shared/model.ts";
import { type Camera, fitted, type Marker, Sheet, Stack, type Variant } from "./view.tsx";
import "./style.css";

type Listed = Item & Meta;

const NONE: Variant[] = [];
const NO_MARKERS: Marker[] = [];

/** What went wrong with some of the files that made a new comparison; the viewer says it. */
let leftOver: string | undefined;

/** Uploads one file after another; one that can't be read doesn't stop the others. */
async function upload(id: string, files: File[], onFile?: (name: string) => void): Promise<{ meta?: Meta; problems: string[] }> {
  let meta: Meta | undefined;
  const problems: string[] = [];
  for (const file of files) {
    onFile?.(file.name);
    try {
      meta = await api<Meta>(`comparisons/${id}/drawings?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } });
    } catch (e) {
      problems.push(`${file.name}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { ...(meta && { meta }), problems };
}

const isDrawing = (f: File) => /\.(dwg|dxf)$/i.test(f.name);

/** What several files of one part have in common, such as EP-210 for EP-210_A.dwg and EP-210_B.dwg. */
function nameFor(files: File[]): string {
  const names = files.map((f) => f.name.replace(/\.(dwg|dxf)$/i, ""));
  let common = names[0] ?? "Comparison";
  for (const name of names) while (!name.startsWith(common)) common = common.slice(0, -1);
  common = common.replace(/[\s._-]+$/, "");
  return names.length > 1 && common.length >= 3 ? common : (names[0] ?? "Comparison");
}

const App = () => (
  <Shell<Listed>
    path="comparisons"
    one="comparison"
    many="drawing comparisons"
    Icon={LayersIcon}
    iconOf={() => LayersIcon}
    accept=".dwg,.dxf"
    multiple
    onFile={async (_first, all) => {
      const files = all.filter(isDrawing);
      if (!files.length) throw new Error("Only .dwg and .dxf files can be compared.");
      const made = await api<Meta>("comparisons", { method: "POST", json: { name: nameFor(files) } });
      const { meta, problems } = await upload(made.id, files);
      if (!meta) {
        await api(`comparisons/${made.id}`, { method: "DELETE" }).catch(() => {});
        throw new Error(problems.join(" "));
      }
      leftOver = problems.join(" ") || undefined;
      return meta;
    }}
    hint="Drop two or more DWG or DXF drawings of one part here. The first is the base; each of the others is a variant, shown in its own colour with what it adds, removes or changes."
    signedOut="to see your drawing comparisons."
  >
    {(shown) => <Viewer key={shown.id} {...shown} />}
  </Shell>
);

/** The comparison, as it is now: asked again whenever it changes. */
function useComparison(id: string) {
  const [meta, setMeta] = useState<Meta>();
  const [changes, setChanges] = useState<Compared[]>();
  const [status, setStatus] = useState<"live" | "offline" | "gone">("live");
  const [problem, setProblem] = useState<string>();
  const reload = useRef(() => {});
  useEffect(() => {
    let ended = false;
    let events: EventSource | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    // its own timer: a failed load clears `again`, and must not take the stream's retry with it
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const load = async () => {
      const turn = ++asked;
      try {
        const next = await api<Meta>(`comparisons/${id}`);
        if (ended || turn !== asked) return;
        setMeta(next);
        setStatus("live");
        if (next.drawings.length > 1) {
          const found = await api<Compared[]>(`comparisons/${id}/changes`).catch((e: Error) => (setProblem(e.message), undefined));
          if (!ended && turn === asked && found) setChanges(found);
        } else setChanges([]);
      } catch (e) {
        if (ended) return;
        if ("refused" in (e as object)) return setStatus("gone");
        setStatus("offline");
        clearTimeout(again);
        again = setTimeout(load, 3000);
      }
    };
    reload.current = () => void load();
    const listen = () => {
      events?.close();
      if (ended || document.hidden) return;
      events = new EventSource(`${import.meta.env.BASE_URL}api/comparisons/${id}/events`);
      events.onmessage = ({ data }) => {
        if ((JSON.parse(data as string) as { type: string }).type === "deleted") {
          events?.close();
          setStatus("gone");
        } else void load();
      };
      events.onerror = () => {
        events?.close();
        if (ended) return;
        void load();
        clearTimeout(reconnect);
        reconnect = setTimeout(listen, 3000);
      };
    };
    const seen = () => {
      clearTimeout(again);
      clearTimeout(reconnect);
      if (document.hidden) events?.close();
      else listen();
    };
    document.addEventListener("visibilitychange", seen);
    listen();
    return () => {
      ended = true;
      document.removeEventListener("visibilitychange", seen);
      clearTimeout(again);
      clearTimeout(reconnect);
      events?.close();
    };
  }, [id]);
  return { meta, changes, status, problem, setProblem, reload };
}

/** Each drawing's shapes and layers, asked for once: a drawing never changes. */
function useShapes(id: string, meta: Meta | undefined) {
  const [shapes, setShapes] = useState<Record<string, Drawn>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const d of meta?.drawings ?? []) {
      if (asked.current.has(d.id)) continue;
      asked.current.add(d.id);
      api<Drawn>(`comparisons/${id}/drawings/${d.id}?v=${PARSER}`).then(
        (got) => setShapes((was) => ({ ...was, [d.id]: got })),
        () => asked.current.delete(d.id),
      );
    }
  }, [id, meta]);
  return shapes;
}

/** Colours that stay apart from each other and from the grey base, in light and dark. */
const PALETTE = ["#2f7de1", "#e8730c", "#8b5cf6", "#0f9f8f", "#d6337a", "#b8860b", "#0ea5c6", "#5f9e1a", "#e0443e", "#5b6ee1", "#a0612a"];

const united = (boxes: Box[], pad = 0.04): Box => {
  if (!boxes.length) return [0, 0, 100, 100];
  const b: Box = [Math.min(...boxes.map((x) => x[0])), Math.min(...boxes.map((x) => x[1])), Math.max(...boxes.map((x) => x[2])), Math.max(...boxes.map((x) => x[3]))];
  const size = Math.max(b[2] - b[0], b[3] - b[1]);
  // a box of no size still gets some room, unless none was asked for
  const p = size > 0 ? size * pad : pad > 0 ? 1 : 0;
  return [b[0] - p, b[1] - p, b[2] + p, b[3] + p];
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "A" for EP-210_A in the comparison EP-210: the part they all share says nothing. */
const shortOf = (label: string, name: string | undefined) => {
  if (!name || !label.toLowerCase().startsWith(name.toLowerCase())) return label;
  return label.slice(name.length).replace(/^[\s._-]+/, "") || label;
};

/** One line of the table: one part of the base, or one new part, and what each variant makes of it. */
interface Row {
  id: string;
  n: number;
  group: Change["group"];
  part: string;
  layer: string;
  where: string;
  before: string;
  lines: number;
  box: Box;
  cells: Record<string, Change>;
}
const GROUPS: [Change["group"], string][] = [
  ["shapes", "Shapes"],
  ["dims", "Dimensions"],
  ["notes", "Notes and title block"],
  ["layers", "Layers"],
];

/** A layer as all the drawings have it: what it looks like in the base, or else where it first is. */
interface LayerRow {
  id: string;
  name: string;
  aci: number;
  color: string;
  /** off or frozen in every drawing that has it, or never printed: hidden until it is asked for */
  quiet: boolean;
  /** drawings where it is off ("*" for all that have it), and where it isn't at all */
  off: string[];
  missing: string[];
  parts: number;
}

/** The layers that something is on in any drawing. */
function layersOf(drawings: Drawing[], drawn: Record<string, Drawn>): LayerRow[] {
  const byId = new Map<string, LayerRow & { seen: Set<string>; on: number }>();
  for (const d of drawings)
    for (const l of drawn[d.id]?.layers ?? []) {
      if (!l.parts) continue;
      const id = l.name.toUpperCase();
      let row = byId.get(id);
      if (!row) byId.set(id, (row = { id, name: l.name, aci: l.aci, color: l.color, quiet: false, off: [], missing: [], parts: 0, seen: new Set(), on: 0 }));
      row.seen.add(d.id);
      row.parts += l.parts;
      if (l.on) row.on++;
      else row.off.push(d.id);
    }
  const loaded = drawings.filter((d) => drawn[d.id]);
  return [...byId.values()]
    .map(({ seen, on, ...row }) => ({ ...row, quiet: on === 0 || row.id === "DEFPOINTS", ...(on === 0 && { off: ["*"] }), missing: loaded.filter((d) => !seen.has(d.id)).map((d) => d.id) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Layer 7 is black on white and white on black, as the page is. */
const inkOf = (l: Pick<Layer, "aci" | "color">) => (l.aci === 7 ? "var(--text)" : l.color);

/** The changes of all variants, a row for each part, in the order you read the drawing: top to bottom, left to right. */
function rowsOf(compared: Compared[] | undefined, order: string[], box: Box): Row[] {
  const byId = new Map<string, Row>();
  for (const id of order) {
    for (const c of compared?.find((x) => x.drawing === id)?.changes ?? []) {
      let row = byId.get(c.row);
      if (!row) byId.set(c.row, (row = { id: c.row, n: 0, group: c.group, part: c.part, layer: c.layer, where: c.where, before: c.before, lines: 0, box: c.box, cells: {} }));
      row.cells[id] = c;
      row.lines = Math.max(row.lines, c.lines ?? 0);
      row.box = united([row.box, c.box], 0);
    }
  }
  const band = Math.max(box[3] - box[1], 1) / 40;
  const rows = [...byId.values()];
  const rank = Object.fromEntries(GROUPS.map(([g], i) => [g, i]));
  rows.sort((a, b) => rank[a.group]! - rank[b.group]! || Math.round(b.box[3] / band) - Math.round(a.box[3] / band) || a.box[0] - b.box[0]);
  rows.forEach((r, i) => (r.n = i + 1));
  return rows;
}

type Mode = "overlay" | "side" | "3d";

/** The same function at every render, that calls what `f` is now: memo'd parts keep it without drawing again. */
function useStable<A extends unknown[], R>(f: (...args: A) => R): (...args: A) => R {
  const latest = useRef(f);
  latest.current = f;
  return useCallback((...args: A) => latest.current(...args), []);
}

function Viewer({ id, sidebar, onSidebar, onRenamed, onClose }: { id: string; dark: boolean; sidebar: boolean; onSidebar: (() => void) | null; onRenamed: () => void; onClose: () => void }) {
  const { meta, changes, status, problem, setProblem, reload } = useComparison(id);
  const shapes = useShapes(id, meta);
  const name = meta?.name;
  useEffect(() => {
    if (!name) return;
    document.title = `${name} · Drawing comparison`;
    tellParent({ id, name });
    onRenamed();
  }, [id, name, onRenamed]);
  useEffect(() => {
    if (leftOver) setProblem(`Some files weren't added. ${leftOver}`);
    leftOver = undefined;
  }, [setProblem]);

  // adding variants, by the button or by dropping files anywhere here
  const [adding, setAdding] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const add = async (files: File[]) => {
    const wanted = files.filter(isDrawing);
    if (!wanted.length) return setProblem("Only .dwg and .dxf files can be compared.");
    setProblem(undefined);
    const { problems } = await upload(id, wanted, setAdding);
    setAdding(undefined);
    if (problems.length) setProblem(problems.join(" "));
    reload.current();
  };
  const choose = () => picker.current?.click();
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const drop = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current++;
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth.current <= 0) (depth.current = 0), setOver(false);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // here a file joins this comparison, rather than starting a new one
      e.preventDefault();
      e.stopPropagation();
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth.current = 0;
      setOver(false);
      void add([...e.dataTransfer.files]);
    },
  };

  const patch = (json: object) => void api(`comparisons/${id}`, { method: "PATCH", json }).then(() => reload.current(), (e: Error) => setProblem(e.message));
  const removeDrawing = (drawing: string) => void api(`comparisons/${id}/drawings/${drawing}`, { method: "DELETE" }).then(() => reload.current(), (e: Error) => setProblem(e.message));

  // the base, then the variants in the order they came, each in its own colour
  const base = meta?.drawings.find((d) => d.id === meta.base);
  const others = useMemo(() => meta?.drawings.filter((d) => d.id !== meta.base) ?? [], [meta]);
  const colorOf = useMemo(() => Object.fromEntries(others.map((d, i) => [d.id, PALETTE[i % PALETTE.length]!])), [others]);
  const box = useMemo(() => united(meta?.drawings.map((d) => d.box) ?? []), [meta]);

  // layers: those off in every drawing start hidden; what you choose stays
  const layers = useMemo(() => layersOf(meta?.drawings ?? [], shapes), [meta, shapes]);
  const [layerChoice, setLayerChoice] = useState<Record<string, boolean>>({});
  const layerOff = useMemo(() => new Set(layers.filter((l) => !(layerChoice[l.id] ?? !l.quiet)).map((l) => l.id)), [layers, layerChoice]);
  const layerShown = useCallback((name: string | undefined) => !!name && !layerOff.has(name.toUpperCase()), [layerOff]);
  const changeShown = useCallback((c: Change) => layerShown(c.layer) || layerShown(c.fromLayer), [layerShown]);
  const toggleLayer = (l: string) => setLayerChoice((was) => ({ ...was, [l]: layerOff.has(l) }));
  const soloLayer = (l: string) => setLayerChoice(Object.fromEntries(layers.map((x) => [x.id, x.id === l])));
  const allLayers = (on: boolean) => setLayerChoice(Object.fromEntries(layers.map((x) => [x.id, on])));
  const onLayers = <T extends { layer: string }>(list: T[] | undefined) => (list && layerOff.size ? list.filter((s) => layerShown(s.layer)) : list);
  const baseShapes = useMemo(() => onLayers(base && shapes[base.id]?.shapes), [base, shapes, layerOff]);

  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (d: string) => setHidden((was) => (was.has(d) ? new Set([...was].filter((x) => x !== d)) : new Set([...was, d])));
  const solo = (d: string) => setHidden(new Set(others.filter((o) => o.id !== d).map((o) => o.id)));
  const showAll = () => setHidden(new Set());

  const all: Variant[] = useMemo(
    () =>
      others.map((d) => {
        const list = changes?.find((c) => c.drawing === d.id)?.changes ?? [];
        return { id: d.id, label: shortOf(d.label, name), color: colorOf[d.id]!, shapes: onLayers(shapes[d.id]?.shapes), changes: layerOff.size ? list.filter(changeShown) : list };
      }),
    [others, colorOf, shapes, changes, name, layerOff, changeShown],
  );
  const visible = useMemo(() => all.filter((v) => !hidden.has(v.id)), [all, hidden]);
  const alone = useMemo(() => visible.map((v) => [v]), [visible]);

  const rows = useMemo(() => rowsOf(changes, others.map((d) => d.id), box), [changes, others, box]);
  const shownRows = useMemo(() => rows.filter((r) => visible.some((v) => r.cells[v.id] && changeShown(r.cells[v.id]!))), [rows, visible, changeShown]);
  // how many rows of the variants shown each layer has, shown or not
  const perLayer = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of rows) {
      const here = new Set(visible.flatMap((v) => (r.cells[v.id] ? [r.cells[v.id]!.layer.toUpperCase(), ...(r.cells[v.id]!.fromLayer ? [r.cells[v.id]!.fromLayer!.toUpperCase()] : [])] : [])));
      for (const l of here) n.set(l, (n.get(l) ?? 0) + 1);
    }
    return n;
  }, [rows, visible]);

  const [mode, setMode] = useState<Mode>("overlay");
  const [numbers, setNumbers] = useState(true);
  const [fadeBase, setFadeBase] = useState(false);
  const [gap, setGap] = useState(70);
  const [tableOpen, setTableOpen] = useState(true);
  const [tableHeight, setTableHeight] = useState(260);

  // the camera, moved by hand or flown to a row
  const [camera, setCamera] = useState<Camera>(() => fitted(box));
  const flight = useRef(0);
  const onCamera = useCallback((next: (was: Camera) => Camera) => {
    cancelAnimationFrame(flight.current);
    setCamera(next);
  }, []);
  const fly = (to: Partial<Camera>) => {
    cancelAnimationFrame(flight.current);
    const from = camera;
    const start = performance.now();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = (now: number) => {
      const t = still ? 1 : Math.min(1, (now - start) / 380);
      const e = 1 - (1 - t) ** 3;
      const mix = (k: keyof Camera) => from[k] + ((to[k] ?? from[k]) - from[k]) * e;
      // zoom goes evenly in steps you see, not in size
      const zoom = from.zoom * ((to.zoom ?? from.zoom) / from.zoom) ** e;
      const size = from.size * ((to.size ?? from.size) / from.size) ** e;
      setCamera({ cx: mix("cx"), cy: mix("cy"), zoom, rx: mix("rx"), rz: mix("rz"), size });
      if (t < 1) flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
  };
  const fit = () => fly({ ...fitted(box), ...(mode === "3d" ? {} : { rx: camera.rx, rz: camera.rz }) });
  // a new drawing can make the whole larger
  const boxKey = box.join(",");
  useEffect(() => setCamera((c) => fitted(box, c)), [boxKey]);

  const [selected, setSelected] = useState<string | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const select = (row: string | null, from: "table" | "drawing") => {
    setSelected(row);
    if (!row) return;
    const found = rows.find((r) => r.id === row);
    // a layer is everywhere: there is nothing to fly to
    if (!found || found.group === "layers") return;
    if (from === "drawing") {
      setTableOpen(true);
      requestAnimationFrame(() => table.current?.querySelector(`[data-row="${CSS.escape(row)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
      return;
    }
    // close enough to see it, with what is around it
    const [l, b, r, t] = found.box;
    const part = Math.max((r - l) / (box[2] - box[0]), (t - b) / (box[3] - box[1]), 1e-6);
    fly({ cx: (l + r) / 2, cy: (b + t) / 2, zoom: Math.min(6, Math.max(1.2, 0.45 / part)) });
  };
  // the change you chose, for a message: Eve Chat offers it, the server says what it is with the message
  const chosen = selected ? rows.find((r) => r.id === selected) : undefined;
  const what = chosen && `change ${chosen.n} “${(chosen.group === "layers" ? `Layer ${chosen.where}` : chosen.part).replace(/[”\r\n]/g, "")}”`;
  const chosenRow = chosen?.id;
  useEffect(() => {
    if (!name) return;
    tellParent({ id, name, ...(what && { cells: what }) });
    void api(`comparisons/${id}/marks`, { method: "POST", json: what ? { what, row: chosenRow } : { what: null } }).catch(() => {});
  }, [id, name, what, chosenRow]);
  // a hidden variant's row can't stay chosen
  useEffect(() => {
    if (selected && !shownRows.some((r) => r.id === selected)) setSelected(null);
  }, [selected, shownRows]);

  // keys: Esc lets go, 1 to 9 show or hide a variant, 0 shows them all, F fits
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("input, textarea, [contenteditable]")) return;
    if (e.key === "Escape") setSelected(null);
    else if (e.key === "0") showAll();
    else if (/^[1-9]$/.test(e.key) && others[Number(e.key) - 1]) toggle(others[Number(e.key) - 1]!.id);
    else if (e.key === "f") fit();
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => keys.current(e);
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  // worked out when the rows or the variants shown change, not each time the camera moves
  const markers = useMemo(() => {
    const of = (these: Variant[]): Marker[] => (numbers ? shownRows.filter((r) => r.group !== "layers" && these.some((v) => r.cells[v.id])).map((r) => ({ id: r.id, n: r.n, box: r.box, colors: these.filter((v) => r.cells[v.id]).map((v) => v.color) })) : []);
    return { all: of(visible), each: new Map(visible.map((v) => [v.id, of([v])])) };
  }, [numbers, shownRows, visible]);
  const onSheetSelect = useStable((row: string | null) => select(row, "drawing"));
  const onTableSelect = useStable((row: string) => select(row === selected ? null : row, "table"));
  const loading = !!meta?.drawings.some((d) => !shapes[d.id]);
  const drawingsById = useMemo(() => new Map(meta?.drawings.map((d) => [d.id, d.id === meta.base ? "the base" : shortOf(d.label, name)]) ?? []), [meta, name]);

  if (status === "gone")
    return (
      <div className="empty">
        <TriangleAlertIcon />
        <p role="alert">There is no such comparison. It may have been deleted.</p>
        <button type="button" className="button" onClick={onClose}>
          Close this tab
        </button>
      </div>
    );

  const count = meta?.drawings.length ?? 0;
  const statusText =
    status === "offline"
      ? "No connection. Trying again…"
      : adding
        ? `Reading ${adding}…`
        : loading
          ? "Loading the drawings…"
          : "";

  const baseShort = base ? shortOf(base.label, name) : "";
  const baseTitle = /^base$/i.test(baseShort) ? "Base" : `Base · ${baseShort}`;
  const sheetProps = { box, camera, onCamera, base: baseShapes, selected, onSelect: onSheetSelect, fadeBase };

  return (
    <div className="item drw" {...drop}>
      <header>
        {onSidebar && (
          <button type="button" className="icon" aria-label="All drawing comparisons" aria-pressed={sidebar} title="All drawing comparisons" onClick={onSidebar}>
            <PanelLeftIcon />
          </button>
        )}
        {name !== undefined && <Name key={name} label="Comparison name" name={name} onName={(to) => patch({ name: to })} />}
        {meta && count > 0 && (
          <div className="variants" role="toolbar" aria-label="Drawings: click a variant to show or hide it">
            {base && <BaseChip drawing={base} short={shortOf(base.label, name)} onRename={(label) => patch({ labels: [{ drawing: base.id, label }] })} onRemove={() => removeDrawing(base.id)} />}
            {others.map((d, i) => {
              const v = all.find((x) => x.id === d.id)!;
              return (
                <VariantChip
                  key={d.id}
                  drawing={d}
                  short={v.label}
                  color={v.color}
                  index={i}
                  on={!hidden.has(d.id)}
                  count={changes?.find((c) => c.drawing === d.id)?.changes.length}
                  onToggle={() => toggle(d.id)}
                  onSolo={() => solo(d.id)}
                  onRename={(label) => patch({ labels: [{ drawing: d.id, label }] })}
                  onBase={() => patch({ base: d.id })}
                  onRemove={() => removeDrawing(d.id)}
                />
              );
            })}
            <button type="button" className="chip add" onClick={choose} disabled={!!adding} title="Add more variants (.dwg, .dxf), or drop them anywhere here">
              {adding ? <LoaderCircleIcon className="turning" /> : <PlusIcon />}
              <span>{adding ? "Reading…" : "Add variant"}</span>
            </button>
            {hidden.size > 0 && (
              <button type="button" className="link" onClick={showAll}>
                Show all
              </button>
            )}
          </div>
        )}
        <span className="status" data-status={status} role="status">
          {statusText}
        </span>
        {embedded && (
          <a className="icon" href={`${import.meta.env.BASE_URL}${id}`} target="_blank" rel="noreferrer" aria-label="Open in its own tab" title="Open in its own tab">
            <ExternalLinkIcon />
          </a>
        )}
      </header>
      <input
        ref={picker}
        type="file"
        accept=".dwg,.dxf"
        multiple
        hidden
        onChange={(e) => {
          void add([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = "";
        }}
      />
      {problem && <Notice onClose={() => setProblem(undefined)}>{problem}</Notice>}

      {meta && count === 0 ? (
        <div className="first">
          <button type="button" className="dropzone" onClick={choose} disabled={!!adding}>
            {adding ? <LoaderCircleIcon className="turning" /> : <UploadIcon />}
            <b>{adding ? `Reading ${adding}…` : "Add the drawings to compare"}</b>
            <span>Drop DWG or DXF files here, or click to choose them. The first becomes the base.</span>
          </button>
        </div>
      ) : (
        <>
          <div className="tools" role="toolbar" aria-label="View">
            <div className="segmented" role="group" aria-label="How to show them">
              {(
                [
                  ["overlay", "Overlay"],
                  ["side", "Side by side"],
                  ["3d", "3D stack"],
                ] as const
              ).map(([m, label]) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
                  {label}
                </button>
              ))}
            </div>
            {layers.length > 1 && (
              <LayersPicker
                layers={layers}
                off={layerOff}
                counts={perLayer}
                names={drawingsById}
                onToggle={toggleLayer}
                onSolo={soloLayer}
                onAll={allLayers}
              />
            )}
            <button type="button" className="plain" onClick={fit} title="Fit the drawing (F)">
              <MaximizeIcon />
              Fit
            </button>
            {mode !== "3d" && (
              <>
                <label className="check">
                  <input type="checkbox" checked={numbers} onChange={(e) => setNumbers(e.currentTarget.checked)} />
                  Numbers
                </label>
                <label className="check">
                  <input type="checkbox" checked={fadeBase} onChange={(e) => setFadeBase(e.currentTarget.checked)} />
                  Fade base
                </label>
              </>
            )}
            {mode === "3d" && (
              <>
                <label className="range">
                  Spacing
                  <input type="range" min={0} max={160} value={gap} onChange={(e) => setGap(Number(e.currentTarget.value))} />
                </label>
                <button type="button" className="plain" onClick={() => fly({ rx: 0, rz: 0 })}>
                  From above
                </button>
                <button type="button" className="plain" onClick={() => fly(fitted(box))}>
                  Reset
                </button>
              </>
            )}
          </div>

          <div className="canvas" title={mode === "3d" ? "Drag to turn · Shift-drag to move · Scroll on a sheet to zoom in, around it to resize" : "Drag to move · Scroll to zoom · Click a number"}>
            {mode === "overlay" && <Sheet {...sheetProps} variants={visible} markers={markers.all} />}
            {mode === "side" && (
              <div className="grid" style={{ "--n": visible.length + 1 } as CSSProperties}>
                <Sheet {...sheetProps} fadeBase={false} variants={NONE} markers={NO_MARKERS} title={<span className="panel-title">{baseTitle}</span>} />
                {visible.map((v, i) => (
                  <Sheet
                    key={v.id}
                    {...sheetProps}
                    variants={alone[i]!}
                    markers={markers.each.get(v.id)!}
                    title={
                      <span className="panel-title" style={{ color: v.color }}>
                        <i style={{ background: v.color }} />
                        {v.label} · {plural(v.changes.length, "change")}
                      </span>
                    }
                  />
                ))}
              </div>
            )}
            {mode === "3d" && <Stack box={box} camera={camera} onCamera={onCamera} base={baseShapes} baseLabel={baseTitle} variants={visible} gap={gap} />}
            {loading && (
              <p className="loading" role="status">
                <LoaderCircleIcon className="turning" /> Loading the drawings…
              </p>
            )}
            {others.length > 0 && visible.length === 0 && <p className="loading">All variants are hidden. Click one above to show it.</p>}
          </div>

          {others.length === 0 ? (
            <div className="invite">
              <FilePlusIcon />
              <div>
                <b>Add variants to compare with this base</b>
                <span>Each one gets its own colour: what it adds, removes or changes is drawn over the base and listed here.</span>
              </div>
              <button type="button" className="button" onClick={choose} disabled={!!adding}>
                {adding ? `Reading ${adding}…` : "Add variants"}
              </button>
            </div>
          ) : (
            <section className={tableOpen ? "table open" : "table"} style={tableOpen ? { height: tableHeight } : undefined} aria-label="Changes">
              {tableOpen && <Splitter height={tableHeight} onHeight={setTableHeight} />}
              <button type="button" className="table-head" aria-expanded={tableOpen} onClick={() => setTableOpen(!tableOpen)}>
                <ChevronDownIcon />
                <b>Changes</b>
                <span>
                  {!changes
                    ? "comparing…"
                    : shownRows.length === rows.length
                      ? plural(rows.length, "part")
                      : `${shownRows.length} of ${plural(rows.length, "part")}, for the ${layerOff.size ? (hidden.size ? "variants and layers" : "layers") : "variants"} shown`}
                </span>
              </button>
              {tableOpen && (
                <div className="table-body" ref={table}>
                  <Table rows={shownRows} variants={visible} baseLabel={base ? shortOf(base.label, name) : "Base"} selected={selected} onSelect={onTableSelect} />
                </div>
              )}
            </section>
          )}
        </>
      )}
      {over && (
        <div className="dropping" aria-hidden="true">
          <UploadIcon />
          <b>Drop to add {count ? "as variants" : "the drawings"}</b>
        </div>
      )}
    </div>
  );
}

/** Which layers are drawn and listed: click one to show or hide it, double-click to show only it. */
function LayersPicker(p: {
  layers: LayerRow[];
  off: Set<string>;
  counts: Map<string, number>;
  names: Map<string, string>;
  onToggle: (id: string) => void;
  onSolo: (id: string) => void;
  onAll: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => box.current?.contains(e.target as Node) || setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("pointerdown", press, true);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", press, true);
      removeEventListener("keydown", key);
    };
  }, [open]);
  const hiddenCount = p.layers.filter((l) => p.off.has(l.id)).length;
  const who = (ids: string[]) => ids.map((id) => p.names.get(id) ?? id).join(", ");
  return (
    <div className="layers-pick" ref={box}>
      <button type="button" className="plain" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} title="Show or hide layers">
        <LayersIcon />
        Layers
        {hiddenCount > 0 && <span className="off">{hiddenCount} hidden</span>}
        <ChevronDownIcon className="chev" />
      </button>
      {open && (
        <div className="pick" role="group" aria-label="Layers: click to show or hide, double-click to show only one">
          <div className="pick-head">
            <b>{plural(p.layers.length, "layer")}</b>
            <button type="button" className="link" onClick={() => p.onAll(true)}>
              Show all
            </button>
            <button type="button" className="link" onClick={() => p.onAll(false)}>
              Hide all
            </button>
          </div>
          <ul>
            {p.layers.map((l) => {
              const on = !p.off.has(l.id);
              const n = p.counts.get(l.id) ?? 0;
              const notes = [l.off[0] === "*" ? "off in every drawing" : l.off.length > 0 && `off in ${who(l.off)}`, l.missing.length > 0 && `not in ${who(l.missing)}`].filter(Boolean).join(" · ");
              return (
                <li key={l.id}>
                  <button type="button" aria-pressed={on} onClick={() => p.onToggle(l.id)} onDoubleClick={() => p.onSolo(l.id)} title={`${l.name}: ${plural(l.parts, "part")} in all drawings\nClick to ${on ? "hide" : "show"} · double-click to show only this`}>
                    <span className="box" aria-hidden="true" />
                    <span className="swatch" style={{ background: inkOf(l) }} />
                    <span className="name">
                      {l.name}
                      {notes && <small>{notes}</small>}
                    </span>
                    <span className="n">{n ? plural(n, "change") : ""}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Drags the table taller or shorter. */
function Splitter({ height, onHeight }: { height: number; onHeight: (h: number) => void }) {
  const from = useRef<{ y: number; h: number } | null>(null);
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Table height"
      onPointerDown={(e: ReactPointerEvent) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = { y: e.clientY, h: height };
      }}
      onPointerMove={(e: ReactPointerEvent) => {
        if (!from.current) return;
        const room = (e.currentTarget.closest(".item") as HTMLElement).clientHeight;
        onHeight(Math.round(Math.min(room - 200, Math.max(120, from.current.h - (e.clientY - from.current.y)))));
      }}
      onPointerUp={() => (from.current = null)}
    />
  );
}

/** The base, always shown: the others are compared with it. */
function BaseChip({ drawing, short, onRename, onRemove }: { drawing: Drawing; short: string; onRename: (label: string) => void; onRemove: () => void }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="chip basechip" title={`${drawing.file} · the base: the others are compared with it`}>
      <span className="swatch" />
      {renaming ? <Rename name={drawing.label} onDone={(to) => (setRenaming(false), to && onRename(to))} /> : <span className="label">{short}</span>}
      <span className="tag">Base</span>
      <ChipMenu drawing={drawing} onRename={() => setRenaming(true)} onRemove={onRemove} />
    </div>
  );
}

function VariantChip(p: {
  drawing: Drawing;
  short: string;
  color: string;
  index: number;
  on: boolean;
  count: number | undefined;
  onToggle: () => void;
  onSolo: () => void;
  onRename: (label: string) => void;
  onBase: () => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const warn = Object.keys(p.drawing.skipped).length > 0 || !!p.drawing.cut;
  return (
    <div className={p.on ? "chip on" : "chip"} style={{ "--c": p.color } as CSSProperties}>
      {renaming ? (
        <span className="toggle">
          <span className="swatch" />
          <Rename name={p.drawing.label} onDone={(to) => (setRenaming(false), to && p.onRename(to))} />
        </span>
      ) : (
        <button
          type="button"
          className="toggle"
          aria-pressed={p.on}
          title={`${p.drawing.file}\nClick to ${p.on ? "hide" : "show"} · double-click to show only this${p.index < 9 ? ` · key ${p.index + 1}` : ""}`}
          onClick={p.onToggle}
          onDoubleClick={p.onSolo}
        >
          <span className="swatch" />
          <span className="label">{p.short}</span>
          {warn && <TriangleAlertIcon className="warn" />}
          <span className="count">{p.count === undefined ? <LoaderCircleIcon className="turning" /> : p.count === 0 ? "same" : p.count}</span>
        </button>
      )}
      <ChipMenu drawing={p.drawing} onRename={() => setRenaming(true)} onSolo={p.onSolo} onBase={p.onBase} onRemove={p.onRemove} />
    </div>
  );
}

function ChipMenu({ drawing, onRename, onSolo, onBase, onRemove }: { drawing: Drawing; onRename: () => void; onSolo?: () => void; onBase?: () => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const close = () => (setOpen(false), setSure(false));
  const act = (f: () => void) => () => (close(), f());
  const skipped = Object.entries(drawing.skipped);
  return (
    <Menu label={`More for ${drawing.label}`} icon={<MoreHorizontalIcon />} open={open} onOpen={() => setOpen(true)} onClose={close}>
      <p className="about">
        <b>{drawing.file}</b>
        <br />
        {plural(drawing.count, "part")}
        {drawing.units ? ` · ${drawing.units}` : ""}
        {drawing.cut ? ` · ${drawing.cut} parts not read, too many` : ""}
        {skipped.length > 0 && (
          <>
            <br />
            Not compared: {skipped.map(([type, n]) => `${n} ${type}`).join(", ")}
          </>
        )}
      </p>
      <button type="button" onClick={act(onRename)}>
        <span>Rename</span>
      </button>
      {onSolo && (
        <button type="button" onClick={act(onSolo)}>
          <span>Show only this</span>
        </button>
      )}
      {onBase && (
        <button type="button" onClick={act(onBase)}>
          <span>Make this the base</span>
        </button>
      )}
      <button type="button" className="danger" onClick={() => (sure ? act(onRemove)() : setSure(true))}>
        <span>{sure ? "Click again to take it out" : "Take it out of the comparison"}</span>
      </button>
    </Menu>
  );
}

function Rename({ name, onDone }: { name: string; onDone: (to: string | null) => void }) {
  const done = useRef(false);
  const finish = (to: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(to && to.trim() && to.trim() !== name ? to.trim() : null);
  };
  return (
    <input
      className="rename"
      aria-label={`New name for ${name}`}
      defaultValue={name}
      size={Math.max(6, name.length)}
      maxLength={80}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") finish(null);
        e.stopPropagation();
      }}
    />
  );
}

/** What each shown variant does to each part, a column for each, grouped and numbered as the markers are. */
const Table = memo(function Table({ rows, variants, baseLabel, selected, onSelect }: { rows: Row[]; variants: Variant[]; baseLabel: string; selected: string | null; onSelect: (row: string) => void }) {
  if (!variants.length) return <p className="none">Show a variant above to see its changes.</p>;
  if (!rows.length) return <p className="none">{variants.length === 1 ? `${variants[0]!.label} is` : "The variants shown are"} the same as the base.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th className="n">#</th>
          <th className="part">Part</th>
          <th className="was">{/^base$/i.test(baseLabel) ? "Base" : `Base · ${baseLabel}`}</th>
          {variants.map((v) => (
            <th key={v.id} style={{ "--c": v.color } as CSSProperties} className="v">
              <i />
              {v.label}
            </th>
          ))}
        </tr>
      </thead>
      {GROUPS.map(([group, title]) => {
        const these = rows.filter((r) => r.group === group);
        if (!these.length) return null;
        return (
          <tbody key={group}>
            <tr className="section">
              <th colSpan={3 + variants.length}>
                {title} <span>{these.length}</span>
              </th>
            </tr>
            {these.map((r) => (
              <tr key={r.id} data-row={r.id} aria-selected={r.id === selected} onClick={() => onSelect(r.id)}>
                <td className="n">
                  <span>{r.n}</span>
                </td>
                <td className="part">
                  <b>{r.part}</b>
                  <small>
                    {r.where}
                    {r.group !== "layers" && r.layer && r.layer !== "0" ? ` · ${r.layer}` : ""}
                    {r.lines > 0 ? ` · with ${plural(r.lines, "line")}` : ""}
                  </small>
                </td>
                <td className="was">{r.before || <span className="nothing">not there</span>}</td>
                {variants.map((v) => {
                  const c = r.cells[v.id];
                  return (
                    <td key={v.id} className={c ? `v ${c.kind}` : "v"} style={{ "--c": v.color } as CSSProperties} title={c?.text}>
                      {c ? c.after : <span className="nothing">—</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        );
      })}
    </table>
  );
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
