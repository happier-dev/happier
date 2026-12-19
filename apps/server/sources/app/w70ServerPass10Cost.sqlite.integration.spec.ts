import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    AutomationTriggerIdSchema,
    encodeBase64,
    sealPluginCollectionPrivatePayloadV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    signAccountContentKeyBindingV1,
    signMachineInstallationProof,
} from "@happier-dev/protocol";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes/providerAccountUsage";
import { ConnectedServiceCredentialRecordV1Schema } from "@happier-dev/protocol/connect/connected-service-schemas";
import { computeCanonicalDomainSeparatedDigest } from "@happier-dev/protocol/crypto/canonicalDigest";
import { createCanonicalJsonSigningInput } from "@happier-dev/protocol/crypto/canonicalJson";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { signRunnerClaimV1 } from "@happier-dev/protocol/ephemeralRunner/endpoint";
import { signRunnerConsentV1 } from "@happier-dev/protocol/ephemeralRunner/consent";
import { signRunnerReadinessV1 } from "@happier-dev/protocol/ephemeralRunner/readiness";
import { signRunnerBrokerReadinessRequestV1 } from "@happier-dev/protocol/teams";
import type { Prisma } from "@prisma/client";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { removeAutomationMachineAssignmentsTx } from "@/app/automations/automationMachineAssignmentRemoval";
import { publishUsageRecordChange } from "@/app/api/routes/connect/providerAccountUsage/publishUsageRecordChange";
import { lockAlwaysOnCapacityInTx } from "@/app/plans/accountPlanAddOns";
import { earnTeamCustomerReferralRewardsInTx } from "@/app/billing/customerReferralRewards";
import { materializePluginCollectionContractsFromManifestTx } from "@/app/plugins/data/collections/contracts";
import { applyPluginCollectionAccountEncryptionTransitionInTx } from "@/app/plugins/data/collections/accountEncryptionTransition";
import { backfillPluginCollectionUsageTotalsInTx } from "@/app/plugins/data/collections/usageTotals";
import { resolveSessionAccessPrincipalsInTx } from "@/app/session/access/sessionAccessPrincipalResolution";
import { readSessionAccessTranscriptRowsInTx } from "@/app/session/access/sessionAccess";
import {
    readShareEligibleAccountIdsInTx,
    resolveShareAccountSubjectsInTx,
    resolveShareSubjectWithDetailsInTx,
} from "@/app/teams/shareEligibility";
import { materializeEphemeralRunner } from "@/app/ephemeralRunner/materializeEphemeralRunner";
import { cleanupPublicProfilePictures } from "@/app/account/profile/publicProfilePicture";
import { cancelDiscussionAttachmentAccountEncryptionConversion } from "@/app/discussions/attachmentEncryptionConversion";
import {
    discussionAttachmentCandidateStorageKey,
    discussionAttachmentRejectedUploadReuseKey,
    removeDiscussionAttachment,
} from "@/app/discussions/attachmentService";
import { discussionAttachmentConversionUploadPrefix } from "@/storage/privateFiles/accountPrivateFileCustody";
import { decodeLegacyQualifiedConnectedAccountCredentialEnvelope } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialStoredMetadataAdapter";
import { measureAccountEncryptionTransitionAutomationSourceItemBytes } from "@/app/encryption/accountEncryptionTransitionAutomationStage";
import type { PolarOrder } from "@/app/billing/polarClient";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countSqlBindParameters(sql: string): number {
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

function storedRecipe(templateVersion: number): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion,
        template: { t: "plain", v: { v: 1, prompt: "W70-P10 cost recipe" } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/w70-p10" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") throw new Error("Test recipe did not serialize");
    return serialized.serialized;
}

function sha256Hex(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

const COLLECTION_PLUGIN_ID = "example.w70p10";
const COLLECTION_ID = "items";
const COLLECTION_MANIFEST = {
    schemaVersion: 2,
    id: COLLECTION_PLUGIN_ID,
    version: "1.0.0",
    displayName: "W70-P10 Collection",
    engines: { happier: "^1.0.0" },
    runtime: { apiVersion: 1 },
    contributes: {
        accountCollections: [{
            id: COLLECTION_ID,
            schemaVersion: 1,
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["open", "closed"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{
                id: "by-status",
                fields: [{ field: "status", direction: "asc" }],
            }],
        }],
    },
} as const;

describe("W70-SERVER-P10 Scale-to-500k SQL N+1, Set-Wise CASE/INSERT, P2029 Cliffs & Storage/Wire Right-Sizing Pass #10", () => {
    let harness: LightSqliteHarness | undefined;
    let maxObservedBinds = 0;
    let maxObservedSql = "";
    const observedStatements: string[] = [];
    const homeId = `srv_${"e".repeat(32)}`;

    function resetSqlTracker() {
        maxObservedBinds = 0;
        maxObservedSql = "";
        observedStatements.length = 0;
    }

    function expectPortableBindCeiling(label: string) {
        expect(
            maxObservedBinds,
            `${label} exceeded SQLite 999 bind-parameter ceiling (${maxObservedBinds} binds): ${maxObservedSql.slice(0, 200)}`,
        ).toBeLessThanOrEqual(999);
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", homeId);
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w70-srv-p10-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                    maxObservedSql = sql;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_SERVER_IDENTITY_ID: homeId,
            },
        });
    }, 180_000);

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. Automation machine assignment removal batches shared workflow audience reads and artifact publications across 15 workflows", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const viewer = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const machineId = `mach-w70-p1-${randomUUID()}`;
        await db.machine.create({
            data: { id: machineId, accountId: owner.id, metadata: "{}" },
            select: { id: true },
        });

        const workflowIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const artifactId = `wf-w70-p1-${i}-${randomUUID()}`;
            workflowIds.push(artifactId);
            await db.artifact.create({
                data: {
                    id: artifactId,
                    accountId: owner.id,
                    kind: "workflow",
                    header: Buffer.from("{}"),
                    body: Buffer.from("{}"),
                    dataEncryptionKey: Buffer.alloc(0),
                },
                select: { id: true },
            });
            await db.artifactGrant.create({
                data: {
                    artifactId,
                    principalKind: "account",
                    accountId: viewer.id,
                    accessLevel: "view",
                    createdByAccountId: owner.id,
                },
            });
            const automationId = `auto-w70-p1-${i}-${randomUUID()}`;
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: owner.id,
                    name: `W70 Shared Auto ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    workflowDefinitionId: artifactId,
                    templateCiphertext: storedRecipe(1),
                    templateVersion: 1,
                    assignments: { create: { machineId, enabled: true, priority: 0 } },
                    triggers: {
                        create: {
                            id: triggerId,
                            kind: "action",
                            enabled: true,
                            revision: 0,
                            subjectKind: "session",
                            subjectKey: `session:w70-${i}`,
                            reachesOthers: true,
                            actionId: "session.archive",
                            actionIdsJson: JSON.stringify(["session.archive"]),
                            phase: "after",
                            definitionEnvelope: JSON.stringify({
                                t: "plain",
                                v: { v: 1, prompt: `Action ${i}` },
                            }),
                        },
                    },
                },
                select: { id: true },
            });
        }

        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                removeAutomationMachineAssignmentsTx({
                    tx,
                    accountId: owner.id,
                    machineId,
                    markMachineUnavailableTx: async (innerTx) => {
                        await innerTx.machine.update({
                            where: { id: machineId },
                            data: { revokedAt: new Date() },
                        });
                    },
                }),
            ),
        );

        const summary = captured.summary!;
        // Before fix: 15 per-workflow resolveArtifactAudienceInTx calls + 15 per-automation markAccountsChanged(kind='artifact') calls.
        // After fix: 1 batched resolveArtifactAudiencesInTx + 1 batched markAccountProjectionChanges(kind='artifact').
        const accountUpdates = countTableVerb(summary, "UPDATE", "Account");
        const accountChangeInserts = countTableVerb(summary, "INSERT", "AccountChange");
        const artifactSelects = countTableVerb(summary, "SELECT", "Artifact");

        expect(captured.result.disabledAutomationIds).toHaveLength(15);
        expect(accountUpdates).toBeLessThanOrEqual(4);
        expect(accountChangeInserts).toBeLessThanOrEqual(4);
        expect(artifactSelects).toBeLessThanOrEqual(8);

        const viewerChanges = await db.accountChange.findMany({
            where: { accountId: viewer.id, kind: "artifact", entityId: { in: workflowIds } },
            select: { entityId: true },
        });
        expect(viewerChanges).toHaveLength(15);
    });

    it("2. Provider account usage publication batches global + exact AccountChange rows into 1 Account UPDATE and 1 AccountChange INSERT", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const recordId = `paug_v1_${randomUUID().replace(/-/g, "")}`;
        const dayStartAtMs = Date.UTC(2026, 11, 10);

        const captured = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                publishUsageRecordChange(tx, {
                    accountId: account.id,
                    recordId,
                    dayStartAtMs,
                });
            }),
        );

        const summary = captured.summary!;
        expect(countTableVerb(summary, "UPDATE", "Account")).toBeLessThanOrEqual(1);
        expect(countTableVerb(summary, "INSERT", "AccountChange")).toBeLessThanOrEqual(1);

        const rows = await db.accountChange.findMany({
            where: { accountId: account.id, kind: "account" },
            orderBy: { cursor: "asc" },
            select: { entityId: true, cursor: true, hint: true },
        });
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.entityId).sort()).toEqual([
            PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1,
            `provider-account-usage-record:${recordId}`,
        ].sort());
        expect(rows[1]!.cursor).toBe(rows[0]!.cursor + 1);
    });

    it("3. Plans always-on capacity lock batches 15 accounts into 1 portable multi-row SimpleCache INSERT", async () => {
        const accountIds = Array.from({ length: 15 }, (_, i) => `acct-lock-w70-${String(i).padStart(2, "0")}-${randomUUID()}`);

        const captured = await captureSqlTelemetry(() =>
            inTx((tx) => lockAlwaysOnCapacityInTx(tx, accountIds)),
        );

        const summary = captured.summary!;
        expect(countTableVerb(summary, "INSERT", "SimpleCache")).toBeLessThanOrEqual(1);

        const keys = accountIds.map((id) => `billing.polar-monthly-add-ons.v1:${id}`);
        const stored = await db.simpleCache.findMany({ where: { key: { in: keys } }, select: { key: true } });
        expect(stored).toHaveLength(15);

        // Idempotent second call succeeds with 1 statement as well.
        const second = await captureSqlTelemetry(() =>
            inTx((tx) => lockAlwaysOnCapacityInTx(tx, accountIds)),
        );
        expect(countTableVerb(second.summary!, "INSERT", "SimpleCache")).toBeLessThanOrEqual(1);
    });

    it("4. Team Polar customer referral rewards batch 15 first-month discount redemptions into 1 set-wise CASE UPDATE", async () => {
        const referrer = await db.account.create({
            data: { encryptionMode: "plain", plan: "max", planSource: "polar", planRenews: true },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: `W70 Referral Team ${randomUUID()}` },
            select: { id: true },
        });
        const productId = randomUUID();
        const scope = `team:${team.id}`;
        const orders: PolarOrder[] = [];
        const discountIds: string[] = [];

        for (let i = 0; i < 15; i += 1) {
            const friend = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
            await db.accountReferralAttribution.create({
                data: {
                    accountId: friend.id,
                    referralCode: `ref-w70-${i}-${randomUUID()}`,
                    source: "customer",
                },
            });
            const discountId = `disc-w70-${i}-${randomUUID()}`;
            discountIds.push(discountId);
            await db.polarCustomerReferralDiscount.create({
                data: {
                    discountId,
                    accountId: friend.id,
                    productId,
                    amountMinor: 1000 + i,
                    scope,
                    settledOrderId: null,
                },
            });
            orders.push({
                id: `ord-w70-${i}-${randomUUID()}`,
                status: "paid",
                paid: true,
                currency: "usd",
                net_amount: 4900,
                refunded_amount: 0,
                billing_reason: "subscription_create",
                subscription_id: `sub-w70-${i}`,
                product_id: productId,
                discount_id: discountId,
                created_at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
                metadata: { team_id: team.id },
            });
        }

        const captured = await captureSqlTelemetry(() =>
            inTx((tx) => earnTeamCustomerReferralRewardsInTx(tx, team.id, productId, orders)),
        );

        const summary = captured.summary!;
        expect(countTableVerb(summary, "UPDATE", "PolarCustomerReferralDiscount")).toBeLessThanOrEqual(1);

        const updated = await db.polarCustomerReferralDiscount.findMany({
            where: { discountId: { in: discountIds } },
            select: { discountId: true, settledOrderId: true },
        });
        const expectedByDiscount = new Map(orders.map((o) => [o.discount_id!, o.id]));
        expect(updated).toHaveLength(15);
        for (const row of updated) {
            expect(row.settledOrderId).toBe(expectedByDiscount.get(row.discountId));
        }
    });

    it("5. Plugin collection account encryption transition batches shared row publication reads across 15 shared rows", async () => {
        const ownerId = `w70-col-owner-${randomUUID()}`;
        const peerId = `w70-col-peer-${randomUUID()}`;
        const identities = [ownerId, peerId].map((accountId) => {
            const signing = tweetnacl.sign.keyPair();
            const content = tweetnacl.box.keyPair();
            return {
                accountId,
                fields: {
                    publicKey: Buffer.from(signing.publicKey).toString("hex"),
                    contentPublicKey: new Uint8Array(content.publicKey),
                    contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: signing.secretKey,
                        contentPublicKey: content.publicKey,
                    })),
                },
                fingerprint: computeContentPublicKeyFingerprint(content.publicKey),
            };
        });
        await db.account.create({ data: { id: ownerId, encryptionMode: "plain" } });
        await db.account.create({ data: { id: peerId, encryptionMode: "e2ee", ...identities[1]!.fields } });

        const [ref] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: COLLECTION_MANIFEST }));
        if (!ref) throw new Error("Expected materialized collection contract");
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId: COLLECTION_PLUGIN_ID, collectionId: COLLECTION_ID },
        });

        const index = await db.pluginCollectionIndexState.create({
            data: {
                accountId: ownerId,
                pluginId: COLLECTION_PLUGIN_ID,
                collectionId: COLLECTION_ID,
                indexId: "by-status",
                contractId: contract.id,
                contractDigest: ref.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 1,
            },
        });

        const items: Array<{
            pluginId: string;
            collectionId: string;
            rowId: string;
            expectedRevision: number;
            sourceEnvelope: { t: "plain"; v: Record<string, never> };
            targetEnvelope: { t: "encrypted"; k: "collection"; c: string };
            schemaVersion: number;
            contractDigest: string;
            recipientKeyEnvelopes: Array<{
                recipientAccountId: string;
                recipientContentPublicKeyFingerprint: string;
                encryptedDataKey: string;
            }>;
        }> = [];
        for (let i = 0; i < 15; i += 1) {
            const rowId = `shared-row-${i}`;
            const row = await db.pluginCollectionRow.create({
                data: {
                    accountId: ownerId,
                    pluginId: COLLECTION_PLUGIN_ID,
                    collectionId: COLLECTION_ID,
                    rowId,
                    revision: 1,
                    schemaVersion: ref.schemaVersion,
                    contractId: contract.id,
                    contractDigest: ref.contractDigest,
                    contentEnvelope: { t: "plain", v: {} },
                },
            });
            await db.pluginCollectionProjection.create({
                data: {
                    rowDbId: row.id,
                    accountId: ownerId,
                    pluginId: COLLECTION_PLUGIN_ID,
                    collectionId: COLLECTION_ID,
                    rowId,
                    fieldId: "status",
                    typedEncodedValue: JSON.stringify("open"),
                    rowRevision: 1,
                },
            });
            await db.pluginCollectionIndexEntry.create({
                data: {
                    indexStateId: index.id,
                    rowId,
                    rowRevision: 1,
                    encodedSortKey: new Uint8Array([1, 2, i]),
                },
            });
            await db.pluginCollectionGrant.create({
                data: {
                    principalKind: "account",
                    rowDbId: row.id,
                    accountId: peerId,
                    accessLevel: "edit",
                    createdByAccountId: ownerId,
                },
            });

            const rowKey = randomBytes(32);
            const wraps = identities.map((identity) => ({
                recipientAccountId: identity.accountId,
                recipientContentPublicKeyFingerprint: identity.fingerprint,
                encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                    purpose: "collection",
                    suite: "legacy",
                    dataKey: rowKey,
                    recipientPublicKey: identity.fields.contentPublicKey,
                    randomBytes,
                })),
            }));
            const encrypted = {
                t: "encrypted" as const,
                k: "collection" as const,
                c: sealPluginCollectionPrivatePayloadV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: "dataKey", machineKey: rowKey },
                    payload: {},
                    randomBytes,
                }),
            };
            items.push({
                pluginId: COLLECTION_PLUGIN_ID,
                collectionId: COLLECTION_ID,
                rowId,
                expectedRevision: 1,
                sourceEnvelope: { t: "plain" as const, v: {} },
                targetEnvelope: encrypted,
                schemaVersion: ref.schemaVersion,
                contractDigest: ref.contractDigest,
                recipientKeyEnvelopes: wraps,
            });
        }
        await inTx((tx) => backfillPluginCollectionUsageTotalsInTx({ tx, accountId: ownerId }));

        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applyPluginCollectionAccountEncryptionTransitionInTx({
                    tx,
                    accountId: ownerId,
                    fromMode: "plain",
                    toMode: "e2ee",
                    ownerContentPublicKeyFingerprint: identities[0]!.fingerprint,
                    limits: { participantLimit: 32, encodedByteLimit: 1024n * 1024n },
                    directive: { action: "migrate", items },
                }),
            ),
        );

        expect(captured.result).toEqual({ status: "applied" });
        const summary = captured.summary!;
        // Before fix: 15 per-row readCollectionSharingPublishRowInTx SELECTs on PluginCollectionRow (+ initial load).
        // After fix: 1 batched read across all 15 shared rows (+ initial load).
        expect(countTableVerb(summary, "SELECT", "PluginCollectionRow")).toBeLessThanOrEqual(5);
    });

    it("6. removeDiscussionAttachment narrows UploadedFile custody SELECT (zero thumbhash/width/height/storedSizeBytes)", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const discussion = await db.discussion.create({
            data: {
                id: `disc-w70-${randomUUID()}`,
                ownerAccountId: owner.id,
                creationLocalId: `create-${randomUUID()}`,
                creationEqualityEvidenceV1: { v: 1 },
                encryptionMode: "plain",
                dataEncryptionKey: Buffer.alloc(0),
                titleContent: { t: "plain", v: { v: 1, title: "W70 Attachment" } },
                messageSeq: 1,
                lastMessageAt: new Date(),
            },
            select: { id: true },
        });
        const message = await db.discussionMessage.create({
            data: {
                id: `dmsg-w70-${randomUUID()}`,
                discussionId: discussion.id,
                localId: `loc-${randomUUID()}`,
                requestEqualityEvidenceV1: { v: 1 },
                seq: 1,
                authorAccountId: owner.id,
                content: { t: "plain", v: { v: 1, text: "hello" } },
            },
            select: { id: true },
        });
        const blobId = `blob-w70-${randomUUID()}`;
        const storageKey = `discussions/attachments/${blobId}`;
        await db.discussionAttachment.create({
            data: {
                blobId,
                messageId: message.id,
                storageKey,
                encryptionMode: "plain",
                storedSizeBytes: 0n,
                removedByAccountId: owner.id,
            },
        });
        await db.uploadedFile.create({
            data: {
                accountId: owner.id,
                path: storageKey,
                reuseKey: discussionAttachmentRejectedUploadReuseKey(blobId),
            },
        });

        resetSqlTracker();
        const removed = await removeDiscussionAttachment({
            actorAccountId: owner.id,
            authentication: { env: process.env, authority: "present_user", authenticationEvidence: undefined },
            discussionId: discussion.id,
            messageId: message.id,
            blobId,
        });
        expect(removed.ok).toBe(true);
        const uploadedSelect = observedStatements.find((sql) => sql.includes("SELECT") && sql.includes("UploadedFile"));
        expect(uploadedSelect).toBeDefined();
        expect(uploadedSelect!).not.toMatch(/thumbhash|width|height|storedSizeBytes|createdAt|updatedAt/i);
    });

    it("7. resolveSessionAccessPrincipalsInTx & readSessionAccessTranscriptRowsInTx stay <=999 binds at 1,050 rows with 0 extra SQL below ceiling", async () => {
        const actor = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({
            data: { name: `W70 Group Cliff Team ${randomUUID()}` },
            select: { id: true },
        });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: actor.id, role: "owner", status: "active" },
            select: { id: true },
        });

        const groupCount = 1_050;
        const groupRows = Array.from({ length: groupCount }, (_, i) => ({
            id: `grp-w70-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 8)}`,
            teamId: team.id,
            name: `Group ${i}`,
        }));
        for (let offset = 0; offset < groupRows.length; offset += 200) {
            await db.teamGroup.createMany({ data: groupRows.slice(offset, offset + 200) });
        }
        const memberRows = groupRows.map((g) => ({
            teamId: team.id,
            teamGroupId: g.id,
            teamMembershipId: membership.id,
        }));
        for (let offset = 0; offset < memberRows.length; offset += 200) {
            await db.teamGroupMembership.createMany({ data: memberRows.slice(offset, offset + 200) });
        }

        const smallSubjects = groupRows.slice(0, 10).map((g) => ({
            kind: "group" as const,
            teamId: team.id,
            groupId: g.id,
        }));
        const smallCaptured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                resolveSessionAccessPrincipalsInTx({
                    tx,
                    actorAccountId: actor.id,
                    subjects: smallSubjects,
                }),
            ),
        );
        expect(smallCaptured.result.principals).toHaveLength(10);
        expect(countTableVerb(smallCaptured.summary!, "SELECT", "TeamGroup")).toBeLessThanOrEqual(2);

        const largeSubjects = groupRows.map((g) => ({
            kind: "group" as const,
            teamId: team.id,
            groupId: g.id,
        }));
        resetSqlTracker();
        const large = await inTx((tx) =>
            resolveSessionAccessPrincipalsInTx({
                tx,
                actorAccountId: actor.id,
                subjects: largeSubjects,
            }),
        );
        expectPortableBindCeiling("resolveSessionAccessPrincipalsInTx(1050 groups)");
        expect(large.principals).toHaveLength(groupCount);

        const sessionIds: string[] = [];
        const sessionData = Array.from({ length: 1_050 }, (_, i) => {
            const id = `sess-w70-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 8)}`;
            sessionIds.push(id);
            return {
                id,
                accountId: actor.id,
                tag: `tag-${id}`,
                encryptionMode: "plain",
                metadata: "{}",
            };
        });
        for (let offset = 0; offset < sessionData.length; offset += 200) {
            await db.session.createMany({ data: sessionData.slice(offset, offset + 200) });
        }
        const smallSessions = await captureSqlTelemetry(() =>
            inTx((tx) => readSessionAccessTranscriptRowsInTx(tx, sessionIds.slice(0, 10), actor.id)),
        );
        expect(smallSessions.result).toHaveLength(10);
        expect(countTableVerb(smallSessions.summary!, "SELECT", "Session")).toBe(1);

        resetSqlTracker();
        const largeRows = await inTx((tx) => readSessionAccessTranscriptRowsInTx(tx, sessionIds, actor.id));
        expectPortableBindCeiling("readSessionAccessTranscriptRowsInTx(1050 sessions)");
        expect(largeRows).toHaveLength(1_050);
    });

    it("7b. Share eligibility single-owner stays <=999 binds at 1,050 account candidates, eliminates secondary Account SELECTs, and short-circuits co-member reads on friends", async () => {
        const actor = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({
            data: { name: `W70 Share Eligibility 1050 Team ${randomUUID()}` },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: actor.id, role: "owner", status: "active" },
        });

        const totalCandidates = 1_050;
        const prefix = `w70elig-${randomUUID().slice(0, 8)}`;
        const candidateRows = Array.from({ length: totalCandidates }, (_, i) => ({
            id: `${prefix}-acct-${String(i).padStart(4, "0")}`,
            publicKey: `${prefix}-pk-${i}`,
            encryptionMode: "plain" as const,
        }));
        for (let offset = 0; offset < candidateRows.length; offset += 200) {
            await db.account.createMany({ data: candidateRows.slice(offset, offset + 200) });
        }

        const friendIds = candidateRows.slice(0, 10).map((row) => row.id);
        const teammateIds = candidateRows.slice(10, 1_040).map((row) => row.id);
        const strangerIds = candidateRows.slice(1_040).map((row) => row.id);
        const all1050Ids = candidateRows.map((row) => row.id);

        await db.userRelationship.createMany({
            data: [
                ...friendIds.slice(0, 5).map((id) => ({ fromUserId: id, toUserId: actor.id, status: "friend" as const })),
                ...friendIds.slice(5).map((id) => ({ fromUserId: actor.id, toUserId: id, status: "friend" as const })),
            ],
        });
        const teammateMemberships = teammateIds.map((accountId) => ({
            teamId: team.id,
            accountId,
            role: "member" as const,
            status: "active" as const,
        }));
        for (let offset = 0; offset < teammateMemberships.length; offset += 200) {
            await db.teamMembership.createMany({ data: teammateMemberships.slice(offset, offset + 200) });
        }

        const readEligible = readShareEligibleAccountIdsInTx as (
            tx: Parameters<typeof resolveShareAccountSubjectsInTx>[0],
            actorAccountId: string,
            options?: Readonly<{ candidateAccountIds?: readonly string[] }>,
        ) => Promise<readonly string[]>;

        // Friend fast-path: skips co-member TeamMembership read when all candidates are already friends.
        const friendFastPath = await captureSqlTelemetry(() =>
            inTx((tx) => readEligible(tx, actor.id, { candidateAccountIds: friendIds })),
        );
        expect([...friendFastPath.result].sort()).toEqual([...friendIds].sort());
        expect(countTableVerb(friendFastPath.summary!, "SELECT", "TeamMembership")).toBe(1);
        expect(countTableVerb(friendFastPath.summary!, "SELECT", "Account")).toBe(0);

        // Zero secondary Account SELECT in resolveShareAccountSubjectsInTx & resolveShareSubjectWithDetailsInTx.
        const batchSmall = await captureSqlTelemetry(() =>
            inTx((tx) =>
                resolveShareAccountSubjectsInTx(tx, {
                    actorAccountId: actor.id,
                    resourceOwnerAccountId: actor.id,
                    subjectAccountIds: [friendIds[0]!, teammateIds[0]!, strangerIds[0]!],
                    hasExistingGrant: false,
                }),
            ),
        );
        expect(batchSmall.result).toEqual([
            { ok: true, subject: { kind: "account", accountId: friendIds[0]! } },
            { ok: true, subject: { kind: "account", accountId: teammateIds[0]! } },
            { ok: false, error: "subject_ineligible" },
        ]);
        expect(countTableVerb(batchSmall.summary!, "SELECT", "Account")).toBe(1);

        const detailedSmall = await captureSqlTelemetry(() =>
            inTx((tx) =>
                resolveShareSubjectWithDetailsInTx(tx, {
                    actorAccountId: actor.id,
                    resourceOwnerAccountId: actor.id,
                    subject: { kind: "account", accountId: teammateIds[0]! },
                    hasExistingGrant: false,
                }),
            ),
        );
        expect(detailedSmall.result.ok).toBe(true);
        expect(countTableVerb(detailedSmall.summary!, "SELECT", "Account")).toBe(1);

        // Bind-ceiling safety at 1,050 account candidates across all 3 candidate-scoped surfaces.
        resetSqlTracker();
        const eligible1050 = await inTx((tx) => readEligible(tx, actor.id, { candidateAccountIds: all1050Ids }));
        expectPortableBindCeiling("readShareEligibleAccountIdsInTx(1050 candidates)");
        expect([...eligible1050].sort()).toEqual([...friendIds, ...teammateIds].sort());

        resetSqlTracker();
        const batch1050 = await inTx((tx) =>
            resolveShareAccountSubjectsInTx(tx, {
                actorAccountId: actor.id,
                resourceOwnerAccountId: actor.id,
                subjectAccountIds: all1050Ids,
                hasExistingGrant: false,
            }),
        );
        expectPortableBindCeiling("resolveShareAccountSubjectsInTx(1050 candidates)");
        expect(batch1050.filter((entry) => entry.ok)).toHaveLength(1_040);
        expect(batch1050.filter((entry) => !entry.ok && entry.error === "subject_ineligible")).toHaveLength(10);

        resetSqlTracker();
        const principals1050 = await inTx((tx) =>
            resolveSessionAccessPrincipalsInTx({
                tx,
                actorAccountId: actor.id,
                subjects: all1050Ids.map((accountId) => ({ kind: "account" as const, accountId })),
            }),
        );
        expectPortableBindCeiling("resolveSessionAccessPrincipalsInTx(1050 accounts)");
        expect(principals1050.principals).toHaveLength(1_040);
        const accountSelectsWithExists = observedStatements.filter(
            (sql) => /^\s*SELECT\b[\s\S]*\bFROM\s+[`"]?(?:main\.)?[`"]?Account[`"]?/i.test(sql) && /\bEXISTS\b/i.test(sql),
        );
        expect(accountSelectsWithExists).toEqual([]);
    });

    it("8. materializeEphemeralRunner materialized replay narrows Session, Machine and AccessKey SELECTs (zero wide blob columns)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const activationId = randomUUID();
        const sessionId = `sess-runner-w70-${randomUUID()}`;
        const machineId = `mach-runner-w70-${randomUUID()}`;
        const draftId = `draft-w70-${randomUUID()}`;
        const accessKeyData = "sealed-runner-access-key-w70";

        const activationKey = tweetnacl.sign.keyPair();
        const installationKey = tweetnacl.sign.keyPair();
        const runnerBoxKey = tweetnacl.box.keyPair();
        const installationId = randomUUID();
        const authoringCommitment = encodeBase64(new Uint8Array(32).fill(51), "base64url");
        const launchManifestCommitment = encodeBase64(new Uint8Array(32).fill(61), "base64url");
        const resourceId = `res-w70-${randomUUID()}`;
        const brokerMachineId = `broker-w70-${randomUUID()}`;
        const brokerEndpointId = "b".repeat(64);
        const nowMs = Date.now();
        const runnerArtifact = {
            product: "happier-runner" as const,
            version: "0.3.0",
            target: "linux-x64" as const,
            sha256: sha256Hex("artifact-w70"),
        };
        const endpointFactsRecipient = {
            mode: "plain" as const,
            creatorAccountId: account.id,
        };
        const claim = signRunnerClaimV1({
            payload: {
                v: 1,
                purpose: "happier.ephemeral-session-runner.claim",
                binding: {
                    activationId,
                    homeServerIdentityId: homeId,
                    creatorAccountId: account.id,
                    creatorTokenEpoch: 0,
                    activationExpiresAt: null,
                    workspace: { kind: "choose_on_endpoint" },
                    sessionId,
                    machineId,
                    activationSigningPublicKey: encodeBase64(activationKey.publicKey, "base64url"),
                    authoringCommitment,
                    artifact: runnerArtifact,
                    endpointFactsRecipient,
                },
                runnerBoxPublicKey: encodeBase64(runnerBoxKey.publicKey, "base64url"),
                protocolEpoch: 1,
                installation: {
                    installationId,
                    publicKey: encodeBase64(installationKey.publicKey, "base64url"),
                    proof: signMachineInstallationProof({
                        payload: {
                            version: 1,
                            installationId,
                            machineId,
                            accountId: account.id,
                        },
                        privateKey: installationKey.secretKey,
                    }),
                },
            },
            activationSecretKey: activationKey.secretKey,
        });
        const consent = signRunnerConsentV1({
            payload: {
                v: 1,
                purpose: "happier.ephemeral-session-runner.consent",
                allow: true,
                claim: claim.payload,
                launchManifestCommitment,
            },
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });
        const agentTarget = { kind: "agent" as const, identity: { pluginId: "happier.agent.codex", localId: "codex" } };
        const readiness = signRunnerReadinessV1({
            payload: {
                v: 1,
                purpose: "happier.ephemeral-session-runner.readiness",
                claim: claim.payload,
                launchManifestCommitment,
                credentialSelectionBinding: {
                    v: 1,
                    resourceId,
                    brokerMachineId,
                    revision: 1,
                    application: {
                        agentTargetKey: "agent:happier.agent.codex/codex",
                        implementationIdentity: { pluginId: "happier.provider.openai", localId: "openai" },
                        endpointTemplateId: "responses",
                        protocol: "openai-responses",
                    },
                    sourceRevision: "source-revision-1",
                },
                installation: {
                    agentTarget,
                    agentRuntimeId: "codex",
                    executablePath: "/managed/codex",
                    authoritativeVersion: "1.0.0",
                },
                brokerReadinessRequest: signRunnerBrokerReadinessRequestV1({
                    facts: {
                        v: 1,
                        kind: "provider_broker_readiness",
                        homeServerIdentityId: homeId,
                        activationId,
                        launchManifestCommitment,
                        resourceId,
                        agentTargetKey: "agent:happier.agent.codex/codex",
                        modelId: "gpt-5.2-codex",
                        protocol: "openai-responses",
                        initiator: {
                            installationId: claim.payload.installation.installationId,
                            endpointId: "a".repeat(64),
                        },
                        target: {
                            machineId: brokerMachineId,
                            endpointId: brokerEndpointId,
                        },
                    },
                    claim,
                    activationSecretKey: activationKey.secretKey,
                    installationSecretKey: installationKey.secretKey,
                }),
            },
            activationSecretKey: activationKey.secretKey,
            installationSecretKey: installationKey.secretKey,
        });

        const request = {
            v: 1 as const,
            activationId,
            launchManifestCommitment,
            consent,
            readiness,
            sealedBootstrap: "sealed-bootstrap-w70",
            session: {
                tag: `runner-${activationId}`,
                metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: { t: "plain" as const, v: { v: 1 } },
                agentState: null,
                dataEncryptionKey: null,
                requestedEncryptionMode: "plain" as const,
            },
            machine: {
                metadata: encodePlainMachineStoredContent({ v: 1 }),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                runnerContentKeyBinding: null,
            },
            accessKeyData,
        };
        const requestDigest = computeCanonicalDomainSeparatedDigest(
            "happier.ephemeral-session-runner.materialization-request.v1",
            [createCanonicalJsonSigningInput(request)],
        );

        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: `runner-${activationId}`,
                encryptionMode: "plain",
                metadata: "x".repeat(4096),
                agentState: "y".repeat(4096),
            },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                kind: "ephemeral_session_runner",
                metadata: "m".repeat(4096),
                daemonState: "d".repeat(4096),
            },
        });
        await db.accessKey.create({
            data: {
                accountId: account.id,
                machineId,
                sessionId,
                data: accessKeyData,
            },
        });
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                creatorAccountId: account.id,
                creatorTokenEpoch: 0,
                draftId,
                sessionId,
                machineId,
                state: "materialized",
                workspacePolicy: "choose_on_endpoint",
                homeServerIdentityId: homeId,
                activationSigningPublicKey: encodeBase64(activationKey.publicKey, "base64url"),
                authoringCommitment,
                artifact: toPrismaJson(runnerArtifact),
                endpointFactsRecipient: toPrismaJson(endpointFactsRecipient),
                activationExpiresAt: new Date(nowMs + 600_000),
                consent: toPrismaJson(consent),
                readiness: toPrismaJson(readiness),
                sealedBootstrap: toPrismaJson({ v: 1, content: request.sealedBootstrap, requestDigest }),
            },
        });

        resetSqlTracker();
        const result = await materializeEphemeralRunner({
            creatorAccountId: account.id,
            request,
            authentication: { env: process.env, authority: "present_user", authenticationEvidence: undefined },
            env: process.env,
        });

        expect(result).toEqual({
            status: "materialized",
            result: { v: 1, activationId, sessionId, machineId },
        });
        const sessionSelect = observedStatements.find((sql) => sql.includes("SELECT") && sql.includes("Session"));
        const machineSelect = observedStatements.find((sql) => sql.includes("SELECT") && sql.includes("Machine"));
        const accessKeySelect = observedStatements.find((sql) => sql.includes("SELECT") && sql.includes("AccessKey"));
        expect(sessionSelect).toBeDefined();
        expect(machineSelect).toBeDefined();
        expect(accessKeySelect).toBeDefined();
        expect(sessionSelect).not.toMatch(/metadata|agentState|dataEncryptionKey/i);
        expect(machineSelect).not.toMatch(/metadata|daemonState|dataEncryptionKey/i);
        expect(accessKeySelect).not.toMatch(/machineEnvelope|createdAt|updatedAt/i);
    });

    it("9. UploadedFile custody narrowing, pre-update self-read elimination, and UTF-8 codec hoisting", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });

        // 9a. cleanupPublicProfilePictures narrows UploadedFile projection (0 thumbhash/width/height).
        resetSqlTracker();
        await cleanupPublicProfilePictures(account.id);
        const profileSelect = observedStatements.find((sql) => sql.includes("SELECT") && sql.includes("UploadedFile"));
        expect(profileSelect).toBeDefined();
        expect(profileSelect!).not.toMatch(/thumbhash|width|height|createdAt|updatedAt/i);

        // 9b. cancelDiscussionAttachmentAccountEncryptionConversion narrows UploadedFile projection & eliminates pre-update findFirst SELECT.
        const uploadId = randomUUID();
        const blobId = `blob-${randomUUID()}`;
        const storageKey = discussionAttachmentCandidateStorageKey(blobId, uploadId);
        await db.uploadedFile.create({
            data: {
                accountId: account.id,
                path: storageKey,
                reuseKey: `${discussionAttachmentConversionUploadPrefix}${blobId}:plain:128`,
            },
        });
        resetSqlTracker();
        const cancelCaptured = await captureSqlTelemetry(() =>
            cancelDiscussionAttachmentAccountEncryptionConversion({ accountId: account.id, uploadId }),
        );
        const uploadedSelects = observedStatements.filter((sql) => sql.includes("SELECT") && sql.includes("UploadedFile"));
        // Before fix: 2 UploadedFile SELECTs (initial findMany + inTx findFirst) AND both fetch thumbhash/width/height.
        // After fix: 1 narrow UploadedFile SELECT (initial findMany) + conditional updateMany (0 inTx findFirst).
        expect(countTableVerb(cancelCaptured.summary!, "SELECT", "UploadedFile")).toBe(1);
        for (const sql of uploadedSelects) {
            expect(sql).not.toMatch(/thumbhash|width|height/i);
        }

        // 9c. UTF-8 TextDecoder & TextEncoder hoisting (0 per-call allocations across 5 calls each).
        const record = ConnectedServiceCredentialRecordV1Schema.parse({
            v: 1,
            serviceId: "anthropic",
            profileId: "default",
            kind: "token",
            createdAt: 1,
            updatedAt: 1,
            expiresAt: null,
            token: { token: "sk-ant-test-w70", providerAccountId: null, providerEmail: null },
        });
        const tokenBytes = Buffer.from(JSON.stringify(record), "utf8");
        const OriginalTextDecoder = globalThis.TextDecoder;
        const OriginalTextEncoder = globalThis.TextEncoder;
        let decoderAllocs = 0;
        let encoderAllocs = 0;
        vi.stubGlobal("TextDecoder", class TrackedTextDecoder extends OriginalTextDecoder {
            constructor(...args: ConstructorParameters<typeof OriginalTextDecoder>) {
                super(...args);
                decoderAllocs += 1;
            }
        });
        vi.stubGlobal("TextEncoder", class TrackedTextEncoder extends OriginalTextEncoder {
            constructor() {
                super();
                encoderAllocs += 1;
            }
        });
        for (let i = 0; i < 5; i += 1) {
            const decoded = decodeLegacyQualifiedConnectedAccountCredentialEnvelope({
                accountId: account.id,
                serviceId: "anthropic",
                profileId: "default",
                token: tokenBytes,
                metadata: { v: 3, kind: "token", storage: "plain_json_v1" },
            });
            expect(decoded?.t).toBe("plain");
            const byteLen = measureAccountEncryptionTransitionAutomationSourceItemBytes({
                kind: "definition",
                automationId: `auto-${i}`,
                revision: 1,
                source: {
                    templateCiphertext: JSON.stringify({ t: "plain", v: { v: 1, prompt: "hello" } }),
                    triggerDefinitionEnvelopes: [],
                },
            });
            expect(byteLen).toBeGreaterThan(0n);
        }
        expect(decoderAllocs).toBe(0);
        expect(encoderAllocs).toBe(0);
    });
});
