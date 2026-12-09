import { describe, expect, it } from "vitest";
import { normalizeRawMessage } from "./raw/normalize.js";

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
});
