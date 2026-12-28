import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    teamDirectoryQueryKeyV1,
    type TeamSummaryV1,
    type TeamsListInputV1,
} from '@happier-dev/protocol/teams';

import { createRootLayoutFeaturesResponse, renderHook, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
// Only the Team HTTP response varies by case; Action/account/settings admission stays real.
const runtimeFetchMock = vi.fn<(request: { url: string; init: RequestInit | undefined }) => Promise<Response>>();
const { createServerAccountScope } = await import('@/sync/domains/scope/serverAccountScope');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const {
    getTeamSnapshot,
    getTeamsDirectorySnapshot,
    resetTeamsSnapshotsForTests,
} = await import('@/sync/store/teams/teamsSnapshots');
const { createTeamAddress } = await import('@/sync/domains/teams/teamAddress');

const {
    loadMoreTeamsDirectory,
    observeTeam,
    observeTeamsDirectory,
    resetTeamsDirectoryEngineForTests,
} = await import('./teamsDirectoryEngine');

const { useManagedSessionDefaults } = await import('@/hooks/teams/useManagedSessionDefaults');

const listInput: TeamsListInputV1 = { v: 1, scope: 'member', archived: 'active' };
const queryKey = teamDirectoryQueryKeyV1(listInput);

function team(id: string, name = `Team ${id}`): TeamSummaryV1 {
    return teamSummaryFixture({ id, name, viewerRole: 'member' });
}

function page(items: TeamSummaryV1[], nextCursor: string | null): Response {
    return new Response(JSON.stringify({ items, nextCursor }), { status: 200 });
}

function requestedBodies(): TeamsListInputV1[] {
    return runtimeFetchMock.mock.calls.map(([input]) => JSON.parse(String(input?.init?.body ?? '{}')));
}

async function addHome(name: string, serverUrl: string, accountId = 'account'): Promise<string> {
    const serverId = await home.addHome({ serverUrl, name, accountId, teamsEnabled: true });
    for (const path of ['/v1/teams/list', '/v1/teams/get']) home.answer(serverId, path, {
        select: async (_input, request) => {
            const response = await runtimeFetchMock(request);
            return { status: response.status, body: await response.json() };
        },
    });
    return serverId;
}

beforeEach(async () => {
    await home.reset();
    runtimeFetchMock.mockReset();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
});

afterEach(async () => {
    standardCleanup();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    vi.clearAllMocks();
    await home.reset();
});


const complete = { requireComplete: true } as const;
const settleTurns = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
const ids = (scope: Parameters<typeof observeTeamsDirectory>[0]) => ({
    ids: getTeamsDirectorySnapshot(scope, queryKey)?.data?.map(row => row.id),
    nextCursor: getTeamsDirectorySnapshot(scope, queryKey)?.nextCursor,
    status: getTeamsDirectorySnapshot(scope, queryKey)?.status,
});
async function setup(pages: Record<string, [string, string | null]>) {
    const serverId = await addHome('Home A', 'https://home-a.example');
    await setActiveServerId(serverId, { scope: 'device' });
    const held = new Set<string>();
    const open = new Map<string, () => void>();
    runtimeFetchMock.mockImplementation(async request => {
        const cursor = JSON.parse(String(request.init?.body)).cursor ?? 'first';
        const signal = request.init?.signal;
        if (held.has(cursor)) await new Promise<void>((resolve, reject) => {
            open.set(cursor, resolve);
            signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
        const [id, next] = pages[cursor]!;
        return page([team(id)], next);
    });
    return { scope: createServerAccountScope(serverId, 'account')!, held, open, serverId };
}
describe('complete directory hand-over', () => {
    it('control: one observer reads all three pages', async () => {
        const { scope } = await setup({ first: ['t1', 'c1'], c1: ['t2', 'c2'], c2: ['t3', null] });
        const release = observeTeamsDirectory(scope, listInput, complete);
        await waitForHomeGovernance(() => expect(ids(scope)).toEqual({ ids: ['t1', 't2', 't3'], nextCursor: null, status: 'ready' }));
        expect(requestedBodies()).toHaveLength(3);
        release();
    });
    it('A: the only observer leaves and another arrives in the same turn while page two is read', async () => {
        const { scope, held, open } = await setup({ first: ['t1', 'c1'], c1: ['t2', null] });
        held.add('c1');
        const first = observeTeamsDirectory(scope, listInput, complete);
        await waitForHomeGovernance(() => expect(open.has('c1')).toBe(true));
        first();
        const second = observeTeamsDirectory(scope, listInput, complete);
        held.clear();
        await settleTurns();
        open.get('c1')!();
        await settleTurns();
        expect(ids(scope)).toEqual({ ids: ['t1', 't2'], nextCursor: null, status: 'ready' });
        second();
    });
    it('B: the observer that reads leaves while a second one stays', async () => {
        const { scope, held, open } = await setup({ first: ['t1', 'c1'], c1: ['t2', 'c2'], c2: ['t3', null] });
        held.add('c1');
        const first = observeTeamsDirectory(scope, listInput, complete);
        const second = observeTeamsDirectory(scope, listInput, complete);
        await waitForHomeGovernance(() => expect(open.has('c1')).toBe(true));
        first();
        open.get('c1')!();
        await settleTurns();
        expect(ids(scope)).toEqual({ ids: ['t1', 't2', 't3'], nextCursor: null, status: 'ready' });
        second();
    });
    it('C: a refused continuation is read once', async () => {
        const { scope } = await setup({ first: ['t1', 'c1'] });
        runtimeFetchMock.mockImplementationOnce(async () => page([team('t1')], 'c1'));
        runtimeFetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 }));
        const release = observeTeamsDirectory(scope, listInput, complete);
        await waitForHomeGovernance(() => expect(getTeamsDirectorySnapshot(scope, queryKey)?.status).toBe('error'));
        await settleTurns();
        expect(requestedBodies()).toHaveLength(2);
        release();
    });
    it('D: a refresh while page two is read still ends complete', async () => {
        const { scope, held, open, serverId } = await setup({ first: ['t1', 'c1'], c1: ['t2', null] });
        held.add('c1');
        const release = observeTeamsDirectory(scope, listInput, complete);
        await waitForHomeGovernance(() => expect(open.has('c1')).toBe(true));
        held.clear();
        publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        await settleTurns();
        expect(ids(scope)).toEqual({ ids: ['t1', 't2'], nextCursor: null, status: 'ready' });
        release();
    });
});
