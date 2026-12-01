import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const release = { version: "v0.0.5", sha256: "5453a9f9552a87328927efa3a623750d8bf99dc9fa6d50c4592fa87f0814f387" };
export const module = fileURLToPath(new URL("../node_modules/.typ/typ.wasm", import.meta.url));
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

const run = `const { WASI } = require("node:wasi"); const wasi = new WASI({ version: "preview1" }); process.exitCode = wasi.start(new WebAssembly.Instance(new WebAssembly.Module(require("node:fs").readFileSync(process.argv[1])), wasi.getImportObject()));`;

export function generate(request, directory) {
  assert.equal(existsSync(module) && sha256(readFileSync(module)), release.sha256, `${module} is not typ ${release.version}: run npm run typ`);
  const answer = spawnSync(process.execPath, ["--eval", run, module], { input: readFileSync(request), encoding: "utf8" });
  assert.equal(answer.status, 0, answer.stdout + answer.stderr);
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of Object.entries(JSON.parse(answer.stdout))) writeFileSync(join(directory, name), text);
}
