// Runs the page in the frame that the development view gives it, with Vite's own module runner. It is a module script
// that has all of the page's modules, so what they do as they load is done before DOMContentLoaded, as in a built view.
import { ModuleRunner, ssrImportMetaKey, type FetchResult, type ModuleRunnerImportMeta, type ModuleRunnerTransportHandlers } from "vite/module-runner";
import { moduleUrl, type ViewModule, type ViewStart, type ViewUpdate } from "./view.protocol.js";

const data = document.getElementById("holon-view")!;
const start: ViewStart = JSON.parse(data.textContent!);
data.remove();
const modules = new Map(start.modules.map(module => [module.url, module]));
const { port1: view, port2 } = new MessageChannel();
parent.postMessage("holon-view", "*", [port2]);

// What Vite makes a page's modules import from /@vite/client.
const styles = new Map<string, HTMLStyleElement>();
const client = {
  updateStyle(id: string, css: string) {
    const style = styles.get(id) ?? document.head.appendChild(document.createElement("style"));
    styles.set(id, style);
    style.textContent = css;
  },
  removeStyle(id: string) {
    styles.get(id)?.remove();
    styles.delete(id);
  },
  injectQuery: (url: string) => url,
  createHotContext() {},
};

const running = new Map<string, ViewModule>();
const fetchModule = (requested: string, importer: string | undefined, cached: boolean): FetchResult => {
  const url = importer === undefined ? requested : moduleUrl(requested, start.base);
  const module = modules.get(url);
  if (!module) return { externalize: requested, type: "network" };
  const last = running.get(url);
  if (cached && last === module) return { cache: true };
  running.set(url, module);
  return { ...module, invalidate: last !== undefined && last !== module };
};

let receive: ModuleRunnerTransportHandlers["onMessage"];
const runner = new ModuleRunner({
  sourcemapInterceptor: false,
  createImportMeta: () => ({ url: document.baseURI }) as ModuleRunnerImportMeta,
  transport: {
    connect({ onMessage }) { receive = onMessage; },
    send(payload) { view.postMessage(payload); },
    async invoke(payload) {
      const { name, data: [url, importer, options] } = (payload as { data: { name: string; data: [string, string?, { cached?: boolean }?] } }).data;
      return { result: name === "fetchModule" ? fetchModule(url, importer, options?.cached ?? false) : [] };
    },
  },
}, {
  async runInlinedModule(context, code) {
    const own = context[ssrImportMetaKey];
    let env: ModuleRunnerImportMeta["env"];
    // Vite makes a browser's module set both of these as it starts. The runner has already made hot, and the base that
    // the web page is served at is not the built view's.
    const meta = Object.create(own, {
      hot: { get: () => own.hot, set() {} },
      env: { get: () => env, set(value) { env = { ...value, BASE_URL: "./" }; } },
    });
    // A host's policy allows inline scripts, and neither eval nor scripts from a blob or the network.
    // https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#security-implications
    const script = document.createElement("script");
    script.textContent = `self.__holon_module = async function (${Object.keys(context)}) {"use strict";${code}\n}`;
    document.head.append(script);
    script.remove();
    const { __holon_module: run } = self as unknown as { __holon_module: (...values: unknown[]) => Promise<void> };
    await run(...Object.values({ ...context, [ssrImportMetaKey]: meta }));
  },
  runExternalModule: async url => (url.endsWith("/@vite/client") ? client : import(/* @vite-ignore */ url)),
});

view.onmessage = ({ data: { modules: changed, payloads } }: MessageEvent<ViewUpdate>) => {
  for (const module of changed) modules.set(module.url, { ...modules.get(module.url)!, ...module });
  for (const payload of payloads) void receive(payload);
};

try {
  for (const entry of start.entries) await runner.import(entry);
} catch (error) {
  // Vite sends the fix as an update to modules that this page never ran, so the view has to start it over.
  view.postMessage("failed");
  throw error;
}
