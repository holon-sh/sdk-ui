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
    join(repository, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--target", "es2023", "--types", "node",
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

test("vite build fails when the view would need a file beside it", () => {
  writeFileSync(join(page, "ui/worker.js"), "");
  appendFileSync(join(page, "ui/main.js"), `new Worker(new URL("./worker.js", import.meta.url));\n`);
  assert.throws(build);
});
