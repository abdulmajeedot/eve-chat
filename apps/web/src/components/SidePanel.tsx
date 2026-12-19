import { UnplugIcon, XIcon } from "lucide-react";
import { type PointerEvent, type Ref, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";
import { type App, APPS, pointed, sidePanel } from "~/lib/panel";

const NAMES = Object.keys(APPS) as App[];
import { themeColors } from "~/lib/theme";
import { cn, recall, remember } from "~/lib/utils";

const LEAST = 380;
const isDark = () => document.documentElement.classList.contains("dark");

/** Its address is set once: from then on you go around in it yourself. */
function Frame({ app, id, frame, className }: { app: App; id: string | null; frame: Ref<HTMLIFrameElement>; className: string }) {
  const [src] = useState(() => `${APPS[app].url}/${id ?? ""}?embed&theme=${isDark() ? "dark" : "light"}`);
  return <iframe ref={frame} data-app={app} title={APPS[app].title} allow="clipboard-read; clipboard-write; fullscreen" src={src} className={className} />;
}

/** The others peek this small, 16:9, showing the top of each. */
const SMALL = { width: 288, height: 162, gap: 8 };

/** The workbooks, the documents or the drawing comparisons beside the chat, like an artifact. The ones you opened stay loaded. */
export function SidePanel({ app }: { app: App }) {
  const { kept } = useSyncExternalStore(sidePanel.subscribe, sidePanel.get);
  const [width, setWidth] = useState(() => Number(recall("workbook-width")) || Math.round(innerWidth * 0.48));
  const [dragging, setDragging] = useState(false);
  // what the pages are laid out in, so the small ones show them as they are
  const [size, setSize] = useState({ width: 0, height: 0 });
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const it = box.current;
    if (!it) return;
    const seen = new ResizeObserver(() => {
      setSize({ width: it.clientWidth, height: it.clientHeight });
      sidePanel.sized(it.clientWidth);
    });
    seen.observe(it);
    return () => seen.disconnect();
  }, []);
  // the latest first, nearest the corner
  const others = kept.filter((a) => a !== app).reverse();

  // the others peek while you are in the chat: a click in the one in front moves the focus into its frame
  const [inside, setInside] = useState(false);
  useEffect(() => {
    const now = () => {
      const at = document.activeElement;
      setInside(at instanceof HTMLIFrameElement && at.dataset.app === app);
    };
    const left = () => setTimeout(now);
    now();
    // back in the chat: the focus comes to this page, or a click lands on it
    const back = () => setInside(false);
    addEventListener("blur", left);
    addEventListener("focus", now);
    document.addEventListener("focusin", now);
    document.addEventListener("pointerdown", back);
    return () => {
      removeEventListener("blur", left);
      removeEventListener("focus", now);
      document.removeEventListener("focusin", now);
      document.removeEventListener("pointerdown", back);
    };
  }, [app]);
  const peek = !inside;

  const resize = (to: number) => {
    const next = Math.round(Math.max(LEAST, Math.min(innerWidth - LEAST, to)));
    setWidth(next);
    remember("workbook-width", String(next));
  };
  const drag = {
    onPointerDown: (e: PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    },
    onPointerMove: (e: PointerEvent) => dragging && resize(innerWidth - e.clientX),
    onLostPointerCapture: () => setDragging(false),
  };
  const { one } = APPS[app];

  return (
    <aside ref={box} aria-label={one} style={{ width }} className="relative flex min-w-[380px] shrink flex-col border-l border-border bg-background">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`${one} width`}
        aria-valuenow={width}
        tabIndex={0}
        {...drag}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") resize(width + 24);
          else if (e.key === "ArrowRight") resize(width - 24);
        }}
        className="absolute inset-y-0 -left-1 z-30 w-2 cursor-col-resize touch-none outline-none hover:bg-ring/30 focus-visible:bg-ring/50"
      />
      {/* always in the same order: a frame that moves in the page loads again */}
      {NAMES.filter((a) => kept.includes(a)).map((a) => (
        <Kept key={a} app={a} place={a === app ? "front" : peek ? others.indexOf(a) : "away"} size={size} dragging={dragging} />
      ))}
    </aside>
  );
}

/** One of them: in front, small in the corner, or loaded out of sight. */
function Kept({ app, place, size, dragging }: { app: App; place: "front" | "away" | number; size: { width: number; height: number }; dragging: boolean }) {
  const { ids, turn: turns } = useSyncExternalStore(sidePanel.subscribe, sidePanel.get);
  const id = ids[app];
  const turn = turns[app];
  const { url, api, one, title } = APPS[app];
  const [running, setRunning] = useState<boolean>();
  const frame = useRef<HTMLIFrameElement>(null);

  // an agent went to another one: the frame opens it in a tab of its own
  const wanted = useRef<string | null>(null);
  const before = useRef(turn);
  useEffect(() => {
    if (before.current === turn || !id) return;
    before.current = turn;
    wanted.current = id;
    frame.current?.contentWindow?.postMessage({ open: id }, url);
  }, [turn, id, url]);

  // a frame can't say that nothing answered, so ask first
  const check = useCallback(() => {
    setRunning(undefined);
    fetch(api, { credentials: "include" }).then(
      (res) => setRunning(res.ok),
      () => setRunning(false),
    );
  }, [api]);
  useEffect(check, [check]);

  useEffect(() => {
    // light or dark, and the theme's colours and font, so the page beside the chat looks like it
    const theme = () => frame.current?.contentWindow?.postMessage({ dark: isDark(), colors: themeColors() }, url);
    const told = (e: MessageEvent) => {
      if (e.origin !== url || e.source !== frame.current?.contentWindow || !e.data) return;
      if (e.data.theme === true) return theme();
      if (typeof e.data.pointed === "string") return pointed.at(e.data.pointed);
      if (e.data.find === true) return dispatchEvent(new Event("eve-find"));
      if (!("shown" in e.data)) return;
      const shown: string | null = e.data.shown?.id ?? null;
      // it was still loading when it was told to go there
      if (wanted.current && wanted.current !== shown) return frame.current?.contentWindow?.postMessage({ open: wanted.current }, url);
      wanted.current = null;
      sidePanel.shows(app, e.data.shown);
    };
    addEventListener("message", told);
    const changed = new MutationObserver(theme);
    changed.observe(document.documentElement, { attributeFilter: ["class", "data-theme-id"] });
    return () => {
      removeEventListener("message", told);
      changed.disconnect();
    };
  }, [app, url]);

  const front = place === "front";
  const small = typeof place === "number";
  const scale = front || !size.width ? 1 : SMALL.width / size.width;
  return (
    <div
      style={
        front
          ? { inset: 0 }
          : { right: 12, bottom: 12 + (small ? place : 0) * (SMALL.height + SMALL.gap), width: SMALL.width, height: SMALL.height }
      }
      className={cn("absolute flex flex-col overflow-hidden bg-background", !front && "z-20 rounded-lg border border-border shadow-lg", !front && !small && "invisible")}
    >
      <div inert={!front} style={front ? { width: "100%", height: "100%" } : { width: size.width, height: size.height, transform: `scale(${scale})` }} className="flex shrink-0 origin-top-left flex-col">
        {running === false ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
            <UnplugIcon aria-hidden className="size-6" />
            <p>This part of Eve Chat isn't running. Stop Eve Chat and start it again with pnpm dev.</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={check}>
                Try again
              </Button>
              <Button size="sm" variant="ghost" onClick={() => sidePanel.drop(app)}>
                <XIcon /> Close
              </Button>
            </div>
          </div>
        ) : (
          running && <Frame app={app} id={id} frame={frame} className={cn("min-h-0 w-full flex-1", (dragging || !front) && "pointer-events-none")} />
        )}
      </div>
      {small && (
        <>
          {/* a click brings it to the front, the cross lets it go */}
          <button type="button" aria-label={`Show ${title}`} title={title} onClick={() => sidePanel.toggle(app)} className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" />
          <button
            type="button"
            aria-label={`Close ${one}`}
            title={`Close ${one}`}
            onClick={() => sidePanel.drop(app)}
            className="absolute top-1 right-1 flex size-4 cursor-pointer items-center justify-center rounded-full bg-foreground text-background opacity-80 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon aria-hidden className="size-2.5" />
          </button>
        </>
      )}
    </div>
  );
}
