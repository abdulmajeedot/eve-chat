import { Menu } from "@base-ui/react/menu";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  ChevronDownIcon,
  GlobeIcon,
  LoaderCircleIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PencilIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  SunIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ModelIcon, ModelTile, PlaceIcon } from "~/components/ModelMarks";
import { SidebarSky } from "~/components/NightSky";
import { Button } from "~/components/ui/button";
import { menuItem, menuPopup } from "~/components/ui/menu";
import { accounts, signOut } from "~/lib/account";
import { kindOf, runningChats } from "~/lib/agent";
import { agentOf, type Chat, chatKey, type Model, settledAt } from "~/lib/chats";
import { PALETTES, type Palette, type Theme } from "~/lib/theme";
import { ago, cn, recall, remember } from "~/lib/utils";

interface Props {
  chats: Chat[] | null;
  models: Model[];
  error: string | null;
  current: string | null;
  /** the title of a chat that has started but isn't in the gateway's list yet */
  draft: string | null;
  draftModel: Model | undefined;
  busy: boolean;
  query: string;
  theme: Theme;
  palette: Palette;
  onTheme: (t: Theme) => void;
  onPalette: (p: Palette) => void;
  onQuery: (q: string) => void;
  onOpen: (id: string | null) => void;
  onRename: (chat: Chat, title: string) => void;
  onSettle: (chat: Chat) => void;
  onUnsettle: (chat: Chat) => void;
  /** the chat settled a moment ago */
  undo: Chat | null;
  onRetry: () => void;
  onToggle: () => void;
}

const THEMES = [
  { id: "system", label: "System", Icon: MonitorIcon },
  { id: "light", label: "Light", Icon: SunIcon },
  { id: "dark", label: "Dark", Icon: MoonIcon },
] as const;

const utilityButton =
  "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-(--sidebar-icon-color) outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-sidebar-row-hover [&_svg]:size-4";

/** T3's numbers: how many settled chats show at first, and how many "Show more" adds. */
const SETTLED_FIRST = 10;
const SETTLED_MORE = 25;

export function Sidebar(p: Props) {
  const working = useSyncExternalStore(runningChats.subscribe, runningChats.get);
  const { user } = useSyncExternalStore(accounts.subscribe, accounts.get);
  const active = p.chats?.filter((c) => !settledAt(c)) ?? [];
  const row = (chat: Chat) => (
    <Row
      key={chat.id}
      chat={chat}
      models={p.models}
      active={chatKey(chat) === p.current}
      busy={(p.busy && chatKey(chat) === p.current) || working.has(chatKey(chat))}
      onOpen={() => p.onOpen(chatKey(chat))}
      onRename={(title) => p.onRename(chat, title)}
      onSettle={() => p.onSettle(chat)}
      onUnsettle={() => p.onUnsettle(chat)}
    />
  );
  return (
    <aside
      data-app-sidebar
      aria-label="Chats"
      className="surface-grain relative flex h-full w-72 flex-col border-r bg-sidebar bg-clip-padding text-sidebar-foreground md:w-64"
    >
      <div className="relative flex h-(--workspace-topbar-height) shrink-0 items-center pr-3 pl-2.5">
        <SidebarSky />
        <Button
          variant="media-navigation"
          size="icon-sm"
          className="relative top-auto translate-y-0"
          aria-label="Close sidebar"
          title="Close sidebar (Ctrl+B)"
          onClick={p.onToggle}
        >
          <PanelLeftCloseIcon />
        </Button>
        <span className="relative z-10 ml-3 flex items-baseline gap-1 text-sm font-medium tracking-tight text-white">
          <b className="font-extrabold">Eve</b>
          <span className="text-white/70">Chat</span>
        </span>
        <HistoryButtons />
      </div>

      <div className="relative z-[1] isolate flex items-center gap-1 p-2">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm font-medium text-sidebar-muted-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <input
            value={p.query}
            onChange={(e) => p.onQuery(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && p.onQuery("")}
            placeholder="Search"
            aria-label="Search chats"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-sidebar-muted-foreground"
          />
          {p.query && (
            <Button variant="ghost-muted" size="icon-micro" aria-label="Clear search" onClick={() => p.onQuery("")}>
              <XIcon />
            </Button>
          )}
        </label>
        <button type="button" className={cn(utilityButton, "size-7")} aria-label="New chat" title="New chat (Ctrl+Shift+O)" onClick={() => p.onOpen(null)}>
          <SquarePenIcon />
        </button>
      </div>

      <nav className="min-h-0 flex-1 flex flex-col overflow-x-clip overflow-y-auto px-2 pb-2 [scrollbar-width:none]" aria-label="Chats">
        <ul className="flex flex-col gap-px" aria-label="Active chats">
          {p.draft && (
            <li className="py-0.5">
              <div className={cn(cardSurface, "bg-sidebar-row-active")}>
                <Card title={<span className="truncate">{p.draft}</span>} model={p.draftModel} models={p.models} browser={kindOf(p.current) === "browser"} status={p.busy ? <Working /> : "now"} />
              </div>
            </li>
          )}
          {active.map(row)}
        </ul>
        {p.error ? (
          <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
            <p role="alert">{p.error}</p>
            <Button variant="outline" size="xs" onClick={p.onRetry}>
              Try again
            </Button>
          </div>
        ) : p.chats?.length === 0 && !p.draft ? (
          <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
            {p.query ? "No chats match" : "No chats yet"}
          </p>
        ) : null}
        <Settled chats={p.chats?.filter(settledAt) ?? []} current={p.current} searching={p.query !== ""} show={active.length > 0} row={row} />
      </nav>

      <div className="flex items-center px-2 pt-1 pb-2">
        <Menu.Root>
          <Menu.Trigger className={utilityButton} aria-label="Settings" title="Settings">
            <SettingsIcon />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="top" align="start" sideOffset={6} className="z-60">
              <Menu.Popup className={menuPopup}>
                <Menu.RadioGroup value={p.palette} onValueChange={(v) => p.onPalette(v as Palette)}>
                  {PALETTES.map(({ id, label }) => (
                    <Choice key={id} id={id} label={label} />
                  ))}
                </Menu.RadioGroup>
                <Menu.Separator className="mx-2 my-1 h-px bg-border" />
                <Menu.RadioGroup value={p.theme} onValueChange={(v) => p.onTheme(v as Theme)}>
                  {THEMES.map(({ id, label, Icon }) => (
                    <Choice key={id} id={id} label={label} icon={<Icon className="size-4 opacity-80" />} />
                  ))}
                </Menu.RadioGroup>
                {user && (
                  <>
                    <Menu.Separator className="mx-2 my-1 h-px bg-border" />
                    <Menu.Item className={menuItem} onClick={() => void signOut()}>
                      <LogOutIcon className="size-4 opacity-80" />
                      <span className="max-w-48 truncate">Sign out {user.name || user.username}</span>
                    </Menu.Item>
                  </>
                )}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <a
          href="/eve/v1/chats/dashboard"
          target="_blank"
          rel="noreferrer"
          className={utilityButton}
          aria-label="Usage (LLM gateway dashboard)"
          title="Usage (LLM gateway dashboard)"
        >
          <ChartNoAxesColumnIcon />
        </a>
        <p role="status" className="ml-auto truncate px-2 text-2xs text-sidebar-muted-foreground">
          {p.undo && (
            <span className="transition-opacity duration-200 ease-out starting:opacity-0">
              Settled,{" "}
              <button
                type="button"
                className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => p.undo && p.onUnsettle(p.undo)}
              >
                Undo
              </button>
            </span>
          )}
        </p>
      </div>
    </aside>
  );
}

/** T3's shelf at the bottom of the list. Closed, it still shows the chat you are in. */
function Settled(p: { chats: Chat[]; current: string | null; searching: boolean; show: boolean; row: (chat: Chat) => ReactNode }) {
  const [open, setOpen] = useState(() => recall("settled") === "open");
  const [limit, setLimit] = useState(SETTLED_FIRST);
  if (p.chats.length === 0 && (p.searching || !p.show)) return null;
  const sorted = p.chats.toSorted((a, b) => Date.parse(settledAt(b)!) - Date.parse(settledAt(a)!));
  // a search shows everything it found
  const expanded = open || p.searching;
  const shown = p.searching ? sorted : expanded ? sorted.filter((c, i) => i < limit || chatKey(c) === p.current) : sorted.filter((c) => chatKey(c) === p.current);
  const more = expanded ? sorted.length - shown.length : 0;
  return (
    <section className="mt-auto" aria-label="Settled chats">
      <button
        type="button"
        aria-expanded={expanded}
        disabled={p.searching}
        onClick={() => {
          remember("settled", open ? "closed" : "open");
          setOpen(!open);
          setLimit(SETTLED_FIRST);
        }}
        className="mx-0.5 flex h-8 w-[calc(100%-0.25rem)] cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-sidebar-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset disabled:cursor-default"
      >
        <span className="min-w-0 flex-1 truncate">Settled</span>
        <span className="font-normal tabular-nums">{p.chats.length}</span>
        <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")} />
      </button>
      <ul className="flex flex-col gap-px">
        {shown.map(p.row)}
        {more > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setLimit(limit + SETTLED_MORE)}
              className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
              Show {Math.min(more, SETTLED_MORE)} more
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function Choice({ id, label, icon }: { id: string; label: string; icon?: ReactNode }) {
  return (
    <Menu.RadioItem value={id} className={menuItem}>
      {icon}
      <span className="flex-1">{label}</span>
      <Menu.RadioItemIndicator render={<CheckIcon className="size-4" />} />
    </Menu.RadioItem>
  );
}

/** The browser's history, where it says whether there is anywhere to go (Chromium does). */
interface NavigationLike extends EventTarget {
  canGoBack: boolean;
  canGoForward: boolean;
}
function HistoryButtons() {
  const nav = (window as { navigation?: NavigationLike }).navigation;
  const [can, setCan] = useState({ back: nav?.canGoBack ?? true, forward: nav?.canGoForward ?? true });
  useEffect(() => {
    if (!nav) return;
    const read = () => setCan({ back: nav.canGoBack, forward: nav.canGoForward });
    nav.addEventListener("currententrychange", read);
    return () => nav.removeEventListener("currententrychange", read);
  }, [nav]);
  return (
    <span className="relative z-10 ml-1 hidden items-center md:flex">
      <Button variant="media-navigation" size="icon-sm" className="relative top-auto translate-y-0" aria-label="Go back" title="Go back" disabled={!can.back} onClick={() => history.back()}>
        <ArrowLeftIcon className="size-3.5" />
      </Button>
      <Button variant="media-navigation" size="icon-sm" className="relative top-auto translate-y-0" aria-label="Go forward" title="Go forward" disabled={!can.forward} onClick={() => history.forward()}>
        <ArrowRightIcon className="size-3.5" />
      </Button>
    </span>
  );
}

const cardSurface =
  "group/row relative w-full overflow-hidden rounded-md text-left outline-none select-none light:ring-sidebar-border/70 light:ring-inset";

function Working() {
  return (
    <span className="inline-flex items-center gap-1 font-medium text-info-foreground">
      <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
      Working
    </span>
  );
}

/** T3's three-line thread card: what it ran on, the title, and where that runs. */
function Card(p: { title: ReactNode; model: Model | undefined; models: Model[]; modelName?: string | null; browser?: boolean; status: ReactNode; controls?: ReactNode }) {
  return (
    <div className="relative h-[4.875rem] px-(--sidebar-row-content-inset) py-2">
      <div className="flex h-5 min-w-0 items-center gap-1.5">
        <ModelTile model={p.model} models={p.models} />
        <span className="min-w-0 flex-1 truncate text-xs text-secondary-label">
          {p.model?.label ?? p.modelName ?? "New chat"}
        </span>
        <span
          className={cn(
            "shrink-0 text-xs text-secondary-label tabular-nums",
            p.controls !== undefined && "group-focus-within/row:hidden group-hover/row:hidden",
          )}
        >
          {p.status}
        </span>
        {p.controls}
      </div>
      <div className="mt-1 flex h-5 min-w-0 items-center text-sm font-medium text-sidebar-foreground">{p.title}</div>
      <div className="mt-0.5 flex h-4 min-w-0 items-center gap-1.5 text-xs text-secondary-label">
        {p.model && (
          <>
            <PlaceIcon model={p.model} />
            <span className="min-w-0 flex-1 truncate">{p.model.hint}</span>
            {p.browser && <GlobeIcon role="img" aria-label="Browser agent" className="size-3.5 shrink-0 text-icon-muted" />}
            <ModelIcon model={p.model} />
          </>
        )}
      </div>
    </div>
  );
}

function Row(p: {
  chat: Chat;
  models: Model[];
  active: boolean;
  busy: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onSettle: () => void;
  onUnsettle: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const name = p.chat.title?.trim() || "Untitled chat";
  const settled = settledAt(p.chat);
  const model = p.models.find((m) => m.id === p.chat.model);

  useEffect(() => {
    if (renaming) input.current?.select();
  }, [renaming]);

  const commit = () => {
    const next = input.current?.value.trim();
    setRenaming(false);
    if (next && next !== name) p.onRename(next);
  };

  const title = renaming ? (
    <input
      ref={input}
      defaultValue={name}
      aria-label="Chat title"
      maxLength={200}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
        if (e.key === "Escape") setRenaming(false);
      }}
      className="relative z-10 min-w-0 flex-1 rounded-sm bg-transparent text-sm outline-none ring-1 ring-ring ring-inset"
    />
  ) : (
    <button
      type="button"
      aria-current={p.active ? "page" : undefined}
      onClick={p.onOpen}
      onDoubleClick={() => setRenaming(true)}
      title={name}
      // the whole row is the target
      className={cn(
        "min-w-0 flex-1 cursor-pointer truncate text-start text-sm font-medium outline-none before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring focus-visible:before:ring-inset",
        // chats you are not in step back, as read threads do in T3
        !p.active && "font-normal group-hover/row:text-sidebar-foreground focus-visible:text-sidebar-foreground",
        !p.active && (settled ? "text-secondary-label" : "text-sidebar-foreground/75"),
      )}
      dir="auto"
    >
      {name}
    </button>
  );

  const surface = cn(cardSurface, p.active ? "bg-sidebar-row-active light:ring-1" : "hover:bg-sidebar-row-hover");

  if (settled)
    return (
      <li className="[contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]">
        <div className={cn(surface, "flex h-9 items-center gap-2.5 px-2.5")}>
          <ModelTile
            model={model}
            models={p.models}
            className="opacity-40 grayscale transition-opacity group-focus-within/row:opacity-100 group-focus-within/row:grayscale-0 group-hover/row:opacity-100 group-hover/row:grayscale-0"
          />
          {title}
          <span className="relative flex h-6 min-w-8 shrink-0 items-center justify-end text-xs text-secondary-label tabular-nums">
            <span className="transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0">{ago(settled)}</span>
            <button
              type="button"
              aria-label={`Un-settle ${name}`}
              title="Un-settle"
              onClick={p.onUnsettle}
              className="absolute inset-y-0 right-0 z-10 -mr-1 inline-flex cursor-pointer items-center rounded-md px-1.5 text-muted-foreground opacity-0 outline-none transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <Undo2Icon className="mb-px size-3.5" />
            </button>
          </span>
        </div>
      </li>
    );

  return (
    <li className="py-0.5 [contain-intrinsic-size:auto_5.125rem] [content-visibility:auto]">
      <div className={surface}>
        <Card
          model={model}
          modelName={p.chat.model}
          browser={agentOf(p.chat) === "browser"}
          models={p.models}
          status={p.busy ? <Working /> : ago(p.chat.updated_at)}
          title={title}
          controls={
            <span className="relative z-10 hidden items-center gap-0.5 group-focus-within/row:flex group-hover/row:flex">
              <Button variant="ghost-muted" size="icon-micro" aria-label={`Rename ${name}`} title="Rename" onClick={() => setRenaming(true)}>
                <PencilIcon />
              </Button>
              {/* a chat that is still working isn't done */}
              {!p.busy && (
                <button
                  type="button"
                  aria-label={`Settle ${name}`}
                  title="Settle"
                  onClick={p.onSettle}
                  className="-mr-1 inline-flex h-5 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <CheckIcon className="size-3.5" />
                  Settle
                </button>
              )}
            </span>
          }
        />
      </div>
    </li>
  );
}
