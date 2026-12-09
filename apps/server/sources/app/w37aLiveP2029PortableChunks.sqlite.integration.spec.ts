import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { getArtifactTeamResourceStoredKindsV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";

import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "@/app/plugins/availability/claimableMaterializations";
import { resolveCurrentPluginDeclarationsTx, currentPluginDeclarationKeyV1 } from "@/app/plugins/availability/currentDeclaration";
import { readCollectionRecipientCensusInTx } from "@/app/plugins/data/collections/sharingAccessService";
import { fetchLinkedProvidersForAccounts } from "@/app/auth/providers/linkedProviders";
import { countTeamSharedArtifactsInTx, resolveTeamArtifactQueryInTx } from "@/app/artifacts/artifactTeamResourceQuery";
import { kvBulkGet } from "@/app/kv/kvBulkGet";
import { computeAccountActivityBadgeCountsInTx } from "@/app/activity/accountActivityBadge";
import { backgroundDeliveryAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type ObservedSql = Readonly<{ query: string; bindCount: number }>;

async function withObservedSqliteClient<T>(run: (
    client: Awaited<ReturnType<typeof createDbMaintenanceClient>>,
    observed: ObservedSql[],
) => Promise<T>): Promise<T> {
    const observed: ObservedSql[] = [];
    const client = await createDbMaintenanceClient("sqlite", undefined, {
        log: [{ emit: "event", level: "query" }],
    });
    onDbClientQuery(client, (event) => {
        if (!/^\s*SELECT\b/i.test(event.query)) return;
        let bindCount = 0;
        try {
            const parsed = JSON.parse(event.params);
            if (Array.isArray(parsed)) bindCount = parsed.length;
        } catch {
            bindCount = (event.query.match(/\?/g) ?? []).length;
        }
        observed.push({ query: event.query, bindCount });
    });
    await client.$connect();
    try {
        return await run(client, observed);
    } finally {
        await client.$disconnect();
    }
}

function makeValidManifest(pluginId: string, version: string) {
    return PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version,
        displayName: `Plugin ${pluginId}`,
        engines: { happier: ">=0.3.0" },
        runtime: { apiVersion: 1 },
        contributes: {},
    });
}

describe("W37-A Live P2029 Database Crash & Portable Chunks Regression Suite (real SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w37a-p2029-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none",
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            },
        });
    }, 180_000);

    beforeEach(() => {
        harness.resetEnv();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. reserves Prisma implicit LIMIT/OFFSET headroom below SQLite 999 ceiling in portableQueryChunks", () => {
        const single = portableQueryMaxChunkSize({ bindingsPerValue: 1 });
        const pairWithFiveFixed = portableQueryMaxChunkSize({ bindingsPerValue: 2, fixedBindings: 5 });
        expect(single).toBeLessThanOrEqual(950);
        // Even with +2 implicit Prisma LIMIT/OFFSET binds, total stays strictly under 999.
        expect(single + 2).toBeLessThan(999);
        expect(pairWithFiveFixed * 2 + 5 + 2).toBeLessThan(999);
        const chunks = portableQueryChunks({
            values: Array.from({ length: 1_050 }, (_, i) => `v-${i}`),
            bindingsPerValue: 1,
            fixedBindings: 4,
        });
        expect(chunks.length).toBeGreaterThanOrEqual(2);
        expect(chunks.flat()).toHaveLength(1_050);
    });

    it("2. resolves 500 claimable plugin machine materializations without P2029 or giant OR clauses and preserves exact tuple filtering", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const serverIdentityId = `srv_w37a_${randomUUID().slice(0, 8)}`;
        const count = 500;
        const digest = `sha256:${"a".repeat(64)}`;
        const pluginId = "com.example.w37a.claimable";
        const otherPluginId = "com.example.w37a.excluded";
        const version = "1.0.0";
        const manifest = makeValidManifest(pluginId, version);
        const otherManifest = makeValidManifest(otherPluginId, version);

        await db.accountPluginRelease.createMany({
            data: [
                {
                    accountId: account.id,
                    pluginId,
                    version,
                    archiveDigestSha256: digest,
                    normalizedManifest: manifest,
                    collectionContracts: [],
                    uiSlots: [],
                },
                {
                    accountId: account.id,
                    pluginId: otherPluginId,
                    version,
                    archiveDigestSha256: digest,
                    normalizedManifest: otherManifest,
                    collectionContracts: [],
                    uiSlots: [],
                },
            ],
        });

        const machineRows = Array.from({ length: count + 1 }, (_, i) => ({
            id: `w37a-mach-${String(i).padStart(4, "0")}`,
            accountId: account.id,
            installationId: `inst-${String(i).padStart(4, "0")}`,
            metadata: "{}",
            pluginMaterializationRevision: 1n,
        }));
        await db.machine.createMany({ data: machineRows });

        const now = new Date();
        const matRows = [
            ...machineRows.slice(0, count).map((m, i) => ({
                accountId: account.id,
                serverIdentityId,
                machineId: m.id,
                materializationId: `mat-${i}`,
                pluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            })),
            // Extra materialization for an unrequested plugin on machine 0: must NOT leak when pluginId is scoped.
            {
                accountId: account.id,
                serverIdentityId,
                machineId: machineRows[0]!.id,
                materializationId: "mat-excluded",
                pluginId: otherPluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            },
            // Materialization on machine[count], which we will request with a stale installationId.
            {
                accountId: account.id,
                serverIdentityId,
                machineId: machineRows[count]!.id,
                materializationId: "mat-stale-inst",
                pluginId,
                version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: digest,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: now,
            },
        ];
        await db.pluginMachineMaterialization.createMany({ data: matRows });

        const targets = [
            ...machineRows.slice(0, count).map((m) => ({
                machineId: m.id,
                machineInstallationId: m.installationId,
                pluginId,
            })),
            {
                machineId: machineRows[count]!.id,
                machineInstallationId: "inst-stale-mismatch",
                pluginId,
            },
        ];

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const result = await client.$transaction((tx) =>
                resolveCurrentClaimablePluginMachineMaterializationsTx({
                    tx,
                    accountId: account.id,
                    serverIdentityId,
                    targets,
                }),
            );
            const wallMs = performance.now() - started;

            expect(result).toHaveLength(count);
            expect(result.every((r) => r.pluginId === pluginId)).toBe(true);
            expect(result.some((r) => r.machineId === machineRows[count]!.id)).toBe(false);
            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            const giantOrQueries = observed.filter((o) => (o.query.match(/\bOR\b/g) ?? []).length >= 5);
            console.info("W37A_CLAIMABLE_500", JSON.stringify({ sql: observed.length, maxBinds, giantOrs: giantOrQueries.length, wallMs: Number(wallMs.toFixed(2)) }));
            expect(maxBinds).toBeLessThanOrEqual(999);
            expect(giantOrQueries).toHaveLength(0);

            // Also verify mixed wildcard (pluginId undefined) + scoped target semantics.
            const mixed = await client.$transaction((tx) =>
                resolveCurrentClaimablePluginMachineMaterializationsTx({
                    tx,
                    accountId: account.id,
                    serverIdentityId,
                    targets: [
                        { machineId: machineRows[0]!.id, machineInstallationId: machineRows[0]!.installationId },
                        { machineId: machineRows[1]!.id, machineInstallationId: machineRows[1]!.installationId, pluginId },
                    ],
                }),
            );
            expect(mixed.map((m) => `${m.machineId}:${m.pluginId}`).sort()).toEqual([
                `${machineRows[0]!.id}:${pluginId}`,
                `${machineRows[0]!.id}:${otherPluginId}`,
                `${machineRows[1]!.id}:${pluginId}`,
            ]);
        });
    });

    it("3. resolves 500 current plugin declarations without 498-branch OR CPU burn and filters exact (pluginId, version) pairs", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const count = 500;
        const digest = `sha256:${"b".repeat(64)}`;

        const intents = Array.from({ length: count }, (_, i) => ({
            accountId: account.id,
            pluginId: `com.example.w37a.decl-${String(i).padStart(4, "0")}`,
            desiredVersion: `1.${i}.0`,
            enabled: true,
            writableCollections: [],
        }));
        await db.accountPluginIntent.createMany({ data: intents });

        const releases = [
            ...intents.map((intent) => ({
                accountId: account.id,
                pluginId: intent.pluginId,
                version: intent.desiredVersion,
                archiveDigestSha256: digest,
                normalizedManifest: makeValidManifest(intent.pluginId, intent.desiredVersion),
                collectionContracts: [],
                uiSlots: [],
            })),
            // Decoy cross-product release: plugin 0 also has plugin 1 version in history; must not confuse resolution.
            {
                accountId: account.id,
                pluginId: intents[0]!.pluginId,
                version: intents[1]!.desiredVersion,
                archiveDigestSha256: `sha256:${"c".repeat(64)}`,
                normalizedManifest: makeValidManifest(intents[0]!.pluginId, intents[1]!.desiredVersion),
                collectionContracts: [],
                uiSlots: [],
            },
        ];
        await db.accountPluginRelease.createMany({ data: releases });

        const refs = [
            ...intents.map((intent) => ({ pluginId: intent.pluginId, version: intent.desiredVersion })),
            // Mismatched version request for plugin 0 must NOT resolve even though decoy release exists.
            { pluginId: intents[0]!.pluginId, version: intents[1]!.desiredVersion },
        ];

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const resolved = await client.$transaction((tx) =>
                resolveCurrentPluginDeclarationsTx({ tx, accountId: account.id, refs }),
            );
            const wallMs = performance.now() - started;

            expect(resolved.size).toBe(count);
            expect(resolved.has(currentPluginDeclarationKeyV1(intents[0]!.pluginId, intents[0]!.desiredVersion))).toBe(true);
            expect(resolved.has(currentPluginDeclarationKeyV1(intents[0]!.pluginId, intents[1]!.desiredVersion))).toBe(false);
            expect(resolved.has(currentPluginDeclarationKeyV1(intents[count - 1]!.pluginId, intents[count - 1]!.desiredVersion))).toBe(true);

            const releaseQueries = observed.filter((o) => /AccountPluginRelease/i.test(o.query));
            const maxOrCount = Math.max(0, ...releaseQueries.map((o) => (o.query.match(/\bOR\b/g) ?? []).length));
            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            console.info("W37A_DECLARATIONS_500", JSON.stringify({ sql: observed.length, releaseSql: releaseQueries.length, maxOrCount, maxBinds, wallMs: Number(wallMs.toFixed(2)) }));
            expect(maxOrCount).toBe(0);
            expect(maxBinds).toBeLessThanOrEqual(999);
        });
    });

    it("4. reads plugin collection recipient census for 1,051-member team audience without P2029 and preserves ascending id order", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const memberIds = Array.from({ length: 1_050 }, (_, i) => `w37a-coll-m-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({ data: memberIds.map((id) => ({ id, encryptionMode: "plain" })) });
        const team = await db.team.create({ data: { name: "W37A Large Collection Team" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                ...memberIds.map((accountId) => ({ teamId: team.id, accountId, role: "member" as const })),
            ],
        });
        const contract = await db.pluginCollectionContract.create({
            data: {
                pluginId: "com.example.w37a.coll",
                collectionId: "items",
                schemaVersion: 1,
                contractDigest: "A".repeat(43),
                normalizedSchema: { type: "object", properties: {} },
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
        });
        const row = await db.pluginCollectionRow.create({
            data: {
                accountId: owner.id,
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                rowId: "row-1",
                schemaVersion: 1,
                revision: 1,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: { t: "plain", v: { hello: "world" } },
            },
        });
        await db.pluginCollectionGrant.create({
            data: {
                rowDbId: row.id,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const census = await client.$transaction((tx) =>
                readCollectionRecipientCensusInTx(tx, {
                    actorAccountId: owner.id,
                    ownerAccountId: owner.id,
                    pluginId: contract.pluginId,
                    collectionId: contract.collectionId,
                    rowId: row.rowId,
                }),
            );
            const wallMs = performance.now() - started;

            expect(census.recipients).toHaveLength(1_051);
            const returnedIds = census.recipients.map((r) => r.recipientAccountId);
            const expectedSorted = [owner.id, ...memberIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
            expect(returnedIds).toEqual(expectedSorted);
            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            console.info("W37A_COLLECTION_CENSUS_1051", JSON.stringify({ sql: observed.length, maxBinds, wallMs: Number(wallMs.toFixed(2)) }));
            expect(maxBinds).toBeLessThanOrEqual(999);
        });
    });

    it("5. fetches linked providers for 1,050 accounts without P2029 and preserves ascending provider order across chunks", async () => {
        const accountIds = Array.from({ length: 1_050 }, (_, i) => `w37a-lp-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({ data: accountIds.map((id) => ({ id, encryptionMode: "plain" })) });

        const boundaryIndices = [0, 500, 949, 950, 1_049];
        await db.accountIdentity.createMany({
            data: boundaryIndices.flatMap((idx) => [
                {
                    accountId: accountIds[idx]!,
                    provider: "google",
                    providerUserId: `g-${idx}-${randomUUID().slice(0, 6)}`,
                    providerLogin: `google-${idx}`,
                    showOnProfile: true,
                },
                {
                    accountId: accountIds[idx]!,
                    provider: "github",
                    providerUserId: `gh-${idx}-${randomUUID().slice(0, 6)}`,
                    providerLogin: `github-${idx}`,
                    showOnProfile: true,
                },
            ]),
        });

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const map = await client.$transaction((tx) =>
                fetchLinkedProvidersForAccounts({ tx, accountIds }),
            );
            const wallMs = performance.now() - started;

            expect(map.size).toBe(1_050);
            for (const idx of boundaryIndices) {
                const providers = map.get(accountIds[idx]!);
                expect(providers?.map((p) => p.id)).toEqual(["github", "google"]);
            }
            expect(map.get(accountIds[1]!)).toEqual([]);
            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            console.info("W37A_LINKED_PROVIDERS_1050", JSON.stringify({ sql: observed.length, maxBinds, wallMs: Number(wallMs.toFixed(2)) }));
            expect(maxBinds).toBeLessThanOrEqual(999);
        });
    });

    it("6. resolves and paginates 1,050 team-shared artifacts without P2029 and matches countTeamSharedArtifactsInTx exactly", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const admin = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W37A Large Artifact Team" } });
        const otherTeam = await db.team.create({ data: { name: "W37A Other Artifact Team" } });
        const memberMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                { teamId: team.id, accountId: admin.id, role: "admin" },
                { teamId: otherTeam.id, accountId: member.id, role: "member" },
            ],
        });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("W37A Group") } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: memberMembership.id, nativeContribution: true },
        });

        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const base = {
            accountId: owner.id,
            header: bytes({ title: "Doc" }),
            body: bytes("Body"),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            headerVersion: 1,
            bodyVersion: 1,
        };
        const kinds = getArtifactTeamResourceStoredKindsV1();
        const baseTime = 1_700_000_000_000;
        const teamArtifacts = Array.from({ length: 1_050 }, (_, i) => ({
            ...base,
            id: `w37a-art-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`,
            kind: kinds.prompts[0]!,
            updatedAt: new Date(baseTime + i * 1_000),
        }));
        const groupOnly = { ...base, id: `w37a-art-group-only-${randomUUID().slice(0, 6)}`, kind: "v1:other:custom.v1", updatedAt: new Date(baseTime + 2_000_000) };
        const groupWithDirectAdmin = { ...base, id: `w37a-art-group-admin-${randomUUID().slice(0, 6)}`, kind: "v1:other:custom.v1", updatedAt: new Date(baseTime + 3_000_000) };
        const otherTeamArt = { ...base, id: `w37a-art-other-${randomUUID().slice(0, 6)}`, kind: kinds.prompts[0]!, updatedAt: new Date(baseTime + 4_000_000) };

        for (const chunk of portableQueryChunks({ values: [...teamArtifacts, groupOnly, groupWithDirectAdmin, otherTeamArt], bindingsPerValue: 8 })) {
            await db.artifact.createMany({ data: [...chunk] });
        }
        const grants = [
            ...teamArtifacts.map((a) => ({
                artifactId: a.id,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "view" as const,
                createdByAccountId: owner.id,
            })),
            { artifactId: groupOnly.id, principalKind: "group", teamGroupId: group.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectAdmin.id, principalKind: "group", teamGroupId: group.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: groupWithDirectAdmin.id, principalKind: "account", accountId: admin.id, accessLevel: "view" as const, createdByAccountId: owner.id },
            { artifactId: otherTeamArt.id, principalKind: "team", teamId: otherTeam.id, accessLevel: "view" as const, createdByAccountId: owner.id },
        ];
        for (const chunk of portableQueryChunks({ values: grants, bindingsPerValue: 6 })) {
            await db.artifactGrant.createMany({ data: [...chunk] });
        }

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const memberResult = await client.$transaction(async (tx) => {
                const resolved = await resolveTeamArtifactQueryInTx(tx, {
                    actorAccountId: member.id,
                    sharedWithTeamId: team.id,
                    fixedBindings: 2,
                });
                expect(resolved.ok).toBe(true);
                if (!resolved.ok) throw new Error(resolved.error);
                const armPages = await Promise.all(resolved.received.map((where) =>
                    tx.artifact.findMany({
                        where,
                        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
                        take: 20,
                        select: { id: true, updatedAt: true },
                    }),
                ));
                const page = armPages
                    .flat()
                    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id))
                    .slice(0, 20);
                const total = (await Promise.all(resolved.received.map((where) => tx.artifact.count({ where })))).reduce((a, b) => a + b, 0);
                const counted = await countTeamSharedArtifactsInTx(tx, {
                    actorAccountId: member.id,
                    sharedWithTeamId: team.id,
                });
                return { resolved, page, total, counted };
            });
            const wallMs = performance.now() - started;

            expect(memberResult.page).toHaveLength(20);
            expect(memberResult.page[0]!.id).toBe(groupWithDirectAdmin.id);
            expect(memberResult.page[1]!.id).toBe(groupOnly.id);
            expect(memberResult.page[2]!.id).toBe(teamArtifacts[1_049]!.id);
            expect(memberResult.total).toBe(1_052);
            expect(memberResult.counted).toEqual({
                ok: true,
                counts: { projectDocuments: 0, prompts: 1_050, workflows: 0, reviews: 0, otherArtifacts: 2 },
            });

            // Admin must see 1,051 (excludes groupOnly, includes groupWithDirectAdmin); outsider must see 0.
            const adminTotal = await client.$transaction(async (tx) => {
                const resolved = await resolveTeamArtifactQueryInTx(tx, { actorAccountId: admin.id, sharedWithTeamId: team.id, fixedBindings: 2 });
                if (!resolved.ok) throw new Error(resolved.error);
                return (await Promise.all(resolved.received.map((where) => tx.artifact.count({ where })))).reduce((a, b) => a + b, 0);
            });
            expect(adminTotal).toBe(1_051);

            const outsiderTotal = await client.$transaction(async (tx) => {
                const resolved = await resolveTeamArtifactQueryInTx(tx, { actorAccountId: outsider.id, sharedWithTeamId: team.id, fixedBindings: 2 });
                if (!resolved.ok) throw new Error(resolved.error);
                return (await Promise.all(resolved.received.map((where) => tx.artifact.count({ where })))).reduce((a, b) => a + b, 0);
            });
            expect(outsiderTotal).toBe(0);

            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            console.info("W37A_TEAM_ARTIFACTS_1050", JSON.stringify({ sql: observed.length, maxBinds, wallMs: Number(wallMs.toFixed(2)) }));
            expect(maxBinds).toBeLessThanOrEqual(999);
        });
    });

    it("7. executes kvBulkGet for 1,050 keys without P2029 and omits tombstoned/missing keys", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const keys = Array.from({ length: 1_050 }, (_, i) => `w37a-kv-key-${String(i).padStart(4, "0")}`);
        const rows = keys.map((key, i) => ({
            accountId: account.id,
            key,
            value: i === 500 ? null : Buffer.from(`val-${i}`, "utf8"),
            version: i + 1,
        }));
        for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 5 })) {
            await db.userKVStore.createMany({ data: [...chunk] });
        }

        const started = performance.now();
        const result = await kvBulkGet({ uid: account.id }, [...keys, "w37a-kv-missing"]);
        const wallMs = performance.now() - started;

        expect(result.values).toHaveLength(1_049);
        const byKey = new Map(result.values.map((v) => [v.key, v]));
        expect(byKey.has(keys[500]!)).toBe(false);
        expect(byKey.has("w37a-kv-missing")).toBe(false);
        expect(privacyKit.decodeBase64(byKey.get(keys[0]!)!.value)).toEqual(new Uint8Array(Buffer.from("val-0", "utf8")));
        expect(byKey.get(keys[0]!)!.version).toBe(1);
        expect(privacyKit.decodeBase64(byKey.get(keys[1_049]!)!.value)).toEqual(new Uint8Array(Buffer.from("val-1049", "utf8")));
        expect(byKey.get(keys[1_049]!)!.version).toBe(1_050);
        console.info("W37A_KV_BULK_GET_1050", JSON.stringify({ returned: result.values.length, wallMs: Number(wallMs.toFixed(2)) }));
    });

    it("8. chunks Account lookup in computeAccountActivityBadgeCountsInTx for 1,050 accounts with exact badge counts and <=999 binds", async () => {
        const activeIds = Array.from({ length: 1_050 }, (_, i) => `w37a-badge-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({ data: activeIds.map((id) => ({ id, encryptionMode: "plain" })) });
        const inactive = await db.account.create({ data: { encryptionMode: "plain", status: "disabled" } });

        // Give unread attention to first and last accounts across the chunk boundary.
        for (const accountId of [activeIds[0]!, activeIds[1_049]!]) {
            const session = await db.session.create({
                data: { accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", seq: 4, pendingBlockedCount: 1 },
            });
            await db.accountSessionReadState.create({
                data: { sessionId: session.id, accountId, lastViewedSessionSeq: 0 },
            });
        }

        await withObservedSqliteClient(async (client, observed) => {
            const started = performance.now();
            const counts = await client.$transaction((tx) =>
                computeAccountActivityBadgeCountsInTx(
                    tx,
                    [...activeIds, inactive.id],
                    backgroundDeliveryAuthentication(),
                ),
            );
            const wallMs = performance.now() - started;

            expect(counts.size).toBe(1_051);
            expect(counts.get(activeIds[0]!)).toBe(1);
            expect(counts.get(activeIds[1_049]!)).toBe(1);
            expect(counts.get(activeIds[500]!)).toBe(0);
            expect(counts.get(inactive.id)).toBe(0);

            const accountSelects = observed.filter((o) => /FROM\s+(?:["`]\w+["`]\.)?["`]?Account["`]?\b/i.test(o.query));
            const maxBinds = Math.max(0, ...observed.map((o) => o.bindCount));
            console.info("W37A_ACTIVITY_BADGE_1050", JSON.stringify({ sql: observed.length, accountSql: accountSelects.length, maxBinds, wallMs: Number(wallMs.toFixed(2)) }));
            expect(accountSelects.length).toBeGreaterThanOrEqual(2);
            expect(accountSelects.every((o) => o.bindCount <= 955)).toBe(true);
            expect(maxBinds).toBeLessThanOrEqual(955);
        });
    });
});
