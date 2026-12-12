import { homeGovernancePolicyProjectionFixture, homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
    NO_HOME_CAPABILITIES_V1,
    type HomeGovernanceProjectionV1,
} from '@happier-dev/protocol/home/governance';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const runtimeFetchMock = vi.fn<(input: { url: string; init?: RequestInit }) => Promise<Response>>();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/ops/actions/defaultActionExecutor');

import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveHomeGovernanceViewState } from '@/components/settings/home/governance/homeGovernanceViewState';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    getHomeGovernanceSnapshot,
    resetHomeGovernanceSnapshotsForTests,
} from '@/sync/store/home/governance/homeGovernanceSnapshots';

import {
    observeHomeGovernance,
    readHomeGovernanceOwnership,
    refreshHomeGovernanceSnapshot,
    resetHomeGovernanceEngineForTests,
} from './homeGovernanceEngine';
import { createDeferred } from '@/dev/testkit';

function projection(activeOwnerCount = 1): HomeGovernanceProjectionV1 {
    return homeGovernanceProjectionFixture({
        viewer: { accountId: 'account', homeRole: 'owner', status: 'active' },
        capabilities: { ...NO_HOME_CAPABILITIES_V1, viewAdministration: true },
        policy: homeGovernancePolicyProjectionFixture({ revision: 3 }),
        activeOwnerCount,
    });
}

async function addHome(name: string, serverUrl: string): Promise<string> {
    const serverId = await homes.addHome({ serverUrl, name, accountId: 'account' });
    homes.answer(serverId, '/v1/home/governance/get', { select: async (_input, request) => {
        const response = await runtimeFetchMock({ url: request.url, init: request.init });
        return { status: response.status, body: response.status === 404 ? undefined : await response.json() };
    } });
    return serverId;
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status });
}

function governanceCallCount(host: string): number {
    return runtimeFetchMock.mock.calls
        .filter(([input]) => String(input?.url ?? '').startsWith(host))
        .length;
}

beforeEach(async () => {
    runtimeFetchMock.mockReset();
    resetHomeGovernanceSnapshotsForTests();
    resetHomeGovernanceEngineForTests();
    await homes.reset();
});

afterEach(() => {
    resetHomeGovernanceEngineForTests();
    resetHomeGovernanceSnapshotsForTests();
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

describe('homeGovernanceEngine', () => {
    it('loads the projection for a newly observed Home and publishes it under that exact scope', async () => {
        const parse = vi.spyOn(HomeGovernanceProjectionV1Schema, 'safeParse');
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(homeA, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready');
        });

        expect(getHomeGovernanceSnapshot(scope)?.data).toEqual(projection());
        expect(getHomeGovernanceSnapshot(scope)?.stale).toBe(false);
        expect(parse).toHaveBeenCalled();
        release();
    });

    it('coalesces concurrent observations of one scope into a single load', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(homeA, 'account')!;

        const releaseFirst = observeHomeGovernance(scope);
        const releaseSecond = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready');
        });

        expect(governanceCallCount('https://home-a.example')).toBe(1);
        releaseFirst();
        releaseSecond();
    });

    it('refetches only the woken Home and leaves another Home untouched', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        const homeB = await addHome('Home B', 'https://home-b.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scopeA = createServerAccountScope(homeA, 'account')!;
        const scopeB = createServerAccountScope(homeB, 'account')!;

        const releaseA = observeHomeGovernance(scopeA);
        const releaseB = observeHomeGovernance(scopeB);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scopeA)?.status).toBe('ready');
            expect(getHomeGovernanceSnapshot(scopeB)?.status).toBe('ready');
        });
        const callsToBBeforeWake = governanceCallCount('https://home-b.example');

        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection(2)));
        publishHomeAccountChange(homeA);

        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scopeA)?.data?.activeOwnerCount).toBe(2);
        });
        expect(governanceCallCount('https://home-b.example')).toBe(callsToBBeforeWake);
        releaseA();
        releaseB();
    });

    it.each(['success', 'failure'] as const)('replaces an abandoned %s read and ignores its late answer', async outcome => {
        const home = await addHome('Abandoned Home', 'https://abandoned-home.example');
        await setActiveServerId(home, { scope: 'device' });
        const scope = createServerAccountScope(home, 'account')!;
        let finish!: () => void;
        const oldResponse = new Promise<Response>(resolve => {
            finish = () => resolve(outcome === 'success' ? jsonResponse(projection(1)) : jsonResponse({ error: 'unavailable' }, 503));
        });
        runtimeFetchMock.mockImplementationOnce(() => oldResponse).mockImplementation(async () => jsonResponse(projection(2)));
        const first = observeHomeGovernance(scope);
        let next = () => {};
        try {
            await vi.waitFor(() => expect(governanceCallCount('https://abandoned-home.example')).toBe(1));
            first();
            next = observeHomeGovernance(scope);
            // The loader's lifetime cancels both admission and transport: remount
            // gets its current answer without waiting for the abandoned network.
            await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)).toMatchObject({ status: 'ready', stale: false,
                data: { activeOwnerCount: 2 } }));
            expect(governanceCallCount('https://abandoned-home.example')).toBe(2);
            finish();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(getHomeGovernanceSnapshot(scope)).toMatchObject({ status: 'ready', stale: false,
                data: { activeOwnerCount: 2 } });
        } finally { finish(); first(); next(); }
    });

    it('refetches administration when the focused viewer Account role or status changes', async () => {
        const home = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection(1)));
        const scope = createServerAccountScope(home, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(governanceCallCount('https://home-a.example')).toBe(1));
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection(2)));
        publishHomeAccountChange(home, ['self']);

        await vi.waitFor(() => {
            expect(governanceCallCount('https://home-a.example')).toBe(2);
            expect(getHomeGovernanceSnapshot(scope)?.data?.activeOwnerCount).toBe(2);
        });
        release();
    });

    it('does not refetch administration for an exact change page that touches nothing it shows', async () => {
        const home = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection(1)));
        const scope = createServerAccountScope(home, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(governanceCallCount('https://home-a.example')).toBe(1));
        publishHomeAccountChange(home, ['session-1', 'machine-1']);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(governanceCallCount('https://home-a.example')).toBe(1);

        publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        await vi.waitFor(() => expect(governanceCallCount('https://home-a.example')).toBe(2));
        release();
    });

    it('does not lose a wake that arrives while its own load is still in flight', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        const scope = createServerAccountScope(homeA, 'account')!;

        // The first read is opened before the mutation commits, so its answer
        // cannot contain the change.
        let releaseFirstResponse: (() => void) | null = null;
        runtimeFetchMock.mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => {
                releaseFirstResponse = resolve;
            });
            return jsonResponse(projection(1));
        });
        let releaseTrailingResponse: (() => void) | null = null;
        runtimeFetchMock.mockImplementation(async () => {
            await new Promise<void>((resolve) => {
                releaseTrailingResponse = resolve;
            });
            return jsonResponse(projection(2));
        });

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(releaseFirstResponse).not.toBeNull());

        // The Home commits a role change and wakes us mid-flight.
        publishHomeAccountChange(homeA);
        releaseFirstResponse!();

        await vi.waitFor(() => expect(releaseTrailingResponse).not.toBeNull());
        const interim = getHomeGovernanceSnapshot(scope);
        expect(interim?.data?.activeOwnerCount).toBe(1);
        expect(interim?.stale).toBe(true);
        expect(resolveHomeGovernanceViewState(interim).kind).toBe('ready');
        expect(resolveHomeGovernanceViewState(interim)).toMatchObject({
            mutationsAvailable: true, updating: true, stale: true, readFailed: false,
        });

        releaseTrailingResponse!();

        // The pre-mutation answer must not be published as fresh and final.
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.data?.activeOwnerCount).toBe(2);
        });
        expect(getHomeGovernanceSnapshot(scope)?.stale).toBe(false);
        release();
    });

    it('coalesces several wakes during one in-flight load into a single trailing reload', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        const scope = createServerAccountScope(homeA, 'account')!;

        let releaseFirstResponse: (() => void) | null = null;
        runtimeFetchMock.mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => {
                releaseFirstResponse = resolve;
            });
            return jsonResponse(projection(1));
        });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection(2)));

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(releaseFirstResponse).not.toBeNull());

        publishHomeAccountChange(homeA);
        publishHomeAccountChange(homeA);
        publishHomeAccountChange(homeA);
        releaseFirstResponse!();

        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.data?.activeOwnerCount).toBe(2);
        });
        // One opening read plus exactly one trailing reload, not one per wake.
        expect(governanceCallCount('https://home-a.example')).toBe(2);
        release();
    });

    it('retains an unobserved wake as staleness and refreshes on the next observer', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(homeA, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready');
        });
        release();
        const callsAfterRelease = governanceCallCount('https://home-a.example');

        publishHomeAccountChange(homeA);
        await Promise.resolve();

        expect(governanceCallCount('https://home-a.example')).toBe(callsAfterRelease);

        let releaseRemountResponse: (() => void) | null = null;
        runtimeFetchMock.mockImplementation(async () => {
            await new Promise<void>((resolve) => {
                releaseRemountResponse = resolve;
            });
            return jsonResponse(projection(2));
        });
        const releaseAgain = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(releaseRemountResponse).not.toBeNull());
        const interim = getHomeGovernanceSnapshot(scope);
        expect(interim?.data?.activeOwnerCount).toBe(1);
        expect(interim?.stale).toBe(true);
        expect(resolveHomeGovernanceViewState(interim)).toMatchObject({
            mutationsAvailable: true, updating: true, stale: true, readFailed: false,
        });

        releaseRemountResponse!();
        await vi.waitFor(() => {
            expect(governanceCallCount('https://home-a.example')).toBe(callsAfterRelease + 1);
            expect(getHomeGovernanceSnapshot(scope)?.data?.activeOwnerCount).toBe(2);
            expect(getHomeGovernanceSnapshot(scope)?.stale).toBe(false);
        });
        releaseAgain();
    });

    it('keeps the last projection visible and marks it stale when a refresh fails', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(homeA, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready');
        });

        runtimeFetchMock.mockRejectedValue(new Error('network down'));
        await refreshHomeGovernanceSnapshot(scope);

        const snapshot = getHomeGovernanceSnapshot(scope);
        expect(snapshot?.status).toBe('error');
        // The surface keeps rendering the last truth rather than flashing empty.
        expect(snapshot?.data).toEqual(projection());
        expect(snapshot?.stale).toBe(true);
        expect(snapshot?.error).toEqual({ kind: 'unreachable', retryable: true, code: null });
        expect(resolveHomeGovernanceViewState(snapshot)).toMatchObject({ mutationsAvailable: false });
        release();
    });

    /**
     * The governance read is parsed by the strict schema the canonical Action row
     * declares, so a Home that answers 200 with a shape outside that contract is a
     * failed read — not a projection. Proving it at the outcome keeps the real
     * parser in the path: a payload that only differs by one leaked administrative
     * field must not reach the store, and the last good projection must survive as
     * explicitly stale rather than being withdrawn or replaced.
     */
    it('rejects an off-contract governance answer and retains the last projection as stale', async () => {
        const home = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(home, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready'));

        runtimeFetchMock.mockImplementation(async () => jsonResponse({
            ...projection(2),
            serverInternalOwnerEmails: ['owner@example.test'],
        }));
        await refreshHomeGovernanceSnapshot(scope);

        expect(getHomeGovernanceSnapshot(scope)).toMatchObject({
            status: 'error',
            // The pre-failure truth stays on screen instead of flashing empty,
            // and it is marked stale so mutations stay unavailable.
            data: projection(),
            stale: true,
            reachability: 'reachable',
            error: { kind: 'invalid', retryable: false },
        });
        expect(resolveHomeGovernanceViewState(getHomeGovernanceSnapshot(scope)))
            .toMatchObject({ mutationsAvailable: false });
        release();
    });

    it('withdraws a retained administration projection when the Home requires owner setup', async () => {
        const home = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(home, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready'));

        runtimeFetchMock.mockImplementation(async () => jsonResponse(
            { error: 'home_governance_setup_required' },
            409,
        ));
        await refreshHomeGovernanceSnapshot(scope);

        expect(getHomeGovernanceSnapshot(scope)).toMatchObject({
            status: 'error',
            data: null,
            stale: false,
            error: {
                kind: 'forbidden',
                retryable: false,
                code: 'home_governance_setup_required',
            },
        });
        release();
    });

    // P03-HOME-NATIVE round 3: a fresh Account's Home answers owner-setup-required; Settings mounts a second
    // governance observer a moment later and re-read the same settled refusal (2 reads per first Settings open).
    it('does not re-read a settled non-retryable refusal for a later observer; an explicit retry still reads', async () => {
        const home = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse({ error: 'home_governance_setup_required' }, 409));
        const scope = createServerAccountScope(home, 'account')!;

        const first = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)?.status).toBe('error'));
        expect(runtimeFetchMock).toHaveBeenCalledTimes(1);
        const second = observeHomeGovernance(scope);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(runtimeFetchMock).toHaveBeenCalledTimes(1);
        await refreshHomeGovernanceSnapshot(scope);
        expect(runtimeFetchMock).toHaveBeenCalledTimes(2);
        second();
        first();
    });

    it('records a Home without the operation as unsupported rather than as a denial', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => new Response('', { status: 404 }));
        const scope = createServerAccountScope(homeA, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('error');
        });

        expect(getHomeGovernanceSnapshot(scope)?.error).toEqual({
            kind: 'unsupported',
            retryable: false,
            code: null,
        });
        // An answering Home is reachable even when it lacks the operation.
        expect(getHomeGovernanceSnapshot(scope)?.reachability).toBe('reachable');
        release();
    });

    it('does not let one Account read another Account governance rows on the same Home', async () => {
        const homeA = await addHome('Home A', 'https://home-a.example');
        await setActiveServerId(homeA, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(homeA, 'account')!;
        const otherScope = createServerAccountScope(homeA, 'other-account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => {
            expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready');
        });

        expect(getHomeGovernanceSnapshot(otherScope)).toBeNull();
        release();
    });
});

describe('homeGovernanceEngine for an Account the Home does not administer', () => {
    const governanceErrors = (spy: MockInstance<typeof console.error>) => spy.mock.calls
        .filter(args => args.map(String).join(' ').toLowerCase().includes('governance'));

    it('sends no governance read on a fresh sign-in or on warm navigation, and logs no error', async () => {
        const host = 'https://member-home.example';
        const home = await addHome('Member Home', host);
        await setActiveServerId(home, { scope: 'device' });
        homes.answer(home, '/v1/home/governance/eligibility/get', { body: {
            teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false, homeAdministration: false,
        } });
        const scope = createServerAccountScope(home, 'account')!;
        const errors = vi.spyOn(console, 'error');

        // Fresh sign-in: the first observation of this Account on this device.
        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)?.error)
            .toMatchObject({ kind: 'forbidden', retryable: false, code: 'home_governance_forbidden' }));
        release();
        // Warm navigation: the palette and Settings observe the same Home again.
        const returns = [observeHomeGovernance(scope), observeHomeGovernance(scope)];
        await Promise.resolve();
        returns.forEach(dispose => dispose());

        expect(governanceCallCount(host)).toBe(0);
        expect(homes.requestsFor('/v1/home/governance/eligibility/get')).toHaveLength(1);
        expect(governanceErrors(errors)).toEqual([]);
    });

    it('still reads governance for an Account the Home administers', async () => {
        const host = 'https://admin-home.example';
        const home = await addHome('Admin Home', host);
        await setActiveServerId(home, { scope: 'device' });
        homes.answer(home, '/v1/home/governance/eligibility/get', { body: {
            teamsEnabled: true, createTeam: true, createTeamForChosenAccount: true, homeAdministration: true,
        } });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(home, 'account')!;

        const release = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(getHomeGovernanceSnapshot(scope)?.status).toBe('ready'));
        release();
        expect(governanceCallCount(host)).toBe(1);
    });
});

describe('homeGovernanceEngine ownership demand during the eligibility read', () => {
    it('answers an Overview that opens while a base load waits for eligibility, without a remount', async () => {
        const host = 'https://ownership-home.example';
        const home = await addHome('Ownership Home', host);
        await setActiveServerId(home, { scope: 'device' });
        const eligibilityHeld = createDeferred<void>();
        homes.answer(home, '/v1/home/governance/eligibility/get', { respondAfter: eligibilityHeld.promise, body: {
            teamsEnabled: true, createTeam: true, createTeamForChosenAccount: true, homeAdministration: true,
        } });
        runtimeFetchMock.mockImplementation(async () => jsonResponse(projection()));
        const scope = createServerAccountScope(home, 'account')!;

        // Settings admission starts the base load; it waits on the Home's eligibility answer.
        const base = observeHomeGovernance(scope);
        await vi.waitFor(() => expect(homes.requestsFor('/v1/home/governance/eligibility/get')).toHaveLength(1));
        // The owner opens Administration Overview in that interval.
        const overview = observeHomeGovernance(scope, 'administration_with_ownership');
        eligibilityHeld.resolve();

        await vi.waitFor(() => expect(readHomeGovernanceOwnership(scope)).toBe(true));
        const projections = runtimeFetchMock.mock.calls.map(([request]) =>
            JSON.parse(String(request.init?.body ?? '{}')).projection ?? null);
        expect(projections).toContain('administration_with_ownership');
        overview();
        base();
    });
});
