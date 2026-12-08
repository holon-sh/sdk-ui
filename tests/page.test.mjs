import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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

const build = () => execFileSync(process.execPath, [join(repository, "node_modules/vite/bin/vite.js"), "build"], { cwd: page, stdio: "pipe" });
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

test("vite build fails when the view would need a file beside it", () => {
  writeFileSync(join(page, "ui/worker.js"), "");
  appendFileSync(join(page, "ui/main.js"), `new Worker(new URL("./worker.js", import.meta.url));\n`);
  assert.throws(build);
});
