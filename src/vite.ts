/**
 * The Vite plugin that builds an app's page.
 *
 * @module holon-ui/vite
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { defaultClientConditions, type Plugin } from "vite";

/** Options for {@link holon}. Paths are relative to the project directory. */
export interface HolonOptions {
  /**
   * The page's HTML entry file (or files, when `mcp` is `false`), inside a subdirectory of the project. The first
   * entry's directory becomes Vite's `root` unless Vite's config sets one.
   *
   * @defaultValue `"ui/index.html"`
   */
  input?: string | string[];
  /**
   * Where the web page is written. Must not equal or contain the project directory, Vite's `root`, or `input`.
   *
   * @defaultValue `"dist/web"`
   */
  outDir?: string;
  /**
   * Whether `vite build` also writes the single-file MCP Apps view to `dist/mcp`. Set to `false` for a web-only app.
   *
   * @defaultValue `true`
   */
  mcp?: boolean;
}

function real(target: string): string {
  const abs = resolve(target);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(real(parent), basename(abs));
}

const outside = (rel: string) => rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
const contains = (outer: string, inner: string) => !outside(relative(outer, inner));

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

const player = `<!doctype html>
<meta charset="utf-8">
<style>html,body,video{margin:0;width:100%;height:100%;background:#000}video{object-fit:contain}</style>
<video src="./og.mp4" poster="./og.png" autoplay loop muted playsinline></video>
`;

/**
 * Builds the page twice in one `vite build`: as a web page, and as the view that MCP Apps hosts show.
 *
 * ```ts
 * import { defineConfig } from "vite";
 * import { holon } from "holon-ui/vite";
 *
 * export default defineConfig({ plugins: [holon()] });
 * ```
 *
 * The page is `ui/index.html`. The web page goes to `dist/web`. The view goes to `dist/mcp`, as one HTML file with its
 * scripts, styles and images inside, because a host loads nothing beside it. Pass {@link HolonOptions} to change `input`,
 * `outDir`, or set `mcp: false` for a web-only app. The build fails if something can't go inside, and warns about files of
 * the public folder that the view names, which it won't have.
 *
 * The plugin also tells search engines and agents about the app, from the `server.json` beside `ui` or else from what its
 * code declares:
 *
 * - Both pages describe the app in [JSON-LD](https://schema.org/WebApplication), unless `index.html` does.
 * - The web page gets the tags of a link preview when `server.json` has a `websiteUrl` and the public folder an `og.png`.
 *   With an `og.mp4` too, the preview plays it. Tags that `index.html` has are kept.
 * - The web page's text is in `index.md` too, for readers of Markdown, unless the public folder has that file.
 *
 * Under `holon dev` nothing is built. The project's own Vite serves the page, so a save shows in the open page at once. A
 * view that is open in a host updates too. It gets each change through the host, so it needs no network access.
 */
export function holon(options: HolonOptions = {}): Plugin[] {
  const { input = "ui/index.html", outDir = "dist/web", mcp = true } = options;
  let declaration = "";
  let generated = "";
  let publicDir = "";
  let projectDir = "";
  let entries = ["index.html"];
  const readServer = async (): Promise<ServerDetail | undefined> =>
    existsSync(declaration) ? JSON.parse(readFileSync(declaration, "utf8")) : existsSync(generated) ? (await import(`data:text/javascript;base64,${readFileSync(generated, "base64")}`)).default : undefined;
  const isPublic = (name: string) => publicDir !== "" && existsSync(join(publicDir, name));
  return [{
    name: "holon:linked-data",
    configResolved(config) {
      const project = projectDir || dirname(config.root);
      declaration = join(project, "server.json");
      generated = join(project, "generated/holon-ui/server.mjs");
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
        const publish = (fileName: string, source: string) => isPublic(fileName) || fileName in bundle || this.emitFile({ type: "asset", fileName, source });
        const domino: { createDocument(html: string): Document } = createRequire(import.meta.url)("@mixmark-io/domino");
        const server = await readServer();
        const png = server?.websiteUrl && isPublic("og.png") ? readFileSync(join(publicDir, "og.png")) : undefined;
        // https://www.w3.org/TR/png-3/#5PNG-file-signature
        if (png && png.toString("latin1", 0, 16) !== "\x89PNG\r\n\x1a\n\0\0\0\rIHDR") this.error("holon-ui/vite found no PNG image in og.png");

        for (const name of entries) {
          const page = bundle[name];
          if (page?.type !== "asset" || typeof page.source !== "string") continue;
          const document = domino.createDocument(page.source);
          const title = server?.title || document.title || server?.name;

          if (png && server?.websiteUrl) {
            const size = (tag: string) => ({ [`${tag}:width`]: png.readUInt32BE(16), [`${tag}:height`]: png.readUInt32BE(20) });
            const base = server.websiteUrl.replace(/(\/+(index\.html)?)?([?#].*)?$/, "/");
            const video = isPublic("og.mp4");
            const own = new Set(Array.from(document.querySelectorAll("meta"), meta => meta.getAttribute("property") ?? meta.getAttribute("name")));
            const tags = Object.entries({
              "og:type": "website",
              "og:url": name === "index.html" ? base : `${base}${name}`,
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
            }).filter(([tag]) => !own.has(tag.split(":", 2).join(":")));
            const html = tags.map(([tag, content]) => `\n    <meta ${tag.startsWith("og:") ? "property" : "name"}="${tag}" content="${String(content).replace(/[&"]/g, character => `&#${character.charCodeAt(0)};`)}" />`).join("");
            page.source = page.source.replace(/(?=<\/head>)|(?<=<\/title>)(?![^]*<\/head>)/i, () => html);
            if (video) publish("og-player.html", player);
          }

          if (name === "index.html") {
            for (const element of document.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]')) element.remove();
            const content = document.querySelector("main") ?? document.body;
            const { default: TurndownService } = await import("turndown");
            const converted = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" }).turndown(content);
            const markdown = /^#+ [^]*?\n\n[^#]/m.test(converted) ? converted : server && [`# ${title}`, server.description, server.websiteUrl].filter(Boolean).join("\n\n");
            if (markdown) publish("index.md", `${markdown}\n`);
          }
        }
      },
    },
  }, {
    name: "holon",
    // A built page names its files relatively, so it works at any path. A development server needs the path it serves at.
    config: (userConfig, { command }) => {
      projectDir = resolve(process.cwd());
      const inputs = Array.isArray(input) ? input : [input];
      if (inputs.length === 0) throw new Error("holon-ui/vite requires at least one HTML input");
      if (Array.isArray(input) && mcp) throw new Error("holon-ui/vite supports multiple inputs only when mcp is false");
      const resolvedRoot = userConfig.root !== undefined ? resolve(projectDir, userConfig.root) : dirname(resolve(projectDir, inputs[0]!));
      const resolvedInputs = options.input !== undefined ? inputs.map(file => resolve(projectDir, file)) : [join(resolvedRoot, "index.html")];
      const [realProject, realRoot] = [real(projectDir), real(resolvedRoot)];
      const rootRel = relative(realProject, realRoot);
      if (rootRel === "" || outside(rootRel)) {
        throw new Error(`holon-ui/vite requires the page root to be a subdirectory of the project, not "${userConfig.root ?? inputs[0]}"`);
      }
      const realInputs = resolvedInputs.map(real);
      entries = realInputs.map((realInput, i) => {
        const inputRel = relative(realRoot, realInput);
        if (inputRel === "" || outside(inputRel)) {
          throw new Error(`holon-ui/vite requires input "${inputs[i]}" to be inside the page root`);
        }
        return inputRel.replaceAll("\\", "/");
      });
      const resolvedOutDir = userConfig.build?.outDir !== undefined ? resolve(resolvedRoot, userConfig.build.outDir) : resolve(projectDir, outDir);
      const protectedDirs = [realProject, realRoot, ...realInputs];
      const guardOutDir = (dir: string, label: string, extra: string[] = []) => {
        const realDir = real(dir);
        if ([...protectedDirs, ...extra].some(target => contains(realDir, target))) {
          throw new Error(`holon-ui/vite refuses ${label} because emptying it would delete project, page, or build files`);
        }
        return realDir;
      };
      const realOutDir = guardOutDir(resolvedOutDir, `outDir "${userConfig.build?.outDir ?? outDir}"`);
      const mcpOutDir = resolve(projectDir, "dist/mcp");
      if (mcp) guardOutDir(mcpOutDir, 'MCP output "dist/mcp"', [realOutDir, join(realOutDir, entries[0]!)]);
      const customInput = entries.length === 1 && entries[0] === "index.html" ? undefined : entries.length === 1 ? join(resolvedRoot, entries[0]!) : entries.map(e => join(resolvedRoot, e));
      return {
        root: relative(projectDir, resolvedRoot),
        ...(command === "build" && { base: "./" }),
        ...(mcp && { builder: {} }),
        build: {
          outDir: resolvedOutDir,
          emptyOutDir: userConfig.build?.emptyOutDir ?? true,
          ...(customInput && { rolldownOptions: { input: customInput } }),
        },
        ...(mcp && {
          environments: {
            mcp: {
              consumer: "client",
              resolve: { conditions: ["mcp-app", ...defaultClientConditions] },
              build: {
                outDir: mcpOutDir,
                copyPublicDir: false,
                assetsInlineLimit: () => true,
                rolldownOptions: {
                  ...(customInput && { input: customInput }),
                  output: { codeSplitting: false },
                },
              },
            },
          },
        }),
      };
    },
    ...(mcp && {
      applyToEnvironment: ({ name }) => name === "mcp",
      generateBundle: {
        order: "post",
        handler(_, bundle) {
          const entry = entries[0]!;
          const { [entry]: page, ...files } = bundle;
          if (page?.type !== "asset" || typeof page.source !== "string") return this.error(`holon-ui/vite builds the view from ${input}`);
          const entryDir = posix.dirname(entry);
          for (const [name, file] of Object.entries(files)) {
            const rel = posix.relative(entryDir, name);
            const href = rel.startsWith("../") ? rel : `./${rel}`;
            const url = page.source.indexOf(`"${href}"`);
            const inlined = file.type === "chunk"
              ? `<script type="module">${file.code.replaceAll("<!--", "\\x3C!--")}`
              : typeof file.source === "string" ? `<style>${file.source.replaceAll("</", "<\\/")}</style>` : undefined;
            if (url < 0 || inlined === undefined) this.error(`holon-ui/vite cannot inline ${name} into the view, which a host loads as one HTML file; import a worker with ?worker&inline`);
            const startTag = page.source.slice(page.source.lastIndexOf("<", url), page.source.indexOf(">", url) + 1);
            page.source = page.source.replace(startTag, () => inlined);
            delete bundle[name];
          }
          const paths = page.source.replace(/<(meta|link(?![^>]*stylesheet))\b[^>]*>/g, "").matchAll(/["'`(](?:\.{0,2}\/)+([\w-][^"'`()?#]*)/g);
          const missing = new Set(Array.from(paths, ([, path]) => path!).filter(isPublic));
          if (missing.size) this.warn(`holon-ui/vite leaves ${[...missing].join(", ")} out of the view, which a host loads as one HTML file; import what the view needs instead of naming it in the public folder`);
          if (entry !== "index.html") {
            delete bundle[entry];
            this.emitFile({ type: "asset", fileName: "index.html", source: page.source });
          }
        },
      },
    }),
  }];
}
