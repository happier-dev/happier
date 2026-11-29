import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { renderHook, standardCleanup, teamCredentialCatalogEntryFixture, teamSummaryFixture } from '@/dev/testkit';
import { answerTeamCredentialDiscoveryForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const snapshots = await import('@/sync/store/teams/teamsSnapshots');
const engine = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { useTeamSharedResourcesSummary } = await import('@/hooks/teams/useTeamSharedResourcesSummary');

beforeEach(async () => { await home.reset(); });
afterEach(async () => {
    standardCleanup();
    engine.resetTeamsDirectoryEngineForTests();
    snapshots.resetTeamsSnapshotsForTests();
    await home.reset();
});

it('publishes one complete selected catalog vector per load and settle wave', async () => {
    const accountId = 'catalog-member';
    const serverId = await home.addHome({
        name: 'Catalog Home', serverUrl: 'https://catalog-waves.example.test', accountId,
        teamsEnabled: true, credentialResourcesEnabled: true,
    });
    const scope = { serverId, accountId };
    const addresses = ['team-a', 'team-b', 'team-c'].map(teamId => ({ serverId, teamId }));
    const demands = addresses.map(address => ({ address }));
    const resources = addresses.map(({ teamId }) =>
        teamCredentialCatalogEntryFixture({ id: `credential-${teamId}`, teamId, displayName: teamId }));
    answerTeamCredentialDiscoveryForTests(home, serverId, ({ cursor }) => cursor
        ? { resources: [resources[2]!], nextCursor: null, failures: [] }
        : { resources: resources.slice(0, 2), nextCursor: 'next', failures: [] });
    const waves: string[][] = [];
    const stop = snapshots.subscribeTeamsSnapshots(() => {
        waves.push(addresses.map(address => snapshots.getTeamCredentialResourceCatalogSnapshot(scope, address)?.status ?? 'absent'));
    }, { scope, credentialCatalogs: demands });
    const observers = addresses.map(address => engine.observeTeamCredentialResourceCatalog(scope, address));
    try {
        await waitForHomeGovernance(() => expect(
            snapshots.getTeamCredentialResourceCatalogSnapshot(scope, addresses[2]!)?.status,
        ).toBe('ready'));
        expect(home.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(2);
        expect(waves).toEqual([
            ['loading', 'loading', 'loading'],
            ['ready', 'ready', 'ready'],
        ]);
        expect(addresses.map(address => snapshots.getTeamCredentialResourceCatalogSnapshot(scope, address)?.data))
            .toEqual(resources.map(resource => [resource]));
    } finally {
        stop();
        observers.forEach(unobserve => unobserve());
    }
});

it('reads the summary on its own slice and skips unrelated Team publications', async () => {
    const serverId = await home.addHome({
        name: 'Summary Home', serverUrl: 'https://summary-waves.example.test', accountId: 'summary-member', teamsEnabled: true,
    });
    let reads = 0;
    const scope = { serverId, get accountId() { reads++; return 'summary-member'; } };
    const address = { serverId, teamId: 'team-1' };
    const request = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: address.teamId });
    home.answer(serverId, request.path, { body: { teamId: address.teamId, kinds: [{ kind: 'sessions', status: 'available', count: 2 }] } });
    const hook = await renderHook(({ enabled }: { enabled: boolean }) => useTeamSharedResourcesSummary({ scope, address, enabled }),
        { initialProps: { enabled: false } });
    expect(home.requestsFor(request.path)).toHaveLength(0);
    await hook.rerender({ enabled: true });
    await waitForHomeGovernance(() => expect(hook.getCurrent().isCurrent).toBe(true));
    expect(hook.getCurrent().kinds).toEqual([{ kind: 'sessions', status: 'available', count: 2 }]);
    reads = 0;
    await act(async () => {
        snapshots.applyTeamProjection({
            scope: { serverId, accountId: 'summary-member' }, address, team: teamSummaryFixture(), observedAt: 1,
        });
    });
    expect(reads).toBe(0);
    await hook.unmount();
});
