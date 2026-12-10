import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("W73 @happier-dev/agents cold-import AJV & actionSpecs cut contracts", () => {
  afterEach(() => {
    vi.doUnmock("ajv");
    vi.doUnmock("@happier-dev/protocol/plugins/actions/json-schema-validation");
    vi.doUnmock("@happier-dev/protocol/machines/managed/managedMachineV1");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.resetModules();
  });

  it("imports nativeForkEligibility with 0 AJV and preserves exact fork eligibility semantics", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("nativeForkEligibility must not load ajv"); });
    vi.doMock("@happier-dev/protocol/plugins/actions/json-schema-validation", () => {
      throw new Error("nativeForkEligibility must not load json-schema-validation");
    });
    vi.doMock("@happier-dev/protocol/machines/managed/managedMachineV1", () => {
      throw new Error("nativeForkEligibility must not load managedMachineV1");
    });

    const mod = await import("./session/controls/nativeForkEligibility.js");
    expect(mod.evaluateNativeForkEligibility({
      agentId: "claude",
      metadata: { sessionDirectoryV1: { v: 1, kind: "managed" } },
      forkPoint: { type: "latest" },
      sessionCapabilities: { open: ["fork"], forkWorkspace: "source" },
    })).toEqual({ strategy: "replay", reason: "workspace" });
  }, 30_000);

  it("imports voice preference read/write in bindings/context.ts from sessionVoicePreferenceV1Schema leaf", () => {
    const src = readFileSync(resolve(HERE, "session/state/bindings/context.ts"), "utf8");
    expect(src).toContain("@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1Schema");
    expect(src).not.toMatch(/from\s+["\x27]@happier-dev\/protocol\/sessions\/instructions\/sessionVoicePreferenceV1["\x27]/);
  });

  it("resolves voiceActionSpecs.node with 0 actionSpecs at module load", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("voiceActionSpecs.node must not eagerly load actionSpecs");
    });
    const mod = await import("./voice/voiceActionSpecs.node.js");
    expect(typeof mod.listVoiceToolActionSpecs).toBe("function");
    expect(typeof mod.getVoiceActionFunctionName).toBe("function");
  }, 30_000);
});
