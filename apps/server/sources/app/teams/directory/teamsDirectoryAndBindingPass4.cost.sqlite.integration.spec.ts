import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { applyTeamGroupContributionInTx } from '../groups/groupContributions';
import { removeExternalGroupBindingInTx } from '../memberships/externalFacts';
import { commitDirectoryProjectionPage } from './directoryProjectionRepository';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Teams directory sync & external binding Pass 4 SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-teams-dir-pass4-cost-',
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
            },
        });
        await db.homeGovernancePolicy.create({
            data: {
                id: 'home',
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ['workos_sso'],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.teamGroupMembershipExternalContribution.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamExternalGroupBinding.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.teamDirectoryGroupMember.deleteMany();
        await db.teamDirectoryGroup.deleteMany();
        await db.teamProvisionedIdentity.deleteMany();
        await db.teamDirectorySource.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches unchanged null-timestamp people & groups into single updateMany calls on directory re-sync while applying genuine field changes', async () => {
        const team = await db.team.create({ data: { name: `Dir Resync ${randomUUID()}` } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: 'workos_sso',
                displayName: 'WorkOS Resync',
                enabled: true,
                firstEnabledAt: new Date(),
                config: { v: 1, kind: 'workos_sso' },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1, kind: 'workos_sso', organizationId: `org_${randomUUID()}`, connectionId: null },
                settings: { v: 1, kind: 'workos_sso' },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: 'workos_directory',
                displayName: 'Resync Directory',
                externalSourceKey: `workos-resync:${team.id}`,
                bindingConfig: { v: 1, kind: 'workos_directory', workosDirectoryId: 'dir_resync' },
                teamIdentityConnectionId: connection.id,
                state: 'initializing',
                activeReconcileRunId: 'run-2',
                activeReconcileStartedAt: new Date('2026-10-01T10:00:00Z'),
            },
        });

        const PEOPLE_COUNT = 25;
        const GROUP_COUNT = 10;

        await db.teamProvisionedIdentity.createMany({
            data: Array.from({ length: PEOPLE_COUNT }, (_, i) => ({
                directorySourceId: source.id,
                teamId: team.id,
                externalUserId: `user-${i}`,
                externalSubjectId: `sub-${i}`,
                normalizedEmail: `user${i}@example.com`,
                displayName: `Person ${i}`,
                externalLogin: `login_${i}`,
                state: 'active',
                externalUpdatedAt: null,
                lastSeenReconcileRunId: 'run-1',
            })),
        });
        await db.teamDirectoryGroup.createMany({
            data: Array.from({ length: GROUP_COUNT }, (_, i) => ({
                directorySourceId: source.id,
                externalGroupId: `group-${i}`,
                externalDisplayName: `Group ${i}`,
                state: 'active',
                externalUpdatedAt: null,
                lastSeenReconcileRunId: 'run-1',
            })),
        });

        // Re-sync with 24 unchanged people + 1 changed displayName, and 9 unchanged groups + 1 renamed group (all null externalUpdatedAt)
        const people = Array.from({ length: PEOPLE_COUNT }, (_, i) => ({
            externalUserId: `user-${i}`,
            externalSubjectId: `sub-${i}`,
            email: `user${i}@example.com`,
            displayName: i === 0 ? 'Person 0 Renamed' : `Person ${i}`,
            login: `login_${i}`,
            active: true,
        }));
        const groups = Array.from({ length: GROUP_COUNT }, (_, i) => ({
            externalGroupId: `group-${i}`,
            displayName: i === 0 ? 'Group 0 Renamed' : `Group ${i}`,
        }));

        const { result, summary } = await captureSqlTelemetry(() =>
            commitDirectoryProjectionPage({
                sourceId: source.id,
                reconcileRunId: 'run-2',
                people,
                groups,
            }),
        );

        expect(result).toEqual({ applied: true });
        expect(summary).not.toBeNull();

        const peopleUpdates = countTableVerb(summary!, 'UPDATE', 'TeamProvisionedIdentity');
        const groupUpdates = countTableVerb(summary!, 'UPDATE', 'TeamDirectoryGroup');

        // 1 chunked updateMany for the 24 unchanged rows + 1 update for the 1 changed row = 2 (was 25 individual UPDATEs!)
        expect(peopleUpdates).toBeLessThanOrEqual(2);
        // 1 chunked updateMany for the 9 unchanged groups + 1 update for the 1 changed group = 2 (was 10 individual UPDATEs!)
        expect(groupUpdates).toBeLessThanOrEqual(2);

        const persistedPeople = await db.teamProvisionedIdentity.findMany({
            where: { directorySourceId: source.id },
            select: { externalUserId: true, displayName: true, lastSeenReconcileRunId: true },
        });
        expect(persistedPeople).toHaveLength(PEOPLE_COUNT);
        expect(persistedPeople.every((p) => p.lastSeenReconcileRunId === 'run-2')).toBe(true);
        expect(persistedPeople.find((p) => p.externalUserId === 'user-0')?.displayName).toBe('Person 0 Renamed');

        const persistedGroups = await db.teamDirectoryGroup.findMany({
            where: { directorySourceId: source.id },
            select: { externalGroupId: true, externalDisplayName: true, lastSeenReconcileRunId: true },
        });
        expect(persistedGroups).toHaveLength(GROUP_COUNT);
        expect(persistedGroups.every((g) => g.lastSeenReconcileRunId === 'run-2')).toBe(true);
        expect(persistedGroups.find((g) => g.externalGroupId === 'group-0')?.externalDisplayName).toBe('Group 0 Renamed');
    });

    it('batches external group binding removal across many members while preserving native and sibling-binding contributions', async () => {
        const team = await db.team.create({ data: { name: `Binding Batch ${randomUUID()}` } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: 'workos_sso',
                displayName: 'WorkOS Binding',
                enabled: true,
                firstEnabledAt: new Date(),
                config: { v: 1, kind: 'workos_sso' },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: { v: 1, kind: 'workos_sso', organizationId: `org_${randomUUID()}`, connectionId: null },
                settings: { v: 1, kind: 'workos_sso' },
            },
        });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: 'workos_directory',
                displayName: 'Binding Directory',
                externalSourceKey: `workos-binding:${team.id}`,
                bindingConfig: { v: 1, kind: 'workos_directory', workosDirectoryId: 'dir_binding' },
                teamIdentityConnectionId: connection.id,
            },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel('Engineering') },
        });
        const primaryBinding = await db.teamExternalGroupBinding.create({
            data: {
                teamId: team.id,
                teamGroupId: group.id,
                directorySourceId: source.id,
                externalGroupId: 'ext-eng-1',
                bindingMode: 'native_target',
            },
        });
        const siblingBinding = await db.teamExternalGroupBinding.create({
            data: {
                teamId: team.id,
                teamGroupId: group.id,
                directorySourceId: source.id,
                externalGroupId: 'ext-eng-2',
                bindingMode: 'native_target',
            },
        });

        const MEMBER_COUNT = 15;
        const memberships: { id: string; accountId: string }[] = [];
        for (let i = 0; i < MEMBER_COUNT; i += 1) {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            });
            const membership = await db.teamMembership.create({
                data: { teamId: team.id, accountId: account.id, role: 'member' },
            });
            memberships.push({ id: membership.id, accountId: account.id });
            await inTx(async (tx) => {
                await applyTeamGroupContributionInTx(tx, {
                    teamId: team.id,
                    teamGroupId: group.id,
                    teamMembershipId: membership.id,
                    contribution: { kind: 'external', externalGroupBindingId: primaryBinding.id },
                    desired: 'present',
                    historyAccess: 'from_membership',
                });
                // Member 0 also has a native contribution (must be retained)
                if (i === 0) {
                    await applyTeamGroupContributionInTx(tx, {
                        teamId: team.id,
                        teamGroupId: group.id,
                        teamMembershipId: membership.id,
                        contribution: { kind: 'native' },
                        desired: 'present',
                        historyAccess: 'from_membership',
                    });
                }
                // Member 1 also has a sibling external binding contribution (must be retained)
                if (i === 1) {
                    await applyTeamGroupContributionInTx(tx, {
                        teamId: team.id,
                        teamGroupId: group.id,
                        teamMembershipId: membership.id,
                        contribution: { kind: 'external', externalGroupBindingId: siblingBinding.id },
                        desired: 'present',
                        historyAccess: 'from_membership',
                    });
                }
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                removeExternalGroupBindingInTx(tx, {
                    teamId: team.id,
                    bindingId: primaryBinding.id,
                }),
            ),
        );

        expect(result.status).toBe('removed');
        if (result.status === 'removed') {
            expect(result.contributionsRemoved).toBe(MEMBER_COUNT);
            expect(result.affectedAccountIds).toHaveLength(MEMBER_COUNT);
        }
        expect(summary).not.toBeNull();

        const contribDeletes = countTableVerb(summary!, 'DELETE', 'TeamGroupMembershipExternalContribution');
        const groupMemberDeletes = countTableVerb(summary!, 'DELETE', 'TeamGroupMembership');
        const groupMemberSelects = countTableVerb(summary!, 'SELECT', 'TeamGroupMembership');

        // Batched removal: 1 contribution deleteMany, 1 empty-membership deleteMany, <= 2 membership selects (was 15 each + 15 full session/machine impact cycles!)
        expect(contribDeletes).toBeLessThanOrEqual(1);
        expect(groupMemberDeletes).toBeLessThanOrEqual(1);
        expect(groupMemberSelects).toBeLessThanOrEqual(2);
        expect(summary!.sqlCount).toBeLessThanOrEqual(140);

        // Verify exact set-union retention semantics: members 0 and 1 remain, members 2..14 removed
        const remaining = await db.teamGroupMembership.findMany({
            where: { teamGroupId: group.id },
            select: { teamMembershipId: true, nativeContribution: true },
        });
        expect(remaining.map((r) => r.teamMembershipId).sort()).toEqual(
            [memberships[0]!.id, memberships[1]!.id].sort(),
        );
        expect(remaining.find((r) => r.teamMembershipId === memberships[0]!.id)?.nativeContribution).toBe(true);
        expect(remaining.find((r) => r.teamMembershipId === memberships[1]!.id)?.nativeContribution).toBe(false);
    });
});
