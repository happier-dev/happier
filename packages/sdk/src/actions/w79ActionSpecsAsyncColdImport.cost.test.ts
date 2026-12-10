import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("W79 actionSpecsAsync & loadPublicActionSpec cold-import contracts", () => {
  it("actionSpecsAsync does not eagerly value-import ActionIdSchema from actionIds", () => {
    const src = readFileSync(resolve(process.cwd(), "../protocol/src/actions/actionSpecsAsync.ts"), "utf8");
    expect(src).not.toMatch(/^import\s+(?!type\b)[^;]*ActionIdSchema[^;]*from\s+[\x27"]\.\/actionIds\.js[\x27"]/m);
  });

  it("loadPublicActionSpec does not cache a module-level Promise around dynamic import()", () => {
    const src = readFileSync(resolve(process.cwd(), "src/actions/loadPublicActionSpec.ts"), "utf8");
    expect(src).not.toMatch(/asyncLoaderModulePromise\s*\?\?=\s*import\(/);
  });
});
