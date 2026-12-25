#!/usr/bin/env node
// Serves an app's page from its project's own Vite development server on a platform that runs the app far from the
// developer. The page and its HMR WebSocket share HOST:PORT under HOLON_PAGE_BASE, the path browsers load the page at.
// The platform writes the source and then names what changed on the control socket, HOLON_PAGE_SOCKET. There it also asks
// for what the app's MCP Apps view reads from ui://page?<query> through its host.
import { globSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createControl } from "node:http";
import { basename, posix, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { gzip } from "node:zlib";
import { createServer, type Connect, type Plugin } from "vite";
import { view, viewDocument, type ViewEnvironment } from "./view.js";

const { HOST: host, PORT: port, HOLON_PAGE_BASE: base, HOLON_PAGE_SOCKET: socket } = process.env;
if (!host || !port || !base || !socket) throw new Error("holon-ui-dev needs the HOST, PORT, HOLON_PAGE_BASE and HOLON_PAGE_SOCKET that a platform sets; to serve the page yourself, run vite");

// Vite sends its modules in one piece and uncompressed, and a pre-bundled dependency can be a megabyte of text.
const compress: Connect.NextHandleFunction = (request, response, next) => {
  const end = response.end.bind(response) as (...args: unknown[]) => typeof response;
  if (request.method === "GET" && /\bgzip\b/.test(String(request.headers["accept-encoding"]))) {
    response.end = ((...args: unknown[]) => {
      const [body] = args;
      if (response.headersSent || response.hasHeader("Content-Encoding") || !(typeof body === "string" || Buffer.isBuffer(body)) || body.length < 1024) return end(...args);
      gzip(body, (error, compressed) => {
        if (error) return response.destroy(error);
        response.removeHeader("Content-Length");
        response.setHeader("Content-Encoding", "gzip");
        response.appendHeader("Vary", "Accept-Encoding");
        end(compressed);
      });
      return response;
    }) as typeof response.end;
  }
  next();
};

// Whether the page may ask for a URL. Vite would open a file in an editor beside the server, where nobody sits, and serve
// a hidden file of the page. Only a package manager's files have a reason to be under a hidden name.
const isServed = (url: string) => {
  try {
    const path = posix.normalize(decodeURIComponent(url.replace(/[?#].*/s, "")));
    return !/\/__open-in-editor/i.test(path) && !path.split("/node_modules/", 1)[0]!.includes("/.");
  } catch {
    return false;
  }
};

const platform: Plugin = {
  name: "holon:platform",
  enforce: "post",
  // Assigns rather than returns, because Vite merges what a hook returns and the platform's address and limits must win.
  config(config) {
    config.server = {
      ...config.server,
      host,
      port: Number(port),
      strictPort: true,
      https: undefined,
      origin: undefined,
      // A browser connects to the origin it loaded the page from, whatever is in front of this server.
      hmr: undefined,
      ws: undefined,
      watch: null,
      open: false,
      // By default Vite serves every file of the project, such as the app's own server. It still serves what the page imports.
      // https://vite.dev/config/server-options#server-fs-allow
      fs: { ...config.server?.fs, strict: true, allow: [".", "../generated", "../node_modules"] },
    };
  },
  configureServer({ middlewares }) {
    middlewares.use((request, response, next) => {
      if (isServed(request.url!)) return next();
      response.statusCode = 404;
      response.end();
    });
    middlewares.use(compress);
  },
  // Vite inlines the source map of a dependency into it, which is most of what a first visit would download. It takes the
  // empty map returned here only with code that differs from what it loaded, hence the line break.
  transform: {
    order: "post",
    handler(code, id) {
      return this.environment.mode === "dev" && this.environment.depsOptimizer?.isOptimizedDepFile(id) ? { code: `${code}\n`, map: { mappings: "" } } : null;
    },
  },
};

const server = await createServer({
  base,
  // An unknown path is a 404, so that the platform can ask the app for it.
  appType: "mpa",
  // The page loads its bundled dependencies from here, and a platform refuses a URL with a hidden name such as Vite's own
  // node_modules/.vite. No package can have this one. https://docs.npmjs.com/cli/configuring-npm/package-json#name
  cacheDir: resolve("node_modules/_vite"),
  clearScreen: false,
  devtools: false,
  plugins: [platform, view],
});

// Vite retries the imports that named a missing file only when that file is added, so a new file has to be told from a changed one.
const known = new Set(globSync("**/*", { exclude: path => basename(path) === "node_modules" }));
const change = ({ changed = [], removed = [] }: { changed?: string[]; removed?: string[] }) => {
  for (const path of changed) {
    server.watcher.emit(known.has(path) ? "change" : "add", resolve(path));
    known.add(path);
  }
  for (const path of removed) {
    server.watcher.emit("unlink", resolve(path));
    known.delete(path);
  }
};

// Keeps an idle connection open, because closing one while the platform sends on it would lose the change.
const control = createControl({ keepAliveTimeout: 0 }, async (request, response) => {
  try {
    const { pathname, searchParams } = new URL(request.url!, "http://localhost");
    if (request.method === "POST" && pathname === "/changed") {
      change(await json(request) as Parameters<typeof change>[0]);
      response.statusCode = 204;
    } else if (request.method === "GET" && pathname === "/view") {
      const environment = server.environments.mcp as ViewEnvironment;
      const message = searchParams.get("send");
      if (message !== null) environment.send(JSON.parse(message));
      response.write(JSON.stringify(message === null ? await environment.view(searchParams.get("at") ?? "") : {}));
    } else response.statusCode = 404;
    response.end();
  } catch (error) {
    response.statusCode = 400;
    response.end(String(error));
  }
});

process.once("SIGTERM", () => {
  // Vite exits on SIGTERM too, with a failure unless the code is already set.
  process.exitCode = 0;
  control.close();
  void server.close().finally(() => process.exit());
});

// The app reads its view from here, and may do so once when it starts, so it has to be there first.
mkdirSync("dist/mcp", { recursive: true });
writeFileSync("dist/mcp/index.html", viewDocument);

await server.listen();
// A server that was killed leaves its socket file, which would refuse the next one.
rmSync(socket, { force: true });
control.listen(socket);
