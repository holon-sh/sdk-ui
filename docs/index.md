Every function, option and type of [`@holon-sh/ui`](https://www.npmjs.com/package/@holon-sh/ui), with which a web page calls its
app. To build your first page, start with the [guide](https://holonlabs.ai/docs/), and come here for the details.

```sh
npm install @holon-sh/ui
npm install -D holon-types typescript vite
```

| To | Use |
| --- | --- |
| Call the page's app | {@link "@holon-sh/ui/runtime".Connect | connect}, from the generated `#holon-ui` |
| Start a task, watch, or subscribe | {@link "@holon-sh/ui/runtime".Page | app}, on a web page |
| Tell a web page from a view inside an MCP Apps host | {@link "@holon-sh/ui/runtime".Page | view} |
| Show the answer that opened the page inside a host | {@link "@holon-sh/ui/runtime".Opened | opened} |
| Offer a tool of the page to an agent | {@link "@holon-sh/ui/runtime".PageTool | tools} |
| Ask the person in a dialog of your own | {@link "@holon-sh/ui/runtime".Page | elicit} |
| Handle a call that was refused | [CallError](https://holonlabs.ai/docs/reference/typescript/holon-sh#CallError), from `@holon-sh/ui/runtime` |
| Build the page | {@link "@holon-sh/ui/vite".holon | holon}, from `@holon-sh/ui/vite` |
