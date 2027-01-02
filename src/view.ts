// The page server's side of the MCP Apps view: what the development view asks for through its host, answered from a Vite
// environment that has the modules of the built view.
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { build, createServerHotChannel, DevEnvironment, isCSSRequest, type HotPayload, type Plugin, type ResolvedConfig, type Rolldown, type ViteDevServer } from "vite";
import { inlineScript, moduleUrl, type ViewModule, type ViewPage, type ViewUpdate } from "./view.protocol.js";

// Loads a file as the module that Vite makes for an import with ?inline, whose default export is a data URL.
const loadInlined = (environment: DevEnvironment, id: string) => environment.pluginContainer.load(`${id}${id.includes("?") ? "&" : "?"}inline`) as Promise<{ code: string }>;

// What Vite writes before the URL of a file in a stylesheet, in a module that has new URL("…", import.meta.url), and in the document.
const inStyle = String.raw`url\(\\?["']?`;
const inModule = String.raw`new URL\("`;
const inDocument = String.raw`${inStyle}|[\w-]="(?:[^"]*\s)?`;

// Puts the files that a text names by their URL on Vite's server into the text, as a build of the view does.
async function inlineFiles(environment: DevEnvironment, text: string, before: string, found: (file: string) => void): Promise<string> {
  const { root, base } = environment.getTopLevelConfig();
  const prefix = base.replace(/[^\w/]/g, String.raw`\$&`);
  const urls = new RegExp(String.raw`${prefix}(?<=(?:${before})${prefix})[^\s"'()\\#]+(?=["')\s\\])`, "g");
  const inlined = new Map<string, string>();
  for (const url of new Set(text.match(urls))) {
    const path = decodeURI(moduleUrl(url, base)).replace(/\?.*/, "");
    const file = path.startsWith("/@fs/") ? path.slice("/@fs".length) : `${root}${path}`;
    if (!existsSync(file)) continue;
    found(file);
    const { code } = await loadInlined(environment, `${file}?url`);
    inlined.set(url, JSON.parse(code.replace("export default ", "")));
  }
  return text.replace(urls, url => inlined.get(url) ?? url);
}

let frame: Promise<string> | undefined;

// Wakes the views that wait for a change.
const changes = new EventEmitter().setMaxListeners(0);
// Shorter than the 25 seconds for which a platform lets an answer wait.
const longestWait = 20_000;
// A view that missed more of Vite's updates than this starts over.
const mostPayloads = 100;

function htmlEntry(config: ResolvedConfig): string {
  const configured = config.environments.mcp?.build.rolldownOptions.input ?? config.build.rolldownOptions.input;
  if (typeof configured !== "string") return "index.html";
  const input = resolve(config.root, configured);
  const rel = relative(config.root, input);
  const entry = rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : relative(realpathSync(config.root), realpathSync(input));
  return entry.replaceAll("\\", "/");
}

/** The Vite environment that the view's modules come from. It keeps what each revision of the page changed, and starts anew when Vite restarts. */
export class ViewEnvironment extends DevEnvironment {
  readonly inlineScripts: string[] = [];
  readonly #boot = randomUUID();
  readonly #entry: string;
  // The files that make the document.
  readonly #sources = new Set<string>();
  #server: ViteDevServer | undefined;
  #started = false;
  #work: Promise<void> | undefined;
  #revision = 0;
  // A page of an older revision than this has to start over: its document changed, or what Vite said to it is forgotten.
  #start = 0;
  #page: ViewPage | undefined;
  // Each module with Vite's timestamp of its last update, and the revisions that changed its code and that updated it.
  #modules = new Map<string, { module: ViewModule; timestamp: number; written: number; updated: number }>();
  #payloads: { payload: HotPayload; revision: number }[] = [];
  #pending: HotPayload[] = [];
  #error: string | undefined;

  constructor(name: string, config: ResolvedConfig) {
    const channel = createServerHotChannel();
    super(name, config, { hot: true, transport: channel });
    channel.api!.outsideEmitter.on("send", (payload: HotPayload) => this.#take(payload));
    this.send = payload => {
      // Vite's own calls would let a view read any file of the project.
      if (payload.type === "custom" && payload.event !== "vite:invoke") channel.api!.innerEmitter.emit(payload.event, payload.data, { send: (reply: HotPayload) => this.#take(reply) });
    };
    this.#entry = htmlEntry(config);
    this.#sources.add(join(config.root, this.#entry));
  }

  /** Hands Vite a message that the page sent on its hot channel. */
  readonly send: (payload: HotPayload) => void;

  override async listen(server: ViteDevServer): Promise<void> {
    this.#server = server;
    // Views that asked before, here or in the environment that this one replaces, have to ask again.
    changes.emit("change");
  }

  /** What changed since the update that a view names, once there is something. */
  async view(at: string): Promise<ViewUpdate> {
    if (this.#server && !this.#started) this.#schedule();
    const [boot, revision] = at.split(".");
    const seen = boot === this.#boot ? Number(revision) : 0;
    if (seen >= this.#revision) await once(changes, "change", { signal: AbortSignal.timeout(longestWait) }).catch(() => {});
    const restarts = seen < this.#start;
    return {
      at: `${this.#boot}.${this.#revision}`,
      page: restarts ? this.#page : undefined,
      modules: [...this.#modules.values()].filter(({ updated }) => updated > seen).map(({ module, written }) => (written > seen ? module : { url: module.url })),
      payloads: restarts ? [] : this.#payloads.filter(({ revision }) => revision > seen).map(({ payload }) => payload),
      error: this.#error,
    };
  }

  /** Takes note of a changed file. Vite updates the modules made from it by itself, unless they never loaded. */
  notice(file: string): void {
    if (this.#sources.has(file)) {
      this.moduleGraph.invalidateAll();
      this.#take({ type: "full-reload" });
    } else if (this.#error !== undefined) this.#schedule();
  }

  #take(payload: HotPayload) {
    if (this.#work) { this.#pending.push(payload); this.#schedule(); }
  }

  #schedule() {
    this.#work = (this.#work ?? Promise.resolve()).then(() => this.#refresh());
  }

  // Makes a revision of what the source is now. One that does not load keeps the page and what Vite said until one does.
  async #refresh() {
    const payloads = this.#pending.splice(0);
    const revision = this.#revision + 1;
    try {
      if (!this.#started) {
        if (this.depsOptimizer?.initState === "initializing") this.depsOptimizer.initState = "idle";
        await super.listen(this.#server!);
        this.#started = true;
      }
      const page = !this.#page || payloads.some(({ type }) => type === "full-reload") ? await this.#read() : this.#page;
      const modules = await this.#load(page, revision);
      if (page !== this.#page) {
        this.#start = revision;
        this.#payloads = [];
      } else if (payloads.length) {
        this.#payloads.push(...payloads.map(payload => ({ payload, revision })));
        const forgotten = this.#payloads.splice(0, Math.max(0, this.#payloads.length - mostPayloads)).at(-1);
        this.#start = forgotten?.revision ?? this.#start;
      } else if (this.#error === undefined) return;
      this.#page = page;
      this.#modules = modules;
      this.#error = undefined;
    } catch (error) {
      this.#pending.unshift(...payloads);
      const { code, message, loc, frame } = error as Rolldown.RollupError;
      // Vite has bundled a dependency again or restarts, and says so next.
      if (code === "ERR_OUTDATED_OPTIMIZED_DEP" || code === "ERR_CLOSED_SERVER") return;
      const report = stripVTControlCharacters([message, loc && `${loc.file}:${loc.line}:${loc.column}`, frame].filter(Boolean).join("\n\n"));
      if (report === this.#error) return;
      this.#error = report;
      this.logger.error(report, { timestamp: true, error: error as Error });
    }
    this.#revision = revision;
    changes.emit("change");
  }

  // Reads the document as Vite serves it, and takes out what the view runs through the module runner.
  async #read(): Promise<ViewPage> {
    const { root, base, publicDir } = this.getTopLevelConfig();
    const domino: { createDocument(html: string): Document } = createRequire(import.meta.url)("@mixmark-io/domino");
    const entryUrl = `/${this.#entry}`;
    const document = domino.createDocument(await this.#server!.transformIndexHtml(entryUrl, readFileSync(join(root, this.#entry), "utf8"), entryUrl));
    const styles: string[] = [];
    const scripts: string[] = [];
    this.inlineScripts.length = 0;
    const entryBase = `http://holon.invalid${base}${this.#entry}`;
    const resolveAsset = (url: string) => {
      const resolved = new URL(url, entryBase);
      return resolved.origin === "http://holon.invalid" && resolved.pathname.startsWith(base) ? `${resolved.pathname}${resolved.search}` : null;
    };
    for (const element of document.querySelectorAll('script[type="module"], link[rel="stylesheet"]')) {
      const isScript = element.tagName === "SCRIPT";
      const url = element.getAttribute(isScript ? "src" : "href");
      const full = url === null ? null : resolveAsset(url);
      if (url !== null && full === null) continue;
      if (full !== null && publicDir && existsSync(join(publicDir, full.slice(base.length).replace(/\?.*/, "")))) continue;
      // Vite's client, whose place the view takes, starts by setting the values that vite.config defines.
      const entry = full === null ? `/@holon-view/${this.inlineScripts.push(element.textContent!) - 1}.js` : full === `${base}@vite/client` ? "/@vite/env" : moduleUrl(full, base);
      (isScript ? scripts : styles).push(entry);
      element.remove();
    }
    if (this.#entry !== "index.html") {
      for (const element of document.querySelectorAll("[src], [poster], [srcset]")) {
        for (const attr of ["src", "poster"]) {
          const val = element.getAttribute(attr);
          const full = val && resolveAsset(val);
          if (full) element.setAttribute(attr, full);
        }
        const srcset = element.getAttribute("srcset");
        if (srcset) element.setAttribute("srcset", srcset.replace(/(^|,\s*)(data:[^\s,]*,[^\s,]*|[^\s,]+)(\s+[^,]*)?/g, (_, sep, url, desc = "") => `${sep}${resolveAsset(url) ?? url}${desc}`));
      }
    }
    const script = document.createElement("script");
    script.setAttribute("type", "module");
    frame ??= build({ configFile: false, envDir: false, logLevel: "warn", build: { write: false, minify: true, lib: { entry: join(import.meta.dirname, "view.frame.js"), formats: ["es"] } } })
      .then(built => (built as [Rolldown.RolldownOutput])[0].output[0].code);
    script.textContent = inlineScript(await frame);
    document.head.appendChild(script);
    const html = await inlineFiles(this, `<!doctype html>${document.documentElement.outerHTML}`, inDocument, file => this.#sources.add(file));
    return { html, entries: [...styles, ...scripts], base };
  }

  // Loads each module that the page leads to. One that Vite updated has to run again though its code may be the same,
  // because what it imports is not.
  async #load({ entries, base }: ViewPage, revision: number) {
    const modules: typeof this.#modules = new Map();
    const visited = new Set<string>();
    const visit = async (url: string): Promise<void> => {
      if (visited.has(url) || !url.startsWith("/") || url === "/@vite/client") return;
      visited.add(url);
      const fetched = await this.fetchModule(url);
      if (!("code" in fetched)) return;
      const { id, file, code } = fetched;
      const { transformResult, lastHMRTimestamp: timestamp = 0 } = this.moduleGraph.getModuleById(id) ?? {};
      if (!transformResult) {
        // The module changed while Vite transformed it.
        visited.delete(url);
        return visit(url);
      }
      const last = this.#modules.get(url);
      const written = last?.module.code === code ? last.written : revision;
      const updated = last?.timestamp === timestamp ? Math.max(last.updated, written) : revision;
      modules.set(url, { module: { url, id, file, code }, timestamp, written, updated });
      await Promise.all([...transformResult.deps ?? [], ...transformResult.dynamicDeps ?? []].map(dep => visit(moduleUrl(dep, base))));
    };
    await Promise.all(entries.map(visit));
    return modules;
  }
}

/** Makes the view's modules load in a ViewEnvironment, with what a build of the view puts into them. */
export const view: Plugin = {
  name: "holon:view",
  enforce: "post",
  applyToEnvironment: ({ name }) => name === "mcp",
  config: ({ optimizeDeps }) => ({
    environments: {
      mcp: {
        dev: { moduleRunnerTransform: true, createEnvironment: (name, config) => new ViewEnvironment(name, config) },
        optimizeDeps,
      },
    },
  }),
  resolveId: {
    order: "pre",
    async handler(id, importer) {
      if (id.startsWith("/@holon-view/")) return `\0${id}`;
      // A plugin that puts a script into the document names what it imports as a browser would.
      return importer?.startsWith("\0/@holon-view/") ? this.resolve(moduleUrl(id, this.environment.getTopLevelConfig().base), importer) : null;
    },
  },
  load: {
    order: "pre",
    handler(id) {
      const environment = this.environment as ViewEnvironment;
      const [, script] = /^\0\/@holon-view\/(\d+)/.exec(id) ?? [];
      if (script !== undefined) return environment.inlineScripts[Number(script)];
      const [path, query = ""] = id.split("?") as [string, string?];
      const isUrl = environment.getTopLevelConfig().assetsInclude(path) || /(^|&)url\b/.test(query);
      return isUrl && !/(^|&)(raw|inline|worker|sharedworker)\b/.test(query) ? loadInlined(environment, id) : null;
    },
  },
  transform: { order: "post", handler(code, id) { return inlineFiles(this.environment as ViewEnvironment, code, isCSSRequest(id) ? inStyle : inModule, file => this.addWatchFile(file)); } },
  hotUpdate({ file }) { (this.environment as ViewEnvironment).notice(file); },
};
