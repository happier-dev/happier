import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import {
    prepareVerifiedOtherResourceRecipientEnvelopeV1,
    type VerifiedOtherResourceRecipientV1,
} from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import {
    materializeWorkflowAcceptedSnapshotV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowRunAcceptedEnvelopesV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { verifyAccountContentKeyBindingForAccountPublicKey } from "@/app/encryption/accountContentKeyAdmission";
import {
    isArtifactAudienceContainedInTx,
    listArtifactHeaderPageForCaller,
    readArtifactRecipientCensusInTx,
} from "@/app/artifacts/artifactAccessService";
import { updateArtifactTx } from "@/app/artifacts/artifactWriteService";
import { recordVerifiedPolarOrdersInTx } from "@/app/billing/revenueLedger";
import { generateSupporterCode, transferSupporterRecordInTx } from "@/app/billing/supporterRecords";

import {
    matchAutomationAccountEncryptionMigrationPostStateInTx,
    migrateAutomationAccountEncryptionInTx,
    readAutomationAccountEncryptionMigrationInventoryInTx,
} from "./automationCrudService";

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    transactionId?: string;
}>;

async function captureTxPrismaActivity<T>(fn: () => Promise<T>): Promise<{
    result: T;
    queries: ObservedQuery[];
    maxConcurrentTxOps: number;
}> {
    const queries: ObservedQuery[] = [];
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (request) => {
            queries.push({
                model: request.model,
                action: request.action,
                transactionId: request.transactionId,
            });
            if (request.transactionId !== undefined) {
                const next = (inFlightByTx.get(request.transactionId) ?? 0) + 1;
                inFlightByTx.set(request.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (request) => {
            if (request.transactionId !== undefined) {
                const next = Math.max(0, (inFlightByTx.get(request.transactionId) ?? 1) - 1);
                inFlightByTx.set(request.transactionId, next);
            }
        },
    });
    try {
        const result = await fn();
        return { result, queries, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

function countModelQueries(queries: readonly ObservedQuery[], model: string, action?: string): number {
    return queries.filter((q) => q.model === model && (action === undefined || q.action === action)).length;
}

describe("W18-3 server Prisma tx serialization and Account encryption migration batching (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w18-tx-serial-migration-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function seedWorkflowMigrationAccount(runCount: number) {
        const keyPair = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keyPair.publicKey);
        const verifiedBinding = verifyAccountContentKeyBindingForAccountPublicKey({
            accountPublicKeyHex: binding.publicKey,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySig,
        });
        if (!verifiedBinding) throw new Error("Expected a verified target content binding");

        const account = await db.account.create({ data: { encryptionMode: "plain", ...binding } });
        const kem = await loadXWingDraft11();
        const xWing = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const targetAccountRecipient: VerifiedOtherResourceRecipientV1 = {
            recipientAccountId: account.id,
            publicKey: xWing.publicKey,
            bindingFingerprint: verifiedBinding.contentPublicKeyFingerprint,
        };
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: "{}" },
        });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: {
                version: 1,
                inputs: [],
                defaults: {
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
                blocks: [
                    {
                        kind: "step" as const,
                        id: "work",
                        document: { text: "Work", references: [], attachments: [] },
                        input: [],
                        result: { kind: "text" as const },
                    },
                ],
            },
            context: {
                source: { kind: "inline" },
                inputs: {},
                machineId: machine.id,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" },
                authorization: { principal: { kind: "host" } },
            },
            admission: { kind: "user" },
            effects: { resolveTargetAvailability: async () => true },
        });
        if (!materialized.ok) throw new Error(`Workflow fixture admission failed: ${materialized.error.code}`);

        const acceptedSnapshot = materialized.snapshot;
        const directiveRuns = [];
        for (let index = 0; index < runCount; index += 1) {
            const runId = randomUUID();
            const recordId = randomUUID();
            const runDataKey = tweetnacl.randomBytes(32);
            const e2eeMode = { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes };
            const acceptedBinding = {
                v: 1 as const,
                purpose: "accepted_snapshot" as const,
                accountId: account.id,
                runId,
            };
            const sourceAccepted = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain",
                binding: acceptedBinding,
                acceptedSnapshot,
            }));
            const { acceptedEnvelope: targetAccepted, displayEnvelope: targetDisplay } = sealWorkflowRunAcceptedEnvelopesV1({
                ...e2eeMode, accountId: account.id, runId, acceptedSnapshot,
            });
            const invocationBinding = {
                v: 1 as const,
                purpose: "invocation_progress" as const,
                accountId: account.id,
                runId,
                recordId,
                sequence: "0",
                parentRecordId: null,
                memberOrdinal: "0",
                attempt: "0",
            };
            const progress = {
                kind: "happier.workflow-progress.v1" as const,
                invocationPath: { blockId: "$root", scope: [] },
                blockKind: "root" as const,
                attempt: "0",
                logicalInvocationRecordId: recordId,
            };
            const sourceProgress = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: invocationBinding,
                progress,
            }));
            const targetProgress = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                ...e2eeMode,
                binding: invocationBinding,
                progress,
            }));
            await db.automationRun.create({
                data: {
                    id: runId,
                    accountId: account.id, linkedAccountId: account.id,
                    originKind: "direct",
                    causeKind: null,
                    state: "running",
                    scheduledAt: new Date(),
                    dueAt: new Date(),
                    workflowCustodyState: "pending",
                    workflowAcceptedSnapshotEnvelope: sourceAccepted,
                    executionInputEnvelope: null,
                    workflowInvocations: {
                        create: {
                            id: recordId,
                            sequence: 0n,
                            memberOrdinal: 0n,
                            attempt: 0n,
                            lifecycle: "running",
                            contentEnvelope: sourceProgress,
                        },
                    },
                },
            });
            const recipientKeyEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: targetAccountRecipient,
                dataKey: runDataKey,
                purpose: "workflow-run",
                kem,
                randomBytes: tweetnacl.randomBytes,
            });
            directiveRuns.push({
                runId,
                expectedRunRevision: 0,
                triggerEvidenceEnvelope: null,
                occurrenceEvidenceEqualityTag: null,
                executionInputEnvelope: null,
                resultEnvelope: null,
                replyContextEnvelope: null,
                failureDetailEnvelope: null,
                workflow: {
                    sourceAcceptedSnapshotEnvelope: sourceAccepted,
                    acceptedSnapshotEnvelope: targetAccepted,
                    displaySummaryEnvelope: targetDisplay,
                    sourceCheckpointEnvelope: null,
                    checkpointEnvelope: null,
                    expectedDataEncryptionKey: null,
                    recipientKeyEnvelopes: [recipientKeyEnvelope],
                    invocations: [{
                        id: recordId,
                        expectedContentRevision: "0",
                        sourceContentEnvelope: sourceProgress,
                        contentEnvelope: targetProgress,
                    }],
                },
            });
        }

        const directive = {
            action: "migrate" as const,
            templates: [],
            runs: directiveRuns,
        };
        return { account, directive, verifiedBinding, targetAccountRecipient };
    }

    it("F3: keeps workflowRunInvocation and workflowRunDataKeyEnvelope queries O(1) across R=2 vs R=12 migration runs with maxConcurrentTxOps=1", async () => {
        const measure = async (runCount: number) => {
            const { account, directive, verifiedBinding, targetAccountRecipient } = await seedWorkflowMigrationAccount(runCount);

            const plainInventory = await captureTxPrismaActivity(() =>
                inTx((tx) => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: account.id })),
            );
            expect(plainInventory.result.runs).toHaveLength(runCount);
            expect(plainInventory.maxConcurrentTxOps).toBe(1);
            expect(countModelQueries(plainInventory.queries, "AutomationRun", "findMany")).toBe(1);

            const migrate = await captureTxPrismaActivity(() =>
                inTx((tx) => migrateAutomationAccountEncryptionInTx({
                    tx,
                    accountId: account.id,
                    toMode: "e2ee",
                    directive,
                    ownerContentPublicKeyFingerprint: verifiedBinding.contentPublicKeyFingerprint,
                    targetAccountRecipient,
                })),
            );
            expect(migrate.result).toEqual({ status: "applied" });
            expect(migrate.maxConcurrentTxOps).toBe(1);

            await db.account.update({ where: { id: account.id }, data: { encryptionMode: "e2ee" } });

            const e2eeInventory = await captureTxPrismaActivity(() =>
                inTx((tx) => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: account.id })),
            );
            expect(e2eeInventory.result.runs).toHaveLength(runCount);
            expect(e2eeInventory.maxConcurrentTxOps).toBe(1);

            const postState = await captureTxPrismaActivity(() =>
                inTx((tx) => matchAutomationAccountEncryptionMigrationPostStateInTx({
                    tx,
                    accountId: account.id,
                    toMode: "e2ee",
                    directive,
                })),
            );
            expect(postState.result).toEqual({ status: "matched" });
            expect(postState.maxConcurrentTxOps).toBe(1);

            return {
                plainInventoryInvocations: countModelQueries(plainInventory.queries, "WorkflowRunInvocation"),
                migrateInvocationReads: countModelQueries(migrate.queries, "WorkflowRunInvocation", "findMany"),
                e2eeInventoryInvocations: countModelQueries(e2eeInventory.queries, "WorkflowRunInvocation"),
                e2eeInventoryEnvelopes: countModelQueries(e2eeInventory.queries, "WorkflowRunDataKeyEnvelope"),
                postStateInvocations: countModelQueries(postState.queries, "WorkflowRunInvocation"),
                postStateEnvelopes: countModelQueries(postState.queries, "WorkflowRunDataKeyEnvelope"),
            };
        };

        const small = await measure(2);
        const large = await measure(12);

        expect(large.plainInventoryInvocations - small.plainInventoryInvocations).toBe(0);
        expect(large.migrateInvocationReads - small.migrateInvocationReads).toBe(0);
        expect(large.e2eeInventoryInvocations - small.e2eeInventoryInvocations).toBe(0);
        expect(large.e2eeInventoryEnvelopes - small.e2eeInventoryEnvelopes).toBe(0);
        expect(large.postStateInvocations - small.postStateInvocations).toBe(0);
        expect(large.postStateEnvelopes - small.postStateEnvelopes).toBe(0);
    }, 120_000);

    it("F5 (Artifacts): serializes interactive tx queries in listArtifactHeaderPageForCaller, updateArtifactTx, isArtifactAudienceContainedInTx, and readArtifactRecipientCensusInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const reader = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({
            data: {
                name: "W18 Artifacts Team",
                memberships: {
                    create: [
                        { accountId: owner.id, role: "owner", status: "active" },
                        { accountId: reader.id, role: "member", status: "active" },
                    ],
                },
            },
        });
        const makePlainBytes = (value: unknown) =>
            new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent(value)));
        const plainKey = new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER));

        const directArtifactId = randomUUID();
        const teamArtifactId = randomUUID();
        const ownedArtifactId = randomUUID();
        await db.artifact.createMany({
            data: [
                {
                    id: directArtifactId,
                    accountId: owner.id,
                    header: makePlainBytes({ title: "Direct shared" }),
                    body: makePlainBytes({ body: "Direct body" }),
                    dataEncryptionKey: plainKey,
                    headerVersion: 1,
                    bodyVersion: 1,
                },
                {
                    id: teamArtifactId,
                    accountId: owner.id,
                    header: makePlainBytes({ title: "Team shared" }),
                    body: makePlainBytes({ body: "Team body" }),
                    dataEncryptionKey: plainKey,
                    headerVersion: 1,
                    bodyVersion: 1,
                },
                {
                    id: ownedArtifactId,
                    accountId: owner.id,
                    header: makePlainBytes({ title: "Owner doc" }),
                    body: makePlainBytes({ body: "Owner body" }),
                    dataEncryptionKey: plainKey,
                    headerVersion: 1,
                    bodyVersion: 1,
                },
            ],
        });
        await db.artifactGrant.createMany({
            data: [
                {
                    artifactId: directArtifactId,
                    principalKind: "account",
                    accountId: reader.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
                {
                    artifactId: teamArtifactId,
                    principalKind: "team",
                    teamId: team.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            ],
        });

        const page = await captureTxPrismaActivity(() =>
            listArtifactHeaderPageForCaller({
                actorAccountId: reader.id,
                cursor: null,
                limit: 20,
            }),
        );
        expect(page.result.items.map((item) => item.id).sort()).toEqual([directArtifactId, teamArtifactId].sort());
        expect(page.maxConcurrentTxOps).toBe(1);

        const updated = await captureTxPrismaActivity(() =>
            inTx((tx) => updateArtifactTx(tx, {
                actorUserId: owner.id,
                artifactId: ownedArtifactId,
                header: { bytes: makePlainBytes({ title: "Owner doc v2" }), expectedVersion: 1 },
            })),
        );
        expect(updated.result.ok).toBe(true);
        expect(updated.maxConcurrentTxOps).toBe(1);

        const contained = await captureTxPrismaActivity(() =>
            inTx((tx) => isArtifactAudienceContainedInTx(tx, {
                artifactId: ownedArtifactId,
                actorAccountId: owner.id,
            })),
        );
        expect(contained.result).toBe(true);
        expect(contained.maxConcurrentTxOps).toBe(1);

        const census = await captureTxPrismaActivity(() =>
            inTx((tx) => readArtifactRecipientCensusInTx(tx, {
                actorAccountId: owner.id,
                artifactId: ownedArtifactId,
            })),
        );
        expect(census.result.ok).toBe(true);
        expect(census.maxConcurrentTxOps).toBe(1);
    });

    it("F5 (Billing): batches payerUpdates in recordVerifiedPolarOrdersInTx and serializes tx queries in revenueLedger and supporterRecords", async () => {
        const env = { HAPPIER_PLANS__CONFIG: "cloud" };
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const productId = randomUUID();
        const subscriptionId = randomUUID();
        const occurredAt = new Date("2026-03-05T12:00:00.000Z");

        const payerOrderIds = Array.from({ length: 10 }, () => randomUUID());
        await db.billingRevenueEntry.createMany({
            data: payerOrderIds.map((orderId) => ({
                id: `polar:order:${orderId}`,
                accountId: null,
                provider: "polar",
                kind: "order",
                externalId: orderId,
                grossCents: 2400,
                feeCents: 120,
                feeEstimated: false,
                netCents: 2280,
                currency: "usd",
                occurredAt,
            })),
        });
        const payerOrders = payerOrderIds.map((orderId) => ({
            id: orderId,
            status: "paid",
            paid: true,
            product_id: productId,
            net_amount: 2400,
            applied_balance_amount: 0,
            refunded_amount: 0,
            platform_fee_amount: 120,
            platform_fee_currency: "usd",
            currency: "usd",
            created_at: occurredAt.toISOString(),
            subscription_id: subscriptionId,
            billing_reason: "subscription_cycle",
            metadata: { reference_id: account.id },
            customer: { external_id: account.id },
        }));

        const payerBatch = await captureTxPrismaActivity(() =>
            inTx((tx) => recordVerifiedPolarOrdersInTx(tx, payerOrders, account.id, env)),
        );
        expect(payerBatch.maxConcurrentTxOps).toBe(1);
        expect(countModelQueries(payerBatch.queries, "BillingRevenueEntry", "updateMany")).toBe(1);
        const attributed = await db.billingRevenueEntry.findMany({
            where: { id: { in: payerOrderIds.map((id) => `polar:order:${id}`) } },
            select: { accountId: true },
        });
        expect(attributed).toHaveLength(10);
        expect(attributed.every((row) => row.accountId === account.id)).toBe(true);

        const feeOrderIds = Array.from({ length: 4 }, () => randomUUID());
        await db.billingRevenueEntry.createMany({
            data: feeOrderIds.map((orderId) => ({
                id: `polar:order:${orderId}`,
                accountId: account.id,
                provider: "polar",
                kind: "order",
                externalId: orderId,
                grossCents: 2400,
                feeCents: 0,
                feeEstimated: true,
                netCents: 2400,
                currency: "usd",
                occurredAt,
            })),
        });
        const feeOrders = feeOrderIds.map((orderId) => ({
            id: orderId,
            status: "paid",
            paid: true,
            product_id: productId,
            net_amount: 2400,
            applied_balance_amount: 0,
            refunded_amount: 0,
            platform_fee_amount: 120,
            platform_fee_currency: "usd",
            currency: "usd",
            created_at: occurredAt.toISOString(),
            subscription_id: subscriptionId,
            billing_reason: "subscription_cycle",
            metadata: { reference_id: account.id },
            customer: { external_id: account.id },
        }));

        const feeUpdate = await captureTxPrismaActivity(() =>
            inTx((tx) => recordVerifiedPolarOrdersInTx(tx, feeOrders, account.id, env)),
        );
        expect(feeUpdate.maxConcurrentTxOps).toBe(1);
        const updatedFees = await db.billingRevenueEntry.findMany({
            where: { id: { in: feeOrderIds.map((id) => `polar:order:${id}`) } },
            select: { feeEstimated: true, feeCents: true, netCents: true },
        });
        expect(updatedFees).toHaveLength(4);
        expect(updatedFees.every((row) => !row.feeEstimated && row.feeCents === 120 && row.netCents === 2280)).toBe(true);

        const supporterSource = await db.account.create({ data: { publicKey: randomUUID() } });
        const supporterTarget = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.supporterRecord.create({
            data: {
                code: generateSupporterCode(),
                number: 7001,
                accountId: supporterSource.id,
                kind: "supporter_once",
            },
        });

        const transfer = await captureTxPrismaActivity(() =>
            inTx((tx) => transferSupporterRecordInTx(tx, supporterSource.id, supporterTarget.id)),
        );
        expect(transfer.result).toBe(true);
        expect(transfer.maxConcurrentTxOps).toBe(1);
        const transferred = await db.supporterRecord.findUniqueOrThrow({
            where: { accountId: supporterTarget.id },
            select: { number: true },
        });
        expect(transferred.number).toBe(7001);
    });
});
