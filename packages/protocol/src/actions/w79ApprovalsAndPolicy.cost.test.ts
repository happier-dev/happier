import { describe, expect, it, vi } from "vitest";
import { ActionIdSchema } from "./actionIds.js";
import { getActionSpec } from "./actionSpecs.js";
import {
  resolveActionApprovalRouting,
  isApprovalRequiredByActionsSettings,
} from "./actionApprovalPolicy.js";
import { resolveActionSurfaceAvailability } from "./actionSurfaceAvailability.js";
import { ApprovalRequestUpdateSchema } from "../approvals/approvalRequestV1.js";
import {
  decideApprovalRequestTransition,
  settleApprovalRequestActionArgs,
} from "../approvals/approvalRequestTransition.js";

describe("W79 approvals & policy routing cost contracts", () => {
  const settings = {
    v: 1 as const,
    actions: {
      "session.stop": {
        enabledPlacements: [],
        disabledPlacements: [],
        disabledSurfaces: [],
        approvalRequiredSurfaces: ["agent" as const],
        toolExposureModes: {},
      },
    },
  };

  it("resolveActionApprovalRouting, isApprovalRequiredByActionsSettings, and resolveActionSurfaceAvailability avoid ActionIdSchema.safeParse", () => {
    const spy = vi.spyOn(ActionIdSchema, "safeParse");
    try {
      const specSend = getActionSpec("session.message.send");
      const specStop = getActionSpec("session.stop");
      const r1 = resolveActionApprovalRouting({
        actionId: "session.message.send",
        spec: specSend,
        input: { sessionId: "s1", message: "hi" },
        settings,
        context: { surface: "agent", authority: "account_automation" },
      });
      const r2 = resolveActionApprovalRouting({
        actionId: "session.stop",
        spec: specStop,
        input: { sessionId: "s1" },
        settings,
        context: { surface: "agent", authority: "account_automation" },
      });
      expect(r2.required).toBe(true);
      expect(typeof r1.required).toBe("boolean");
      isApprovalRequiredByActionsSettings("session.stop", settings, { surface: "mcp", authority: "account_automation" });
      const avail = resolveActionSurfaceAvailability({ actionId: "session.message.send", surface: "agent", settings });
      expect(avail.available).toBe(true);
      expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("decideApprovalRequestTransition (open -> approved with expectedStatus open) parses ApprovalRequestUpdateSchema at most once", () => {
    const openApproval: any = {
      v: 2,
      status: "open",
      createdAtMs: 1730000000000,
      updatedAtMs: 1730000000000,
      createdBy: { surface: "agent" },
      requestedSurface: "agent",
      actionId: "session.stop",
      actionArgs: { sessionId: "sess_1" },
      summary: "Stop session",
      approval: { flow: "deferred", result: "required" },
      executionOriginV1: {
        v: 1,
        serverId: "srv_1",
        serverIdentityId: "srv_0123456789abcdef0123456789abcdef",
        accountId: "acc_1",
        machineId: "mach_1",
        sessionId: "sess_1",
        actionId: "session.stop",
        requestId: "req_1",
        surface: "agent",
        authority: "account_automation",
        caller: { kind: "host" },
        target: { kind: "session", sessionId: "sess_1" },
      },
    };
    const approvedApproval: any = {
      ...openApproval,
      status: "approved",
      updatedAtMs: 1730000001000,
      decision: { kind: "approve", decidedAtMs: 1730000001000, authority: "present_user" },
    };
    const updateSpy = vi.spyOn(ApprovalRequestUpdateSchema, "safeParse");
    const actionIdSpy = vi.spyOn(ActionIdSchema, "safeParse");
    try {
      const res = decideApprovalRequestTransition(openApproval, approvedApproval, { expectedStatus: "open" });
      expect(res).toEqual({ ok: true, changed: true });
      expect(updateSpy.mock.calls.length).toBeLessThanOrEqual(1);
      settleApprovalRequestActionArgs(openApproval);
      expect(actionIdSpy).toHaveBeenCalledTimes(0);
    } finally {
      updateSpy.mockRestore();
      actionIdSpy.mockRestore();
    }
  });
});
