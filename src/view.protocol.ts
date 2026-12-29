// What the development view and the page server say to each other. A view may use no network, but every MCP Apps host
// lets it read its app's resources, so it asks for everything in the query of its own resource:
//
//   ui://page?at=<at>      A ViewUpdate: what changed since the one that carried <at>, or all of the page without one.
//                          The answer waits for a change, and comes back with the same <at> when none comes for long.
//   ui://page?send=<json>  Hands the server a message for Vite's hot channel, such as import.meta.hot.send makes.
import type { HotPayload } from "vite";

/** A module as Vite's module runner evaluates it, under its URL in Vite's module graph. */
export interface ViewModule {
  url: string;
  id: string;
  file: string | null;
  code: string;
}

export interface ViewPage {
  /** The page's document, without the module scripts and stylesheets that the entries are. */
  html: string;
  /** The URLs of the modules that the document runs, in order. */
  entries: string[];
  /** The path that Vite puts before a module's URL where one module imports another. */
  base: string;
}

/** What the page's frame starts from. */
export type ViewStart = Omit<ViewPage, "html"> & { modules: ViewModule[] };

export interface ViewUpdate {
  at: string;
  /** Replaces the page that runs, which has none yet or cannot take the change. */
  page?: ViewPage;
  /** The modules that a page has to run again. Those whose code is still the same have only their URL. */
  modules: (ViewModule | Pick<ViewModule, "url">)[];
  /** Vite's updates for the page that runs. */
  payloads: HotPayload[];
  /** Why the source as it is now does not run. */
  error?: string;
}

/** The URL in Vite's module graph for the URL that a module imports, which has the base before it and a mark of when the module changed. */
export function moduleUrl(url: string, base: string): string {
  if (!url.startsWith(base)) return url;
  const [path, query = ""] = url.slice(base.length - 1).split(/\?(.*)/s);
  const kept = query.split("&").filter(part => part !== "" && part !== "import" && !/^t=\d+$/.test(part));
  return kept.length ? `${path}?${kept.join("&")}` : path!;
}

// https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements
export const inlineScript = (code: string): string => code.replaceAll("</script", "<\\/script").replaceAll("<!--", "\\x3C!--");
