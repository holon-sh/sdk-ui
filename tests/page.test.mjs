import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import domino from "@mixmark-io/domino";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = join(repository, "tests/fixtures");
const page = realpathSync(mkdtempSync(join(tmpdir(), "holon-ui-")));
after(() => rmSync(page, { recursive: true, force: true }));

before(() => {
  cpSync(join(fixtures, "page"), page, { recursive: true });
  writeFileSync(join(page, "package.json"), JSON.stringify({ type: "module", private: true }));
  mkdirSync(join(page, "node_modules"));
  symlinkSync(repository, join(page, "node_modules/holon-ui"));
  symlinkSync(join(repository, "node_modules/vite"), join(page, "node_modules/vite"));
  writeFileSync(join(page, "ui/texture.bin"), Buffer.alloc(5000));
});

// Builds the page and returns what Vite warned about.
const build = () => {
  const { status, stderr } = spawnSync(process.execPath, [join(repository, "node_modules/vite/bin/vite.js"), "build"], { cwd: page, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  return stderr;
};
const read = path => readFileSync(join(page, path), "utf8");

test("connect's types narrow a page's tools, opened and view by its app's client", () => {
  execFileSync(process.execPath, [
    join(repository, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--target", "es2023", "--types", "node",
    "--module", "nodenext", "tests/fixtures/consumer.ts",
  ], { cwd: repository, stdio: "inherit" });
});

test("vite build writes the web page and the view, one HTML file that calls its app through the host", () => {
  build();
  const view = read("dist/mcp/index.html");
  assert.ok(read("dist/web/index.html").includes(' src="./'));
  assert.ok(readdirSync(join(page, "dist/web/assets")).some(name => read(`dist/web/assets/${name}`).includes("modelContext")));
  assert.ok(view.includes("ui/initialize"));
  assert.deepEqual(readdirSync(join(page, "dist/mcp")), ["index.html"]);
  assert.ok(!view.includes("<!--"));
  assert.equal(view.indexOf("</style"), view.lastIndexOf("</style"));
});

test("vite build describes the app in its web page from its server.json, unless the page describes itself", () => {
  const shell = read("ui/index.html");
  const own = { "@context": "https://schema.org", "@type": "WebSite", name: "Checkout" };
  const required = { name: "example.com/checkout", description: "Orders </script><!-- and totals", version: "1.2.0" };
  const cases = [
    { name: "no server.json", described: [] },
    {
      name: "every member",
      server: { ...required, title: "Checkout", websiteUrl: "https://checkout.example.com", icons: [{ src: "https://checkout.example.com/icon.png", sizes: ["48x48"] }], repository: { url: "https://github.com/example/checkout", source: "github" } },
      described: [{ "@context": "https://schema.org", "@type": "WebApplication", identifier: "example.com/checkout", name: "Checkout", description: "Orders </script><!-- and totals", softwareVersion: "1.2.0", url: "https://checkout.example.com", image: ["https://checkout.example.com/icon.png"], sameAs: "https://github.com/example/checkout" }],
    },
    {
      name: "required members only",
      server: required,
      described: [{ "@context": "https://schema.org", "@type": "WebApplication", identifier: "example.com/checkout", description: "Orders </script><!-- and totals", softwareVersion: "1.2.0" }],
    },
    {
      name: "a page with its own JSON-LD",
      server: required,
      page: shell.replace("</head>", `<script type="application/ld+json">${JSON.stringify(own)}</script></head>`),
      described: [own],
    },
  ];
  for (const { name, server, page: html = shell, described } of cases) {
    rmSync(join(page, "server.json"), { force: true });
    if (server) writeFileSync(join(page, "server.json"), JSON.stringify(server));
    writeFileSync(join(page, "ui/index.html"), html);
    build();
    const blocks = [...read("dist/web/index.html").matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map(([, json]) => JSON.parse(json));
    assert.deepEqual(blocks, described, name);
  }
});

test("vite build gives the web page the link-preview tags it lacks for the og.png and og.mp4 in the public folder", t => {
  const [shell, config] = [read("ui/index.html"), read("vite.config.ts")];
  t.after(() => { writeFileSync(join(page, "ui/index.html"), shell); writeFileSync(join(page, "vite.config.ts"), config); rmSync(join(page, "server.json")); });
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000004b000000276", "hex");
  mkdirSync(join(page, "static"));
  writeFileSync(join(page, "static/og.png"), png);
  writeFileSync(join(page, "static/og.mp4"), "video");
  writeFileSync(join(page, "vite.config.ts"), config.replace("plugins:", 'publicDir: "../static", plugins:'));
  writeFileSync(join(page, "ui/index.html"), shell.replace("<title>", "<!-- <title>Old</title> --><title>").replace("</head>", '<meta property="og:video" content="https://cdn.example.com/own.mp4" /></head>'));
  writeFileSync(join(page, "server.json"), JSON.stringify({ name: "example.com/checkout", description: 'Orders & "totals"', version: "1.2.0", websiteUrl: "https://checkout.example.com/shop/index.html?lang=en" }));
  build();
  const tags = path => Object.fromEntries(Array.from(domino.createDocument(read(path)).head.querySelectorAll("meta"), meta => [meta.getAttribute("property") ?? meta.getAttribute("name"), meta.getAttribute("content")]).filter(([name]) => /^(og|twitter):/.test(name)));
  const size = name => ({ [`${name}:width`]: "1200", [`${name}:height`]: "630" });
  assert.deepEqual(tags("dist/web/index.html"), {
    "og:type": "website", "og:url": "https://checkout.example.com/shop/", "og:title": "Checkout", "og:description": 'Orders & "totals"',
    "og:image": "https://checkout.example.com/shop/og.png", ...size("og:image"),
    "og:video": "https://cdn.example.com/own.mp4",
    "twitter:card": "player", "twitter:player": "https://checkout.example.com/shop/og-player.html", ...size("twitter:player"),
  });
  assert.match(read("dist/web/og-player.html"), /<video src="\.\/og\.mp4"/);
  assert.deepEqual(tags("dist/mcp/index.html"), { "og:video": "https://cdn.example.com/own.mp4" });

  writeFileSync(join(page, "static/og.png"), "not an image");
  assert.throws(build, /og\.png/);
});

test("vite build writes an index.md that says what the web page does, unless the public folder has one", t => {
  const shell = read("ui/index.html");
  const server = { name: "example.com/checkout", description: "Orders and totals", version: "1.2.0" };
  const form = shell.replace("<output", '<h1 id="heading"></h1><form><button>Pay</button></form><output');
  const article = shell.replace("<output", '<nav>Menu</nav><main><h1>Returns<br>and refunds</h1><p>Within <a href="/days">30 days</a>.</p><p hidden>Draft</p><pre><code>pay\n  back</code></pre></main><output');
  t.after(() => { writeFileSync(join(page, "ui/index.html"), shell); rmSync(join(page, "ui/public/index.md")); rmSync(join(page, "server.json")); });
  for (const { name, html, declared, expected } of [
    { name: "a form alone", html: form, expected: undefined },
    { name: "a form with a server.json", html: form, declared: server, expected: "# Checkout\n\nOrders and totals\n" },
    { name: "a heading alone with a server.json", html: shell.replace("<output", '<h1>Checkout</h1><div id="root"></div><output'), declared: server, expected: "# Checkout\n\nOrders and totals\n" },
    { name: "an article", html: article, declared: server, expected: "# Returns  \nand refunds\n\nWithin [30 days](/days).\n\n```\npay\n  back\n```\n" },
  ]) {
    writeFileSync(join(page, "ui/index.html"), html);
    if (declared) writeFileSync(join(page, "server.json"), JSON.stringify(declared));
    build();
    assert.equal(existsSync(join(page, "dist/web/index.md")) ? read("dist/web/index.md") : undefined, expected, name);
  }
  writeFileSync(join(page, "ui/public/index.md"), "# Own\n");
  build();
  assert.equal(read("dist/web/index.md"), "# Own\n");
});

test("vite build warns when the view names a public file, which it cannot carry, other than its icons", t => {
  const shell = read("ui/index.html");
  t.after(() => writeFileSync(join(page, "ui/index.html"), shell));
  writeFileSync(join(page, "ui/index.html"), shell.replace("</head>", '<link rel="icon" href="/icon.svg" /><link rel="stylesheet" href="/theme.css" /></head>').replace("<output", '<img src="/logo.svg" /><output'));
  for (const name of ["icon.svg", "logo.svg", "theme.css"]) writeFileSync(join(page, "ui/public", name), "");
  assert.match(build(), /leaves theme\.css, logo\.svg out of the view/);
});

test("vite build fails when the view would need a file beside it", () => {
  writeFileSync(join(page, "ui/worker.js"), "");
  appendFileSync(join(page, "ui/main.js"), `new Worker(new URL("./worker.js", import.meta.url));\n`);
  assert.throws(build);
});
