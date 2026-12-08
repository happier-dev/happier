import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    commitDirectoryProjectionPage,
    stageInitializingWorkosGroupMemberEventPage,
} from './directoryProjectionRepository';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Directory projection repository SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-dir-proj-cost-',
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
        await db.teamDirectoryGroupMember.deleteMany();
        await db.teamDirectoryGroup.deleteMany();
        await db.teamProvisionedIdentity.deleteMany();
        await db.teamDirectorySource.deleteMany();
        await db.teamIdentityConnection.deleteMany();
        await db.identityProviderInstance.deleteMany();
        await db.team.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches people, groups, and group-member writes on commitDirectoryProjectionPage and preserves stale-timestamp monotonicity', async () => {
        const team = await db.team.create({ data: { name: `Dir Cost ${randomUUID()}` } });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: 'workos_sso',
                displayName: 'WorkOS Cost',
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
                displayName: 'Cost Directory',
                externalSourceKey: `workos-cost:${team.id}`,
                bindingConfig: { v: 1, kind: 'workos_directory', workosDirectoryId: 'dir_cost' },
                teamIdentityConnectionId: connection.id,
                state: 'initializing',
                activeReconcileRunId: 'run-1',
                activeReconcileStartedAt: new Date('2026-10-01T10:00:00Z'),
            },
        });

        const t2 = new Date('2026-10-01T12:00:00Z');
        const t1 = new Date('2026-10-01T11:00:00Z');
        // Pre-seed 2 people and 1 group with newer externalUpdatedAt (t2) to verify stale observations (t1) do not overwrite them
        await db.teamProvisionedIdentity.createMany({
            data: [
                {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: 'user-0',
                    displayName: 'Newer User 0',
                    state: 'active',
                    externalUpdatedAt: t2,
                    lastSeenReconcileRunId: 'run-0',
                },
                {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: 'user-1',
                    displayName: 'Old User 1',
                    state: 'active',
                    externalUpdatedAt: t1,
                    lastSeenReconcileRunId: 'run-0',
                },
            ],
        });
        await db.teamDirectoryGroup.create({
            data: {
                directorySourceId: source.id,
                externalGroupId: 'group-0',
                externalDisplayName: 'Newer Group 0',
                state: 'active',
                externalUpdatedAt: t2,
                lastSeenReconcileRunId: 'run-0',
            },
        });

        const people = Array.from({ length: 12 }, (_, i) => ({
            externalUserId: `user-${i}`,
            email: `user${i}@example.com`,
            displayName: `Page User ${i}`,
            active: true,
            externalUpdatedAt: i === 0 ? t1 : t2,
        }));
        const groups = Array.from({ length: 4 }, (_, i) => ({
            externalGroupId: `group-${i}`,
            displayName: `Page Group ${i}`,
            externalUpdatedAt: i === 0 ? t1 : t2,
        }));
        const groupMembers = Array.from({ length: 20 }, (_, i) => ({
            externalGroupId: `group-${Math.floor(i / 5)}`,
            externalUserId: `user-${(i + Math.floor(i / 5) * 3) % 12}`,
        }));

        const { result, summary } = await captureSqlTelemetry(() =>
            commitDirectoryProjectionPage({
                sourceId: source.id,
                reconcileRunId: 'run-1',
                people,
                groups,
                groupMembers,
            }),
        );
        expect(result).toEqual({ applied: true });

        // Verify data fidelity & stale-timestamp monotonicity
        const savedPeople = await db.teamProvisionedIdentity.findMany({
            where: { directorySourceId: source.id },
            orderBy: { externalUserId: 'asc' },
        });
        expect(savedPeople).toHaveLength(12);
        const u0 = savedPeople.find((p) => p.externalUserId === 'user-0')!;
        expect(u0.displayName).toBe('Newer User 0'); // stale t1 did NOT overwrite t2
        expect(u0.lastSeenReconcileRunId).toBe('run-1'); // reconcile run marker updated
        const u1 = savedPeople.find((p) => p.externalUserId === 'user-1')!;
        expect(u1.displayName).toBe('Page User 1'); // newer t2 DID overwrite t1

        const savedGroups = await db.teamDirectoryGroup.findMany({
            where: { directorySourceId: source.id },
            orderBy: { externalGroupId: 'asc' },
        });
        expect(savedGroups).toHaveLength(4);
        const g0 = savedGroups.find((g) => g.externalGroupId === 'group-0')!;
        expect(g0.externalDisplayName).toBe('Newer Group 0');
        expect(g0.lastSeenReconcileRunId).toBe('run-1');

        const savedMembers = await db.teamDirectoryGroupMember.findMany({
            where: { directorySourceId: source.id },
        });
        expect(savedMembers).toHaveLength(20);
        expect(savedMembers.every((m) => m.lastSeenReconcileRunId === 'run-1')).toBe(true);

        const memberInserts = countTableVerb(summary!, 'INSERT', 'TeamDirectoryGroupMember');
        const memberSelects = countTableVerb(summary!, 'SELECT', 'TeamDirectoryGroupMember');
        const diag = `page sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} memIns=${memberInserts} memSel=${memberSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;

        // Group members batched (not 20 individual upserts = 40+ statements), and new people/groups batched via createMany!
        expect(memberInserts, diag).toBeLessThanOrEqual(2);
        expect(memberSelects, diag).toBeLessThanOrEqual(1);
        expect(summary!.sqlCount, diag).toBeLessThanOrEqual(30);

        // Also test stageInitializingWorkosGroupMemberEventPage with 15 members
        const eventPeople = Array.from({ length: 15 }, (_, i) => ({
            externalUserId: `evt-user-${i}`,
            email: `evt${i}@example.com`,
            displayName: `Event User ${i}`,
            active: true,
        }));
        await db.teamDirectorySource.update({
            where: { id: source.id },
            data: { eventRangeStart: new Date('2026-10-01T10:00:00Z'), eventCursor: null },
        });
        const { result: stageRes, summary: stageSummary } = await captureSqlTelemetry(() =>
            stageInitializingWorkosGroupMemberEventPage({
                sourceId: source.id,
                reconcileRunId: 'run-1',
                expectedPosition: { eventCursor: null, eventRangeStart: new Date('2026-10-01T10:00:00Z') },
                eventId: 'evt-1',
                attemptId: 'att-1',
                externalGroupId: 'group-1',
                people: eventPeople,
            }),
        );
        expect(stageRes).toEqual({ applied: true });
        const stageMemberInserts = countTableVerb(stageSummary!, 'INSERT', 'TeamDirectoryGroupMember');
        const stageDiag = `stage sql=${stageSummary!.sqlCount} orm=${stageSummary!.ormCount} memIns=${stageMemberInserts} fp=${JSON.stringify(stageSummary!.sqlFingerprints)}`;
        expect(stageMemberInserts, stageDiag).toBeLessThanOrEqual(2);
        expect(stageSummary!.sqlCount, stageDiag).toBeLessThanOrEqual(20);
    });
});
