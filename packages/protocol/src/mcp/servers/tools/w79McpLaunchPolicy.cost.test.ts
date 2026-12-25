import { describe, expect, it, vi } from "vitest";
import { projectMcpToolLaunchPolicyV1 } from "./resolveMcpToolDecisionV1.js";

describe("W79 MCP launch policy projection cost contract", () => {
  it("projects launch policy in a single pass without intermediate Object.fromEntries or Map/Set", () => {
    const snapshot = {
      v: 1 as const,
      updatedAt: 1,
      tools: Array.from({ length: 40 }, (_, i) => ({
        name: `tool_${i}`,
        annotations: { readOnlyHint: i % 2 === 0 },
      })),
    };
    const policy = {
      default: "allow_read_only" as const,
      overrides: {
        tool_1: "allow" as const,
        tool_2: "off" as const,
        extra_override: "deny" as const,
      },
    };
    const fromEntriesSpy = vi.spyOn(Object, "fromEntries");
    try {
      const res = projectMcpToolLaunchPolicyV1({ policy, snapshot, permissionMode: "default" });
      expect(res.unlisted).toBe("ask");
      expect(res.tools.tool_0).toBe("allow");
      expect(res.tools.tool_1).toBe("allow");
      expect(res.tools.tool_2).toBe("off");
      expect(res.tools.tool_3).toBe("ask");
      expect(res.tools.extra_override).toBe("deny");
      // Once, for the result itself: tool names come from the server, so `__proto__` must stay an entry.
      expect(fromEntriesSpy).toHaveBeenCalledTimes(1);
    } finally {
      fromEntriesSpy.mockRestore();
    }
  });
});
