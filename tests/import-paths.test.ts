import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const ALIASED = ["src", "tests"].map((dir) => path.join(ROOT, dir));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.m?ts$/.test(name) ? [full] : [];
  });
}

/** Every module specifier: `from`, `import()`, `require()` and Vitest's module mocks. */
const SPECIFIER =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\bvi\.(?:mock|doMock|unmock|importActual)(?:<[^>]*>)?\s*\(\s*|\brequire\s*\(\s*|^import\s+)["'](\.\.\/[^"']+)["']/gm;

describe("import paths", () => {
  it("reach outside their own directory through @/ or @tests/, never ../", () => {
    // A `../../lib/x` says how far up this file sits, which changes when the file
    // moves; `@/lib/x` says what it imports. `./` stays for a module's siblings.
    // Paths outside src/ and tests/ (the build scripts) have no alias and stay relative.
    const offenders = ALIASED.flatMap(sourceFiles).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(SPECIFIER)]
        .map((match) => match[1])
        .filter((spec) => {
          const target = path.resolve(path.dirname(file), spec);
          return ALIASED.some((dir) => target.startsWith(dir + path.sep));
        })
        .map((spec) => `${path.relative(ROOT, file)}: ${spec}`),
    );

    expect(offenders).toEqual([]);
  });
});
