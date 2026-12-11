import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

describe("W84-PLUGINS-P3 opencode goQuota zod/mini bundle contract", () => {
  it("imports zod/mini instead of full zod in goQuota.ts", () => {
    const source = readFileSync(join(here, "goQuota.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']zod(?:\/[^"']+)?["']/u);
  });
});
