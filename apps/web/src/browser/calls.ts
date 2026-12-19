/** What a call is about to do, for the row while it runs and for the question before it. */
export function describeCall(name: string, args: Record<string, unknown>, refs: Record<number, string>): string {
  const on = typeof args.ref === "number" ? (refs[args.ref] ?? `element ${args.ref}`) : "";
  const quote = (value: unknown) => `"${String(value ?? "").slice(0, 80)}"`;
  switch (name) {
    case "list_tabs":
      return "List tabs";
    case "open_tab":
      return `Open ${args.url ?? "a tab"}`;
    case "navigate":
      return args.url ? `Go to ${args.url}` : args.action === "back" || args.action === "forward" ? `Go ${args.action}` : "Reload the page";
    case "switch_tab":
      return "Switch tab";
    case "close_tab":
      return "Close a tab";
    case "read_page":
      return "Read page";
    case "click":
      return `Click ${on}`;
    case "type_text":
      return `Type ${quote(args.text)} into ${on}${args.submit ? " and press Enter" : ""}`;
    case "select_option":
      return `Select ${quote(args.value)} in ${on}`;
    case "set_checked":
      return `${args.checked === false ? "Uncheck" : "Check"} ${on}`;
    case "hover":
      return `Hover over ${on}`;
    case "press_key":
      return `Press ${args.key}${on && ` on ${on}`}`;
    case "scroll":
      return on ? `Scroll to ${on}` : `Scroll ${args.direction ?? "down"}`;
    case "wait_for":
      return args.text || args.selector ? `Wait for ${quote(args.text ?? args.selector)}` : "Wait";
    case "screenshot":
      return "Take a screenshot";
    case "update_plan":
      return "Update plan";
    case "load_skill":
    case "eve__skill":
      return `Read the ${args.name} skill`;
    case "windchill_schema":
      return `Look up ${args.domain}${args.entity ? ` ${args.entity}` : ""}`;
    case "windchill_query":
      return `Query ${args.domain} ${args.path}`;
    case "windchill_change":
      return `${args.method} ${args.domain} ${args.path}`;
    case "bash":
      return "Run a command";
    case "run_js":
      return "Run JavaScript in the sandbox";
    case "run_script":
      return "Run a script on the page";
    default: {
      const words = name.replace(/_/g, " ");
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
  }
}
