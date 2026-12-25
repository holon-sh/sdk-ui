import type { Connect, ElicitHandler, ToolCallOptions } from "holon-ui/runtime";
import { z } from "zod";

type FileInput = { id: string; mimeType: string; size: number };
type Orders = {
  inputs: { get_order: { orderId: string }; list_orders: { status?: string }; count_orders: {}; upload: { file: FileInput; crop: [number, number] }; tasks: { day: string } };
  outputs: { get_order: { total: number }; tasks: { open: number } };
  returns: { count_orders: "text" };
  resources: {};
  subscriptions: {};
  occurrences: {};
};
declare const connect: Connect<Orders>;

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
// A tool with no required input is called without one.
void app.list_orders();
if (view) {
  // @ts-expect-error A host cannot upload a Blob.
  void app.upload({ file: new Blob(["x"]), crop: [0, 1] });
  // @ts-expect-error The tool takes two numbers.
  void app.upload({ file: { id: "f", mimeType: "image/png", size: 1 }, crop: [0, 1, 2] });
  // @ts-expect-error A host does not relay the tool's questions.
  void app.get_order({ orderId: "own" }, { elicit: async () => ({ action: "decline" }) });
  void app.tools.call({ name: "list_orders", arguments: {} }, { timeout: 1000 });
} else {
  void app.upload({ file: new Blob(["x"]), crop: [0, 1] });
  const elicit: ElicitHandler = () => ({ action: "decline" });
  void app.get_order({ orderId: "own" }, { elicit } satisfies ToolCallOptions);
}
// A tool named as one of MCP's namespaces is called by name.
void app.tools.call({ name: "tasks", arguments: { day: "today" } });
// @ts-expect-error It has no function of its own.
void app.tasks({ day: "today" });
const call = await opened;
// @ts-expect-error Until narrowed by its tool, the output is not known.
call?.output.total;
if (call?.tool === "get_order") call.output.total.toFixed();
if (call?.tool === "list_orders") call.input.status?.trim();
if (call?.tool === "count_orders") call.output.trim();
// @ts-expect-error The view is undefined on a web page.
view.close();
// @ts-expect-error A page tool cannot take the name of one of the app's tools.
connect({ tools: { get_order: { description: "Shadow", execute: () => {} } } });
