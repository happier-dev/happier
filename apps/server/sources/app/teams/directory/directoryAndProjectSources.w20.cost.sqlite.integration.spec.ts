import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { applyReadyDirectorySourceFactsForAccountInTx } from "./directoryProjectionRepository";
import {
    listDirectorySourceSetupOptionsForActor,
    preflightDirectorySourceRemovalForActor,
} from "./directorySourceAdministration";
import { readProjectSourceContentReferencesInTx } from "@/app/projects/sources/projectSourceContentReferences";
import { readProjectSourceOwnerContinuityFailureInTx } from "@/app/projects/sources/projectSourceOwnerContinuity";
import { createProjectSourceInTx } from "@/app/projects/sources/projectSourceService";

type CapturedRequest = Readonly<{
    model?: string;
    action: string;
    transactionId?: string;
}>;

async function measureSqliteRequests<T>(
    run: () => Promise<T>,
    options?: Readonly<{ excludeModels?: ReadonlySet<string> }>,
): Promise<{
    result: T;
    requests: CapturedRequest[];
    maxConcurrentTxOps: number;
}> {
    const requests: CapturedRequest[] = [];
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const exclude = options?.excludeModels;
    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({
                model: req.model,
                action: req.action,
                transactionId: req.transactionId,
            });
            if (req.transactionId !== undefined && (!exclude || !req.model || !exclude.has(req.model))) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined && (!exclude || !req.model || !exclude.has(req.model))) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const result = await run();
        return { result, requests, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

describe("Wave-20 directory projection & project sources SQL cost and tx serialization (SQLite)", () => {
    let harness: LightSqliteHarness;
    const serverId = `srv_${"w".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w20-dir-proj-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: serverId,
            },
        });
        await db.homeGovernancePolicy.upsert({
            where: { id: "home" },
            update: {
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso", "github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
            create: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso", "github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.teamGroupMembershipExternalContribution.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamExternalGroupBinding.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamDirectoryGroupMember.deleteMany(),
            () => db.teamDirectoryGroup.deleteMany(),
            () => db.teamProvisionedIdentity.deleteMany(),
            () => db.teamDirectorySource.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("batches loadBindingMemberSetsInTx across B bindings in O(1) sequential SQL on applyReadyDirectorySourceFactsForAccountInTx", async () => {
        const seedSource = async (bindingCount: number) => {
            const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } });
            const managed = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } });
            const team = await db.team.create({ data: { name: `Dir Batch ${bindingCount} ${randomUUID()}` } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
            const provider = await db.identityProviderInstance.create({
                data: {
                    ownerTeamId: team.id,
                    kind: "workos_sso",
                    displayName: "WorkOS Batch",
                    enabled: true,
                    firstEnabledAt: new Date("2026-09-01T00:00:00.000Z"),
                    config: { v: 1, kind: "workos_sso" },
                },
            });
            const connection = await db.teamIdentityConnection.create({
                data: {
                    teamId: team.id,
                    providerInstanceId: provider.id,
                    externalReference: { v: 1 },
                    settings: { v: 1 },
                },
            });
            const source = await db.teamDirectorySource.create({
                data: {
                    teamId: team.id,
                    kind: "workos_directory",
                    state: "active",
                    displayName: `Dir ${bindingCount}`,
                    externalSourceKey: `workos:${randomUUID()}`,
                    bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: `dir_${bindingCount}` },
                    teamIdentityConnectionId: connection.id,
                    lastAttemptAt: new Date("2026-09-06T10:00:00.000Z"),
                    lastSuccessAt: new Date("2026-09-06T10:00:00.000Z"),
                    lastFullReconcileAt: new Date("2026-09-06T10:00:00.000Z"),
                },
            });
            const person = await db.teamProvisionedIdentity.create({
                data: {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: `person_${bindingCount}`,
                    normalizedEmail: `managed-${bindingCount}@example.test`,
                    displayName: "Managed Person",
                    state: "active",
                    boundAccountId: managed.id,
                },
            });

            const expectedMemberGroupIds: string[] = [];
            for (let i = 0; i < bindingCount; i += 1) {
                const extGroupId = `ext_group_${bindingCount}_${i}`;
                await db.teamDirectoryGroup.create({
                    data: {
                        directorySourceId: source.id,
                        externalGroupId: extGroupId,
                        externalDisplayName: `Group ${i}`,
                        state: "active",
                    },
                });
                const teamGroup = await db.teamGroup.create({
                    data: {
                        teamId: team.id,
                        name: storedPlainPrivateLabel(`Group ${i}`),
                    },
                });
                await db.teamExternalGroupBinding.create({
                    data: {
                        teamId: team.id,
                        teamGroupId: teamGroup.id,
                        directorySourceId: source.id,
                        externalGroupId: extGroupId,
                        bindingMode: "native_target",
                    },
                });
                // Even-indexed groups include `managed`; odd-indexed groups do not.
                if (i % 2 === 0) {
                    expectedMemberGroupIds.push(teamGroup.id);
                    await db.teamDirectoryGroupMember.create({
                        data: {
                            directorySourceId: source.id,
                            externalGroupId: extGroupId,
                            externalUserId: person.externalUserId,
                        },
                    });
                }
            }
            return { team, source, managed, expectedMemberGroupIds };
        };

        const smallFixture = await seedSource(4);
        const small = await measureSqliteRequests(() => inTx(async (tx) => (
            applyReadyDirectorySourceFactsForAccountInTx(tx, {
                sourceId: smallFixture.source.id,
                teamId: smallFixture.team.id,
                accountId: smallFixture.managed.id,
            })
        )));
        expect(small.result.applied).toBe(true);
        expect(small.maxConcurrentTxOps).toBe(1);

        const smallGroups = await db.teamGroupMembership.findMany({
            where: { teamMembership: { teamId: smallFixture.team.id, accountId: smallFixture.managed.id } },
            select: { teamGroupId: true },
        });
        expect(smallGroups.map(g => g.teamGroupId).sort()).toEqual(smallFixture.expectedMemberGroupIds.sort());

        const largeFixture = await seedSource(10);
        const large = await measureSqliteRequests(() => inTx(async (tx) => (
            applyReadyDirectorySourceFactsForAccountInTx(tx, {
                sourceId: largeFixture.source.id,
                teamId: largeFixture.team.id,
                accountId: largeFixture.managed.id,
            })
        )));
        expect(large.result.applied).toBe(true);
        expect(large.maxConcurrentTxOps).toBe(1);

        const largeGroups = await db.teamGroupMembership.findMany({
            where: { teamMembership: { teamId: largeFixture.team.id, accountId: largeFixture.managed.id } },
            select: { teamGroupId: true },
        });
        expect(largeGroups.map(g => g.teamGroupId).sort()).toEqual(largeFixture.expectedMemberGroupIds.sort());

        const countBindingMemberReads = (reqs: CapturedRequest[]) => reqs.filter(
            (r) => (r.model === "TeamDirectoryGroupMember" || r.model === "TeamGroupMembershipExternalContribution")
                && r.action === "findMany",
        ).length;
        // RED executes 2 * B queries (8 -> 20, delta = +12); GREEN runs O(1) batched queries regardless of B (delta = 0).
        expect(countBindingMemberReads(large.requests) - countBindingMemberReads(small.requests)).toBe(0);
    });

    it("deduplicates HomeSettings/HomeGovernancePolicy reads in listDirectorySourceSetupOptionsForActor and serializes preflight removal counts", async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `Dir Admin ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "WorkOS Admin",
                enabled: false,
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: { v: 1 },
                settings: { v: 1 },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "workos_directory",
                state: "active",
                displayName: "Admin Dir",
                externalSourceKey: `workos:${randomUUID()}`,
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: "dir_admin" },
                teamIdentityConnectionId: connection.id,
                lastAttemptAt: new Date("2026-09-06T10:00:00.000Z"),
                lastSuccessAt: new Date("2026-09-06T10:00:00.000Z"),
                lastFullReconcileAt: new Date("2026-09-06T10:00:00.000Z"),
            },
        });

        const dirtyActorContextModels = new Set(["Team", "TeamMembership", "TeamIdentityPolicy"]);
        const setup = await measureSqliteRequests(() => listDirectorySourceSetupOptionsForActor({
            v: 1,
            teamId: team.id,
            actorAccountId: owner.id,
            env: { ...process.env, HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        }), { excludeModels: dirtyActorContextModels });
        expect(setup.result.ok).toBe(true);
        expect(setup.maxConcurrentTxOps).toBe(1);
        const govReads = setup.requests.filter((r) => r.model === "HomeGovernancePolicy").length;
        const settingsReads = setup.requests.filter((r) => r.model === "HomeSettings").length;
        // RED fires 3 HomeGovernancePolicy + 2 HomeSettings reads (concurrently); GREEN fires <= 1 each.
        expect(govReads).toBeLessThanOrEqual(1);
        expect(settingsReads).toBeLessThanOrEqual(1);

        const preflight = await measureSqliteRequests(() => preflightDirectorySourceRemovalForActor({
            teamId: team.id,
            sourceId: source.id,
            actorAccountId: owner.id,
        }), { excludeModels: dirtyActorContextModels });
        expect(preflight.result.ok).toBe(true);
        // RED fires 7 concurrent tx.*.count queries; GREEN runs strictly sequentially (maxConcurrentTxOps === 1).
        expect(preflight.maxConcurrentTxOps).toBe(1);
    });

    it("serializes interactive tx queries in readProjectSourceOwnerContinuityFailureInTx and readProjectSourceContentReferencesInTx, skipping reference scans on empty sources", async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: `Proj Continuity ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });

        const created = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: "Empty Source",
            audience: [],
        }));
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(`Failed to create source: ${created.error}`);

        // Empty source: readProjectSourceOwnerContinuityFailureInTx must return no failure with maxConcurrentTxOps === 1
        // and 0 DeploymentTargetLink / Deployment / DeploymentDomain reference queries.
        const continuity = await measureSqliteRequests(() => inTx(async (tx) => readProjectSourceOwnerContinuityFailureInTx(tx, owner.id, {
            source: created.source,
            owner: { kind: "team", teamId: team.id },
        })));
        expect(continuity.result).toBeNull();
        expect(continuity.maxConcurrentTxOps).toBe(1);
        const refTableQueries = continuity.requests.filter(
            (r) => r.model === "DeploymentTargetLink" || r.model === "Deployment" || r.model === "DeploymentDomain",
        ).length;
        expect(refTableQueries).toBe(0);

        // Direct readProjectSourceContentReferencesInTx must run strictly sequentially (5 -> 1 concurrent ops).
        const refs = await measureSqliteRequests(() => inTx(async (tx) => readProjectSourceContentReferencesInTx(tx, {
            sourceIds: [created.source.id],
        })));
        expect(refs.result).toEqual([]);
        expect(refs.maxConcurrentTxOps).toBe(1);
    });
});
