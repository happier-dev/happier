import { afterEach, describe, expect, it, vi } from "vitest";

describe("targetedOperationValidation W64 cold-import cost & sessionReadSet parity", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/actions/executor/sessionTargets");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.resetModules();
  }, 30_000);

  it("validates targeted operation inputs and sessionReadSet results without eagerly loading sessionTargets or actionSpecs", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/executor/sessionTargets", () => {
      throw new Error("targetedOperationValidation must not eagerly import @happier-dev/protocol/actions/executor/sessionTargets");
    });
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("targetedOperationValidation must not eagerly import @happier-dev/protocol/actions/actionSpecs");
    });

    const { validateTargetedOperationInput, validateTargetedOperationResult } = await import("./targetedOperationValidation.js");

    const protocol = {
      input: {
        kind: "protocolSchema" as const,
        schema: {
          safeParse: (value: unknown) => (value && typeof value === "object" ? { success: true as const, data: value } : { success: false as const }),
        },
      },
      resultSchema: {
        safeParse: (value: unknown) => (value && typeof value === "object" && "ok" in value ? { success: true as const, data: value } : { success: false as const }),
      },
    } as never;

    expect(validateTargetedOperationInput(protocol, { target: { sessionIds: ["s1"] } })).toEqual({
      ok: true,
      value: { target: { sessionIds: ["s1"] } },
    });

    const declaration = { field: "target.sessionIds.*", cardinality: "many" as const };
    const allRefused = {
      kind: "sessionReadSet",
      result: null,
      failures: [
        { sessionId: "s1", result: { ok: false, errorCode: "session_target_unavailable", error: "session_target_unavailable" } },
        { sessionId: "s2", result: { ok: false, errorCode: "session_target_unavailable", error: "session_target_unavailable" } },
      ],
    };
    expect(validateTargetedOperationResult(protocol, allRefused, {
      declaration,
      input: { target: { sessionIds: [" s1 ", "s2"] } },
    })).toEqual({ ok: true, value: allRefused });

    // Missing refusal for s2 must fail closed against resultSchema.
    const partialRefused = {
      kind: "sessionReadSet",
      result: null,
      failures: [
        { sessionId: "s1", result: { ok: false, errorCode: "session_target_unavailable", error: "session_target_unavailable" } },
      ],
    };
    expect(validateTargetedOperationResult(protocol, partialRefused, {
      declaration,
      input: { target: { sessionIds: ["s1", "s2"] } },
    })).toEqual({
      ok: false,
      result: {
        ok: false,
        errorCode: "plugin_targeted_operation_result_invalid",
        error: "Targeted operation result does not match the target protocol",
      },
    });
  }, 30_000);
});
