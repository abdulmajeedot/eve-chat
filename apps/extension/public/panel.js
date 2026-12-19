// The side panel is Eve Chat itself. The number tells the agent which window it sits in.
// Where it may be: this machine, or the server that serves it on the network (SERVER_HOST in
// workbook/shared/hosts.ts, and the manifest's externally_connectable). It opens at the address of the
// tab you're on, if that is one of these, else at the first one that answers. To use a server on the
// network, put "https://<server-host>" first, so the side apps it opens are on that address too.
const HOMES = ["https://127.0.0.1", "https://localhost", "http://127.0.0.1", "http://localhost"];

const up = (home) =>
  fetch(home, { cache: "no-store", signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? home : undefined), () => undefined);

async function preferred() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const origin = URL.canParse(tab?.url ?? "") ? new URL(tab.url).origin : "";
  return [...new Set([origin, ...HOMES].filter((home) => HOMES.includes(home)))];
}

async function open() {
  let home;
  for (const at of await preferred()) if ((home = await up(at))) break;
  document.getElementById("off").hidden = Boolean(home);
  if (!home) return setTimeout(open, 2000);
  await chrome.storage.local.remove("home").catch(() => {}); // an earlier version kept the last one here
  const { id } = await chrome.windows.getCurrent();
  const frame = document.createElement("iframe");
  frame.title = "Eve Chat";
  frame.allow = "clipboard-write";
  frame.src = `${home}/?panel=${id}`;
  document.body.append(frame);
}
open();
