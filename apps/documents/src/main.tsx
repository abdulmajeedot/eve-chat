import "@eve-chat/workbook/polyfill"; // first: randomUUID over http on a network address
import { api, apiFile } from "@eve-chat/workbook/page";
import { embedded, History, type Item, Menu, Name, Notice, Shell, tellParent, toParent } from "@eve-chat/workbook/shell";
import { DownloadIcon, ExternalLinkIcon, FileTextIcon, LoaderCircleIcon, PanelLeftIcon, PlayIcon, PresentationIcon, Redo2Icon, SquareDashedMousePointerIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { type RefObject, StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { split } from "../shared/slides.ts";
import { HEIGHT, mention, WIDTH } from "../shared/tools.ts";
import { Editor } from "./edit.ts";
import { type FileType, fromFile, makeFile, save } from "./files.ts";
import { Picker } from "./pick.ts";
import { asHtml, build, type Built, GAP, mount, PICTURE, SANDBOX, SHELL, slidesIn, type Source } from "./render.ts";
import "./style.css";

type Meta = Item & Pick<Source, "kind" | "format">;
type Loaded = Meta & Source & { rev: number };

const App = () => (
  <Shell<Meta>
    path="documents"
    one="document"
    many="documents"
    Icon={PresentationIcon}
    iconOf={(it) => (it.kind === "page" ? FileTextIcon : PresentationIcon)}
    accept=".pptx,.docx,.html,.htm,.md"
    onFile={async (file) => {
      if (/\.(?:ppt|doc|odp|odt|rtf)$/i.test(file.name)) throw new Error("This is another kind of file. Save it as .pptx or .docx first, then open that one.");
      if (!/\.(?:pptx|docx|html?|md|markdown|txt)$/i.test(file.name)) throw new Error("Only .pptx, .docx, .html and .md files can be opened here.");
      return api<Meta>("documents", { method: "POST", json: await fromFile(file) });
    }}
    hint="Ask the agent in Eve Chat for a presentation or a page, pick one from the list, or drop a PowerPoint, Word, .html or .md file here."
    signedOut="to see your documents."
  >
    {(shown) => <Viewer key={shown.id} {...shown} />}
  </Shell>
);

/** Pictures never change, so each is asked for once. */
async function picturesOf(id: string, { source, style }: Source, known: Map<string, string>) {
  const names = new Set([...`${source}${style}`.matchAll(PICTURE)].map(([, name]) => name!));
  // one that failed is asked for again next time, not kept blank
  await Promise.all(
    [...names]
      .filter((name) => !known.has(name))
      .map(async (name) => {
        const file = await apiFile(`documents/${id}/pictures/${name}`).catch(() => undefined);
        if (file) known.set(name, await file.text());
      }),
  );
  return known;
}

/**
 * Asks again whenever it changes, as long as it is on the screen. `it` is always the latest; `shown`
 * stays the same while only you change it, because your words are on the screen already.
 */
function useDocument(id: string, editor: RefObject<Editor | undefined>) {
  const [{ it, shown }, setIt] = useState<{ it?: Loaded; shown?: Loaded }>({});
  const reload = useRef(() => Promise.resolve());
  const [status, setStatus] = useState<"live" | "offline" | "gone">("live");
  useEffect(() => {
    let ended = false;
    let wanted = false;
    let busy = false;
    let events: EventSource | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    // its own timer: a failed load clears `again`, and must not take the stream's retry with it
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const pictures = new Map<string, string>();
    let anyway = false;
    reload.current = () => {
      anyway = true;
      return load();
    };
    const load = async () => {
      wanted = true;
      if (busy) return;
      busy = true;
      try {
        while (wanted && !ended) {
          wanted = false;
          const next = await api<Loaded>(`documents/${id}`);
          next.pictures = await picturesOf(id, next, pictures);
          if (ended) return;
          const typed = editor.current;
          if (typed && !typed.settled && !anyway) {
            // your words first, then everything again, once: while you keep typing it only looks at the editor, not the server
            await typed.save();
            while (!typed.settled && !ended && editor.current === typed) await new Promise((done) => setTimeout(done, 250));
            wanted = true;
            continue;
          }
          const force = anyway;
          anyway = false;
          flushSync(() =>
            setIt((was) => {
              const same = !force && typed?.shows(next.source) && was.shown?.style === next.style && was.shown.format === next.format;
              if (!same) typed?.leave();
              return { it: next, shown: same ? was.shown : next };
            }),
          );
        }
        if (!ended) setStatus("live");
      } catch (e) {
        if (ended) return;
        if ("refused" in (e as object)) return setStatus("gone");
        setStatus("offline");
        clearTimeout(again);
        again = setTimeout(load, 3000);
      } finally {
        busy = false;
      }
    };
    const listen = () => {
      events?.close();
      if (ended || document.hidden) return;
      events = new EventSource(`${import.meta.env.BASE_URL}api/documents/${id}/events`);
      events.onmessage = ({ data }) => {
        const said = JSON.parse(data as string) as { type: string };
        if (said.type === "deleted") {
          events?.close();
          setStatus("gone");
        } else void load();
      };
      events.onerror = () => {
        // the server ended, or the sign-in did: load() finds out which
        events?.close();
        if (ended) return;
        void load();
        clearTimeout(reconnect);
        reconnect = setTimeout(listen, 3000);
      };
    };
    // a browser has six connections to a server, and each page that listens takes one
    const seen = () => {
      clearTimeout(again);
      clearTimeout(reconnect);
      if (document.hidden) events?.close();
      else listen(); // the first thing it hears is that there may be something new
    };
    document.addEventListener("visibilitychange", seen);
    void load();
    listen();
    return () => {
      ended = true;
      document.removeEventListener("visibilitychange", seen);
      clearTimeout(again);
      clearTimeout(reconnect);
      events?.close();
    };
  }, [id, editor]);
  return { it, shown, status, reload };
}

const FILES: [FileType, string, string][] = [
  ["pptx", "PowerPoint", ".pptx"],
  ["pdf", "PDF", ".pdf"],
  ["html", "HTML", ".html"],
];

function Viewer({ id, dark, sidebar, onSidebar, onRenamed, onClose }: { id: string; dark: boolean; sidebar: boolean; onSidebar: (() => void) | null; onRenamed: () => void; onClose: () => void }) {
  const editor = useRef<Editor>(undefined);
  const { it, shown, status, reload } = useDocument(id, editor);
  const name = it?.name;
  useEffect(() => {
    if (!name) return;
    document.title = `${name} · Document`;
    tellParent({ id, name });
    onRenamed();
  }, [id, name, onRenamed]);

  const kind = it?.kind;
  const built = useMemo(() => shown && build(shown, true), [shown]);
  const latest = useRef(it);
  latest.current = it;

  // the slide you look at goes along with a message in Eve Chat
  const [slide, setSlide] = useState(1);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (kind !== "presentation") return;
    const timer = setTimeout(() => void api(`documents/${id}/view`, { method: "POST", json: { slide } }).catch(() => {}), 250);
    return () => clearTimeout(timer);
  }, [id, kind, slide]);

  const [menu, setMenu] = useState(false);
  const [making, setMaking] = useState<string>();
  const [problem, setProblem] = useState<string>();

  const post = useCallback((what: string, json: object) => api(`documents/${id}/${what}`, { method: "POST", json }), [id]);
  const [pointing, setPointing] = useState(false);
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const [told, setTold] = useState<string>();
  useEffect(() => {
    if (!told) return;
    const timer = setTimeout(() => setTold(undefined), 4000);
    return () => clearTimeout(timer);
  }, [told]);
  const editing: Editing = {
    editor,
    pointing,
    make: (page, scale) =>
      new Editor(page, {
        scale,
        steps: (undo, redo) => setSteps({ undo, redo }),
        send: (patch) => post("type", patch),
        reload: () => void reload.current(),
        convert: async () => {
          const { rev, ...source } = latest.current!;
          await post("html", { rev, source: asHtml(source) });
          await reload.current();
        },
        problem: setProblem,
      }),
    onPick: (el, what) => {
      const doc = latest.current!;
      const at = /^slide (\d+)/.exec(what)?.[1];
      const source = editor.current?.excerpt(el) || (at ? split(doc.format, doc.source).slides[Number(at) - 1] : undefined) || doc.source;
      const label = mention(doc.name, what);
      setTold(`Marked ${what}`);
      void post("marks", { label, source }).catch((e: Error) => setProblem(e.message));
      toParent({ pointed: label });
    },
    onEnd: () => setPointing(false),
  };

  useEffect(() => {
    // after a click on a button up here the keys don't reach the document
    const key = (e: KeyboardEvent) => {
      const letter = e.key.toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (letter !== "z" && letter !== "y") || (e.target as Element).matches?.("input, textarea")) return;
      e.preventDefault();
      void editor.current?.undo(letter === "y" || e.shiftKey);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);

  const download = async ([type, label, ending]: (typeof FILES)[number]) => {
    if (!it || making) return;
    await editor.current?.save();
    setMenu(false);
    setProblem(undefined);
    setMaking(label);
    try {
      save(await makeFile(type, it.name, latest.current!, (html) => apiFile("pdf", { method: "POST", body: html })), `${it.name}${ending}`);
    } catch (e) {
      setProblem(`The ${label} file couldn't be made: ${e instanceof Error ? e.message : e}`);
    } finally {
      setMaking(undefined);
    }
  };
  const [showing, setShowing] = useState(false);

  if (status === "gone")
    return (
      <div className="empty">
        <TriangleAlertIcon />
        <p role="alert">There is no such document. It may have been deleted.</p>
        <button type="button" className="button" onClick={onClose}>
          Close this tab
        </button>
      </div>
    );

  return (
    <div className="item">
      <header>
        {onSidebar && (
          <button type="button" className="icon" aria-label="All documents" aria-pressed={sidebar} title="All documents" onClick={onSidebar}>
            <PanelLeftIcon />
          </button>
        )}
        {name !== undefined && <Name key={name} label="Document name" name={name} onName={(next) => void api(`documents/${id}`, { method: "PATCH", json: { name: next } }).catch((e: Error) => setProblem(e.message))} />}
        <span className="status" data-status={status} role="status">
          {status === "offline" ? "No connection. Trying again…" : making ? `Making the ${making} file…` : told ? told : kind === "presentation" && count ? `${slide} of ${count}` : ""}
        </span>
        <button type="button" className="icon" aria-label="Undo" title="Undo your last change (Ctrl+Z)" disabled={!steps.undo} onClick={() => void editor.current?.undo(false)}>
          <Undo2Icon />
        </button>
        <button type="button" className="icon" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!steps.redo} onClick={() => void editor.current?.undo(true)}>
          <Redo2Icon />
        </button>
        <button type="button" className="icon" aria-label="Point at something for your message" aria-pressed={pointing} title={pointing ? "Stop pointing (Esc)" : "Point at something for your message"} onClick={() => setPointing(!pointing)}>
          <SquareDashedMousePointerIcon />
        </button>
        {kind === "presentation" && (
          <button type="button" className="icon" aria-label="Present" title="Present" onClick={() => setShowing(true)}>
            <PlayIcon />
          </button>
        )}
        <History at={`documents/${id}`} />
        <Menu label="Download" icon={making ? <LoaderCircleIcon className="turning" /> : <DownloadIcon />} open={menu} onOpen={() => it && !making && setMenu(true)} onClose={() => setMenu(false)}>
          {FILES.filter(([type]) => type !== "pptx" || kind === "presentation").map((file) => (
            <button key={file[0]} type="button" onClick={() => void download(file)}>
              <span>{file[1]}</span>
              <small>{file[2]}</small>
            </button>
          ))}
        </Menu>
        {embedded && (
          <a className="icon" href={`${import.meta.env.BASE_URL}${id}`} target="_blank" rel="noreferrer" aria-label="Open in its own tab" title="Open in its own tab">
            <ExternalLinkIcon />
          </a>
        )}
      </header>
      {problem && <Notice onClose={() => setProblem(undefined)}>{problem}</Notice>}
      {built && name && (built.kind === "page" ? <Page built={built} name={name} editing={editing} /> : <Slides built={built} name={name} editing={editing} dark={dark} onSlide={setSlide} onCount={setCount} />)}
      {showing && it && name && <Show source={it} name={name} from={slide} onEnd={() => setShowing(false)} />}
    </div>
  );
}

interface Editing {
  editor: RefObject<Editor | undefined>;
  make: (page: Document, scale: () => number) => Editor;
  pointing: boolean;
  onPick: (el: Element, what: string) => void;
  onEnd: () => void;
}

/** A frame with the document in it, brought up to date in place. `then` is told each time. */
function useFrame(built: Built, then?: (page: Document) => void, scale = 1, editing?: Editing) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<Document>();
  const after = useRef(then);
  after.current = then;
  const now = useRef({ scale, editing });
  now.current = { scale, editing };
  const picker = useRef<Picker>(undefined);
  const { editor, pointing } = editing ?? {};
  useEffect(() => {
    if (!page || !editor) return;
    // a file dropped on the document is opened like one dropped beside it
    const pass = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer?.types.includes("Files")) frame.current?.dispatchEvent(new DragEvent(e.type, { bubbles: true, cancelable: true, dataTransfer: e.dataTransfer }));
    };
    for (const type of ["dragover", "dragleave", "drop"] as const) page.addEventListener(type, pass);
    return () => {
      editor.current?.end();
      editor.current = undefined;
    };
  }, [page, editor]);
  useEffect(() => editor?.current?.rescaled(), [editor, scale]);
  useEffect(() => {
    if (!page || !pointing) return;
    const made = new Picker(page, () => now.current.scale, (el, what) => now.current.editing?.onPick(el, what), () => now.current.editing?.onEnd());
    picker.current = made;
    editor?.current?.point(true);
    return () => {
      made.end();
      picker.current = undefined;
      editor?.current?.point(false);
    };
  }, [page, pointing, editor]);
  useLayoutEffect(() => {
    if (!page) return;
    // what scrolls is around the frame, except for a page
    if (built.kind === "presentation") page.documentElement.style.setProperty("overflow", "hidden", "important");
    mount(page, built);
    if (editor) (editor.current ??= now.current.editing!.make(page, () => now.current.scale || 1)).mounted(built);
    picker.current?.clear();
    after.current?.(page);
  }, [page, built, editor]);
  return { frame, page, onLoad: () => setPage(frame.current?.contentDocument ?? undefined) };
}

function Page({ built, name, editing }: { built: Built; name: string; editing: Editing }) {
  const { frame, onLoad } = useFrame(built, undefined, 1, editing);
  return <iframe ref={frame} className="paper" title={name} sandbox={SANDBOX} srcDoc={SHELL} onLoad={onLoad} />;
}

const STEP = HEIGHT + GAP;

/** All slides below each other, as wide as there is room. */
function Slides({ built, name, editing, dark, onSlide, onCount }: { built: Built; name: string; editing: Editing; dark: boolean; onSlide: (slide: number) => void; onCount: (count: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [count, setCount] = useState(1);
  const before = useRef<string[]>(undefined);
  const looked = useRef(0);
  const { frame, page, onLoad } = useFrame(built, (page) => {
    const slides = slidesIn(page).map((el) => el.outerHTML.replace(/ data-at="[^"]*"/g, ""));
    setCount(slides.length);
    onCount(slides.length);
    // go along with the agent, unless you are looking around yourself
    const changed = before.current ? slides.findIndex((html, i) => html !== before.current![i]) : -1;
    before.current = slides;
    if (changed >= 0 && Date.now() - looked.current > 4000) requestAnimationFrame(() => box.current?.scrollTo({ top: changed * STEP * now.current, behavior: "smooth" }));
  }, scale, editing);
  const now = useRef(scale);
  now.current = scale;

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      const next = Math.min(1.5, (el.clientWidth - 2 * GAP) / WIDTH);
      const at = now.current ? el.scrollTop / now.current : 0;
      setScale(next);
      // the same slide stays in front while the panel gets wider
      if (at) requestAnimationFrame(() => (el.scrollTop = at * next));
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    return () => resized.disconnect();
  }, []);
  useEffect(() => {
    // the frame would be white between the slides
    page?.documentElement.style.setProperty("background", dark ? "#17191c" : "#e9ebee");
  }, [page, dark]);
  useEffect(() => {
    for (const type of ["wheel", "pointerdown", "keydown"]) page?.addEventListener(type, () => (looked.current = Date.now()), { passive: true });
  }, [page]);

  const scrolled = () => {
    const el = box.current!;
const step = STEP * scale;
    const atEnd = el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    onSlide(atEnd ? count : Math.min(count, Math.floor((el.scrollTop + Math.min(el.clientHeight, step) / 2) / step) + 1));
  };
  const look = () => (looked.current = Date.now());
  return (
    <div ref={box} className="slides" tabIndex={0} role="region" aria-label="Slides" onScroll={scrolled} onWheel={look} onPointerDown={look} onKeyDown={look} onTouchMove={look}>
      <div style={{ width: WIDTH * scale, height: (count * STEP - GAP) * scale }}>
        <iframe ref={frame} title={name} sandbox={SANDBOX} srcDoc={SHELL} onLoad={onLoad} style={{ width: WIDTH, height: count * STEP - GAP, transform: `scale(${scale})` }} />
      </div>
    </div>
  );
}

const KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1 };

/** One slide at a time on the whole screen. */
function Show({ source, name, from, onEnd }: { source: Source; name: string; from: number; onEnd: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const built = useMemo(() => build(source), [source]);
  const [at, setAt] = useState(from - 1);
  const [count, setCount] = useState(Infinity);
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  const { frame, onLoad } = useFrame(built, (page) => setCount(slidesIn(page).length));
  const end = useRef(onEnd);
  end.current = onEnd;
  const go = (to: number) => setAt(Math.max(0, Math.min(count - 1, to)));

  useEffect(() => {
    const el = box.current!;
    el.focus();
    // where a page may not fill the screen, it fills the window
    el.requestFullscreen().catch(() => {});
    const left = () => document.fullscreenElement || end.current();
    const resized = () => setSize({ w: innerWidth, h: innerHeight });
    document.addEventListener("fullscreenchange", left);
    addEventListener("resize", resized);
    return () => {
      document.removeEventListener("fullscreenchange", left);
      removeEventListener("resize", resized);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  const scale = Math.min(size.w / WIDTH, size.h / HEIGHT);
  return (
    <div
      ref={box}
      className="show"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${name}, slide ${at + 1}`}
      onClick={() => go(at + 1)}
      onKeyDown={(e) => {
        const by = KEYS[e.key];
        if (e.key === "Escape") onEnd();
        else if (e.key === "Home") go(0);
        else if (e.key === "End") go(count - 1);
        else if (by) go(at + by);
        else return;
        e.preventDefault();
      }}
    >
      <div style={{ width: WIDTH * scale, height: HEIGHT * scale }}>
        <iframe ref={frame} title={name} tabIndex={-1} sandbox={SANDBOX} srcDoc={SHELL} onLoad={onLoad} style={{ width: WIDTH, height: 1000 * STEP, transform: `scale(${scale}) translateY(${-at * STEP}px)` }} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
