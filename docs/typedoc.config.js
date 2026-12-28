const pages = (module, names) =>
  Object.fromEntries(names.map(name => [name, `https://holonlabs.ai/docs/reference/typescript/${module}#${name}`]));

/** @type {Partial<import("typedoc").TypeDocOptions & import("typedoc-plugin-markdown").PluginOptions>} */
export default {
  name: "Holon page SDK",
  tsconfig: "tsconfig.json",
  entryPoints: ["../src/runtime.web.ts", "../src/vite.ts", "../src/files.ts"],
  readme: "index.md",
  out: "dist",
  includeVersion: true,
  categoryOrder: ["Connecting", "The connected page", "*"],
  sort: ["kind", "source-order"],
  excludeExternals: true,
  excludeReferences: true,
  // Types that only the generated code names stay out of the pages.
  validation: { notExported: false },
  treatWarningsAsErrors: true,
  externalSymbolLinkMappings: {
    "holon-sh": {
      ...pages("holon-sh", ["Accept", "File", "MaxSize"]),
      ...pages("runtime", ["AppClient", "AsData", "CallMetadata", "CallOptions", "EndpointBinding", "Server", "SessionClient", "ToolResult", "Tools", "Untyped"]),
    },
    "@modelcontextprotocol/client": { "*": "https://ts.sdk.modelcontextprotocol.io/v2/api/@modelcontextprotocol/client/" },
    "@modelcontextprotocol/ext-apps": {
      App: "https://apps.extensions.modelcontextprotocol.io/api/classes/app.App.html",
      "*": "https://apps.extensions.modelcontextprotocol.io/api/modules/app.html",
    },
    vite: { "*": "https://vite.dev/guide/api-plugin" },
  },
  // The website reads the pages in this form.
  plugin: ["typedoc-plugin-markdown"],
  router: "module",
  entryFileName: "index",
  disableSources: true,
  expandObjects: true,
  hideBreadcrumbs: true,
  hideGroupHeadings: true,
  hidePageHeader: true,
  useCustomAnchors: true,
};
