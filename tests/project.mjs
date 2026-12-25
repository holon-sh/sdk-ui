import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repository = dirname(dirname(fileURLToPath(import.meta.url)));

const projects = [];
// By then the servers that write to the projects are gone.
process.once("exit", () => { for (const project of projects) rmSync(project, { recursive: true, force: true }); });

// Copies the page fixture into a project of its own that has holon-ui and Vite installed, and returns its directory.
export function createProject() {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "holon-ui-")));
  projects.push(project);
  cpSync(join(repository, "tests/fixtures/page"), project, { recursive: true });
  writeFileSync(join(project, "package.json"), JSON.stringify({ type: "module", private: true }));
  // A copy, because Vite treats a package outside node_modules as the project's own source.
  const installed = join(project, "node_modules/holon-ui");
  for (const path of ["package.json", "dist"]) cpSync(join(repository, path), join(installed, path), { recursive: true });
  symlinkSync(join(repository, "node_modules"), join(installed, "node_modules"));
  symlinkSync(join(repository, "node_modules/vite"), join(project, "node_modules/vite"));
  writeFileSync(join(project, "ui/texture.bin"), Buffer.alloc(5000));
  return project;
}
