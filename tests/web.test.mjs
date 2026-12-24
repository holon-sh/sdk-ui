import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createMcpHandler, fromJsonSchema, inputRequired, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { z } from "zod";
import { connect, ToolCallError } from "holon-ui/runtime";

const identity = { name: "example.com/checkout", version: "1" };
const order = { input: z.strictObject({ id: z.string() }), output: z.object({ total: z.number() }) };
const empty = async () => ({ content: [] });

// Serves an MCP server at /mcp on a local origin, and returns the origin.
async function serve(t, factory) {
  const handler = createMcpHandler(factory, { legacy: "reject" });
  const dispatch = toNodeHandler(handler);
  const http = createServer((req, res) => { void dispatch(req, res).catch(() => res.destroy()); });
  t.after(async () => {
    await handler.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  return `http://127.0.0.1:${http.address().port}`;
}

// Serves the page's own app at /mcp on the page's origin: get_order and tools, each [config, handler], all in the
// page's contract as a generated one would have them, and what register adds outside it. With origin, the app is
// somewhere the page cannot reach.
async function page(t, tools = {}, { register = () => {}, origin } = {}) {
  const served = { get_order: [{ description: "Read one order", inputSchema: order.input, outputSchema: order.output, annotations: { readOnlyHint: true } }, async ({ id }) => ({ content: [{ type: "text", text: id }], structuredContent: { total: id.length } })], ...tools };
  origin ??= await serve(t, () => {
    const server = new McpServer({ name: "checkout", version: "1" });
    for (const [name, [config, handler]] of Object.entries(served)) server.registerTool(name, config, handler);
    register(server);
    return server;
  });
  globalThis.location = { origin };
  t.after(() => { delete globalThis.location; });
  const contract = { tools: Object.keys(served).map(name => ({ name, inputSchema: { type: "object" }, ...(name === "get_order" && { outputSchema: z.toJSONSchema(order.output) }) })) };
  return async options => {
    const app = await connect({ identity, own: "checkout", contract, endpoint: "/mcp" }, options);
    t.after(() => app.close());
    return app;
  };
}

// The browser's WebMCP, rejecting the tools reject picks. Offering runs after connect() resolves, so a test waits for
// the tools it expects.
function modelContext(t, reject = () => false) {
  const registered = new Map();
  let arrived = () => {};
  globalThis.document = { modelContext: { registerTool: async (tool, options) => {
    if (reject(tool)) throw new DOMException("Duplicate tool name", "InvalidStateError");
    registered.set(tool.name, { tool, options });
    arrived();
  } } };
  t.after(() => { delete globalThis.document; });
  const until = async (...names) => {
    while (!names.every(name => registered.has(name))) await new Promise(resolve => { arrived = resolve; });
  };
  return { registered, until };
}

test("a web page has no view or opening call, and binds its app at a relative or absolute endpoint with its own fetch", async t => {
  const connect = await page(t);
  const customFetch = t.mock.fn(fetch);
  const here = await connect({ web: { endpoint: "/mcp", fetch: customFetch } });
  assert.equal(here.view, undefined);
  assert.equal(here.opened, undefined);
  assert.deepEqual(await here.tools.get_order({ id: "abc" }), { total: 3 });
  assert.notEqual(customFetch.mock.callCount(), 0);
  const { origin } = globalThis.location;
  globalThis.location = { origin: "http://127.0.0.1:9" };
  const elsewhere = await connect({ web: { endpoint: `${origin}/mcp` } });
  assert.deepEqual(await elsewhere.tools.get_order({ id: "abcd" }), { total: 4 });
});

test("a web page offers its own tools and the app's model-visible tools to WebMCP until it closes", async t => {
  const connect = await page(t, {
    unannotated: [{ title: "Unannotated" }, empty],
    safe: [{ annotations: { title: "Safe", destructiveHint: false, openWorldHint: false } }, empty],
    both: [{ description: "Both", _meta: { ui: { visibility: ["model", "app"] } } }, empty],
    view_only: [{ description: "View only", _meta: { ui: { visibility: ["app"] } } }, empty],
  }, { register: server => server.registerTool("uncontracted", { description: "Added after the contract was generated" }, empty) });
  const { registered, until } = modelContext(t);
  const app = await connect({ tools: {
    select: { description: "Select shapes", inputSchema: z.object({ ids: z.array(z.string()) }), annotations: { title: "Select", openWorldHint: false }, execute: () => ({}) },
  } });
  // MCP's hints read with their own defaults, then translated: unannotated means consequential and untrusted. A tool
  // without a description is described by its title.
  const hints = (readOnlyHint, consequentialHint, untrustedContentHint) => ({ readOnlyHint, consequentialHint, untrustedContentHint });
  const offered = {
    get_order: { title: undefined, description: "Read one order", input: ["id"], output: true, annotations: hints(true, false, true) },
    unannotated: { title: "Unannotated", description: "Unannotated", input: [], output: false, annotations: hints(false, true, true) },
    safe: { title: "Safe", description: "Safe", input: [], output: false, annotations: hints(false, false, false) },
    both: { title: undefined, description: "Both", input: [], output: false, annotations: hints(false, true, true) },
    select: { title: "Select", description: "Select shapes", input: ["ids"], output: false, annotations: hints(false, true, false) },
  };
  await until(...Object.keys(offered));
  const fields = ({ title, description, inputSchema, outputSchema, annotations }) => ({ title, description, input: Object.keys(inputSchema?.properties ?? {}), output: Boolean(outputSchema), annotations });
  assert.deepEqual(Object.fromEntries([...registered].map(([name, { tool }]) => [name, fields(tool)])), offered);

  await app.close();
  assert.ok([...registered.values()].every(({ options }) => options.signal.aborted));
});

test("an agent is not shown file arguments, which it cannot write", async t => {
  const file = { type: "object", "x-mcp-file": {}, properties: { id: { type: "string" } }, required: ["id"] };
  const text = { type: "string" };
  const none = { type: "null" };
  const parts = { type: "array", prefixItems: [text, file, text], maxItems: 3 };
  // Twelve types that hold each other, too many to follow every path between them. An image needs a file.
  const kinds = [...Array(12).keys()].map(kind => `block${kind}`);
  const anyBlock = { anyOf: [...kinds, "media~1an%20image"].map(kind => ({ $ref: `#/$defs/${kind}` })) };
  const blocks = Object.fromEntries(kinds.map(kind => [kind, { type: "object", properties: { children: { type: "array", items: anyBlock } } }]));
  const image = { type: "object", properties: { source: { $ref: "#/$defs/source" } }, required: ["source"] };
  const schemas = {
    // Tools that cannot be called without a file, or do nothing without one.
    upload: { type: "object", properties: { file } },
    attach: { type: "object", properties: { title: text, file: { $ref: "#/$defs/file" } }, required: ["file"], $defs: { file } },
    crop: { type: "object", properties: { parts: { ...parts, minItems: 2 } }, required: ["parts"] },
    // And what is left of the others.
    note: { type: "object", properties: { title: text, file: { $ref: "#/$defs/file" }, anyOf: { type: "array", items: file }, nullable: { anyOf: [file, none] }, again: { $ref: "#/properties/nullable" } }, required: ["title"], $defs: { file } },
    clear: { type: "object", properties: { file: { anyOf: [file, none] } }, required: ["file"] },
    source: { type: "object", properties: { source: { anyOf: [{ oneOf: [text, file] }, { anyOf: [file, { type: "array", items: file }] }] } } },
    tuple: { type: "object", properties: { parts, rest: { type: "array", prefixItems: [text], items: file } }, required: ["parts", "rest"] },
    page: { type: "object", properties: { root: anyBlock }, $defs: { ...blocks, "media/an image": image, source: file } },
  };
  const left = {
    note: { title: text },
    clear: { file: { anyOf: [none] } },
    source: { source: { anyOf: [{ oneOf: [text] }] } },
    tuple: { parts: { type: "array", prefixItems: [text], maxItems: 1 }, rest: { type: "array", prefixItems: [text], maxItems: 1 } },
    page: { root: { anyOf: anyBlock.anyOf.slice(0, -1) } },
  };
  const connect = await page(t, Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, [{ description: name, inputSchema: fromJsonSchema(schema) }, empty]])));
  const { registered, until } = modelContext(t);
  await connect();
  await until("get_order", ...Object.keys(left));
  registered.delete("get_order");
  assert.deepEqual(Object.fromEntries([...registered].map(([name, { tool }]) => [name, tool.inputSchema.properties])), left);
  assert.deepEqual(registered.get("note").tool.inputSchema.$defs, {});
  assert.deepEqual(Object.keys(registered.get("page").tool.inputSchema.$defs), kinds);
});

test("an agent's call to an app tool returns its output, fails as the tool did, and stops when cancelled", async t => {
  let started;
  const connect = await page(t, {
    text_only: [{}, async () => ({ content: [{ type: "text", text: "plain" }] })],
    broken: [{}, async () => ({ isError: true, content: [{ type: "text", text: "out of stock" }] })],
    // An agent can only supply arguments, so it cannot answer a question the server asks back.
    ship: [{}, async () => inputRequired({ inputRequests: { size: inputRequired.elicit({ message: "Which size?", requestedSchema: z.object({ size: z.string() }) }) } })],
    slow: [{}, ({ mcpReq: { signal } }) => new Promise(resolve => { started(); signal.addEventListener("abort", () => resolve({ content: [] })); })],
  });
  const { registered, until } = modelContext(t);
  await connect();
  await until("get_order", "text_only", "broken", "ship", "slow");
  const execute = (name, input = {}, signal = new AbortController().signal) => registered.get(name).tool.execute(input, { signal });

  assert.deepEqual(await execute("get_order", { id: "abcd" }), { total: 4 });
  assert.deepEqual(await execute("text_only"), [{ type: "text", text: "plain" }]);
  for (const name of ["broken", "ship"]) await assert.rejects(execute(name), ToolCallError, name);

  const cancel = new AbortController();
  const begun = new Promise(resolve => { started = resolve; });
  const slow = execute("slow", {}, cancel.signal);
  await begun;
  cancel.abort();
  await assert.rejects(slow);
});

test("an agent's call to a page tool runs it with validated input and output and the agent's signal", async t => {
  const connect = await page(t);
  const { registered } = modelContext(t);
  const calls = [];
  await connect({ tools: {
    move: { description: "Move", inputSchema: z.object({ x: z.number().max(1) }), outputSchema: z.object({ moved: z.number().min(0) }), execute: (input, { signal }) => { calls.push([input, signal]); return { moved: input.x }; } },
    reset: { description: "Reset", execute: (input, { signal }) => { calls.push([input, signal]); } },
  } });
  const signal = new AbortController().signal;
  assert.deepEqual(await registered.get("move").tool.execute({ x: 1 }, { signal }), { moved: 1 });
  await assert.rejects(registered.get("move").tool.execute({ x: 2 }, { signal }));
  await assert.rejects(registered.get("move").tool.execute({ x: -1 }, { signal }));
  await registered.get("reset").tool.execute({ ignored: true }, { signal });
  assert.deepEqual(calls, [[{ x: 1 }, signal], [{ x: -1 }, signal], [{}, signal]]);
});

test("batch offers call_tools over the offered tools, stopping on the first failure", async t => {
  const connect = await page(t);
  const { registered, until } = modelContext(t);
  await connect({ batch: true, tools: {
    ping: { description: "Ping", inputSchema: z.object({ n: z.number() }), annotations: { readOnlyHint: true, openWorldHint: false }, execute: ({ n }) => ({ n }) },
  } });
  await until("get_order", "ping", "call_tools");
  const batch = registered.get("call_tools").tool;
  const signal = new AbortController().signal;
  assert.deepEqual(batch.annotations, { readOnlyHint: true, consequentialHint: false, untrustedContentHint: true });
  assert.deepEqual(await batch.execute({ calls: [{ tool: "ping", input: { n: 1 } }, { tool: "get_order", input: { id: "abc" } }] }, { signal }), { outputs: [{ n: 1 }, { total: 3 }] });
  const failed = await batch.execute({ calls: [{ tool: "ping", input: { n: 1 } }, { tool: "ping", input: { n: "bad" } }] }, { signal });
  assert.deepEqual(failed.outputs, [{ n: 1 }]);
  assert.match(failed.error, /Invalid arguments for ping/);
  assert.match((await batch.execute({ calls: [{ tool: "unknown", input: {} }] }, { signal })).error, /Invalid arguments for call_tools/);
});

test("other tools are still offered when WebMCP rejects one or the app cannot be listed", async t => {
  t.mock.method(console, "warn", () => {});
  for (const { failure, origin, reject = () => false, offered } of [
    { failure: "WebMCP rejects a tool", reject: tool => tool.name === "get_order", offered: ["local", "second"] },
    { failure: "the app cannot be listed", origin: "http://127.0.0.1:1", offered: ["local"] },
  ]) {
    const connect = await page(t, { second: [{ description: "Second" }, empty] }, { origin });
    const { registered, until } = modelContext(t, reject);
    await connect({ tools: { local: { description: "Local", execute: () => {} } } });
    await until(...offered);
    assert.deepEqual([...registered.keys()].sort(), offered, failure);
  }
});
