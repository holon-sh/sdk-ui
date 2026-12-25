// holon-ui/runtime for an MCP Apps view in a host's iframe: package.json resolves to it under the mcp-app condition,
// which the view's build sets. The host is the app's MCP client, so its agent already has the app's tools: the view
// offers it only the page's own tools, and calls its app through the host.
// https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#standard-mcp-messages
import { App } from "@modelcontextprotocol/ext-apps";
import type { BaseContext, CallToolResult, StandardSchemaV1 } from "@modelcontextprotocol/client";
import { bindApps, ToolCallError, type ToolSession, type Untyped } from "holon-sh/runtime";
import { validate, type AnyPageTool, type Opened, type Runtime } from "./page.js";

export { bindApps, NotATask, TaskCancelled, TaskGone, TaskInterrupted, TaskLimitError, TaskTimedOut, ToolCallError } from "holon-sh/runtime";

// An App that stops reporting its size when it closes. ext-apps (2.2.0) goes on watching the document, and each new
// size is a notification the closed transport rejects, with nobody to catch it. Its observer stops without cancelling
// a frame already scheduled, which still measures, so a closed view also drops the report.
class View extends App {
  #stopSizeReports?: () => void;
  // App.connect() calls this when autoResize is on, and discards what it returns.
  override setupSizeChangedNotifications(): () => void {
    return (this.#stopSizeReports = super.setupSizeChangedNotifications());
  }
  override async close(): Promise<void> {
    this.#stopSizeReports?.();
    await super.close();
  }
  override async sendSizeChanged(size: Parameters<App["sendSizeChanged"]>[0]): Promise<void> {
    if (this.transport) await super.sendSizeChanged(size);
  }
}

export const connect: Runtime = async ({ identity, own, contract }, { tools = {}, view: { transport, ...options } = {} } = {}) => {
  const bind = (session: ToolSession) => bindApps(identity, { [own]: contract }, { [own]: { session } })[own];
  // ext-apps turns autoResize on only when it gets no options at all, and without it a host leaves the view at its first height.
  const view = new View({ name: identity.name, version: identity.version }, {}, { autoResize: true, ...options });
  const session: ToolSession = {
    callTool: (request, { signal, timeout } = {}) => view.callServerTool(request, { signal, timeout }),
    readResource: (request, { signal, timeout } = {}) => view.readServerResource(request, { signal, timeout }),
  };
  // Registered before connecting, so the view declares the tools capability in ui/initialize.
  for (const [name, { description, inputSchema, outputSchema, annotations, execute }] of Object.entries<AnyPageTool>(tools)) {
    const run = async (input: unknown, { mcpReq: { signal } }: BaseContext): Promise<CallToolResult> => {
      try {
        const raw = await execute(input, { signal });
        const value = outputSchema ? await validate(outputSchema, raw, `output for ${name}`) : raw;
        if (value === undefined) return { content: [] };
        const structured = typeof value === "object" && value !== null && !Array.isArray(value);
        return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], ...(structured && { structuredContent: value }) };
      } catch (error) {
        // A tool's own failure is a result the agent can read, not a protocol error.
        // https://modelcontextprotocol.io/specification/2026-07-28/server/tools#error-handling
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
    };
    // ext-apps validates input against inputSchema first, and calls a tool without one with the request context alone.
    const listed = outputSchema && { "~standard": { ...outputSchema["~standard"], validate: (value: unknown) => ({ value }) } };
    if (inputSchema) view.registerTool<StandardSchemaV1 | undefined, StandardSchemaV1>(name, { description, inputSchema, outputSchema: listed, annotations }, run);
    else view.registerTool<StandardSchemaV1 | undefined>(name, { description, outputSchema: listed, annotations }, extra => run({}, extra));
  }
  // The host sends the call that opened the view once, right after the handshake, so listen before connecting.
  // https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#data-passing
  const delivered = new Promise<{ input: Record<string, unknown>; result: CallToolResult }>((resolve, reject) => {
    let input = {};
    view.addEventListener("toolinput", params => { input = params.arguments ?? {}; });
    view.addEventListener("toolresult", result => resolve({ input, result }));
    view.addEventListener("toolcancelled", ({ reason }) => reject(new Error(`The tool call that opened the view was cancelled${reason ? `: ${reason}` : "."}`)));
  });
  await view.connect(transport);
  // Replaying the delivered result through the app's own client gives exactly what calling the tool would have: the
  // same output validation and ToolCallError. When the host does not say which tool it was, the call comes as delivered.
  // https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx#host-context-in-mcpuiinitializeresult
  const opened = delivered.then(async ({ input, result }): Promise<Opened<Untyped>> => {
    const tool = view.getHostContext()?.toolInfo?.tool.name;
    const replay = tool && (bind({ ...session, callTool: async () => result }) as object as Record<string, unknown>)[tool];
    return typeof replay === "function" ? { tool, input, output: await replay(input) } as object as Opened<Untyped> : { tool: undefined, input, output: result };
  });
  // A page that never reads opened must not see an unhandled rejection.
  opened.catch(() => {});
  // Closing the view removes its tools from the host.
  return Object.freeze({ app: bind(session), view, opened, close: () => view.close() });
};
