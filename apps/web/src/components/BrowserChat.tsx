import { Menu } from "@base-ui/react/menu";
import { CheckIcon, ChevronDownIcon, LockIcon, LockOpenIcon } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { extension } from "~/browser/bridge";
import type { Access } from "~/browser/gate";
import { sessionFor } from "~/browser/session";
import { type AgentPaneProps, ChatView } from "~/components/Chat";
import { Button } from "~/components/ui/button";
import { menuItem, menuPopup } from "~/components/ui/menu";
import { mine } from "~/lib/account";
import { siteOf } from "@eve-chat/workbook/guard";
import type { Servers } from "../../../extension/src/protocol";
import { cn, recall, remember } from "~/lib/utils";

/** A chat with the browser agent: pi's loop runs in this page and works with your own sign-ins. */
export default function BrowserChat(p: AgentPaneProps) {
  const [session] = useState(() => {
    const { chatId, part } = p;
    const joined = chatId && part.after ? { chat: chatId, before: part.before, previous: part.past.findLast((x) => x.kind === "browser")?.session } : undefined;
    return sessionFor(p.sessionId, recall(mine("access")) === "full" ? "full" : "ask", joined);
  });
  useEffect(() => {
    session.models = p.models;
  }, [session, p.models]);
  const view = useSyncExternalStore(session.subscribe, session.view);

  const connected = useSyncExternalStore(extension.subscribe, extension.connected);
  useEffect(() => {
    const check = () => {
      extension.check();
      void session.sync();
    };
    check();
    addEventListener("focus", check);
    return () => removeEventListener("focus", check);
  }, [session]);

  const controls = useMemo(
    () => (
      <AccessPicker
        access={view.access}
        onAccess={(access) => {
          remember(mine("access"), access);
          session.setAccess(access);
        }}
      />
    ),
    [view.access, session],
  );

  return (
    <ChatView
      {...p}
      kind="browser"
      controls={controls}
      blocked={connected === false ? <Missing /> : connected === "old" ? <Old /> : undefined}
      agent={{
        ...view,
        ended: false,
        send: (message) => {
          p.onSession(session.id);
          session.send(message);
        },
        answer: session.answer,
        stop: session.stop,
        waiting: session.waiting,
        enter: session.enter,
        leave: session.leave,
        losesOnClose: () => true,
      }}
    />
  );
}

function Old() {
  return (
    <section className="mx-auto w-full max-w-(--chat-content-max-width) rounded-2xl border border-border bg-card p-4 text-sm" aria-label="Extension update needed">
      <p className="font-medium">The extension has a new version</p>
      <p className="mt-1 text-muted-foreground">
        Update it here, or click the reload icon on its card on your browser's extensions page. Then open this page or the side panel again.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="mt-3"
        onClick={() => {
          extension.update();
          setTimeout(() => location.reload(), 1500);
        }}
      >
        Update
      </Button>
    </section>
  );
}

/** Chrome lets a page talk to an extension only if it was there when the page opened, hence the reload. */
function Missing() {
  return (
    <section className="mx-auto w-full max-w-(--chat-content-max-width) rounded-2xl border border-border bg-card p-4 text-sm" aria-label="Extension needed">
      <p className="font-medium">The browser agent needs its Chrome extension</p>
      <p className="mt-1 text-muted-foreground">It lets the agent work in your Windchill tab with the session you are signed in with. You do this once:</p>
      <ol className="mt-2 list-decimal space-y-1 ps-5 text-foreground/80">
        <li>
          Open <code className="font-mono text-xs">chrome://extensions</code> and turn on Developer mode.
        </li>
        <li>
          Click Load unpacked and choose <code className="font-mono text-xs wrap-anywhere">{__EXTENSION_FOLDER__}</code>
        </li>
        <li>Reload this page.</li>
      </ol>
      <Button size="sm" variant="outline" className="mt-3" onClick={() => location.reload()}>
        Reload
      </Button>
    </section>
  );
}

/** The Windchill you said is yours, and a way to take that back. */
function Windchill() {
  const [mine, setMine] = useState<string[]>([]);
  const ask = (params: { forget?: true }) =>
    void extension.call("windchill_servers", params).then(
      (r) => setMine((JSON.parse(r.text) as Servers).trusted),
      () => {},
    );
  useEffect(() => ask({}), []);
  if (!mine.length) return null;
  return (
    <div className="mt-1 flex items-center gap-2 border-t border-border px-2 pt-2 pb-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 wrap-anywhere">Your Windchill: {mine.map(siteOf).join(", ")}</span>
      <Button size="xs" variant="outline" onClick={() => ask({ forget: true })}>
        Forget
      </Button>
    </div>
  );
}

const ACCESS = [
  { id: "ask", label: "Ask first", hint: "Before it opens, clicks, types or reads another tab", Icon: LockIcon },
  { id: "full", label: "Ask less", hint: "Once for each site, and before it sends something or runs a script", Icon: LockOpenIcon },
] as const;

function AccessPicker(p: { access: Access; onAccess: (access: Access) => void }) {
  const { label, Icon } = ACCESS.find((a) => a.id === p.access)!;
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Access: ${label}`}
        className="relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-(--control-radius) px-2 text-sm font-medium whitespace-nowrap text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-accent"
      >
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        <span className="@max-lg/composer:sr-only">{label}</span>
        <ChevronDownIcon aria-hidden className="-mr-0.5 size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={6} className="z-60">
          <Menu.Popup className={cn(menuPopup, "min-w-72")}>
            <Menu.RadioGroup value={p.access} onValueChange={(id) => p.onAccess(id as Access)}>
              {ACCESS.map(({ id, label, hint, Icon }) => (
                <Menu.RadioItem key={id} value={id} className={cn(menuItem, "py-1.5")} closeOnClick>
                  <Icon aria-hidden className="size-4 text-muted-foreground" />
                  <span className="flex-1">
                    {label}
                    <span className="block text-xs text-muted-foreground">{hint}</span>
                  </span>
                  <span className="flex size-4 items-center justify-center">
                    <Menu.RadioItemIndicator render={<CheckIcon className="size-4" />} />
                  </span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Windchill />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
