import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    encodeBase64,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol";
import {
    PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY,
    PROFILE_TRANSFER_ACCOUNT_KV_KEY,
    buildProfilePhysicalKey,
    encodeAccountScopedKvJson,
} from "@/app/kv/accountScopedKv";
import {
    buildProjectAccountRowPhysicalKeyV1,
    type ProjectAccountRowKeyV1,
} from "@happier-dev/protocol/projects/projectAccountRowsV1";
import { encodeEnvironmentMachineSecretGrantEnvelope } from "@happier-dev/protocol/deployments/machineSecretGrantV1";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";

import { registerMachineInstallationDataKeyRoutes } from "@/app/api/routes/machines/registerMachineInstallationDataKeyRoutes";
import { readWorkspaceExecutionConfigRowInTx } from "@/app/projects/execution/workspaceExecutionConfigRowService";
import { recordProjectAccountRowAuthoringSession } from "@/app/projects/projectAccountRowAuthoringSession";
import { listPendingManagedMachineSignInOccurrences } from "@/app/machines/managed/managedSignInOccurrence";
import { retireExpiredPluginWebhookCredentialsV1 } from "@/app/plugins/webhooks/credentialStore";
import { finishPendingHostedAnalyticsEnvironmentErasures } from "@/app/deployments/hostedAnalyticsService";
import { listProfileRowsInTx, validateProfileReferenceCensusInTx } from "@/app/account/profiles/profileRows";
import { clearQualifiedConnectedAccountsForAccountInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { commitDirectoryProjectionPage } from "@/app/teams/directory/directoryProjectionRepository";
import {
    machineSecretGrantStorageKey,
    setEnvironmentCopyRestoreSealInTx,
} from "@/app/deployments/environmentSecretGrantRepository";
import { prepareUploadedImage, uploadedPublicImageUrlReuseKeyPrefix } from "@/storage/blob/uploadImage";
import { admitArtifactBlobWriteInTx } from "@/app/artifacts/artifactBlobService";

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

function kvBytes(value: unknown): Uint8Array<ArrayBuffer> {
    const encoded = encodeAccountScopedKvJson(value);
    if (encoded === null) throw new Error("expected encoded kv");
    const buf = Buffer.from(encoded, "base64");
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

const PLAIN_MACHINE_DEK: Uint8Array<ArrayBuffer> = (() => {
    const buf = Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64");
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
})();

function sha256Hex(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

describe("W72-SERVER-P11 Single-Query inReadSnapshot, N+1 Batching, Storage Right-Sizing & Bind-Ceiling Cost Pass #11", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];
    let maxObservedBinds = 0;
    let maxObservedSql = "";

    function resetObservedSql() {
        observedStatements.length = 0;
        maxObservedBinds = 0;
        maxObservedSql = "";
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w72-p11-cost-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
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
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        resetObservedSql();
        vi.restoreAllMocks();
        harness?.resetEnv({
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_TEAMS__ENABLED: "1",
        });
        await harness?.resetDbTables([
            () => db.machineSecretGrant.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.connectedServiceAuthGroupMember.deleteMany(),
            () => db.connectedServiceAuthGroup.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.teamDirectoryGroupMember.deleteMany(),
            () => db.teamDirectoryGroup.deleteMany(),
            () => db.teamProvisionedIdentity.deleteMany(),
            () => db.teamDirectorySource.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.artifactBlob.deleteMany(),
            () => db.uploadedFile.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("1. single-query installation-data-key GET route and single-query service reads run zero interactive transactions", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W72 Single" },
            select: { id: true },
        });
        const machineId = "m-" + randomUUID().slice(0, 8);
        const keyBytes = new Uint8Array(32).fill(7);
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                metadata: encodePlainMachineStoredContent({ host: "w72" }),
                dataEncryptionKey: PLAIN_MACHINE_DEK,
                installationDataEncryptionKey: keyBytes,
            },
        });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerMachineInstallationDataKeyRoutes, async (app) => {
            expect((await app.inject({ method: "GET", url: `/v1/machines/${machineId}/installation-data-key`, headers })).statusCode).toBe(200);
            const { result: res, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: `/v1/machines/${machineId}/installation-data-key`, headers }),
            );
            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ installationDataEncryptionKey: encodeBase64(keyBytes) });
            const diag = `install-key sql=${summary!.sqlCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            expect(summary!.txCount, diag).toBe(0);
            expect(summary!.sqlCount, diag).toBeLessThanOrEqual(2);
        }, { authentication: "real" });

        const { result: occ, summary: occSummary } = await captureSqlTelemetry(() =>
            listPendingManagedMachineSignInOccurrences(account.id),
        );
        expect(occ).toEqual({ occurrences: [] });
        expect(occSummary!.txCount, `occ tx=${occSummary!.txCount} sql=${occSummary!.sqlCount}`).toBe(0);

        const { result: retired, summary: retireSummary } = await captureSqlTelemetry(() =>
            retireExpiredPluginWebhookCredentialsV1({ now: new Date() }),
        );
        expect(retired).toEqual({ retired: 0 });
        expect(retireSummary!.txCount, `retire tx=${retireSummary!.txCount} sql=${retireSummary!.sqlCount}`).toBe(0);

        const { summary: erasureSummary } = await captureSqlTelemetry(() =>
            finishPendingHostedAnalyticsEnvironmentErasures(process.env),
        );
        expect(erasureSummary!.txCount, `erasure tx=${erasureSummary!.txCount} sql=${erasureSummary!.sqlCount}`).toBe(0);

        const address = { serverId: "home-1", refId: "ref-1" };
        const { result: wsRow, summary: wsSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => readWorkspaceExecutionConfigRowInTx(tx, { accountId: account.id, address })),
        );
        expect(wsRow).toEqual({ status: "absent" });
        expect(wsSummary!.ormCount, `ws orm=${wsSummary!.ormCount} sql=${wsSummary!.sqlCount}`).toBe(1);

        const refKey: ProjectAccountRowKeyV1 = { kind: "workspace-ref", serverId: "home-1", id: "ref-a" };
        const physicalKey = buildProjectAccountRowPhysicalKeyV1(refKey);
        const sessionRef = { serverId: "home-1", sessionId: "sess-1" };
        await db.userKVStore.create({
            data: {
                accountId: account.id,
                key: physicalKey,
                version: 1,
                value: kvBytes({
                    t: "plain",
                    v: {
                        key: refKey,
                        value: {
                            id: "ref-a",
                            serverId: "home-1",
                            machineId,
                            rootPath: "/tmp/w72",
                            label: "W72",
                            createdAtMs: 1,
                        },
                    },
                    authoringSession: sessionRef,
                }),
            },
        });
        const { result: authored, summary: authoredSummary } = await captureSqlTelemetry(() =>
            recordProjectAccountRowAuthoringSession({
                accountId: account.id,
                request: { key: refKey, session: sessionRef },
            }),
        );
        expect(authored.status).toBe("recorded");
        expect(authoredSummary!.txCount, `authored tx=${authoredSummary!.txCount} sql=${authoredSummary!.sqlCount}`).toBe(0);
    });

    it("2. listProfileRowsInTx and validateProfileReferenceCensusInTx read Account once (not 3x)", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W72 Profiles" },
            select: { id: true },
        });
        const rowsToSeed = Array.from({ length: 5 }, (_, idx) => {
            const id = `prof-${idx + 1}`;
            return {
                accountId: account.id,
                key: buildProfilePhysicalKey(id),
                version: 1,
                value: kvBytes({
                    t: "plain",
                    v: {
                        v: 1,
                        id,
                        definition: { kind: "artifact", artifactId: `art-${id}` },
                        enabled: true,
                        promptStack: [],
                        skillSeeds: [],
                        secretBindings: {},
                    },
                }),
            };
        });
        await db.userKVStore.createMany({
            data: [
                ...rowsToSeed,
                { accountId: account.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 2, value: null },
                { accountId: account.id, key: PROFILE_TRANSFER_ACCOUNT_KV_KEY, version: 1, value: null },
            ],
        });

        const { result: listed, summary: listSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => listProfileRowsInTx(tx, { accountId: account.id })),
        );
        expect(listed.status).toBe("listed");
        if (listed.status !== "listed") throw new Error("expected listed");
        expect(listed.rows).toHaveLength(5);
        expect(listed.referenceGuardRevision).toBe(2);
        expect(listed.transferControl).toEqual({ status: "deleted", revision: 1 });

        const listAccountSelects = countTableVerb(listSummary!, "SELECT", "Account");
        const listDiag = `listProfile sql=${listSummary!.sqlCount} orm=${listSummary!.ormCount} accountSel=${listAccountSelects} fp=${JSON.stringify(listSummary!.sqlFingerprints)}`;
        expect(listAccountSelects, listDiag).toBe(1);
        expect(listSummary!.ormCount, listDiag).toBeLessThanOrEqual(3);

        const { result: validated, summary: valSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => validateProfileReferenceCensusInTx(tx, {
                accountId: account.id,
                referenceGuardRevision: 2,
                rows: listed.rows.map((row) => ({ id: row.id, revision: row.revision })),
                expectedAccountMode: "plain",
            })),
        );
        expect(validated.status).toBe("ready");
        const valAccountSelects = countTableVerb(valSummary!, "SELECT", "Account");
        const valDiag = `validateCensus sql=${valSummary!.sqlCount} orm=${valSummary!.ormCount} accountSel=${valAccountSelects} fp=${JSON.stringify(valSummary!.sqlFingerprints)}`;
        expect(valAccountSelects, valDiag).toBe(1);
        expect(valSummary!.ormCount, valDiag).toBeLessThanOrEqual(3);
    });

    it("3. clearQualifiedConnectedAccountsForAccountInTx batches 15 ConnectedServiceAuthGroup CAS updates into 1 UPDATE", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W72 Groups" },
            select: { id: true },
        });
        const N = 15;
        for (let i = 0; i < N; i += 1) {
            const gid = `group-${i}`;
            await db.connectedServiceAuthGroup.create({
                data: {
                    accountId: account.id,
                    servicePluginId: "happier.agent.codex",
                    serviceLocalId: "codex",
                    qualifiedServiceDigest: sha256Hex("codex"),
                    qualifiedGroupDigest: sha256Hex(`codex:${gid}`),
                    groupId: gid,
                    policyJson: "{}",
                    activeConnectedAccountId: `acct-${i}`,
                    activeProfileId: `prof-${i}`,
                    generation: 3,
                    runtimeStateRevision: 2,
                    stateJson: JSON.stringify({ lastSwitchedAt: 100 + i }),
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => clearQualifiedConnectedAccountsForAccountInTx(tx, { accountId: account.id })),
        );
        expect(result.reconciledGroupCount).toBe(N);
        const groupUpdates = countTableVerb(summary!, "UPDATE", "ConnectedServiceAuthGroup");
        const diag = `groups upd=${groupUpdates} sql=${summary!.sqlCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        expect(groupUpdates, diag).toBe(1);

        const after = await db.connectedServiceAuthGroup.findMany({
            where: { accountId: account.id },
            orderBy: { groupId: "asc" },
        });
        expect(after).toHaveLength(N);
        for (const row of after) {
            expect(row.generation).toBe(4);
            expect(row.activeConnectedAccountId).toBeNull();
            expect(row.activeTeamCredentialMemberKey).toBeNull();
            expect(row.activeProfileId).toBeNull();
        }
    });

    it("4. commitDirectoryProjectionPage batches 15 identity updates and 15 group updates into 1 UPDATE each", async () => {
        const team = await db.team.create({
            data: { name: "W72 Dir Team" },
            select: { id: true },
        });
        const runId = "run-" + randomUUID().slice(0, 8);
        const provider = await db.identityProviderInstance.create({
            data: { ownerTeamId: team.id, kind: "workos_sso", enabled: true, displayName: "W72 Prov", config: { v: 1, kind: "workos_sso" } },
            select: { id: true },
        });
        const connection = await db.teamIdentityConnection.create({
            data: { teamId: team.id, providerInstanceId: provider.id, externalReference: { v: 1, kind: "workos_sso", organizationId: "org_w72", connectionId: null }, settings: { v: 1, kind: "workos_sso" } },
            select: { id: true },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                teamIdentityConnectionId: connection.id,
                kind: "workos_directory",
                displayName: "W72 Dir",
                state: "initializing",
                activeReconcileRunId: runId, activeReconcileStartedAt: new Date(),
                externalSourceKey: "dir-" + randomUUID().slice(0, 8),
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "dir_w72" },
            },
            select: { id: true },
        });
        const N = 15;
        await db.teamProvisionedIdentity.createMany({
            data: Array.from({ length: N }, (_, i) => ({
                directorySourceId: source.id,
                teamId: team.id,
                externalUserId: `u-${i}`,
                externalSubjectId: `sub-${i}`,
                normalizedEmail: `user${i}@old.example`,
                displayName: `Old User ${i}`,
                externalLogin: `old${i}`,
                state: "active" as const,
                lastSeenReconcileRunId: "prev-run",
            })),
        });
        await db.teamDirectoryGroup.createMany({
            data: Array.from({ length: N }, (_, i) => ({
                directorySourceId: source.id,
                externalGroupId: `g-${i}`,
                externalDisplayName: `Old Group ${i}`,
                state: "active" as const,
                lastSeenReconcileRunId: "prev-run",
            })),
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            commitDirectoryProjectionPage({
                sourceId: source.id,
                reconcileRunId: runId,
                people: Array.from({ length: N }, (_, i) => ({
                    externalUserId: `u-${i}`,
                    externalSubjectId: `sub-new-${i}`,
                    email: `user${i}@new.example`,
                    displayName: `New User ${i}`,
                    login: `new${i}`,
                    active: true,
                })),
                groups: Array.from({ length: N }, (_, i) => ({
                    externalGroupId: `g-${i}`,
                    displayName: `New Group ${i}`,
                })),
            }),
        );
        expect(result).toEqual({ applied: true });
        const identityUpdates = countTableVerb(summary!, "UPDATE", "TeamProvisionedIdentity");
        const groupUpdates = countTableVerb(summary!, "UPDATE", "TeamDirectoryGroup");
        const diag = `idUpd=${identityUpdates} grpUpd=${groupUpdates} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        expect(identityUpdates, diag).toBe(1);
        expect(groupUpdates, diag).toBe(1);

        const identities = await db.teamProvisionedIdentity.findMany({
            where: { directorySourceId: source.id },
            orderBy: { externalUserId: "asc" },
        });
        expect(identities.find((r) => r.externalUserId === "u-7")).toMatchObject({
            displayName: "New User 7",
            normalizedEmail: "user7@new.example",
            externalLogin: "new7",
            lastSeenReconcileRunId: runId,
        });
        const groups = await db.teamDirectoryGroup.findMany({
            where: { directorySourceId: source.id },
            orderBy: { externalGroupId: "asc" },
        });
        expect(groups.find((r) => r.externalGroupId === "g-7")).toMatchObject({
            externalDisplayName: "New Group 7",
            lastSeenReconcileRunId: runId,
        });
    });

    it("5. setEnvironmentCopyRestoreSealInTx batches 15 MachineSecretGrant envelope replacements into 1 UPDATE", async () => {
        const N = 15;
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W72 Grants" },
            select: { id: true },
        });
        const machineId = "mach-" + randomUUID().slice(0, 8);
        const installationId = "inst-" + randomUUID().slice(0, 8);
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                metadata: encodePlainMachineStoredContent({ host: "w72-grants" }),
                dataEncryptionKey: PLAIN_MACHINE_DEK,
            },
        });
        const artifact = await db.artifact.create({
            data: {
                id: "art-env-" + randomUUID().slice(0, 8),
                accountId: account.id,
                header: new Uint8Array([1]),
                headerVersion: 1,
                body: new Uint8Array([1]),
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array([1]),
                seq: 1,
            },
            select: { id: true },
        });
        const projectSource = await db.projectSource.create({
            data: {
                createdByAccountId: account.id,
                owner: { kind: "account", accountId: account.id },
                name: "W72 Project",
                audience: { kind: "account", accountId: account.id },
                attachments: [],
            },
            select: { id: true },
        });
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: projectSource.id,
                createdByAccountId: account.id,
                protection: "standard",
                purpose: "production",
                deployerMode: "owner",
                contentArtifactId: artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
            select: { id: true },
        });
        const environmentId = environment.id;
        for (let i = 0; i < N; i += 1) {
            await db.savedSecretResource.create({
                data: {
                    id: `res-${i}`,
                    ownerAccountId: account.id,
                    displayName: `Secret ${i}`,
                    kind: "generic",
                    encryptionMode: "plain",
                    storedContent: "{}",
                },
            });
        }
        const issuer = { homeId: "srv_" + "a".repeat(32), accountId: "acct-issuer" };
        const requiredSecretUses = Array.from({ length: N }, (_, i) => ({
            resourceId: `res-${i}`,
            resourceRevision: 1,
            machineId,
            installationId,
        }));
        const grants = requiredSecretUses.map((use, i) => ({
            v: 1 as const,
            kind: "secret" as const,
            environmentId,
            ...use,
            sealedContent: encodeEnvironmentMachineSecretGrantEnvelope({
                issuer,
                ciphertext: encodeBase64(new Uint8Array(32).fill(10 + i)),
            }),
        }));
        await db.machineSecretGrant.createMany({
            data: grants.map((grant, i) => ({
                subjectKey: machineSecretGrantStorageKey(grant),
                kind: "secret",
                environmentId,
                resourceId: grant.resourceId,
                resourceRevision: grant.resourceRevision,
                machineId,
                installationId,
                contentEnvelope: `legacy-pre-cutover-${i}`,
            })),
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) => setEnvironmentCopyRestoreSealInTx(tx, {
                environmentId,
                issuer,
                recipient: { machineId, installationId },
                requiredSecretUses,
                grants,
            })),
        );
        expect(result).toBe(true);
        const grantUpdates = countTableVerb(summary!, "UPDATE", "MachineSecretGrant");
        const diag = `grantUpd=${grantUpdates} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        expect(grantUpdates, diag).toBe(1);

        const stored = await db.machineSecretGrant.findMany({ where: { environmentId } });
        expect(stored).toHaveLength(N);
        for (const grant of grants) {
            const row = stored.find((r) => r.subjectKey === machineSecretGrantStorageKey(grant));
            expect(row?.contentEnvelope).toBe(grant.sealedContent);
        }
    });

    it("6. storage/wire right-sizing narrows UploadedFile and ArtifactBlob SELECTs in uploadImage and admitArtifactBlobWriteInTx", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W72 Storage" },
            select: { id: true },
        });
        const imgUrl = "https://example.com/avatar.png";
        await db.uploadedFile.create({
            data: {
                accountId: account.id,
                path: `public/users/${account.id}/avatars/cached.webp`,
                reuseKey: uploadedPublicImageUrlReuseKeyPrefix + imgUrl,
                thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
                width: 128,
                height: 128,
                storedSizeBytes: BigInt(4096),
            },
        });

        resetObservedSql();
        const prepared = await prepareUploadedImage(account.id, "avatars", "av", imgUrl, Buffer.from("unused"));
        expect(prepared.image.path).toContain("cached.webp");
        const imgSelects = observedStatements.filter((sql) => sql.includes("UploadedFile") && sql.trimStart().startsWith("SELECT"));
        expect(imgSelects.length).toBeGreaterThanOrEqual(1);
        for (const sql of imgSelects) {
            expect(sql, sql).not.toContain("storedSizeBytes");
            expect(sql, sql).not.toContain("createdAt");
            expect(sql, sql).not.toContain("updatedAt");
        }

        const artifactId = "art-" + randomUUID().slice(0, 8);
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: new Uint8Array([1]),
                headerVersion: 1,
                body: new Uint8Array([1]),
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array([1]),
                seq: 1,
            },
        });
        const blobId = "blob-" + randomUUID().slice(0, 8);
        const storageKey = `private/users/${account.id}/artifacts/${artifactId}/${blobId}`;
        const contentSha256 = "a".repeat(64);
        await db.artifactBlob.create({
            data: {
                id: blobId,
                artifactId,
                storageKey,
                encryptionMode: "e2ee",
                storedSizeBytes: BigInt(512),
            },
        });

        resetObservedSql();
        const admitted = await inTx((tx) => admitArtifactBlobWriteInTx(tx, {
            artifactId,
            mode: "e2ee",
            body: new Uint8Array([1, 2, 3]),
            blob: { blobId },
            currentBlobId: blobId,
            prepared: {
                candidate: false,
                accountId: account.id,
                sizeBytes: 512,
                contentSha256,
                row: {
                    id: blobId,
                    artifactId,
                    storageKey,
                    encryptionMode: "e2ee",
                    sizeBytes: 512,
                    contentSha256,
                },
            } as any,
        }));
        expect(admitted).toBe(true);
        const blobSelects = observedStatements.filter((sql) => sql.includes("ArtifactBlob") && sql.trimStart().startsWith("SELECT"));
        expect(blobSelects.length).toBeGreaterThanOrEqual(1);
        for (const sql of blobSelects) {
            expect(sql, sql).not.toContain("storedSizeBytes");
        }
        expect(maxObservedBinds, maxObservedSql).toBeLessThanOrEqual(999);
    });

    it("7. directory projection handles mixed state/externalUpdatedAt changes cleanly alongside scalar batch updates", async () => {
        const team = await db.team.create({ data: { name: "W72 Dir Mixed" }, select: { id: true } });
        const runId = "run-" + randomUUID().slice(0, 8);
        const provider = await db.identityProviderInstance.create({
            data: { ownerTeamId: team.id, kind: "workos_sso", enabled: true, displayName: "W72 M", config: { v: 1, kind: "workos_sso" } },
            select: { id: true },
        });
        const connection = await db.teamIdentityConnection.create({
            data: { teamId: team.id, providerInstanceId: provider.id, externalReference: { v: 1, kind: "workos_sso", organizationId: "org_m", connectionId: null }, settings: { v: 1, kind: "workos_sso" } },
            select: { id: true },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id, teamIdentityConnectionId: connection.id, kind: "workos_directory",
                displayName: "W72 Mixed", state: "initializing", activeReconcileRunId: runId, activeReconcileStartedAt: new Date(),
                externalSourceKey: "dir-m-" + randomUUID().slice(0, 8),
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "dir_m" },
            },
            select: { id: true },
        });
        await db.teamProvisionedIdentity.createMany({
            data: [
                { directorySourceId: source.id, teamId: team.id, externalUserId: "u-scalar-1", displayName: "Old 1", state: "active", lastSeenReconcileRunId: "prev" },
                { directorySourceId: source.id, teamId: team.id, externalUserId: "u-scalar-2", displayName: "Old 2", state: "active", lastSeenReconcileRunId: "prev" },
                { directorySourceId: source.id, teamId: team.id, externalUserId: "u-suspend", displayName: "Old 3", state: "active", lastSeenReconcileRunId: "prev" },
            ],
        });
        const nextDate = new Date("2026-12-10T01:00:00Z");
        await db.teamDirectoryGroup.createMany({
            data: [
                { directorySourceId: source.id, externalGroupId: "g-scalar-1", externalDisplayName: "Old G1", state: "active", lastSeenReconcileRunId: "prev" },
                { directorySourceId: source.id, externalGroupId: "g-scalar-2", externalDisplayName: "Old G2", state: "active", lastSeenReconcileRunId: "prev" },
                { directorySourceId: source.id, externalGroupId: "g-dated", externalDisplayName: "Old G3", state: "active", lastSeenReconcileRunId: "prev" },
            ],
        });

        const res = await commitDirectoryProjectionPage({
            sourceId: source.id,
            reconcileRunId: runId,
            people: [
                { externalUserId: "u-scalar-1", displayName: "New 1", active: true },
                { externalUserId: "u-scalar-2", displayName: "New 2", active: true },
                { externalUserId: "u-suspend", displayName: "Suspended 3", active: false },
            ],
            groups: [
                { externalGroupId: "g-scalar-1", displayName: "New G1" },
                { externalGroupId: "g-scalar-2", displayName: "New G2" },
                { externalGroupId: "g-dated", displayName: "Dated G3", externalUpdatedAt: nextDate },
            ],
        });
        expect(res).toEqual({ applied: true });

        const rows = await db.teamProvisionedIdentity.findMany({ where: { directorySourceId: source.id } });
        expect(rows.find((r) => r.externalUserId === "u-scalar-1")?.displayName).toBe("New 1");
        expect(rows.find((r) => r.externalUserId === "u-scalar-2")?.displayName).toBe("New 2");
        expect(rows.find((r) => r.externalUserId === "u-suspend")).toMatchObject({ displayName: "Suspended 3", state: "suspended" });

        const groups = await db.teamDirectoryGroup.findMany({ where: { directorySourceId: source.id } });
        expect(groups.find((r) => r.externalGroupId === "g-scalar-1")?.externalDisplayName).toBe("New G1");
        expect(groups.find((r) => r.externalGroupId === "g-scalar-2")?.externalDisplayName).toBe("New G2");
        expect(groups.find((r) => r.externalGroupId === "g-dated")).toMatchObject({
            externalDisplayName: "Dated G3",
            externalUpdatedAt: nextDate,
        });
    });
});
