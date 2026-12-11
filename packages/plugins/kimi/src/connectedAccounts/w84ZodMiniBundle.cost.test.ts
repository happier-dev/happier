import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildKimiSelectedModelConfig } from "./models.js";
import { parseKimiNodeCredentials } from "./nativeCredentials.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("W84-PLUGINS-P3 kimi connectedAccounts zod/mini UI bundle contract", () => {
  it("imports zod/mini instead of full zod across UI-bearing connectedAccounts modules and hoists runtime schemas", () => {
    for (const file of ["models.ts", "nativeCredentials.ts", "runtime.ts"]) {
      const source = readFileSync(join(here, file), "utf8");
      expect(source, file).not.toMatch(/from\s+["']zod(?:\/[^"']+)?["']/u);
    }
    const runtimeSource = readFileSync(join(here, "runtime.ts"), "utf8");
    // Runtime schemas hoisted to module scope rather than rebuilt inside async handlers
    expect(runtimeSource).not.toMatch(/async\s+parseSuccess[\s\S]*?z\.object\(/u);
    expect(runtimeSource).not.toMatch(/async\s+refresh[\s\S]*?z\.object\(/u);
  });

  it("preserves exact parsing behavior on valid and invalid Kimi payloads", () => {
    const cfg = buildKimiSelectedModelConfig(
      { data: [{ id: "k2", limit: { context: "128000" }, reasoning: { type: "both" } }] },
      "https://api.kimi.ai/coding/v1",
    );
    expect(cfg.default_model).toBe("kimi-code/k2");
    expect(() => buildKimiSelectedModelConfig({ data: [{ id: "", limit: { context: -1 } }] }, "https://api.kimi.ai/coding/v1")).toThrow();

    const creds = parseKimiNodeCredentials({ access_token: "a", refresh_token: "r", expires_at: 100 });
    expect(creds.expiresAtMs).toBe(100_000);
    expect(() => parseKimiNodeCredentials({ access_token: "", refresh_token: "r", expires_at: -1 })).toThrow();
  });
});
