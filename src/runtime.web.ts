/**
 * What a page uses to call its app. The page takes `connect` from `#holon-ui`, which `holon types generate` writes for its
 * app, and the types here have names for what that returns.
 *
 * ```ts
 * import { connect } from "#holon-ui";
 * import { CallError } from "holon-ui/runtime";
 *
 * const form = document.querySelector("form")!;
 * const answer = document.querySelector("output")!;
 *
 * const { app } = await connect();
 *
 * form.addEventListener("submit", async event => {
 *   event.preventDefault();
 *   try {
 *     const { cents } = await app.price_of({ item: String(new FormData(form).get("item")) });
 *     answer.value = `${cents} cents`;
 *   } catch (error) {
 *     if (!(error instanceof CallError)) throw error;
 *     answer.value = error.message;
 *   }
 * });
 * ```
 *
 * A call that the app refuses, or that fails there, throws a `CallError`. Its `message` is what the app says, so it can
 * be shown.
 *
 * The same page runs in two places: on the web, and inside an MCP Apps host such as Claude or ChatGPT, beside the answer of
 * a function that has `page`. {@link Page} has what differs.
 *
 * | | On a web page | Inside a host |
 * | --- | --- | --- |
 * | Call a function, read a resource | Yes | Yes |
 * | Start a task, watch, subscribe, list tools, upload a `Blob` | Yes | No |
 * | Sign in (`signInURL`) and sign out (`signOut`) | Yes | No |
 * | Call a task and wait for it | To its end | As long as the host waits. One that doesn't know tasks returns the job at once, so call a task that has a `result` with `tools.call` |
 * | Who asks the person before a function with `confirm` runs | The page | The host |
 * | Whose agent gets the page's own `tools` | The browser's, through WebMCP | The host's |
 *
 * `#holon-ui` also has [`createApps`](https://holonlabs.ai/docs/reference/typescript/runtime#bindApps), for a page
 * that calls other apps too, each at an `endpoint` that the page gives.
 *
 * `holon-ui/runtime` also exports these from `holon-sh/runtime`, where their pages are:
 * [`CallError`](https://holonlabs.ai/docs/reference/typescript/holon-sh#CallError),
 * [`AppClient`](https://holonlabs.ai/docs/reference/typescript/runtime#AppClient),
 * [`Task`](https://holonlabs.ai/docs/reference/typescript/runtime#Task),
 * [`TaskProgress`](https://holonlabs.ai/docs/reference/typescript/runtime#TaskProgress),
 * [`Event`](https://holonlabs.ai/docs/reference/typescript/runtime#Event) and
 * [the others](https://holonlabs.ai/docs/reference/typescript/runtime).
 *
 * @module holon-ui/runtime
 */
// holon-ui/runtime for a web page, a document of its own: package.json resolves to it unless the build sets mcp-app.
// The page calls its app over HTTP, and the browser's agent, if any, learns every tool through WebMCP, because nothing
// else tells it about them. https://webmachinelearning.github.io/webmcp/#dom-document-modelcontext
import { Client, getDisplayName, StreamableHTTPClientTransport, type Tool, type ToolAnnotations } from "@modelcontextprotocol/client";
import { bindApps, CallError, type AppClient, type ElicitHandler, type EndpointBinding, type Identity, type ToolCallOptions, type Untyped } from "holon-sh/runtime";
import { validate, type AnyPageTool, type Runtime } from "./page.js";

export { bindApps, CallError } from "holon-sh/runtime";
export { isSignInRequired } from "./page.js";
export type { AppClient, AuthProvider, CallMetadata, CallOptions, Contract, ElicitHandler, EndpointBinding, Event, EventSource, EventSubscribeOptions, Identity, Returned, Server, Task, TaskProgress, ToolCallOptions, ToolResult, Tools, Untyped } from "holon-sh/runtime";
export type { Connect, ConnectOptions, HostCallOptions, HostClient, HostFunction, Opened, Page, PageTool } from "./page.js";
type ModelContextTool = WebMCP.ModelContextTool;

/**
 * Connects a page to its app. The generated `#holon-ui` calls it with the app, and a page calls the `connect` from there,
 * which is a {@link Connect}.
 *
 * @category Connecting
 */
export const connect: Runtime = async ({ identity, own, contract, endpoint }, { tools = {}, web = { endpoint } } = {}) => {
  const binding = { ...web, endpoint: new URL(web.endpoint, location.origin) };
  const client = bindApps(identity, { [own]: contract }, { [own]: binding })[own];
  const lifetime = new AbortController();
  const context = globalThis.document?.modelContext;
  // Offering tools is secondary to the page working: the page does not wait for it, and a failure is only reported.
  // Aborting the lifetime unregisters every tool. https://webmachinelearning.github.io/webmcp/#dom-modelcontext-registertool
  if (context) {
    const { signal } = lifetime;
    // An agent gets results as MCP has them, so its client doesn't know what the app's functions return.
    const agent = bindApps(identity, { [own]: contract && { ...contract, returns: {} } }, { [own]: binding })[own];
    const register = (tool: ModelContextTool) => context.registerTool(tool, { signal }).catch(error => console.warn(`WebMCP did not accept the tool ${tool.name}:`, error));
    for (const [name, tool] of Object.entries<AnyPageTool>(tools)) void register(pageTool(name, tool));
    void agentTools(identity, binding, signal).then(
      listed => {
        const contractedNames = contract && new Set(contract.tools.map(tool => tool.name));
        for (const tool of listed) {
          // MCP Apps: a tool whose visibility omits "model" must not reach the agent; absent means ["model", "app"].
          // https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#resource-discovery
          // A typed client calls only its contract's tools.
          if (contractedNames && !contractedNames.has(tool.name)) continue;
          const ui = tool._meta?.ui;
          const visibility = typeof ui === "object" && ui !== null && "visibility" in ui ? ui.visibility : undefined;
          if (visibility != null && (!Array.isArray(visibility) || !visibility.includes("model"))) continue;
          // Nor is a tool offered whose server lists its files anyway.
          if (JSON.stringify(tool.inputSchema).includes('"x-mcp-file":')) continue;
          void register(serverTool(own, agent, tool));
        }
      },
      error => signal.aborted || console.warn(`Could not list the tools of ${own} for WebMCP:`, error),
    );
  }
  const resource = binding.endpoint.href;
  const signInURL = (returnTo = `${location.pathname ?? ""}${location.search ?? ""}`) => {
    const query = new URLSearchParams(returnTo ? { resource, returnTo } : { resource });
    return `/.well-known/holon/login?${query}`;
  };
  const signOut = () => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/.well-known/holon/logout";
    form.target = "_top";
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "resource";
    input.value = resource;
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
  };
  return Object.freeze({ app: asking(client), view: undefined, opened: undefined, signInURL, signOut, close: async () => lifetime.abort() });
};

const dialog: ElicitHandler = params => {
  if (params.mode === "url") return;
  const [field, ...others] = Object.entries(params.requestedSchema?.properties ?? {});
  if (!field) {
    if (typeof globalThis.confirm !== "function") return;
    return globalThis.confirm(params.message) ? { action: "accept", content: {} } : { action: "decline" };
  }
  const [name, schema] = field;
  if (others.length > 0 || schema.type !== "string" || "enum" in schema || "oneOf" in schema || typeof globalThis.prompt !== "function") return;
  const typed = globalThis.prompt(schema.title ? `${params.message}\n${schema.title}` : params.message);
  return typed === null ? { action: "decline" } : { action: "accept", content: { [name]: typed } };
};

type Ask = (input?: Record<string, unknown>, options?: ToolCallOptions) => unknown;
const ask = (run: Ask): Ask => (input, options) => run(input, { ...options, elicit: options?.elicit ?? dialog });

// A function asks before it runs, whether it is called or started as a task.
function asking(client: AppClient<Untyped>): AppClient<Untyped> {
  const asks = Object.entries(client as object).map(([name, call]) => [name, typeof call !== "function" ? call
    : Object.assign(ask(call), call, call.start && { start: ask(call.start) })]);
  return Object.freeze(Object.assign(Object.create(null), Object.fromEntries(asks)));
}

function pageTool(name: string, { description, inputSchema, outputSchema, annotations, execute }: AnyPageTool): ModelContextTool {
  return {
    name, title: annotations?.title, description, annotations: hints(annotations),
    inputSchema: inputSchema?.["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
    outputSchema: outputSchema?.["~standard"].jsonSchema.output({ target: "draft-2020-12" }),
    execute: async (input, { signal }) => {
      const result = await execute(inputSchema ? await validate(inputSchema, input, `arguments for ${name}`) : {}, { signal });
      return outputSchema ? validate(outputSchema, result, `output for ${name}`) : result;
    },
  };
}

function serverTool(own: string, client: AppClient<Untyped>, tool: Tool): ModelContextTool {
  return {
    // MCP lets a tool go without a description; WebMCP requires one.
    name: tool.name, title: tool.title ?? tool.annotations?.title, description: tool.description || getDisplayName(tool),
    inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: hints(tool.annotations),
    execute: async (input, { signal }) => {
      const run = Reflect.get(client, tool.name);
      if (run?.task) {
        // WebMCP has no tasks, so the agent's call lasts until the task has ended.
        const ended = await run(input, { signal });
        return tool.outputSchema ? ended : ended.content;
      }
      const result = await client.tools.call({ name: tool.name, arguments: input }, { signal });
      // An agent can only supply arguments, so it cannot answer a question the server asks back.
      if (result.resultType === "input_required" || result.isError) throw new CallError(own, tool.name, result);
      return result.structuredContent ?? result.content;
    },
  };
}

// MCP's hints default to the cautious reading (not read-only, destructive, open-world); WebMCP's all default to false.
// So each MCP hint is read with its own default, then translated, and an unannotated tool stays consequential.
// https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations
// https://webmachinelearning.github.io/webmcp/#dictdef-toolannotations
function hints(annotations?: ToolAnnotations): ModelContextTool["annotations"] {
  const readOnlyHint = annotations?.readOnlyHint === true;
  return { readOnlyHint, consequentialHint: !readOnlyHint && annotations?.destructiveHint !== false, untrustedContentHint: annotations?.openWorldHint !== false };
}

// The app's tools as its server lists them for a client that shows forms and knows tasks, as the one that calls them does, and
// that takes no files, because an agent writes arguments as tokens: the server leaves out optional file arguments and the
// tools that need one.
// https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md
async function agentTools(identity: Identity, { endpoint, authProvider, fetch }: EndpointBinding, signal: AbortSignal): Promise<Tool[]> {
  const client = new Client(identity, { capabilities: { elicitation: { form: {} }, extensions: { "io.modelcontextprotocol/tasks": {} } }, versionNegotiation: { mode: "auto" } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { authProvider, fetch, requestInit: { credentials: "include", redirect: "error" } }), { signal });
    return (await client.listTools(undefined, { signal })).tools;
  } finally {
    await client.close();
  }
}
