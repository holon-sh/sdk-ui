import type { App, AppOptions } from "@modelcontextprotocol/ext-apps";
import { UnauthorizedError, type StandardSchemaV1, type StandardSchemaWithJSON, type ToolAnnotations } from "@modelcontextprotocol/client";
import type { AppClient, AsData, CallMetadata, CallOptions, Contract, EndpointBinding, Identity, Preparable, Server, SessionClient, ToolResult, Tools, Untyped } from "holon-sh/runtime";

/**
 * A tool that the page offers to an agent. It runs in the browser and acts on what the person is looking at.
 *
 * ```ts
 * import { connect } from "#holon-ui";
 * import { z } from "zod";
 *
 * const search = document.querySelector<HTMLInputElement>("#search")!;
 *
 * await connect({
 *   tools: {
 *     filter_items: {
 *       description: "Show only the items whose name has a text in it.",
 *       inputSchema: z.object({ text: z.string() }),
 *       annotations: { destructiveHint: false, openWorldHint: false },
 *       execute: ({ text }) => {
 *         search.value = text;
 *         search.dispatchEvent(new Event("input"));
 *       },
 *     },
 *   },
 * });
 * ```
 *
 * @typeParam S The type of `inputSchema`.
 * @typeParam O The type of `outputSchema`.
 * @category Connecting
 */
export interface PageTool<S = undefined, O = undefined> {
  /** Tells the agent what the tool does. It must not be empty. */
  description: string;
  /** Checks the agent's arguments, such as a Zod 4 object. Without one the tool takes no arguments. */
  inputSchema?: S & StandardSchemaWithJSON;
  /** Describes and checks the object that `execute` returns, such as a Zod 4 object. */
  outputSchema?: O & StandardSchemaWithJSON;
  /** MCP's hints, such as that the tool changes nothing. Without any an agent takes it for one that may destroy something. */
  annotations?: ToolAnnotations;
  /**
   * Runs the tool, with the checked arguments. The agent gets the JSON value that it returns, or the message of what it
   * throws. `signal` aborts when the agent cancels.
   */
  execute(input: S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Record<string, never>, options: { signal: AbortSignal }): O extends StandardSchemaV1 ? StandardSchemaV1.InferInput<O> | Promise<StandardSchemaV1.InferInput<O>> : unknown;
}
export type AnyPageTool = PageTool<StandardSchemaWithJSON, StandardSchemaWithJSON>;
// S and O are inferred per tool. A tool without a schema leaves its slot unknown, so the slots are unconstrained.
/**
 * What `connect` takes. All of it is optional.
 *
 * @category Connecting
 */
export interface ConnectOptions<S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}> {
  /**
   * Tools of the page by name. Inside an MCP Apps host they are for the host's agent, and on a web page for the browser's,
   * through [WebMCP](https://webmachinelearning.github.io/webmcp/). A name must not be that of one of the app's functions.
   * On a web page the browser's agent gets the app's functions too. The host's agent has those already.
   */
  tools?: { [K in keyof S]: PageTool<S[K], O[K & keyof O]> } & { [K in keyof O]: { outputSchema?: O[K] & StandardSchemaWithJSON } };
  /**
   * Options of the ext-apps `App` that connects the page to an MCP Apps host, and the transport for it. `autoResize`, which
   * tells the host the page's height, is on unless it is set to `false`. Not used on a web page.
   */
  view?: AppOptions & { transport?: Parameters<App["connect"]>[0] };
  /**
   * Where a web page finds the app, when that is not `/mcp/<app>` on the page's own origin. A relative `endpoint` starts at
   * the page's origin. Not used inside a host.
   */
  web?: EndpointBinding;
}
/**
 * The options of a call through an MCP Apps host.
 *
 * @category The connected page
 */
export type HostCallOptions = Pick<CallOptions, "signal" | "timeout">;
/**
 * A function of the page's own app, called through an MCP Apps host.
 *
 * @category The connected page
 */
export interface HostFunction<I, O> extends Preparable<I> {
  (...input: [...Parameters<Preparable<I>["prepare"]>, options?: HostCallOptions]): Promise<O>;
}
/**
 * The page's own app, called through an MCP Apps host: each function under its name, `tools.call` for the whole MCP result,
 * and the app's `resources`. A host passes on JSON alone, so a function that takes a file can't be given a `Blob` here.
 *
 * @typeParam S What the app offers, as the generated `#holon-ui` writes it.
 * @category The connected page
 */
export type HostClient<S extends Server> = {
  readonly [K in keyof Tools<S>]: HostFunction<S["inputs"][K & keyof S["inputs"]], Awaited<ReturnType<Tools<S>[K]>>>;
} & {
  readonly tools: {
    readonly call: <K extends keyof S["inputs"] & string>(request: CallMetadata & { name: K; arguments: AsData<S["inputs"][K]> }, options?: HostCallOptions) => Promise<ToolResult<K extends keyof S["tasks"] ? unknown : K extends keyof S["outputs"] ? S["outputs"][K] : unknown>>;
    readonly prepare: SessionClient<S>["tools"]["prepare"];
  };
  readonly resources: { readonly [U in keyof S["resources"]]: { readonly read: (options?: HostCallOptions) => Promise<S["resources"][U]> } };
};
/**
 * The call that opened the page inside a host. Comparing `tool` tells the types of the other two:
 *
 * ```ts
 * import { connect } from "#holon-ui";
 *
 * const { opened } = await connect();
 *
 * const call = await opened;
 * if (call?.tool === "price_of") document.title = `${call.input.item}: ${call.output.cents} cents`;
 * ```
 *
 * `tool` is `undefined` when the host doesn't say which function it was. Then `output` is the whole MCP result.
 *
 * @typeParam S What the app offers, as the generated `#holon-ui` writes it.
 * @category The connected page
 */
export type Opened<S extends Server> =
  | { [K in keyof Tools<S>]: { tool: K; input: K extends keyof S["inputs"] ? AsData<S["inputs"][K]> : never; output: Awaited<ReturnType<Tools<S>[K]>> } }[keyof Tools<S>]
  | { tool: undefined; input: Record<string, unknown>; output: unknown };
/**
 * What `connect` returns. Check `view` to tell where the page runs:
 *
 * ```ts
 * import { connect } from "#holon-ui";
 *
 * const count = document.querySelector("output")!;
 *
 * const { app, view } = await connect();
 *
 * if (view) {
 *   // Inside a host.
 *   count.value = `${(await app.orders()).length} orders`;
 * } else {
 *   // On a web page, where the answer can stay current.
 *   for await (const orders of app.orders.watch({})) {
 *     count.value = `${orders.length} orders`;
 *   }
 * }
 * ```
 *
 * What only a web page can do, so that TypeScript refuses it until `view` is checked:
 *
 * ```ts
 * import { connect } from "#holon-ui";
 *
 * const { app, view } = await connect();
 *
 * if (!view) {
 *   // Start a task, and come back to it later by its id.
 *   const { id } = await app.export_orders.start();
 *   localStorage.setItem("export", id);
 *   const { csv } = await app.export_orders.task(id).result();
 *   console.log(csv);
 *
 *   // Get the events after a cursor. Save event.cursor to go on from there.
 *   const berlin = { store: "berlin" };
 *   const since = await app.order_placed.now(berlin);
 *   for await (const event of app.order_placed.subscribe(berlin, { since })) {
 *     console.log(event.data.item);
 *   }
 * }
 * ```
 *
 * A web page can also list the app's tools with `app.tools.list()`, and give a `Blob` to a function that takes a file.
 *
 * When a function asks before it runs, a web page shows the question in the browser's own dialog: `confirm` for a yes or no,
 * and `prompt` when there is a text to type. To show one of your own, pass `elicit`:
 *
 * ```ts
 * import { connect } from "#holon-ui";
 *
 * const dialog = document.querySelector("dialog")!;
 * const question = dialog.querySelector("p")!;
 * const typed = dialog.querySelector("input")!;
 *
 * const { app, view } = await connect();
 *
 * if (!view) {
 *   await app.remove({ item: "tea" }, {
 *     elicit: async ({ message }) => {
 *       question.textContent = message; // Stop selling tea?
 *       dialog.showModal();
 *       await new Promise(closed => dialog.addEventListener("close", closed, { once: true }));
 *       if (dialog.returnValue !== "ok") return { action: "decline" };
 *       return { action: "accept", content: { confirmation: typed.value } };
 *     },
 *   });
 * }
 * ```
 *
 * Inside a host the host asks the person, if it can. Otherwise the call fails.
 *
 * @typeParam S What the app offers, as the generated `#holon-ui` writes it.
 * @category The connected page
 */
export type Page<S extends Server> =
  | {
    /** The page's own app. */
    readonly app: HostClient<S>;
    /** The connected ext-apps `App`, for what only a host has, such as its theme. `undefined` on a web page. */
    readonly view: App;
    /** The call that opened the page. It rejects if the call was cancelled or refused. */
    readonly opened: Promise<Opened<S>>;
    /** Sign-in belongs to the host inside an MCP Apps host, so `undefined` here. */
    readonly signInURL: undefined;
    /** Sign-out belongs to the host inside an MCP Apps host, so `undefined` here. */
    readonly signOut: undefined;
    /** Takes back the page's `tools`, and disconnects from the host. */
    close(): Promise<void>;
  }
  | {
    /** The page's own app, called as whoever is signed in on the page. */
    readonly app: AppClient<S>;
    /** The host's `App`, so `undefined` on a web page. */
    readonly view: undefined;
    /** The call that opened the page inside a host, so `undefined` on a web page. */
    readonly opened: undefined;
    /**
     * Same-origin URL that signs the person in to Holon for this app and returns them to `returnTo`,
     * which defaults to the current path and query string.
     */
    signInURL(returnTo?: string): string;
    /** Ends the person's Holon browser session for this app with a top-level POST to `/.well-known/holon/logout`. */
    signOut(): void;
    /**
     * Takes back the tools that the page offered to the browser's agent. A call, a watch or a subscription ends with its own
     * `signal`, and a task goes on by itself.
     */
    close(): Promise<void>;
  };
/**
 * The `connect` of the generated `#holon-ui` module, which knows the page's own app.
 *
 * ```ts
 * import { connect } from "#holon-ui";
 *
 * const { app } = await connect();
 * const { cents } = await app.price_of({ item: "tea" });
 * ```
 *
 * @typeParam S What the app offers, as the generated module writes it.
 * @category Connecting
 */
export type Connect<S extends Server> = <I extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(options?: ConnectOptions<I, O> & { tools?: { [K in keyof S["inputs"]]?: never } }) => Promise<Page<S>>;
export interface OwnApp {
  identity: Identity;
  own: string;
  contract: Contract | null;
  /** The app's MCP endpoint on the page's origin, such as "/mcp/checkout". */
  endpoint: string;
}
export type Runtime = <S extends Record<string, unknown> = {}, O extends Record<string, unknown> = {}>(app: OwnApp, options?: ConnectOptions<S, O>) => Promise<Page<Untyped>>;

/**
 * Reports whether an error from calling an app means the person must sign in or authorize again: an HTTP 401 failure
 * (such as an expired browser session) or an MCP `UnauthorizedError` (including HTTP 401 with a token-only
 * `web.authProvider` or an interactive OAuth re-authorization prompt).
 *
 * @category The connected page
 */
export function isSignInRequired(error: unknown): boolean {
  return error instanceof UnauthorizedError || (error instanceof Error && "status" in error && error.status === 401);
}

export async function validate<T>(schema: StandardSchemaV1<unknown, T>, value: unknown, label: string): Promise<T> {
  const result = await schema["~standard"].validate(value);
  if (result.issues) throw new Error(`Invalid ${label}: ${JSON.stringify(result.issues)}`);
  return result.value;
}
