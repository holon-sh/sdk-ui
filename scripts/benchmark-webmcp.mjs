// Compile the baseline and candidate with tsc into separate directories within this checkout.
// Run: node --conditions=browser scripts/benchmark-webmcp.mjs <baseline/runtime.web.js> <candidate/runtime.web.js>
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";

const paths = process.argv.slice(2);
assert.equal(paths.length, 2, "Pass paths to the compiled baseline and candidate runtime.web.js files");
const runtimes = await Promise.all(paths.map(path => import(pathToFileURL(resolve(path)).href)));
const origin = "https://example.test";
const identity = { name: "example.test/checkout", version: "1" };
const endpoint = "/mcp";
const inputSchema = { type: "object", properties: { id: { type: "string" } } };
const local = { description: "A page tool", execute: () => ({}) };
const samples = 8;

function fixture(size) {
  const visible = Array.from({ length: size - 2 }, (_, index) => ({
    name: `${index % 2 ? "uncontracted" : "shared"}_${index}`, inputSchema,
  }));
  const listed = [
    { name: "view_only", inputSchema, _meta: { ui: { visibility: ["app"] } } },
    { name: "upload", inputSchema: { type: "object", properties: { file: { "x-mcp-file": {} } } } },
    ...visible,
  ];
  const contractNames = ["view_only", "upload", ...Array.from({ length: size - 2 }, (_, index) =>
    `${index % 2 ? "unlisted" : "shared"}_${index}`)].reverse();
  const expected = ["local", ...Array.from({ length: (size - 2) / 2 }, (_, index) => `shared_${index * 2}`)];
  let lists = 0;
  const handler = createMcpHandler(() => {
    const server = new Server(identity, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => {
      lists++;
      return { tools: listed };
    });
    return server;
  }, { legacy: "reject" });
  const fetch = (input, init) => handler.fetch(new Request(input, init));
  return { contractNames, expected, fetch, close: handler.close, get lists() { return lists; } };
}

async function run({ connect }, fixture, countReads = false) {
  const { contractNames, expected, fetch } = fixture;
  let reads = 0;
  const tools = contractNames.map(name => countReads ? { get name() { reads++; return name; }, inputSchema } : { name, inputSchema });
  const contracts = { checkout: { tools } };
  const registered = [];
  const { promise, resolve: complete, reject } = Promise.withResolvers();
  const timeout = setTimeout(() => reject(new Error("WebMCP did not register call_tools")), 5_000);
  globalThis.document = { modelContext: { registerTool: async (tool, { signal }) => {
    registered.push({ tool, signal });
    if (tool.name === "call_tools") complete(tool);
  } } };
  let app;
  const listsBefore = fixture.lists;
  try {
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    app = await connect({ identity, contracts, own: "checkout", endpoint }, { batch: true, tools: { local }, web: { endpoint, fetch } });
    const batch = await promise;
    const ms = performance.now() - start;
    const { user, system } = process.cpuUsage(cpuStart);
    assert.equal(fixture.lists - listsBefore, 1);
    assert.deepEqual(registered.map(({ tool }) => tool.name), [...expected, "call_tools"]);
    assert.deepEqual(batch.inputSchema.properties.calls.items.properties.tool.enum, expected);
    const { signal } = registered[0];
    assert.ok(registered.every(entry => entry.signal === signal));
    assert.equal(signal.aborted, false);
    await app.close();
    app = undefined;
    assert.equal(signal.aborted, true);
    return { ms, cpuMs: (user + system) / 1_000, reads };
  } finally {
    clearTimeout(timeout);
    delete globalThis.document;
    await app?.close();
  }
}

function elapsed(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const median = (sorted[samples / 2 - 1] + sorted[samples / 2]) / 2;
  return `${median.toFixed(2)} ms (${sorted[0].toFixed(2)} to ${sorted.at(-1).toFixed(2)})`;
}

globalThis.location = { origin };
for (const size of [100, 1_000, 5_000]) {
  const data = fixture(size);
  try {
    for (let warmup = 0; warmup < 3; warmup++) {
      for (const runtime of runtimes) await run(runtime, data);
    }
    const times = [[], []];
    for (let sample = 0; sample < samples; sample++) {
      for (const side of sample % 2 === 0 ? [0, 1] : [1, 0]) {
        times[side].push(await run(runtimes[side], data));
      }
    }
    console.log(`${size} contract entries / ${size} listed tools, ${data.expected.length + 1} registrations, n=${samples} per build`);
    for (const [side, runtime] of runtimes.entries()) {
      const { reads } = await run(runtime, data, true);
      const wall = elapsed(times[side].map(({ ms }) => ms));
      const cpu = elapsed(times[side].map(({ cpuMs }) => cpuMs));
      console.log(`  ${side === 0 ? "baseline " : "candidate"}  wall ${wall}, CPU ${cpu}, ${reads} contract name reads`);
    }
  } finally {
    await data.close();
  }
}
