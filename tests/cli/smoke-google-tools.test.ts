import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SMOKE_TOOLS } from "@/cli/smoke-google-tools";

const TOOLS_DIR = path.resolve(__dirname, "../../src/tools");

describe("the Tools `pnpm smoke:google` calls", () => {
  it("are every Tool that reads Google with the Operator's login", () => {
    // The list is written out because the smoke test is bundled; this is what
    // stops a new Google Tool from shipping without the smoke test calling it.
    const googleTools = readdirSync(TOOLS_DIR)
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(path.join(TOOLS_DIR, file), "utf8").includes("defineGoogleTool("))
      .map((file) => file.replace(/\.ts$/, ""))
      .sort();

    expect(Object.keys(SMOKE_TOOLS).sort()).toEqual(googleTools);
  });
});
