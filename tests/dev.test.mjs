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
