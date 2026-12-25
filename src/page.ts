import type { App, AppOptions } from "@modelcontextprotocol/ext-apps";
import type { StandardSchemaV1, StandardSchemaWithJSON, ToolAnnotations } from "@modelcontextprotocol/client";
import type { AppClient, CallMetadata, CallOptions, Contract, EndpointBinding, Identity, Server, SessionClient, ToolResult, Tools, Untyped } from "holon-sh/runtime";

/** A tool the page declares. It runs in the browser and acts on what the person is looking at. S and O are its input and output schemas' types. */
export interface PageTool<S = undefined, O = undefined> {
  /** Shown to the agent. Required and non-empty. */
  description: string;
  /** Validates the agent's arguments, such as a Zod 4 object. Without one the tool takes no arguments. */
  inputSchema?: S & StandardSchemaWithJSON;
  /** Describes and validates the object execute returns, such as a Zod 4 object. */
  outputSchema?: O & StandardSchemaWithJSON;
  annotations?: ToolAnnotations;
  /** Receives validated input. Returns a JSON value, or a promise of one; throwing reports failure. signal aborts when the agent cancels. */
  execute(input: S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Record<string, never>, options: { signal: AbortSignal }): O extends StandardSchemaV1 ? StandardSchemaV1.InferInput<O> | Promise<StandardSchemaV1.InferInput<O>> : unknown;
}
export type AnyPageTool = PageTool<StandardSchemaWithJSON, StandardSchemaWithJSON>;
// S and O are inferred per tool. A tool without a schema leaves its slot unknown, so the slots are unconstrained.
export interface ConnectOptions<S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}> {
  /** Page tools by name, offered to the host's agent in an MCP Apps host and to the browser's agent through WebMCP. */
  tools?: { [K in keyof S]: PageTool<S[K], O[K & keyof O]> } & { [K in keyof O]: { outputSchema?: O[K] & StandardSchemaWithJSON } };
  /** The ext-apps App's options in an MCP Apps host, and the transport to connect it with; ignored on a web page. autoResize is on unless set to false. */
  view?: AppOptions & { transport?: Parameters<App["connect"]>[0] };
  /** The app's binding on a web page, in place of the generated one; its endpoint resolves against the page's origin. Ignored in an MCP Apps host. */
  web?: EndpointBinding;
}
/** The call options an MCP Apps host relays. */
export type HostCallOptions = Pick<CallOptions, "signal" | "timeout">;
/** What a view can do with its app S through an MCP Apps host: call its tools with JSON arguments, and read its resources. */
export type HostClient<S extends Server> = {
  readonly [K in keyof Tools<S>]: ((...input: [...Parameters<Tools<S>[K]["prepare"]>, options?: HostCallOptions]) => ReturnType<Tools<S>[K]>) & Pick<Tools<S>[K], "prepare">;
} & {
  readonly tools: Pick<SessionClient<S>["tools"], "prepare"> & {
    readonly call: <K extends keyof S["inputs"] & string>(request: CallMetadata & { name: K; arguments: S["inputs"][K] }, options?: HostCallOptions) => Promise<ToolResult<K extends keyof S["outputs"] ? S["outputs"][K] : unknown>>;
  };
  readonly resources: { readonly [U in keyof S["resources"]]: { readonly read: (options?: HostCallOptions) => Promise<S["resources"][U]> } };
};
/** The tool call that opened a view: typed by its tool, or untyped when the host does not say which tool it was. */
export type Opened<S extends Server> =
  | { [K in keyof S["inputs"] & string]: { tool: K; input: S["inputs"][K]; output: K extends keyof Tools<S> ? Awaited<ReturnType<Tools<S>[K]>> : unknown } }[keyof S["inputs"] & string]
  | { tool: undefined; input: Record<string, unknown>; output: unknown };
/** A page, as a view in an MCP Apps host or as a web page, told apart by view. app is the client of the page's own app S. Only on a web page can app list the app's tools, upload Blobs, watch a resource or subscribe to events. There, a question from a tool called as a function of app goes to the person in the browser's confirm dialog if it takes a yes or no, or its prompt dialog if it takes one text, unless the call passes elicit. close() takes back the tools the page offered to an agent, and closes the view in a host. */
export type Page<S extends Server> =
  | {
    readonly app: HostClient<S>;
    /** The connected ext-apps App, for host-only features. */
    readonly view: App;
    /** The tool call that opened the view, with the output its tool returns. */
    readonly opened: Promise<Opened<S>>;
    close(): Promise<void>;
  }
  | {
    readonly app: AppClient<S>;
    /** Undefined on a web page. */
    readonly view: undefined;
    readonly opened: undefined;
    close(): Promise<void>;
  };
/** connect, narrowed by the generated #holon-ui module to the contract A of the project's own app. A page tool cannot take the name of one of the app's tools. */
export type Connect<A extends Server> = <S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(options?: ConnectOptions<S, O> & { tools?: { [K in keyof A["inputs"]]?: never } }) => Promise<Page<A>>;
export interface OwnApp {
  identity: Identity;
  own: string;
  contract: Contract | null;
  /** The app's MCP endpoint on the page's origin, such as "/mcp/checkout". */
  endpoint: string;
}
export type Runtime = <S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(app: OwnApp, options?: ConnectOptions<S, O>) => Promise<Page<Untyped>>;

export async function validate<T>(schema: StandardSchemaV1<unknown, T>, value: unknown, label: string): Promise<T> {
  const result = await schema["~standard"].validate(value);
  if (result.issues) throw new Error(`Invalid ${label}: ${JSON.stringify(result.issues)}`);
  return result.value;
}
