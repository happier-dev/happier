import { expect, it } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { admitReviewRequestedReviewersInTx } from './reviewReviewerAdmission';

it('resolves reviewer membership as sets and persists one frozen eligibility batch', async () => {
    const reads: string[] = [];
    const writes: string[] = [];
    const requests: { id: string; principalKey: string }[] = [];
    const eligibility: { requestId: string; accountId: string }[] = [];
    const teams = [{ teamId: 'team-a', accountId: 'alice' }, { teamId: 'team-b', accountId: 'bob' }];
    const groups = [{ teamGroupId: 'group-a', teamMembership: { accountId: 'alice' } },
        { teamGroupId: 'group-b', teamMembership: { accountId: 'bob' } }];
    type Selection = string | { in: readonly string[] };
    const selected = (value: string, selection: Selection) => typeof selection === 'string' ? value === selection : selection.in.includes(value);
    // Replace only persistent IO; membership grouping and frozen eligibility are owned by the real admission function.
    const tx = {
        teamMembership: { findMany: async ({ where }: { where: { teamId: Selection } }) => {
            reads.push('teams'); return teams.filter(row => selected(row.teamId, where.teamId));
        } },
        teamGroupMembership: { findMany: async ({ where }: { where: { teamGroupId: Selection } }) => {
            reads.push('groups'); return groups.filter(row => selected(row.teamGroupId, where.teamGroupId));
        } },
        reviewRequestedReviewer: {
            create: async ({ data }: { data: { principalKey: string; eligibleAccounts: { create: { accountId: string }[] } } }) => {
                writes.push('request');
                const id = `request-${requests.length}`;
                requests.push({ id, principalKey: data.principalKey });
                eligibility.push(...data.eligibleAccounts.create.map(row => ({ ...row, requestId: id })));
            },
            createMany: async ({ data }: { data: { id: string; principalKey: string }[] }) => {
                writes.push('requests'); requests.push(...data); return { count: data.length };
            },
        },
        reviewRequestedReviewerAccount: { createMany: async ({ data }: { data: { requestId: string; accountId: string }[] }) => {
            writes.push('eligibility'); eligibility.push(...data); return { count: data.length };
        } },
    } as unknown as Tx;
    await admitReviewRequestedReviewersInTx(tx, { reviewId: 'review', roundOrdinal: 2, reviewers: [
        { principal: { kind: 'account', accountId: 'person' }, required: true },
        { principal: { kind: 'team', teamId: 'team-a' }, required: true },
        { principal: { kind: 'team', teamId: 'team-b' }, required: false },
        { principal: { kind: 'group', teamId: 'team-a', groupId: 'group-a' }, required: true },
        { principal: { kind: 'group', teamId: 'team-b', groupId: 'group-b' }, required: false },
    ] });
    expect(requests.map(row => ({ principalKey: row.principalKey,
        people: eligibility.filter(edge => edge.requestId === row.id).map(edge => edge.accountId) }))).toEqual([
        { principalKey: 'account:person', people: ['person'] },
        { principalKey: 'team:team-a', people: ['alice'] },
        { principalKey: 'team:team-b', people: ['bob'] },
        { principalKey: 'group:team-a:group-a', people: ['alice'] },
        { principalKey: 'group:team-b:group-b', people: ['bob'] },
    ]);
    expect(reads.sort()).toEqual(['groups', 'teams']);
    expect(writes.sort()).toEqual(['eligibility', 'requests']);
});
