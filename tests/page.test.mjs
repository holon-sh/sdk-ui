import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serve as servePages } from "holon-sh/serve";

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

test("vite build writes index.md twin and validated Open Graph preview tags + og-player.html", () => {
  const pngHeader = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
  pngHeader.writeUInt32BE(13, 8);
  pngHeader.write("IHDR", 12, "ascii");
  pngHeader.writeUInt32BE(1200, 16);
  pngHeader.writeUInt32BE(630, 20);

  mkdirSync(join(page, "ui/public"), { recursive: true });
  writeFileSync(join(page, "ui/public/og.png"), pngHeader);
  writeFileSync(join(page, "ui/public/og.mp4"), "video");
  writeFileSync(join(page, "server.json"), JSON.stringify({
    name: "example.com/checkout",
    title: "Checkout",
    description: "Fast checkout app",
    version: "1.0.0",
    websiteUrl: "https://checkout.example.com/",
  }));
  build();

  const html = read("dist/web/index.html");
  assert.ok(html.includes('property="og:image" content="https://checkout.example.com/og.png"'));
  assert.ok(html.includes('property="og:image:width" content="1200"'));
  assert.ok(html.includes('property="og:image:height" content="630"'));
  assert.ok(html.includes('name="twitter:player" content="https://checkout.example.com/og-player.html"'));
  assert.ok(read("dist/web/og-player.html").includes("<video"));
  assert.doesNotMatch(read("dist/mcp/index.html"), /<meta (property="og:|name="twitter:)/);
  assert.equal(read("dist/web/index.md"), "# Checkout\n\nFast checkout app\n\nhttps://checkout.example.com/\n");

  // An authored index.md wins over the generated one.
  writeFileSync(join(page, "ui/public/index.md"), "# Custom\n");
  build();
  assert.equal(read("dist/web/index.md"), "# Custom\n");

  // Non-PNG bytes at og.png fail the build cleanly instead of emitting bogus dimensions.
  writeFileSync(join(page, "ui/public/og.png"), Buffer.from("not a png at all 1234567890"));
  assert.throws(build, /not a valid PNG/);

  rmSync(join(page, "ui/public"), { recursive: true, force: true });
  rmSync(join(page, "server.json"), { force: true });
});

test("vite build converts HTML body to index.md and falls back to HTML title when server.json has none", async t => {
  const original = read("ui/index.html");
  t.after(() => {
    writeFileSync(join(page, "ui/index.html"), original);
    rmSync(join(page, "ui/public"), { recursive: true, force: true });
    rmSync(join(page, "server.json"), { force: true });
  });

  // HTML title alone (no server.json, empty SPA body) emits # <title>.
  rmSync(join(page, "server.json"), { force: true });
  writeFileSync(join(page, "ui/index.html"), original);
  build();
  assert.equal(read("dist/web/index.md"), "# Checkout\n");

  // server.json with name + description but no title uses HTML <title>, not server name.
  writeFileSync(join(page, "server.json"), JSON.stringify({
    name: "example.com/checkout",
    description: "Fast checkout app",
    version: "1.0.0",
  }));
  build();
  assert.equal(read("dist/web/index.md"), "# Checkout\n\nFast checkout app\n");

  // Real <main> content is converted to Markdown, excluding hidden elements, and served directly and via Accept negotiation.
  writeFileSync(join(page, "ui/index.html"), original.replace(
    '<output id="total"></output>',
    '<main><h1>Checkout</h1><p>Return items within 30 days at <a href="/returns">Returns</a>.</p><p hidden>Hidden note</p></main>',
  ));
  build();
  const expected = "# Checkout\n\nReturn items within 30 days at [Returns](/returns).\n";
  assert.equal(read("dist/web/index.md"), expected);

  const saved = process.env;
  process.env = { ...saved, PORT: "0" };
  const server = await servePages({ default: { fetch: async () => new Response(null, { status: 202 }) }, frontend: pathToFileURL(`${join(page, "dist/web")}/`) }).finally(() => { process.env = saved; });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(`${origin}/index.md`)).text(), expected);
  assert.equal(await (await fetch(`${origin}/`, { headers: { accept: "text/markdown, text/html;q=0.9" } })).text(), expected);

  // Authored ui/public/index.md still wins over converted HTML body.
  mkdirSync(join(page, "ui/public"), { recursive: true });
  writeFileSync(join(page, "ui/public/index.md"), "# Authored\n");
  build();
  assert.equal(read("dist/web/index.md"), "# Authored\n");
});

test("vite build fails when the view would need a file beside it", () => {
  writeFileSync(join(page, "ui/worker.js"), "");
  appendFileSync(join(page, "ui/main.js"), `new Worker(new URL("./worker.js", import.meta.url));\n`);
  assert.throws(build);
});
