import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("W62-CLI-REG @happier-dev/agents AJV & heavy protocol leaf cut contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1");
    vi.doUnmock("@happier-dev/protocol/providers/selection/v2");
    vi.resetModules();
  });

  it("decouples intent, summaryText, configOptionSchema, metadataReaders, and metadataWriters from heavy AJV protocol barrels", () => {
    for (const rel of [
      "session/state/bindings/intent.ts",
      "session/state/bindings/summaryText.ts",
      "session/controls/configOptionSchema.ts",
      "session/state/metadataReaders.ts",
      "session/state/metadataWriters.ts",
    ]) {
      const src = readFileSync(resolve(HERE, rel), "utf8");
      expect(src, `${rel} must not value-import sessionMetadataSchemasV1`)
        .not.toMatch(/^\s*import\s+(?!type\b)[^;]*from\s+["\x27]@happier-dev\/protocol\/sessions\/metadata\/sessionMetadataSchemasV1["\x27]/m);
      expect(src, `${rel} must not value-import providers/selection/v2`)
        .not.toMatch(/^\s*import\s+(?!type\b)[^;]*from\s+["\x27]@happier-dev\/protocol\/providers\/selection\/v2["\x27]/m);
    }
  });

  it("loads intent, summaryText, configOptionSchema, and metadataReaders with 0 heavy barrel imports and preserves exact parity", async () => {
    let heavyMetadataLoads = 0;
    let heavySelectionV2Loads = 0;
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1", () => {
      heavyMetadataLoads += 1;
      throw new Error("Unexpected eager import of sessionMetadataSchemasV1");
    });
    vi.doMock("@happier-dev/protocol/providers/selection/v2", () => {
      heavySelectionV2Loads += 1;
      throw new Error("Unexpected eager import of providers/selection/v2");
    });

    const [intent, summaryText, configOptionSchema, metadataReaders] = await Promise.all([
      import("./session/state/bindings/intent.js"),
      import("./session/state/bindings/summaryText.js"),
      import("./session/controls/configOptionSchema.js"),
      import("./session/state/metadataReaders.js"),
    ]);

    expect(heavyMetadataLoads).toBe(0);
    expect(heavySelectionV2Loads).toBe(0);

    // summaryText parity
    const legacy = { name: "Legacy Session" };
    expect(summaryText.summaryTextBinding.write(legacy, {
      value: { title: "New", updatedAt: 100, preserveExistingValue: true },
    })).toBe(legacy);

    // intent & metadataReaders V2 selection parity
    const validV2 = {
      v: 2 as const,
      updatedAt: 500,
      ref: { source: "native" as const, agentTargetKey: "agent:codex", modelId: "gpt-5" },
    };
    expect(intent.readModelIntentUpdatedAtFromMetadata({ modelSelectionIntentV2: validV2 } as never)).toBe(500);
    expect(intent.readModelIntentUpdatedAtFromMetadata({ modelSelectionIntentV2: { v: 2, updatedAt: -1 } } as never)).toBe(0);
    expect(metadataReaders.readSessionModelSelectionV2FromMetadata({ modelSelectionIntentV2: validV2 })).toEqual(validV2);
    expect(metadataReaders.readSessionModelSelectionV2FromMetadata({ modelSelectionIntentV2: { v: 99 } })).toBeNull();

    // configOptionSchema parseSessionModesState V2/V1/legacy parity
    expect(configOptionSchema.parseSessionModesState({
      v: 2, agentId: "claude", updatedAt: 10, currentModeId: null,
      availableModes: [{ id: "plan", name: "Plan" }], extraRetired: true,
    })).toEqual({
      v: 2, agentId: "claude", updatedAt: 10, currentModeId: null,
      availableModes: [{ id: "plan", name: "Plan" }],
    });
    expect(configOptionSchema.parseSessionModesState({
      v: 1, provider: "claude", updatedAt: 10, currentModeId: "plan",
      availableModes: [{ id: "plan", name: "Plan" }],
    })).toEqual({
      v: 2, agentId: "claude", updatedAt: 10, currentModeId: "plan",
      availableModes: [{ id: "plan", name: "Plan" }],
    });
    expect(configOptionSchema.parseSessionModesState({ v: 2, agentId: "", updatedAt: -1 })).toBeNull();
  }, 30_000);
});
