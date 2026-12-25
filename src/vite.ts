import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import TurndownService from "turndown";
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

const domino: { createDocument(html: string): Document } = createRequire(import.meta.url)("@mixmark-io/domino");
const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
const player = `<!doctype html>
<meta charset="utf-8">
<style>html,body,video{margin:0;width:100%;height:100%;background:#000}video{object-fit:contain}</style>
<video src="./og.mp4" poster="./og.png" autoplay loop muted playsinline></video>
`;

/** Builds the page in ui/index.html twice in one vite build: the web page into dist/web, and into dist/mcp the MCP Apps view, one self-contained HTML file whose holon-ui calls its app through the host. A view that would need a file beside it fails the build. Both describe the app in JSON-LD from the server.json beside ui, or without one from the identity its code declares, unless the page carries its own. The web page also gets the link-preview tags it lacks when server.json has a websiteUrl and the public folder an og.png, with an og.mp4 beside it played in the preview, and an index.md for readers of Markdown, unless the public folder has one. */
export function holon(): Plugin[] {
  let declaration = "";
  let generated = "";
  let publicDir = "";
  const readServer = async (): Promise<ServerDetail | undefined> =>
    existsSync(declaration) ? JSON.parse(readFileSync(declaration, "utf8")) : existsSync(generated) ? (await import(`data:text/javascript;base64,${readFileSync(generated, "base64")}`)).default : undefined;
  const isPublic = (name: string) => publicDir !== "" && existsSync(join(publicDir, name));
  return [{
    name: "holon:linked-data",
    configResolved(config) {
      declaration = join(dirname(config.root), "server.json");
      generated = join(dirname(config.root), "generated/holon-ui/server.mjs");
      publicDir = config.publicDir;
    },
    // Puts in each page a JSON-LD data block (https://www.w3.org/TR/json-ld11/#embedding-json-ld-in-html-documents)
    // mapping server.json to a schema.org WebApplication (https://schema.org/WebApplication), unless the page has one.
    // Escaping "<" keeps the text free of "<!--" and "</script" (https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements).
    async transformIndexHtml(html) {
      const server = await readServer();
      if (!server || /<script\b[^>]*\stype\s*=\s*["']?application\/ld\+json\b/i.test(html)) return [];
      const { name, title, description, version, websiteUrl, icons, repository } = server;
      const children = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "WebApplication",
        identifier: name,
        name: title,
        description,
        softwareVersion: version,
        url: websiteUrl,
        image: icons?.map(icon => icon.src),
        sameAs: repository?.url,
      }).replaceAll("<", "\\u003c");
      return [{ tag: "script", attrs: { type: "application/ld+json" }, children, injectTo: "head" }];
    },
  }, {
    name: "holon:previews",
    applyToEnvironment: ({ name }) => name === "client",
    generateBundle: {
      order: "post",
      async handler(_, bundle) {
        const page = bundle["index.html"];
        if (page?.type !== "asset" || typeof page.source !== "string") return;
        const publish = (fileName: string, source: string) => isPublic(fileName) || fileName in bundle || this.emitFile({ type: "asset", fileName, source });
        const document = domino.createDocument(page.source);
        const server = await readServer();
        const title = server?.title || document.title || server?.name;

        if (server?.websiteUrl && isPublic("og.png")) {
          const png = readFileSync(join(publicDir, "og.png"));
          // https://www.w3.org/TR/png-3/#5PNG-file-signature
          if (png.toString("latin1", 0, 16) !== "\x89PNG\r\n\x1a\n\0\0\0\rIHDR") this.error("holon-ui/vite found no PNG image in og.png");
          const size = (name: string) => ({ [`${name}:width`]: png.readUInt32BE(16), [`${name}:height`]: png.readUInt32BE(20) });
          const base = server.websiteUrl.replace(/(\/+(index\.html)?)?([?#].*)?$/, "/");
          const video = isPublic("og.mp4");
          const own = new Set(Array.from(document.querySelectorAll("meta"), meta => meta.getAttribute("property") ?? meta.getAttribute("name")));
          const tags = Object.entries({
            "og:type": "website",
            "og:url": base,
            "og:title": title,
            "og:description": server.description,
            "og:image": `${base}og.png`,
            ...size("og:image"),
            "twitter:card": video ? "player" : "summary_large_image",
            ...(video && {
              "og:video": `${base}og.mp4`,
              "og:video:type": "video/mp4",
              "twitter:player": `${base}og-player.html`,
              ...size("twitter:player"),
            }),
          }).filter(([name]) => !own.has(name.split(":", 2).join(":")));
          const html = tags.map(([name, content]) => `\n    <meta ${name.startsWith("og:") ? "property" : "name"}="${name}" content="${String(content).replace(/[&"]/g, character => `&#${character.charCodeAt(0)};`)}" />`).join("");
          page.source = page.source.replace(/(?=<\/head>)|(?<=<\/title>)(?![^]*<\/head>)/i, () => html);
          if (video) publish("og-player.html", player);
        }

        for (const element of document.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]')) element.remove();
        const content = document.querySelector("main") ?? document.body;
        const converted = turndown.turndown(content);
        const markdown = /^#+ [^]*?\n\n[^#]/m.test(converted) ? converted : server && [`# ${title}`, server.description, server.websiteUrl].filter(Boolean).join("\n\n");
        if (markdown) publish("index.md", `${markdown}\n`);
      },
    },
  }, {
    name: "holon",
    // A built page names its files relatively, so it works at any path. A development server needs the path it serves at.
    config: (_, { command }) => ({
      root: "ui",
      ...(command === "build" && { base: "./" }),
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
        const paths = page.source.replace(/<(meta|link(?![^>]*stylesheet))\b[^>]*>/g, "").matchAll(/["'`(]\.{0,2}\/([\w-][^"'`()?#]*)/g);
        const missing = new Set(Array.from(paths, ([, path]) => path!).filter(isPublic));
        if (missing.size) this.warn(`holon-ui/vite leaves ${[...missing].join(", ")} out of the view, which a host loads as one HTML file; import what the view needs instead of naming it in the public folder`);
      },
    },
  }];
}
