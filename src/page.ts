import type { App, AppOptions } from "@modelcontextprotocol/ext-apps";
import type { StandardSchemaV1, StandardSchemaWithJSON, ToolAnnotations } from "@modelcontextprotocol/client";
import type { CallMetadata, CallOptions, CompleteResult, EndpointBinding, Identity, Contract, RuntimeClient, ToolClient, ToolResult } from "holon-sh/runtime";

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
type Client = ToolClient<any, any, any, any, any>;
/** Call options supported when relaying through an MCP Apps host. */
export type HostCallOptions = Pick<CallOptions, "signal" | "timeout">;
type WithoutBlobs<T> = Exclude<T, Blob> extends infer U
  ? U extends (infer E)[] ? WithoutBlobs<E>[]
  : U extends object ? { [K in keyof U]: WithoutBlobs<U[K]> }
  : U
  : never;
type HostTool<T> = T extends ((input: infer I, options?: any) => Promise<infer O>) & { readonly prepare: infer P }
  ? ((input: WithoutBlobs<I>, options?: HostCallOptions) => Promise<O>) & { readonly prepare: P }
  : T;
/** Subset of a client C available through an MCP Apps host: JSON-only tool calls with signal/timeout and resource reads. */
export type HostClient<C extends Client> = {
  readonly tools: { readonly [K in keyof C["tools"]]: HostTool<C["tools"][K]> };
  readonly callTool: <K extends keyof C["tools"] & string>(
    request: CallMetadata & {
      name: K;
      arguments: C["tools"][K] extends (input: infer I, ...rest: never[]) => any ? WithoutBlobs<I> : Record<string, unknown>;
    },
    options?: HostCallOptions,
  ) => Promise<ToolResult<C["tools"][K] extends (...args: any[]) => Promise<infer O> ? (O extends CompleteResult<unknown> ? unknown : O) : unknown>>;
  readonly resources: { readonly [U in keyof C["resources"]]: { readonly read: (options?: HostCallOptions) => ReturnType<C["resources"][U]["read"]> } };
};
/** The tool call that opened a view: typed by its tool, or untyped when the host does not say which tool it was. */
export type Opened<C extends Client> =
  | { [K in keyof C["tools"] & string]: C["tools"][K] extends (input: infer I, ...rest: never[]) => Promise<infer O> ? { tool: K; input: I; output: O } : never }[keyof C["tools"] & string]
  | { tool: undefined; input: Record<string, unknown>; output: unknown };
/** The page's own app C, as a view in an MCP Apps host or as a web page, told apart by view. Only a web page can list the app's tools, upload Blobs, watch a resource or subscribe to events. close() also unregisters the page's tools and closes the view. */
export type Page<C extends Client> =
  | (HostClient<C> & {
    close(): Promise<void>;
    /** The connected ext-apps App, for host-only features. */
    readonly view: App;
    /** The tool call that opened the view, with the output its tool returns. */
    readonly opened: Promise<Opened<C>>;
  })
  | (C & {
    /** Undefined on a web page. */
    readonly view: undefined;
    readonly opened: undefined;
  });
/** connect, narrowed by the generated #holon-ui module to the client C of the project's own app. A page tool cannot take the name of one of the app's tools. */
export type Connect<C extends Client> = <S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(options?: ConnectOptions<S, O> & { tools?: { [K in keyof C["tools"]]?: never } }) => Promise<Page<C>>;
export interface OwnApp {
  identity: Identity;
  own: string;
  contract: Contract | null;
  /** The app's MCP endpoint on the page's origin, such as "/mcp/checkout". */
  endpoint: string;
}
export type Runtime = <S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(app: OwnApp, options?: ConnectOptions<S, O>) => Promise<Page<RuntimeClient>>;

export async function validate<T>(schema: StandardSchemaV1<unknown, T>, value: unknown, label: string): Promise<T> {
  const result = await schema["~standard"].validate(value);
  if (result.issues) throw new Error(`Invalid ${label}: ${JSON.stringify(result.issues)}`);
  return result.value;
}
