// holon-ui/runtime for a web page, a document of its own: package.json resolves to it unless the build sets mcp-app.
// The page calls its app over HTTP, and the browser's agent, if any, learns every tool through WebMCP, because nothing
// else tells it about them. https://webmachinelearning.github.io/webmcp/#dom-document-modelcontext
import { fromJsonSchema, getDisplayName, type Tool, type ToolAnnotations } from "@modelcontextprotocol/client";
import { bindApps, ToolCallError, type RuntimeClient } from "holon-sh/runtime";
import { validate, type AnyPageTool, type Runtime } from "./page.js";

export { bindApps, ToolCallError };
export type { AuthProvider, CallMetadata, CallOptions, Contract, CreateOptions, EndpointBinding, Identity, RuntimeClient, ToolClient, ToolResult } from "holon-sh/runtime";
export type { Connect, ConnectOptions, Opened, Page, PageTool } from "./page.js";

/** Bind the page to its own app on the surface its build chose, and offer every tool to whichever agent is present. Most pages call the generated connect from #holon-ui. */
export const connect: Runtime = async ({ identity, own, contract, endpoint }, { tools = {}, batch = false, web = { endpoint } } = {}) => {
  const client = bindApps(identity, { [own]: contract }, { [own]: { ...web, endpoint: new URL(web.endpoint, location.origin) } })[own];
  const lifetime = new AbortController();
  const context = globalThis.document?.modelContext;
  // Offering tools is secondary to the page working: the page does not wait for it, and a failure is only reported.
  // Aborting the lifetime unregisters every tool. https://webmachinelearning.github.io/webmcp/#dom-modelcontext-registertool
  if (context) {
    const { signal } = lifetime;
    const offered = new Map<string, ModelContextTool>();
    const register = (tool: ModelContextTool) => context.registerTool(tool, { signal }).then(() => true, error => console.warn(`WebMCP did not accept the tool ${tool.name}:`, error));
    const offer = async (tool: ModelContextTool) => await register(tool) && offered.set(tool.name, tool);
    const offers = Object.entries<AnyPageTool>(tools).map(([name, tool]) => offer(pageTool(name, tool)));
    const listed = client.listTools({ signal }).then(
      ({ tools: listed }) => {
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
          if (inputSchema) offers.push(offer(serverTool(own, client, tool, inputSchema)));
        }
      },
      error => signal.aborted || console.warn(`Could not list the tools of ${own} for WebMCP:`, error),
    );
    if (batch) listed.then(() => Promise.all(offers)).then(() => offered.size > 0 && register(batchTool(offered)));
  }
  return Object.freeze({ ...client, view: undefined, opened: undefined, close: async () => { lifetime.abort(); await client.close(); } });
};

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

function serverTool(own: string, client: RuntimeClient, tool: Tool, inputSchema: object): ModelContextTool {
  return {
    // MCP lets a tool go without a description; WebMCP requires one.
    name: tool.name, title: tool.title ?? tool.annotations?.title, description: tool.description || getDisplayName(tool),
    inputSchema, outputSchema: tool.outputSchema, annotations: hints(tool.annotations),
    execute: async (input, { signal }) => {
      const result = await client.callTool({ name: tool.name, arguments: input }, { signal });
      // An agent can only supply arguments, so it cannot answer a question the server asks back.
      if (result.resultType === "input_required" || result.isError) throw new ToolCallError(own, tool.name, result);
      return result.structuredContent ?? result.content;
    },
  };
}

function batchTool(offered: Map<string, ModelContextTool>): ModelContextTool {
  const call = { type: "object", properties: { tool: { enum: [...offered.keys()] }, input: { type: "object" } }, required: ["tool", "input"] };
  const inputSchema = { type: "object", properties: { calls: { type: "array", items: call } }, required: ["calls"] };
  const schema = fromJsonSchema<{ calls: { tool: string; input: Record<string, unknown> }[] }>(inputSchema);
  const members = [...offered.values()];
  return {
    name: "call_tools",
    description: "Run several of this page's tools in order, in one call. Stops at the first that fails, and returns the outputs before it and its error.",
    inputSchema,
    annotations: {
      readOnlyHint: members.every(tool => tool.annotations.readOnlyHint),
      consequentialHint: members.some(tool => tool.annotations.consequentialHint),
      untrustedContentHint: members.some(tool => tool.annotations.untrustedContentHint),
    },
    execute: async (input, client) => {
      const outputs = [];
      try {
        for (const { tool, input: args } of (await validate(schema, input, "arguments for call_tools")).calls) {
          client.signal.throwIfAborted();
          outputs.push(await offered.get(tool)!.execute(args, client));
        }
      } catch (error) {
        return { outputs, error: String(error) };
      }
      return { outputs };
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

// An agent writes arguments as tokens, so it is not shown a file argument (x-mcp-file): an anyOf or oneOf branch, an
// optional property or the end of a tuple that needs one is left out, and a tool that still needs one is not exposed.
// https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md#file-arguments
function withoutFiles(root: object): object | undefined {
  const files = new Set<string>();
  const strip = (node: any, pointer: string, keyword?: string, required: string[] = []): any => {
    if (typeof node !== "object" || node === null) return node;
    const named = keyword === "properties" || keyword === "$defs" || keyword === "definitions";
    const members = Object.entries<any>(node).map(([key, value]): [string, any] => {
      const at = `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      const kept = strip(value, at, named ? undefined : key, node.required);
      const onlyNull = kept?.anyOf?.length < value?.anyOf?.length && kept.anyOf.every((branch: any) => branch.type === "null");
      return [key, onlyNull && keyword === "properties" && !required.includes(key) ? void files.add(at) : kept];
    });
    const lost = members.filter(([, value]) => value === undefined).map(([key]) => key);
    const kept = members.filter(([, value]) => value !== undefined);
    const out: any = Array.isArray(node) ? kept.map(([, value]) => value) : Object.fromEntries(kept);
    switch (keyword) {
      case "$defs":
      case "definitions":
        return out;
      case "prefixItems":
        return lost.length ? out.slice(0, Number(lost[0])) : out;
      case "anyOf":
      case "oneOf":
      case "properties":
        if (!lost.length || (kept.length && !lost.some(key => required.includes(key)))) return out;
        break;
      default: {
        if (lost.some(key => key !== "items" || !node.prefixItems) || "x-mcp-file" in node || files.has(decodeURIComponent(String(node.$ref).replace(/%(?![\da-f]{2})/gi, "%25")))) break;
        const end = out.prefixItems?.length;
        if (!lost.length && end === node.prefixItems?.length) return out;
        if (end >= (node.minItems || 1)) return { ...out, maxItems: Math.min(node.maxItems ?? end, end) };
      }
    }
    files.add(pointer);
  };
  let schema, known;
  do {
    known = files.size;
    schema = strip(root, "#");
  } while (files.size > known);
  return schema;
}
