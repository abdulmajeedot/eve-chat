import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";

/** Takes the composer's place where nothing can be sent. */
export function Ended(p: { children: ReactNode; action: string; onAction: () => void; onNew?: () => void }) {
  return (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-3 rounded-2xl border border-border p-3 text-sm text-muted-foreground">
      <p className="min-w-0 flex-1 wrap-anywhere">{p.children}</p>
      {p.onNew && (
        <Button size="sm" variant="ghost" onClick={p.onNew}>
          New chat
        </Button>
      )}
      <Button size="sm" variant="outline" onClick={p.onAction}>
        {p.action}
      </Button>
    </div>
  );
}

export function NotOpened(p: { message: string; onRetry: () => void; onNew: () => void }) {
  return (
    <div role="alert" className="flex-1 chat-lane pt-6">
      <Ended action="Try again" onAction={p.onRetry} onNew={p.onNew}>
        This chat couldn't be opened. {p.message}
      </Ended>
    </div>
  );
}
