import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { setExternalGroupBindingForActor } from "./externalGroupBindingAdministration";

describe("External group binding administration SQL cost contract (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35b-ext-group-binding-cost-",
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["workos_sso", "github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
    }, 180_000);

    afterEach(async () => {
        await db.teamGroupMembershipExternalContribution.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamExternalGroupBinding.deleteMany();
        await db.teamDirectoryGroupMember.deleteMany();
        await db.teamDirectoryGroup.deleteMany();
        await db.teamProvisionedIdentity.deleteMany();
        await db.teamDirectorySource.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    async function seedDirectoryGroupWithMembers(memberCount: number) {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const memberAccounts = Array.from({ length: memberCount }, (_, idx) => ({
            id: `dir-mbr-${String(idx).padStart(3, "0")}-${randomUUID().slice(0, 6)}`,
            publicKey: `pk-dir-${idx}-${randomUUID()}`,
        }));
        await db.account.createMany({ data: memberAccounts });

        const team = await db.team.create({
            data: { name: `Dir Cost ${randomUUID().slice(0, 6)}`, defaultSessionHistoryAccess: "from_membership" },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                ...memberAccounts.map((acc) => ({ teamId: team.id, accountId: acc.id, role: "member" as const })),
            ],
        });
        const targetGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Engineering") },
        });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "workos_sso",
                displayName: "WorkOS",
                enabled: true,
                config: { v: 1, kind: "workos_sso" },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1 },
                settings: { v: 1 },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "workos_directory",
                state: "active",
                displayName: "WorkOS Directory",
                externalSourceKey: `workos:${randomUUID()}`,
                bindingConfig: { v: 1, kind: "workos_directory", workosDirectoryId: `dir-${randomUUID().slice(0, 8)}` },
                teamIdentityConnectionId: connection.id,
            },
        });
        const externalGroupId = `ext-grp-${randomUUID().slice(0, 8)}`;
        await db.teamDirectoryGroup.create({
            data: {
                directorySourceId: source.id,
                externalGroupId,
                externalDisplayName: "Engineering",
                state: "active",
            },
        });
        await db.teamProvisionedIdentity.createMany({
            data: memberAccounts.map((acc, idx) => ({
                teamId: team.id,
                directorySourceId: source.id,
                externalUserId: `ext-user-${idx}`,
                state: "active" as const,
                boundAccountId: acc.id,
            })),
        });
        await db.teamDirectoryGroupMember.createMany({
            data: memberAccounts.map((_, idx) => ({
                directorySourceId: source.id,
                externalGroupId,
                externalUserId: `ext-user-${idx}`,
            })),
        });

        return { owner, team, targetGroup, source, externalGroupId, memberAccounts };
    }

    it("batches directory group member contributions to O(1) SQL across N=5 and N=30 members and preserves idempotency + horizon", async () => {
        const small = await seedDirectoryGroupWithMembers(5);
        const smallCaptured = await captureSqlTelemetry(() =>
            setExternalGroupBindingForActor({
                v: 1,
                teamId: small.team.id,
                actorAccountId: small.owner.id,
                authenticationAuthority: "present_user",
                owner: { kind: "directory_source", directorySourceId: small.source.id },
                externalGroupId: small.externalGroupId,
                target: { kind: "native_target", teamGroupId: small.targetGroup.id },
            }),
        );
        expect(smallCaptured.result.ok).toBe(true);

        const large = await seedDirectoryGroupWithMembers(30);
        // Pre-seed member 0 with an older native horizon to verify batching NEVER overwrites retained horizons.
        const member0Membership = await db.teamMembership.findUniqueOrThrow({
            where: { teamId_accountId: { teamId: large.team.id, accountId: large.memberAccounts[0]!.id } },
        });
        const retainedHorizon = new Date("2022-05-01T00:00:00.000Z");
        await db.teamGroupMembership.create({
            data: {
                teamId: large.team.id,
                teamGroupId: large.targetGroup.id,
                teamMembershipId: member0Membership.id,
                nativeContribution: true,
                sessionAccessStartsAt: retainedHorizon,
            },
        });

        const largeCaptured = await captureSqlTelemetry(() =>
            setExternalGroupBindingForActor({
                v: 1,
                teamId: large.team.id,
                actorAccountId: large.owner.id,
                authenticationAuthority: "present_user",
                owner: { kind: "directory_source", directorySourceId: large.source.id },
                externalGroupId: large.externalGroupId,
                target: { kind: "native_target", teamGroupId: large.targetGroup.id },
            }),
        );
        expect(largeCaptured.result.ok).toBe(true);

        // Verify all 30 group memberships and 30 external contributions exist.
        expect(await db.teamGroupMembership.count({ where: { teamGroupId: large.targetGroup.id } })).toBe(30);
        expect(await db.teamGroupMembershipExternalContribution.count({ where: { teamGroupId: large.targetGroup.id } })).toBe(30);

        // Verify retained horizon & nativeContribution on member 0 were preserved untouched.
        const member0Group = await db.teamGroupMembership.findUniqueOrThrow({
            where: {
                teamGroupId_teamMembershipId: {
                    teamGroupId: large.targetGroup.id,
                    teamMembershipId: member0Membership.id,
                },
            },
        });
        expect(member0Group.nativeContribution).toBe(true);
        expect(member0Group.sessionAccessStartsAt).toEqual(retainedHorizon);

        // Replay must be idempotent with 0 errors and same counts.
        const replay = await setExternalGroupBindingForActor({
            v: 1,
            teamId: large.team.id,
            actorAccountId: large.owner.id,
            authenticationAuthority: "present_user",
            owner: { kind: "directory_source", directorySourceId: large.source.id },
            externalGroupId: large.externalGroupId,
            target: { kind: "native_target", teamGroupId: large.targetGroup.id },
        });
        expect(replay.ok).toBe(true);
        expect(await db.teamGroupMembership.count({ where: { teamGroupId: large.targetGroup.id } })).toBe(30);
        expect(await db.teamGroupMembershipExternalContribution.count({ where: { teamGroupId: large.targetGroup.id } })).toBe(30);

        // O(1) SQL scaling: N=30 must scale flat vs N=5 (baseline emitted ~10 SQL per member = ~300+ SQL for N=30!).
        expect(largeCaptured.summary!.sqlCount).toBeLessThanOrEqual(smallCaptured.summary!.sqlCount + 6);
        expect(largeCaptured.summary!.sqlCount).toBeLessThanOrEqual(90);
    });
});
