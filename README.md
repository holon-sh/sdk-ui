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

## When a call fails

Throw a `ToolError` to tell the page what went wrong. Any other error stays in your app's logs:

```ts
throw new ToolError(`There is no item ${sku}.`, { data: { code: "not_found" } });
```

The page catches a `ToolCallError` with the same message and data:

```ts
import { ToolCallError } from "#holon-ui";

try {
  await app.tools.stock({ sku });
} catch (error) {
  if (!(error instanceof ToolCallError)) throw error;
  status.value = error.message; // There is no item nope.
  const { code } = (error.data ?? {}) as { code?: string };
  if (code === "not_found") form.reset();
}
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

A function declared with `task: true` can be started as a task. The page gets the task's id right away, and the work goes on if the person leaves:

```ts
const { app, view } = await connect();

if (!view) {
  const run = await app.exportOrders.start({ store: "sf" });
  localStorage.setItem("export", run.id);
  show(await run.result());
}
```

With the id, the same person can come back for the result, for an hour after the work ends:

```ts
if (!view) {
  const run = app.exportOrders.task(localStorage.getItem("export")!);
  const state = await run.status(); // asks once, without waiting
  if (state.done) show(state.value);
  else showProgress(state.message);

  await run.cancel(); // asks the work to stop
}
```

`app.exportOrders({ store: "sf" })` still works, and stops when the page goes away. A function without `task: true` has no `start`:

```ts
await app.placeOrder.start({ store: "sf", sku: "mug" });
// error TS2339: Property 'start' does not exist on type '...'.
```

`result()` and `status()` throw a `ToolCallError` when the function failed, and an error of their own when the task ended without an answer:

```ts
import { TaskCancelled, TaskGone, TaskInterrupted } from "holon-ui/runtime";

try {
  show(await run.result());
} catch (error) {
  if (error instanceof TaskInterrupted) offerRetry(); // a crash or a deploy cut it, or it ran for too long
  else if (error instanceof TaskCancelled || error instanceof TaskGone) localStorage.removeItem("export");
  else throw error;
}
```

Tasks, `watch` and events are for web pages. A host relays only plain calls, so inside one `app` has none of the three, and the types make you check `view` first.

## Answers that stay current

A function declared with `app.fn.read` has `watch`. It calls back with the answer, and again each time the answer changes, until its signal aborts:

```ts
if (view) render(await app.orders({ store: "sf" }));
else await app.orders.watch({ store: "sf" }, render, { signal });
```

## Events

A read that is declared as an event source can be subscribed to. The page gets each new row once:

```ts
if (!view) {
  const placed = await app.events.subscribe("orderPlaced", { store: "sf" }, { signal });
  for await (const { data: order } of placed) notify(`New order: ${order.sku}`);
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
