Every function, option and type of [`holon-ui`](https://www.npmjs.com/package/holon-ui), with which a web page calls its
app. To build your first page, start with the [guide](https://holonlabs.ai/docs/), and come here for the details.

```sh
npm install holon-ui
npm install -D holon-types typescript vite
```

| To | Use |
| --- | --- |
| Call the page's app | {@link "holon-ui/runtime".Connect | connect}, from the generated `#holon-ui` |
| Start a task, watch, or subscribe | {@link "holon-ui/runtime".Page | app}, on a web page |
| Tell a web page from a view inside an MCP Apps host | {@link "holon-ui/runtime".Page | view} |
| Show the answer that opened the page inside a host | {@link "holon-ui/runtime".Opened | opened} |
| Offer a tool of the page to an agent | {@link "holon-ui/runtime".PageTool | tools} |
| Ask the person in a dialog of your own | {@link "holon-ui/runtime".Page | elicit} |
| Handle a call that was refused | [ToolCallError](https://holonlabs.ai/docs/reference/typescript/runtime#ToolCallError), from `holon-ui/runtime` |
| Build the page | {@link "holon-ui/vite".holon | holon}, from `holon-ui/vite` |
