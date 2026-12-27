# holon-ui

[![Docs](https://img.shields.io/badge/docs-holonlabs.ai-blue)](https://holonlabs.ai/docs/)

`holon-ui` lets a browser page call your MCP server's tools, with type checking. The same page runs in two places. Inside an MCP Apps host, it appears next to a tool's result. On the open web, it is a regular page that can offer tools to the browser's AI agent through WebMCP.

## Install

```sh
npm install holon-ui
npm install -D holon-types typescript vite
```

## Create an app

```sh
npx create-holon-app foo
```

This creates an MCP server with a `greet` tool and a page in `ui/main.ts`.

## Calling your server from the page

The server declares a function:

```ts
/** Greet someone by name. */
export const greet = app.fn.read(({ name }: { name: string }): string => `Hello, ${name}!`, { page: true });
```

The page connects and calls it through `app`, and gets what the function returned. `holon types check` checks those calls against the server's tools, so a wrong tool name, argument, or result type fails the check:

```sh
npx holon types check
```

```ts
import { connect } from "#holon-ui";

const { app } = await connect();

const greeting = await app.greet({ name: "Ada" }); // Hello, Ada!
const { content } = await app.tools.call({ name: "greet", arguments: { name: "Ada" } }); // the whole MCP result

await app.great({ name: "Ada" });
// error TS2551: Property 'great' does not exist on type '{ ... }'. Did you mean 'greet'?

await app.greet({ name: 42 });
// error TS2322: Type 'number' is not assignable to type 'string'.

greeting.toFixed();
// error TS2551: Property 'toFixed' does not exist on type 'string'. Did you mean 'fixed'?
```

## Tools that run in the page

A page can define its own tools for an AI agent to use, such as selecting shapes on a board the person is looking at. `connect` offers them to whichever agent is present, the host's agent or the browser's:

```ts
const { app } = await connect({
  tools: {
    select_shapes: {
      description: "Select shapes on the board the person is looking at.",
      inputSchema: z.object({ ids: z.array(z.string()) }),
      outputSchema: z.object({ selected: z.array(z.string()) }),
      annotations: { destructiveHint: false, openWorldHint: false },
      execute: ({ ids }) => ({ selected: board.select(ids) }),
    },
  },
});
```

On a web page, the browser's agent can also use your server's tools. Inside a host, the host's agent already has them.

## Functions that ask first

A function declared with `confirm` asks before it runs. On a web page, the person answers in the browser's confirm dialog, or in its prompt when there is text to type:

```ts
await app.remove({ sku: "mug" }); // the dialog asks "Remove mug?"
await app.clear(); // the prompt asks "Remove everything? Type clear to confirm"
```

If they cancel or type anything else, the call fails and the function does nothing. To ask in a dialog of your own, pass `elicit`:

```ts
await app.remove({ sku: "mug" }, { elicit: async ({ message }) => ({ action: (await showDialog(message)) ? "accept" : "decline" }) });
```

When `confirm` asks the person to type some text, `elicit` answers with `content: { confirmation: text }`. Starting a function as a task asks in the same way, before the task starts.

Inside a host, the page can't answer. The host asks the person if it can, and otherwise the call fails.

## Work that outlives the page

A task declared with `app.task.read` or `app.task.write` has `start`. The page gets the task's id right away, and the work goes on if the person leaves:

```ts
const { app, view } = await connect();

if (!view) {
  const run = await app.exportOrders.start({ store: "sf" });
  localStorage.setItem("export", run.id);
  show(await run.result());
}
```

With the id, the same person can come back for the result:

```ts
if (!view) {
  const run = app.exportOrders.task(localStorage.getItem("export")!);
  const state = await run.status(); // asks once, without waiting
  if (state.status === "completed") show(state.value);
  else if (state.status === "working") showProgress(state.message);
  else localStorage.removeItem("export");

  await run.cancel(); // asks the work to stop
}
```

`app.exportOrders({ store: "sf" })` starts the work too, and waits for its result. A function declared with `app.fn` has no `start`:

```ts
await app.placeOrder.start({ store: "sf", sku: "mug" });
// error TS2339: Property 'start' does not exist on type '...'.
```

`status()` resolves to a `TaskState` (`"working"`, `"completed"`, `"failed"`, or `"cancelled"`) without throwing. `result()` throws a `ToolCallError` when the work failed or was cancelled:

```ts
import { ToolCallError } from "holon-ui/runtime";

try {
  show(await run.result());
} catch (error) {
  if (error instanceof ToolCallError) localStorage.removeItem("export");
  throw error;
}
```

Tasks, `watch` and events are for web pages. A host relays only plain calls, so inside one `app` has none of the three, and the types make you check `view` first. A call of a task works there only if the host waits for the task itself. A host that does not support tasks is refused before the work starts.

## Answers that stay current

A function declared with `app.fn.read` has `watch`. It gives its answers to loop over, the first at once and another each time the answer changes, until its signal aborts. While the app is away, the loop waits:

```ts
if (view) render(await app.orders({ store: "sf" }));
else for await (const orders of app.orders.watch({ store: "sf" }, { signal })) render(orders);
```

## Events

An event declared with `app.event` has `now` and `subscribe`. Fetch a starting cursor with `now`, then loop over each new occurrence:

```ts
if (!view) {
  const since = await app.orderPlaced.now({ store: "sf" });
  for await (const { data: order } of app.orderPlaced.subscribe({ store: "sf" }, { since, signal })) {
    notify(`New order: ${order.sku}`);
  }
}
```

## The call that opened a view

Inside an MCP Apps host, a page opens because a tool ran. `opened` is that tool call and its result. On a web page it is `undefined`.

```ts
const { view, opened } = await connect();

const call = await opened;
if (call?.tool === "greet") greeting.value = call.output;
```

Features that only exist inside a host are on `view`:

```ts
if (view) view.onhostcontextchanged = ({ theme }) => { if (theme) document.documentElement.style.colorScheme = theme; };
```

## Building the page

`holon-ui/vite` builds the page twice in one `vite build`, once as a web page and once as a single-file view for MCP Apps hosts:

```ts
import { defineConfig } from "vite";
import { holon } from "holon-ui/vite";

export default defineConfig({ plugins: [holon()] });
```

`create-holon-app` sets this up for you.

Under `holon dev` the page isn't built. Your project's own Vite serves it at the session's URL, with your `vite.config.ts` as it is, so a save shows up in the open page as it does when you run `vite` on your machine. With `@vitejs/plugin-react`, components keep their state.

A view that is open in an MCP Apps host updates the same way. It gets each change through the host, so it needs no network access and works under the host's default content security policy. When the page has to start over, it gets the tool call that opened it again, and source that doesn't build shows its error over the last page that did.

## Community

Ask questions and share what you're building on the [Holon Discord](https://discord.gg/jXExyBdy).
