import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { module, release, sha256 } from "../tests/typ.mjs";

const url = `https://github.com/holon-sh/typ/releases/download/${release.version}/typ.wasm`;
const response = await fetch(url);
const bytes = new Uint8Array(await response.arrayBuffer());
assert.equal(sha256(bytes), release.sha256, `${url} answered ${response.status}`);
mkdirSync(dirname(module), { recursive: true });
writeFileSync(module, bytes);
