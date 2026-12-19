import { LoaderCircleIcon } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";
import { accounts, signIn } from "~/lib/account";

/** Lets nobody in before it is known whose chats these are. */
export function Account({ children }: { children: ReactNode }) {
  const { status } = useSyncExternalStore(accounts.subscribe, accounts.get);
  if (status === "loading") return null;
  if (status === "waiting")
    return (
      <Centered>
        <LoaderCircleIcon aria-hidden className="size-5 animate-spin text-muted-foreground" />
        <p role="status" className="text-sm text-muted-foreground">
          Waiting for Eve Chat's agent to start…
        </p>
      </Centered>
    );
  if (status === "out")
    return (
      <Centered>
        <h1 className="text-lg font-semibold tracking-tight">Eve Chat</h1>
        <p className="text-sm text-muted-foreground">Sign in with your LLM gateway account to see your chats, files and workbooks.</p>
        <Button autoFocus onClick={signIn}>
          Sign in
        </Button>
      </Centered>
    );
  return (
    <>
      <div className="contents" inert={status === "ended"}>
        {children}
      </div>
      {status === "ended" && (
        <div role="alertdialog" aria-label="Your sign-in has ended" className="fixed inset-0 z-100 bg-background/80 backdrop-blur-sm">
          <Centered>
            <h1 className="text-lg font-semibold tracking-tight">Your sign-in has ended</h1>
            <p className="text-sm text-muted-foreground">Sign in again in a new tab. This page stays as it is and goes on after that.</p>
            <Button autoFocus onClick={signIn}>
              Sign in
            </Button>
          </Centered>
        </div>
      )}
    </>
  );
}

const Centered = ({ children }: { children: ReactNode }) => (
  <main className="mx-auto flex h-svh max-w-80 flex-col items-center justify-center gap-4 px-4 text-center">{children}</main>
);
