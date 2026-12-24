import { expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainPromptLibraryCatalogHomeFixture } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await initializeArtifactInventoryDemandHarness();

const { useRegistryItems } = await import('./useRegistryItems');
const { useRegistrySources } = await import('./useRegistrySources');
const { useRegistrySourceMutations } = await import('./useRegistrySourceMutations');

const listing = { summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: 'prompt', itemId: 'release-check', title: 'Release check', version: '1',
    publisher: { name: 'Person A' } } };

async function openHome(serverUrl: string, communityIndex: boolean) {
    const features = createRootLayoutFeaturesResponse();
    const catalog = async (path: string) => path.startsWith(COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1)
        ? Response.json({ v: 1, kind: 'happier-catalog', items: [listing] }) : null;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', {
        serverFeatures: { ...features, features: { ...features.features, communityIndex: { enabled: communityIndex } } },
        handleRequest: catalog,
        // The official server and every other catalogue are away.
        handleExternalRequest: async url => url.startsWith(serverUrl) ? catalog(new URL(url).pathname) : new Response(null, { status: 503 }),
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    return fixture;
}

it("shows what people publish on this Home without adding its address, and hides it for a person who switches it off", async () => {
    await openHome('https://studio-home.test', true);
    const hook = await renderHook(() => ({ items: useRegistryItems({ kind: 'prompt' }), sources: useRegistrySources(), change: useRegistrySourceMutations() }));
    await waitForHomeGovernance(() => expect(hook.getCurrent().items.items.map(item => item.title)).toEqual(['Release check']));
    const home = hook.getCurrent().sources.sources.find(source => 'url' in source && source.url.startsWith('https://studio-home.test/'))!;
    expect(home).toMatchObject({ enabled: true, removable: false });
    // The official catalogue stays its own source, also while its server is away.
    expect(hook.getCurrent().sources.sources.find(source => source.id === HAPPIER_COMMUNITY_SOURCE_ID))
        .toMatchObject({ title: 'Happier Community', enabled: true });

    await act(async () => { await hook.getCurrent().change.update({ sourceId: home.id, enabled: false }); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().items.items).toEqual([]));
    expect(hook.getCurrent().sources.sources.find(source => source.id === home.id)).toMatchObject({ enabled: false });
});

it('adds nothing on a Home whose operator left the index off', async () => {
    await openHome('https://quiet-home.test', false);
    const hook = await renderHook(() => useRegistrySources());
    await waitForHomeGovernance(() => expect(hook.getCurrent().status).toBe('ready'));
    expect(hook.getCurrent().sources.filter(source => 'url' in source && source.url.startsWith('https://quiet-home.test/'))).toEqual([]);
});
