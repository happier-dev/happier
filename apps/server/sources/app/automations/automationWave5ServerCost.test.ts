import { afterEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    admitAccountWritePolicy,
    buildAutomationConversationOccurrenceEvidenceV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    createCanonicalJsonSigningInput,
    deriveAutomationOccurrenceKeyV1,
    deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
    sealAutomationOccurrenceTriggerEvidenceEnvelopeV1,
    sealAutomationRunTriggerEvidenceEnvelopeV1,
} from "@happier-dev/protocol";
import * as automationSubjectMod from "@happier-dev/protocol/automations/automationSubjectV1";
import { encodePlainAutomationOccurrenceEvidence } from "./automationOccurrencePersistence";

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
    assertCurrentCallerCalls: 0,
}));

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import("@/app/api/testkit/dbMocks");
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock("@/storage/db", async (original) => ({
    ...await original<typeof import("@/storage/db")>(),
    db: transactions.wrapDb({}),
}));

vi.mock("@/storage/prisma", async (original) => ({
    ...await original<typeof import("@/storage/prisma")>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));

vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: vi.fn(async () => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    readCurrentServerIdentityId: vi.fn(async () => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
}));

vi.mock("./automationEventCurrentness", async (original) => ({
    ...await original<typeof import("./automationEventCurrentness")>(),
    assertCurrentAutomationEventCallerMaterializationTx: vi.fn(async () => {
        boundary.assertCurrentCallerCalls += 1;
        return {
            version: "1.0.0",
            pluginMaterializationRevision: 1n,
            eventDeclarationRelease: {
                release: { pluginId: "happier.channels", version: "1.0.0" },
                archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            },
        };
    }),
}));

import {
    admitAutomationConversationV1,
    admitEncryptedAutomationConversationV1,
} from "./automationConversationAdmissionService";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    boundary.assertCurrentCallerCalls = 0;
});

describe("Wave 5 server consolidation & query cost contracts (unit / postgres)", () => {
    it("W5-BE-05: plain & encrypted duplicate Conversation replays rejoin before publication locks and encryption fence", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        vi.stubEnv("HAPPY_DB_PROVIDER", "postgres");

        const accountId = "acc-conv-1";
        const automationId = "auto-conv-1";
        const caller = {
            pluginId: "happier.channels",
            contributionLocalId: "provider/observation-ingest-v1",
            machineId: "machine-1",
            machineInstallationId: "inst-1",
            materializationId: "mat-1",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };
        const occurredAt = 1_723_247_200_000;
        const plainInput = {
            automationId,
            bindingId: "binding-conv-1",
            occurrenceId: "occ-plain-1",
            occurredAt,
            sender: { id: "sender-1" },
            text: "Please summarize",
            resultDelivery: { kind: "none" as const },
        };
        const plainEvidence = buildAutomationConversationOccurrenceEvidenceV1({
            accountMode: "plain",
            bindingId: plainInput.bindingId,
            occurrenceId: plainInput.occurrenceId,
            occurredAt: plainInput.occurredAt,
            caller: {
                pluginId: caller.pluginId,
                contributionLocalId: caller.contributionLocalId,
                machineId: caller.machineId,
            },
            sender: plainInput.sender,
            text: plainInput.text,
            resultDelivery: plainInput.resultDelivery,
        });
        const plainOccurrenceKey = deriveAutomationOccurrenceKeyV1(plainEvidence);

        const counts = {
            publicationAutomationReads: 0,
            fenceAccountReads: 0,
            automationReads: 0,
            runFindFirstCalls: 0,
        };

        boundary.tx = {
            $executeRawUnsafe: async () => 1,
            $queryRawUnsafe: async () => [],
            automation: {
                findMany: async () => {
                    counts.publicationAutomationReads += 1;
                    return [];
                },
                findUnique: async () => {
                    counts.publicationAutomationReads += 1;
                    return { id: automationId };
                },
                findFirst: async () => {
                    counts.automationReads += 1;
                    return { targetType: "new_session" };
                },
            },
            account: {
                findUnique: async () => {
                    counts.fenceAccountReads += 1;
                    return {
                        publicKey: null,
                        seq: 1,
                        encryptionMode: "plain",
                        contentPublicKey: null,
                        contentPublicKeySig: null,
                    };
                },
            },
            automationRun: {
                findFirst: async () => {
                    counts.runFindFirstCalls += 1;
                    return {
                        id: "run-conv-plain-1",
                        errorCode: null,
                        accountId,
                        triggerId: null,
                        causeKind: "conversation",
                        causeOccurredAt: new Date(occurredAt),
                        occurrenceKey: plainOccurrenceKey,
                        occurrenceEvidenceEqualityTag: null,
                        causeSourceSelectorId: null,
                        triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(plainEvidence),
                        replyContextEnvelope: null,
                        replyHandoffActionPluginId: null,
                        replyHandoffActionLocalId: null,
                        replyHandoffTargetMachineId: null,
                        replyHandoffTargetMachineInstallationId: null,
                        replyHandoffTargetMaterializationId: null,
                        replyHandoffId: null,
                        replyHandoffState: "none",
                        replyHandoffAttempt: 0,
                        replyHandoffDueAt: null,
                    };
                },
            },
        };

        const plainResult = await admitAutomationConversationV1({
            accountId,
            caller,
            input: plainInput,
        });

        expect(plainResult).toEqual({
            kind: "rejoined",
            runId: "run-conv-plain-1",
            checkpointSafe: true,
        });
        expect(counts.runFindFirstCalls).toBe(1);
        expect(counts.publicationAutomationReads).toBe(0);
        expect(counts.fenceAccountReads).toBe(0);
        expect(counts.automationReads).toBe(0);

        // Reset counters and test encrypted duplicate conversation occurrence replay
        counts.publicationAutomationReads = 0;
        counts.fenceAccountReads = 0;
        counts.automationReads = 0;
        counts.runFindFirstCalls = 0;

        const content = tweetnacl.box.keyPair();
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: "e2ee",
            material: { type: "dataKey", machineKey: content.secretKey },
            dataKeyPublicKey: content.publicKey,
        });
        const accountCurrentness = {
            mode: "e2ee" as const,
            version: 1,
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                snapshot.contentPublicKeyFingerprint,
            ),
        };
        const encEvidence = buildAutomationConversationOccurrenceEvidenceV1({
            accountMode: "e2ee",
            bindingId: "binding-conv-1",
            occurrenceId: "occ-enc-1",
            occurredAt,
            caller: {
                pluginId: caller.pluginId,
                contributionLocalId: caller.contributionLocalId,
                machineId: caller.machineId,
            },
            sender: { id: "sender-1" },
            text: "Please summarize",
            resultDelivery: { kind: "none" },
        });
        const encryptedOccurrenceKey = deriveAutomationOccurrenceKeyV1(encEvidence);
        const encTriggerEvidenceEnvelope = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
            evidence: encEvidence,
            randomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => (index + 17) % 251),
        });
        const encExecutionTriggerEvidenceEnvelope = sealAutomationRunTriggerEvidenceEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material,
            evidence: { ...encEvidence, observationReceivedAt: occurredAt + 500 },
            randomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => (index + 97) % 251),
        });
        const equalityTag = deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
            material: snapshot.material,
            accountId,
            automationId,
            evidence: encEvidence,
        });

        boundary.tx.account = {
            findUnique: async () => {
                counts.fenceAccountReads += 1;
                return {
                    publicKey: "e2ee-key",
                    seq: 1,
                    encryptionMode: "e2ee",
                    contentPublicKey: Buffer.from(content.publicKey),
                    contentPublicKeySig: Buffer.from("sig"),
                };
            },
        };
        boundary.tx.automationRun = {
            findFirst: async () => {
                counts.runFindFirstCalls += 1;
                return {
                    id: "run-conv-enc-1",
                    errorCode: null,
                    accountId,
                    triggerId: null,
                    causeKind: "conversation",
                    causeOccurredAt: new Date(occurredAt),
                    occurrenceKey: encryptedOccurrenceKey,
                    occurrenceEvidenceEqualityTag: equalityTag,
                    causeSourceSelectorId: null,
                    triggerEvidenceEnvelope: createCanonicalJsonSigningInput(encTriggerEvidenceEnvelope),
                    replyContextEnvelope: null,
                    replyHandoffActionPluginId: null,
                    replyHandoffActionLocalId: null,
                    replyHandoffTargetMachineId: null,
                    replyHandoffTargetMachineInstallationId: null,
                    replyHandoffTargetMaterializationId: null,
                    replyHandoffId: null,
                    replyHandoffState: "none",
                    replyHandoffAttempt: 0,
                    replyHandoffDueAt: null,
                };
            },
        };

        const encResult = await admitEncryptedAutomationConversationV1({
            accountId,
            caller,
            hostEvidence: {
                v: 1,
                t: "encrypted",
                accountCurrentness,
                automationId,
                occurrenceKey: encryptedOccurrenceKey,
                occurredAt,
                triggerEvidenceEnvelope: encTriggerEvidenceEnvelope,
                executionTriggerEvidenceEnvelope: encExecutionTriggerEvidenceEnvelope,
                occurrenceEvidenceEqualityTag: equalityTag,
            },
        });

        expect(encResult).toEqual({
            kind: "rejoined",
            runId: "run-conv-enc-1",
            checkpointSafe: true,
        });
        expect(counts.runFindFirstCalls).toBe(1);
        expect(counts.publicationAutomationReads).toBe(0);
        expect(counts.fenceAccountReads).toBe(0);
        expect(counts.automationReads).toBe(0);
    });
});

describe("W42-D Server automationActionIndex lazy audience projection cost contract", () => {
    it("skips shared projection for owner-only updates and skips DB/projection work when no recipient admission changed", async () => {
        const { inTx } = await import("@/storage/inTx");
        const { eventRouter } = await import("@/app/events/eventRouter");
        const { publishWorkflowActionIndexChangedInTx } = await import("./automationActionIndex");
        const sharedKeySpy = vi.spyOn(automationSubjectMod, "automationSubjectSharedKeyV1");
        const emitSpy = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        const definition = {
            id: "auto_w42d_1",
            accountId: "acc_owner",
            workflowDefinitionId: "wf_w42d_1",
            scopeSessionId: null,
            templateVersion: 2,
            enabled: true,
            deletedAt: null,
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
            triggers: Array.from({ length: 10 }, (_, i) => ({
                id: `trig_${i}`,
                kind: "action",
                revision: 1,
                enabled: true,
                deletedAt: null,
                definitionEnvelope: null,
                actionId: "session.message.send",
                actionIdsJson: JSON.stringify(["session.message.send"]),
                phase: "before",
                mode: "wait",
                onFailure: null,
                subjectKind: "session",
                subjectKey: `sess_${i}`,
                reachesOthers: true,
                consentForAutomationId: null,
                consentForTriggerId: null,
                consentedWorkflowRevision: null,
            })),
        };
        const findMany = vi.fn().mockResolvedValue([definition]);
        boundary.tx = { automation: { findMany } };

        try {
            await inTx(async (tx) => {
                await publishWorkflowActionIndexChangedInTx(tx, {
                    workflowId: "wf_w42d_1",
                    workflowRevision: 2,
                    recipients: [{ accountId: "acc_owner", resolveCursor: () => 1 }],
                    admittedAccountIds: ["acc_owner"],
                });
            });
            expect(findMany).toHaveBeenCalledTimes(1);
            expect(sharedKeySpy).toHaveBeenCalledTimes(0);
            expect(emitSpy).toHaveBeenCalledTimes(1);

            findMany.mockClear();
            emitSpy.mockClear();
            await inTx(async (tx) => {
                await publishWorkflowActionIndexChangedInTx(tx, {
                    workflowId: "wf_w42d_1",
                    workflowRevision: 2,
                    recipients: [{ accountId: "acc_shared", resolveCursor: () => 2 }],
                    admittedAccountIds: ["acc_owner", "acc_shared"],
                    previousAccountIds: ["acc_owner", "acc_shared"],
                });
            });
            expect(findMany).toHaveBeenCalledTimes(0);
            expect(sharedKeySpy).toHaveBeenCalledTimes(0);
            expect(emitSpy).toHaveBeenCalledTimes(0);

            await inTx(async (tx) => {
                await publishWorkflowActionIndexChangedInTx(tx, {
                    workflowId: "wf_w42d_1",
                    workflowRevision: 2,
                    recipients: [{ accountId: "acc_shared", resolveCursor: () => 3 }],
                    admittedAccountIds: ["acc_owner", "acc_shared"],
                    previousAccountIds: ["acc_owner"],
                });
            });
            expect(findMany).toHaveBeenCalledTimes(1);
            expect(sharedKeySpy).toHaveBeenCalledTimes(10);
            expect(emitSpy).toHaveBeenCalledTimes(1);
        } finally {
            boundary.tx = {};
            sharedKeySpy.mockRestore();
            emitSpy.mockRestore();
        }
    });
});
