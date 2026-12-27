import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    automationReplyHandoffIdForRunV1,
    deriveAutomationOccurrenceKeyV1,
} from "@happier-dev/protocol";
import { sealWorkflowFinalResultStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    authorizeAutomationReplyHandoffRedelivery,
    claimNextAutomationReplyHandoff,
    findNextAutomationReplyHandoffDueAt,
    retryBlockedAutomationReplyHandoff,
    settleAutomationReplyHandoff,
    settleAutomationReplyHandoffsForRevokedMachineTx,
} from "./automationReplyHandoffService";

const ACCOUNT_ID = "account-reply-handoff";
const AUTOMATION_ID = "automation-reply-handoff";
const RUN_ID = "run-reply-handoff";
/** The exact identity Conversation admission freezes for this Run. */
const HANDOFF_ID = automationReplyHandoffIdForRunV1(RUN_ID);
const OCCURRENCE_KEY = "A".repeat(43);
const NOW = new Date("2026-08-10T12:00:00.000Z");

const RESULT_ENVELOPE = JSON.stringify({
    t: "plain",
    v: {
        v: 1,
        correspondence: {
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            runId: RUN_ID,
            handoffId: HANDOFF_ID,
        },
        result: { v: 1, kind: "text", text: "Finished" },
    },
});
const REPLY_CONTEXT_ENVELOPE = JSON.stringify({
    t: "plain",
    v: {
        v: 1,
        correspondence: {
            automationId: AUTOMATION_ID,
            occurrenceKey: OCCURRENCE_KEY,
        },
        opaqueContext: {
            conversationId: "conversation-1",
            messageId: "message-1",
        },
    },
});

describe("Automation reply handoff service", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-reply-handoff-",
            initAuth: false,
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedReadyHandoff(params: Readonly<{
        dueAt?: Date | null;
        state?: "ready" | "handingOff" | "blocked" | "accepted" | "suppressed";
        attempt?: number;
        resultEnvelope?: string;
    }> = {}): Promise<void> {
        const dueAt = params.dueAt === undefined ? NOW : params.dueAt;
        await db.account.create({
            data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
        });
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Conversation reply",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({
                    kind: "happier_automation_template_plain_v1",
                    payload: { prompt: "reply" },
                }),
                templateVersion: 1,
            },
        });
        await db.automationRun.create({
            data: {
                id: RUN_ID,
                automationId: AUTOMATION_ID,
                accountId: ACCOUNT_ID, linkedAccountId: ACCOUNT_ID,
                state: "succeeded",
                causeKind: "conversation",
                causeOccurredAt: NOW,
                occurrenceKey: OCCURRENCE_KEY,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                resultEnvelope: params.resultEnvelope ?? RESULT_ENVELOPE,
                replyContextEnvelope: REPLY_CONTEXT_ENVELOPE,
                replyHandoffActionPluginId: "happier.channels",
                replyHandoffActionLocalId: "automation/result-deliver-v1",
                replyHandoffTargetMachineId: "machine-1",
                replyHandoffTargetMachineInstallationId: "installation-1",
                replyHandoffTargetMaterializationId: "materialization-1",
                replyHandoffId: HANDOFF_ID,
                replyHandoffState: params.state ?? "ready",
                replyHandoffAttempt: params.attempt ?? 0,
                replyHandoffDueAt: dueAt,
                scheduledAt: NOW,
                dueAt: NOW,
                finishedAt: NOW,
            },
        });
    }

    async function readCurrentness() {
        const account = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { encryptionMode: true, seq: true },
        });
        expect(account.encryptionMode).toBe("plain");
        return {
            mode: "plain" as const,
            version: account.seq,
            contentKeyFingerprint: null,
        };
    }

    it("claims a completed Workflow result without dropping its bound Channels reply", async () => {
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "final_result", accountId: ACCOUNT_ID, runId: RUN_ID },
            finalResult: { kind: "happier.workflow-final-result.v1", result: { kind: "text", value: "Workflow reply" },
                producerInvocation: { recordId: "prompt-invocation" } },
        }));
        await seedReadyHandoff({ resultEnvelope });
        await db.automationRun.update({ where: { id: RUN_ID }, data: { workflowCustodyState: "settled" } });
        const claimed = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claimed).toMatchObject({ runId: RUN_ID, automationId: AUTOMATION_ID,
            handoffId: HANDOFF_ID, recipeKind: "workflow-v2", resultEnvelope, replyContextEnvelope: REPLY_CONTEXT_ENVELOPE });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffState: true } }))
            .toEqual({ replyHandoffState: "handingOff" });
    });

    it("claims the earliest due ready handoff atomically and returns exact raw frozen envelopes", async () => {
        await seedReadyHandoff();

        await expect(findNextAutomationReplyHandoffDueAt())
            .resolves.toEqual(NOW);
        const [firstClaim, secondClaim] = await Promise.all([
            claimNextAutomationReplyHandoff({ now: NOW }),
            claimNextAutomationReplyHandoff({ now: NOW }),
        ]);
        const claim = [firstClaim, secondClaim].find((entry) => entry !== null) ?? null;
        expect([firstClaim, secondClaim].filter((entry) => entry !== null)).toHaveLength(1);
        const claimedCurrentness = await readCurrentness();

        expect(claim).toMatchObject({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            runId: RUN_ID,
            handoffId: HANDOFF_ID,
            occurrenceKey: OCCURRENCE_KEY,
            cause: {
                kind: "conversation",
                occurrenceKey: OCCURRENCE_KEY,
                occurredAt: NOW.getTime(),
            },
            attempt: 1,
            accountCurrentness: expect.objectContaining({
                mode: claimedCurrentness.mode,
                contentKeyFingerprint: claimedCurrentness.contentKeyFingerprint,
            }),
            runRevision: 1,
            resultEnvelope: RESULT_ENVELOPE,
            replyContextEnvelope: REPLY_CONTEXT_ENVELOPE,
            target: {
                actionPluginId: "happier.channels",
                actionLocalId: "automation/result-deliver-v1",
                machineId: "machine-1",
                machineInstallationId: "installation-1",
                materializationId: "materialization-1",
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true },
        })).resolves.toMatchObject({
            replyHandoffState: "handingOff",
            replyHandoffAttempt: 1,
        });
    });

    it("reuses the persisted claim expiry without an attempt-derived retry cadence while preserving positive provider hints and terminal settlement", async () => {
        await seedReadyHandoff();

        const firstClaim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(firstClaim).not.toBeNull();
        if (!firstClaim) return;
        const firstLease = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffDueAt: true } });
        await expect(settleAutomationReplyHandoff({
            claim: firstClaim,
            now: NOW,
            outcome: { kind: "retry", retryAfterMs: 0 },
        })).resolves.toEqual({ applied: true });
        const firstRetryAt = firstLease.replyHandoffDueAt!;
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toEqual(firstRetryAt);

        const secondClaim = await claimNextAutomationReplyHandoff({ now: firstRetryAt });
        expect(secondClaim).not.toBeNull();
        if (!secondClaim) return;
        const secondLease = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffDueAt: true } });
        await expect(settleAutomationReplyHandoff({
            claim: secondClaim,
            now: firstRetryAt,
            outcome: { kind: "retry", retryAfterMs: 0 },
        })).resolves.toEqual({ applied: true });
        const secondRetryAt = secondLease.replyHandoffDueAt!;
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toEqual(secondRetryAt);

        const thirdClaim = await claimNextAutomationReplyHandoff({ now: secondRetryAt });
        expect(thirdClaim).not.toBeNull();
        if (!thirdClaim) return;
        const thirdLease = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffDueAt: true } });
        await expect(settleAutomationReplyHandoff({
            claim: thirdClaim,
            now: secondRetryAt,
            outcome: { kind: "retry" },
        })).resolves.toEqual({ applied: true });
        const thirdRetryAt = thirdLease.replyHandoffDueAt!;
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toEqual(thirdRetryAt);

        const fourthClaim = await claimNextAutomationReplyHandoff({ now: thirdRetryAt });
        expect(fourthClaim).not.toBeNull();
        if (!fourthClaim) return;
        await expect(settleAutomationReplyHandoff({
            claim: fourthClaim,
            now: thirdRetryAt,
            outcome: { kind: "retry", retryAfterMs: 1_234 },
        })).resolves.toEqual({ applied: true });
        const positiveHintRetryAt = new Date(thirdRetryAt.getTime() + 1_234);
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toEqual(positiveHintRetryAt);

        const acceptedClaim = await claimNextAutomationReplyHandoff({ now: positiveHintRetryAt });
        expect(acceptedClaim).not.toBeNull();
        if (!acceptedClaim) return;
        await expect(settleAutomationReplyHandoff({
            claim: acceptedClaim,
            now: positiveHintRetryAt,
            outcome: { kind: "accepted" },
            accountCurrentness: await readCurrentness(),
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "accepted",
            replyHandoffDueAt: null,
        });
    });

    it("preserves an already expired claim deadline on a high-attempt hint-less retry instead of inventing a new one", async () => {
        await seedReadyHandoff({ attempt: 10 });

        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).toMatchObject({ attempt: 11 });
        if (!claim) return;
        const lease = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffDueAt: true } });
        expect(lease.replyHandoffDueAt).not.toBeNull();
        const settledAt = new Date(lease.replyHandoffDueAt!.getTime() + 1_000);
        await expect(settleAutomationReplyHandoff({
            claim,
            now: settledAt,
            outcome: { kind: "retry" },
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 11,
            replyHandoffDueAt: lease.replyHandoffDueAt,
        });
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toEqual(lease.replyHandoffDueAt);
    });

    it("settles a retry outcome to blocked with retryExhausted once the explicit attempt cap is reached", async () => {
        await seedReadyHandoff({ attempt: 11 });

        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).toMatchObject({ attempt: 12 });
        if (!claim) return;
        await expect(settleAutomationReplyHandoff({
            claim,
            now: new Date(NOW.getTime() + 1_000),
            outcome: { kind: "retry", retryAfterMs: 5_000 },
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "blocked",
            replyHandoffAttempt: 12,
            replyHandoffDueAt: null,
        });
        const events = await db.automationRunEvent.findMany({
            where: { runId: RUN_ID, type: "reply_handoff_blocked" },
            select: { payload: true },
        });
        expect(events).toEqual([{ payload: { errorCode: "retryExhausted" } }]);
    });

    it("fails closed without blocking a ready handoff or retaining an immediate wake when E2EE Account currentness is inconsistent", async () => {
        await seedReadyHandoff();
        const binding = createSignedAccountContentBinding();
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: {
                encryptionMode: "e2ee",
                publicKey: binding.publicKey,
            },
        });

        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toBeNull();
        await expect(claimNextAutomationReplyHandoff({ now: NOW })).resolves.toBeNull();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                revision: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 0,
            revision: 0,
        });
    });

    it("skips an inconsistent earliest Account to claim the next eligible handoffs without exposing or mutating skipped bytes", async () => {
        const inconsistentAccountId = "account-reply-handoff-inconsistent-earliest";
        const inconsistentAutomationId = "automation-reply-handoff-inconsistent-earliest";
        const inconsistentRunId = "run-reply-handoff-ordering-invalid-00";
        const inconsistentHandoffId = "handoff-reply-handoff-ordering-invalid-00";
        const healthyAccountId = "account-reply-handoff-healthy-later";
        const healthyAutomationId = "automation-reply-handoff-healthy-later";
        const healthyRunId = "run-reply-handoff-ordering-tertiary-healthy";
        const healthyHandoffId = "handoff-reply-handoff-ordering-tertiary-healthy";
        const secondaryHealthyRunId = "run-reply-handoff-ordering-secondary-healthy";
        const secondaryHealthyHandoffId = "handoff-reply-handoff-ordering-secondary-healthy";
        const inconsistentDueAt = new Date(NOW.getTime() - 10_000);
        const tiedCreatedAt = new Date(inconsistentDueAt.getTime() + 1_000);
        const laterCreatedAt = new Date(tiedCreatedAt.getTime() + 1_000);
        const privateResultEnvelope = JSON.stringify({
            t: "encrypted",
            c: "private-inconsistent-handoff-result-sentinel",
        });
        const privateReplyContextEnvelope = JSON.stringify({
            t: "encrypted",
            c: "private-inconsistent-handoff-context-sentinel",
        });
        const createHealthyResultEnvelope = (runId: string, handoffId: string) => JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    accountId: healthyAccountId,
                    automationId: healthyAutomationId,
                    runId,
                    handoffId,
                },
                result: { v: 1, kind: "text", text: "Healthy result" },
            },
        });
        const createHealthyReplyContextEnvelope = (occurrenceKey: string) => JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    automationId: healthyAutomationId,
                    occurrenceKey,
                },
                opaqueContext: {
                    conversationId: "healthy-conversation",
                    messageId: "healthy-message",
                },
            },
        });
        const healthyResultEnvelope = createHealthyResultEnvelope(healthyRunId, healthyHandoffId);
        const healthyOccurrenceKey = deriveAutomationOccurrenceKeyV1({
            v: 1,
            kind: "conversation",
            bindingId: "reply-handoff-discovery-healthy",
            occurrenceId: "healthy-occurrence",
            occurredAt: inconsistentDueAt.getTime(),
            caller: {
                pluginId: "happier.channels",
                contributionLocalId: "observation/ingest-v1",
                machineId: "machine-healthy",
            },
            input: { sender: { id: "healthy-sender" }, text: "Healthy result" },
            replyContextIdentity: "healthy-reply-context",
        });
        const healthyReplyContextEnvelope = createHealthyReplyContextEnvelope(healthyOccurrenceKey);
        const secondaryHealthyResultEnvelope = createHealthyResultEnvelope(
            secondaryHealthyRunId,
            secondaryHealthyHandoffId,
        );
        const secondaryHealthyOccurrenceKey = deriveAutomationOccurrenceKeyV1({
            v: 1,
            kind: "conversation",
            bindingId: "reply-handoff-discovery-healthy",
            occurrenceId: "secondary-healthy-occurrence",
            occurredAt: inconsistentDueAt.getTime(),
            caller: {
                pluginId: "happier.channels",
                contributionLocalId: "observation/ingest-v1",
                machineId: "machine-healthy",
            },
            input: { sender: { id: "healthy-sender" }, text: "Secondary healthy result" },
            replyContextIdentity: "secondary-healthy-reply-context",
        });
        const secondaryHealthyReplyContextEnvelope = createHealthyReplyContextEnvelope(
            secondaryHealthyOccurrenceKey,
        );
        const binding = createSignedAccountContentBinding();
        await db.account.createMany({
            data: [
                {
                    id: inconsistentAccountId,
                    encryptionMode: "e2ee",
                    publicKey: binding.publicKey,
                },
                {
                    id: healthyAccountId,
                    encryptionMode: "plain",
                    publicKey: null,
                },
            ],
        });
        await db.automation.createMany({
            data: [
                {
                    id: inconsistentAutomationId,
                    accountId: inconsistentAccountId,
                    name: "Inconsistent earliest reply",
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({
                        kind: "happier_automation_template_encrypted_v1",
                        payloadCiphertext: "private-inconsistent-template-sentinel",
                    }),
                    templateVersion: 1,
                },
                {
                    id: healthyAutomationId,
                    accountId: healthyAccountId,
                    name: "Healthy later reply",
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({
                        kind: "happier_automation_template_plain_v1",
                        payload: { prompt: "healthy reply" },
                    }),
                    templateVersion: 1,
                },
            ],
        });
        // `invalid-31` fills the first 32-row page. The first healthy row
        // shares its due/creation values and is reachable only by `id`; once
        // leased, the later-created healthy row is reachable only by
        // `createdAt`.
        const inconsistentRuns = Array.from({ length: 33 }, (_, index) => {
            const orderingSuffix = String(index).padStart(2, "0");
            return {
                id: `run-reply-handoff-ordering-invalid-${orderingSuffix}`,
                automationId: inconsistentAutomationId,
                accountId: inconsistentAccountId, linkedAccountId: inconsistentAccountId,
                state: "succeeded" as const,
                causeKind: "conversation" as const,
                causeOccurredAt: inconsistentDueAt,
                occurrenceKey: `inconsistent-earliest-occurrence-${index}`,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                resultEnvelope: privateResultEnvelope,
                replyContextEnvelope: privateReplyContextEnvelope,
                replyHandoffActionPluginId: "happier.channels",
                replyHandoffActionLocalId: "automation/result-deliver-v1",
                replyHandoffTargetMachineId: "machine-inconsistent",
                replyHandoffTargetMachineInstallationId: "installation-inconsistent",
                replyHandoffTargetMaterializationId: "materialization-inconsistent",
                replyHandoffId: `handoff-reply-handoff-ordering-invalid-${orderingSuffix}`,
                replyHandoffState: "ready" as const,
                replyHandoffAttempt: 0,
                replyHandoffDueAt: inconsistentDueAt,
                scheduledAt: inconsistentDueAt,
                dueAt: inconsistentDueAt,
                finishedAt: inconsistentDueAt,
                createdAt: tiedCreatedAt,
            };
        });
        await db.automationRun.createMany({
            data: [
                ...inconsistentRuns,
                {
                    id: healthyRunId,
                    automationId: healthyAutomationId,
                    accountId: healthyAccountId, linkedAccountId: healthyAccountId,
                    state: "succeeded",
                    causeKind: "conversation",
                    causeOccurredAt: inconsistentDueAt,
                    occurrenceKey: healthyOccurrenceKey,
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    resultEnvelope: healthyResultEnvelope,
                    replyContextEnvelope: healthyReplyContextEnvelope,
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: "machine-healthy",
                    replyHandoffTargetMachineInstallationId: "installation-healthy",
                    replyHandoffTargetMaterializationId: "materialization-healthy",
                    replyHandoffId: healthyHandoffId,
                    replyHandoffState: "ready",
                    replyHandoffAttempt: 0,
                    replyHandoffDueAt: inconsistentDueAt,
                    scheduledAt: inconsistentDueAt,
                    dueAt: inconsistentDueAt,
                    finishedAt: inconsistentDueAt,
                    createdAt: tiedCreatedAt,
                },
                {
                    id: secondaryHealthyRunId,
                    automationId: healthyAutomationId,
                    accountId: healthyAccountId, linkedAccountId: healthyAccountId,
                    state: "succeeded",
                    causeKind: "conversation",
                    causeOccurredAt: inconsistentDueAt,
                    occurrenceKey: secondaryHealthyOccurrenceKey,
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    resultEnvelope: secondaryHealthyResultEnvelope,
                    replyContextEnvelope: secondaryHealthyReplyContextEnvelope,
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: "machine-healthy",
                    replyHandoffTargetMachineInstallationId: "installation-healthy",
                    replyHandoffTargetMaterializationId: "materialization-healthy",
                    replyHandoffId: secondaryHealthyHandoffId,
                    replyHandoffState: "ready",
                    replyHandoffAttempt: 0,
                    replyHandoffDueAt: inconsistentDueAt,
                    scheduledAt: inconsistentDueAt,
                    dueAt: inconsistentDueAt,
                    finishedAt: inconsistentDueAt,
                    createdAt: laterCreatedAt,
                },
            ],
        });

        const tertiaryClaim = await claimNextAutomationReplyHandoff({ now: NOW });

        expect(tertiaryClaim).toMatchObject({
            accountId: healthyAccountId,
            automationId: healthyAutomationId,
            runId: healthyRunId,
            handoffId: healthyHandoffId,
            occurrenceKey: healthyOccurrenceKey,
            cause: {
                kind: "conversation",
                occurrenceKey: healthyOccurrenceKey,
                occurredAt: inconsistentDueAt.getTime(),
            },
            attempt: 1,
            resultEnvelope: healthyResultEnvelope,
            replyContextEnvelope: healthyReplyContextEnvelope,
        });
        const secondaryClaim = await claimNextAutomationReplyHandoff({ now: NOW });

        expect(secondaryClaim).toMatchObject({
            accountId: healthyAccountId,
            automationId: healthyAutomationId,
            runId: secondaryHealthyRunId,
            handoffId: secondaryHealthyHandoffId,
            occurrenceKey: secondaryHealthyOccurrenceKey,
            cause: {
                kind: "conversation",
                occurrenceKey: secondaryHealthyOccurrenceKey,
                occurredAt: inconsistentDueAt.getTime(),
            },
            attempt: 1,
            resultEnvelope: secondaryHealthyResultEnvelope,
            replyContextEnvelope: secondaryHealthyReplyContextEnvelope,
        });
        expect(JSON.stringify([tertiaryClaim, secondaryClaim]))
            .not.toContain("private-inconsistent-handoff");
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: inconsistentRunId },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
                revision: true,
                resultEnvelope: true,
                replyContextEnvelope: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 0,
            replyHandoffDueAt: inconsistentDueAt,
            revision: 0,
            resultEnvelope: privateResultEnvelope,
            replyContextEnvelope: privateReplyContextEnvelope,
        });
        const healthyAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: healthyRunId },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
                revision: true,
            },
        });
        expect(healthyAfter).toMatchObject({
            replyHandoffState: "handingOff",
            replyHandoffAttempt: 1,
            revision: 1,
        });
        const secondaryHealthyAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: secondaryHealthyRunId },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
                revision: true,
            },
        });
        expect(secondaryHealthyAfter).toMatchObject({
            replyHandoffState: "handingOff",
            replyHandoffAttempt: 1,
            revision: 1,
        });
        expect(secondaryHealthyAfter.replyHandoffDueAt).toEqual(healthyAfter.replyHandoffDueAt);
        await expect(findNextAutomationReplyHandoffDueAt())
            .resolves.toEqual(healthyAfter.replyHandoffDueAt);
    });

    it("fails closed without requeuing a claimed handoff when E2EE Account currentness becomes inconsistent", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        const binding = createSignedAccountContentBinding();
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: {
                encryptionMode: "e2ee",
                publicKey: binding.publicKey,
            },
        });

        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "retry", retryAfterMs: 5_000 },
        })).resolves.toEqual({ applied: false });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                revision: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "handingOff",
            replyHandoffAttempt: 1,
            revision: 1,
        });
    });

    it("fences stale claim authority but permits a retry after unrelated Account sequence movement", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        await expect(settleAutomationReplyHandoff({
            claim: { ...claim, attempt: claim.attempt - 1 },
            now: NOW,
            outcome: {
                kind: "retry",
                retryAfterMs: 5_000,
            },
        })).resolves.toEqual({ applied: false });

        await db.account.update({ where: { id: ACCOUNT_ID }, data: { seq: { increment: 1 } } });
        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: {
                kind: "retry",
                retryAfterMs: 5_000,
            },
        })).resolves.toEqual({ applied: true });
        await expect(findNextAutomationReplyHandoffDueAt())
            .resolves.toEqual(new Date(NOW.getTime() + 5_000));

        const reClaim = await claimNextAutomationReplyHandoff({
            now: new Date(NOW.getTime() + 5_000),
        });
        expect(reClaim).toMatchObject({
            handoffId: HANDOFF_ID,
            occurrenceKey: OCCURRENCE_KEY,
            cause: {
                kind: "conversation",
                occurrenceKey: OCCURRENCE_KEY,
                occurredAt: NOW.getTime(),
            },
            attempt: 2,
        });

        await expect(settleAutomationReplyHandoff({
            claim: reClaim!,
            now: new Date(NOW.getTime() + 5_000),
            outcome: { kind: "accepted" },
            accountCurrentness: await readCurrentness(),
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "accepted",
            replyHandoffDueAt: null,
        });
    });

    it("reclaims a handing-off attempt exactly at lease expiry with the same stable handoff id", async () => {
        await seedReadyHandoff({
            state: "handingOff",
            attempt: 4,
            dueAt: NOW,
        });

        await expect(claimNextAutomationReplyHandoff({ now: new Date(NOW.getTime() - 1) }))
            .resolves.toBeNull();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });

        expect(claim).toMatchObject({
            handoffId: HANDOFF_ID,
            occurrenceKey: OCCURRENCE_KEY,
            cause: {
                kind: "conversation",
                occurrenceKey: OCCURRENCE_KEY,
                occurredAt: NOW.getTime(),
            },
            attempt: 5,
            resultEnvelope: RESULT_ENVELOPE,
            replyContextEnvelope: REPLY_CONTEXT_ENVELOPE,
        });
    });

    it("settles suppression terminally from its typed result instead of retrying", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "suppressed" },
            accountCurrentness: await readCurrentness(),
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "suppressed",
            replyHandoffDueAt: null,
        });
    });

    it("accepts terminal custody across later unrelated Account sequence movement", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        // The custody Action advanced Account.seq, then another unrelated
        // Account mutation won before the settlement reached the server.
        // Neither write changed the content mode/key or the frozen handoff.
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: { seq: { increment: 1 } },
        });
        const postCustodyCurrentness = await readCurrentness();
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: { seq: { increment: 1 } },
        });

        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "accepted" },
            accountCurrentness: postCustodyCurrentness,
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "accepted",
            replyHandoffDueAt: null,
        });
    });

    it("accepts the exact post-custody witness when only Account sequence advanced during the effect", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: { seq: { increment: 1 } },
        });
        const postCustodyCurrentness = await readCurrentness();

        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "accepted" },
            accountCurrentness: postCustodyCurrentness,
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "accepted",
            replyHandoffDueAt: null,
        });
    });

    it("retries blocked custody in place without rotating any frozen handoff fact", async () => {
        await seedReadyHandoff({ state: "blocked", dueAt: null, attempt: 12 });
        const before = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID } });

        await expect(retryBlockedAutomationReplyHandoff({
            accountId: "another-account",
            runId: RUN_ID,
            now: NOW,
        })).resolves.toBeNull();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "blocked",
            replyHandoffDueAt: null,
        });

        await expect(retryBlockedAutomationReplyHandoff({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            now: NOW,
        })).resolves.toMatchObject({
            id: RUN_ID,
            replyHandoffState: "ready",
            replyHandoffDueAt: NOW,
        });

        const after = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID } });
        expect(after).toMatchObject({
            replyHandoffState: "ready",
            replyHandoffDueAt: NOW,
            replyHandoffAttempt: 0,
            replyHandoffId: before.replyHandoffId,
            replyHandoffActionPluginId: before.replyHandoffActionPluginId,
            replyHandoffActionLocalId: before.replyHandoffActionLocalId,
            replyHandoffTargetMachineId: before.replyHandoffTargetMachineId,
            replyHandoffTargetMachineInstallationId: before.replyHandoffTargetMachineInstallationId,
            replyHandoffTargetMaterializationId: before.replyHandoffTargetMaterializationId,
            resultEnvelope: before.resultEnvelope,
            replyContextEnvelope: before.replyContextEnvelope,
        });

        await expect(retryBlockedAutomationReplyHandoff({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            now: new Date(NOW.getTime() + 1),
        })).resolves.toMatchObject({
            id: RUN_ID,
            replyHandoffState: "ready",
            replyHandoffDueAt: NOW,
        });
    });

    it("returns a transformed claimed handoff to ready instead of terminally blocking newer Run bytes", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;

        const transformedResultEnvelope = JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    accountId: ACCOUNT_ID,
                    automationId: AUTOMATION_ID,
                    runId: RUN_ID,
                    handoffId: HANDOFF_ID,
                },
                result: { v: 1, kind: "text", text: "Transformed result" },
            },
        });
        const transformedReplyContextEnvelope = JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    automationId: AUTOMATION_ID,
                    occurrenceKey: OCCURRENCE_KEY,
                },
                opaqueContext: {
                    conversationId: "conversation-transformed",
                    messageId: "message-transformed",
                },
            },
        });
        await db.automationRun.update({
            where: { id: RUN_ID },
            data: {
                resultEnvelope: transformedResultEnvelope,
                replyContextEnvelope: transformedReplyContextEnvelope,
                revision: { increment: 1 },
                updatedAt: new Date(NOW.getTime() + 1),
            },
        });
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: { seq: { increment: 1 } },
        });

        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            // This models a daemon that could not open the old claimed bytes
            // after the Account/Run transition and reported the fresh witness.
            outcome: { kind: "blocked" },
            accountCurrentness: await readCurrentness(),
        })).resolves.toEqual({ applied: true });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                resultEnvelope: true,
                replyContextEnvelope: true,
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            resultEnvelope: transformedResultEnvelope,
            replyContextEnvelope: transformedReplyContextEnvelope,
            replyHandoffState: "ready",
            replyHandoffDueAt: NOW,
        });
    });

    async function readHandoffRow() {
        return await db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffId: true,
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
                resultEnvelope: true,
                replyContextEnvelope: true,
                revision: true,
            },
        });
    }

    it("mints a distinct delivery identity with a fresh attempt budget for an explicitly authorized new delivery", async () => {
        await seedReadyHandoff({
            state: "accepted",
            attempt: 12,
            dueAt: null,
        });
        const accepted = await readHandoffRow();

        const run = await authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: accepted.revision,
            now: NOW,
        });

        expect(run).toMatchObject({ replyHandoffAttempt: 0 });
        const redelivering = await readHandoffRow();
        // A conscious new delivery is a different delivery: it must not reuse
        // the identity whose external outcome the user is unsure about, or the
        // custody owner would rejoin that exact obligation and send nothing.
        expect(redelivering.replyHandoffId).toBe(`${HANDOFF_ID}#2`);
        expect(redelivering).toMatchObject({
            replyHandoffState: "ready",
            replyHandoffAttempt: 0,
            replyHandoffDueAt: NOW,
            resultEnvelope: RESULT_ENVELOPE,
            replyContextEnvelope: REPLY_CONTEXT_ENVELOPE,
            revision: accepted.revision + 1,
        });
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).toMatchObject({ handoffId: redelivering.replyHandoffId, attempt: 1 });
        await expect(settleAutomationReplyHandoff({
            claim: claim!,
            now: NOW,
            outcome: { kind: "retry", retryAfterMs: 5_000 },
        })).resolves.toEqual({ applied: true });
        await expect(readHandoffRow()).resolves.toMatchObject({
            replyHandoffState: "ready",
            replyHandoffAttempt: 1,
        });
    });

    it("suppresses the untried new delivery if its computer is withdrawn immediately", async () => {
        await seedReadyHandoff({ state: "accepted", attempt: 12, dueAt: null });
        const accepted = await readHandoffRow();
        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: accepted.revision,
            now: NOW,
        })).resolves.not.toBeNull();

        await inTx(async (tx) => await settleAutomationReplyHandoffsForRevokedMachineTx({
            tx,
            accountId: ACCOUNT_ID,
            machineId: "machine-1",
            now: NOW,
        }));

        await expect(readHandoffRow()).resolves.toMatchObject({
            replyHandoffId: `${HANDOFF_ID}#2`,
            replyHandoffState: "suppressed",
            replyHandoffAttempt: 0,
            replyHandoffDueAt: null,
        });
        await expect(claimNextAutomationReplyHandoff({ now: NOW })).resolves.toBeNull();
    });

    it("refuses a replayed authorization at a superseded revision so a lost response cannot mint a second delivery", async () => {
        await seedReadyHandoff({
            state: "accepted",
            attempt: 1,
            dueAt: null,
        });
        const accepted = await readHandoffRow();

        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: accepted.revision,
            now: NOW,
        })).resolves.not.toBeNull();
        const minted = await readHandoffRow();

        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: accepted.revision,
            now: NOW,
        })).resolves.toBeNull();
        await expect(readHandoffRow()).resolves.toEqual(minted);
    });

    it.each([
        ["a handoff that never reached accepted custody", { state: "ready" as const, dueAt: NOW }],
        ["a handoff Channels refused outright", { state: "suppressed" as const, dueAt: null }],
    ])("refuses an explicit new delivery for %s", async (_description, seed) => {
        await seedReadyHandoff(seed);
        const before = await readHandoffRow();

        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: before.revision,
            now: NOW,
        })).resolves.toBeNull();
        await expect(readHandoffRow()).resolves.toEqual(before);
    });

    it("refuses an explicit new delivery whose immutable stored handoff can never be dispatched", async () => {
        await seedReadyHandoff({
            state: "accepted",
            attempt: 1,
            dueAt: null,
            resultEnvelope: JSON.stringify({ t: "encrypted", c: "opaque-ciphertext" }),
        });
        const before = await readHandoffRow();

        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            expectedRevision: before.revision,
            now: NOW,
        })).resolves.toBeNull();
        await expect(readHandoffRow()).resolves.toEqual(before);
    });

    it("refuses terminal settlement without the exact post-effect Account content authority", async () => {
        await seedReadyHandoff();
        const claim = await claimNextAutomationReplyHandoff({ now: NOW });
        expect(claim).not.toBeNull();
        if (!claim) return;
        const currentness = await readCurrentness();

        // Terminal custody now settles from the typed Channels result alone,
        // so the Account fences are the whole proof: a missing witness and a
        // witness naming another content authority must both refuse.
        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "accepted" },
        })).resolves.toEqual({ applied: false });
        await expect(settleAutomationReplyHandoff({
            claim,
            now: NOW,
            outcome: { kind: "suppressed" },
            accountCurrentness: {
                ...currentness,
                contentKeyFingerprint: "aemk1_other-content",
            },
        })).resolves.toEqual({ applied: false });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                revision: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "handingOff",
            replyHandoffAttempt: 1,
            revision: 1,
        });
    });

    it("retains no private reply-handoff receipt column on the deployed Run table", async () => {
        const columns = await db.$queryRawUnsafe<ReadonlyArray<{ name: string }>>(
            "SELECT name FROM pragma_table_info('AutomationRun')",
        );
        const names = columns.map((column) => column.name);

        expect(names).toContain("replyHandoffState");
        expect(names).not.toContain("replyHandoffReceiptEnvelope");
    });

    it("fails closed when stored handoff content no longer matches the Account mode", async () => {
        await seedReadyHandoff({
            resultEnvelope: JSON.stringify({ t: "encrypted", c: "opaque-ciphertext" }),
        });

        await expect(claimNextAutomationReplyHandoff({ now: NOW })).resolves.toBeNull();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "blocked",
            replyHandoffDueAt: null,
        });
    });
});
