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

The server declares the tool's input and output:

```ts
server.registerTool(
  "greet",
  {
    inputSchema: z.strictObject({ name: z.string() }),
    outputSchema: z.strictObject({ result: z.string() }),
  },
  ({ name }) => {
    const output = { result: `Hello, ${name}!` };
    return { content: [{ type: "text", text: output.result }], structuredContent: output };
  },
);
```

The page connects and calls it. `holon types check` checks those calls against the server's tools, so a wrong tool name, argument, or result type fails the check:

```sh
npx holon types check
```

```ts
import { connect } from "#holon-ui";

const app = await connect();

const { result } = await app.tools.greet({ name: "Ada" });

await app.tools.great({ name: "Ada" });
// error TS2551: Property 'great' does not exist on type '{ ... }'. Did you mean 'greet'?

await app.tools.greet({ name: 42 });
// error TS2322: Type 'number' is not assignable to type 'string'.

result.toFixed();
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
const app = await connect({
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

## The call that opened a view

Inside an MCP Apps host, a page opens because a tool ran. `app.opened` is that tool call and its result. On a web page it is `undefined`.

```ts
const opened = await app.opened;
if (opened?.tool === "greet") greeting.value = opened.output.result;
```

Features that only exist inside a host are on `app.view`:

```ts
if (app.view) app.view.onhostcontextchanged = ({ theme }) => { if (theme) document.documentElement.style.colorScheme = theme; };
```

## Building the page

`holon-ui/vite` builds the page twice in one `vite build`, once as a web page and once as a single-file view for MCP Apps hosts:

```ts
import { defineConfig } from "vite";
import { holon } from "holon-ui/vite";

export default defineConfig({ plugins: [holon()] });
```

`create-holon-app` sets this up for you.

## Community

Ask questions and share what you're building on the [Holon Discord](https://discord.gg/jXExyBdy).
