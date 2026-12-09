import { describe, expect, it } from 'vitest';
import type { ProjectSourceGrantV1, ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { Tx } from '@/storage/inTx';
import { admitProjectSourcePrincipalSelectionInTx } from './projectSourcePrincipalAccess';

function createCountingPrincipalTx(params: Readonly<{
    activeAccountIds: ReadonlySet<string>;
    memberships: readonly Readonly<{ teamId: string; accountId: string; role: 'member' | 'admin' | 'owner' }>[];
    groupMemberships: readonly Readonly<{
        teamId: string;
        teamGroupId: string;
        accountId: string;
        archived?: boolean;
    }>[];
}>) {
    const counts = {
        teamMembershipQueries: 0,
        teamGroupMembershipQueries: 0,
        accountQueries: 0,
    };

    const matchesIn = (value: string, filter: unknown): boolean => {
        if (filter === undefined) return true;
        if (typeof filter === 'string') return value === filter;
        if (filter && typeof filter === 'object' && 'in' in filter && Array.isArray((filter as { in: unknown }).in)) {
            return (filter as { in: readonly string[] }).in.includes(value);
        }
        return false;
    };

    const tx = {
        team: {
            count: async () => 0,
        },
        teamGroup: {
            findMany: async () => [],
        },
        account: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
                counts.accountQueries += 1;
                return where.id.in
                    .filter((id) => params.activeAccountIds.has(id))
                    .map((id) => ({ id }));
            },
        },
        teamMembership: {
            findMany: async ({ where }: { where: { teamId?: unknown; accountId?: unknown } }) => {
                counts.teamMembershipQueries += 1;
                return params.memberships.filter((row) =>
                    matchesIn(row.teamId, where.teamId) && matchesIn(row.accountId, where.accountId),
                );
            },
        },
        teamGroupMembership: {
            findMany: async ({ where }: {
                where: {
                    teamMembership?: { teamId?: unknown; accountId?: unknown };
                    group?: { teamId?: unknown };
                };
            }) => {
                counts.teamGroupMembershipQueries += 1;
                return params.groupMemberships
                    .filter((row) =>
                        matchesIn(row.teamId, where.teamMembership?.teamId)
                        && matchesIn(row.accountId, where.teamMembership?.accountId)
                        && matchesIn(row.teamId, where.group?.teamId),
                    )
                    .map((row) => ({
                        nativeContribution: true,
                        sessionAccessStartsAt: null,
                        group: { id: row.teamGroupId, teamId: row.teamId, archivedAt: row.archived ? new Date() : null },
                        teamMembership: {
                            id: `tm-${row.teamId}-${row.accountId}`,
                            accountId: row.accountId,
                            status: 'active',
                            account: { status: 'active' },
                            team: { archivedAt: null },
                        },
                    }));
            },
        },
    } as unknown as Tx;

    return { tx, counts };
}

describe('admitProjectSourcePrincipalSelectionInTx cost contract', () => {
    it('batches team membership and group membership reads across 10 teams into O(1) queries instead of 2T', async () => {
        const teamCount = 10;
        const owner: ProjectSourceOwnerV1 = { kind: 'account', accountId: 'owner-1' };
        const audience: ProjectSourceGrantV1[] = Array.from({ length: teamCount }, (_, i) => ({
            principal: { kind: 'group', teamId: `team-${i}`, groupId: `group-${i}` },
            level: 'view',
        }));

        const { tx, counts } = createCountingPrincipalTx({
            activeAccountIds: new Set(['acct-a', 'acct-b']),
            memberships: [
                { teamId: 'team-3', accountId: 'acct-a', role: 'member' },
                { teamId: 'team-8', accountId: 'acct-b', role: 'member' },
            ],
            groupMemberships: [
                { teamId: 'team-3', teamGroupId: 'group-3', accountId: 'acct-a' },
                { teamId: 'team-8', teamGroupId: 'group-8', accountId: 'acct-b' },
            ],
        });

        const admitted = await admitProjectSourcePrincipalSelectionInTx(tx, {
            owner,
            audience,
            accountIds: ['acct-a', 'acct-b'],
            teamIds: [],
            groups: [],
        });

        expect(admitted).toBe(true);
        // Old implementation executes 10 teamMembership + 10 teamGroupMembership queries (= 20).
        expect(counts.teamMembershipQueries).toBe(1);
        expect(counts.teamGroupMembershipQueries).toBe(1);
    });

    it('still refuses an account whose group membership belongs to a different group or archived group', async () => {
        const owner: ProjectSourceOwnerV1 = { kind: 'account', accountId: 'owner-1' };
        const audience: ProjectSourceGrantV1[] = [
            { principal: { kind: 'group', teamId: 'team-1', groupId: 'group-allowed' }, level: 'view' },
            { principal: { kind: 'group', teamId: 'team-2', groupId: 'group-2' }, level: 'view' },
        ];

        const { tx, counts } = createCountingPrincipalTx({
            activeAccountIds: new Set(['acct-outsider']),
            memberships: [{ teamId: 'team-1', accountId: 'acct-outsider', role: 'member' }],
            groupMemberships: [
                { teamId: 'team-1', teamGroupId: 'group-other', accountId: 'acct-outsider' },
                { teamId: 'team-1', teamGroupId: 'group-allowed', accountId: 'acct-outsider', archived: true },
            ],
        });

        const admitted = await admitProjectSourcePrincipalSelectionInTx(tx, {
            owner,
            audience,
            accountIds: ['acct-outsider'],
            teamIds: [],
            groups: [],
        });

        expect(admitted).toBe(false);
        expect(counts.teamMembershipQueries).toBe(1);
        expect(counts.teamGroupMembershipQueries).toBe(1);
    });
});
