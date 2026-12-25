// holon-ui/runtime for a web page, a document of its own: package.json resolves to it unless the build sets mcp-app.
// The page calls its app over HTTP, and the browser's agent, if any, learns every tool through WebMCP, because nothing
// else tells it about them. https://webmachinelearning.github.io/webmcp/#dom-document-modelcontext
import { getDisplayName, type Tool, type ToolAnnotations } from "@modelcontextprotocol/client";
import { bindApps, ToolCallError, type AppClient, type ElicitHandler, type ToolCallOptions, type Untyped } from "holon-sh/runtime";
import { validate, type AnyPageTool, type Runtime } from "./page.js";

export { bindApps, NotATask, TaskCancelled, TaskGone, TaskInterrupted, TaskLimitError, TaskTimedOut, ToolCallError } from "holon-sh/runtime";
export type { AppClient, AuthProvider, CallMetadata, CallOptions, Contract, CreateOptions, ElicitHandler, EndpointBinding, Identity, Returned, Server, Task, TaskStatus, ToolCallOptions, ToolResult, Tools, Untyped } from "holon-sh/runtime";
export type { Connect, ConnectOptions, HostCallOptions, HostClient, Opened, Page, PageTool } from "./page.js";
type ModelContextTool = WebMCP.ModelContextTool;

/** Bind the page to its own app on the surface its build chose, and offer every tool to whichever agent is present. Most pages call the generated connect from #holon-ui. */
export const connect: Runtime = async ({ identity, own, contract, endpoint }, { tools = {}, web = { endpoint } } = {}) => {
  const client = bindApps(identity, { [own]: contract }, { [own]: { ...web, endpoint: new URL(web.endpoint, location.origin) } })[own];
  const lifetime = new AbortController();
  const context = globalThis.document?.modelContext;
  // Offering tools is secondary to the page working: the page does not wait for it, and a failure is only reported.
  // Aborting the lifetime unregisters every tool. https://webmachinelearning.github.io/webmcp/#dom-modelcontext-registertool
  if (context) {
    const { signal } = lifetime;
    const register = (tool: ModelContextTool) => context.registerTool(tool, { signal }).catch(error => console.warn(`WebMCP did not accept the tool ${tool.name}:`, error));
    for (const [name, tool] of Object.entries<AnyPageTool>(tools)) void register(pageTool(name, tool));
    void client.tools.list({ signal }).then(
      listed => {
        const contractedNames = contract && new Set(contract.tools.map(tool => tool.name));
        for (const tool of listed) {
          // MCP Apps: a tool whose visibility omits "model" must not reach the agent; absent means ["model", "app"].
          // https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#resource-discovery
          // A typed client calls only its contract's tools, and an agent cannot write a file argument.
          if (contractedNames && !contractedNames.has(tool.name)) continue;
          const ui = tool._meta?.ui;
          const visibility = typeof ui === "object" && ui !== null && "visibility" in ui ? ui.visibility : undefined;
          if (visibility != null && (!Array.isArray(visibility) || !visibility.includes("model"))) continue;
          const inputSchema = withoutFiles(tool.inputSchema);
          if (inputSchema) void register(serverTool(own, client, tool, inputSchema));
        }
      },
      error => signal.aborted || console.warn(`Could not list the tools of ${own} for WebMCP:`, error),
    );
  }
  return Object.freeze({ app: asking(client), view: undefined, opened: undefined, close: async () => lifetime.abort() });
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

function serverTool(own: string, client: AppClient<Untyped>, tool: Tool, inputSchema: object): ModelContextTool {
  return {
    // MCP lets a tool go without a description; WebMCP requires one.
    name: tool.name, title: tool.title ?? tool.annotations?.title, description: tool.description || getDisplayName(tool),
    inputSchema, outputSchema: tool.outputSchema, annotations: hints(tool.annotations),
    execute: async (input, { signal }) => {
      const result = await client.tools.call({ name: tool.name, arguments: input }, { signal });
      // An agent can only supply arguments, so it cannot answer a question the server asks back.
      if (result.resultType === "input_required" || result.isError) throw new ToolCallError(own, tool.name, result);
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

// An agent writes arguments as tokens, so it is not shown a file argument (x-mcp-file): an anyOf or oneOf branch or an
// optional property that may hold one is left out, and a tool that still needs one is not exposed.
// https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md#file-arguments
function withoutFiles(root: any): object | undefined {
  if (!JSON.stringify(root).includes('"x-mcp-file":')) return root;
  const { $defs, ...schema } = root;
  const defs = { ...$defs };
  const needsFile = (node: unknown) => {
    const text = JSON.stringify(node);
    return text.includes('"x-mcp-file":') || Array.from(text.matchAll(/"\$(?:dynamicR|r)ef":"(#\/\$defs\/)?([^"]*)"/g)).some(([, local, name]) => !local || !Object.hasOwn(defs, name!));
  };
  const strip = (node: any): any => {
    if (!needsFile(node)) return node;
    const { properties = {}, ...rest } = node;
    for (const union of ["anyOf", "oneOf"].filter(union => rest[union])) {
      rest[union] = rest[union].map(strip).filter((branch: unknown) => branch !== undefined);
      if (!rest[union].length) return undefined;
    }
    if (needsFile(rest)) return undefined;
    const members = Object.entries(properties).map(([name, value]) => ({ name, value: strip(value) }));
    const kept = members.filter(({ value }) => value !== undefined);
    if (members.length && !kept.length || members.some(member => !kept.includes(member) && JSON.stringify(rest).includes(JSON.stringify(member.name)))) return undefined;
    return { ...rest, ...(members.length && { properties: Object.fromEntries(kept.map(({ name, value }) => [name, value])) }) };
  };
  let count;
  do {
    count = Object.keys(defs).length;
    for (const name in defs) if ((defs[name] = strip(defs[name])) === undefined) delete defs[name];
  } while (Object.keys(defs).length < count);
  const kept = strip(schema);
  return kept && { ...kept, ...($defs && { $defs: defs }) };
}
