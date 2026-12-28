# holon-ui

[![Docs](https://img.shields.io/badge/docs-holonlabs.ai-blue)](https://holonlabs.ai/docs/)
[![Reference](https://img.shields.io/badge/reference-TypeDoc-blue)](https://holon-sh.github.io/sdk-ui/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/jXExyBdy)

**Write a function once. Agents and traditional apps can both call it.**

`holon-ui` is the part of Holon for web pages. A page calls your app's functions, the same ones that agents such as Claude and ChatGPT use, through a typed client. There's no separate API to write.

The app declares a function, here in [TypeScript](https://github.com/holon-sh/sdk-ts). It can also be in [Python](https://github.com/holon-sh/sdk-py) or [Go](https://github.com/holon-sh/sdk-go):

```ts
// server.ts
import { App, ToolError } from "holon-sh";

const app = new App({
  name: "com.example/shop",
  version: "0.1.0",
  description: "A shop",
  page: new URL("./dist/", import.meta.url),
});
export default app;

const prices = new Map([["tea", 450]]);

/** Look up what an item costs, in cents. */
export const price_of = app.fn.read(({ item }: { item: string }): number => {
  const cents = prices.get(item);
  if (cents === undefined) throw new ToolError(`${item} is not on sale.`);
  return cents;
}, { page: true });
```

The page calls it, and gets what the function returned:

```ts
// ui/main.ts, for a page with <form><input name="item"></form> and <output></output>
import { connect } from "#holon-ui";

const form = document.querySelector("form")!;
const output = document.querySelector("output")!;

const { app } = await connect();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = String(new FormData(form).get("item"));
  output.value = `${await app.price_of({ item })} cents`;
});
```

A wrong function name, argument or result type is a type error before the page runs.

## Get started

```sh
npx create-holon-app shop
cd shop
npx holon login https://<team>.holon.tools
npx holon dev
```

This makes an app with one function and a page that calls it, and runs both in the cloud. `<team>.holon.tools` is your address in Holon Cloud, which is in early access: [request yours](https://holon.tools/).

`holon dev` gives the page a URL. Each save shows up in the open page, so there's no build and no deploy to wait for. `holon deploy` puts it in production.

In a project you already have, run `npm install holon-ui` and `npm install -D holon-types typescript vite`. `holon-types` is the `holon` command.

## One page, on the web and inside agents

The same page runs in two places, from one build:

- **On the web**, it is a regular page at its own URL. It also offers your app's functions to the browser's agent, through [WebMCP](https://webmachinelearning.github.io/webmcp/).
- **Inside an agent's chat**, it appears next to the answer, as an [MCP App](https://modelcontextprotocol.io/extensions/apps/overview). `page: true` on a function opens it there.

Try it: [excalidraw.holon.tools](https://excalidraw.holon.tools) is a board that people and agents draw on together ([source](https://github.com/holon-sh/excalidraw)).

## What else a page can do

- **[Give an agent tools of its own](https://holonlabs.ai/docs/#webmcp)**, such as one that selects shapes on the board the person is looking at.
- **[Ask the person first](https://holonlabs.ai/docs/#answer-a-confirmation)**, in the browser's dialog or in your own, when a function wants a confirmation.
- **[Stay up to date](https://holonlabs.ai/docs/#live-updates).** On the web, a page can watch a read or subscribe to events instead of asking again and again.
- **[Start work that outlives it](https://holonlabs.ai/docs/#tasks).** On the web, a page can start a long task, and the person can come back for the result.
- **[Send and show files](https://holonlabs.ai/docs/#files).** On the web, a page can also send a file that the person picked.

## Learn more

- [Build an app](https://holonlabs.ai/docs/build-an-app/), a tutorial
- [Pages](https://holonlabs.ai/docs/#pages) in the documentation
- [API reference](https://holon-sh.github.io/sdk-ui/), with every function, option and type of this package
- [Discord](https://discord.gg/jXExyBdy), for questions and what you're building
