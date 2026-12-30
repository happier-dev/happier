import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    NATIVE_AUTH_EMAIL_VERIFY_PREVIEW_PATH_V1,
    NATIVE_AUTH_PASSWORD_RESET_PREVIEW_PATH_V1,
} from "@happier-dev/protocol/auth/nativeAuthEmailRoutes";
import { createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from "@happier-dev/protocol";
import { measuredArtifactBytes, measuredStorageCost, measuredVoice } from "@happier-dev/protocol/home/economics";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { RelationshipStatus } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { passwordSignInFixture, passwordSignInFixtureBytes } from "@/testkit/passwordSignInFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { registerNativeAuthEmailOperationRoutes } from "@/app/api/routes/auth/registerNativeAuthEmailPreviewRoutes";
import { issueNativeAuthOneTimeOperationInTx } from "@/app/auth/email/nativeAuthOneTimeOperations";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { createHostedGrowthStore } from "@/app/growth/growthStore";
import { revokeBackupVaultKeysForAccount } from "@/app/backupVault/lifecycle";
import { materializeDailyAccountCosts } from "@/app/economics/operatorCosts";
import { reassignDeploymentEnvironmentAutomationsInTx } from "@/app/automations/automationDeploymentController";
import { relationshipSetBatch } from "@/app/social/relationshipSet";
import { commitDirectoryProjectionPage } from "@/app/teams/directory/directoryProjectionRepository";
import { eraseSessionAccessGrantsForAccountInTx } from "@/app/session/access/sessionAccessGrantService";
import { reorderSessionOrganizationInTx } from "@/app/session/organization/organizationOrdering";
import { hashSessionOrganizationKey } from "@/app/session/organization/hashKeys";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";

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

const STORED_PLAIN_OWNER_METADATA_ENVELOPE = JSON.stringify(
    createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
);
const STORED_SHARED_METADATA = JSON.stringify(projectSessionSharedMetadataV1({ metadata: {} }));

describe("W74-SERVER-P13 Single-Query inReadSnapshot, N+1 Batching & Portable Bind-Ceiling Cost Pass #13", () => {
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
            tempDirPrefix: "happier-w74-p13-cost-",
            initAuth: false,
            initEncrypt: true,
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
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_SESSIONS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${"p".repeat(32)}`,
            },
        });
    }, 180_000);

    afterEach(async () => {
        resetObservedSql();
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.teamDirectoryGroupMember.deleteMany(),
            () => db.teamDirectoryGroup.deleteMany(),
            () => db.teamProvisionedIdentity.deleteMany(),
            () => db.teamDirectorySource.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.homeGovernancePolicy.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.sessionOrganizationOrderEntry.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accountDailyCostRollup.deleteMany(),
            () => db.operatorCostRateVersion.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("1A: native auth email verify & password reset preview routes eliminate inReadSnapshot TX and select narrow RepeatKey columns", async () => {
        const now = new Date();
        const email = "preview.user@example.test";
        const passwordFixture = "w74-reset-preview";
        const credentialHash = await hashPasswordMaterial(passwordSignInFixtureBytes(passwordFixture));
        const issued = await inTx(async (tx) => {
            const account = await tx.account.create({ data: { encryptionMode: "plain" } });
            const identity = await tx.accountIdentity.create({ data: {
                accountId: account.id, provider: "email", providerUserId: email,
            } });
            const credential = await tx.accountPasswordCredential.create({ data: {
                accountId: account.id,
                credential: { v: 1, kind: "password_verifier", kdf: passwordSignInFixture(passwordFixture).kdf,
                    authVerifier: { v: 1, hash: credentialHash } },
            } });
            const verify = await issueNativeAuthOneTimeOperationInTx(tx, {
                v: 1,
                purpose: "verify_native_email",
                normalizedEmail: email,
                consumer: { kind: "fresh_account", continuationId: "cont-p13-1" },
            }, { now: () => now });
            const reset = await issueNativeAuthOneTimeOperationInTx(tx, {
                v: 1,
                purpose: "reset_plain_password",
                accountId: account.id,
                credentialRevision: credential.revision,
                nativeIdentityId: identity.id,
                expectedNativeIdentity: email,
            }, { now: () => now });
            return { verify, reset };
        });

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerNativeAuthEmailOperationRoutes(app as never, {
            delivery: { isReady: async () => false, deliver: async () => ({ status: "sent" as const }) },
            isDeliveryReady: () => false,
            env: process.env,
            resolveApplicationLinkTarget: async () => {
                throw new Error("unused");
            },
        });

        try {
            resetObservedSql();
            const captured = await captureSqlTelemetry(async () => {
                const r1 = await app.inject({
                    method: "POST",
                    url: NATIVE_AUTH_EMAIL_VERIFY_PREVIEW_PATH_V1,
                    payload: { v: 1, token: issued.verify.rawBearer },
                });
                const r2 = await app.inject({
                    method: "POST",
                    url: NATIVE_AUTH_PASSWORD_RESET_PREVIEW_PATH_V1,
                    payload: { v: 1, token: issued.reset.rawBearer },
                });
                return { r1, r2 };
            });

            expect(captured.result.r1.statusCode).toBe(200);
            expect(captured.result.r1.headers["referrer-policy"]).toBe("no-referrer");
            expect(captured.result.r1.json()).toMatchObject({ v: 1, valid: true, continuation: "account_admission" });
            expect(captured.result.r2.statusCode).toBe(200);
            expect(captured.result.r2.headers["referrer-policy"]).toBe("no-referrer");
            expect(captured.result.r2.json()).toEqual({ v: 1, valid: true });

            expect(captured.summary!.txCount).toBe(0);
            expect(captured.summary!.sqlCount).toBe(3);
            expect(countTableVerb(captured.summary!, "SELECT", "AccountPasswordCredential")).toBe(1);
            const repeatKeySelects = observedStatements.filter((sql) => /\bSELECT\b.*\bRepeatKey\b/i.test(sql));
            expect(repeatKeySelects.length).toBe(2);
            for (const sql of repeatKeySelects) {
                expect(sql).not.toMatch(/createdAt|updatedAt/i);
            }
        } finally {
            await app.close();
        }
    });

    it("1B: GrowthStore.readPlacement, readScheduledSocialPost, and revokeBackupVaultKeysForAccount eliminate single-query inReadSnapshot TX", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const store = createHostedGrowthStore(account.id);
        const siteId = randomUUID();
        const postId = randomUUID();
        await store.createPlacement(siteId, { kind: "cloud" });
        const created = await store.createScheduledSocialPost({
            id: postId,
            siteId,
            account: { service: { pluginId: "happier.social", localId: "facebook-pages" }, accountId: "sender-1" },
            parts: [{ text: "Pass 13 post" }],
            scheduledAt: Date.now() + 60_000,
            automationId: null,
            outcome: null,
            cloudCredential: { resourceId: "sec-1", revision: 1 },
        });
        expect(created).toMatchObject({ ok: true });

        const b2Env: NodeJS.ProcessEnv = {
            HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
                v: 1,
                endpoint: "https://api.backblazeb2.com",
                region: "us-west-004",
                bucket: "fixture",
                bucketId: "fixture-bucket",
                applicationKeyId: "fixture-key-id",
                applicationKey: "fixture-key",
            }),
        };
        const b2Fetch: typeof fetch = async (input) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("/b2_authorize_account")) {
                return Response.json({
                    accountId: "fixture-account",
                    authorizationToken: "fixture-token",
                    apiInfo: { storageApi: { apiUrl: "https://api001.backblazeb2.com" } },
                });
            }
            if (url.pathname.endsWith("/b2_list_keys")) {
                return Response.json({ keys: [], nextApplicationKeyId: null });
            }
            throw new Error(`unexpected B2 url ${url.pathname}`);
        };

        const captured = await captureSqlTelemetry(async () => {
            const placement = await store.readPlacement(siteId);
            const post = await store.readScheduledSocialPost(postId, { siteId, teamId: null });
            const revoked = await revokeBackupVaultKeysForAccount(account.id, b2Env, b2Fetch);
            return { placement, post, revoked };
        });

        expect(captured.result.placement).toMatchObject({ revision: 1, placement: { kind: "cloud" } });
        expect(captured.result.post?.value.id).toBe(postId);
        expect(captured.result.revoked).toBe(true);
        expect(captured.summary!.txCount).toBe(0);
        expect(captured.summary!.sqlCount).toBe(3);
    });

    it("2A: materializeDailyAccountCosts batches rollup writes with one Account admission transaction", async () => {
        const dayKey = "2026-12-08";
        const staleAccounts = await Promise.all(
            Array.from({ length: 6 }, () => db.account.create({ data: { publicKey: randomUUID() } })),
        );
        const existingActiveAccounts = await Promise.all(
            Array.from({ length: 6 }, () => db.account.create({ data: { publicKey: randomUUID() } })),
        );
        const freshActiveAccounts = await Promise.all(
            Array.from({ length: 8 }, () => db.account.create({ data: { publicKey: randomUUID() } })),
        );

        await db.accountDailyCostRollup.createMany({
            data: [
                ...staleAccounts.map((a, idx) => ({
                    accountId: a.id,
                    dayKey,
                    voiceCents: 100,
                    storageCents: 10 + idx,
                    totalCents: 110 + idx,
                    measuredMask: 1 | 2 | 4,
                    artifactBytes: BigInt(1024 * (idx + 1)),
                    vaultBytes: BigInt(2048),
                })),
                ...existingActiveAccounts.map((a, idx) => ({
                    accountId: a.id,
                    dayKey,
                    voiceCents: 50,
                    analyticsCents: 25,
                    storageCents: 5,
                    totalCents: 80,
                    measuredMask: 1 | 2,
                    artifactBytes: BigInt(512 * (idx + 1)),
                    vaultBytes: 0n,
                })),
            ],
        });

        const artifactBody = new Uint8Array(64 * 1024);
        const artifactHeader = new Uint8Array(16);
        const testEconomicsEnv: NodeJS.ProcessEnv = {
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_COST_RATES__CONFIG: JSON.stringify({
                v: 1,
                voice: {
                    inputPerMillionTokens: 2,
                    cachedInputPerMillionTokens: 0.5,
                    outputPerMillionTokens: 8,
                    sttPerMinute: 0.2,
                    ttsPerMillionCharacters: 10,
                },
                storageUsdPerGiBMonth: 30 * 16384,
            }),
        };
        for (const a of [...existingActiveAccounts, ...freshActiveAccounts]) {
            await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId: a.id,
                    header: artifactHeader,
                    body: artifactBody,
                    headerVersion: 1,
                    bodyVersion: 1,
                    dataEncryptionKey: new Uint8Array(),
                },
            });
        }

        // Seed rate card once before measuring steady-state rollup pass.
        await materializeDailyAccountCosts(testEconomicsEnv, "2026-12-07");

        resetObservedSql();
        const captured = await captureSqlTelemetry(async () =>
            materializeDailyAccountCosts(testEconomicsEnv, dayKey),
        );

        expect(captured.result).toBe(staleAccounts.length + existingActiveAccounts.length + freshActiveAccounts.length);
        // Keep Account admission and the changed rollups in one transaction for this batch.
        expect(captured.summary!.txCount).toBe(1);
        expect(countTableVerb(captured.summary!, "UPDATE", "AccountDailyCostRollup")).toBeLessThanOrEqual(2);
        expect(countTableVerb(captured.summary!, "INSERT", "AccountDailyCostRollup")).toBeLessThanOrEqual(1);

        // Functional verification across all 3 buckets
        const expectedStorageCents = Math.round(((artifactHeader.length + artifactBody.length) / 2 ** 30) * (30 * 16384) / 30 * 100);
        for (const a of staleAccounts) {
            const row = await db.accountDailyCostRollup.findUniqueOrThrow({
                where: { accountId_dayKey: { accountId: a.id, dayKey } },
            });
            expect(row.artifactBytes).toBe(0n);
            expect(row.vaultBytes).toBe(0n);
            expect(row.storageCents).toBe(0);
            expect(row.totalCents).toBe(100);
            expect(row.measuredMask).toBe(measuredVoice | measuredArtifactBytes | measuredStorageCost);
        }
        for (const a of existingActiveAccounts) {
            const row = await db.accountDailyCostRollup.findUniqueOrThrow({
                where: { accountId_dayKey: { accountId: a.id, dayKey } },
            });
            expect(row.storageCents).toBe(expectedStorageCents);
            expect(row.totalCents).toBe(25 + expectedStorageCents);
        }
        for (const a of freshActiveAccounts) {
            const row = await db.accountDailyCostRollup.findUniqueOrThrow({
                where: { accountId_dayKey: { accountId: a.id, dayKey } },
            });
            expect(row.storageCents).toBe(expectedStorageCents);
            expect(row.totalCents).toBe(expectedStorageCents);
        }
    });

    it("2B: reassignDeploymentEnvironmentAutomationsInTx batches N AutomationTrigger watcher updates into 1 SQL UPDATE while preserving updatedAt", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const oldMachine = await db.machine.create({
            data: { id: `m-old-${randomUUID()}`, accountId: account.id, metadata: "{}", installationId: "inst-old" },
        });
        const newMachine = await db.machine.create({
            data: { id: `m-new-${randomUUID()}`, accountId: account.id, metadata: "{}", installationId: "inst-new" },
        });
        const projectSource = await db.projectSource.create({
            data: {
                id: `ps-${randomUUID()}`,
                createdByAccountId: account.id,
                owner: { kind: "account", accountId: account.id },
                name: "Prod Source",
                audience: { kind: "owner" },
                attachments: [],
            },
        });
        const contentArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                header: new Uint8Array(8),
                body: new Uint8Array(8),
                headerVersion: 1,
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array(),
            },
        });
        const envRow = await db.deploymentEnvironment.create({
            data: {
                id: `env-${randomUUID()}`,
                projectSourceId: projectSource.id,
                createdByAccountId: account.id,
                protection: "none",
                purpose: "production",
                deployerMode: "owner_only",
                controllerMachineId: newMachine.id,
                contentArtifactId: contentArtifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        const automation = await db.automation.create({
            data: {
                id: `auto-${randomUUID()}`,
                accountId: account.id,
                name: "Obs Auto",
                enabled: true,
                deploymentEnvironmentId: envRow.id,
                templateVersion: 1,
                templateCiphertext: JSON.stringify({ kind: "observationOnly", templateVersion: 1 }),
            },
        });

        const baseUpdatedAt = new Date("2026-11-15T00:00:00.000Z");
        const triggerIds: string[] = [];
        for (let i = 0; i < 12; i += 1) {
            const t = await db.automationTrigger.create({
                data: {
                    id: `trig-${i}-${randomUUID()}`,
                    automationId: automation.id,
                    kind: "pluginEvent",
                    observationTransport: "checkpointedPull",
                    eventPluginId: "happier.github",
                    eventLocalId: `event-${i}`,
                    sourceSelectorId: `sel-${i}`,
                    sourceContractVersion: 1,
                    definitionEnvelope: "{}",
                    watcherMachineId: oldMachine.id,
                    watcherMachineInstallationId: "inst-old",
                    watcherPluginId: "happier.github",
                    watcherMaterializationId: "mat-old",
                    updatedAt: baseUpdatedAt,
                },
            });
            triggerIds.push(t.id);
        }

        const captured = await captureSqlTelemetry(async () =>
            inTx((tx) => reassignDeploymentEnvironmentAutomationsInTx(tx, account.id, envRow.id, newMachine.id)),
        );

        expect(countTableVerb(captured.summary!, "UPDATE", "AutomationTrigger")).toBe(1);

        const reloaded = await db.automationTrigger.findMany({
            where: { id: { in: triggerIds } },
            select: {
                id: true,
                watcherMachineId: true,
                watcherMachineInstallationId: true,
                watcherPluginId: true,
                watcherMaterializationId: true,
                updatedAt: true,
            },
        });
        expect(reloaded).toHaveLength(12);
        for (const row of reloaded) {
            expect(row.watcherMachineId).toBeNull();
            expect(row.watcherMachineInstallationId).toBeNull();
            expect(row.watcherPluginId).toBeNull();
            expect(row.watcherMaterializationId).toBeNull();
            expect(row.updatedAt.getTime()).toBe(baseUpdatedAt.getTime());
        }
    });

    it("2C: relationshipSetBatch groups mixed-status and lastNotifiedAt updates into bounded Prisma updateMany batches", async () => {
        const fromUser = await db.account.create({ data: { publicKey: randomUUID() } });
        const targets = await Promise.all(
            Array.from({ length: 16 }, () => db.account.create({ data: { publicKey: randomUUID() } })),
        );
        const oldNotified = new Date("2026-01-01T00:00:00.000Z");
        const newNotified = new Date("2026-12-09T10:00:00.000Z");

        await db.userRelationship.createMany({
            data: targets.map((t) => ({
                fromUserId: fromUser.id,
                toUserId: t.id,
                status: RelationshipStatus.none,
                lastNotifiedAt: oldNotified,
            })),
        });

        const writes = targets.map((t, idx) => ({
            from: fromUser.id,
            to: t.id,
            status: idx < 6
                ? RelationshipStatus.requested
                : idx < 12
                    ? RelationshipStatus.pending
                    : RelationshipStatus.friend,
            exists: true,
            ...(idx < 6 ? { lastNotifiedAt: newNotified } : {}),
        }));

        const captured = await captureSqlTelemetry(async () =>
            inTx((tx) => relationshipSetBatch(tx, writes)),
        );

        // 3 distinct (status, lastNotifiedAt) groups -> 3 updateMany statements instead of 16 per-row updates!
        expect(countTableVerb(captured.summary!, "UPDATE", "UserRelationship")).toBe(3);

        const rows = await db.userRelationship.findMany({ where: { fromUserId: fromUser.id } });
        const byTo = new Map(rows.map((r) => [r.toUserId, r]));
        for (let idx = 0; idx < targets.length; idx += 1) {
            const row = byTo.get(targets[idx]!.id)!;
            if (idx < 6) {
                expect(row.status).toBe(RelationshipStatus.requested);
                expect(row.lastNotifiedAt?.getTime()).toBe(newNotified.getTime());
                expect(row.acceptedAt).toBeNull();
            } else if (idx < 12) {
                expect(row.status).toBe(RelationshipStatus.pending);
                expect(row.lastNotifiedAt?.getTime()).toBe(oldNotified.getTime());
                expect(row.acceptedAt).toBeNull();
            } else {
                expect(row.status).toBe(RelationshipStatus.friend);
                expect(row.lastNotifiedAt?.getTime()).toBe(oldNotified.getTime());
                expect(row.acceptedAt).not.toBeNull();
            }
        }
    });

    it("2D: commitDirectoryProjectionPage batches multi-group TeamDirectoryGroupMember reconcile updates into 1 SQL UPDATE", async () => {
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
        const team = await db.team.create({ data: { name: `Dir P13 ${randomUUID()}` } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "WorkOS P13",
                enabled: true,
                firstEnabledAt: new Date(),
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1, kind: "workos_sso", organizationId: `org_${randomUUID()}`, connectionId: null },
                settings: { v: 1, kind: "workos_sso" },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "workos_directory",
                displayName: "P13 Directory",
                externalSourceKey: `workos-p13:${team.id}`,
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "dir_p13" },
                teamIdentityConnectionId: connection.id,
                state: "initializing",
                activeReconcileRunId: "run-2",
                activeReconcileStartedAt: new Date("2026-12-01T10:00:00Z"),
            },
        });

        const groupMembers: Array<{ externalGroupId: string; externalUserId: string }> = [];
        const seededGroups: Array<{
            directorySourceId: string;
            externalGroupId: string;
            externalDisplayName: string;
            state: "active";
            externalUpdatedAt: Date;
            lastSeenReconcileRunId: string;
        }> = [];
        const seededPeople: Array<{
            directorySourceId: string;
            teamId: string;
            externalUserId: string;
            displayName: string;
            state: "active";
            externalUpdatedAt: Date;
            lastSeenReconcileRunId: string;
        }> = [];
        const t1 = new Date("2026-12-01T09:00:00Z");
        for (let g = 0; g < 12; g += 1) {
            seededGroups.push({
                directorySourceId: source.id,
                externalGroupId: `grp-${g}`,
                externalDisplayName: `Group ${g}`,
                state: "active",
                externalUpdatedAt: t1,
                lastSeenReconcileRunId: "run-1",
            });
            for (let u = 0; u < 2; u += 1) {
                const externalUserId = `usr-${g}-${u}`;
                seededPeople.push({
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId,
                    displayName: `User ${g}-${u}`,
                    state: "active",
                    externalUpdatedAt: t1,
                    lastSeenReconcileRunId: "run-1",
                });
                groupMembers.push({ externalGroupId: `grp-${g}`, externalUserId });
            }
        }
        await db.teamDirectoryGroup.createMany({ data: seededGroups });
        await db.teamProvisionedIdentity.createMany({ data: seededPeople });
        await db.teamDirectoryGroupMember.createMany({
            data: groupMembers.map((m) => ({
                directorySourceId: source.id,
                externalGroupId: m.externalGroupId,
                externalUserId: m.externalUserId,
                lastSeenReconcileRunId: "run-1",
            })),
        });

        const captured = await captureSqlTelemetry(async () =>
            commitDirectoryProjectionPage({
                sourceId: source.id,
                reconcileRunId: "run-2",
                groupMembers,
            }),
        );

        expect(captured.result).toEqual({ applied: true });
        expect(countTableVerb(captured.summary!, "UPDATE", "TeamDirectoryGroupMember")).toBe(1);

        const updated = await db.teamDirectoryGroupMember.findMany({ where: { directorySourceId: source.id } });
        expect(updated).toHaveLength(24);
        expect(updated.every((row) => row.lastSeenReconcileRunId === "run-2")).toBe(true);
    });

    it("2E: eraseSessionAccessGrantsForAccountInTx batches creator-reassignment SessionShare UPDATEs across many owners", async () => {
        const erasedAdmin = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `Grant P13 ${randomUUID()}` } });
        const owners = await Promise.all(
            Array.from({ length: 10 }, () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })),
        );

        for (const owner of owners) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: `sess-${randomUUID()}`,
                    ownerMetadata: STORED_PLAIN_OWNER_METADATA_ENVELOPE,
                    metadata: STORED_SHARED_METADATA,
                    encryptionMode: "plain",
                },
            });
            await db.sessionGrant.createMany({
                data: [
                    {
                        sessionId: session.id,
                        principalKind: "team",
                        teamId: team.id,
                        effectiveAt: new Date(),
                        createdByAccountId: erasedAdmin.id,
                    },
                    {
                        sessionId: session.id,
                        principalKind: "account",
                        accountId: recipient.id,
                        createdByAccountId: erasedAdmin.id,
                    },
                ],
            });
        }

        const captured = await captureSqlTelemetry(async () =>
            inTx((tx) => eraseSessionAccessGrantsForAccountInTx(tx, { accountId: erasedAdmin.id })),
        );

        // 2 batched CASE UPDATEs (1 for non-account grants + 1 for authored direct grants) instead of 20 per-owner UPDATEs!
        expect(countTableVerb(captured.summary!, "UPDATE", "SessionShare")).toBeLessThanOrEqual(2);

        const remaining = await db.sessionGrant.findMany({
            include: { session: { select: { accountId: true } } },
        });
        expect(remaining).toHaveLength(20);
        for (const grant of remaining) {
            expect(grant.createdByAccountId).toBe(grant.session.accountId);
        }
    });

    it("3A: reorderSessionOrganizationInTx & relationshipSetBatch stay <= 950 SQL binds above legacy createMany limits", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });

        const orderEntries = Array.from({ length: 180 }, (_, idx) => ({
            itemKind: "folder" as const,
            itemKey: `folder-${idx}`,
            sortKey: String(idx).padStart(6, "0"),
        }));

        // Seed 180 folders so reorderSessionOrganizationInTx validates all 180 entries
        await db.sessionOrganizationFolder.createMany({
            data: orderEntries.map((e) => ({
                id: e.itemKey,
                accountId: account.id,
                folderKey: e.itemKey,
                folderHash: hashSessionOrganizationKey(e.itemKey),
                displayDbValue: JSON.stringify({ t: "plain", v: { name: e.itemKey } }),
            })),
        });

        resetObservedSql();
        const reordered = await inTx((tx) =>
            reorderSessionOrganizationInTx(tx, {
                accountId: account.id,
                request: {
                    scopeKind: "workspace",
                    scopeKey: "root",
                    entries: orderEntries,
                },
                authentication: createPresentUserSessionAccessAuthentication(),
            }),
        );
        expect("error" in reordered).toBe(false);
        if (!("error" in reordered)) expect(reordered.orderEntries).toHaveLength(180);
        expect(maxObservedBinds, `max binds SQL: ${maxObservedSql.slice(0, 120)}`).toBeLessThanOrEqual(950);

        const targetAccounts = await Promise.all(
            Array.from({ length: 160 }, () => db.account.create({ data: { publicKey: randomUUID() } })),
        );
        resetObservedSql();
        await inTx((tx) =>
            relationshipSetBatch(
                tx,
                targetAccounts.map((t) => ({
                    from: account.id,
                    to: t.id,
                    status: RelationshipStatus.requested,
                    exists: false,
                })),
            ),
        );
        expect(maxObservedBinds, `max binds SQL: ${maxObservedSql.slice(0, 120)}`).toBeLessThanOrEqual(950);
        expect(await db.userRelationship.count({ where: { fromUserId: account.id } })).toBe(160);
    });
});
