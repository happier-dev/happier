import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, standardCleanup, teamGroupFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { TEAM_MEMBER_ADD_ACTION_ID_V1, TEAM_MEMBER_REMOVE_ACTION_ID_V1, TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { Modal } from '@/modal';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const MEMBER_GROUPS_LIST_PATH = '/v1/teams/members/groups/list';
const MEMBER_ADD_PATH = '/v1/teams/members/add';

async function operations() {
    return await import('./teamMemberOperations');
}

async function scopeAndAddress(serverId: string) {
    const { createServerAccountScope } = await import('@/sync/domains/scope/serverAccountScope');
    const { createTeamAddress } = await import('@/sync/domains/teams/teamAddress');
    return {
        scope: createServerAccountScope(serverId, 'account-ada')!,
        address: createTeamAddress(serverId, 'team-1')!,
    };
}

async function addHome(): Promise<string> {
    return await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
    });
}

beforeEach(async () => {
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('teamMemberOperations', () => {
    it.each([
        {
            id: TEAM_MEMBER_ADD_ACTION_ID_V1,
            path: MEMBER_ADD_PATH,
            input: { v: 1, teamId: 'team-1', accountId: 'account-grace', role: 'member', historyAccess: 'from_membership' },
            result: { outcome: 'seat_pending', requestId: 'seat-request-1' },
        },
        {
            id: TEAM_MEMBER_REMOVE_ACTION_ID_V1,
            path: '/v1/teams/members/remove',
            input: { v: 1, teamId: 'team-1', membershipId: 'membership-1' },
            result: { status: 'removed', membershipId: 'membership-1' },
        },
        {
            id: TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1,
            path: '/v1/teams/seats/requests/decide',
            input: { v: 1, teamId: 'team-1', requestId: 'seat-request-1', decision: 'approve' },
            result: { requestId: 'seat-request-1', status: 'confirmed' },
        },
    ] as const)('requires approval for an agent to run $id', async ({ id, path, input, result }) => {
        const serverId = await addHome();
        const { scope } = await scopeAndAddress(serverId);
        harness.answer(serverId, path, { body: result });
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const { classifyHomeActionOutcome } = await import('@/sync/ops/home/homeActionOutcome');

        const execute = scopedHomeActionExecutor(scope);
        const outcome = classifyHomeActionOutcome(await execute(id, input, { surface: 'agent', authority: 'account_automation' }), id);
        expect(outcome).toMatchObject({ kind: 'approval_pending' });
        expect(harness.requestsFor(path)).toHaveLength(0);
        if (outcome.kind !== 'approval_pending') throw new Error('Expected the Team membership approval');

        await expect(decideApprovalAsInbox(serverId, outcome.artifactId, 'approve')).resolves.toMatchObject({
            ok: true, result: { status: 'executed' },
        });
        expect(harness.requestsFor(path).map(request => request.input)).toEqual([input]);
    });

    it.each(['add', 'role', 'remove', 'leave'] as const)(
        'settles an acknowledged %s while the Team revalidation is pending',
        async (operation) => {
            const serverId = await addHome();
            const { scope, address } = await scopeAndAddress(serverId);
            const snapshots = await import('@/sync/store/teams/teamsSnapshots');
            const { resolveTeamViewState } = await import('@/components/settings/teams/teamViewState');
            snapshots.applyTeamProjection({ scope, address, team: teamSummaryFixture(), observedAt: 1 });
            const refresh = createDeferred<void>();
            harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
                actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
                    'teams.members.remove': ['ui'], 'teams.members.leave': ['ui'],
                } }),
            } }, version: 1 } });
            harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture(), respondAfter: refresh.promise });
            harness.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null }, respondAfter: refresh.promise });
            harness.answer(serverId, MEMBER_ADD_PATH, { body: teamMembershipFixture() });
            harness.answer(serverId, '/v1/teams/members/role/set', { body: teamMembershipFixture({ role: 'admin' }) });
            harness.answer(serverId, '/v1/teams/members/remove', { body: { status: 'removed', membershipId: 'membership-1' } });
            harness.answer(serverId, '/v1/teams/members/leave', { body: { status: 'removed', membershipId: 'membership-1' } });
            const owner = await operations();
            let continued = false;
            // Removing someone can't be undone, so the press is confirmed in place whatever the approval settings say.
            const confirmation = operation === 'remove' ? holdNativeConfirmation() : null;
            confirmation?.settle(true);
            const receipt = operation === 'add'
                ? owner.addTeamMember({ scope, address, accountId: 'account-ada', role: 'member', historyAccess: 'from_membership' })
                : operation === 'role'
                    ? owner.setTeamMemberRole({ scope, address, membershipId: 'membership-1', role: 'admin' })
                    : operation === 'remove'
                        ? owner.removeTeamMember({ scope, address, membershipId: 'membership-1' })
                        : owner.leaveTeam({ scope, address, onSucceeded: () => { continued = true; } });
            let settled: unknown;
            void receipt.then(value => { settled = value; });
            try {
                await vi.waitFor(() => expect(settled).toMatchObject({ kind: 'succeeded' }));
                expect(harness.requestsFor('/v1/teams/get').length).toBeGreaterThan(0);
                expect(snapshots.getTeamSnapshot(scope, address)?.stale).toBe(true);
                expect(resolveTeamViewState(snapshots.getTeamSnapshot(scope, address))).toMatchObject({
                    kind: 'ready', mutationsAvailable: false,
                });
                if (operation === 'leave') expect(continued).toBe(true);
            } finally {
                refresh.resolve();
                // Join real revalidation before the next case replaces this Home's HTTP answers.
                const engine = await import('@/sync/engine/teams/teamsDirectoryEngine');
                await Promise.all([
                    receipt,
                    engine.refreshTeam(scope, address),
                    ...(operation === 'leave' ? [
                        engine.refreshTeamsDirectory(scope, { v: 1, scope: 'member', archived: 'active' }),
                        engine.refreshTeamsDirectory(scope, { v: 1, scope: 'member', archived: 'archived' }),
                    ] : []),
                ]);
            }
        },
    );

    it.each(['remove', 'leave'] as const)('acknowledges a completed %s without a withdrawal alert', async operation => {
        const serverId = await addHome();
        const { scope, address } = await scopeAndAddress(serverId);
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
                'teams.members.remove': ['ui'], 'teams.members.leave': ['ui'],
            } }),
        } }, version: 1 } });
        harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture() });
        harness.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
        const response = { status: 'removed', membershipId: 'membership-1' };
        harness.answer(serverId, `/v1/teams/members/${operation}`, { body: response });
        const present = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const owner = await operations();
        if (operation === 'remove') holdNativeConfirmation().settle(true);
        const leave = vi.fn();
        try {
            const result = operation === 'remove'
                ? await owner.removeTeamMember({ scope, address, membershipId: 'membership-1' })
                : await owner.leaveTeam({ scope, address, onSucceeded: leave });
            expect(result).toEqual({ kind: 'succeeded', value: response });
            expect(present).not.toHaveBeenCalled();
            if (operation === 'leave') expect(leave).toHaveBeenCalledTimes(1);
        } finally { present.mockRestore(); }
    });

    it('lists the effective Groups for one membership through the canonical Action', async () => {
        const serverId = await addHome();
        harness.answer(serverId, MEMBER_GROUPS_LIST_PATH, {
            body: { items: [teamGroupFixture()], nextCursor: 'next-page' },
        });
        const { scope, address } = await scopeAndAddress(serverId);

        const outcome = await (await operations()).listTeamMemberGroups({
            scope,
            address,
            membershipId: 'membership-1',
            cursor: 'current-page',
            limit: 25,
        });

        expect(outcome).toMatchObject({
            kind: 'succeeded',
            value: { items: [{ id: 'group-1' }], nextCursor: 'next-page' },
        });
        expect(harness.requestsFor(MEMBER_GROUPS_LIST_PATH)).toHaveLength(1);
        expect(harness.requestsFor(MEMBER_GROUPS_LIST_PATH)[0]?.input).toEqual({
            v: 1,
            teamId: 'team-1',
            membershipId: 'membership-1',
            cursor: 'current-page',
            limit: 25,
        });
    });

    it('returns the canonical membership row from member admission', async () => {
        const serverId = await addHome();
        harness.answer(serverId, MEMBER_ADD_PATH, {
            body: teamMembershipFixture({
                id: 'membership-new',
                accountId: 'account-grace',
                account: {
                    name: 'Grace Hopper',
                    firstName: 'Grace',
                    lastName: 'Hopper',
                    username: 'grace',
                    avatarUrl: null,
                },
                role: 'admin',
                historyAccess: 'all_existing',
            }),
        });
        const { scope, address } = await scopeAndAddress(serverId);

        const outcome = await (await operations()).addTeamMember({
            scope,
            address,
            accountId: 'account-grace',
            role: 'admin',
            historyAccess: 'all_existing',
        });

        expect(outcome).toMatchObject({
            kind: 'succeeded',
            value: {
                v: 1,
                id: 'membership-new',
                teamId: 'team-1',
                accountId: 'account-grace',
                role: 'admin',
                historyAccess: 'all_existing',
            },
        });
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).toEqual({
            v: 1,
            teamId: 'team-1',
            accountId: 'account-grace',
            role: 'admin',
            historyAccess: 'all_existing',
        });
        const { refreshTeam } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await refreshTeam(scope, address);
    });

    it('rejects the retired add-result envelope instead of rendering it as admission success', async () => {
        const serverId = await addHome();
        harness.answer(serverId, MEMBER_ADD_PATH, {
            body: { outcome: 'added', teamId: 'team-1', accountId: 'account-grace' },
        });
        const { scope, address } = await scopeAndAddress(serverId);

        const outcome = await (await operations()).addTeamMember({
            scope,
            address,
            accountId: 'account-grace',
            role: 'member',
            historyAccess: 'from_membership',
        });

        expect(outcome).toEqual({
            kind: 'failed',
            failure: { kind: 'outcome_unknown', retryable: false, code: 'outcome_unknown', requestId: expect.any(String) },
        });
        expect(harness.requestsFor('/v1/teams/get')).toHaveLength(0);
    });

    it.each(['add', 'role', 'reactivate'] as const)(
        'reports a queued paid seat from %s as waiting for its approval, not as a membership',
        async (operation) => {
            const serverId = await addHome();
            const { scope, address } = await scopeAndAddress(serverId);
            const queued = { body: { outcome: 'seat_pending', requestId: 'seat-request-1' } };
            harness.answer(serverId, MEMBER_ADD_PATH, queued);
            harness.answer(serverId, '/v1/teams/members/role/set', queued);
            harness.answer(serverId, '/v1/teams/members/reactivate', queued);
            harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture() });
            const owner = await operations();
            // A role that can no longer look after the Team's Artifacts is confirmed in place first.
            if (operation === 'role') holdNativeConfirmation().settle(true);

            const outcome = operation === 'add'
                ? await owner.addTeamMember({ scope, address, accountId: 'account-grace', role: 'member', historyAccess: 'from_membership' })
                : operation === 'role'
                    ? await owner.setTeamMemberRole({ scope, address, membershipId: 'membership-1', role: 'member' })
                    : await owner.reactivateTeamMember({ scope, address, membershipId: 'membership-1' });

            expect(outcome).toEqual({ kind: 'seatPending', requestId: 'seat-request-1' });
        },
    );
});
