// The document that a host shows as the app's view while its page is developed. It is the host's one view for as long as
// the host shows it, and runs the page in a frame that it can start over, relaying what the two say to each other.
// https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#lifecycle
import type { ViewModule, ViewPage, ViewStart, ViewUpdate } from "./view.protocol.js";

/** A JSON-RPC message (https://www.jsonrpc.org/specification). */
interface Message {
  id?: string | number;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
}

const host = window.parent;
const overlay = document.querySelector("pre")!;
const toHost = (message: Message) => host.postMessage({ ...message, jsonrpc: "2.0" }, "*");
const toPage = (message: Message) => frame?.contentWindow?.postMessage({ ...message, jsonrpc: "2.0" }, "*");

// The view's own requests to the host are those of run 0. Each start of the page counts its requests from the same
// number, so to the host a request's id is the run beside the id it has in the run.
let run = 0;
const idOf = (id: unknown, of = run) => JSON.stringify([of, id]);
let asked = 0;
// What takes the host's reply to each of the view's own requests, until it has come.
const replies = new Map<unknown, (reply: Message) => void>();
const ask = (method: string, params: object) => new Promise<any>((resolve, reject) => {
  const own = asked++;
  replies.set(own, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
  toHost({ id: idOf(own, 0), method, params });
});
const read = (query: string) => ask("resources/read", { uri: `ui://page?${query}` });

// The host greets a view once and says once what call opened it, and each start of the page needs to hear it.
let greeting: { hostContext?: { theme?: string } } = {};
const opening = new Map<string, Message>();
const isOpening = (method: string) => /^ui\/notifications\/tool-(input|result|cancelled)$/.test(method);
// What the page has yet to hear, until it says that it is ready to.
let waiting: Message[] | undefined = [];
// The host's requests that the page has yet to answer.
const unanswered = new Set<string | number>();
const deliver = (message: Message) => {
  if (message.id !== undefined) unanswered.add(message.id);
  toPage(message);
};
let hasTools = false;
let hadTools = false;
let size: { width?: number; height?: number } = {};

function fromHost(message: Message) {
  const { id, method, params } = message;
  if (method === undefined) {
    const [of, own] = JSON.parse(String(id));
    if (of === 0) {
      const reply = replies.get(own);
      replies.delete(own);
      if (typeof reply === "function") reply(message);
    } else if (of === run) toPage({ ...message, id: own });
    return;
  }
  if (id !== undefined) {
    if (method === "tools/list" && (waiting || !hasTools)) return toHost({ id, result: { tools: [] } });
    if (waiting && (method === "ping" || method === "ui/resource-teardown")) return toHost({ id, result: {} });
  }
  if (isOpening(method)) opening.set(method, message);
  if (method === "ui/notifications/host-context-changed") greet({ ...greeting, hostContext: { ...greeting.hostContext, ...params } });
  if (waiting) waiting.push(message);
  else deliver(message);
}

function fromPage(message: Message) {
  const { id, method, params } = message;
  if (method === undefined) return void (unanswered.delete(id!) && toHost(message));
  if (method === "ui/initialize") {
    hadTools = hasTools;
    hasTools = params.appCapabilities.tools !== undefined;
    return toPage({ id, result: greeting });
  }
  if (method === "ui/notifications/initialized") {
    waiting?.forEach(deliver);
    waiting = undefined;
    if (hadTools || hasTools) toHost({ method: "notifications/tools/list_changed" });
    return;
  }
  if (method === "ui/notifications/size-changed") {
    size = params;
    if (!overlay.hidden) return;
  }
  if (method === "notifications/cancelled") return toHost({ ...message, params: { ...params, requestId: idOf(params.requestId) } });
  toHost(id === undefined ? message : { ...message, id: idOf(id) });
}

function greet(next: typeof greeting) {
  greeting = next;
  // A frame whose color scheme differs from its document's is opaque. https://drafts.csswg.org/css-color-adjust/#color-scheme-effect
  document.documentElement.style.colorScheme = greeting.hostContext?.theme ?? "";
}

let page: ViewPage | undefined;
const modules = new Map<string, ViewModule>();
let frame: HTMLIFrameElement | undefined;
let updates: Promise<MessagePort>;
let announce: ((port: MessagePort) => void) | undefined;
let failed = false;
let updated = false;

function start({ html, ...rest }: ViewPage) {
  for (const id of unanswered) toHost({ id, error: { code: -32603, message: "The page started over" } });
  unanswered.clear();
  waiting ??= [...opening.values()];
  run++;
  failed = updated = false;
  updates = new Promise(resolve => { announce = resolve; });
  const next = document.createElement("iframe");
  // Passes on the permissions that the host gave the view. https://www.w3.org/TR/permissions-policy/#iframe-allow-attribute
  next.allow = "camera *; clipboard-write *; geolocation *; microphone *";
  next.srcdoc = `${html}<script type="application/json" id="holon-view">${JSON.stringify({ ...rest, modules: [...modules.values()] } satisfies ViewStart).replaceAll("<", "\\u003c")}</script>`;
  frame?.remove();
  frame = document.body.appendChild(next);
}

// The page's frame hands over a port as it starts, which also tells the view of a page that reloaded itself.
function connect(port: MessagePort) {
  if (!announce) return start(page!);
  port.onmessage = ({ data }) => {
    if (data !== "failed") void read(`send=${encodeURIComponent(JSON.stringify(data))}`).catch(console.error);
    else if (updated) start(page!);
    else failed = true;
  };
  announce(port);
  announce = undefined;
}

function show(error = "") {
  if (error === overlay.textContent) return;
  overlay.textContent = error;
  overlay.hidden = error === "";
  toHost({ method: "ui/notifications/size-changed", params: overlay.hidden ? size : { ...size, height: Math.max(size.height ?? 0, 240) } });
}

function update(next: ViewUpdate) {
  for (const module of next.modules) modules.set(module.url, { ...modules.get(module.url)!, ...module });
  page = next.page ?? page;
  if (next.page || (failed && next.modules.length)) start(page!);
  else if (next.payloads.length) {
    updated = true;
    void updates.then(port => port.postMessage(next));
  }
  show(next.error);
}

window.addEventListener("message", ({ source, data, ports }) => {
  if (source === host) fromHost(data);
  else if (source === frame?.contentWindow) data === "holon-view" ? connect(ports[0]!) : fromPage(data);
});

greet(await ask("ui/initialize", {
  protocolVersion: "2026-01-26",
  appInfo: { name: "holon-ui-dev", version: "1" },
  // The page has yet to load, so the view declares what any page may.
  appCapabilities: { tools: { listChanged: true }, availableDisplayModes: ["inline", "fullscreen", "pip"] },
}));
toHost({ method: "ui/notifications/initialized" });
for (let at = "", wait = 250; ;) {
  try {
    const { contents: [{ text }] } = await read(`at=${at}`);
    const next: ViewUpdate = JSON.parse(text);
    at = next.at;
    wait = 250;
    update(next);
  } catch (error) {
    // The server is starting, or gone: what the view shows stays until it is back.
    if (!page) show(String(error));
    await new Promise(resolve => setTimeout(resolve, wait));
    wait = Math.min(wait * 2, 4000);
  }
}
