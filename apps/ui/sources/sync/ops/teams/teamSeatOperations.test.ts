import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

/** Through the shared Action front door: only the network and the device credential store are replaced. */
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const DECIDE_PATH = '/v1/teams/seats/requests/decide';
const USAGE_PATH = '/v1/teams/usage';

async function target() {
    const serverId = await harness.addHome({ name: 'Happier Cloud', serverUrl: 'https://cloud.example', accountId: 'account-nora' });
    const { createServerAccountScope } = await import('@/sync/domains/scope/serverAccountScope');
    const { createTeamAddress } = await import('@/sync/domains/teams/teamAddress');
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture() });
    return { serverId, scope: createServerAccountScope(serverId, 'account-nora')!, address: createTeamAddress(serverId, 'team-1')! };
}

beforeEach(async () => {
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('teamSeatOperations', () => {
    it('approves a queued seat and says whether billing already added it', async () => {
        const { serverId, scope, address } = await target();
        harness.answer(serverId, DECIDE_PATH, { body: { requestId: 'seat-1', status: 'pending_confirmation' } });
        const { decideTeamSeatRequest } = await import('./teamSeatOperations');

        const outcome = await decideTeamSeatRequest({ scope, address, requestId: 'seat-1', decision: 'approve' });

        expect(outcome).toEqual({ kind: 'succeeded', value: 'pending_confirmation' });
        expect(harness.requestsFor(DECIDE_PATH).map((request) => request.input)).toEqual([
            { v: 1, teamId: 'team-1', requestId: 'seat-1', decision: 'approve' },
        ]);
    });

    it('carries the Home’s refusal when the request was already decided', async () => {
        const { serverId, scope, address } = await target();
        harness.answer(serverId, DECIDE_PATH, { status: 409, body: { error: 'team_seat_request_conflict' } });
        const { decideTeamSeatRequest } = await import('./teamSeatOperations');

        const outcome = await decideTeamSeatRequest({ scope, address, requestId: 'seat-1', decision: 'reject' });

        expect(outcome).toMatchObject({ kind: 'failed', failure: { code: 'team_seat_request_conflict' } });
    });

    it('reads the pooled month and each member’s share through teams.usage.get', async () => {
        const { serverId, scope, address } = await target();
        const usage = {
            quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [{
                metric: 'voice_seconds', used: 600, baseLimit: 7200, granted: 0, limit: 7200, remaining: 6600,
            }] },
            members: [{ accountId: 'account-nora', meters: [{ metric: 'voice_seconds', reserved: 0, settled: 600 }] }],
        };
        harness.answer(serverId, USAGE_PATH, { body: usage });
        const { readTeamUsage } = await import('./teamSeatOperations');

        const outcome = await readTeamUsage({ scope, address });

        expect(outcome).toEqual({ kind: 'succeeded', value: usage });
        expect(harness.requestsFor(USAGE_PATH).map((request) => request.input)).toEqual([{ v: 1, teamId: 'team-1' }]);
    });
});
