import { describe, expect, it, vi } from "vitest";
import {
  AdmittedRawRecord,
  createRawMessageNormalizationSequenceState,
  normalizeAdmittedRawMessage,
  normalizeAdmittedRawMessageInSequence,
  normalizeRawMessage,
  normalizeRawMessageInSequence,
  parseAdmittedRawRecord,
} from "./raw/normalize.js";
import { rawRecordSchema } from "./raw/schemas.js";

describe("W60-PKGS-P4 session-core cost contracts", () => {
  it("normalizes repeated pending ACP tool-call permissions consistently without per-call schema rebuilding", () => {
    const raw = {
      role: "agent",
      content: {
        type: "acp",
        provider: "claude",
        data: {
          type: "tool-call",
          callId: "call-1",
          name: "Bash",
          input: "{\"command\":\"echo ok\"}",
          permission: {
            id: "call-1",
            status: "pending",
            turnId: "turn-1",
            source: "acp",
            nativeChoices: {
              requirementId: "req-1",
              source: "acp",
              choices: [{ id: "allow", label: "Allow", decision: "approved", scope: "once", response: { approved: true } }],
            },
            nativeChoiceAvailability: [{ choiceId: "allow", allowed: true }],
          },
        },
      },
    };
    for (let i = 0; i < 100; i += 1) {
      const normalized = normalizeRawMessage(`m-${i}`, null, 1000 + i, raw);
      expect(normalized?.role).toBe("agent");
      if (normalized?.role === "agent" && normalized.content[0]?.type === "tool-call") {
        expect(normalized.content[0].input).toEqual({ command: "echo ok" });
        expect(normalized.content[0].permission?.nativeChoiceAvailability).toEqual([{ choiceId: "allow", allowed: true }]);
      }
    }
  });

  it("admits a raw record once and normalizes via AdmittedRawRecord without reparsing while keeping unknown validation intact", () => {
    const codexUserRaw = {
      role: "agent",
      content: {
        type: "codex",
        data: {
          type: "message",
          message: "User prompt forwarded via Codex",
          role: "user",
        },
      },
    };
    const agentToolRaw = {
      role: "agent",
      content: {
        type: "acp",
        provider: "claude",
        data: {
          type: "tool-call",
          callId: "call-admitted",
          name: "Read",
          input: "{\"filePath\":\"a.ts\"}",
        },
      },
    };

    const safeParseSpy = vi.spyOn(rawRecordSchema, "safeParse");
    try {
      const admittedUser = parseAdmittedRawRecord(codexUserRaw);
      const admittedTool = parseAdmittedRawRecord(agentToolRaw);
      expect(admittedUser).toBeInstanceOf(AdmittedRawRecord);
      expect(admittedTool).toBeInstanceOf(AdmittedRawRecord);
      expect(safeParseSpy).toHaveBeenCalledTimes(2);

      // Normalizing admitted handles performs 0 additional rawRecordSchema.safeParse calls.
      const normalizedAdmittedUser = normalizeAdmittedRawMessage("u-1", null, 1_000, admittedUser!, { seq: 1 });
      const seqStateAdmitted = createRawMessageNormalizationSequenceState();
      const normalizedAdmittedTool = normalizeAdmittedRawMessageInSequence(
        { id: "t-1", localId: null, createdAt: 2_000, admitted: admittedTool!, seq: 2 },
        seqStateAdmitted,
      );
      expect(safeParseSpy).toHaveBeenCalledTimes(2);

      // Exact parity with the unknown-input public entrypoints (which continue validating unknown inputs).
      const normalizedUnknownUser = normalizeRawMessage("u-1", null, 1_000, codexUserRaw, { seq: 1 });
      const seqStateUnknown = createRawMessageNormalizationSequenceState();
      const normalizedUnknownTool = normalizeRawMessageInSequence(
        { id: "t-1", localId: null, createdAt: 2_000, raw: agentToolRaw, seq: 2 },
        seqStateUnknown,
      );
      expect(safeParseSpy).toHaveBeenCalledTimes(4);
      expect(normalizedAdmittedUser).toEqual(normalizedUnknownUser);
      expect(normalizedAdmittedUser?.role).toBe("user");
      expect(normalizedAdmittedTool).toEqual(normalizedUnknownTool);

      // Malformed input returns null from parseAdmittedRawRecord and retains error projection on normalizeRawMessage.
      expect(parseAdmittedRawRecord({ role: "agent", content: { type: "invalid" } })).toBeNull();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const malformed = normalizeRawMessage("bad-1", null, 3_000, { role: "user", content: 123 });
        expect(malformed?.role).toBe("user");
      } finally {
        errorSpy.mockRestore();
      }

      // Direct forgery of AdmittedRawRecord is refused.
      expect(() => new AdmittedRawRecord(Symbol("fake"), admittedUser!.record, null)).toThrow(TypeError);
      expect(() => normalizeAdmittedRawMessage("x", null, 1, {} as AdmittedRawRecord)).toThrow(TypeError);
    } finally {
      safeParseSpy.mockRestore();
    }
  });
});
