import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

import { applyTeamGroupContributionsBatchInTx } from "./groupContributions";
import { withdrawIneligibleDirectoryGroupContributionsInTx } from "../memberships/externalFacts";
import { prepareIdentityConnectionGroupRefresh } from "../memberships/identityConnectionGroupRefresh";
import { withTeamSessionAccessEffectsInTx } from "../memberships/sessionAccessEffects";

type RecordedRequest = Readonly<{
    model?: string;
    action: string;
}>;

function countRequests(
    requests: readonly RecordedRequest[],
    model: string,
    action?: string,
): number {
    return requests.filter(
        (request) => request.model === model && (action === undefined || request.action === action),
    ).length;
}

describe("Team Group contribution batching & broker withdrawal real SQLite cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-team-group-batch-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    async function createBaseFixture(label: string) {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: `${label}-${randomUUID().slice(0, 8)}`, paidSeats: 10 },
            select: { id: true },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });
        const memberMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: member.id, role: "member", status: "active" },
            select: { id: true },
        });
        const provider = await db.identityProviderInstance.create({
            data: { ownerTeamId: team.id, kind: "workos_sso", displayName: `${label} Provider`, config: { v: 1 } },
            select: { id: true },
        });
        const connection = await db.teamIdentityConnection.create({
            data: { teamId: team.id, providerInstanceId: provider.id, externalReference: { v: 1 }, settings: { v: 1 } },
            select: { id: true },
        });
        const directorySource = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "workos_directory",
                displayName: `${label} Directory`,
                externalSourceKey: `workos:${team.id}:${randomUUID()}`,
                bindingConfig: { v: 1, kind: "workos_directory" },
                teamIdentityConnectionId: connection.id,
            },
            select: { id: true },
        });
        return { owner, member, team, memberMembership, connection, directorySource };
    }

    async function createBrokerResource(teamId: string, custodianAccountId: string, label: string) {
        return db.teamCredentialResource.create({
            data: {
                teamId,
                custodianAccountId,
                displayName: storedPlainPrivateLabel(label),
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: `conn-${randomUUID()}`,
                    connectionSecurityFingerprint: `fp-${randomUUID()}`,
                    credentialSlotId: "apiKey",
                }),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                enabled: true,
                revision: 1,
            },
            select: { id: true },
        });
    }

    it("batches broker job revision withdrawal across all removed Groups inside applyTeamGroupContributionsBatchInTx", async () => {
        const { owner, member, team, memberMembership, connection } = await createBaseFixture("BrokerBatch");

        const removedGroups: { id: string }[] = [];
        const removedBindings: { id: string }[] = [];
        for (let i = 0; i < 6; i++) {
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Removed Group ${i}`) },
                select: { id: true },
            });
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    teamId: team.id,
                    teamGroupId: group.id,
                    teamIdentityConnectionId: connection.id,
                    externalGroupId: `ext-removed-${i}`,
                    bindingMode: "native_target",
                },
                select: { id: true },
            });
            await db.teamGroupMembership.create({
                data: {
                    teamId: team.id,
                    teamGroupId: group.id,
                    teamMembershipId: memberMembership.id,
                    nativeContribution: false,
                },
            });
            await db.teamGroupMembershipExternalContribution.create({
                data: {
                    teamGroupId: group.id,
                    teamMembershipId: memberMembership.id,
                    externalGroupBindingId: binding.id,
                },
            });
            removedGroups.push(group);
            removedBindings.push(binding);
        }

        // Retained Group also has nativeContribution: true, so removing its external contribution keeps membership intact.
        const retainedGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Retained Native Group") },
            select: { id: true },
        });
        const retainedBinding = await db.teamExternalGroupBinding.create({
            data: {
                teamId: team.id,
                teamGroupId: retainedGroup.id,
                teamIdentityConnectionId: connection.id,
                externalGroupId: "ext-retained",
                bindingMode: "native_target",
            },
            select: { id: true },
        });
        await db.teamGroupMembership.create({
            data: {
                teamId: team.id,
                teamGroupId: retainedGroup.id,
                teamMembershipId: memberMembership.id,
                nativeContribution: true,
            },
        });
        await db.teamGroupMembershipExternalContribution.create({
            data: {
                teamGroupId: retainedGroup.id,
                teamMembershipId: memberMembership.id,
                externalGroupBindingId: retainedBinding.id,
            },
        });

        // One shared resource granted to removedGroups[0] and removedGroups[1], plus one resource each for removedGroups[2..5], plus one for retainedGroup.
        const sharedResource = await createBrokerResource(team.id, owner.id, "Shared Broker Resource");
        await db.teamCredentialGroupGrant.createMany({
            data: [
                { resourceId: sharedResource.id, teamGroupId: removedGroups[0]!.id, deliveryMode: "brokered" },
                { resourceId: sharedResource.id, teamGroupId: removedGroups[1]!.id, deliveryMode: "brokered" },
            ],
        });
        const perGroupResources = [];
        for (let i = 2; i < removedGroups.length; i++) {
            const resource = await createBrokerResource(team.id, owner.id, `Group ${i} Resource`);
            await db.teamCredentialGroupGrant.create({
                data: { resourceId: resource.id, teamGroupId: removedGroups[i]!.id, deliveryMode: "brokered" },
            });
            perGroupResources.push(resource);
        }
        const retainedResource = await createBrokerResource(team.id, owner.id, "Retained Group Resource");
        await db.teamCredentialGroupGrant.create({
            data: { resourceId: retainedResource.id, teamGroupId: retainedGroup.id, deliveryMode: "brokered" },
        });

        const allGroupIds = [...removedGroups.map((g) => g.id), retainedGroup.id];
        const requests: RecordedRequest[] = [];

        const results = await inTx(async (tx) =>
            withTeamSessionAccessEffectsInTx(tx, {
                teamId: team.id,
                accountIds: [member.id],
                change: { kind: "teamGroupMembership", teamId: team.id, teamGroupIds: allGroupIds },
            }, async (sessionAccessImpacts) => {
                const stop = observeSqliteRequests({
                    before: (request) => {
                        requests.push({ model: request.model, action: request.action });
                    },
                });
                try {
                    return await applyTeamGroupContributionsBatchInTx(tx, {
                        teamId: team.id,
                        items: [
                            ...removedGroups.map((group, idx) => ({
                                teamGroupId: group.id,
                                teamMembershipId: memberMembership.id,
                                accountId: member.id,
                                contribution: {
                                    kind: "external" as const,
                                    externalGroupBindingId: removedBindings[idx]!.id,
                                },
                                desired: "absent" as const,
                            })),
                            {
                                teamGroupId: retainedGroup.id,
                                teamMembershipId: memberMembership.id,
                                accountId: member.id,
                                contribution: {
                                    kind: "external" as const,
                                    externalGroupBindingId: retainedBinding.id,
                                },
                                desired: "absent" as const,
                            },
                        ],
                        historyAccess: "from_membership",
                        sessionAccessImpacts,
                    });
                } finally {
                    stop();
                }
            }),
        );

        // O(1) batched broker withdrawal (1 grant read + 1 resource revision update) instead of 2 * N queries.
        expect(countRequests(requests, "TeamCredentialGroupGrant", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamCredentialResource", "updateMany")).toBe(1);

        // Exact persisted outcomes & deduplicated broker revision state.
        expect(results.slice(0, 6).every((entry) => entry.outcome === "removed" && !entry.membershipRetained)).toBe(true);
        expect(results[6]).toEqual({ outcome: "contribution_removed", membershipRetained: true });

        expect(await db.teamGroupMembershipExternalContribution.count({
            where: { teamMembershipId: memberMembership.id },
        })).toBe(0);
        const remainingMemberships = await db.teamGroupMembership.findMany({
            where: { teamMembershipId: memberMembership.id },
            select: { teamGroupId: true, nativeContribution: true },
        });
        expect(remainingMemberships).toEqual([{ teamGroupId: retainedGroup.id, nativeContribution: true }]);

        const refreshedShared = await db.teamCredentialResource.findUniqueOrThrow({
            where: { id: sharedResource.id },
            select: { revision: true },
        });
        expect(refreshedShared.revision).toBe(2);
        for (const resource of perGroupResources) {
            const refreshed = await db.teamCredentialResource.findUniqueOrThrow({
                where: { id: resource.id },
                select: { revision: true },
            });
            expect(refreshed.revision).toBe(2);
        }
        const refreshedRetained = await db.teamCredentialResource.findUniqueOrThrow({
            where: { id: retainedResource.id },
            select: { revision: true },
        });
        expect(refreshedRetained.revision).toBe(1);
    });

    it("batches external group contribution refresh on identity-connection sign-in, withdraws broker jobs once, and publishes Team change once", async () => {
        const { owner, member, team, memberMembership, connection } = await createBaseFixture("SignInRefresh");

        const groups = [];
        const bindings = [];
        for (let i = 0; i < 6; i++) {
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`SignIn Group ${i}`) },
                select: { id: true },
            });
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    teamId: team.id,
                    teamGroupId: group.id,
                    teamIdentityConnectionId: connection.id,
                    externalGroupId: `signin-ext-${i}`,
                    bindingMode: "native_target",
                },
                select: { id: true, externalGroupId: true },
            });
            groups.push(group);
            bindings.push(binding);
        }

        // Pre-seed groups[4] and groups[5] as currently joined with brokered credential grants; sign-in removes both and adds groups[0..3].
        const removedResources = [];
        for (const idx of [4, 5]) {
            await db.teamGroupMembership.create({
                data: {
                    teamId: team.id,
                    teamGroupId: groups[idx]!.id,
                    teamMembershipId: memberMembership.id,
                    nativeContribution: false,
                },
            });
            await db.teamGroupMembershipExternalContribution.create({
                data: {
                    teamGroupId: groups[idx]!.id,
                    teamMembershipId: memberMembership.id,
                    externalGroupBindingId: bindings[idx]!.id,
                },
            });
            const resource = await createBrokerResource(team.id, owner.id, `SignIn Removed Cred ${idx}`);
            await db.teamCredentialGroupGrant.create({
                data: { resourceId: resource.id, teamGroupId: groups[idx]!.id, deliveryMode: "brokered" },
            });
            removedResources.push(resource);
        }

        const prepared = await prepareIdentityConnectionGroupRefresh({
            accountId: member.id,
            teamId: team.id,
            connectionId: connection.id,
            observeActiveExternalGroupIds: async () => new Set(["signin-ext-0", "signin-ext-1", "signin-ext-2", "signin-ext-3"]),
        });
        expect(prepared).not.toBeNull();

        const requests: RecordedRequest[] = [];
        await inTx(async (tx) => {
            await prepared!.acquireAdmissionInTx(tx, { intent: "exclusive" });
            const stop = observeSqliteRequests({
                before: (request) => {
                    requests.push({ model: request.model, action: request.action });
                },
            });
            try {
                await prepared!.applyInTx(tx);
            } finally {
                stop();
            }
        });

        // Batch sign-in refresh uses O(1) queries and 1 Team change publication instead of O(N) per-binding queries & publications.
        expect(countRequests(requests, "TeamExternalGroupBinding", "findUnique")).toBe(0);
        expect(countRequests(requests, "TeamExternalGroupBinding", "findMany")).toBe(2);
        expect(countRequests(requests, "TeamMembership", "findUnique")).toBe(1);
        expect(countRequests(requests, "TeamGroupMembership", "findUnique")).toBe(0);
        expect(countRequests(requests, "TeamGroupMembership", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamGroupMembership", "createMany")).toBe(1);
        expect(countRequests(requests, "TeamGroupMembership", "deleteMany")).toBe(1);
        expect(countRequests(requests, "TeamCredentialGroupGrant", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamCredentialResource", "updateMany")).toBe(1);
        // 1 publishTeamChangedInTx call executes 2 DiscussionGrant reads (team + group) instead of 2 * N = 12.
        expect(countRequests(requests, "DiscussionGrant", "findMany")).toBe(2);

        // Verify persisted group memberships, external contributions, broker revisions, and Team AccountChange rows.
        const persistedMemberships = await db.teamGroupMembership.findMany({
            where: { teamMembershipId: memberMembership.id },
            select: { teamGroupId: true, nativeContribution: true },
        });
        expect(persistedMemberships.map((row) => row.teamGroupId).sort()).toEqual(
            groups.slice(0, 4).map((g) => g.id).sort(),
        );
        expect(persistedMemberships.every((row) => row.nativeContribution === false)).toBe(true);

        const persistedContribs = await db.teamGroupMembershipExternalContribution.findMany({
            where: { teamMembershipId: memberMembership.id },
            select: { externalGroupBindingId: true },
        });
        expect(persistedContribs.map((row) => row.externalGroupBindingId).sort()).toEqual(
            bindings.slice(0, 4).map((b) => b.id).sort(),
        );

        for (const resource of removedResources) {
            const refreshed = await db.teamCredentialResource.findUniqueOrThrow({
                where: { id: resource.id },
                select: { revision: true },
            });
            expect(refreshed.revision).toBe(2);
        }

        const teamChanges = await db.accountChange.findMany({
            where: {
                kind: "account",
                entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
                accountId: { in: [owner.id, member.id] },
            },
            select: { accountId: true },
        });
        expect(teamChanges.map((row) => row.accountId).sort()).toEqual([owner.id, member.id].sort());
    });

    it("short-circuits identity-connection group refresh when the connection has zero group bindings", async () => {
        const { owner, member, team, memberMembership, connection } = await createBaseFixture("ZeroBindings");

        const prepared = await prepareIdentityConnectionGroupRefresh({
            accountId: member.id,
            teamId: team.id,
            connectionId: connection.id,
            observeActiveExternalGroupIds: async () => new Set<string>(),
        });
        expect(prepared).not.toBeNull();

        const requests: RecordedRequest[] = [];
        await inTx(async (tx) => {
            await prepared!.acquireAdmissionInTx(tx, { intent: "exclusive" });
            const stop = observeSqliteRequests({
                before: (request) => {
                    requests.push({ model: request.model, action: request.action });
                },
            });
            try {
                await prepared!.applyInTx(tx);
            } finally {
                stop();
            }
        });

        // Only the single readBindings check executes; membership, group, and session-effect queries are completely skipped.
        expect(countRequests(requests, "TeamExternalGroupBinding", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamMembership")).toBe(0);
        expect(countRequests(requests, "TeamGroupMembership")).toBe(0);
        expect(requests.length).toBe(1);

        expect(await db.teamGroupMembership.count({ where: { teamMembershipId: memberMembership.id } })).toBe(0);
        expect(await db.accountChange.count({
            where: {
                kind: "account",
                entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
                accountId: { in: [owner.id, member.id] },
            },
        })).toBe(0);
    });

    it("batches ineligible directory group contribution withdrawals in withdrawIneligibleDirectoryGroupContributionsInTx instead of N sequential removals", async () => {
        const { owner, member, team, memberMembership, directorySource } = await createBaseFixture("DirWithdraw");

        // Suspended identity released from Team-lifetime ownership (teamMembershipId: null) is ineligible to contribute Groups.
        await db.teamProvisionedIdentity.create({
            data: {
                source: { connect: { id: directorySource.id } },
                boundAccount: { connect: { id: member.id } },
                externalUserId: `dir-user-${randomUUID()}`,
                state: "suspended",
            },
        });

        const dirGroups = [];
        const dirResources = [];
        for (let i = 0; i < 6; i++) {
            const isRetainedNative = i === 5;
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Dir Group ${i}`) },
                select: { id: true },
            });
            const binding = await db.teamExternalGroupBinding.create({
                data: {
                    teamId: team.id,
                    teamGroupId: group.id,
                    directorySourceId: directorySource.id,
                    externalGroupId: `dir-ext-${i}`,
                    bindingMode: "native_target",
                },
                select: { id: true },
            });
            await db.teamGroupMembership.create({
                data: {
                    teamId: team.id,
                    teamGroupId: group.id,
                    teamMembershipId: memberMembership.id,
                    nativeContribution: isRetainedNative,
                },
            });
            await db.teamGroupMembershipExternalContribution.create({
                data: {
                    teamGroupId: group.id,
                    teamMembershipId: memberMembership.id,
                    externalGroupBindingId: binding.id,
                },
            });
            const resource = await createBrokerResource(team.id, owner.id, `Dir Cred ${i}`);
            await db.teamCredentialGroupGrant.create({
                data: { resourceId: resource.id, teamGroupId: group.id, deliveryMode: "brokered" },
            });
            dirGroups.push(group);
            dirResources.push(resource);
        }

        const requests: RecordedRequest[] = [];
        await inTx(async (tx) =>
            withTeamSessionAccessEffectsInTx(tx, {
                teamId: team.id,
                accountIds: [member.id],
                change: { kind: "teamMembership", teamId: team.id },
            }, async (sessionAccessImpacts) => {
                const stop = observeSqliteRequests({
                    before: (request) => {
                        requests.push({ model: request.model, action: request.action });
                    },
                });
                try {
                    await withdrawIneligibleDirectoryGroupContributionsInTx(tx, {
                        teamId: team.id,
                        teamMembershipId: memberMembership.id,
                        accountId: member.id,
                        directorySourceId: directorySource.id,
                        releasedIdentityState: "suspended",
                        sessionAccessImpacts,
                    });
                } finally {
                    stop();
                }
            }),
        );

        // O(1) batched withdrawal carrying accountId instead of N per-contribution lookups, deletes, and broker withdrawals.
        expect(countRequests(requests, "TeamMembership", "findUnique")).toBe(0);
        expect(countRequests(requests, "TeamMembership", "findMany")).toBe(0);
        expect(countRequests(requests, "TeamGroupMembership", "findUnique")).toBe(0);
        expect(countRequests(requests, "TeamGroupMembership", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamGroupMembership", "deleteMany")).toBe(1);
        expect(countRequests(requests, "TeamGroupMembershipExternalContribution", "deleteMany")).toBe(1);
        expect(countRequests(requests, "TeamCredentialGroupGrant", "findMany")).toBe(1);
        expect(countRequests(requests, "TeamCredentialResource", "updateMany")).toBe(1);

        // Verify persisted state: all 6 directory contributions gone, 5 external-only memberships deleted, 1 native membership retained.
        expect(await db.teamGroupMembershipExternalContribution.count({
            where: { teamMembershipId: memberMembership.id },
        })).toBe(0);
        const remaining = await db.teamGroupMembership.findMany({
            where: { teamMembershipId: memberMembership.id },
            select: { teamGroupId: true, nativeContribution: true },
        });
        expect(remaining).toEqual([{ teamGroupId: dirGroups[5]!.id, nativeContribution: true }]);

        for (let i = 0; i < 5; i++) {
            const refreshed = await db.teamCredentialResource.findUniqueOrThrow({
                where: { id: dirResources[i]!.id },
                select: { revision: true },
            });
            expect(refreshed.revision).toBe(2);
        }
        const retainedResource = await db.teamCredentialResource.findUniqueOrThrow({
            where: { id: dirResources[5]!.id },
            select: { revision: true },
        });
        expect(retainedResource.revision).toBe(1);
    });
});
