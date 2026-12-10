import { afterEach, describe, expect, it, vi } from "vitest";

describe("triage-protocol W68 cold-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/plugin-sdk");
    vi.doUnmock("@happier-dev/plugin-sdk/actions");
    vi.resetModules();
  });

  it("imports listFieldAllocation and root/v1 barrels without @happier-dev/plugin-sdk root or /actions barrel", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/plugin-sdk", () => {
      throw new Error("triage-protocol must not eagerly import @happier-dev/plugin-sdk root barrel");
    });
    vi.doMock("@happier-dev/plugin-sdk/actions", () => {
      throw new Error("triage-protocol must not eagerly import @happier-dev/plugin-sdk/actions barrel (use /actions/external-action-limits)");
    });

    const [allocMod, v1Mod, rootMod] = await Promise.all([
      import("./listFieldAllocation.js"),
      import("./index.js"),
      import("../index.js"),
    ]);

    const fieldBytes = allocMod.deriveTriageListFieldUtf8BytesV1();
    expect(Number.isInteger(fieldBytes)).toBe(true);
    expect(fieldBytes).toBeGreaterThan(0);
    expect(v1Mod.MAX_TRIAGE_TEXT_UTF8_BYTES_V1).toBe(fieldBytes);
    expect(rootMod.TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1).toBe("happier.triage");
  }, 90_000);
});
