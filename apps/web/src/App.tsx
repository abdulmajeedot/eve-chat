import { FileSpreadsheetIcon, LayersIcon, PresentationIcon, PanelLeftIcon, SquareMenuIcon, SquarePenIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Chat } from "~/components/Chat";
import { Details } from "~/components/Details";
import { Finder } from "~/components/Finder";
import { ModelTile } from "~/components/ModelMarks";
import { Sidebar } from "~/components/Sidebar";
import { Button } from "~/components/ui/button";
import { SidePanel } from "~/components/SidePanel";
import { runningChats } from "~/lib/agent";
import { type Chat as ChatInfo, chatKey, listChats, listModels, type Model, renameChat, settleChat, settledAt } from "~/lib/chats";
import { useTheme } from "~/lib/theme";
import { cn, recall, remember } from "~/lib/utils";
import { APP_LISTS, APPS, sidePanel } from "~/lib/panel";

const fromHash = () => {
  const id = /^#\/c\/(.+)$/.exec(location.hash)?.[1];
  return id ? decodeURIComponent(id) : null;
};
/** T3's limit: the card, the gaps around it, and at least 40rem of conversation. */
const CARD_FITS = 1012;
const narrow = () => matchMedia("(max-width: 767px)").matches;
const useWindowWidth = () =>
  useSyncExternalStore(
    (on) => {
      addEventListener("resize", on);
      return () => removeEventListener("resize", on);
    },
    () => innerWidth,
  );
/** The chat list's width, and the least the chat should keep beside it and a side app. */
const LIST = 256;
const LEAST_CHAT = 560;


export function App() {
  const { theme, setTheme, palette, setPalette } = useTheme();
  const [models, setModels] = useState<Model[]>([]);
  useEffect(() => {
    listModels().then(setModels, () => {}); // the sidebar reports an unreachable agent
  }, []);
  // Like T3: the details card is open by default where it fits beside the conversation. Where it
  // doesn't, after zooming in for example, it is a pop-up that opens only when asked for.
  const canvas = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  const [beside, setBeside] = useState(() => recall("details") !== "closed");
  const [popup, setPopup] = useState(false);
  const details = fits ? beside : popup;
  const closePopup = useCallback(() => setPopup(false), []);
  useLayoutEffect(() => {
    const el = canvas.current!;
    const measure = () => setFits(el.clientWidth >= CARD_FITS);
    measure();
    // before the next paint, so the card never flashes over the text
    const resized = new ResizeObserver(() => flushSync(measure));
    resized.observe(el);
    return () => resized.disconnect();
  }, []);
  useEffect(() => {
    if (!fits || !popup) return;
    setPopup(false);
    setBeside(true); // an open pop-up becomes the card beside the conversation
  }, [fits, popup]);
  const shownApp = useSyncExternalStore(sidePanel.subscribe, sidePanel.visible);
  const [sidebar, setSidebar] = useState(() => !narrow() && recall("sidebar") !== "closed");

  // `open` is what the chat pane was mounted for; `current` follows the session it starts, so a
  // new chat gets its address without being remounted halfway through the first reply.
  const [open, setOpen] = useState(() => ({ key: 0, id: fromHash() }));
  const [current, setCurrent] = useState<string | null>(open.id);
  const currentRef = useRef(current);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftModel, setDraftModel] = useState<Model>();
  const [busy, setBusy] = useState(false);

  const [chats, setChats] = useState<ChatInfo[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const found = await listChats(query.trim());
      if (turn !== latest.current) return; // a newer search already answered
      setChats(found);
      setListError(null);
    } catch (e) {
      if (turn === latest.current) setListError(e instanceof Error ? e.message : String(e));
    }
  }, [query]);

  useEffect(() => {
    const t = setTimeout(refresh, query ? 200 : 0);
    addEventListener("focus", refresh);
    return () => {
      clearTimeout(t);
      removeEventListener("focus", refresh);
    };
  }, [refresh, query]);

  const point = useCallback((id: string | null) => {
    currentRef.current = id;
    setCurrent(id);
  }, []);

  const go = useCallback(
    (id: string | null) => {
      if (narrow()) setSidebar(false);
      if (id !== null && id === currentRef.current) return;
      history.pushState(null, "", id ? `#/c/${encodeURIComponent(id)}` : location.pathname + location.search);
      point(id);
      setBusy(false);
      setDraftTitle("");
      setOpen((o) => ({ key: o.key + 1, id }));
    },
    [point],
  );

  useEffect(() => {
    const back = () => {
      const id = fromHash();
      if (id === currentRef.current) return;
      point(id);
      setBusy(false);
      setDraftTitle("");
      setOpen((o) => ({ key: o.key + 1, id }));
    };
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, [point]);

  // beside a side app the chat's list folds to a rail, and opens over the page: when the app shows its own
  // list, or when keeping it would leave the chat too narrow
  const panelWidth = useSyncExternalStore(sidePanel.subscribe, () => sidePanel.get().width);
  const windowWidth = useWindowWidth();
  const folded = !!shownApp && (panelWidth >= APP_LISTS || windowWidth - LIST - panelWidth < LEAST_CHAT);
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    if (!folded) setPeek(false);
  }, [folded]);
  const toggleSidebar = useCallback(() => {
    if (foldedRef.current) return setPeek((v) => !v);
    setSidebar((v) => {
      if (!narrow()) remember("sidebar", v ? "closed" : "open");
      return !v;
    });
  }, []);
  const listShown = folded ? peek : sidebar;

  // Ctrl+K: the side apps' frames pass it on, since the key goes to the frame that has focus
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const find = () => setFinding(true);
    addEventListener("eve-find", find);
    return () => removeEventListener("eve-find", find);
  }, []);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "k" && !e.shiftKey) setFinding((v) => !v);
      else if (key === "b" && !e.shiftKey) toggleSidebar();
      else if (key === "o" && e.shiftKey) go(null);
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [go, toggleSidebar]);

  const onSession = useCallback(
    (id: string) => {
      if (id === currentRef.current) return;
      history.replaceState(null, "", `#/c/${encodeURIComponent(id)}`);
      point(id);
    },
    [point],
  );

  // the gateway writes in batches, so its copy is a moment behind the stream
  const onBusy = useCallback(
    (now: boolean) => {
      setBusy(now);
      if (!now) setTimeout(refresh, 900);
    },
    [refresh],
  );

  /** Shows a change at once, saves it, then shows what the store made of it. */
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const change = async (chat: ChatInfo, edit: Partial<ChatInfo>, save: Promise<unknown>) => {
    latest.current++; // a list that is already on its way doesn't have this change
    setChats((all) => all?.map((c) => (c.id === chat.id ? { ...c, ...edit } : c)) ?? null);
    const failure = await save.then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    await refreshRef.current();
    if (failure) setListError(failure);
    return failure === null;
  };

  const rename = (chat: ChatInfo, title: string) => void change(chat, { title }, renameChat(chat.id, title));

  // T3's settle: the chat is done for now and moves to the Settled section until its next message
  const [undo, setUndo] = useState<ChatInfo | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 5000);
    return () => clearTimeout(t);
  }, [undo]);
  const settle = (chat: ChatInfo) => {
    if (chatKey(chat) === currentRef.current) {
      // on to the next active chat, from the top again after the last one, or a new one
      const i = chats?.findIndex((c) => c.id === chat.id) ?? -1;
      const next = [...(chats?.slice(i + 1) ?? []), ...(chats?.slice(0, Math.max(0, i)) ?? [])].find((c) => !settledAt(c));
      go(next ? chatKey(next) : null);
    }
    setUndo(chat);
    void change(chat, { metadata: { ...chat.metadata, settled_at: new Date().toISOString() } }, settleChat(chat.id, true)).then(
      (saved) => saved || setUndo((u) => (u === chat ? null : u)),
    );
  };
  const unsettle = (chat: ChatInfo) => {
    setUndo((u) => (u?.id === chat.id ? null : u));
    void change(chat, { metadata: { ...chat.metadata, settled_at: undefined } }, settleChat(chat.id, false));
  };

  // a browser chat can finish while you look at another one
  const working = useSyncExternalStore(runningChats.subscribe, runningChats.get);
  useEffect(() => {
    const t = setTimeout(() => void refreshRef.current(), 900);
    return () => clearTimeout(t);
  }, [working]);

  // one that has just begun isn't in the list yet, so leaving it would hide it until it ends
  const hidden = !query && [...working].some((id) => id !== current && !chats?.some((c) => chatKey(c) === id));
  useEffect(() => {
    if (!hidden) return;
    const t = setInterval(() => void refreshRef.current(), 1000);
    void refreshRef.current();
    return () => clearInterval(t);
  }, [hidden]);

  const listed = chats?.find((c) => chatKey(c) === current);
  // a new chat's card has no buttons until the store lists it, which can take a few seconds
  const unlisted = !listed && !busy && !query && draftTitle !== "" && current !== null;
  useEffect(() => {
    if (!unlisted) return;
    let tries = 0;
    const t = setInterval(() => (++tries > 10 ? clearInterval(t) : void refreshRef.current()), 1500);
    return () => clearInterval(t);
  }, [unlisted]);
  const title = listed?.title ?? draftTitle;
  const model = models.find((m) => m.id === listed?.model);
  useEffect(() => {
    document.title = title ? `${title} · Eve Chat` : "Eve Chat";
  }, [title]);

  return (
    <div className="flex h-svh w-full overflow-hidden">
      {sidebar && !folded && (
        <button
          type="button"
          aria-label="Close sidebar"
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => setSidebar(false)}
        />
      )}
      {folded && (
        <nav aria-label="Chats" className="surface-grain z-50 flex h-full w-12 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-2 text-sidebar-foreground">
          <Button variant="ghost" size="icon-sm" aria-label="Show chats" aria-expanded={peek} title="Show chats (Ctrl+B)" onClick={toggleSidebar}>
            <PanelLeftIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="New chat" title="New chat (Ctrl+Shift+O)" onClick={() => go(null)}>
            <SquarePenIcon />
          </Button>
        </nav>
      )}
      {folded && peek && <button type="button" aria-label="Close the chat list" className="fixed inset-0 z-40 bg-black/20" onClick={() => setPeek(false)} />}
      <div
        inert={!listShown}
        className={cn(
          "z-50 h-full shrink-0 overflow-hidden transition-[width,translate] duration-200 ease-out motion-reduce:transition-none max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:w-72",
          folded
            ? cn("fixed inset-y-0 left-12 w-64 shadow-2xl", !peek && "-translate-x-[calc(100%+3rem)]")
            : sidebar
              ? "md:w-64"
              : "max-md:-translate-x-full md:w-0",
        )}
      >
        <Sidebar
          chats={chats}
          models={models}
          error={listError}
          current={current}
          draftModel={draftModel}
          draft={current && !listed && draftTitle && !query ? draftTitle : null}
          busy={busy}
          query={query}
          theme={theme}
          palette={palette}
          onTheme={setTheme}
          onPalette={setPalette}
          onQuery={setQuery}
          onOpen={(id) => {
            setPeek(false);
            go(id);
          }}
          onRename={rename}
          onSettle={settle}
          onUnsettle={unsettle}
          undo={undo}
          onRetry={refresh}
          onToggle={toggleSidebar}
        />
      </div>

      <main className={cn("relative flex flex-1 flex-col bg-background", shownApp ? "min-w-96" : "min-w-0")}>
        <header
          data-chat-header
          className="relative flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-3 sm:px-5"
        >
          {!sidebar && !folded && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="-ml-2.5 bg-transparent!"
              aria-label="Open sidebar"
              title="Open sidebar (Ctrl+B)"
              onClick={toggleSidebar}
            >
              <PanelLeftIcon />
            </Button>
          )}
          {title && (
            <ol className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium sm:gap-3" aria-label="Breadcrumb">
              {listed && (
                <>
                  <li className="hidden shrink-0 items-center gap-1.5 text-muted-foreground sm:flex">
                    <ModelTile model={model} models={models} className="size-3.5" />
                    {model?.label ?? listed.model}
                  </li>
                  <li aria-hidden className="hidden shrink-0 text-icon-muted sm:block">
                    /
                  </li>
                </>
              )}
              <li className="min-w-0" aria-current="page">
                <h1 className="truncate" dir="auto">
                  {title}
                </h1>
              </li>
            </ol>
          )}
          {/* where the sidebar covers the chat, as in the side panel, its own button is two steps away */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {current && (
              <button
                type="button"
                aria-label="New chat"
                title="New chat (Ctrl+Shift+O)"
                onClick={() => go(null)}
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:hidden [&_svg]:opacity-80"
              >
                <SquarePenIcon className="size-4" />
              </button>
            )}
            <button
              type="button"
              aria-pressed={shownApp === "workbook"}
              aria-label={APPS.workbook.title}
              title={APPS.workbook.title}
              onClick={() => sidePanel.toggle("workbook")}
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:opacity-80"
            >
              <FileSpreadsheetIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-pressed={shownApp === "document"}
              aria-label={APPS.document.title}
              title={APPS.document.title}
              onClick={() => sidePanel.toggle("document")}
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:opacity-80"
            >
              <PresentationIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-pressed={shownApp === "comparison"}
              aria-label={APPS.comparison.title}
              title={APPS.comparison.title}
              onClick={() => sidePanel.toggle("comparison")}
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:opacity-80"
            >
              <LayersIcon className="size-4" />
            </button>
            {listed && (
              <button
                type="button"
                aria-pressed={details}
                aria-label="Chat details"
                title="Chat details"
                data-chat-details
                onClick={() => {
                  if (!fits) return setPopup(!popup);
                  remember("details", beside ? "closed" : "open");
                  setBeside(!beside);
                }}
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:opacity-80"
              >
                <SquareMenuIcon className="size-4" />
              </button>
            )}
          </div>
        </header>
        <div
          ref={canvas}
          data-card={(fits && beside && listed !== undefined) || undefined}
          className="chat-canvas relative flex min-h-0 flex-1 flex-col"
        >
          <Chat
            key={open.key}
            sessionId={open.id}
            models={models}
            onSession={onSession}
            onBusy={onBusy}
            onFirstMessage={(text, used) => {
              setDraftTitle(text);
              setDraftModel(used);
            }}
            onActivity={() => {
              if (listed) settledAt(listed) && unsettle(listed);
              // a search is hiding it, so it may be a settled one
              else if (current && query) settleChat(current, false).catch(() => {});
            }}
            onNew={() => go(null)}
          />
          {details && listed && <Details chat={listed} model={model} onClose={fits ? undefined : closePopup} />}
        </div>
        </main>
        {shownApp && <SidePanel app={shownApp} />}
        <Finder open={finding} onClose={() => setFinding(false)} chats={chats} current={current} onChat={go} onChats={toggleSidebar} />
      </div>
    );
  }
  