import { getDisplayName, type Tool, type ToolAnnotations } from "@modelcontextprotocol/client";
import { bindApps, ToolCallError, type RuntimeClient } from "holon-sh/runtime";
import type { AnyPageTool, Runtime } from "./page.js";

export { bindApps, ToolCallError };
export type { AuthProvider, CallMetadata, CallOptions, Connect, ConnectOptions, Contract, CreateOptions, EndpointBinding, HostCallOptions, HostClient, Identity, Opened, Page, PageTool, RuntimeClient, ToolClient, ToolResult } from "./page.js";

/** Bind the page to its own app on the surface its build chose, and offer every tool to whichever agent is present. Most pages call the generated connect from #holon-ui. */
export const connect: Runtime = async ({ identity, own, contract, endpoint }, { tools = {}, web = { endpoint } } = {}) => {
  const client = bindApps(identity, { [own]: contract }, { [own]: { ...web, endpoint: new URL(web.endpoint, location.origin) } })[own];
  const lifetime = new AbortController();
  const context = globalThis.document?.modelContext;
  if (context) {
    const { signal } = lifetime;
    const register = (tool: ModelContextTool) => context.registerTool(tool, { signal }).catch(error => console.warn(`WebMCP did not accept the tool ${tool.name}:`, error));
    for (const [name, tool] of Object.entries<AnyPageTool>(tools)) void register(pageTool(name, tool));
    void client.listTools({ signal }).then(
      ({ tools: listed }) => {
        const contractedNames = contract && new Set(contract.tools.map(tool => tool.name));
        for (const tool of listed) {
          if (!visibleToModel(tool) || (contractedNames && !contractedNames.has(tool.name))) continue;
          const inputSchema = withoutFiles(tool.inputSchema);
          if (typeof inputSchema === "object" && inputSchema !== null) void register(serverTool(own, client, tool, inputSchema));
        }
      },
      error => signal.aborted || console.warn(`Could not list the tools of ${own} for WebMCP:`, error),
    );
  }
  return Object.freeze({ ...client, view: undefined, opened: undefined, close: async () => { lifetime.abort(); await client.close(); } });
};

function visibleToModel(tool: Tool): boolean {
  const ui = tool._meta?.ui;
  const visibility = typeof ui === "object" && ui !== null && "visibility" in ui ? ui.visibility ?? ["model"] : ["model"];
  return Array.isArray(visibility) && visibility.includes("model");
}

function pageTool(name: string, { description, inputSchema, outputSchema, annotations, execute }: AnyPageTool): ModelContextTool {
  const standard = inputSchema?.["~standard"];
  const output = outputSchema?.["~standard"];
  return {
    name, title: annotations?.title, description, annotations: hints(annotations),
    inputSchema: standard?.jsonSchema.input({ target: "draft-2020-12" }),
    outputSchema: output?.jsonSchema.output({ target: "draft-2020-12" }),
    execute: async (input, { signal }) => {
      const parsed = standard ? await standard.validate(input) : { value: {} };
      if (parsed.issues) throw new Error(`Invalid arguments for ${name}: ${JSON.stringify(parsed.issues)}`);
      const result = await execute(parsed.value, { signal });
      const checked = output ? await output.validate(result) : { value: result };
      if (checked.issues) throw new Error(`Invalid output for ${name}: ${JSON.stringify(checked.issues)}`);
      return checked.value;
    },
  };
}

function serverTool(own: string, client: RuntimeClient, tool: Tool, inputSchema: object): ModelContextTool {
  return {
    name: tool.name, title: tool.title ?? tool.annotations?.title, description: tool.description || getDisplayName(tool),
    inputSchema, outputSchema: tool.outputSchema, annotations: hints(tool.annotations),
    execute: async (input, { signal }) => {
      const result = await client.callTool({ name: tool.name, arguments: input }, { signal });
      if (result.resultType === "input_required" || result.isError) throw new ToolCallError(own, tool.name, result);
      return result.structuredContent ?? result.content;
    },
  };
}

function hints(annotations?: ToolAnnotations): ModelContextTool["annotations"] {
  const readOnlyHint = annotations?.readOnlyHint === true;
  return { readOnlyHint, consequentialHint: !readOnlyHint && annotations?.destructiveHint !== false, untrustedContentHint: annotations?.openWorldHint !== false };
}

const FILE = Symbol("schema requires a file");
const NULL_ONLY = Symbol("schema only permits null after stripping files");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function resolvePointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    if (!isRecord(current)) return undefined;
    current = current[decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~")];
  }
  return current;
}

function isNullSchema(node: unknown): boolean {
  return isRecord(node) && node.type === "null" && Object.keys(node).length === 1;
}

function withoutFiles(root: unknown): unknown {
  const visit = (node: unknown, seen: Set<string>): unknown => {
    if (Array.isArray(node)) {
      const items = node.map(item => visit(item, seen));
      if (items.includes(FILE) || items.includes(NULL_ONLY)) return FILE;
      return items;
    }
    if (!isRecord(node)) return node;
    if (Object.hasOwn(node, "x-mcp-file")) return FILE;

    if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
      if (!seen.has(node.$ref)) {
        const target = resolvePointer(root, node.$ref);
        if (target !== undefined) {
          const nextSeen = new Set(seen);
          nextSeen.add(node.$ref);
          const stripped = visit(target, nextSeen);
          if (stripped === FILE || stripped === NULL_ONLY) return stripped;
        }
      }
    }

    const out: Record<string, unknown> = {};
    const required = new Set(Array.isArray(node.required) ? node.required.filter((k): k is string => typeof k === "string") : []);
    let hadProperties = false;
    let strippedAnyProperty = false;
    let remainingProperties = 0;
    let maxItemsCap: number | undefined;

    for (const [key, value] of Object.entries(node)) {
      if ((key === "$defs" || key === "definitions") && isRecord(value)) {
        const defs: Record<string, unknown> = {};
        for (const [defName, defSchema] of Object.entries(value)) {
          const stripped = visit(defSchema, seen);
          if (stripped !== FILE && stripped !== NULL_ONLY) defs[defName] = stripped;
        }
        if (Object.keys(defs).length > 0) out[key] = defs;
        continue;
      }

      if (key === "properties" && isRecord(value)) {
        hadProperties = Object.keys(value).length > 0;
        const props: Record<string, unknown> = {};
        for (const [propName, propSchema] of Object.entries(value)) {
          const stripped = visit(propSchema, seen);
          if (stripped === FILE || stripped === NULL_ONLY) {
            if (required.has(propName)) return FILE;
            strippedAnyProperty = true;
            continue;
          }
          props[propName] = stripped;
          remainingProperties += 1;
        }
        if (hadProperties && strippedAnyProperty && remainingProperties === 0) return FILE;
        out[key] = props;
        continue;
      }

      if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
        let strippedBranch = false;
        const kept: unknown[] = [];
        for (const branch of value) {
          const stripped = visit(branch, seen);
          if (stripped === FILE || stripped === NULL_ONLY) {
            strippedBranch = true;
          } else {
            kept.push(stripped);
          }
        }
        if (kept.length === 0) return FILE;
        if (strippedBranch && kept.every(isNullSchema)) return NULL_ONLY;
        out[key] = kept;
        continue;
      }

      if (key === "allOf" && Array.isArray(value)) {
        const kept = value.map(branch => visit(branch, seen));
        if (kept.includes(FILE) || kept.includes(NULL_ONLY)) return FILE;
        out[key] = kept;
        continue;
      }

      if (key === "prefixItems" && Array.isArray(value)) {
        const kept: unknown[] = [];
        for (const item of value) {
          const stripped = visit(item, seen);
          if (stripped === FILE || stripped === NULL_ONLY) {
            const minItems = typeof node.minItems === "number" ? node.minItems : 0;
            const minContains = node.contains !== undefined ? (typeof node.minContains === "number" ? node.minContains : 1) : 0;
            if (minItems > kept.length || (kept.length === 0 && minContains > 0)) return FILE;
            maxItemsCap = maxItemsCap === undefined ? kept.length : Math.min(maxItemsCap, kept.length);
            break;
          }
          kept.push(stripped);
        }
        if (kept.length > 0) out[key] = kept;
        continue;
      }

      const stripped = visit(value, seen);
      if (stripped === FILE || stripped === NULL_ONLY) return FILE;
      out[key] = stripped;
    }

    if (maxItemsCap !== undefined) {
      out.maxItems = typeof out.maxItems === "number" ? Math.min(out.maxItems, maxItemsCap) : maxItemsCap;
    }

    return out;
  };

  const result = visit(root, new Set());
  return result === FILE || result === NULL_ONLY ? undefined : result;
}
