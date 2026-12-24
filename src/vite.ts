import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import TurndownService from "turndown";
import type { HtmlTagDescriptor, Plugin } from "vite";

interface ServerDetail {
  name: string;
  title?: string;
  description: string;
  version: string;
  websiteUrl?: string;
  icons?: { src: string }[];
  repository?: { url: string };
}

interface PreviewMedia {
  width: number;
  height: number;
  video: boolean;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEB_ONLY_PUBLIC = new Set(["og.png", "og.mp4", "og-player.html", "index.md", "robots.txt", "favicon.ico"]);

const OG_PLAYER = `<!DOCTYPE html>
<meta charset="utf-8">
<style>html,body,video{margin:0;width:100%;height:100%;background:#000}video{object-fit:contain}</style>
<video src="./og.mp4" poster="./og.png" autoplay loop muted playsinline></video>
`;

function readServer(root: string): ServerDetail | undefined {
  const declaration = join(dirname(root), "server.json");
  if (!existsSync(declaration)) return undefined;
  return JSON.parse(readFileSync(declaration, "utf8")) as ServerDetail;
}

function readPreview(root: string): PreviewMedia | undefined {
  const pngPath = join(root, "public", "og.png");
  if (!existsSync(pngPath)) return undefined;
  const bytes = readFileSync(pngPath);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error(`holon-ui/vite: ${pngPath} is not a valid PNG image`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error(`holon-ui/vite: ${pngPath} has invalid PNG dimensions (${width}x${height})`);
  }
  return { width, height, video: existsSync(join(root, "public", "og.mp4")) };
}

function hasMeta(html: string, attr: "property" | "name", value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${escaped}["']`, "i").test(html);
}

interface DominoElement {
  remove(): void;
}
interface DominoDocument {
  title: string;
  body: DominoElement | null;
  querySelector(selector: string): DominoElement | null;
  querySelectorAll(selector: string): DominoElement[];
}
const domino: { createDocument(html: string): DominoDocument } = createRequire(import.meta.url)("@mixmark-io/domino");
const turndown = new TurndownService({ headingStyle: "atx" }).addRule("pre", {
  filter: "pre",
  replacement: (_, node) => {
    const text = node.textContent ?? "";
    const fence = "`".repeat(text.match(/`+/g)?.reduce((length, run) => Math.max(length, run.length + 1), 3) ?? 3);
    return `\n\n${fence}\n${text}\n${fence}\n\n`;
  },
});

function markdownFromHtml(html: string): { title?: string; body: string } {
  const document = domino.createDocument(html);
  const title = document.title.trim() || undefined;
  for (const element of document.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]')) element.remove();
  const target = document.querySelector("main") ?? document.body;
  const body = target ? turndown.turndown(target as unknown as TurndownService.Node).trim() : "";
  return { title, body };
}

function titleFromHtml(html: string): string | undefined {
  return domino.createDocument(html).title.trim() || undefined;
}

/** Builds the page in ui/index.html twice in one vite build: the web page into dist/web (with static JSON-LD, validated Open Graph preview tags, and an index.md twin), and into dist/mcp the MCP Apps view, one self-contained HTML file whose holon-ui calls its app through the host. */
export function holon(): Plugin[] {
  let root = "";
  return [{
    name: "holon:metadata",
    configResolved: config => void (root = config.root),
    transformIndexHtml(html) {
      const server = readServer(root);
      const tags: HtmlTagDescriptor[] = [];
      // Puts in each page a JSON-LD data block (https://www.w3.org/TR/json-ld11/#embedding-json-ld-in-html-documents)
      // mapping server.json to a schema.org WebApplication (https://schema.org/WebApplication), unless the page has one.
      // Escaping "<" keeps the text free of "<!--" and "</script" (https://html.spec.whatwg.org/multipage/scripting.html#restrictions-for-contents-of-script-elements).
      if (server && !/<script\b[^>]*\stype\s*=\s*["']?application\/ld\+json\b/i.test(html)) {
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
        tags.push({ tag: "script", attrs: { type: "application/ld+json" }, children, injectTo: "head" });
      }
      // Vite's types leave out the environment, which only a build has. Vite 6 passes no this.
      const isMcp = (this as { environment?: { name: string } } | undefined)?.environment?.name === "mcp";
      const preview = isMcp ? undefined : readPreview(root);
      const base = server?.websiteUrl?.replace(/\/+$/, "");
      if (preview && base) {
        const title = server?.title || titleFromHtml(html) || server?.name || "";
        const description = server?.description || "";
        const meta: Array<["property" | "name", string, string]> = [
          ["property", "og:type", "website"],
          ["property", "og:url", `${base}/`],
          ...(title ? [["property", "og:title", title] as ["property", string, string]] : []),
          ...(description ? [["property", "og:description", description] as ["property", string, string]] : []),
          ["property", "og:image", `${base}/og.png`],
          ["property", "og:image:width", String(preview.width)],
          ["property", "og:image:height", String(preview.height)],
          ["name", "twitter:card", preview.video ? "player" : "summary_large_image"],
          ["name", "twitter:image", `${base}/og.png`],
          ...(preview.video ? [
            ["property", "og:video", `${base}/og.mp4`] as ["property", string, string],
            ["property", "og:video:type", "video/mp4"] as ["property", string, string],
            ["property", "og:video:width", String(preview.width)] as ["property", string, string],
            ["property", "og:video:height", String(preview.height)] as ["property", string, string],
            ["name", "twitter:player", `${base}/og-player.html`] as ["name", string, string],
            ["name", "twitter:player:width", String(preview.width)] as ["name", string, string],
            ["name", "twitter:player:height", String(preview.height)] as ["name", string, string],
          ] : []),
        ];
        for (const [attr, key, content] of meta) {
          if (!hasMeta(html, attr, key)) {
            tags.push({ tag: "meta", attrs: { [attr]: key, content }, injectTo: "head" });
          }
        }
      }
      return tags;
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        if (this.environment?.name === "mcp") return;
        const server = readServer(root);
        const preview = readPreview(root);
        if (preview?.video && !existsSync(join(root, "public", "og-player.html")) && !("og-player.html" in bundle)) {
          this.emitFile({ type: "asset", fileName: "og-player.html", source: OG_PLAYER });
        }
        if (!existsSync(join(root, "public", "index.md")) && !("index.md" in bundle)) {
          const page = bundle["index.html"];
          const html = page?.type === "asset" && typeof page.source === "string" ? page.source : "";
          const { title, body } = html ? markdownFromHtml(html) : { title: undefined, body: "" };
          if (body) {
            this.emitFile({ type: "asset", fileName: "index.md", source: `${body}\n` });
          } else {
            const heading = server?.title || title || server?.name;
            if (heading) {
              const lines = [`# ${heading}`];
              if (server?.description) lines.push("", server.description);
              if (server?.websiteUrl) lines.push("", server.websiteUrl);
              this.emitFile({ type: "asset", fileName: "index.md", source: `${lines.join("\n")}\n` });
            }
          }
        }
      },
    },
  }, {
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
    buildStart() {
      const publicDir = join(root, "public");
      if (!existsSync(publicDir)) return;
      const dropped = readdirSync(publicDir).filter(name => !name.startsWith(".") && !WEB_ONLY_PUBLIC.has(name));
      if (dropped.length > 0) {
        this.warn(`holon-ui/vite: ui/public/ contains files not copied into dist/mcp (${dropped.join(", ")}); import assets needed by the MCP Apps view so Vite inlines them.`);
      }
    },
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
