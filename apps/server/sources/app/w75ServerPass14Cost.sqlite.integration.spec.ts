import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPlainSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol";
import { normalizePluginAccountCollectionContractV1 } from "@happier-dev/protocol/plugins/data/collectionsV1";

import { db } from "@/storage/db";
import { inTx, TransactionReplayRequiredError } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import {
    listAccountPetsForAccount,
    readAccountPetAssetForAccount,
} from "@/app/pets/accountPetLibraryReadService";
import { beginViewerReadTrackingOnFollowEntriesInTx } from "@/app/session/personal/readState";
import { settleSessionFollowInputReasonsInTx } from "@/app/session/follow/sessionFollowRuleProgress";
import { backfillSessionSystemRecordAddressesPage } from "@/app/session/systemRecords/backfillSessionSystemRecordAddresses";
import { deriveSessionSystemRecordAddressKeys } from "@/app/session/systemRecords/sessionSystemRecordAddressKeys";
import { migrateAccountSettingsEncryptionInTx } from "@/app/accountSettings/migrateAccountSettingsEncryptionInTx";
import { encodeAccountSettingsSnapshotDbValue } from "@/app/accountSettings/accountSettingsHistoryContent";
import { applyPluginCollectionUsageDeltaInTx } from "@/app/plugins/data/collections/usageTotals";
import { admitExecutionRunLifecycleAutomationRunsTx } from "@/app/automations/automationRunLifecycleAdmission";
import { ensureAutomationScheduleCursorsTx } from "@/app/automations/automationRunQueueService";
import { disableDeploymentEnvironmentAutomationsInTx } from "@/app/automations/automationDeploymentEnvironment";
import { deleteAccountPrivateFileUploads } from "@/storage/privateFiles/accountPrivateFileCustody";
import { readQualifiedConnectedAccountSourceIdentitiesInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { readQualifiedConnectedAccountGroupSourceSnapshotsInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository";
import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import { materializeCandidatePromotionSetwiseInTx } from "@/app/plugins/data/collections/candidatePreparationPromotion";
import * as filesBlob from "@/storage/blob/files";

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

const STORED_PLAIN_OWNER_METADATA = JSON.stringify(
    createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
);

describe("W75-SERVER-P14 Single-Query Read TX, N+1 Write/Read Batching & Portable Bind-Ceiling Cost Pass #14", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];
    let maxObservedBinds = 0;

    function resetObservedSql() {
        observedStatements.length = 0;
        maxObservedBinds = 0;
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w75-p14-cost-",
            initAuth: false,
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${"q".repeat(32)}`,
            },
        });
    }, 180_000);

    afterEach(async () => {
        resetObservedSql();
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionUsage.deleteMany(),
            () => db.pluginCollectionContractUsage.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountSettingsSnapshot.deleteMany(),
            () => db.sessionSystemRecord.deleteMany(),
            () => db.sessionFollowEdge.deleteMany(),
            () => db.accountSessionReadState.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("1A: accountPetLibraryReadService eliminates single-query readOnly inTx wrapper", async () => {
        const e2eeAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "e2ee" },
        });
        const plainAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });

        resetObservedSql();
        const refused = await captureSqlTelemetry(async () => {
            const listRes = await listAccountPetsForAccount({ accountId: e2eeAccount.id });
            const assetRes = await readAccountPetAssetForAccount({
                accountId: e2eeAccount.id,
                petId: "pet-missing",
                assetId: null,
            });
            return { listRes, assetRes };
        });

        expect(refused.result.listRes).toEqual({
            ok: false,
            errorCode: "custom_pet_sync_unavailable",
            error: "custom_pet_sync_unavailable",
        });
        expect(refused.result.assetRes).toEqual({
            ok: false,
            errorCode: "custom_pet_sync_unavailable",
            error: "custom_pet_sync_unavailable",
        });
        expect(refused.summary?.txCount ?? 0).toBe(0);
        expect(refused.summary?.sqlCount ?? 0).toBe(2);

        const plainList = await captureSqlTelemetry(() =>
            listAccountPetsForAccount({ accountId: plainAccount.id }),
        );
        expect(plainList.result).toEqual({ ok: true, pets: [] });
        // Only the persistence listAccountPets readOnly snapshot (1 TX), not 2 TXs.
        expect(plainList.summary?.txCount ?? 0).toBe(1);
    });

    it("2A: beginViewerReadTrackingOnFollowEntriesInTx batches distinct-seq AccountSessionReadState UPDATEs", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sessionIds: string[] = [];
        const unreadAt = new Date(Date.now() - 60_000);
        for (let i = 1; i <= 16; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `tag-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: STORED_PLAIN_OWNER_METADATA,
                    seq: i * 3,
                },
            });
            sessionIds.push(session.id);
        }
        await db.accountSessionReadState.createMany({
            data: sessionIds.map((sessionId) => ({
                accountId: account.id,
                sessionId,
                lastViewedSessionSeq: 0,
                unreadSince: unreadAt,
            })),
        });

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                beginViewerReadTrackingOnFollowEntriesInTx({
                    tx,
                    accountId: account.id,
                    entries: sessionIds.map((sessionId, index) => ({
                        sessionId,
                        wasTracked: false,
                        visibleSessionSeq: (index + 1) * 3,
                    })),
                }),
            ),
        );

        expect(countTableVerb(captured.summary!, "UPDATE", "AccountSessionReadState")).toBe(1);

        const rows = await db.accountSessionReadState.findMany({
            where: { accountId: account.id },
        });
        const bySession = new Map(rows.map((row) => [row.sessionId, row]));
        for (let i = 0; i < sessionIds.length; i += 1) {
            const row = bySession.get(sessionIds[i]!);
            expect(row?.lastViewedSessionSeq).toBe((i + 1) * 3);
            expect(row?.unreadSince).toBeNull();
        }
    });

    it("2B: settleSessionFollowInputReasonsInTx batches multi-relation SessionFollowEdge UPDATEs with exact CAS", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sourceSession = await db.session.create({
            data: {
                accountId: account.id,
                tag: `src-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: STORED_PLAIN_OWNER_METADATA,
                seq: 20,
                agentStateVersion: 3,
            },
        });
        const attachedAt = new Date();
        const relations: Array<Awaited<ReturnType<typeof db.sessionFollowEdge.create>>> = [];
        for (let i = 0; i < 12; i += 1) {
            const dest = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `dst-${i}-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: STORED_PLAIN_OWNER_METADATA,
                },
            });
            const edge = await db.sessionFollowEdge.create({
                data: {
                    sourceKey: `session:${sourceSession.id}`,
                    sourceSessionId: sourceSession.id,
                    destinationSessionId: dest.id,
                    relation: "follower",
                    attachedAt,
                    policyJson: JSON.stringify({ v: 1 }),
                    deliveredTranscriptSeq: i,
                    deliveredReadyEventSeq: 0,
                    deliveredAgentStateVersion: 1,
                    deliveredTurnId: null,
                    deliveredTurnStatus: null,
                },
            });
            relations.push(edge);
        }

        const delivery = {
            v: 1 as const,
            original: {
                kind: "session_turn" as const,
                sourceSessionId: sourceSession.id,
                sourceTurn: { id: "turn-20", status: "completed" as const },
            },
        };

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                settleSessionFollowInputReasonsInTx(tx, {
                    progresses: [],
                    relations,
                    observed: {
                        transcriptSeq: 20,
                        readyEventSeq: 0,
                        agentStateVersion: 3,
                        turn: { id: "turn-20", status: "completed" },
                    },
                    delivery: delivery as never,
                    source: { latestTurnId: "turn-20" },
                }),
            ),
        );

        expect(captured.result).toEqual({ relationProgressAdvanced: true });
        expect(countTableVerb(captured.summary!, "UPDATE", "SessionFollowEdge")).toBe(1);

        const updatedEdges = await db.sessionFollowEdge.findMany({
            where: { sourceSessionId: sourceSession.id },
        });
        expect(updatedEdges).toHaveLength(12);
        for (const edge of updatedEdges) {
            expect(edge.deliveredTranscriptSeq).toBe(20);
            expect(edge.deliveredAgentStateVersion).toBe(3);
            expect(edge.deliveredTurnId).toBe("turn-20");
            expect(edge.deliveredTurnStatus).toBe("completed");
        }

        // CAS conflict check: stale starting frontier must throw TransactionReplayRequiredError.
        await expect(
            settleSessionFollowInputReasonsInTx(db as never, {
                progresses: [],
                relations,
                observed: {
                    transcriptSeq: 25,
                    readyEventSeq: 0,
                    agentStateVersion: 4,
                    turn: { id: "turn-25", status: "completed" },
                },
                delivery: {
                    v: 1,
                    original: {
                        kind: "session_turn",
                        sourceSessionId: sourceSession.id,
                        sourceTurn: { id: "turn-25", status: "completed" },
                    },
                } as never,
                source: { latestTurnId: "turn-25" },
            }),
        ).rejects.toBeInstanceOf(TransactionReplayRequiredError);
    });

    it("2C: backfillSessionSystemRecordAddressesPage batches SessionSystemRecord UPDATEs", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `sys-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: STORED_PLAIN_OWNER_METADATA,
            },
        });
        const seeded: Array<{ id: string; namespace: string; localId: string }> = [];
        for (let i = 0; i < 24; i += 1) {
            const namespace = "memory";
            const localId = `memory:item:v1:${i}`;
            const row = await db.sessionSystemRecord.create({
                data: {
                    accountId: account.id,
                    sessionId: session.id,
                    namespace,
                    kind: "synopsis",
                    localId,
                    content: { v: i },
                    ownerKind: "host",
                    pluginId: null,
                    namespaceAddressKey: new Uint8Array(32).fill(i + 1),
                    recordAddressKey: new Uint8Array(32).fill(i + 33),
                    version: 1,
                },
                select: { id: true, namespace: true, localId: true },
            });
            seeded.push(row);
        }

        const backfillDb = {
            sessionSystemRecord: db.sessionSystemRecord,
            $executeRawUnsafe: db.$executeRawUnsafe.bind(db),
            $queryRawUnsafe: async () => seeded,
        };

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            backfillSessionSystemRecordAddressesPage({
                db: backfillDb as never,
                provider: "sqlite",
                limit: 50,
            }),
        );

        expect(captured.result).toEqual({
            processed: 24,
            updated: 24,
            nextAfterId: null,
        });
        expect(countTableVerb(captured.summary!, "UPDATE", "SessionSystemRecord")).toBe(1);

        const rows = await db.sessionSystemRecord.findMany({
            where: { sessionId: session.id },
        });
        expect(rows).toHaveLength(24);
        for (const row of rows) {
            const expected = deriveSessionSystemRecordAddressKeys({
                ownerKind: "host",
                pluginId: null,
                namespace: row.namespace,
                localId: row.localId,
            });
            expect(row.ownerKind).toBe("host");
            expect(row.pluginId).toBeNull();
            expect(row.version).toBe(1);
            expect(Buffer.from(row.namespaceAddressKey).equals(Buffer.from(expected.namespaceAddressKey))).toBe(true);
            expect(Buffer.from(row.recordAddressKey).equals(Buffer.from(expected.recordAddressKey))).toBe(true);
        }
    });

    it("2D: migrateAccountSettingsEncryptionInTx batches AccountSettingsSnapshot CAS UPDATEs", async () => {
        const account = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                encryptionMode: "e2ee",
                settingsVersion: 20,
                settings: "AQIDBA==",
            },
        });
        const items: Array<{
            version: number;
            expectedContent: { t: "encrypted"; c: string } | null;
            replacementContent: { t: "plain"; v: Record<string, unknown> } | null;
        }> = [];
        for (let v = 1; v <= 16; v += 1) {
            const isEmpty = v % 4 === 0;
            const cipher = Buffer.from(`cipher-v${v}`).toString("base64");
            const encoded = encodeAccountSettingsSnapshotDbValue({
                encryptionMode: "e2ee",
                settingsDbValue: isEmpty ? null : cipher,
            });
            await db.accountSettingsSnapshot.create({
                data: {
                    accountId: account.id,
                    version: v,
                    encryptionMode: "e2ee",
                    contentKind: isEmpty ? "empty" : "encrypted",
                    settingsDbValue: encoded.settingsDbValue,
                    settingsDbValueBytes: encoded.settingsDbValueBytes,
                },
            });
            items.push({
                version: v,
                expectedContent: isEmpty ? null : { t: "encrypted", c: cipher },
                replacementContent: isEmpty ? null : { t: "plain", v: { step: v } },
            });
        }

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                migrateAccountSettingsEncryptionInTx({
                    tx,
                    accountId: account.id,
                    fromMode: "e2ee",
                    toMode: "plain",
                    expectedSettingsVersion: 20,
                    replacementContent: { t: "plain", v: { theme: "warm" } },
                    history: {
                        items: items.map((item) => ({
                            version: item.version,
                            expectedContent: item.expectedContent,
                            content: item.replacementContent,
                        })),
                    },
                }),
            ),
        );

        expect(captured.result).toEqual({ status: "applied", settingsVersion: 21 });
        expect(countTableVerb(captured.summary!, "UPDATE", "AccountSettingsSnapshot")).toBe(1);

        const migrated = await db.accountSettingsSnapshot.findMany({
            where: { accountId: account.id },
            orderBy: { version: "asc" },
        });
        expect(migrated).toHaveLength(16);
        for (const row of migrated) {
            expect(row.encryptionMode).toBe("plain");
            expect(row.settingsDbValueBytes).toBeNull();
            if (row.version % 4 === 0) {
                expect(row.contentKind).toBe("empty");
                expect(row.settingsDbValue).toBeNull();
            } else {
                expect(row.contentKind).toBe("plain");
                expect(row.settingsDbValue).toContain(`"step":${row.version}`);
            }
        }
    });

    it("2E: applyPluginCollectionUsageDeltaInTx batches multi-collection and multi-contract usage updates", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const collections = new Map<string, { pluginId: string; collectionId: string; rows: bigint; encodedBytes: bigint }>();
        const contracts = new Map<string, bigint>();
        const contractIds: string[] = [];

        for (let i = 0; i < 12; i += 1) {
            const pluginId = `com.test.p${i}`;
            const collectionId = `col_${i}`;
            const contract = await db.pluginCollectionContract.create({
                data: {
                    pluginId,
                    collectionId,
                    schemaVersion: 1,
                    contractDigest: `digest${String(i).padStart(37, "0")}`,
                    normalizedSchema: {},
                    indexes: [],
                    relations: [],
                    privacyProjection: {},
                },
            });
            contractIds.push(contract.id);
            collections.set(`${pluginId}:${collectionId}`, {
                pluginId,
                collectionId,
                rows: BigInt(i + 1),
                encodedBytes: BigInt((i + 1) * 100),
            });
            contracts.set(contract.id, BigInt(i + 1));

            if (i < 6) {
                await db.pluginCollectionUsage.create({
                    data: {
                        accountId: account.id,
                        pluginId,
                        collectionId,
                        rows: 10n,
                        encodedBytes: 1000n,
                    },
                });
                await db.pluginCollectionContractUsage.create({
                    data: {
                        accountId: account.id,
                        contractId: contract.id,
                        rows: 10n,
                    },
                });
            }
        }

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applyPluginCollectionUsageDeltaInTx({
                    tx,
                    accountId: account.id,
                    delta: {
                        rows: 78n,
                        encodedBytes: 7800n,
                        collections,
                        contracts,
                        before: { rows: [], indexEntries: [] },
                        after: { rows: [], indexEntries: [] },
                    },
                    indexUsage: [],
                }),
            ),
        );

        const usageSql =
            countTableVerb(captured.summary!, "SELECT", "PluginCollectionUsage")
            + countTableVerb(captured.summary!, "INSERT", "PluginCollectionUsage")
            + countTableVerb(captured.summary!, "UPDATE", "PluginCollectionUsage");
        const contractSql =
            countTableVerb(captured.summary!, "SELECT", "PluginCollectionContractUsage")
            + countTableVerb(captured.summary!, "INSERT", "PluginCollectionContractUsage")
            + countTableVerb(captured.summary!, "UPDATE", "PluginCollectionContractUsage");

        expect(usageSql).toBeLessThanOrEqual(3);
        expect(contractSql).toBeLessThanOrEqual(3);

        const usageRows = await db.pluginCollectionUsage.findMany({ where: { accountId: account.id } });
        const contractRows = await db.pluginCollectionContractUsage.findMany({ where: { accountId: account.id } });
        expect(usageRows).toHaveLength(12);
        expect(contractRows).toHaveLength(12);
        const usageByKey = new Map(usageRows.map((r) => [`${r.pluginId}:${r.collectionId}`, r]));
        const contractById = new Map(contractRows.map((r) => [r.contractId, r]));
        for (let i = 0; i < 12; i += 1) {
            const expectedRows = BigInt(i < 6 ? 10 + i + 1 : i + 1);
            const expectedBytes = BigInt(i < 6 ? 1000 + (i + 1) * 100 : (i + 1) * 100);
            const u = usageByKey.get(`com.test.p${i}:col_${i}`);
            expect(u?.rows).toBe(expectedRows);
            expect(u?.encodedBytes).toBe(expectedBytes);
            expect(contractById.get(contractIds[i]!)?.rows).toBe(expectedRows);
        }
    });

    it("2F: admitExecutionRunLifecycleAutomationRunsTx batches multi-revision AutomationTrigger reservations", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const machine = await db.machine.create({
            data: {
                id: `mach-${randomUUID()}`,
                accountId: account.id,
                metadata: JSON.stringify({ host: "host-1" }),
            },
        });
        const runId = `run-${randomUUID()}`;
        const triggerIds: string[] = [];
        for (let rev = 1; rev <= 10; rev += 1) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `auto-${rev}`,
                    enabled: true, // No assignments -> reserved across 10 revisions, then rolled back!
                    templateCiphertext: "{}",
                },
            });
            const trigger = await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: "runLifecycle",
                    enabled: true,
                    revision: rev,
                    sourceRunId: runId,
                    sourceRunMachineId: machine.id,
                    remainingOccurrences: 1,
                    runLifecycleConfigurationJson: JSON.stringify({
                        kind: "runLifecycle",
                        source: { kind: "execution_run", machineId: machine.id, runId },
                        condition: "terminal",
                    }),
                },
            });
            triggerIds.push(trigger.id);
        }

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                admitExecutionRunLifecycleAutomationRunsTx({
                    tx,
                    accountId: account.id,
                    machineId: machine.id,
                    occurrence: {
                        v: 1,
                        kind: "runLifecycle",
                        source: { kind: "execution_run", machineId: machine.id, runId },
                        condition: "terminal",
                        sourceRevision: 100,
                        occurredAt: Date.now(),
                    },
                }),
            ),
        );

        // 1 batched reserve across all 10 distinct revisions + 1 batched rollback = 2 UPDATEs (was 20).
        expect(countTableVerb(captured.summary!, "UPDATE", "AutomationTrigger")).toBeLessThanOrEqual(2);

        const afterTriggers = await db.automationTrigger.findMany({
            where: { id: { in: triggerIds } },
            select: { id: true, remainingOccurrences: true },
        });
        expect(afterTriggers).toHaveLength(10);
        for (const t of afterTriggers) {
            expect(t.remainingOccurrences).toBe(1);
        }
    });

    it("2G: ensureAutomationScheduleCursorsTx batches schedule cursor initialization across triggers", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "multi-schedule",
                enabled: true,
                templateCiphertext: "{}",
            },
        });
        for (let i = 0; i < 12; i += 1) {
            await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: "schedule",
                    enabled: true,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                    nextRunAt: null,
                    revision: i + 1,
                },
            });
        }
        const now = new Date("2026-12-10T10:00:00.000Z");

        resetObservedSql();
        const captured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                ensureAutomationScheduleCursorsTx({
                    tx,
                    automationId: automation.id,
                    now,
                }),
            ),
        );

        expect(countTableVerb(captured.summary!, "UPDATE", "AutomationTrigger")).toBe(1);

        const triggers = await db.automationTrigger.findMany({
            where: { automationId: automation.id },
        });
        expect(triggers).toHaveLength(12);
        for (const t of triggers) {
            expect(t.nextRunAt?.getTime()).toBe(now.getTime() + 60_000);
        }
    });

    it("2H: multi-account disableDeploymentEnvironmentAutomationsInTx and deleteAccountPrivateFileUploads collapse per-account loops", async () => {
        const accounts = [];
        for (let i = 0; i < 8; i += 1) {
            accounts.push(
                await db.account.create({
                    data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
                }),
            );
        }
        const owner = accounts[0]!;
        const artifact = await db.artifact.create({
            data: {
                id: `art-${randomUUID()}`,
                accountId: owner.id,
                header: new Uint8Array([1]),
                body: new Uint8Array([2]),
                dataEncryptionKey: new Uint8Array([3]),
            },
        });
        const source = await db.projectSource.create({
            data: {
                createdByAccountId: owner.id,
                owner: { kind: "account", accountId: owner.id },
                name: "repo",
                audience: {},
                attachments: [],
            },
        });
        const env = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.id,
                createdByAccountId: owner.id,
                protection: "standard",
                purpose: "standard",
                deployerMode: "owner",
                contentArtifactId: artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        for (const acct of accounts) {
            await db.automation.create({
                data: {
                    accountId: acct.id,
                    deploymentEnvironmentId: env.id,
                    name: `deploy-auto-${acct.id}`,
                    enabled: true,
                    templateCiphertext: "{}",
                },
            });
        }

        resetObservedSql();
        const disableCaptured = await captureSqlTelemetry(() =>
            inTx((tx) => disableDeploymentEnvironmentAutomationsInTx(tx, env.id)),
        );
        expect(countTableVerb(disableCaptured.summary!, "UPDATE", "Automation")).toBe(1);
        const remainingEnabled = await db.automation.count({
            where: { deploymentEnvironmentId: env.id, enabled: true },
        });
        expect(remainingEnabled).toBe(0);

        // Multi-account deleteAccountPrivateFileUploads
        vi.spyOn(filesBlob, "deletePrivateFile").mockResolvedValue(undefined);
        const uploadedRows: Array<{ id: string; accountId: string; path: string; reuseKey: string | null }> = [];
        for (let i = 0; i < 8; i += 1) {
            const acct = accounts[i]!;
            const row = await db.uploadedFile.create({
                data: {
                    accountId: acct.id,
                    path: `private/p14-${i}-${randomUUID()}`,
                    reuseKey: `artifact-blob-rejected-v1:${i}`,
                },
                select: { id: true, accountId: true, path: true, reuseKey: true },
            });
            uploadedRows.push(row);
        }

        resetObservedSql();
        const deleteCaptured = await captureSqlTelemetry(() =>
            deleteAccountPrivateFileUploads(uploadedRows),
        );
        expect(countTableVerb(deleteCaptured.summary!, "DELETE", "UploadedFile")).toBe(1);
        const remainingFiles = await db.uploadedFile.count({
            where: { id: { in: uploadedRows.map((r) => r.id) } },
        });
        expect(remainingFiles).toBe(0);
    });

    it("3A: multi-account qualified connected-account & group reads collapse into single SELECTs", async () => {
        const service = { pluginId: "com.test.svc", localId: "default" } as const;
        const serviceDigest = createQualifiedConnectedAccountServiceDigest(service);
        const tokenQueries: Array<{ accountId: string; ref: { service: typeof service; accountId: string } }> = [];
        const groupQueries: Array<{ accountId: string; service: typeof service; groupId: string }> = [];
        for (let i = 0; i < 10; i += 1) {
            const acct = await db.account.create({
                data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
            });
            const connectedAccountId = `acct-${i}`;
            const ref = { service, accountId: connectedAccountId };
            const identityDigest = createQualifiedConnectedAccountIdentityDigest(ref);
            await db.serviceAccountToken.create({
                data: {
                    accountId: acct.id,
                    servicePluginId: service.pluginId,
                    serviceLocalId: service.localId,
                    qualifiedServiceDigest: serviceDigest,
                    connectedAccountId,
                    qualifiedIdentityDigest: identityDigest,
                    token: new Uint8Array([1, 2, 3]),
                    authenticationModeId: "oauth",
                    metadata: {
                        v: 4,
                        storage: "stored_envelope_v1",
                        credentialRevision: `csr_${String(i).padStart(24, "0")}`,
                        values: { scopes: [] },
                    },
                },
            });
            tokenQueries.push({ accountId: acct.id, ref });

            const groupId = `grp-${i}`;
            const groupDigest = createQualifiedConnectedAccountGroupDigest({ service, groupId });
            await db.connectedServiceAuthGroup.create({
                data: {
                    accountId: acct.id,
                    servicePluginId: service.pluginId,
                    serviceLocalId: service.localId,
                    qualifiedServiceDigest: serviceDigest,
                    qualifiedGroupDigest: groupDigest,
                    groupId,
                    policyJson: JSON.stringify({ v: 1 }),
                },
            });
            groupQueries.push({ accountId: acct.id, service, groupId });
        }

        resetObservedSql();
        const tokensCaptured = await captureSqlTelemetry(() =>
            inTx((tx) => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, tokenQueries)),
        );
        expect(tokensCaptured.result.every((r) => r !== null)).toBe(true);
        expect(countTableVerb(tokensCaptured.summary!, "SELECT", "ServiceAccountToken")).toBe(1);

        resetObservedSql();
        const groupsCaptured = await captureSqlTelemetry(() =>
            inTx((tx) => readQualifiedConnectedAccountGroupSourceSnapshotsInTx(tx, groupQueries)),
        );
        expect(groupsCaptured.result.every((r) => r !== null)).toBe(true);
        expect(countTableVerb(groupsCaptured.summary!, "SELECT", "ConnectedServiceAuthGroup")).toBe(1);
    });

    it("4A: materializeCandidatePromotionSetwiseInTx stays <= 950 SQL binds when expanded projections exceed 999 binds", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const fields = Array.from({ length: 10 }, (_, idx) => `f${idx}`);
        const baseContribution = {
            id: "items",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object" as const,
                properties: {
                    id: { type: "string" as const },
                    ...Object.fromEntries(fields.map((f) => [f, { type: "string" as const }])),
                },
                required: ["id"],
                additionalProperties: false,
            },
            serverReadable: fields,
            indexes: [],
            relations: [],
            uiQueries: [],
            migrations: [],
            identityFields: [],
        };
        const sourceContractNorm = normalizePluginAccountCollectionContractV1({
            pluginId: "com.test.promo",
            contribution: baseContribution,
        });
        const targetContractNorm = normalizePluginAccountCollectionContractV1({
            pluginId: "com.test.promo",
            contribution: { ...baseContribution, schemaVersion: 2 },
        });

        const sourceContractRow = await db.pluginCollectionContract.create({
            data: {
                pluginId: sourceContractNorm.pluginId,
                collectionId: sourceContractNorm.collectionId,
                schemaVersion: sourceContractNorm.schemaVersion,
                contractDigest: sourceContractNorm.contractDigest,
                normalizedSchema: sourceContractNorm.schema as never,
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
        });
        const targetContractRow = await db.pluginCollectionContract.create({
            data: {
                pluginId: targetContractNorm.pluginId,
                collectionId: targetContractNorm.collectionId,
                schemaVersion: targetContractNorm.schemaVersion,
                contractDigest: targetContractNorm.contractDigest,
                normalizedSchema: targetContractNorm.schema as never,
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
        });

        // 12 rows * 10 projections = 120 PluginCollectionProjection rows.
        // At 11 scalar columns per row, a single unchunked createMany binds 1,320 parameters (> 999 SQLite ceiling!).
        const materializedRows: Array<{
            id: string;
            rowId: string;
            expectedRevision: number;
            contentEnvelope: unknown;
            contentEnvelopeJson: string;
            projections: readonly Readonly<{ fieldId: string; typedEncodedValue: string }>[];
            indexValues: readonly [];
        }> = [];
        for (let i = 0; i < 12; i += 1) {
            const rowId = `row-${i}`;
            const content = {
                t: "plain",
                v: { id: rowId, ...Object.fromEntries(fields.map((f) => [f, `${f}-${i}`])) },
            };
            const created = await db.pluginCollectionRow.create({
                data: {
                    accountId: account.id,
                    pluginId: sourceContractNorm.pluginId,
                    collectionId: sourceContractNorm.collectionId,
                    rowId,
                    schemaVersion: 1,
                    revision: 1,
                    contractId: sourceContractRow.id,
                    contractDigest: sourceContractNorm.contractDigest,
                    contentEnvelope: content,
                },
            });
            materializedRows.push({
                id: created.id,
                rowId,
                expectedRevision: 1,
                contentEnvelope: content,
                contentEnvelopeJson: JSON.stringify(content),
                projections: fields.map((fieldId) => ({
                    fieldId,
                    typedEncodedValue: JSON.stringify(`${fieldId}-${i}`),
                })),
                indexValues: [],
            });
        }

        resetObservedSql();
        const applied = await inTx((tx) =>
            materializeCandidatePromotionSetwiseInTx({
                tx,
                accountId: account.id,
                source: {
                    contractId: sourceContractRow.id,
                    schemaVersion: 1,
                    contractDigest: sourceContractNorm.contractDigest,
                },
                target: {
                    contractId: targetContractRow.id,
                    schemaVersion: 2,
                    contractDigest: targetContractNorm.contractDigest,
                },
                resolved: {
                    encryptionMode: "plain",
                    contractId: targetContractRow.id,
                    contract: targetContractNorm,
                    indexStates: [],
                    quotaPrefixPolicies: [],
                } as never,
                rows: materializedRows,
                relations: {
                    sourceRowDbIds: [],
                    edges: [],
                    touchedTargets: [],
                } as never,
                maximumBatchRows: 50,
                finalizeDerivedState: false,
            }),
        );

        expect(applied).toBe(true);
        expect(maxObservedBinds).toBeLessThanOrEqual(950);
        const projCount = await db.pluginCollectionProjection.count({
            where: { accountId: account.id },
        });
        expect(projCount).toBe(120);
    });
});
