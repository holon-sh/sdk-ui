import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { join, posix } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { createProject, repository } from "./project.mjs";

const bin = join("node_modules/holon-ui", JSON.parse(readFileSync(join(repository, "package.json"), "utf8")).bin["holon-ui-dev"]);

// Asks again until check stops throwing, and returns what it returned.
async function eventually(check) {
  for (const deadline = Date.now() + 15_000; ; await sleep(20)) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}

// Starts the page server in a project as a platform does, and waits until its page and its control socket accept connections.
async function start(project, base = "/shop/") {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  const socketPath = join(project, "page.sock");
  const child = spawn(process.execPath, [bin], { cwd: project, env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), HOLON_PAGE_BASE: base, HOLON_PAGE_SOCKET: socketPath }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  after(() => child.kill("SIGKILL"));
  for (const address of [{ port, host: "127.0.0.1" }, { path: socketPath }]) {
    await eventually(async () => {
      assert.equal(child.exitCode, null, output);
      const socket = connect(address);
      await once(socket, "connect");
      socket.destroy();
    });
  }
  const origin = `http://127.0.0.1:${port}`;
  // The page's HMR WebSocket, which Vite opens only for a client that has the token it put in the page.
  const hotUrl = async () => `${base}?token=${/wsToken = "([^"]+)"/.exec(await (await fetch(`${origin}${base}@vite/client`)).text())[1]}`;
  return {
    child,
    socketPath,
    hotUrl,
    get: (path, headers) => fetch(new URL(path, origin), { headers }),
    // Sends what a platform sends after it wrote or removed files.
    async changed(body) {
      const sent = request({ socketPath, path: "/changed", method: "POST" }).end(JSON.stringify(body));
      const [response] = await once(sent, "response");
      assert.equal(response.statusCode, 204, await text(response));
    },
    // Reads ui://page?<query> as a platform does for the development view.
    async view(query) {
      const [response] = await once(request({ socketPath, path: `/view?${query}` }).end(), "response");
      const body = await text(response);
      assert.equal(response.statusCode, 200, body);
      return JSON.parse(body);
    },
    // Opens the page's HMR WebSocket as a browser does, and returns the messages it gets.
    async hot() {
      const messages = [];
      const socket = new WebSocket(new URL(await hotUrl(), origin.replace("http", "ws")), { protocols: "vite-hmr", headers: { origin: "https://shop.example.com" } });
      socket.addEventListener("message", ({ data }) => messages.push(JSON.parse(data)));
      after(() => socket.close());
      await eventually(() => assert.equal(messages.shift()?.type, "connected"));
      return messages;
    },
    // Loads the page as a browser does, and returns the text of its document and of each file under the base that it leads to.
    async load() {
      const files = new Map();
      const visit = async path => {
        if (files.has(path)) return;
        files.set(path, "");
        const response = await fetch(`${origin}${path}`);
        assert.equal(response.status, 200, path);
        files.set(path, await response.text());
        const code = files.get(path).replace(/^\/\/# sourceMappingURL=data:.*/gm, "");
        for (const [, next] of code.matchAll(/["'(=](\/[^"'()\s\\]+)/g)) if (next.startsWith(base)) await visit(next.replaceAll("&amp;", "&"));
      };
      await visit(base);
      return files;
    },
  };
}

const updates = messages => messages.filter(({ type }) => type === "update").flatMap(({ updates }) => updates);

test("a page loads under the path a platform serves it at, and a save reaches it over the origin that it loaded from", async () => {
  const project = createProject();
  const server = await start(project);
  const files = await server.load();
  assert.match(files.get("/shop/"), /<title>Checkout<\/title>/);
  assert.match(files.get("/shop/format.js"), /Total due/);

  const messages = await server.hot();
  writeFileSync(join(project, "ui/styles.css"), "output { color: rebeccapurple; }");
  await sleep(300);
  assert.deepEqual(messages, [], "the platform names what changed, once all of it is written");
  await server.changed({ changed: ["server.py", "ui/styles.css"] });
  const { path, timestamp } = await eventually(() => updates(messages)[0] ?? assert.fail());
  assert.equal(path, "/styles.css");
  assert.match(await (await server.get(`/shop/styles.css?t=${timestamp}`)).text(), /rebeccapurple/);
});

test("each of several saves of one file in quick succession reaches the page", async () => {
  const project = createProject();
  const server = await start(project, "/");
  for (const path of ["/", "/main.js", "/styles.css"]) assert.equal((await server.get(path)).status, 200, path);
  const messages = await server.hot();
  const saves = [1, 2, 3, 4, 5];
  for (const save of saves) {
    writeFileSync(join(project, "ui/styles.css"), `output { order: ${save}; }`);
    await server.changed({ changed: ["ui/styles.css"] });
  }
  await eventually(() => assert.equal(new Set(updates(messages).map(({ timestamp }) => timestamp)).size, saves.length));
  assert.match(await (await server.get(`/styles.css?t=${updates(messages).at(-1).timestamp}`)).text(), /order: 5/);
});

test("a new file resolves the import that named it, and a removed one is gone", async () => {
  const project = createProject();
  const server = await start(project);
  await server.load();
  const messages = await server.hot();
  const main = readFileSync(join(project, "ui/main.js"), "utf8");
  writeFileSync(join(project, "ui/main.js"), `import "./tax.js";\n${main}`);
  await server.changed({ changed: ["ui/main.js"] });
  await eventually(() => assert.equal(messages.shift()?.type, "full-reload"));
  assert.equal((await server.get("/shop/main.js")).status, 500);

  writeFileSync(join(project, "ui/tax.js"), "export const rate = 0.2;");
  await server.changed({ changed: ["ui/tax.js"] });
  await eventually(() => assert.equal(messages.at(-1)?.type, "full-reload"));
  assert.match((await server.load()).get("/shop/tax.js"), /rate = 0\.2/);

  rmSync(join(project, "ui/tax.js"));
  await server.changed({ removed: ["ui/tax.js"] });
  await eventually(async () => assert.equal((await server.get("/shop/tax.js")).status, 404));
});

test("a changed vite.config restarts Vite at the same address, whatever address the config names", async () => {
  const project = createProject();
  const server = await start(project);
  writeFileSync(join(project, "vite.config.ts"), `import { defineConfig } from "vite";
import { holon } from "holon-ui/vite";
export default defineConfig({
  plugins: [holon(), { name: "stage", transformIndexHtml: () => [{ tag: "meta", attrs: { name: "stage", content: "restarted" } }] }],
  base: "/elsewhere/",
  server: { host: "0.0.0.0", port: 1, https: {}, origin: "https://elsewhere.example.com", hmr: { host: "elsewhere.example.com", clientPort: 443 }, watch: {}, fs: { strict: false } },
});`);
  await server.changed({ changed: ["vite.config.ts"] });
  await eventually(async () => assert.match((await server.load()).get("/shop/"), /restarted/));

  const messages = await server.hot();
  writeFileSync(join(project, "ui/styles.css"), "output { color: rebeccapurple; }");
  await server.changed({ changed: ["ui/styles.css"] });
  await eventually(() => assert.equal(updates(messages)[0]?.path, "/styles.css"));
  assert.equal((await server.get(`/shop/@fs${project}/package.json`)).status, 403);
});

test("the server gives out the page and what the page imports, and no other file of the project", async () => {
  const project = createProject();
  writeFileSync(join(project, "server.py"), "token = 'secret'");
  writeFileSync(join(project, "ui/.secret"), "secret");
  mkdirSync(join(project, "node_modules/.pnpm/theme"), { recursive: true });
  writeFileSync(join(project, "node_modules/.pnpm/theme/theme.css"), "");
  writeFileSync(join(project, "shared.js"), "export const shared = true;");
  mkdirSync(join(project, "generated/holon-ui"), { recursive: true });
  writeFileSync(join(project, "generated/holon-ui/index.mjs"), "export {};");
  writeFileSync(join(project, "ui/format.js"), 'export { shared } from "../shared.js";');
  const server = await start(project);
  await server.load();
  for (const [path, status] of [
    ["/shop/", 200],
    ["/shop/robots.txt", 200],
    ["/shop/texture.bin", 200],
    [`/shop/@fs${project}/generated/holon-ui/index.mjs`, 200],
    [`/shop/@fs${project}/shared.js`, 200],
    ["/shop/orders", 404],
    ["/shop/orders.json", 404],
    ["/shop/server.py", 404],
    [`/shop/@fs${project}/server.py`, 403],
    [`/shop/@fs${project}/server.py?raw`, 403],
    [`/shop/@fs${project}/server.py?import&raw`, 403],
    [`/shop/@fs${project}/server.py?inline&import`, 403],
    [`/shop/@fs${project}/ui/%2e%2e/server.py`, 403],
    ["/shop/.secret", 404],
    ["/shop/%2Esecret", 404],
    ["/shop/.secret?raw&import", 404],
    [`/shop/@fs${project}/ui/.secret`, 404],
    [`/shop/@fs${project}/node_modules/%2e%2e/ui/.secret`, 404],
    [`/shop/@fs${project}/node_modules/.pnpm/theme/theme.css`, 200],
    ["/shop/__open-in-editor?file=main.js", 404],
    ["/shop/__Open-In-Editor?file=main.js", 404],
  ]) {
    const response = await server.get(path, { accept: "text/html" });
    assert.equal(response.status, status, path);
    assert.doesNotMatch(await response.text(), /secret/, path);
  }
});

// A platform admits a request for a page when its path is clean and spelled without percent-encoding, as Go's net/url
// writes a path (https://pkg.go.dev/net/url#URL.EscapedPath), and nothing in its URL starts with a dot.
const isAdmitted = url => {
  const [path] = url.split("?");
  return /^[\w.~$&+,/:;=@-]+$/.test(path) && posix.normalize(path) === path && !url.includes("/.");
};

test("a platform admits every URL that a page leads a browser to", async () => {
  const project = createProject();
  writeFileSync(join(project, "ui/logo.png"), Buffer.alloc(5000));
  writeFileSync(join(project, "ui/logo.js"), 'import logo from "./logo.png";\nexport default [logo, new URL("./logo.png", import.meta.url), import.meta.glob("./*.css")];');
  writeFileSync(join(project, "ui/index.html"), readFileSync(join(project, "ui/index.html"), "utf8").replace("</head>", '<link rel="stylesheet" href="./styles.css" /><script type="module">import "./logo.js";</script></head>'));
  const server = await start(project);
  const messages = await server.hot();
  const urls = [...(await server.load()).keys()];
  for (const kind of [/@vite\/client/, /env\.mjs/, /\/deps\//, /html-proxy/, /texture\.bin/, /logo\.png\?import/]) assert.ok(urls.some(url => kind.test(url)), `${kind} in ${urls}`);
  writeFileSync(join(project, "ui/format.js"), "export const format = String;");
  await server.changed({ changed: ["ui/format.js"] });
  await eventually(() => assert.equal(messages.shift()?.type, "full-reload"));
  urls.push(...(await server.load()).keys(), await server.hotUrl());
  assert.deepEqual(urls.filter(url => !isAdmitted(url)), []);
});

test("a dependency travels compressed and without its source map, and the page's own modules keep theirs", async () => {
  const server = await start(createProject());
  const files = await server.load();
  const dependencies = [...files.keys()].filter(path => path.includes("/deps/"));
  assert.notEqual(dependencies.length, 0);
  for (const path of dependencies) assert.ok(!files.get(path).includes("sourceMappingURL=data:"), path);
  assert.ok(files.get("/shop/main.js").includes("sourceMappingURL=data:"));
  const largest = dependencies.reduce((a, b) => (files.get(a).length > files.get(b).length ? a : b));
  for (const [encoding, expected] of [["gzip", "gzip"], ["identity", null]]) {
    const response = await server.get(largest, { "accept-encoding": encoding });
    assert.equal(response.headers.get("content-encoding"), expected);
    assert.equal(await response.text(), files.get(largest));
  }
});

test("SIGTERM ends the server cleanly and removes its socket, and a socket left by a killed one does not stop the next", async () => {
  const project = createProject();
  const killed = await start(project);
  killed.child.kill("SIGKILL");
  await once(killed.child, "exit");
  assert.ok(existsSync(killed.socketPath));

  const { child, socketPath, hot } = await start(project);
  await hot();
  child.kill("SIGTERM");
  assert.deepEqual(await once(child, "exit"), [0, null]);
  assert.ok(!existsSync(socketPath));
});

const viewDocument = project => readFileSync(join(project, "dist/mcp/index.html"), "utf8");
const moduleOf = ({ modules }, name) => modules.find(({ url }) => url.endsWith(name));

test("the development view is there before the app starts, the same for every app and every revision of its page", async () => {
  const project = createProject();
  const { changed } = await start(project);
  const document = viewDocument(project);
  assert.match(document, /^<!doctype html>/);
  assert.doesNotMatch(document, /Checkout/);
  writeFileSync(join(project, "ui/index.html"), "<title>Orders</title>");
  await changed({ changed: ["ui/index.html"] });
  assert.equal(viewDocument(project), document);

  const other = createProject();
  writeFileSync(join(other, "ui/index.html"), "<title>Orders</title>");
  await start(other, "/");
  assert.equal(viewDocument(other), document);
});

test("a view first reads the page with every module it runs, which call the app through the host", async () => {
  const { view } = await start(createProject());
  const { at, page, modules, payloads, error } = await view("at=");
  assert.equal(error, undefined);
  assert.deepEqual(payloads, []);
  assert.match(at, /./);
  assert.match(page.html, /<title>Checkout<\/title>[^]*<output id="total">/);
  assert.doesNotMatch(page.html, /src=/);
  assert.ok(page.entries.includes("/main.js"));
  assert.ok(moduleOf({ modules }, "/runtime.host.js"));
  assert.equal(moduleOf({ modules }, "/runtime.web.js"), undefined);
  assert.match(moduleOf({ modules }, "/format.js").code, /Total due/, "a dynamic import comes along");
  assert.match(moduleOf({ modules }, "/styles.css").code, /url\(\\?"?data:application\/octet-stream;base64,A{100}/, "a host lets the view load no file");
  assert.ok(modules.length < 25, `${modules.length} modules: holon-ui's dependencies come bundled`);
});

test("a view waits for a change, and gets Vite's update with the module that changed", async () => {
  const project = createProject();
  const { view, changed } = await start(project);
  const first = await view("at=");
  const next = view(`at=${first.at}`);
  assert.equal(await Promise.race([next, sleep(500, "waits")]), "waits");
  writeFileSync(join(project, "ui/styles.css"), "output { color: rebeccapurple; }");
  await changed({ changed: ["ui/styles.css"] });
  const { at, page, modules, payloads } = await next;
  assert.equal(page, undefined);
  assert.equal(updates(payloads)[0]?.path, "/styles.css");
  assert.deepEqual(modules.filter(({ code }) => code !== undefined).map(({ url }) => url), ["/styles.css"]);
  assert.match(modules.find(({ code }) => code).code, /rebeccapurple/);
});

test("a module that accepts its update runs again with those between it and the change", async () => {
  const project = createProject();
  writeFileSync(join(project, "ui/format.js"), 'export { format } from "./words.js";\nimport.meta.hot?.accept();');
  writeFileSync(join(project, "ui/words.js"), "export const format = String;");
  const { view, changed } = await start(project);
  const { at } = await view("at=");
  writeFileSync(join(project, "ui/words.js"), "export const format = Number;");
  await changed({ changed: ["ui/words.js"] });
  const { page, modules, payloads } = await view(`at=${at}`);
  assert.equal(page, undefined);
  assert.equal(updates(payloads)[0]?.acceptedPath, "/format.js");
  assert.match(moduleOf({ modules }, "/words.js").code, /Number/);
  assert.ok(moduleOf({ modules }, "/format.js"));
});

test("a change that no module accepts starts the page over, with the modules that a view already has", async () => {
  const project = createProject();
  const { view, changed } = await start(project);
  const first = await view("at=");
  writeFileSync(join(project, "ui/main.js"), `${readFileSync(join(project, "ui/main.js"), "utf8")}\nself.changed = true;`);
  await changed({ changed: ["ui/main.js"] });
  const second = await view(`at=${first.at}`);
  assert.match(second.page.html, /<title>Checkout<\/title>/);
  assert.deepEqual(second.modules.filter(({ code }) => code !== undefined).map(({ url }) => url), ["/main.js"]);

  writeFileSync(join(project, "ui/index.html"), readFileSync(join(project, "ui/index.html"), "utf8").replace("Checkout", "Orders"));
  await changed({ changed: ["ui/index.html"] });
  const third = await view(`at=${second.at}`);
  assert.match(third.page.html, /<title>Orders<\/title>/);

  // A view that was asleep all along gets both changes at once.
  const late = await view(`at=${first.at}`);
  assert.equal(late.at, third.at);
  assert.match(late.page.html, /<title>Orders<\/title>/);
  assert.match(moduleOf(late, "/main.js").code, /self\.changed/);
});

test("a view shows why the source does not load, keeps the page that did, and gets the update once it loads again", async () => {
  const project = createProject();
  const { view, changed } = await start(project);
  const { at } = await view("at=");
  writeFileSync(join(project, "ui/styles.css"), "output { background: url('./texture.bin');");
  await changed({ changed: ["ui/styles.css"] });
  const broken = await view(`at=${at}`);
  assert.match(broken.error, /styles\.css/);
  assert.equal(broken.page, undefined);
  const opened = await view("at=");
  assert.match(opened.page.html, /<title>Checkout<\/title>/);
  assert.match(opened.error, /styles\.css/);

  writeFileSync(join(project, "ui/styles.css"), "output { color: rebeccapurple; }");
  await changed({ changed: ["ui/styles.css"] });
  const fixed = await view(`at=${broken.at}`);
  assert.equal(fixed.error, undefined);
  assert.equal(fixed.page, undefined);
  assert.equal(updates(fixed.payloads)[0]?.path, "/styles.css");
  assert.match(moduleOf(fixed, "/styles.css").code, /rebeccapurple/);
});

test("a view that opens on source that never loaded gets the page with the fix", async () => {
  const project = createProject();
  writeFileSync(join(project, "ui/main.js"), 'import "./tax.ts";');
  writeFileSync(join(project, "ui/tax.ts"), "export const = 0.2;");
  const { view, changed } = await start(project);
  const { at, page, error } = await view("at=");
  assert.equal(page, undefined);
  assert.match(error, /tax\.ts/);
  writeFileSync(join(project, "ui/tax.ts"), "export const rate: number = 0.2;");
  await changed({ changed: ["ui/tax.ts"] });
  const fixed = await view(`at=${at}`);
  assert.equal(fixed.error, undefined);
  assert.match(fixed.page.html, /<title>Checkout<\/title>/);
  assert.match(moduleOf(fixed, "/tax.ts").code, /rate/);
});

test("a view outlives a restart of Vite and of the page server", async () => {
  const project = createProject();
  const server = await start(project);
  const { at } = await server.view("at=");
  const held = server.view(`at=${at}`);
  writeFileSync(join(project, "vite.config.ts"), `import { defineConfig } from "vite";
import { holon } from "holon-ui/vite";
export default defineConfig({ plugins: [holon(), { name: "stage", transformIndexHtml: () => [{ tag: "meta", attrs: { name: "stage", content: "restarted" } }] }] });`);
  await server.changed({ changed: ["vite.config.ts"] });
  const woken = await Promise.race([held, sleep(10_000, undefined, { ref: false })]);
  assert.ok(woken, "a restart ends the wait, because the view waits for a server that is gone");
  const restarted = await server.view(`at=${woken.at}`);
  assert.match(restarted.page.html, /restarted/);
  assert.ok(moduleOf(restarted, "/main.js").code);

  server.child.kill("SIGKILL");
  await once(server.child, "exit");
  const again = await start(project);
  const recovered = await again.view(`at=${restarted.at}`);
  assert.match(recovered.page.html, /restarted/);
  assert.ok(moduleOf(recovered, "/main.js").code);
});

test("what a page sends on import.meta.hot reaches Vite's plugins, and gets a view no other file of the project", async () => {
  const project = createProject();
  writeFileSync(join(project, "server.py"), "token = 'secret'");
  writeFileSync(join(project, "vite.config.ts"), `import { defineConfig } from "vite";
import { holon } from "holon-ui/vite";
export default defineConfig({ plugins: [holon(), { name: "till", configureServer: ({ environments }) => environments.mcp.hot.on("till:count", (coins, client) => client.send("till:counted", coins.length)) }] });`);
  const { view, changed } = await start(project);
  const { at } = await view("at=");
  const send = payload => view(`send=${encodeURIComponent(JSON.stringify(payload))}`);
  // What Vite's module runner sends to load a module, where its messages go straight to the server.
  await send({ type: "custom", event: "vite:invoke", data: { id: "send:1", name: "fetchModule", data: [`/@fs${project}/server.py?raw`] } });
  await send({ type: "custom", event: "till:count", data: ["penny", "dime"] });
  const { payloads } = await view(`at=${at}`);
  assert.deepEqual(payloads, [{ type: "custom", event: "till:counted", data: 2 }]);
  writeFileSync(join(project, "ui/styles.css"), "output { color: rebeccapurple; }");
  await changed({ changed: ["ui/styles.css"] });
  const all = await eventually(async () => {
    const update = await view(`at=${at}`);
    assert.notEqual(updates(update.payloads).length, 0);
    return update;
  });
  assert.doesNotMatch(JSON.stringify(all), /secret/);
});
