import type { Request, Response } from "./protocol";
import { run } from "./tools";

// The toolbar icon opens Eve Chat beside the page.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// The browser agent itself runs in the Eve Chat page. This worker only does what a web page can't:
// read and act on other tabs. The manifest says which page may connect.
chrome.runtime.onConnectExternal.addListener((port) => {
  // in the side panel Eve Chat is no tab, and its address names the window it sits in
  const panel = Number(new URL(port.sender?.url ?? "http://x").searchParams.get("panel")) || undefined;
  const tab = port.sender?.tab?.id;
  if (!panel && !tab) return port.disconnect();
  const home = { tab, panel };
  const post = (message: Response) => {
    try {
      port.postMessage(message);
    } catch {} // the chat was closed meanwhile
  };
  // a page you go back from sleeps and its line ends; Chrome lists that as an error unless it is read
  port.onDisconnect.addListener(() => void chrome.runtime.lastError);
  post({ hello: chrome.runtime.getManifest().version });
  port.onMessage.addListener((request: Request) => {
    if (typeof request !== "object" || request === null) return;
    if ("ping" in request) return;
    if ("update" in request) return chrome.runtime.reload();
    const { id, tool, params } = request;
    run(tool, params ?? {}, home).then(
      (reply) => post({ id, reply }),
      (error: unknown) => post({ id, error: error instanceof Error ? error.message : String(error) }),
    );
  });
});
