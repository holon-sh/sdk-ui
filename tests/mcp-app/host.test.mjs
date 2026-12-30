// Run under the mcp-app condition, as a view's build sets it (see package.json's test script).
import { test } from "node:test";
import assert from "node:assert/strict";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { UnauthorizedError } from "@modelcontextprotocol/client";
import { CallError, connect, isSignInRequired } from "holon-ui/runtime";

const refusal = thrown => thrown instanceof CallError && thrown.message === "No such order." && thrown.data?.code === "not_found";

const identity = { name: "example.com/checkout", version: "1.2.0" };
const summary = z.toJSONSchema(z.object({ total: z.number() }));
const contract = {
  tools: [{ name: "get_order", inputSchema: z.toJSONSchema(z.strictObject({ id: z.string() }), { io: "input" }), outputSchema: summary }],
  resources: [{ name: "orders://summary", outputSchema: summary }],
};

// Opens the page as a view inside a real ext-apps host, which records each size the view reports. Node has no document
// to measure, so the views here leave size reports off unless their test gives them a document.
async function view(t, { hostContext, tools, viewOptions = { autoResize: false } } = {}) {
  const bridge = new AppBridge(null, { name: "host", version: "1" }, {}, { hostContext });
  const sizes = [];
  bridge.onsizechange = size => sizes.push(size);
  const [viewTransport, hostTransport] = InMemoryTransport.createLinkedPair();
  await bridge.connect(hostTransport);
  const page = await connect({ identity, own: "checkout", contract, endpoint: "/mcp/checkout" }, { tools, view: { transport: viewTransport, ...viewOptions } });
  t.after(async () => { await page.close(); await bridge.close(); });
  return { page, bridge, sizes };
}

test("a view introduces itself, calls the app through the host, and disconnects on close", async t => {
  const { page, bridge } = await view(t);
  bridge.oncalltool = async ({ arguments: args }) => args.id === "missing"
    ? { isError: true, content: [{ type: "text", text: "No such order." }], structuredContent: { code: "not_found" } }
    : { content: [], structuredContent: { total: args.id.length } };
  bridge.onreadresource = async ({ uri }) => ({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ total: 1 }) }] });
  assert.ok(page.view instanceof App);
  assert.equal(page.signInURL, undefined);
  assert.equal(page.signOut, undefined);
  assert.equal(isSignInRequired(new UnauthorizedError()), true);
  assert.equal(isSignInRequired(Object.assign(new Error("Unauthorized"), { status: 401 })), true);
  assert.equal(isSignInRequired(new Error("Other")), false);
  assert.deepEqual(bridge.getAppVersion(), { name: "example.com/checkout", version: "1.2.0" });
  assert.deepEqual(await page.app.get_order({ id: "abc" }), { total: 3 });
  await assert.rejects(page.app.get_order({ id: "missing" }), refusal);
  assert.deepEqual(await page.app.resources["orders://summary"].read(), { total: 1 });
  const closed = new Promise(resolve => { bridge.onclose = resolve; });
  await page.close();
  await closed;
});

test("the host's agent lists the page's tools and gets each outcome as an MCP result", async t => {
  // What execute returns or throws, and the result the host's agent gets for it.
  const outcomes = {
    object: [() => ({ moved: 1 }), { content: [{ type: "text", text: '{"moved":1}' }], structuredContent: { moved: 1 } }],
    text: [() => "done", { content: [{ type: "text", text: "done" }] }],
    nothing: [() => {}, { content: [] }],
    number: [() => 3, { content: [{ type: "text", text: "3" }] }],
    thrown: [() => { throw new Error("Nothing is selected."); }, { isError: true, content: [{ type: "text", text: "Nothing is selected." }] }],
  };
  let received;
  const tools = {
    move: {
      description: "Move the selection", inputSchema: z.object({ x: z.number().max(1) }), outputSchema: z.object({ moved: z.number().min(0) }),
      execute: (input, { signal }) => { received = [input, signal]; return { moved: input.x }; },
    },
    ...Object.fromEntries(Object.entries(outcomes).map(([name, [execute]]) => [name, { description: name, execute }])),
  };
  const { bridge } = await view(t, { tools });
  const listed = Object.fromEntries((await bridge.listTools({})).tools.map(tool => [tool.name, tool]));
  assert.deepEqual(Object.keys(listed).sort(), Object.keys(tools).sort());
  assert.ok(listed.move.outputSchema);

  assert.deepEqual((await bridge.callTool({ name: "move", arguments: { x: 1 } })).structuredContent, { moved: 1 });
  assert.equal((await bridge.callTool({ name: "move", arguments: { x: -1 } })).isError, true);
  assert.deepEqual(received[0], { x: -1 });
  assert.ok(received[1] instanceof AbortSignal);
  for (const [name, [, expected]] of Object.entries(outcomes)) {
    const { content, structuredContent, isError } = await bridge.callTool({ name, arguments: {} });
    assert.deepEqual({ content, ...(structuredContent && { structuredContent }), ...(isError && { isError }) }, expected, name);
  }
});

test("opened is the call that opened the view, with what its tool returns", async t => {
  const toolInfo = { id: 1, tool: { name: "get_order", inputSchema: { type: "object" } } };
  const open = async (hostContext, send) => {
    const { page, bridge } = await view(t, { hostContext });
    await bridge.sendToolInput({ arguments: { id: "abc" } });
    await send(bridge);
    return page.opened;
  };
  assert.deepEqual(await open({ toolInfo }, bridge => bridge.sendToolResult({ content: [], structuredContent: { total: 3 } })), { tool: "get_order", input: { id: "abc" }, output: { total: 3 } });
  await assert.rejects(open({ toolInfo }, bridge => bridge.sendToolResult({ isError: true, content: [{ type: "text", text: "No such order." }], structuredContent: { code: "not_found" } })), refusal);
  await assert.rejects(open({ toolInfo }, bridge => bridge.sendToolCancelled({ reason: "The person stopped it." })), /The person stopped it/);
  // Without toolInfo, the host does not say which tool it was, and a tool named as an MCP namespace has no function, so
  // the call comes as delivered.
  for (const hostContext of [{}, { toolInfo: { id: 1, tool: { name: "tools", inputSchema: { type: "object" } } } }]) assert.deepEqual(await open(hostContext, bridge => bridge.sendToolResult({ content: [], structuredContent: { total: 3 } })), { tool: undefined, input: { id: "abc" }, output: { content: [], structuredContent: { total: 3 } } });
});

test("an opening call that fails is no unhandled rejection when the page ignores it", async t => {
  const { bridge } = await view(t);
  await bridge.sendToolCancelled({});
  // Give node:test a turn to report an unhandled rejection.
  await new Promise(resolve => setImmediate(resolve));
});

test("a view reports its size to the host until it closes, unless the page turns that off", async t => {
  // A frame 640px wide around content 480px tall, as a browser measures them. When the content changes height, a
  // browser tells each observer watching the document, and it runs what was requested for the next frame as it draws.
  let height = 480;
  const observers = new Set();
  const requested = [];
  const browser = {
    window: { innerWidth: 640 },
    document: { documentElement: { style: { height: "" }, getBoundingClientRect: () => ({ height }) }, body: {} },
    requestAnimationFrame: callback => requested.push(callback),
    ResizeObserver: class {
      constructor(changed) { this.changed = changed; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    },
  };
  const resize = to => { height = to; for (const observer of observers) observer.changed(); };
  const draw = async () => {
    for (const callback of requested.splice(0)) callback();
    // Let the host receive what the views sent, and node:test report an unhandled rejection.
    await new Promise(resolve => setImmediate(resolve));
  };
  Object.assign(globalThis, browser);
  t.after(() => { for (const name of Object.keys(browser)) delete globalThis[name]; });
  const { page, sizes } = await view(t, { viewOptions: {} });
  const { sizes: unreported } = await view(t, { viewOptions: { autoResize: false } });
  await draw();
  resize(600);
  await draw();
  const reported = [{ width: 640, height: 480 }, { width: 640, height: 600 }];
  assert.deepEqual(sizes, reported);
  // The page closes between a change and the frame that would report it, and the content changes again afterwards.
  resize(720);
  await page.close();
  await draw();
  assert.equal(observers.size, 0, "a closed view still watches the document");
  resize(840);
  await draw();
  assert.deepEqual(sizes, reported);
  assert.deepEqual(unreported, []);
});
