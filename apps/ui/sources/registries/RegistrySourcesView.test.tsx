import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { collectUnexpectedRawTextNodes, renderScreen } from '@/dev/testkit';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { IModal } from '@/modal';
import type { ConnectSheetKeyRequest, ConnectSheetKeyResult } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { deriveMarketplaceSourceId, MarketplaceIndexSourceSnapshotV1Schema } from '@happier-dev/protocol/marketplace';
import { BUILT_IN_REGISTRY_SOURCES_V1, HAPPIER_PICKS_SOURCE_ID, readRegistrySourcesRecordV1 } from '@happier-dev/protocol/registries';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
import { createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';

const modal = vi.hoisted(() => ({ show: vi.fn<IModal['show']>(() => 'picker'), confirm: vi.fn<IModal['confirm']>(async () => true) }));
function readRegistryTokenPickerProps(): Readonly<{ request: ConnectSheetKeyRequest; onResult(result: ConnectSheetKeyResult): void }> {
    const props = modal.show.mock.calls.at(-1)?.[0].props;
    if (!props || typeof props !== 'object' || !('request' in props) || !('onResult' in props)
        || typeof props.onResult !== 'function') throw new Error('Expected the registry Connect sheet');
    return props as Readonly<{ request: ConnectSheetKeyRequest; onResult(result: ConnectSheetKeyResult): void }>;
}
installPromptRegistriesCommonModuleMocks({ storage: original => original(), text: async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(), modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createRegistrySourcesUiHome } = await import('@/dev/testkit/harness/registrySourcesUiHarness');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await Promise.all([import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverRuntime'),
    import('@/sync/domains/state/storage'), import('@/utils/system/runtimeFetch'),
    import('@/sync/runtime/orchestration/appliedActiveServerRuntime')]);
// The device class is a platform adapter boundary; only the phone case sets it.
const device = vi.hoisted(() => ({ current: null as 'phone' | null }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => device.current ?? actual.useDeviceType() };
});
const { RegistrySourcesView } = await import('./RegistrySourcesView');
const { useRegistrySources } = await import('./useRegistrySources');
const { useRegistrySourcesSlotWithSources } = await import('./useRegistrySourcesSlot');
const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
const actionFrontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

describe('RegistrySourcesView through real registry Actions', () => {
    it.each(['app', 'crew'] as const)('manages %s sources on the addressed Home while another Home is active', async kind => {
        const [
            { installRealActionExecutorModuleLoader, serveAccountHomes },
            { createPromptLibraryCatalogBoundary },
            { captureLazyActionAccountContext },
        ] = await Promise.all([
            import('@/dev/testkit/harness/actionHomesHttpHarness'),
            import('@/dev/testkit/harness/promptLibraryCatalogBoundary'),
            import('@/sync/ops/actions/actionAccountContext'),
        ]);
        const source = {
            id: 'my-app-catalog', url: 'https://registry.acme.test/apps.json',
            format: 'happier-catalog' as const, kinds: [kind], enabled: true, addedAt: 1,
        };
        const catalog = (title: string) => createPromptLibraryCatalogBoundary({ records: [{
            key: 'registry-sources', value: { v: 2, disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(row => row.id), sources: [{ ...source, title }] },
        }] });
        const deploymentCatalog = catalog('Environment apps');
        const activeCatalog = catalog('Active Home apps');
        const accountIds = { deployment: 'deployment-account', active: 'active-account' };
        const homes = await serveAccountHomes({ homes: [
            { key: 'deployment', serverUrl: 'https://deployment-app-sources.test', serverIdentityId: `srv_${'c'.repeat(32)}`,
                accountId: accountIds.deployment, currentAccount: true },
            { key: 'active', serverUrl: 'https://active-app-sources.test', serverIdentityId: `srv_${'d'.repeat(32)}`,
                accountId: accountIds.active, currentAccount: true },
        ], route: async request => {
            const home = request.home === 'deployment' ? 'deployment' : 'active';
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json({});
            if (request.accountId !== accountIds[home]) return undefined;
            const init = { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return await (home === 'deployment' ? deploymentCatalog : activeCatalog).handle(request.path, init) ?? undefined;
        } });
        onTestFinished(() => homes.dispose());
        onTestFinished(await installRealActionExecutorModuleLoader());
        const account = await captureLazyActionAccountContext(homes.homes.deployment!.id);
        onTestFinished(() => account.dispose());
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const activeScope = { serverId: homes.homes.active!.id, accountId: accountIds.active };
        await storage.getState().activateSettingsScope(activeScope);
        storage.getState().applySettingsForScope(activeScope, storage.getState().settings, 1);
        storage.getState().activateProfileScope(activeScope);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        function CrewRegistries({ intent = 'manage' }: { intent?: 'manage' | 'add' }) {
            const registry = useRegistrySources('crew', true, account.accountLifetime.scope);
            const options = { lifetime: account.accountLifetime, testID: 'registries' };
            const slot = useRegistrySourcesSlotWithSources('crew', registry, options);
            return <>{slot.sources.renderRegistriesView({ intent, back() {} })}</>;
        }
        const screen = await renderScreen(kind === 'crew' ? <CrewRegistries /> :
            <RegistrySourcesView kind="app" initialIntent="manage" testID="registries" lifetime={account.accountLifetime}
                selection={{ value: source.id, onChange() {}, onStale() {}, navigationBackClosesDetail: true }} />);
        const testId = kind === 'crew' ? 'registries.view' : 'registries';
        const promptLibraryReads = () => homes.httpRequests.filter(request => request.path.includes('/prompt-library'))
            .map(({ home, method, path }) => ({ home, method, path }));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:detail:name`)?.props.value,
            JSON.stringify(promptLibraryReads())).toBe('Environment apps'));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:detail:enabled`)?.props.disabled).toBe(false));
        await React.act(async () => { screen.findByTestId(`${testId}:detail:enabled`)!.props.onValueChange(false); });
        await waitForHomeGovernance(() => expect(deploymentCatalog.read('registry-sources').value)
            .toMatchObject({ sources: [expect.objectContaining({ id: source.id, enabled: false })] }));
        if (kind === 'crew') {
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:detail:remove`)?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync(`${testId}:detail:remove`);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${testId}:detail:name`)).toBeNull());
            expect(readRegistrySourcesRecordV1(deploymentCatalog.read('registry-sources').value).sources).toEqual([]);

            const addedUrl = 'https://registry.acme.test/crews.json';
            const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
            onTestFinished(pushRuntimeFetchOverlay(next => async (input, init) =>
                String(input) === addedUrl ? Response.json({ v: 1, kind: 'happier-catalog', items: [{
                    summary: { sourceId: 'acme', kind: 'crew', itemId: 'design', title: 'Design crew', version: '1' },
                }] }) : next(input, init)));
            const addScreen = await renderScreen(<CrewRegistries intent="add" />);
            await waitForHomeGovernance(() => expect(addScreen.findByTestId(`${testId}:add:link`)).not.toBeNull());
            vi.useFakeTimers();
            try {
                await React.act(async () => { addScreen.changeTextByTestId(`${testId}:add:link`, addedUrl); });
                await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
            } finally { vi.useRealTimers(); }
            await waitForHomeGovernance(() => expect(addScreen.findByTestId(`${testId}:add:submit`)?.props.disabled).toBe(false));
            await addScreen.pressByTestIdAsync(`${testId}:add:submit`);
            await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(deploymentCatalog.read('registry-sources').value).sources)
                .toEqual([expect.objectContaining({ url: addedUrl })]));
            const refreshed = await renderScreen(<CrewRegistries />);
            await waitForHomeGovernance(() => expect(refreshed.getTextContent()).toContain('registry.acme.test/crews.json'));
        }
        expect(activeCatalog.read('registry-sources').value)
            .toMatchObject({ sources: [expect.objectContaining({ id: source.id, enabled: true })] });
        expect(promptLibraryReads().filter(request => request.home === 'active' && request.method === 'POST'
            && request.path.endsWith('/registry-sources'))).toEqual([]);
    });

    it('retries an Account read in Add registries while keeping already loaded rows on a later outage', async () => {
        let unavailable = true;
        const { Pressable } = await import('react-native');
        const { useRegistrySources } = await import('./useRegistrySources');
        const { useRegistrySourcesSlotWithSources } = await import('./useRegistrySourcesSlot');
        const { buildPromptLibraryPhysicalKeyV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const { storage } = await import('@/sync/domains/state/storage');
        const { home, source } = await createRegistrySourcesUiHome('add-outage', {
            handleRequest: async (path, init) => unavailable && path.startsWith('/v1/account/entity-rows/prompt-library')
                && (init?.method ?? 'GET') === 'GET' ? new Response(null, { status: 503 }) : null,
        });
        function AddRegistries() {
            const registry = useRegistrySources('skill');
            const slot = useRegistrySourcesSlotWithSources('skill', registry, { testID: 'addRegistries' });
            return <>
                {slot.sources.renderRegistriesView({ intent: 'manage', back() {} })}
                <Pressable testID="refresh-sources" onPress={() => { void registry.refresh(); }} />
            </>;
        }

        const screen = await renderScreen(<AddRegistries />);
        const retry = 'addRegistries.view:unavailable-action';
        const detailName = () => screen.findByTestId('addRegistries.view:detail:name')?.props.value;
        await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
        unavailable = false;
        await screen.pressByTestIdAsync(retry);
        await waitForHomeGovernance(() => expect(detailName()).toBe(source.title));
        expect(screen.findByTestId(retry)).toBeNull();

        unavailable = true;
        const key = buildPromptLibraryPhysicalKeyV1('registry-sources');
        await React.act(async () => publishHomeAccountChange(home.home.id, [key], {
            source: 'socket', changeKinds: ['account'], entityRevisions: { [key]: home.read().revision + 1 },
        }));
        await waitForHomeGovernance(() => expect(getPromptLibraryCatalogValue(storage.getState().settingsScope!, 'registry-sources').status)
            .toBe('unavailable'));
        await screen.pressByTestIdAsync('refresh-sources');
        await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
        expect(detailName()).toBe(source.title);
    });

    it('withdraws the prior detection when the edited registry link changes', async () => {
        const urlA = 'https://registry.acme.test/catalog-a.json';
        const urlB = 'https://registry.acme.test/catalog-b.json';
        const { externalRequests } = await createRegistrySourcesUiHome('detect-edited-link', {
            external: async candidate => {
                if (candidate !== urlA && candidate !== urlB) return null;
                const catalog = createRegistryPluginCatalogFixture({ sourceUrl: candidate,
                    entries: [{ pluginId: 'sample.plugin', title: 'Sample Plugin', botTemplates: [] }] });
                return Response.json({ ...catalog, source: { ...catalog.source, title: candidate === urlA ? 'Catalog A' : 'Catalog B' } });
            },
        });
        const screen = await renderScreen(<RegistrySourcesView kind="plugin" initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', urlA); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        const detectedTitle = () => screen.findAllByTestId('registries:add:detected').find(node => typeof node.props.title === 'string')?.props.title;
        await waitForHomeGovernance(() => expect(detectedTitle()).toBe('Catalog A'));
        expect(externalRequests).toContain(urlA);
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', urlB); });
            expect(screen.findAllByTestId('registries:add:link').some(node => node.props.value === urlB)).toBe(true);
            expect(externalRequests).not.toContain(urlB);
            expect(detectedTitle()).not.toBe('Catalog A');
            expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(true);
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(detectedTitle()).toBe('Catalog B'));
        expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false);
    });

    it.each(['extension-only', 'plugin-only', 'mixed'] as const)('keeps the detected plugin count scoped to plugins for a %s catalog', async shape => {
        const url = 'https://registry.acme.test/counts.json';
        const catalog = MarketplaceIndexSourceSnapshotV1Schema.parse({
            ...createRegistryPluginCatalogFixture({ sourceUrl: url, entries: shape === 'extension-only' ? []
                : [{ pluginId: 'sample.plugin', title: 'Sample Plugin', botTemplates: [] }] }),
            browserExtensions: shape === 'plugin-only' ? [] : [{ itemId: 'password-manager', title: 'Password manager',
                description: 'Fill passwords in your browser', extension: { kind: 'webStore', extensionId: 'a'.repeat(32) } }],
        });
        await createRegistrySourcesUiHome(`detect-count-${shape}`, {
            external: async candidate => candidate === url ? Response.json(catalog) : null,
        });
        const screen = await renderScreen(<RegistrySourcesView kind="plugin" initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        const subtitle = screen.findAllByTestId('registries:add:detected').find(node => typeof node.props.subtitle === 'string')?.props.subtitle;
        if (shape === 'plugin-only') {
            expect(subtitle).toContain('capabilities.registries.add.found(kind=plugin,count=1)');
        } else {
            expect(subtitle).toContain('capabilities.registries.add.foundNoCount');
        }
    });

    it.each([
        ['http://registry.acme.test/catalog.json', 'https://fixture-user:fixture-password@registry.acme.test/catalog.json', 'capabilities.registries.add.credentialsInLink'],
        ['http://registry.acme.test/catalog.json', 'http://registry.acme.test/catalog.json?qa=jop84', 'promptLibrary.registriesStatus.invalidSource'],
        ['http://catalog/catalog.json'],
        ['http://localhost:3000/catalog.json'],
        ['http://[::1]:3000/catalog.json'],
    ])('detects and adds catalog %s after any URL refusal', async (url: string, refusedUrl?: string, reason?: string) => {
        const { home } = await createRegistrySourcesUiHome('detect-url-refusal', {
            external: async candidate => candidate === url || candidate === `${url}?qa=jop84`
                ? Response.json(MarketplaceIndexSourceSnapshotV1Schema.parse({
                    source: { id: deriveMarketplaceSourceId(url), title: 'Acme plugins', kind: 'user', sourceUrl: url },
                    freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
                })) : null,
        });
        const screen = await renderScreen(<RegistrySourcesView kind="plugin" initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        const fieldError = () => screen.findAllByTestId('registries:add:link').find(node => 'error' in node.props)?.props.error;
        async function detect(link: string) {
            vi.useFakeTimers();
            try {
                await React.act(async () => { screen.changeTextByTestId('registries:add:link', link); });
                await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
            } finally { vi.useRealTimers(); }
        }
        if (refusedUrl) {
            await detect(refusedUrl);
            await waitForHomeGovernance(() => expect(fieldError()).toBe(reason));
            expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(true);
        }
        await detect(url);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        expect(fieldError()).toBeNull();
        await screen.pressByTestIdAsync('registries:add:submit');
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.url === url)).toBe(true));
    });

    it('shows the Home revision conflict when adding a detected source', async () => {
        const url = 'https://index.acme.test/v1/community-index/catalog.json';
        let writes = 0;
        const { home } = await createRegistrySourcesUiHome('add-conflict', {
            handleRequest: async (path, init) => {
                if (path !== '/v1/account/entity-rows/prompt-library/registry-sources' || init?.method !== 'POST') return null;
                writes++;
                return Response.json({ status: 'conflict', revision: 5 });
            },
            external: async candidate => candidate === url
                ? Response.json({ v: 1, kind: 'happier-catalog', items: [] }) : null,
        });
        const screen = await renderScreen(<RegistrySourcesView initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:add:submit');
        await waitForHomeGovernance(() => expect(writes).toBeGreaterThan(0));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('approvals.conflictFailure'));
        expect(writes).toBe(1);
        expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.url === url)).toBe(false);
    });

    it('keeps the catalog rate-limit reason when Add rechecks a detected source', async () => {
        const url = 'https://github.com/acme/skills';
        let limited = false;
        const { home } = await createRegistrySourcesUiHome('add-rate-limited', {
            external: async candidate => {
                if (candidate !== 'https://api.github.com/repos/acme/skills') return null;
                return limited ? new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
                    : Response.json({ name: 'skills', default_branch: 'main' });
            },
        });
        const screen = await renderScreen(<RegistrySourcesView kind="skill" initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        limited = true;
        await screen.pressByTestIdAsync('registries:add:submit');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('promptLibrary.registriesStatus.limited'));
        expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.url === url)).toBe(false);
    });

    it('keeps a newly added registry selected while the route and source list settle', async () => {
        const url = 'https://registry.acme.test/catalog.json';
        const existingUrl = 'https://registry.acme.test/existing.json';
        const { home } = await createRegistrySourcesUiHome('added-selection', {
            source: { id: deriveMarketplaceSourceId(existingUrl), url: existingUrl, title: 'Existing plugins',
                format: 'happier-catalog', kinds: ['plugin'], enabled: true, addedAt: 1 },
            external: async candidate => candidate === url
            ? Response.json(MarketplaceIndexSourceSnapshotV1Schema.parse({ source: { id: deriveMarketplaceSourceId(url), title: 'Acme plugins', kind: 'user', sourceUrl: url },
                freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [] })) : null });
        const onStale = vi.fn();
        function RoutedSources() {
            const [value, onChange] = React.useState<string | null>('registry:new');
            return <RegistrySourcesView kind="plugin" testID="registries" selection={{ value, onChange,
                onStale: () => { onStale(); onChange(null); }, navigationBackClosesDetail: true }} />;
        }
        const screen = await renderScreen(<RoutedSources />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:add:submit');
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.url === url)).toBe(true));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:name')?.props.value).toBe('Acme plugins'));
        expect(onStale).not.toHaveBeenCalled();
    });

    it('adds a Community Index that holds no listing yet', async () => {
        const url = 'https://index.acme.test/v1/community-index/catalog.json';
        const { home } = await createRegistrySourcesUiHome('empty-index', {
            external: async candidate => candidate === url ? Response.json({ v: 1, kind: 'happier-catalog', items: [] }) : null });
        const screen = await renderScreen(<RegistrySourcesView initialIntent="add" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:add:submit');
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.url === url)).toBe(true));
    });

    it('takes over the kinds a catalog gained since it was added when the person refreshes it', async () => {
        const url = 'https://registry.acme.test/catalog.json';
        const id = deriveMarketplaceSourceId(url);
        const summary = (kind: string) => ({ summary: { sourceId: 'acme', kind, itemId: `${kind}-one`, title: kind, version: '1' } });
        const { home } = await createRegistrySourcesUiHome('refresh-kinds', {
            source: { id, url, title: 'Acme', format: 'happier-catalog', kinds: ['workflow'], enabled: true, addedAt: 1 },
            external: async candidate => candidate === url
                ? Response.json({ v: 1, kind: 'happier-catalog', items: [summary('workflow'), summary('theme')] }) : null });
        const screen = await renderScreen(<RegistrySourcesView testID="registries"
            selection={{ value: id, onChange() {}, onStale() {}, navigationBackClosesDetail: true }} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:detail:refresh-now');
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources
            .find(source => source.id === id)?.kinds).toEqual(['workflow', 'theme']));
    });

    it("shows the company catalogue as managed, without a switch, name field or removal", async () => {
        const url = 'https://plugins.example.test/catalog.json';
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn(), getElementById: () => ({}) });
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 4, organization: 'Example Co', plugins: { catalog: { url } } }) } });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        await createRegistrySourcesUiHome('organization-catalogue', { external: async candidate => candidate === url
            ? Response.json(createRegistryPluginCatalogFixture({ sourceUrl: url, entries: [{ pluginId: 'sample.plugin', title: 'Sample Plugin', botTemplates: [] }] })) : null });
        const screen = await renderScreen(<RegistrySourcesView kind="plugin" testID="registries"
            selection={{ value: deriveMarketplaceSourceId(url), onChange() {}, onStale() {}, navigationBackClosesDetail: true }} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:refresh-now')?.props.disabled).toBe(false));
        expect(screen.getTextContent()).toContain('organizationPolicy.managedBy');
        for (const control of ['enabled', 'name', 'remove']) expect(screen.findByTestId(`registries:detail:${control}`)).toBeNull();
    });

    it.each(['allowed', 'ask'] as const)('removes a registry after one in-place confirmation and keeps it when declined under %s policy', async policy => {
        const { home, sourceId } = await createRegistrySourcesUiHome(`remove-confirmation-${policy}`);
        const { storage } = await import('@/sync/domains/state/storage');
        storage.getState().applySettingsLocal({ actionsSettingsV1: setActionApprovalOverride({
            settings: storage.getState().settings.actionsSettingsV1, actionId: 'registries.sources.delete',
            surface: 'ui', approvalRequired: policy === 'ask',
        }) });
        const screen = await renderScreen(<RegistrySourcesView kind="skill" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:remove')?.props.disabled).toBe(false));
        modal.confirm.mockClear();
        modal.confirm.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('registries:detail:remove');
        await waitForHomeGovernance(() => expect(modal.confirm).toHaveBeenCalledTimes(1));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:remove')?.props.disabled).toBe(false));
        expect(readRegistrySourcesRecordV1(home.read().record.value).sources.some(source => source.id === sourceId)).toBe(true);
        expect(modal.confirm).toHaveBeenCalledTimes(1);
        modal.confirm.mockClear();
        await screen.pressByTestIdAsync('registries:detail:remove');
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources).toEqual([]));
        expect(modal.confirm).toHaveBeenCalledTimes(1);
        expect(modal.confirm.mock.calls[0]?.[2]).toMatchObject({ confirmText: 'capabilities.registries.detail.remove' });
    });

    it.each([
        { kind: 'plugin', link: 'https://unknown-format.test/source.json' },
        { kind: 'plugin', link: 'https://github.com/fixture/skills' },
        { kind: 'skill', link: 'https://unknown-format.test/source.json' },
    ] as const)('names exactly the offered $kind formats when $link is unsupported', async ({ kind, link }) => {
        await createRegistrySourcesUiHome(`unknown-${kind}-${link.includes('github') ? 'git' : 'json'}`, {
            external: async url => url.startsWith('https://unknown-format.test/') ? Response.json({ unsupported: true }) : null,
        });
        const screen = await renderScreen(<RegistrySourcesView kind={kind} initialIntent="add" testID="registries" />);
        const formats = [...new Set(screen.findAll(node => typeof node.props.title === 'string'
            && node.props.title.startsWith('capabilities.registries.add.') && typeof node.props.subtitle === 'string')
            .map(node => node.props.title))].join(', ');
        expect(formats).not.toBe('');
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', link); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        const error = () => screen.findAllByTestId('registries:add:link').find(node => 'error' in node.props)!.props.error;
        await waitForHomeGovernance(() => expect(error()).toContain('capabilities.registries.add.unknownFormat'));
        expect(error()).toContain(`formats=${formats}`);
        expect(screen.findByTestId('registries:add:submit')!.props.disabled).toBe(true);
    });

    it('withdraws source and selected-detail acquisition while its management surface is hidden', async () => {
        const { sourceId } = await createRegistrySourcesUiHome('withdrawn-management');
        const reads: string[] = [];
        const create = actionFrontDoor.createFrontDoorActionExecute;
        const observer = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
            const execute = create(...args);
            return Object.assign((...invocation: Parameters<typeof execute>) => {
                if (invocation[0] === 'registries.sources.list' || invocation[0] === 'registries.items.list') reads.push(invocation[0]);
                return execute(...invocation);
            }, { prepare: execute.prepare, confirmed: execute.confirmed });
        });
        try {
            const view = (enabled: boolean) => <RegistrySourcesView kind="skill" testID="registries" enabled={enabled}
                selection={{ value: sourceId, onChange() {}, onStale() {}, navigationBackClosesDetail: true }} />;
            const screen = await renderScreen(view(false));
            expect(reads).toEqual([]);
            await screen.update(view(true));
            await waitForHomeGovernance(() => expect(reads).toContain('registries.items.list'));
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')).not.toBeNull());
            await screen.update(view(false));
            reads.length = 0;
            await React.act(async () => { screen.pressByTestId('registries:detail:refresh-now'); });
            expect(reads).toEqual([]);
        } finally { observer.mockRestore(); }
    });
    it('says in the list which source that is on didn\'t answer, reads each once, and clears it after Retry there', async () => {
        const catalogs = ['answers', 'fails', 'off'].map(name => ({ id: `catalog-${name}`, title: `Catalog ${name}`,
            url: `https://registry.acme.test/${name}.json`, format: 'happier-catalog' as const, kinds: ['app' as const],
            enabled: name !== 'off', addedAt: 1 }));
        const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
        const records = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2,
            disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id), sources: catalogs } }] });
        let down = true;
        const reads: string[] = [];
        await createRegistrySourcesUiHome('row-outage', {
            handleRequest: async (path, init) => path.startsWith('/v1/account/entity-rows/prompt-library')
                ? records.handle(path, init) : null,
            external: async url => {
                if (!catalogs.some(source => source.url === url)) return null;
                reads.push(url);
                return down && url === catalogs[1]!.url ? new Response(null, { status: 503 })
                    : Response.json({ v: 1, kind: 'happier-catalog', items: [] });
            },
        });
        device.current = 'phone';
        onTestFinished(() => { device.current = null; });
        const view = (open: string | null) => <RegistrySourcesView kind="app" pageSheet testID="registries"
            selection={{ value: open, onChange() {}, onStale() {}, navigationBackClosesDetail: true }} />;
        const screen = await renderScreen(view(null));
        const row = (id: string, part: string) => screen.findByTestId(`registries:row:${id}:${part}`);
        await waitForHomeGovernance(() => expect(reads).toHaveLength(2));
        await waitForHomeGovernance(() => expect(row('catalog-fails', 'retry')).not.toBeNull());
        expect([...reads].sort()).toEqual([catalogs[0]!.url, catalogs[1]!.url]);
        for (const id of ['catalog-answers', 'catalog-off']) expect(row(id, 'failure')).toBeNull();
        expect(screen.getTextContent()).toContain('promptLibrary.registriesStatus.unreachable');

        // Opening it says the same from the same read.
        await screen.update(view('catalog-fails'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:refresh-now')).not.toBeNull());
        expect(screen.getTextContent()).toContain('promptLibrary.registriesStatus.unreachable');
        expect(reads).toHaveLength(2);

        await screen.update(view(null));
        down = false;
        await screen.pressByTestIdAsync('registries:row:catalog-fails:retry');
        await waitForHomeGovernance(() => expect(row('catalog-fails', 'failure')).toBeNull());
        expect(row('catalog-fails', 'retry')).toBeNull();
        expect(reads.filter(url => url === catalogs[0]!.url)).toHaveLength(1);
    });
    it('keeps a title changed on another device when the untouched field blurs', async () => {
        const { home, source, catalog } = await createRegistrySourcesUiHome('external-rename');
        const { buildPromptLibraryPhysicalKeyV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const screen = await renderScreen(<RegistrySourcesView kind="skill" testID="registries" />);
        const field = () => screen.findByTestId('registries:detail:name')!.props;
        await waitForHomeGovernance(() => expect(field().value).toBe(source.title));

        const record = home.read().record;
        const title = 'Skills for everyone';
        const response = await catalog.handle('/v1/account/entity-rows/prompt-library/registry-sources', {
            method: 'POST',
            body: JSON.stringify({ expectedRevision: home.read().revision, content: {
                t: 'plain', v: { ...record, value: {
                    ...readRegistrySourcesRecordV1(record.value), sources: [{ ...source, title }],
                } },
            } }),
        });
        expect(await response?.json()).toMatchObject({ status: 'updated' });
        const key = buildPromptLibraryPhysicalKeyV1('registry-sources');
        await React.act(async () => publishHomeAccountChange(home.home.id, [key], {
            source: 'socket', changeKinds: ['account'], entityRevisions: { [key]: home.read().revision },
        }));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(title));
        await React.act(async () => { field().onBlur(); });
        expect(field().value).toBe(title);
        expect(catalog.requests.map(request => request.key)).toEqual(['registry-sources']);
    });

    it('saves a source name once on Return, and restores enable and name through Undo after the acknowledged rows refresh', async () => {
        const savedTitles: unknown[] = [];
        const create = actionFrontDoor.createFrontDoorActionExecute;
        const observer = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
            const execute = create(...args);
            return Object.assign((...invocation: Parameters<typeof execute>) => {
                const title = (invocation[1] as { title?: unknown } | undefined)?.title;
                if (invocation[0] === 'registries.sources.update' && title !== undefined) savedTitles.push(title);
                return execute(...invocation);
            }, { prepare: execute.prepare, confirmed: execute.confirmed });
        });
        onTestFinished(() => observer.mockRestore());
        const { home, sourceId } = await createRegistrySourcesUiHome('undo-source');
        const screen = await renderScreen(<RegistrySourcesView kind="skill" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')).not.toBeNull());
        expect(collectUnexpectedRawTextNodes(screen.tree.toJSON())).toEqual([]);
        retirePresentationNotice();
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')?.props.disabled).toBe(false));
        await React.act(async () => { screen.findByTestId('registries:detail:enabled')!.props.onValueChange(false); });
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({ sources: [expect.objectContaining({ id: sourceId, enabled: false })] }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')!.props.value).toBe(false));
        expect(readPresentationNotice()?.undo).toBeDefined();
        await React.act(async () => { readPresentationNotice()!.undo!.run(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')!.props.value).toBe(true));
        await React.act(async () => { screen.findByTestId('registries:detail:name')!.props.onChangeText('Renamed skills'); });
        // Return submits the field, then the field loses focus.
        await React.act(async () => {
            const field = screen.findByTestId('registries:detail:name')!.props;
            field.onSubmitEditing?.();
            field.onBlur();
        });
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({ sources: [expect.objectContaining({ title: 'Renamed skills' })] }));
        await waitForHomeGovernance(() => expect(readPresentationNotice()?.undo).toBeDefined());
        await React.act(async () => { readPresentationNotice()!.undo!.run(); });
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({ sources: [expect.objectContaining({ title: 'Review skills' })] }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:name')!.props.value).toBe('Review skills'));
        expect(savedTitles).toEqual(['Renamed skills', 'Review skills']);
    });
    it('names the receiving host before choosing a token, applies directly, and Undo restores the previous binding', async () => {
        const outcomes: Awaited<ReturnType<ReturnType<typeof actionFrontDoor.createFrontDoorActionExecute>>>[] = [];
        const create = actionFrontDoor.createFrontDoorActionExecute;
        const observer = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
            const execute = create(...args);
            return Object.assign(async (...invocation: Parameters<typeof execute>) => {
                const result = await execute(...invocation);
                if (invocation[0] === 'registries.sources.token.set') outcomes.push(result);
                return result;
            }, execute);
        });
        onTestFinished(() => observer.mockRestore());
        const previous = { secretRef: 'happier:shared-secret:v1:previous-registry-token' };
        const { home, sourceId } = await createRegistrySourcesUiHome('token', { token: previous,
            savedSecretResourceIds: ['previous-registry-token', 'registry-token'] });
        const screen = await renderScreen(<RegistrySourcesView kind="skill" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:token')).not.toBeNull());
        expect(screen.getTextContent()).toContain('host=capabilities.registries.detail.tokenGitHubHost');
        modal.confirm.mockClear();
        modal.show.mockClear();
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:token:choose')?.props.disabled).toBe(false));
        const trigger = { measureInWindow: (_callback: unknown) => undefined };
        await React.act(async () => {
            screen.findAllByTestId('registries:detail:token:choose').find(node => typeof node.props.onPress === 'function')!.props.onPress({ currentTarget: trigger });
        });
        const props = readRegistryTokenPickerProps();
        expect(props.request.current).toBe(previous.secretRef);
        await React.act(async () => { props.onResult({ kind: 'selected', secretRef: 'happier:shared-secret:v1:registry-token' }); });
        await waitForHomeGovernance(() => expect(outcomes).toHaveLength(1));
        expect(outcomes[0], JSON.stringify(outcomes[0])).toMatchObject({ ok: true });
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({ sources: [
            expect.objectContaining({ id: sourceId, token: { secretRef: 'happier:shared-secret:v1:registry-token' } }),
        ] }));
        expect(modal.confirm).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:token:undo')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:detail:token:undo');
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({
            sources: [expect.objectContaining({ id: sourceId, token: previous })],
        }));
    });
    it('asks for a token when a registry needs one, names where it goes, and offers Add only once one is chosen', async () => {
        const { home } = await createRegistrySourcesUiHome('needs-token', { savedSecretResourceIds: ['acme-token'],
            external: async url => ['https://registry.acme.test/.claude-plugin/marketplace.json',
                'https://other.example.test/.claude-plugin/marketplace.json'].includes(url)
                ? new Response(null, { status: 401 }) : null });
        const screen = await renderScreen(<RegistrySourcesView kind="skill" initialIntent="add" testID="registries" />);
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', 'https://registry.acme.test/.claude-plugin/marketplace.json'); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:token')).not.toBeNull());
        expect(screen.getTextContent()).toContain('host=registry.acme.test');
        expect(screen.findByTestId('registries:add:submit')!.props.disabled).toBe(true);
        modal.show.mockClear();
        await screen.pressByTestIdAsync('registries:add:token:choose');
        const props = readRegistryTokenPickerProps();
        await React.act(async () => { props.onResult({ kind: 'connected', secretRef: 'happier:shared-secret:v1:acme-token' }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:submit')!.props.disabled).toBe(false));
        expect(home.read().record.value).toMatchObject({ sources: [expect.objectContaining({ title: 'Review skills' })] });
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId('registries:add:link', 'https://other.example.test/.claude-plugin/marketplace.json'); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('host=other.example.test'));
        expect(screen.findByTestId('registries:add:token')).not.toBeNull();
        expect(screen.findByTestId('registries:add:submit')!.props.disabled).toBe(true);
    });
    it('replaces and removes a private Happier catalog token while built-in picks stay read-only', async () => {
        const url = 'https://registry.acme.test/catalog.json';
        const previous = { secretRef: 'happier:shared-secret:v1:previous-registry-token' };
        const nextRef = 'happier:shared-secret:v1:registry-token';
        const { home, sourceId } = await createRegistrySourcesUiHome('private-catalog-token', {
            source: { id: deriveMarketplaceSourceId(url), url, title: 'Acme catalog', format: 'happier-catalog',
                kinds: ['plugin'], enabled: true, addedAt: 1, token: previous },
            savedSecretResourceIds: ['previous-registry-token', 'registry-token'],
        });
        const screen = await renderScreen(<RegistrySourcesView kind="plugin" testID="registries" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:name')?.props.value).toBe('Acme catalog'));
        expect(screen.findByTestId('registries:detail:token')).not.toBeNull();
        expect(screen.getTextContent()).toContain('host=registry.acme.test');
        modal.show.mockClear();
        modal.confirm.mockClear();
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:token:choose')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:detail:token:choose');
        const picker = readRegistryTokenPickerProps;
        expect(picker().request.current).toBe(previous.secretRef);
        await React.act(async () => { picker().onResult({ kind: 'selected', secretRef: nextRef }); });
        await waitForHomeGovernance(() => expect(home.read().record.value).toMatchObject({
            sources: [expect.objectContaining({ id: sourceId, token: { secretRef: nextRef } })],
        }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:token:choose')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('registries:detail:token:remove');
        await waitForHomeGovernance(() => {
            const value = readRegistrySourcesRecordV1(home.read().record.value);
            expect(value.sources[0]?.id).toBe(sourceId);
            expect(value.sources[0]?.token).toBeUndefined();
        });
        expect(modal.confirm).not.toHaveBeenCalled();
        await screen.update(<RegistrySourcesView kind="plugin" testID="registries" selection={{
            value: HAPPIER_PICKS_SOURCE_ID, onChange() {}, onStale() {}, navigationBackClosesDetail: true,
        }} />);
        await waitForHomeGovernance(() => expect(screen.findByType(CapabilityDetailHeader).props.title).toBe('capabilities.registries.format.happierCatalog'));
        expect(screen.findByTestId('registries:detail:token')).toBeNull();
        expect(screen.findByTestId('registries:detail:name')).toBeNull();
    });
    describe('on a phone page that owns the open source in its route', () => {
        afterEach(() => { device.current = null; });
        const measure = async (screen: Awaited<ReturnType<typeof renderScreen>>, width: number) => {
            const nodes = screen.root.findAll(node => typeof node.props.onLayout === 'function'
                && typeof node.props.testID === 'string' && node.props.testID.startsWith('registries'));
            await React.act(async () => {
                for (const node of nodes) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } });
            });
        };
        const onStale = vi.fn();
        const view = (value: string | null, navigationBackClosesDetail = true) => <RegistrySourcesView kind="skill" testID="registries"
            selection={{ value, onChange: vi.fn(), onStale, navigationBackClosesDetail }} />;
        it('rests on the list until the route names a source, then shows it as the page with no Back of its own', async () => {
            device.current = 'phone';
            const { sourceId } = await createRegistrySourcesUiHome('phone-route');
            const screen = await renderScreen(view(null));
            await measure(screen, 390);
            expect(screen.findByTestId('registries:detail:enabled')).toBeNull();
            await screen.update(view(sourceId));
            await measure(screen, 390);
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')).not.toBeNull());
            expect(screen.findByTestId('registries:detail-pane:back')).toBeNull();
        });
        it('falls back to the list, and asks the route to drop it, for an id the Account no longer has', async () => {
            device.current = 'phone';
            const { sourceId } = await createRegistrySourcesUiHome('phone-stale-route');
            onStale.mockClear();
            const screen = await renderScreen(view('removed-source'));
            await measure(screen, 390);
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:list')).not.toBeNull());
            expect(screen.findByTestId('registries:detail:enabled')).toBeNull();
            expect(onStale).toHaveBeenCalledTimes(1);
            await screen.update(view(sourceId));
            await measure(screen, 390);
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')).not.toBeNull());
        });
        it('keeps the in-content Back where the navigation does not close the pushed detail', async () => {
            device.current = 'phone';
            const { sourceId } = await createRegistrySourcesUiHome('phone-route-own-back');
            const screen = await renderScreen(view(sourceId, false));
            await measure(screen, 390);
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:detail:enabled')).not.toBeNull());
            expect(screen.findByTestId('registries:detail-pane:back')).not.toBeNull();
        });
        it('keeps its own Back where the host page does not own the selection', async () => {
            device.current = 'phone';
            await createRegistrySourcesUiHome('phone-own-back');
            const screen = await renderScreen(<RegistrySourcesView kind="skill" initialIntent="add" testID="registries" />);
            await measure(screen, 390);
            await waitForHomeGovernance(() => expect(screen.findByTestId('registries:add:link')).not.toBeNull());
            expect(screen.findByTestId('registries:detail-pane:back')).not.toBeNull();
        });
    });
});
