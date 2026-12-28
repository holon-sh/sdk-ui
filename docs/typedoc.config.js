const pages = (kind, module, names) =>
  Object.fromEntries(names.map(name => [name, `https://holon-sh.github.io/sdk-ts/${kind}/${module}.${name}.html`]));

/** @type {Partial<import("typedoc").TypeDocOptions>} */
export default {
  name: "Holon page SDK",
  tsconfig: "tsconfig.json",
  entryPoints: ["../src/runtime.web.ts", "../src/vite.ts", "../src/files.ts"],
  readme: "index.md",
  out: "dist",
  includeVersion: true,
  hostedBaseUrl: "https://holon-sh.github.io/sdk-ui/",
  favicon: "https://holonlabs.ai/favicon.ico",
  navigation: { includeCategories: true, compactFolders: false },
  navigationLinks: {
    Docs: "https://holonlabs.ai/docs/",
    GitHub: "https://github.com/holon-sh/sdk-ui",
    npm: "https://www.npmjs.com/package/holon-ui",
  },
  categoryOrder: ["Connecting", "The connected page", "*"],
  sort: ["kind", "source-order"],
  excludeExternals: true,
  excludeReferences: true,
  // Types that only the generated code names stay out of the pages.
  validation: { notExported: false },
  treatWarningsAsErrors: true,
  externalSymbolLinkMappings: {
    "holon-sh": {
      ...pages("types", "holon-sh", ["Accept", "File", "MaxSize"]),
      ...pages("types", "holon-sh_runtime", ["AppClient", "AsData", "CallMetadata", "CallOptions", "SessionClient", "ToolResult", "Tools"]),
      ...pages("interfaces", "holon-sh_runtime", ["EndpointBinding", "Server", "Untyped"]),
    },
    "@modelcontextprotocol/client": { "*": "https://ts.sdk.modelcontextprotocol.io/v2/api/@modelcontextprotocol/client/" },
    "@modelcontextprotocol/ext-apps": {
      App: "https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html",
      "*": "https://apps.extensions.modelcontextprotocol.io/api/modules/app.html",
    },
    vite: { "*": "https://vite.dev/guide/api-plugin" },
  },
};
