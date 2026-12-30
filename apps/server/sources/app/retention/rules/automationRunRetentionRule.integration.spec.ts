import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { deriveAutomationOccurrenceKeyV1, serializeAutomationRunExecutionRecipeV1 } from "@happier-dev/protocol";
import { executeAutomationSettingDeclaration } from "@happier-dev/protocol/actions/settings/automationSettingsDeclarationAction";
import { AutomationV3SettingsUpdateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID } from "@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1";
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from "@happier-dev/protocol/sessions/follow/changes";

import type {
    AutomationExecutionDispatchState,
    AutomationRunReplyHandoffState,
    AutomationRunState,
} from "@/app/automations/automationTypes";
import { clearAutomationRunHistory } from "@/app/automations/automationCrudService";
import { getAutomationSettings, updateAutomationSettings } from "@/app/automations/automationSettingsService";
import { deleteWorkflowRun } from "@/app/workflows/workflowRunService";
import type { RetentionPolicy } from "@/app/retention/config/retentionPolicyTypes";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { eventRouter } from "@/app/events/eventRouter";
import { sourceKeyForSessionFollowSourceV1 } from "@/app/session/follow/sessionFollowSourceIdentity";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { createAutomationRunRetentionRule } from "./automationRunRetentionRule";

const RETENTION_SOURCE_SELECTOR_ID = "6fa513cc-05db-44c3-8a5e-13bb991f4001";
const CONTENT_SOURCE_SELECTOR_ID = "6fa513cc-05db-44c3-8a5e-13bb991f4002";
const CLEAR_RELEASED_SOURCE_SELECTOR_ID = "6fa513cc-05db-44c3-8a5e-13bb991f4003";
const RETENTION_RELEASED_SOURCE_SELECTOR_ID = "6fa513cc-05db-44c3-8a5e-13bb991f4004";

function createPolicy(automationRunDays = 1): RetentionPolicy {
    const keepForever = { mode: "keep_forever" as const };
    return {
        enabled: true,
        intervalMs: 60_000,
        batchSize: 100,
        dryRun: false,
        maxDeletesPerRulePerRun: 100,
        domains: {
            sessions: keepForever,
            sessionSidechainMessages: keepForever,
            toolOutputs: keepForever,
            accountChanges: keepForever,
            usageEvents: keepForever,
            providerAccountUsageHistory: { mode: 'keep_forever' },
            voiceSessionLeases: keepForever,
            userFeedItems: keepForever,
            publicShareAccessLogs: keepForever,
            terminalAuthRequests: keepForever,
            accountAuthRequests: keepForever,
            authPairingSessions: keepForever,
            repeatKeys: keepForever,
            globalLocks: keepForever,
            automationRuns: { mode: "delete_older_than", days: automationRunDays },
            automationRunEvents: keepForever,
            homeAdministrationEvents: keepForever,
            reviews: keepForever,
        },
    };
}

function createGloballyDisabledPolicy(): RetentionPolicy {
    const policy = createPolicy();
    return {
        ...policy,
        enabled: false,
        domains: {
            ...policy.domains,
            automationRuns: { mode: "keep_forever" },
        },
    };
}

type RunFixture = Readonly<{
    id: string;
    state: AutomationRunState;
    executionDispatchState?: AutomationExecutionDispatchState;
    executionAttempt?: number;
    errorCode?: string;
    replyHandoffState?: AutomationRunReplyHandoffState;
    replyHandoffAttempt?: number;
    replyHandoffDueAt?: Date | null;
}>;

const RETENTION_FROZEN_EXECUTION_INPUT = (() => {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        assignmentMachineIds: [],
        template: { t: "plain", v: { v: 1, prompt: "Retained work" } },
        triggerEvidence: null,
        target: {
            kind: "existingSession",
            sessionId: "session-retention",
        },
    });
    if (serialized.kind !== "available") throw new Error("invalid retention Run fixture");
    return serialized.serialized;
})();

function conversationReplyHandoffFixture(
    id: string,
    state: Exclude<AutomationRunReplyHandoffState, "none">,
) {
    return {
        replyContextEnvelope: JSON.stringify({ t: "plain", v: {} }),
        replyHandoffActionPluginId: "happier.channels",
        replyHandoffActionLocalId: "automation/result-deliver-v1",
        replyHandoffTargetMachineId: "machine-retention",
        replyHandoffTargetMachineInstallationId: "installation-retention",
        replyHandoffTargetMaterializationId: "materialization-retention",
        replyHandoffId: `handoff-${id}`,
        replyHandoffState: state,
    } as const;
}

function pluginEventOccurrenceKey(params: Readonly<{
    triggerId: string;
    eventLocalId: string;
    sourceSelectorId: string;
    occurrenceId: string;
    occurredAt: Date;
}>) {
    return deriveAutomationOccurrenceKeyV1({
        triggerId: params.triggerId,
        evidence: {
            v: 1,
            kind: "pluginEvent",
            eventRef: { pluginId: "plugin.retention", localId: params.eventLocalId },
            sourceSelectorId: params.sourceSelectorId,
            occurrenceId: params.occurrenceId,
            occurredAt: params.occurredAt.getTime(),
            payload: {},
        },
    });
}

function conversationOccurrenceKey(occurrenceId: string, occurredAt: Date) {
    return deriveAutomationOccurrenceKeyV1({
        v: 1,
        kind: "conversation",
        bindingId: "retention-conversation-binding",
        occurrenceId,
        occurredAt: occurredAt.getTime(),
        caller: {
            pluginId: "happier.channels",
            contributionLocalId: "automation/result-deliver-v1",
            machineId: "machine-retention",
        },
        input: {},
        replyContextIdentity: "retention-reply-context",
    });
}

describe("automationRunRetentionRule", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-run-retention-",
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationWorkerClaimReceipt.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each([true, false])("wakes the receiver Account on Run retention only when a Workflow Follow edge existed (%s)", async withEdge => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const receiver = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: receiver.id, tag: "workflow-receiver", metadata: "{}" },
        });
        const finishedAt = new Date("2026-07-01T00:00:00.000Z");
        const run = await db.automationRun.create({ data: {
            accountId: owner.id, linkedAccountId: owner.id, state: "failed", originKind: "direct", causeKind: null,
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            scheduledAt: finishedAt, dueAt: finishedAt, finishedAt,
        } });
        if (withEdge) {
            const sourceKey = sourceKeyForSessionFollowSourceV1({ kind: "workflow_run", runId: run.id });
            await db.sessionFollowEdge.create({ data: {
                sourceKey, sourceWorkflowRunId: run.id, destinationSessionId: session.id, policyJson: '{"preset":"quiet"}',
            } });
            await db.accountSessionFollow.create({ data: { accountId: owner.id, sourceKey, sourceWorkflowRunId: run.id } });
        }

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await expect(createAutomationRunRetentionRule().run({
                policy: createPolicy(), batchSize: 100, dryRun: false, maxDeletesPerRulePerRun: 100,
                now: new Date("2026-08-12T00:00:00.000Z"),
            })).resolves.toMatchObject({ deleted: 1 });
            expect(await db.sessionFollowEdge.count({ where: { destinationSessionId: session.id } })).toBe(0);
            expect(await db.accountSessionFollow.count({ where: { accountId: owner.id } })).toBe(0);
            const recipientsFor = (entityId: string) => emitUpdate.mock.calls.map(([update]) => update)
                .filter(({ payload }) => payload.body.t === "account-change" && payload.body.entityIds?.includes(entityId))
                .map(wake => wake.userId);
            expect(recipientsFor(ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID)).toEqual(withEdge ? [receiver.id] : []);
            expect(recipientsFor(ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID)).toEqual(withEdge ? [owner.id] : []);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it.each([true, false])("wakes Follow receivers on manual deleteWorkflowRun only when Follow rows existed (%s)", async withEdge => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const receiver = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: receiver.id, tag: "workflow-delete-receiver", metadata: "{}" },
        });
        const finishedAt = new Date("2026-07-01T00:00:00.000Z");
        const run = await db.automationRun.create({ data: {
            accountId: owner.id, linkedAccountId: owner.id, state: "failed", originKind: "direct", causeKind: null,
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            scheduledAt: finishedAt, dueAt: finishedAt, finishedAt,
        } });
        if (withEdge) {
            const sourceKey = sourceKeyForSessionFollowSourceV1({ kind: "workflow_run", runId: run.id });
            await db.sessionFollowEdge.create({ data: {
                sourceKey, sourceWorkflowRunId: run.id, destinationSessionId: session.id, policyJson: '{"preset":"quiet"}',
            } });
            await db.accountSessionFollow.create({ data: { accountId: owner.id, sourceKey, sourceWorkflowRunId: run.id } });
        }

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await expect(deleteWorkflowRun({
                accountId: owner.id,
                runId: run.id,
                expectedRevision: run.revision,
            })).resolves.toEqual({ deleted: true, runId: run.id });
            expect(await db.sessionFollowEdge.count({ where: { destinationSessionId: session.id } })).toBe(0);
            expect(await db.accountSessionFollow.count({ where: { accountId: owner.id } })).toBe(0);
            const recipientsFor = (entityId: string) => emitUpdate.mock.calls.map(([update]) => update)
                .filter(({ payload }) => payload.body.t === "account-change" && payload.body.entityIds?.includes(entityId))
                .map(wake => wake.userId);
            expect(recipientsFor(ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID)).toEqual(withEdge ? [receiver.id] : []);
            expect(recipientsFor(ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID)).toEqual(withEdge ? [owner.id] : []);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it.each([true, false])("wakes Follow receivers on clearAutomationRunHistory only when Follow rows existed (%s)", async withEdge => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const receiver = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: receiver.id, tag: "workflow-clear-receiver", metadata: "{}" },
        });
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: "Clear Follow Wakes", enabled: true, templateCiphertext: "{}",
        } });
        const finishedAt = new Date("2026-07-01T00:00:00.000Z");
        const run = await db.automationRun.create({ data: {
            accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, state: "failed", causeKind: "manual",
            causeOccurredAt: finishedAt, workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            scheduledAt: finishedAt, dueAt: finishedAt, finishedAt,
        } });
        if (withEdge) {
            const sourceKey = sourceKeyForSessionFollowSourceV1({ kind: "workflow_run", runId: run.id });
            await db.sessionFollowEdge.create({ data: {
                sourceKey, sourceWorkflowRunId: run.id, destinationSessionId: session.id, policyJson: '{"preset":"quiet"}',
            } });
            await db.accountSessionFollow.create({ data: { accountId: owner.id, sourceKey, sourceWorkflowRunId: run.id } });
        }

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await expect(clearAutomationRunHistory({
                accountId: owner.id,
                automationId: automation.id,
            })).resolves.toEqual({ status: "cleared", clearedRuns: 1 });
            expect(await db.sessionFollowEdge.count({ where: { destinationSessionId: session.id } })).toBe(0);
            expect(await db.accountSessionFollow.count({ where: { accountId: owner.id } })).toBe(0);
            const recipientsFor = (entityId: string) => emitUpdate.mock.calls.map(([update]) => update)
                .filter(({ payload }) => payload.body.t === "account-change" && payload.body.entityIds?.includes(entityId))
                .map(wake => wake.userId);
            expect(recipientsFor(ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID)).toEqual(withEdge ? [receiver.id] : []);
            expect(recipientsFor(ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID)).toEqual(withEdge ? [owner.id] : []);
        } finally {
            emitUpdate.mockRestore();
        }
    });

    it("prunes expired signed-claim receipts in the scheduled sweep with default retention settings", async () => {
        const account = await db.account.create({
            data: { id: "account-claim-receipt-retention", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automationWorkerClaimReceipt.createMany({
            data: [
                {
                    id: "expired-claim-receipt",
                    accountId: account.id,
                    machineId: "machine-receipt",
                    machineInstallationId: "installation-receipt",
                    claimResultJson: JSON.stringify({
                        v: 2,
                        run: null,
                        automation: null,
                    }),
                    expiresAt: new Date("2026-08-11T23:59:59.000Z"),
                },
                {
                    id: "current-claim-receipt",
                    accountId: account.id,
                    machineId: "machine-receipt",
                    machineInstallationId: "installation-receipt",
                    claimResultJson: JSON.stringify({
                        v: 2,
                        run: null,
                        automation: null,
                    }),
                    expiresAt: new Date("2026-08-12T00:05:00.000Z"),
                },
            ],
        });

        const now = new Date("2026-08-12T00:00:00.000Z");
        const previewEnv = { NODE_ENV: "test", HAPPIER_SERVER_RETENTION__DRY_RUN: "true" };
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(previewEnv), env: previewEnv, scheduled: true, now });
        expect(await db.automationWorkerClaimReceipt.count({ where: { accountId: account.id } })).toBe(2);

        const env = { NODE_ENV: "test" };
        const sweep = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, scheduled: true, now });
        expect(sweep.details.automationWorkerClaimReceiptExpiry).toMatchObject({ expiredRowsDeleted: 1 });
        await expect(db.automationWorkerClaimReceipt.findMany({
            select: { id: true },
        })).resolves.toEqual([{ id: "current-claim-receipt" }]);
    });

    it("prunes terminal Runs only after an applicable Conversation reply handoff is terminal", async () => {
        const account = await db.account.create({
            data: { id: "account-automation-run-retention", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.createMany({
            data: [
                {
                    id: "automation-event-retention",
                    accountId: account.id,
                    name: "Event retention",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: "automation-conversation-retention",
                    accountId: account.id,
                    name: "Conversation retention",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
            ],
        });
        await db.automationTrigger.create({
            data: {
                id: "trigger-event-retention",
                automationId: "automation-event-retention",
                kind: "pluginEvent",
                eventPluginId: "plugin.retention",
                eventLocalId: "event/retention",
                sourceSelectorId: RETENTION_SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                definitionEnvelope: JSON.stringify({ t: "plain", v: {} }),
            },
        });

        const finishedAt = new Date("2026-08-10T00:00:00.000Z");
        const triggerEvidenceEnvelope = JSON.stringify({ t: "plain", v: {} });
        const pluginEventRun = (fixture: RunFixture) => ({
            ...fixture,
            ...(["queued", "claimed", "running"].includes(fixture.state)
                ? { executionInputEnvelope: RETENTION_FROZEN_EXECUTION_INPUT }
                : {}),
            automationId: "automation-event-retention",
            accountId: account.id, linkedAccountId: account.id,
            triggerId: "trigger-event-retention",
            causeKind: "trigger" as const,
            causeTriggerKind: "pluginEvent" as const,
            causeTriggerRevision: 0,
            causeOccurredAt: finishedAt,
            occurrenceKey: pluginEventOccurrenceKey({
                triggerId: "trigger-event-retention",
                eventLocalId: "event/retention",
                sourceSelectorId: RETENTION_SOURCE_SELECTOR_ID,
                occurrenceId: `retention-event-${fixture.id}`,
                occurredAt: finishedAt,
            }),
            causeEventPluginId: "plugin.retention",
            causeEventLocalId: "event/retention",
            causeSourceSelectorId: RETENTION_SOURCE_SELECTOR_ID,
            triggerEvidenceEnvelope,
            scheduledAt: finishedAt,
            dueAt: finishedAt,
            finishedAt,
        });
        const conversationRun = (fixture: RunFixture) => {
            const hasReplyHandoff = fixture.replyHandoffState !== undefined
                && fixture.replyHandoffState !== "none";
            const handoffId = `retention-handoff-${fixture.id}`;
            return {
                ...fixture,
                automationId: "automation-conversation-retention",
                accountId: account.id, linkedAccountId: account.id,
                triggerId: null,
                causeKind: "conversation" as const,
                causeOccurredAt: finishedAt,
                occurrenceKey: conversationOccurrenceKey(`retention-conversation-${fixture.id}`, finishedAt),
                legacyManualIdempotencyKey: null,
                triggerEvidenceEnvelope,
                ...(hasReplyHandoff
                    ? {
                        resultEnvelope: JSON.stringify({ t: "plain", v: {} }),
                        replyContextEnvelope: JSON.stringify({ t: "plain", v: {} }),
                        replyHandoffActionPluginId: "happier.channels",
                        replyHandoffActionLocalId: "automation/result-deliver-v1",
                        replyHandoffTargetMachineId: "machine-retention",
                        replyHandoffTargetMachineInstallationId: "installation-retention",
                        replyHandoffTargetMaterializationId: "materialization-retention",
                        replyHandoffId: handoffId,
                        replyHandoffAttempt: fixture.replyHandoffAttempt ?? 0,
                        replyHandoffDueAt: fixture.replyHandoffDueAt ?? null,
                    }
                    : {}),
                scheduledAt: finishedAt,
                dueAt: finishedAt,
                finishedAt,
            };
        };
        await db.automationRun.createMany({
            data: [
                pluginEventRun({
                    id: "run-plugin-event-no-handoff",
                    state: "succeeded",
                }),
                pluginEventRun({
                    id: "run-failed-normal",
                    state: "failed",
                }),
                pluginEventRun({
                    id: "run-failed-exhausted-execution",
                    state: "failed",
                    executionDispatchState: "settled",
                    executionAttempt: 3,
                    errorCode: "execution_run_retry_exhausted",
                }),
                pluginEventRun({
                    id: "run-cancelled",
                    state: "cancelled",
                }),
                pluginEventRun({
                    id: "run-expired",
                    state: "expired",
                }),
                pluginEventRun({
                    id: "run-dispatch-failed",
                    state: "dispatch_failed",
                }),
                pluginEventRun({
                    id: "run-skipped",
                    state: "skipped",
                }),
                pluginEventRun({
                    id: "run-missed",
                    state: "missed",
                }),
                pluginEventRun({
                    id: "run-outcome-uncertain",
                    state: "outcome_uncertain",
                    executionDispatchState: "outcomeUnknown",
                }),
                conversationRun({
                    id: "run-conversation-awaiting-result",
                    state: "succeeded",
                    replyHandoffState: "awaitingResult",
                }),
                conversationRun({
                    id: "run-conversation-ready",
                    state: "succeeded",
                    replyHandoffState: "ready",
                    replyHandoffDueAt: new Date("2026-08-12T00:01:00.000Z"),
                }),
                conversationRun({
                    id: "run-conversation-handing-off",
                    state: "succeeded",
                    replyHandoffState: "handingOff",
                    replyHandoffAttempt: 1,
                    replyHandoffDueAt: new Date("2026-08-12T00:01:00.000Z"),
                }),
                conversationRun({
                    id: "run-conversation-accepted",
                    state: "succeeded",
                    replyHandoffState: "accepted",
                }),
                conversationRun({
                    id: "run-conversation-suppressed",
                    state: "succeeded",
                    replyHandoffState: "suppressed",
                }),
                conversationRun({
                    id: "run-conversation-blocked",
                    state: "succeeded",
                    replyHandoffState: "blocked",
                }),
                conversationRun({
                    id: "run-conversation-failed-ready",
                    state: "failed",
                    replyHandoffState: "ready",
                    replyHandoffDueAt: new Date("2026-08-12T00:01:00.000Z"),
                }),
                pluginEventRun({
                    id: "run-queued",
                    state: "queued",
                }),
                pluginEventRun({
                    id: "run-claimed",
                    state: "claimed",
                }),
                pluginEventRun({
                    id: "run-running",
                    state: "running",
                }),
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toEqual({
            id: "automationRuns",
            deleted: 12,
            candidatesExamined: 12,
            hasMore: false,
        });

        await expect(db.automationRun.findMany({
            where: { accountId: account.id },
            orderBy: { id: "asc" },
            select: { id: true, state: true },
        })).resolves.toEqual([
            { id: "run-claimed", state: "claimed" },
            { id: "run-conversation-awaiting-result", state: "succeeded" },
            { id: "run-conversation-failed-ready", state: "failed" },
            { id: "run-conversation-handing-off", state: "succeeded" },
            { id: "run-conversation-ready", state: "succeeded" },
            { id: "run-queued", state: "queued" },
            { id: "run-running", state: "running" },
        ]);
    });

    it("keeps old Runs when a save of the Run limit overlaps the choice to keep them forever", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const accountId = account.id;
        const finishedAt = new Date("2026-07-01T00:00:00.000Z");
        const automation = await db.automation.create({ data: { accountId, name: "Overlapping settings", enabled: true,
            targetType: "execution_run", templateCiphertext: "retention-fixture", templateVersion: 1 } });
        const run = await db.automationRun.create({ data: { automationId: automation.id, accountId, linkedAccountId: accountId,
            state: "failed", causeKind: "manual", causeOccurredAt: finishedAt, scheduledAt: finishedAt, dueAt: finishedAt, finishedAt } });
        const readBefore = await getAutomationSettings({ accountId });
        const save = (field: "maxActiveRunsPerMachine" | "runRetention", value: unknown) => executeAutomationSettingDeclaration({
            actionId: "settings.set", anchor: field, field, value, isCurrent: () => true,
            owner: {
                // Both saves began before either was stored.
                read: async () => readBefore,
                write: (settings) => updateAutomationSettings({ accountId, settings: AutomationV3SettingsUpdateRequestSchema.parse(settings) }),
            },
        });

        expect(await save("runRetention", "keepForever")).toEqual({ anchor: "runRetention", value: "keepForever" });
        expect(await save("maxActiveRunsPerMachine", 2)).toEqual({ anchor: "maxActiveRunsPerMachine", value: 2 });

        expect(await getAutomationSettings({ accountId })).toEqual({ maxActiveRunsPerMachine: 2, runRetention: "keepForever" });
        await createAutomationRunRetentionRule().run({ policy: createGloballyDisabledPolicy(), batchSize: 100, dryRun: false,
            maxDeletesPerRulePerRun: 100, now: new Date("2026-08-12T00:00:00.000Z") });
        expect(await db.automationRun.count({ where: { id: run.id } })).toBe(1);
    });

    it("applies the Account default even when global retention is disabled without erasing newer history content", async () => {
        const account = await db.account.create({
            data: { id: "account-automation-account-default-retention", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-account-default-retention",
                accountId: account.id,
                name: "Account default retention",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });
        const keepForeverAccount = await db.account.create({
            data: {
                id: "account-automation-account-keep-forever",
                encryptionMode: "plain",
                automationRunRetention: "keepForever",
            },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-account-keep-forever",
                accountId: keepForeverAccount.id,
                name: "Account keep forever retention",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });

        const now = new Date("2026-08-12T00:00:00.000Z");
        const recentFinishedAt = new Date("2026-08-02T00:00:00.000Z");
        await db.automationRun.createMany({
            data: [
                {
                    id: "run-account-default-aged",
                    automationId: "automation-account-default-retention",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: new Date("2026-07-01T00:00:00.000Z"),
                    scheduledAt: new Date("2026-07-01T00:00:00.000Z"),
                    dueAt: new Date("2026-07-01T00:00:00.000Z"),
                    finishedAt: new Date("2026-07-01T00:00:00.000Z"),
                },
                {
                    id: "run-account-default-recent",
                    automationId: "automation-account-default-retention",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: recentFinishedAt,
                    executionInputEnvelope: "private-input",
                    resultEnvelope: "private-result",
                    summaryCiphertext: "private-summary",
                    errorMessage: "private-error",
                    scheduledAt: recentFinishedAt,
                    dueAt: recentFinishedAt,
                    finishedAt: recentFinishedAt,
                },
                {
                    id: "run-account-keep-forever-aged",
                    automationId: "automation-account-keep-forever",
                    accountId: keepForeverAccount.id, linkedAccountId: keepForeverAccount.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: new Date("2026-07-01T00:00:00.000Z"),
                    scheduledAt: new Date("2026-07-01T00:00:00.000Z"),
                    dueAt: new Date("2026-07-01T00:00:00.000Z"),
                    finishedAt: new Date("2026-07-01T00:00:00.000Z"),
                },
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createGloballyDisabledPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now,
        })).resolves.toMatchObject({
            id: "automationRuns",
            deleted: 1,
        });

        await expect(db.automationRun.findUnique({
            where: { id: "run-account-default-aged" },
            select: { id: true },
        })).resolves.toBeNull();
        await expect(db.automationRun.findUnique({
            where: { id: "run-account-keep-forever-aged" },
            select: { id: true },
        })).resolves.toEqual({ id: "run-account-keep-forever-aged" });
        await expect(db.automationRun.findUnique({
            where: { id: "run-account-default-recent" },
            select: {
                executionInputEnvelope: true,
                resultEnvelope: true,
                replyContextEnvelope: true,
                summaryCiphertext: true,
                errorMessage: true,
            },
        })).resolves.toEqual({
            executionInputEnvelope: "private-input",
            resultEnvelope: "private-result",
            replyContextEnvelope: null,
            summaryCiphertext: "private-summary",
            errorMessage: "private-error",
        });
    });

    it.each([true, false])("treats a finite global Automation policy as the maximum Account history age (automatic deletion on: %s)", async (enabled) => {
        const defaultAccount = await db.account.create({
            data: { id: `account-automation-global-maximum-default-${enabled}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const keepForeverAccount = await db.account.create({
            data: {
                id: `account-automation-global-maximum-keep-forever-${enabled}`,
                encryptionMode: "plain",
                automationRunRetention: "keepForever",
            },
            select: { id: true },
        });
        await db.automation.createMany({
            data: [
                {
                    id: `automation-global-maximum-default-${enabled}`,
                    accountId: defaultAccount.id,
                    name: "Global maximum default",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: `automation-global-maximum-keep-forever-${enabled}`,
                    accountId: keepForeverAccount.id,
                    name: "Global maximum keep forever",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
            ],
        });
        const now = new Date("2026-08-12T00:00:00.000Z");
        const tenDaysAgo = new Date("2026-08-02T00:00:00.000Z");
        const fiveDaysAgo = new Date("2026-08-07T00:00:00.000Z");
        await db.automationRun.createMany({
            data: [
                {
                    id: `run-global-maximum-default-${enabled}`,
                    automationId: `automation-global-maximum-default-${enabled}`,
                    accountId: defaultAccount.id, linkedAccountId: defaultAccount.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: tenDaysAgo,
                    scheduledAt: tenDaysAgo,
                    dueAt: tenDaysAgo,
                    finishedAt: tenDaysAgo,
                },
                {
                    id: `run-global-maximum-keep-forever-aged-${enabled}`,
                    automationId: `automation-global-maximum-keep-forever-${enabled}`,
                    accountId: keepForeverAccount.id, linkedAccountId: keepForeverAccount.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: tenDaysAgo,
                    scheduledAt: tenDaysAgo,
                    dueAt: tenDaysAgo,
                    finishedAt: tenDaysAgo,
                },
                {
                    id: `run-global-maximum-keep-forever-recent-${enabled}`,
                    automationId: `automation-global-maximum-keep-forever-${enabled}`,
                    accountId: keepForeverAccount.id, linkedAccountId: keepForeverAccount.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: fiveDaysAgo,
                    scheduledAt: fiveDaysAgo,
                    dueAt: fiveDaysAgo,
                    finishedAt: fiveDaysAgo,
                },
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: { ...createPolicy(7), enabled },
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now,
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 2 });

        await expect(db.automationRun.findMany({
            where: {
                id: {
                    in: [
                        `run-global-maximum-default-${enabled}`,
                        `run-global-maximum-keep-forever-aged-${enabled}`,
                        `run-global-maximum-keep-forever-recent-${enabled}`,
                    ],
                },
            },
            orderBy: { id: "asc" },
            select: { id: true },
        })).resolves.toEqual([
            { id: `run-global-maximum-keep-forever-recent-${enabled}` },
        ]);
    });

    it("retains full terminal Event and Conversation content until history deletion", async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                id: "account-automation-retention-compaction",
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-retention-compaction-event",
                accountId: account.id,
                name: "Retention Event",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
                triggers: { create: {
                    id: "trigger-retention-content-event",
                    kind: "pluginEvent",
                    eventPluginId: "plugin.retention",
                    eventLocalId: "event/compaction",
                    sourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
                    sourceContractVersion: 1,
                    observationTransport: "checkpointedPull",
                    definitionEnvelope: "opaque-definition",
                } },
            },
        });
        await db.automation.create({
            data: {
                id: "automation-retention-compaction-conversation",
                accountId: account.id,
                name: "Retention Conversation",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });
        const now = new Date("2026-08-12T00:00:00.000Z");
        const finishedAt = new Date("2026-08-02T00:00:00.000Z");
        const equalityTag = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        const eventEvidence = JSON.stringify({ t: "encrypted", c: "opaque-event-evidence" });
        const conversationEvidence = JSON.stringify({ t: "encrypted", c: "opaque-conversation-evidence" });
        const activeEvidence = JSON.stringify({ t: "encrypted", c: "opaque-active-evidence" });
        const eventOccurrenceKey = pluginEventOccurrenceKey({
            triggerId: "trigger-retention-content-event",
            eventLocalId: "event/compaction",
            sourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
            occurrenceId: "retention-compaction-event",
            occurredAt: finishedAt,
        });
        const conversationKey = conversationOccurrenceKey("retention-compaction-conversation", finishedAt);
        const activeOccurrenceKey = pluginEventOccurrenceKey({
            triggerId: "trigger-retention-content-event",
            eventLocalId: "event/compaction",
            sourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
            occurrenceId: "retention-compaction-active",
            occurredAt: finishedAt,
        });
        await db.automationRun.createMany({
            data: [
                {
                    id: "run-retention-compaction-event",
                    automationId: "automation-retention-compaction-event",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "failed",
                    triggerId: "trigger-retention-content-event",
                    causeKind: "trigger",
                    causeTriggerKind: "pluginEvent",
                    causeTriggerRevision: 0,
                    causeOccurredAt: finishedAt,
                    occurrenceKey: eventOccurrenceKey,
                    occurrenceEvidenceEqualityTag: equalityTag,
                    causeEventPluginId: "plugin.retention",
                    causeEventLocalId: "event/compaction",
                    causeSourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
                    triggerEvidenceEnvelope: eventEvidence,
                    executionInputEnvelope: "opaque-event-input",
                    resultEnvelope: "opaque-event-result",
                    summaryCiphertext: "opaque-event-summary",
                    errorMessage: "opaque-event-error",
                    scheduledAt: finishedAt,
                    dueAt: finishedAt,
                    finishedAt,
                },
                {
                    id: "run-retention-compaction-conversation",
                    automationId: "automation-retention-compaction-conversation",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "succeeded",
                    causeKind: "conversation",
                    causeOccurredAt: finishedAt,
                    occurrenceKey: conversationKey,
                    legacyManualIdempotencyKey: null,
                    occurrenceEvidenceEqualityTag: equalityTag,
                    triggerEvidenceEnvelope: conversationEvidence,
                    executionInputEnvelope: "opaque-conversation-input",
                    resultEnvelope: "opaque-conversation-result",
                    replyContextEnvelope: "opaque-conversation-context",
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: "machine-retention-compaction",
                    replyHandoffTargetMachineInstallationId: "installation-retention-compaction",
                    replyHandoffTargetMaterializationId: "materialization-retention-compaction",
                    replyHandoffId: "handoff-retention-compaction",
                    replyHandoffState: "accepted",
                    summaryCiphertext: "opaque-conversation-summary",
                    errorMessage: "opaque-conversation-error",
                    scheduledAt: finishedAt,
                    dueAt: finishedAt,
                    finishedAt,
                },
                {
                    id: "run-retention-compaction-active",
                    automationId: "automation-retention-compaction-event",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "running",
                    triggerId: "trigger-retention-content-event",
                    causeKind: "trigger",
                    causeTriggerKind: "pluginEvent",
                    causeTriggerRevision: 0,
                    causeOccurredAt: finishedAt,
                    occurrenceKey: activeOccurrenceKey,
                    occurrenceEvidenceEqualityTag: equalityTag,
                    causeEventPluginId: "plugin.retention",
                    causeEventLocalId: "event/compaction",
                    causeSourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
                    triggerEvidenceEnvelope: activeEvidence,
                    executionInputEnvelope: "opaque-active-input",
                    scheduledAt: finishedAt,
                    dueAt: finishedAt,
                },
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createGloballyDisabledPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now,
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 0 });

        await expect(db.automationRun.findMany({
            where: { accountId: account.id },
            orderBy: { id: "asc" },
            select: {
                id: true,
                triggerId: true,
                causeKind: true,
                causeTriggerKind: true,
                causeTriggerRevision: true,
                causeOccurredAt: true,
                causeEventPluginId: true,
                causeEventLocalId: true,
                causeSourceSelectorId: true,
                occurrenceKey: true,
                triggerEvidenceEnvelope: true,
                occurrenceEvidenceEqualityTag: true,
                executionInputEnvelope: true,
                resultEnvelope: true,
                replyContextEnvelope: true,
                summaryCiphertext: true,
                errorMessage: true,
            },
        })).resolves.toEqual([
            {
                id: "run-retention-compaction-active",
                triggerId: "trigger-retention-content-event",
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 0,
                causeOccurredAt: finishedAt,
                causeEventPluginId: "plugin.retention",
                causeEventLocalId: "event/compaction",
                causeSourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
                occurrenceKey: activeOccurrenceKey,
                triggerEvidenceEnvelope: activeEvidence,
                occurrenceEvidenceEqualityTag: equalityTag,
                executionInputEnvelope: "opaque-active-input",
                resultEnvelope: null,
                replyContextEnvelope: null,
                summaryCiphertext: null,
                errorMessage: null,
            },
            {
                id: "run-retention-compaction-conversation",
                triggerId: null,
                causeKind: "conversation",
                causeTriggerKind: null,
                causeTriggerRevision: null,
                causeOccurredAt: finishedAt,
                causeEventPluginId: null,
                causeEventLocalId: null,
                causeSourceSelectorId: null,
                occurrenceKey: conversationKey,
                triggerEvidenceEnvelope: conversationEvidence,
                occurrenceEvidenceEqualityTag: equalityTag,
                executionInputEnvelope: "opaque-conversation-input",
                resultEnvelope: "opaque-conversation-result",
                replyContextEnvelope: "opaque-conversation-context",
                summaryCiphertext: "opaque-conversation-summary",
                errorMessage: "opaque-conversation-error",
            },
            {
                id: "run-retention-compaction-event",
                triggerId: "trigger-retention-content-event",
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 0,
                causeOccurredAt: finishedAt,
                causeEventPluginId: "plugin.retention",
                causeEventLocalId: "event/compaction",
                causeSourceSelectorId: CONTENT_SOURCE_SELECTOR_ID,
                occurrenceKey: eventOccurrenceKey,
                triggerEvidenceEnvelope: eventEvidence,
                occurrenceEvidenceEqualityTag: equalityTag,
                executionInputEnvelope: "opaque-event-input",
                resultEnvelope: "opaque-event-result",
                replyContextEnvelope: null,
                summaryCiphertext: "opaque-event-summary",
                errorMessage: "opaque-event-error",
            },
        ]);
    });

    it("clears only one Automation's safely terminal history", async () => {
        const account = await db.account.create({
            data: { id: "account-automation-manual-clear", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.createMany({
            data: [
                {
                    id: "automation-manual-clear-target",
                    accountId: account.id,
                    name: "Clear target",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: "automation-manual-clear-other",
                    accountId: account.id,
                    name: "Other history",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
            ],
        });
        const at = new Date("2026-08-10T00:00:00.000Z");
        await db.automationRun.createMany({
            data: [
                {
                    id: "run-manual-clear-terminal",
                    automationId: "automation-manual-clear-target",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: at,
                    scheduledAt: at,
                    dueAt: at,
                    finishedAt: at,
                },
                {
                    id: "run-manual-clear-queued",
                    automationId: "automation-manual-clear-target",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "queued",
                    causeKind: "manual",
                    causeOccurredAt: at,
                    executionInputEnvelope: RETENTION_FROZEN_EXECUTION_INPUT,
                    scheduledAt: at,
                    dueAt: at,
                },
                {
                    id: "run-manual-clear-claimed",
                    automationId: "automation-manual-clear-target",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "claimed",
                    causeKind: "manual",
                    causeOccurredAt: at,
                    executionInputEnvelope: RETENTION_FROZEN_EXECUTION_INPUT,
                    scheduledAt: at,
                    dueAt: at,
                },
                {
                    id: "run-manual-clear-running",
                    automationId: "automation-manual-clear-target",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "running",
                    causeKind: "manual",
                    causeOccurredAt: at,
                    executionInputEnvelope: RETENTION_FROZEN_EXECUTION_INPUT,
                    scheduledAt: at,
                    dueAt: at,
                },
                {
                    id: "run-manual-clear-other",
                    automationId: "automation-manual-clear-other",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "failed",
                    causeKind: "manual",
                    causeOccurredAt: at,
                    scheduledAt: at,
                    dueAt: at,
                    finishedAt: at,
                },
            ],
        });

        await expect(clearAutomationRunHistory({
            accountId: account.id,
            automationId: "automation-manual-clear-target",
        })).resolves.toEqual({ status: "cleared", clearedRuns: 1 });

        await expect(db.automationRun.findMany({
            where: { accountId: account.id },
            orderBy: { id: "asc" },
            select: { id: true, state: true },
        })).resolves.toEqual([
            { id: "run-manual-clear-claimed", state: "claimed" },
            { id: "run-manual-clear-other", state: "failed" },
            { id: "run-manual-clear-queued", state: "queued" },
            { id: "run-manual-clear-running", state: "running" },
        ]);
    });

    it("does not advance the Event catalog when history clear deletes retired Event Run history", async () => {
        const account = await db.account.create({
            data: { id: "account-clear-released-event-trigger", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-clear-released-event-trigger",
                accountId: account.id,
                name: "Clear released Event trigger",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });
        await db.automationTrigger.create({
            data: {
                id: "trigger-clear-released-event",
                automationId: "automation-clear-released-event-trigger",
                kind: "pluginEvent",
                enabled: false,
                deletedAt: new Date("2026-08-01T00:00:00.000Z"),
                eventPluginId: "plugin.retention",
                eventLocalId: "event/retention",
                sourceSelectorId: CLEAR_RELEASED_SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
            },
        });
        await db.automationEventCatalogState.create({
            data: { accountId: account.id, eventSourceDefinitionsRevision: 7n },
        });
        const finishedAt = new Date("2026-08-02T00:00:00.000Z");
        await db.automationRun.createMany({
            data: ["run-clear-released-event-first", "run-clear-released-event-final"].map((id) => ({
                id,
                automationId: "automation-clear-released-event-trigger",
                accountId: account.id, linkedAccountId: account.id,
                state: "failed" as const,
                triggerId: "trigger-clear-released-event",
                causeKind: "trigger" as const,
                causeTriggerKind: "pluginEvent" as const,
                causeTriggerRevision: 0,
                causeEventPluginId: "plugin.retention",
                causeEventLocalId: "event/retention",
                causeSourceSelectorId: CLEAR_RELEASED_SOURCE_SELECTOR_ID,
                causeOccurredAt: finishedAt,
                occurrenceKey: pluginEventOccurrenceKey({
                    triggerId: "trigger-clear-released-event",
                    eventLocalId: "event/retention",
                    sourceSelectorId: CLEAR_RELEASED_SOURCE_SELECTOR_ID,
                    occurrenceId: `${id}-occurrence`,
                    occurredAt: finishedAt,
                }),
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                scheduledAt: finishedAt,
                dueAt: finishedAt,
                finishedAt,
            })),
        });

        await expect(clearAutomationRunHistory({
            accountId: account.id,
            automationId: "automation-clear-released-event-trigger",
        })).resolves.toEqual({ status: "cleared", clearedRuns: 2 });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 7n });
        await expect(clearAutomationRunHistory({
            accountId: account.id,
            automationId: "automation-clear-released-event-trigger",
        })).resolves.toEqual({ status: "cleared", clearedRuns: 0 });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 7n });
    });

    it("does not advance the Event catalog when retention deletes retired Event Run history", async () => {
        const account = await db.account.create({
            data: { id: "account-retention-released-event-trigger", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-retention-released-event-trigger",
                accountId: account.id,
                name: "Retention released Event trigger",
                enabled: true,
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });
        await db.automationTrigger.create({
            data: {
                id: "trigger-retention-released-event",
                automationId: "automation-retention-released-event-trigger",
                kind: "pluginEvent",
                enabled: false,
                deletedAt: new Date("2026-08-01T00:00:00.000Z"),
                eventPluginId: "plugin.retention",
                eventLocalId: "event/retention",
                sourceSelectorId: RETENTION_RELEASED_SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
            },
        });
        await db.automationEventCatalogState.create({
            data: { accountId: account.id, eventSourceDefinitionsRevision: 11n },
        });
        const finishedAt = new Date("2026-06-01T00:00:00.000Z");
        await db.automationRun.create({
            data: {
                id: "run-retention-released-event-final",
                automationId: "automation-retention-released-event-trigger",
                accountId: account.id, linkedAccountId: account.id,
                state: "failed",
                triggerId: "trigger-retention-released-event",
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 0,
                causeEventPluginId: "plugin.retention",
                causeEventLocalId: "event/retention",
                causeSourceSelectorId: RETENTION_RELEASED_SOURCE_SELECTOR_ID,
                causeOccurredAt: finishedAt,
                occurrenceKey: pluginEventOccurrenceKey({
                    triggerId: "trigger-retention-released-event",
                    eventLocalId: "event/retention",
                    sourceSelectorId: RETENTION_RELEASED_SOURCE_SELECTOR_ID,
                    occurrenceId: "retention-released-event-occurrence",
                    occurredAt: finishedAt,
                }),
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                scheduledAt: finishedAt,
                dueAt: finishedAt,
                finishedAt,
            },
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createGloballyDisabledPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 1 });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 11n });
        await expect(rule.run({
            policy: createGloballyDisabledPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 0 });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 11n });
    });

    it("retains a deleted Automation's history until the Run retention policy expires it", async () => {
        const account = await db.account.create({
            data: {
                id: "account-automation-finalize",
                encryptionMode: "plain",
                automationRunRetention: "keepForever",
            },
            select: { id: true },
        });
        const deletedAt = new Date("2026-08-01T00:00:00.000Z");
        await db.automation.createMany({
            data: [
                {
                    id: "automation-deleted-with-run",
                    accountId: account.id,
                    name: "Deleted with a retained Run",
                    enabled: false,
                    deletedAt,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: "automation-deleted-without-run",
                    accountId: account.id,
                    name: "Deleted with no retained Run",
                    enabled: false,
                    deletedAt,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: "automation-live",
                    accountId: account.id,
                    name: "Still live",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
            ],
        });
        const finishedAt = new Date("2026-08-10T00:00:00.000Z");
        await db.automationRun.createMany({
            data: [
                {
                    id: "run-finalize-expired",
                    automationId: "automation-deleted-without-run",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "cancelled",
                    causeKind: "conversation",
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    occurrenceKey: conversationOccurrenceKey("retention-finalize-expired", finishedAt),
                    legacyManualIdempotencyKey: null,
                    causeOccurredAt: finishedAt,
                    scheduledAt: finishedAt,
                    dueAt: finishedAt,
                    finishedAt,
                    ...conversationReplyHandoffFixture("run-finalize-expired", "suppressed"),
                },
                {
                    id: "run-finalize-retained",
                    automationId: "automation-deleted-with-run",
                    accountId: account.id, linkedAccountId: account.id,
                    state: "running",
                    causeKind: "conversation",
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    occurrenceKey: conversationOccurrenceKey("retention-finalize-retained", finishedAt),
                    legacyManualIdempotencyKey: null,
                    causeOccurredAt: finishedAt,
                    executionInputEnvelope: RETENTION_FROZEN_EXECUTION_INPUT,
                    scheduledAt: finishedAt,
                    dueAt: finishedAt,
                    ...conversationReplyHandoffFixture("run-finalize-retained", "awaitingResult"),
                },
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createGloballyDisabledPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 0 });

        await expect(db.automationRun.findUnique({
            where: { id: "run-finalize-expired" }, select: { id: true },
        })).resolves.toEqual({ id: "run-finalize-expired" });
        // Even terminal history keeps its deleted parent while keepForever applies.
        await expect(db.automation.count({ where: { accountId: account.id } })).resolves.toBe(3);

        // An explicit operator age policy still expires terminal history normally.
        await expect(rule.run({
            policy: createPolicy(),
            batchSize: 100,
            dryRun: false,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toMatchObject({ id: "automationRuns", deleted: 1 });

        await expect(db.automation.findMany({
            where: { accountId: account.id },
            orderBy: { id: "asc" },
            select: { id: true },
        })).resolves.toEqual([
            { id: "automation-deleted-with-run" },
            { id: "automation-live" },
        ]);
    });

    it("finishes stranded soft-deleted Automations independently across Accounts", async () => {
        const [firstAccount, secondAccount] = await Promise.all([
            db.account.create({
                data: { id: "account-automation-finalize-first", encryptionMode: "plain" },
                select: { id: true },
            }),
            db.account.create({
                data: { id: "account-automation-finalize-second", encryptionMode: "plain" },
                select: { id: true },
            }),
        ]);
        await db.automation.createMany({
            data: [
                {
                    id: "automation-finalize-first-account",
                    accountId: firstAccount.id,
                    name: "First stranded definition",
                    enabled: false,
                    deletedAt: new Date("2026-08-01T00:00:00.000Z"),
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
                {
                    id: "automation-finalize-second-account",
                    accountId: secondAccount.id,
                    name: "Second stranded definition",
                    enabled: false,
                    deletedAt: new Date("2026-08-02T00:00:00.000Z"),
                    targetType: "execution_run",
                    templateCiphertext: "retention-fixture",
                    templateVersion: 1,
                },
            ],
        });

        const rule = createAutomationRunRetentionRule();
        await expect(rule.run({
            policy: createPolicy(),
            batchSize: 2,
            dryRun: false,
            maxDeletesPerRulePerRun: 2,
            now: new Date("2026-08-12T00:00:00.000Z"),
        })).resolves.toEqual({
            id: "automationRuns",
            deleted: 0,
            candidatesExamined: 0,
            hasMore: false,
        });

        await expect(db.automation.count({
            where: { id: { in: ["automation-finalize-first-account", "automation-finalize-second-account"] } },
        })).resolves.toBe(0);
    });

    it("does not finalize a soft-deleted Automation during a dry run", async () => {
        const account = await db.account.create({
            data: { id: "account-automation-finalize-dry", encryptionMode: "plain" },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                id: "automation-deleted-dry-run",
                accountId: account.id,
                name: "Deleted during a dry run",
                enabled: false,
                deletedAt: new Date("2026-08-01T00:00:00.000Z"),
                targetType: "execution_run",
                templateCiphertext: "retention-fixture",
                templateVersion: 1,
            },
        });

        const rule = createAutomationRunRetentionRule();
        await rule.run({
            policy: createPolicy(),
            batchSize: 100,
            dryRun: true,
            maxDeletesPerRulePerRun: 100,
            now: new Date("2026-08-12T00:00:00.000Z"),
        });

        await expect(db.automation.count({
            where: { id: "automation-deleted-dry-run" },
        })).resolves.toBe(1);
    });
});
