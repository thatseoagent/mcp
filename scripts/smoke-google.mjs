/**
 * `pnpm smoke:google`: bundles `src/cli/smoke-google.ts` and runs it.
 *
 * Bundled for the reasons `build.mjs` gives for the login command: it is
 * TypeScript sharing the server's modules, and `better-sqlite3` is a native
 * module that has to stay external, which makes the bundle CommonJS.
 *
 * Into `node_modules/.cache` rather than `dist/`, so it never ships in the
 * package and never touches the build a running server is serving from.
 */
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "node_modules", ".cache", "smoke-google", "smoke-google.cjs");

await build({
  entryPoints: [path.join(root, "src/cli/smoke-google.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  external: ["better-sqlite3"],
  logLevel: "error",
});

const result = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { cwd: root, stdio: "inherit" });
process.exitCode = result.status ?? 1;
