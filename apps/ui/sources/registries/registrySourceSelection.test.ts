import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
});

it.each([
    ['stable', 'https://api.happier.dev'],
    ['alpha', 'https://api-alpha.happier.dev'],
])('uses the %s build Account Service for the built-in Community source', async (channel, origin) => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', channel);
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({
        accountService: { url: 'https://api.happier.dev' },
        home: { url: 'https://elsewhere.example.test' },
    }));
    const { selectRegistrySources } = await import('./registrySourceSelection');
    const { matching } = selectRegistrySources({
        record: { v: 2, sources: [], disabledSourceIds: [] },
        recordLoading: false, pluginSources: [], pluginsResolving: false,
        kind: 'workflow', selectedIds: [HAPPIER_COMMUNITY_SOURCE_ID],
    });
    expect(matching).toMatchObject([{
        id: HAPPIER_COMMUNITY_SOURCE_ID,
        url: `${origin}/v1/community-index/catalog.json`,
    }]);
});

it("puts the company catalogue in the desktop App's Store and leaves an unmanaged browser alone", async () => {
    vi.stubGlobal('document', {});
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
        organizationPolicyJson: JSON.stringify({ schemaVersion: 4, organization: 'Example',
            plugins: { catalog: { url: 'https://plugins.example.org/catalog.json', title: 'Example plugins' } } }),
    } });
    const { selectRegistrySources } = await import('./registrySourceSelection');
    const read = () => selectRegistrySources({ record: null, recordLoading: false, pluginSources: [], pluginsResolving: false, kind: 'plugin' })
        .matching.filter(source => source.origin.kind === 'organization');
    vi.stubGlobal('isTauri', true);
    expect(read()).toMatchObject([{ title: 'Example plugins', url: 'https://plugins.example.org/catalog.json', enabled: true, removable: false }]);
    vi.stubGlobal('isTauri', false);
    expect(read()).toEqual([]);
});

it('reads a Community Index the deployment does not serve as empty beside the configured catalogue', async () => {
    const { selectRegistrySources } = await import('./registrySourceSelection');
    const { createUiRegistryHttpV1 } = await import('./registryHttpV1');
    const { createRegistryHostV1 } = await import('@happier-dev/protocol/registries');
    const catalogUrl = 'https://library.example.test/catalog.json';
    const { matching } = selectRegistrySources({
        record: { v: 2, disabledSourceIds: [], sources: [{
            id: 'library', title: 'Library', format: 'happier-catalog',
            kinds: ['workflow'], url: catalogUrl, enabled: true, addedAt: 0,
        }] },
        recordLoading: false, pluginSources: [], pluginsResolving: false,
        kind: 'workflow', selectedIds: [HAPPIER_COMMUNITY_SOURCE_ID, 'library'],
    });
    const http = createUiRegistryHttpV1(async url => String(url) === catalogUrl
        ? Response.json({ v: 1, kind: 'happier-catalog', items: [] })
        : Response.json({ status: 'not_found' }, { status: 404 }));
    const host = createRegistryHostV1({ host: 'web', http, readSources: async () => matching });
    await expect(host.execute('registries.items.list', { kind: 'workflow' })).resolves.toMatchObject({ pages: [
        { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, status: { state: 'ok' }, items: [] },
        { sourceId: 'library', status: { state: 'ok' } },
    ] });
});
