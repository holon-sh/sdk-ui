import { defineConfig } from "vite";
import { holon } from "@holon-sh/ui/vite";

export default defineConfig({ plugins: [holon()], html: { cspNonce: "page" } });
