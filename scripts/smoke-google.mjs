/**
 * `pnpm smoke:google`: bundles `src/cli/smoke-google.ts` and runs it.
 *
 * Bundled for the reasons `build.mjs` gives for the login command: it is
 * TypeScript sharing the server's modules, and `better-sqlite3` is a native
 * module that has to stay external, which makes the bundle CommonJS.
 *
 * Into `node_modules/.cache` rather than `dist/`, so it never ships in the
 * package and never touches the build a running server is serving from.
 *
 * Against a throwaway copy of the database for the same reason. run_site_audit
 * records every run, and a smoke run in the Operator's history became the "last
 * time" their next audit was compared with. A copy rather than an empty file,
 * because the Google login lives in it too, and an empty one turns every Google
 * Tool into a basic report that calls Google zero times and still passes.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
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

const configured = process.env.TSA_DB_PATH?.trim();
const real = configured && configured !== "off" ? path.resolve(configured) : path.join(root, "db", "thatseoagent.sqlite");
const scratch = mkdtempSync(path.join(tmpdir(), "tsa-smoke-"));
const copy = path.join(scratch, "smoke.sqlite");
try {
  // SQLite's own backup, not a file copy: the server may be running, and a
  // copied file can miss what is still in its write-ahead log.
  if (existsSync(real)) {
    const source = new Database(real, { readonly: true, fileMustExist: true });
    try {
      await source.backup(copy);
    } finally {
      source.close();
    }
  }
  const result = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, TSA_DB_PATH: copy },
  });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
