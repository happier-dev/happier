import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

describe("W84-PLUGINS-P3 machine-digitalocean zod/mini UI bundle contract", () => {
  it("imports zod/mini instead of full zod in UI-bearing oauth.ts", () => {
    const source = readFileSync(join(here, "oauth.ts"), "utf8");
    expect(source).not.toMatch(/from\s+["']zod(?:\/[^"']+)?["']/u);
  });
});
