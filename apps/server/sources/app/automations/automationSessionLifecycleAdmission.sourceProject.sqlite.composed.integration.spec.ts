import { randomUUID } from "node:crypto";
import { evaluateApprovalProfileSessionAttentionAutoDecisionV1 } from "@happier-dev/protocol/actions/approvalProfiles";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { updateSessionAgentState } from "@/app/session/sessionWriteService";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { buildWorkflowActionContext } from "../../../../cli/src/daemon/workflows/workflowActionContext";
import { claimAutomationRun } from "./automationClaimService";
import { automationRunCauseSelect } from "./automationPersistenceSelect";
import { decodeAutomationRunCause } from "./automationRunCauseCodec";
import {
    createSessionLifecycleTrigger as trigger,
    createSourceSession as source,
    sessionLifecycleTestServerId as serverId,
} from "./automationSessionLifecycleAdmission.testkit";

describe("Session lifecycle Automation source Project", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-lifecycle-source-project-",
            sqliteConnectionLimit: 2,
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);
    beforeEach(() => harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: serverId }));
    afterAll(async () => await harness.close());

    it("persists source Project through userActionRequired admission and claim", async () => {
        const sourceProjectId = `project-source-${randomUUID()}`;
        const current = await source({ projectKey: sourceProjectId });
        const attached = await trigger({
            ...current,
            workflow: true,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
        });
        const before = await db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        });
        const admitted = await updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: before.agentStateVersion,
            agentStateCiphertext: "{}",
            userActionRequiredOccurrences: [{
                requestId: `request-${current.suffix}`,
                sourceTurnId: current.turnId,
                requestKind: "user_action",
                occurredAt: Date.now(),
                followEvent: { kind: "needs_you", type: "decision" },
            }],
        });
        expect(admitted).toMatchObject({ ok: true });
        if (!admitted.ok) throw new Error("Expected source Project occurrence admission to succeed");

        const persisted = await db.automationRun.findFirstOrThrow({
            where: { triggerId: attached.id },
            select: automationRunCauseSelect,
        });
        expect.soft(decodeAutomationRunCause(persisted)).toMatchObject({
            triggerKind: "sessionLifecycle",
            evidence: { event: "userActionRequired", sourceProjectId },
        });

        const assignment = await db.automationAssignment.findFirstOrThrow({
            where: { automationId: attached.automationId },
        });
        const claimed = await claimAutomationRun({
            accountId: current.accountId,
            machineId: assignment.machineId,
            leaseDurationMs: 60_000,
        });
        expect(claimed.run).not.toBeNull();
        if (claimed.run === null) throw new Error("Expected admitted source Project Run to claim");
        const claimedCause = decodeAutomationRunCause(claimed.run);
        expect.soft(claimedCause).toMatchObject({
            triggerKind: "sessionLifecycle",
            evidence: { event: "userActionRequired", sourceProjectId },
        });
        if (!claimedCause) throw new Error("Expected claimed source Project cause");
        const actionContext = buildWorkflowActionContext({
            runId: claimed.run.id,
            authorization: { admittedPermissionCeiling: "default", principal: { kind: "host" } },
            automationCause: claimedCause,
            workspace: { machineId: assignment.machineId, workspaceRefId: "workspace-other" },
        });
        expect.soft(actionContext.sessionAttentionProjectId).toBe(sourceProjectId);
        const decide = (allowedProjectId: string) => evaluateApprovalProfileSessionAttentionAutoDecisionV1({
            profile: { id: "source-project-profile", name: "Project-scoped approval", actions: {
                "session.user_action.answer": { sessionAttention: {
                    allowedAttentionKinds: ["decision"], allowedProjectIds: [allowedProjectId],
                } },
            } },
            actionId: "session.user_action.answer",
            attentionKind: "decision",
            safety: "safe",
            projectId: actionContext.sessionAttentionProjectId,
        });
        expect.soft(decide(sourceProjectId)).toEqual({ allowed: true });
        expect(decide("workspace-other")).toEqual({ allowed: false, reason: "project_not_allowed" });
    });
});
