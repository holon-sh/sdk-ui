import { TaskInterrupted, type Connect, type ElicitHandler, type Task, type ToolCallOptions } from "holon-ui/runtime";
import type { File } from "holon-ui/ext/files";
import { z } from "zod";

declare const connect: Connect<{
  inputs: { get_order: { orderId: string }; list_orders: { status?: string }; count_orders: {}; upload: { file: File; crop: [number, number] }; tasks: { list: string } };
  outputs: { get_order: { total: number }; tasks: { open: number } };
  returns: { count_orders: "text" };
  resources: { "orders://summary": { total: number } };
  subscriptions: { order_placed: { store: string } };
  occurrences: { order_placed: { sku: string } };
  tasks: { count_orders: true };
  reads: { get_order: true };
}>;

const { app, view, opened } = await connect({
  tools: {
    select: { description: "Select", inputSchema: z.object({ ids: z.array(z.string()) }), execute: ({ ids }, { signal }) => ids.length + Number(signal.aborted) },
    // A tool without an input schema leaves the others' inputs inferred.
    selection: { description: "List the selection", execute: () => [] },
    // @ts-expect-error The schema supplies ids, not names.
    wrong: { description: "Wrong", inputSchema: z.object({ ids: z.array(z.string()) }), execute: ({ names }) => names },
  },
});
(await app.get_order({ orderId: "own" })).total.toFixed();
(await app.resources["orders://summary"].read()).total.toFixed();
const listed = await app.tools.call({ name: "tasks", arguments: { list: "inbox" } });
if (listed.resultType === "complete" && !listed.isError) listed.structuredContent.open.toFixed();
app.get_order.prepare({ orderId: "own" }).arguments;
// @ts-expect-error A tool named as one of MCP's namespaces is called by name.
void app.tasks({ list: "inbox" });
// A tool with no required input is called without one.
void app.list_orders();
if (view) {
  // @ts-expect-error A host cannot upload a Blob.
  void app.upload({ file: new Blob(["x"]), crop: [0, 1] });
  // @ts-expect-error The tool takes two numbers.
  void app.upload({ file: { id: "f", mimeType: "image/png", size: 1 }, crop: [0, 1, 2] });
  // @ts-expect-error A host cannot upload a Blob by the tool's name either.
  void app.tools.call({ name: "upload", arguments: { file: new Blob(["x"]), crop: [0, 1] } });
  // @ts-expect-error A host does not relay the tool's questions.
  void app.get_order({ orderId: "own" }, { elicit: async () => ({ action: "decline" }) });
  void app.tools.call({ name: "list_orders", arguments: {} }, { timeout: 1000 });
  // @ts-expect-error A host cannot list the app's tools.
  void app.tools.list();
  // @ts-expect-error A host does not relay the tool's questions.
  void app.tools.call({ name: "tasks", arguments: { list: "inbox" } }, { elicit: async () => ({ action: "decline" }) });
  // @ts-expect-error A host relays no tasks.
  void app.count_orders.start();
  // @ts-expect-error Nor the notices that a watched read listens for.
  void app.get_order.watch({ orderId: "own" }, () => {});
  // @ts-expect-error Nor events.
  void app.events;
} else {
  void app.tools.list();
  void app.upload({ file: new Blob(["x"]), crop: [0, 1] });
  const elicit: ElicitHandler = () => ({ action: "decline" });
  void app.get_order({ orderId: "own" }, { elicit } satisfies ToolCallOptions);
  const run: Task<string> = await app.count_orders.start({}, { elicit });
  const state = await app.count_orders.task(run.id).status().catch(error => { if (error instanceof TaskInterrupted) return undefined; throw error; });
  if (state?.done) state.value.trim();
  // @ts-expect-error A task that has not ended has no value.
  if (state && !state.done) state.value;
  // @ts-expect-error Only a function declared with task: true can be started.
  void app.get_order.start({ orderId: "own" });
  void app.get_order.watch({ orderId: "own" }, order => { order.total.toFixed(); }, { signal: new AbortController().signal });
  // @ts-expect-error Only a function declared with app.fn.read can be watched.
  void app.count_orders.watch({}, () => {});
  for await (const { data } of await app.events.subscribe("order_placed", { store: "sf" })) data.sku.trim();
}
const call = await opened;
// @ts-expect-error Until narrowed by its tool, the output is not known.
call?.output.total;
if (call?.tool === "get_order") call.output.total.toFixed();
if (call?.tool === "list_orders") call.input.status?.trim();
if (call?.tool === "upload") {
  call.input.file.mimeType.trim();
  // @ts-expect-error The host passes on what the call sent for the file, not the file.
  call.input.file.stream();
}
if (call?.tool === "count_orders") call.output.trim();
// @ts-expect-error The view is undefined on a web page.
view.close();
// @ts-expect-error A page tool cannot take the name of one of the app's tools.
connect({ tools: { get_order: { description: "Shadow", execute: () => {} } } });
// @ts-expect-error Nor one that is called by name.
connect({ tools: { tasks: { description: "Shadow", execute: () => {} } } });
