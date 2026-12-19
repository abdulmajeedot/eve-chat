import { cn } from "~/lib/utils";

export function Skeleton() {
  return (
    <div role="status" aria-label="Loading the chat" className="animate-skeleton space-y-3">
      <div className="ml-auto h-11 w-2/5 rounded-2xl bg-foreground/6" />
      {["w-11/12", "w-4/5", "w-3/5"].map((w) => (
        <div key={w} className={cn("h-3.5 rounded bg-foreground/6", w)} />
      ))}
    </div>
  );
}
