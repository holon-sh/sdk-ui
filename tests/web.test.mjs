import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { acceptedContent, createMcpHandler, fromJsonSchema, inputRequired, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { z } from "zod";
import { UnauthorizedError } from "@modelcontextprotocol/client";
import { CallError, connect, isSignInRequired } from "holon-ui/runtime";

const identity = { name: "example.com/checkout", version: "1" };
const order = { input: z.strictObject({ id: z.string() }), output: z.object({ total: z.number() }) };
const empty = async () => ({ content: [] });
const task = { taskId: "purge-1", createdAt: "2026-12-25T00:00:00Z", lastUpdatedAt: "2026-12-25T00:00:00Z", ttlMs: null };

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
// page's contract as a generated one would have them, with the marks given, and what register adds outside it. With
// origin, the app is somewhere the page cannot reach.
async function page(t, tools = {}, { register = () => {}, origin, marks } = {}) {
  const served = { get_order: [{ description: "Read one order", inputSchema: order.input, outputSchema: order.output, annotations: { readOnlyHint: true } }, async ({ id }) => ({ content: [{ type: "text", text: id }], structuredContent: { total: id.length } })], ...tools };
  origin ??= await serve(t, () => {
    const server = new McpServer({ name: "checkout", version: "1" });
    for (const [name, [config, handler]] of Object.entries(served)) server.registerTool(name, config, handler);
    register(server);
    return server;
  });
  globalThis.location = { origin };
  t.after(() => { delete globalThis.location; });
  const contract = { tools: Object.entries(served).map(([name, [{ outputSchema }]]) => ({ name, inputSchema: { type: "object" }, ...(outputSchema && { outputSchema: z.toJSONSchema(outputSchema) }) })), ...marks };
  return async options => {
    const connected = await connect({ identity, own: "checkout", contract, endpoint: "/mcp" }, options);
    t.after(() => connected.close());
    return connected;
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
  assert.deepEqual(await here.app.get_order({ id: "abc" }), { total: 3 });
  assert.notEqual(customFetch.mock.callCount(), 0);
  const { origin } = globalThis.location;
  globalThis.location = { origin: "http://127.0.0.1:9" };
  const elsewhere = await connect({ web: { endpoint: `${origin}/mcp` } });
  assert.deepEqual(await elsewhere.app.get_order({ id: "abcd" }), { total: 4 });
});

test("a web page offers its own tools and the app's model-visible tools to WebMCP until it closes", async t => {
  const connect = await page(t, {
    unannotated: [{ title: "Unannotated" }, empty],
    safe: [{ annotations: { title: "Safe", destructiveHint: false, openWorldHint: false } }, empty],
    both: [{ description: "Both", _meta: { ui: { visibility: ["model", "app"] } } }, empty],
    view_only: [{ description: "View only", _meta: { ui: { visibility: ["app"] } } }, empty],
  }, { register: server => server.registerTool("uncontracted", { description: "Added after the contract was generated" }, empty) });
  const { registered, until } = modelContext(t);
  const { close } = await connect({ tools: {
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

  await close();
  assert.ok([...registered.values()].every(({ options }) => options.signal.aborted));
});

test("an agent is offered what the app lists for a client without files, and no tool that takes one", async t => {
  const file = { type: "object", "x-mcp-file": {}, properties: { id: { type: "string" } }, required: ["id"] };
  const connect = await page(t, { upload: [{ description: "Upload", inputSchema: fromJsonSchema({ type: "object", properties: { file } }) }, empty], second: [{ description: "Second" }, empty] });
  const { registered, until } = modelContext(t);
  const sent = [];
  await connect({ web: { endpoint: "/mcp", fetch: (input, init) => { if (init.body) sent.push(JSON.parse(init.body)); return fetch(input, init); } } });
  await until("get_order", "second");
  assert.deepEqual([...registered.keys()].sort(), ["get_order", "second"]);
  const [{ params }] = sent.filter(({ method }) => method === "tools/list");
  assert.deepEqual(params._meta["io.modelcontextprotocol/clientCapabilities"], { elicitation: { form: {} }, extensions: { "io.modelcontextprotocol/tasks": {} } });
});

test("an agent's call to an app tool returns its output, fails as the tool did, and stops when cancelled", async t => {
  let started;
  const read = [];
  const connect = await page(t, {
    text_only: [{}, async () => ({ content: [{ type: "text", text: "plain" }] })],
    broken: [{}, async () => ({ isError: true, content: [{ type: "text", text: "out of stock" }], structuredContent: { sku: "tea" } })],
    pack: [{ outputSchema: z.object({ result: z.number() }) }, async () => ({ ...task, resultType: "task", status: "working", taskId: "pack" })],
    empty_bin: [{}, async () => ({ ...task, resultType: "task", status: "working", taskId: "empty_bin" })],
    lose: [{}, async () => ({ ...task, resultType: "task", status: "working", taskId: "lose" })],
    slow: [{}, ({ mcpReq: { signal } }) => new Promise(resolve => { started(); signal.addEventListener("abort", () => resolve({ content: [] })); })],
  }, {
    marks: { tasks: { pack: true, empty_bin: true, lose: true }, returns: { pack: "value", empty_bin: "void", lose: "void" } },
    register: server => server.server.setRequestHandler("tasks/get", { params: z.object({ taskId: z.string() }) }, async ({ taskId }) => {
      assert.ok(!read.includes(taskId), "a task that has ended is read once");
      read.push(taskId);
      return { ...task, taskId, status: "completed", result: { content: [], ...(taskId === "pack" && { structuredContent: { result: 3 } }), isError: taskId === "lose" } };
    }),
  });
  const { registered, until } = modelContext(t);
  await connect();
  await until("get_order", "text_only", "broken", "slow", "pack", "empty_bin", "lose");
  const execute = (name, input = {}, signal = new AbortController().signal) => registered.get(name).tool.execute(input, { signal });

  assert.deepEqual(await execute("get_order", { id: "abcd" }), { total: 4 });
  assert.deepEqual(await execute("text_only"), [{ type: "text", text: "plain" }]);
  await assert.rejects(execute("broken"), error => error instanceof CallError && error.message === "out of stock" && error.data?.sku === "tea");
  assert.deepEqual([await execute("pack"), await execute("empty_bin")], [{ result: 3 }, []]);
  await assert.rejects(execute("lose"), error => error instanceof CallError && error.text === undefined);

  const cancel = new AbortController();
  const begun = new Promise(resolve => { started = resolve; });
  const slow = execute("slow", {}, cancel.signal);
  await begun;
  cancel.abort();
  await assert.rejects(slow);
});

test("a tool's question for a yes or no or for one text goes to the person once, unless the page answers it, and any other question is left to the page", async t => {
  const asking = question => [{}, async ({ mcpReq: { inputResponses } }) => inputResponses
    ? { isError: !acceptedContent(inputResponses, "answer"), content: [{ type: "text", text: inputResponses.answer.action }], structuredContent: inputResponses.answer }
    : inputRequired({ inputRequests: { answer: question } })];
  const connect = await page(t, {
    remove: asking(inputRequired.elicit({ message: "Remove the order?", requestedSchema: { type: "object", properties: {} } })),
    clear: asking(inputRequired.elicit({ message: "Remove every order?" })),
    purge: asking(inputRequired.elicit({ message: "Purge the orders?", requestedSchema: { type: "object", properties: { confirmation: { type: "string", title: "Type purge to confirm" } }, required: ["confirmation"] } })),
    ship: asking(inputRequired.elicit({ message: "Which size?", requestedSchema: z.object({ size: z.string() }) })),
    gift: asking(inputRequired.elicit({ message: "Who is it for?", requestedSchema: z.object({ name: z.string(), note: z.string() }) })),
    split: asking(inputRequired.elicit({ message: "How many parcels?", requestedSchema: z.object({ parcels: z.number() }) })),
    wrap: asking(inputRequired.elicit({ message: "Which paper?", requestedSchema: { type: "object", properties: { paper: { type: "string", enum: ["plain", "striped"] } }, required: ["paper"] } })),
    send: asking(inputRequired.elicit({ message: "How fast?", requestedSchema: { type: "object", properties: { speed: { type: "string", oneOf: [{ const: "air", title: "By air" }, { const: "sea", title: "By sea" }] } }, required: ["speed"] } })),
    link: asking(inputRequired.elicitUrl({ message: "Connect your account.", url: "https://checkout.example/connect" })),
  });
  const { registered, until } = modelContext(t);
  const { app } = await connect();
  await until("remove");
  t.after(() => { delete globalThis.confirm; delete globalThis.prompt; });
  const unanswered = thrown => thrown instanceof CallError && thrown.result.resultType === "input_required";

  globalThis.confirm = t.mock.fn(message => message === "Remove the order?");
  assert.equal((await app.remove()).content[0].text, "accept");
  await assert.rejects(app.clear(), { name: "CallError", message: "decline" });
  assert.deepEqual(globalThis.confirm.mock.calls.map(call => call.arguments), [["Remove the order?"], ["Remove every order?"]]);

  const typed = ["purge", "L", null];
  globalThis.prompt = t.mock.fn(() => typed.shift());
  assert.deepEqual((await app.purge()).structuredContent, { action: "accept", content: { confirmation: "purge" } });
  assert.deepEqual((await app.ship()).structuredContent, { action: "accept", content: { size: "L" } });
  await assert.rejects(app.purge(), { name: "CallError", message: "decline" });
  assert.deepEqual(globalThis.prompt.mock.calls.map(call => call.arguments), [["Purge the orders?\nType purge to confirm"], ["Which size?"], ["Purge the orders?\nType purge to confirm"]]);

  globalThis.confirm = t.mock.fn(() => true);
  globalThis.prompt = t.mock.fn(() => "purge");
  await assert.rejects(app.remove({}, { elicit: () => ({ action: "cancel" }) }), { name: "CallError", message: "cancel" });
  await assert.rejects(app.purge({}, { elicit: () => ({ action: "cancel" }) }), { name: "CallError", message: "cancel" });
  await assert.rejects(app.gift(), unanswered);
  await assert.rejects(app.split(), unanswered);
  await assert.rejects(app.wrap(), unanswered);
  await assert.rejects(app.send(), unanswered);
  await assert.rejects(app.link(), unanswered);
  await assert.rejects(registered.get("remove").tool.execute({}, {}), unanswered);
  assert.equal((await app.tools.call({ name: "remove", arguments: {} })).resultType, "input_required");
  assert.equal(globalThis.confirm.mock.callCount(), 0);
  assert.equal(globalThis.prompt.mock.callCount(), 0);

  delete globalThis.confirm;
  delete globalThis.prompt;
  await assert.rejects(app.remove(), unanswered);
  await assert.rejects(app.purge(), unanswered);
});

test("starting a function as a task asks the person first, as calling it does, and the page can come back for the result", async t => {
  const connect = await page(t, {
    purge: [{}, async ({ mcpReq: { inputResponses } }) => !inputResponses ? inputRequired({ inputRequests: { answer: inputRequired.elicit({ message: "Purge the orders?" }) } })
      : acceptedContent(inputResponses, "answer") ? { resultType: "task", status: "working", ...task }
      : { isError: true, content: [{ type: "text", text: "Kept the orders." }] }],
  }, {
    marks: { tasks: { purge: true }, reads: { get_order: true } },
    register: server => server.server.setRequestHandler("tasks/get", { params: z.object({ taskId: z.string() }) }, async ({ taskId }) =>
      ({ ...task, taskId, status: "completed", result: { content: [{ type: "text", text: `${taskId} is done` }] } })),
  });
  const { app } = await connect();
  t.after(() => { delete globalThis.confirm; });

  globalThis.confirm = t.mock.fn(() => true);
  const { id } = await app.purge.start();
  assert.equal(id, "purge-1");
  assert.equal((await app.purge.task(id).result()).content[0].text, "purge-1 is done");
  assert.deepEqual(globalThis.confirm.mock.calls.map(call => call.arguments), [["Purge the orders?"]]);

  globalThis.confirm = t.mock.fn(() => false);
  await assert.rejects(app.purge.start(), { name: "CallError", message: "Kept the orders." });
  await assert.rejects(app.purge.start({}, { elicit: () => ({ action: "cancel" }) }), { name: "CallError", message: "Kept the orders." });
  assert.equal(globalThis.confirm.mock.callCount(), 1);

  // Only what a function's marks say it can do is on it.
  assert.deepEqual([typeof app.purge.watch, typeof app.get_order.start, typeof app.get_order.watch], ["undefined", "undefined", "function"]);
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
  await assert.rejects(registered.get("move").tool.execute({ x: 2 }, { signal }), /Invalid arguments for move/);
  await assert.rejects(registered.get("move").tool.execute({ x: -1 }, { signal }), /Invalid output for move/);
  await registered.get("reset").tool.execute({ ignored: true }, { signal });
  assert.deepEqual(calls, [[{ x: 1 }, signal], [{ x: -1 }, signal], [{}, signal]]);
});

test("other tools are still offered when WebMCP rejects one or the app cannot be listed", async t => {
  t.mock.method(console, "warn", () => {});
  for (const { failure, origin, reject, offered } of [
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

test("isSignInRequired recognizes HTTP 401 failures from calling an app, and rejects other errors", async t => {
  let status = 200;
  let challenge = "Bearer";
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "checkout", version: "1" });
    server.registerTool("get_order", { inputSchema: order.input, outputSchema: order.output }, async ({ id }) => ({
      content: [{ type: "text", text: id }], structuredContent: { total: id.length },
    }));
    server.registerTool("broken", {}, async () => ({ isError: true, content: [{ type: "text", text: "bad" }] }));
    return server;
  }, { legacy: "reject" });
  const dispatch = toNodeHandler(handler);
  const http = createServer((req, res) => {
    if (status !== 200) {
      res.writeHead(status, status === 401 || status === 403 ? { "WWW-Authenticate": challenge } : {});
      res.end();
      return;
    }
    void dispatch(req, res).catch(() => res.destroy());
  });
  t.after(async () => {
    await handler.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  globalThis.location = { origin: `http://127.0.0.1:${http.address().port}` };
  t.after(() => { delete globalThis.location; });

  const contract = {
    tools: [
      { name: "get_order", inputSchema: { type: "object" }, outputSchema: z.toJSONSchema(order.output) },
      { name: "broken", inputSchema: { type: "object" } },
    ],
  };
  const open = async options => {
    const connected = await connect({ identity, own: "checkout", contract, endpoint: "/mcp/checkout" }, options);
    t.after(() => connected.close());
    return connected;
  };

  status = 401;
  const initial = await open();
  await assert.rejects(initial.app.get_order({ id: "a" }), error => isSignInRequired(error));

  status = 200;
  const mid = await open();
  assert.deepEqual(await mid.app.get_order({ id: "abc" }), { total: 3 });
  await assert.rejects(mid.app.broken(), error => error instanceof CallError && !isSignInRequired(error));

  status = 401;
  await assert.rejects(mid.app.get_order({ id: "abc" }), error => isSignInRequired(error));

  status = 403;
  await assert.rejects(mid.app.get_order({ id: "abc" }), error => !isSignInRequired(error));

  status = 500;
  await assert.rejects(mid.app.get_order({ id: "abc" }), error => !isSignInRequired(error));

  status = 200;
  const bearer = await open({ web: { endpoint: "/mcp/checkout", authProvider: { token: async () => "stale-token" } } });
  assert.deepEqual(await bearer.app.get_order({ id: "abc" }), { total: 3 });
  status = 401;
  await assert.rejects(bearer.app.get_order({ id: "abc" }), error => error instanceof UnauthorizedError && isSignInRequired(error));
  status = 403;
  challenge = 'Bearer error="insufficient_scope", scope="admin"';
  await assert.rejects(bearer.app.get_order({ id: "abc" }), error => !isSignInRequired(error));

  assert.equal(isSignInRequired(new UnauthorizedError()), true);
  assert.equal(isSignInRequired(Object.assign(new Error("Sign in required"), { status: 401 })), true);
  for (const value of [null, undefined, "401", { status: 401 }, new Error("401"), Object.assign(new Error("Forbidden"), { status: 403 })]) {
    assert.equal(isSignInRequired(value), false);
  }
});

test("signInURL and signOut bind to the connected app's endpoint", async t => {
  const connectPage = await page(t);
  const { origin } = globalThis.location;
  globalThis.location = { origin, pathname: "/cloud/", search: "?org=1" };

  const connected = await connectPage({ web: { endpoint: "/mcp/cloud" } });
  const { signInURL, signOut } = connected;
  const resource = `${origin}/mcp/cloud`;

  assert.equal(signInURL(), `/.well-known/holon/login?${new URLSearchParams({ resource, returnTo: "/cloud/?org=1" })}`);
  globalThis.location.search = "?org=2";
  assert.equal(signInURL(), `/.well-known/holon/login?${new URLSearchParams({ resource, returnTo: "/cloud/?org=2" })}`);
  assert.equal(signInURL("/cloud/settings"), `/.well-known/holon/login?${new URLSearchParams({ resource, returnTo: "/cloud/settings" })}`);
  assert.equal(signInURL(""), `/.well-known/holon/login?${new URLSearchParams({ resource })}`);

  globalThis.location = { origin };
  assert.equal(signInURL(), `/.well-known/holon/login?${new URLSearchParams({ resource })}`);

  const submitted = [];
  const children = [];
  globalThis.document = {
    body: {
      appendChild(node) {
        node.isConnected = true;
        children.push(node);
        return node;
      },
    },
    createElement(tag) {
      const element = {
        tagName: tag.toUpperCase(),
        isConnected: false,
        children: [],
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        submit() {
          submitted.push({ form: this, connected: this.isConnected });
        },
      };
      return element;
    },
  };
  t.after(() => { delete globalThis.document; });

  signOut();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].connected, true);
  assert.equal(submitted[0].form.method, "post");
  assert.equal(submitted[0].form.action, "/.well-known/holon/logout");
  assert.equal(submitted[0].form.target, "_top");
  assert.deepEqual(
    submitted[0].form.children.map(({ tagName, type, name, value }) => ({ tagName, type, name, value })),
    [{ tagName: "INPUT", type: "hidden", name: "resource", value: resource }],
  );
});
