import type { Connect, ElicitHandler, ToolCallOptions, ToolClient } from "holon-ui/runtime";
import { z } from "zod";

type FileInput = { id: string; mimeType: string; size: number };
declare const connect: Connect<ToolClient<{ get_order: { orderId: string }; list_orders: { status?: string }; count_orders: {}; upload: { file: FileInput; crop: [number, number] } }, { get_order: { total: number } }, {}, {}, {}, { count_orders: "text" }>>;

const app = await connect({
  tools: {
    select: { description: "Select", inputSchema: z.object({ ids: z.array(z.string()) }), execute: ({ ids }, { signal }) => ids.length + Number(signal.aborted) },
    // A tool without an input schema leaves the others' inputs inferred.
    selection: { description: "List the selection", execute: () => [] },
    // @ts-expect-error The schema supplies ids, not names.
    wrong: { description: "Wrong", inputSchema: z.object({ ids: z.array(z.string()) }), execute: ({ names }) => names },
  },
});
(await app.tools.get_order({ orderId: "own" })).total.toFixed();
// A tool with no required input is called without one.
void app.tools.list_orders();
if (app.view) {
  // @ts-expect-error A host cannot upload a Blob.
  void app.tools.upload({ file: new Blob(["x"]), crop: [0, 1] });
  // @ts-expect-error The tool takes two numbers.
  void app.tools.upload({ file: { id: "f", mimeType: "image/png", size: 1 }, crop: [0, 1, 2] });
  // @ts-expect-error A host does not relay the tool's questions.
  void app.tools.get_order({ orderId: "own" }, { elicit: async () => ({ action: "decline" }) });
  void app.callTool({ name: "list_orders", arguments: {} }, { timeout: 1000 });
} else {
  void app.tools.upload({ file: new Blob(["x"]), crop: [0, 1] });
  const elicit: ElicitHandler = () => ({ action: "decline" });
  void app.tools.get_order({ orderId: "own" }, { elicit } satisfies ToolCallOptions);
}
const opened = await app.opened;
// @ts-expect-error Until narrowed by its tool, the output is not known.
opened?.output.total;
if (opened?.tool === "get_order") opened.output.total.toFixed();
if (opened?.tool === "list_orders") opened.input.status?.trim();
if (opened?.tool === "count_orders") opened.output.trim();
// @ts-expect-error The view is undefined on a web page.
app.view.close();
// @ts-expect-error A page tool cannot take the name of one of the app's tools.
connect({ tools: { get_order: { description: "Shadow", execute: () => {} } } });
