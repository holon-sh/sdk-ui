import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/** The members of a server.json (https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json) that describe the app to a reader of its page. */
interface ServerDetail {
  name: string;
  title?: string;
  description: string;
  version: string;
  websiteUrl?: string;
  icons?: { src: string }[];
  repository?: { url: string };
}

/** The app as a schema.org WebApplication (https://schema.org/WebApplication), whose properties are server.json's members; JSON leaves out those it does not declare. */
function webApplication({ name, title, description, version, websiteUrl, icons, repository }: ServerDetail) {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    identifier: name,
    name: title,
    description,
    softwareVersion: version,
    url: websiteUrl,
    image: icons?.map(icon => icon.src),
    sameAs: repository?.url,
  };
}

/** Puts in each page a JSON-LD data block (https://www.w3.org/TR/json-ld11/#embedding-json-ld-in-html-documents) describing the app that the server.json beside ui declares, unless the page has one of its own. Escaping "<" keeps the text free of "<!--" and "</script" (https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements). */
function linkedData(): Plugin {
  let project = "";
  return {
    name: "holon:linked-data",
    configResolved: ({ root }) => void (project = dirname(root)),
    transformIndexHtml(html) {
      const declaration = join(project, "server.json");
      if (!existsSync(declaration) || /<script\b[^>]*\stype\s*=\s*["']?application\/ld\+json\b/i.test(html)) return [];
      const children = JSON.stringify(webApplication(JSON.parse(readFileSync(declaration, "utf8")))).replaceAll("<", "\\u003c");
      return [{ tag: "script", attrs: { type: "application/ld+json" }, children, injectTo: "head" }];
    },
  };
}

/** Builds the page in ui/index.html twice in one vite build: the web page into dist/web, and into dist/mcp the MCP Apps view, one self-contained HTML file whose holon-ui calls its app through the host. A view that would need a file beside it fails the build. Both describe the app in JSON-LD from the server.json beside ui, unless the page carries its own. */
export function holon(): Plugin[] {
  return [linkedData(), {
    name: "holon",
    config: () => ({
      root: "ui",
      base: "./",
      builder: {},
      build: { outDir: "../dist/web", emptyOutDir: true },
      environments: {
        mcp: {
          consumer: "client",
          build: {
            outDir: "../dist/mcp",
            copyPublicDir: false,
            assetsInlineLimit: () => true,
            rolldownOptions: { output: { codeSplitting: false } },
          },
        },
      },
    }),
    applyToEnvironment: ({ name }) => name === "mcp",
    resolveId: { order: "pre", handler: id => (id === "holon-ui/runtime" ? `${import.meta.dirname}/runtime.host.js` : null) },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const { "index.html": page, ...files } = bundle;
        if (page?.type !== "asset" || typeof page.source !== "string") return this.error("holon-ui/vite builds the view from ui/index.html");
        for (const [name, file] of Object.entries(files)) {
          const url = page.source.indexOf(`"./${name}"`);
          const inlined = file.type === "chunk"
            ? `<script type="module">${file.code.replaceAll("<!--", "\\x3C!--")}`
            : typeof file.source === "string" ? `<style>${file.source.replaceAll("</", "<\\/")}</style>` : undefined;
          if (url < 0 || inlined === undefined) this.error(`holon-ui/vite cannot inline ${name} into the view, which a host loads as one HTML file; import a worker with ?worker&inline`);
          const startTag = page.source.slice(page.source.lastIndexOf("<", url), page.source.indexOf(">", url) + 1);
          page.source = page.source.replace(startTag, () => inlined);
          delete bundle[name];
        }
      },
    },
  }];
}
