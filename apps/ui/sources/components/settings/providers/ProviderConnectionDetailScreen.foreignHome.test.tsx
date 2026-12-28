import * as React from 'react';
import { NavigationContext, useNavigation } from 'expo-router/build/react-navigation/native/index';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderConnectionV1Schema, type ProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/v1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema,
    ProviderConnectionsRowMutationV1Schema,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';

const route = vi.hoisted(() => ({ params: {} as Record<string, string>, push: vi.fn() }));
installSettingsViewCommonModuleMocks({ storage: 'real', router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => route.params, router: { push: route.push } }).module;
} });

function followRoute(href: string) {
    const url = new URL(href, 'https://app.test');
    route.params = Object.fromEntries(url.searchParams);
    return url;
}
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useIsFocused: () => true };
});
// Native recycler geometry is external; actual Detail/model rows remain real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
// Cold graph compilation is collection setup, outside the behavioral hook deadline.
await loadSyncSingletonForTests();
afterEach(async () => {
    standardCleanup();
    await account.reset();
    rpc.reset();
    route.params = {};
    route.push.mockClear();
});

function NavigationBoundary(props: React.PropsWithChildren) {
    return <NavigationContext.Provider value={useNavigation()}>{props.children}</NavigationContext.Provider>;
}

describe('Provider Detail addressed Account custody', () => {
    it('opens the Provider account from the Session’s Home and Machine', async () => {
        const connectionId = 'pc_session_link';
        const machineId = 'session-machine';
        const selectedMachine = createMachineFixture({ id: machineId, activeAt: Date.now() });
        const catalog = (displayName: string) => ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [ProviderConnectionV1Schema.parse({ v: 1, id: connectionId,
                source: { kind: 'contribution', contributionKey: 'happier.provider.openrouter/openrouter' },
                role: 'named', displayName, displayNameMode: 'custom',
                deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1 })],
        });
        await account.restore({ catalog: catalog('Focused connection'), serverIdentityId: 'srv_session_link_focused',
            machines: [selectedMachine] });
        await account.selectMachine(account.serverId, machineId);
        const peerIdentity = 'srv_session_link_peer';
        const peerServerId = await account.addHome({ name: 'Session Home', serverUrl: 'https://provider-session-peer.test',
            serverIdentityId: peerIdentity, accountId: 'peer-account', active: false, machines: [selectedMachine] });
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog('Session connection') } },
        });
        const sessionId = 'c123456789012345678901234';
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const session = createSessionFixture({ id: sessionId, serverId: peerServerId, metadata: {
            path: '/repo', host: 'Session machine', machineId, providerBindingV1: {
                v: 1, connectionId, contributionKey: null, connectionRevision: 1, protocol: 'openai-responses',
                materialization: 'engineConfig', compatibilityFingerprint: 'compatibility:v1:session',
                bindingSecurityFingerprint: 'binding-security:v1:session',
                displaySnapshot: { providerName: 'OpenRouter', connectionName: 'Session connection',
                    connectionRole: 'named', connectionDisplayNameMode: 'custom' },
            },
        } });
        getStorage().setState(state => ({ sessions: { ...state.sessions, [sessionId]: session } }));
        const { SessionConnectionAccounts } = await import('@/components/sessions/panes/SessionConnectionAccounts');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const connections = await renderScreen(<NavigationBoundary><InjectedAuthProvider credentials={account.credentials}>
            <SessionConnectionAccounts address={{ sessionId, serverId: peerServerId }} active />
        </InjectedAuthProvider></NavigationBoundary>);
        await connections.pressByTestIdAsync(`session-connections.account:${connectionId}`);
        const url = followRoute(route.push.mock.lastCall?.[0]);
        route.params.connectionId = url.pathname.split('/').at(-1)!;
        expect.soft(route.params).toMatchObject({ connectionId, serverId: peerServerId, serverIdentityId: peerIdentity, machineId });

        const { ProviderConnectionRoute } = await import('@/app/(app)/settings/providers/[connectionId]');
        const detail = await renderScreen(<NavigationBoundary><ProviderConnectionRoute /></NavigationBoundary>);
        await waitForHomeGovernance(() => expect(detail.getTextContent()).toContain('Session connection'));
        const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');
        const target = await renderHook(() => useProviderSettingsTarget());
        await waitForHomeGovernance(() => expect(target.getCurrent()).toMatchObject({ serverId: peerServerId, machineId }));
        expect(getStorage().getState().settingsScope?.serverId).toBe('srv_session_link_focused');
    });

    it('opens the saved Gateway from its Connected services Home with another Provider target selected', async () => {
        const gateway = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_gateway_home',
            source: { kind: 'contribution', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi' },
            role: 'named', displayName: 'Subscriptions gateway', displayNameMode: 'custom',
            deployment: { kind: 'managedLocal' }, gatewayPlacement: { kind: 'sessionMachine' },
            revision: 3, createdAt: 1, updatedAt: 1 });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [gateway],
        });
        await account.restore({ catalog, serverIdentityId: 'srv_gateway_active', machines: [] });
        const peerServerId = await account.addHome({ name: 'Provider target Home', serverUrl: 'https://gateway-peer.test',
            serverIdentityId: 'srv_gateway_peer', accountId: 'peer-account', active: false,
            machines: [createMachineFixture({ id: 'peer-machine', activeAt: Date.now() })] });
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'absent', revision: 0 },
        });
        await account.selectMachine(peerServerId, 'peer-machine');
        const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');
        const providerTarget = await renderHook(() => useProviderSettingsTarget());
        await waitForHomeGovernance(() => expect(providerTarget.getCurrent().machineId).toBe('peer-machine'));
        const { useConnectedServicesIndex } = await import('../connectedServices/model/useConnectedServicesIndex');
        const index = await renderHook(() => useConnectedServicesIndex({ agents: 'cached', gateways: true }));
        await waitForHomeGovernance(() => expect(index.getCurrent().gateways).toContainEqual(
            expect.objectContaining({ connectionId: gateway.id })));
        const detailRoute = index.getCurrent().gateways?.find(row => row.connectionId === gateway.id)?.detailRoute;
        if (!detailRoute) throw new Error('Expected the foreign Home gateway detail route');
        followRoute(detailRoute);
        const { ConnectedServiceGatewayPage } = await import('../connectedServices/ConnectedServiceGatewayPage');
        const screen = await renderScreen(<NavigationBoundary><ConnectedServiceGatewayPage /></NavigationBoundary>);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(gateway.displayName));
        expect(rpc.state.requests).toEqual([]);

        await screen.pressByTestIdAsync('provider-connection-models-row');
        const url = followRoute(route.push.mock.lastCall?.[0]);
        route.params.connectionId = url.pathname.split('/').at(-2)!;
        const { ProviderConnectionModelsRoute } = await import('@/app/(app)/settings/providers/[connectionId]/models');
        const models = await renderScreen(<NavigationBoundary><ProviderConnectionModelsRoute /></NavigationBoundary>);
        await waitForHomeGovernance(() => expect(models.findByTestId('provider-connection-models-header')).not.toBeNull());
    });

    it('opens the selected Home’s custom editor from Detail and saves that Home’s revision', async () => {
        const row = (displayName: string, baseUrl: string, revision: number): ProviderConnectionV1 => ProviderConnectionV1Schema.parse({
            v: 1, id: 'pc_colliding', source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-responses'), name: displayName, baseUrl, requiresApiKey: false, catalog: 'manual',
            }) }, role: 'named', displayName, displayNameMode: 'custom', revision, createdAt: 1, updatedAt: 1,
        });
        const active = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [row('Active provider', 'https://active-provider.test/v1', 1)],
            manualModelsByConnectionId: { pc_colliding: [{ id: 'active-only', addedAt: 1 }] },
        });
        await account.restore({ catalog: active, serverIdentityId: 'srv_edit_active', machines: [] });
        const peerServerId = await account.addHome({ name: 'Editor Home', serverUrl: 'https://custom-editor-peer.test',
            serverIdentityId: 'srv_edit_peer', accountId: 'peer-account', active: false });
        const peerRow = row('Peer provider', 'https://peer-provider.test/v1', 3);
        let peer = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [peerRow],
            manualModelsByConnectionId: { [peerRow.id]: [{ id: 'peer-one', addedAt: 1 }, { id: 'peer-two', addedAt: 1 }] },
            accountGrants: [{ v: 1, connectionId: peerRow.id, connectionSecurityFingerprint: 'peer-security', confirmedAt: 1 }],
        });
        let revision = 7;
        account.home.answer(peerServerId, 'GET /v2/account/settings', { body: { version: 1,
            content: { t: 'plain', v: { actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: {}, approvalWaivedSurfaces: { 'providers.connections.update': ['ui'] },
            }) } },
        } });
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: peer } } }),
        });
        account.home.answer(peerServerId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe(revision);
                if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain Account catalog');
                peer = mutation.content.v;
                revision += 1;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });
        await account.selectMachine(peerServerId, 'missing-editor-machine');
        const { ProviderConnectionDetailScreen } = await import('./ProviderConnectionDetailScreen');
        const detail = await renderScreen(<NavigationBoundary><ProviderConnectionDetailScreen connectionId={peerRow.id} /></NavigationBoundary>);
        const editAction = () => detail.findAllByTestId('provider-connection-menu')
            .flatMap(node => (node.props.actions ?? []) as Array<{ id: string; onSelect: () => void }>)
            .find(action => action.id === 'edit');
        await waitForHomeGovernance(() => expect(editAction()).toBeDefined());
        await React.act(async () => { editAction()!.onSelect(); });
        const url = followRoute(route.push.mock.lastCall?.[0]);
        route.params.connectionId = url.pathname.split('/').at(-1)!;
        const { ProviderConnectionRoute } = await import('@/app/(app)/settings/providers/[connectionId]');
        const screen = await renderScreen(<NavigationBoundary><ProviderConnectionRoute /></NavigationBoundary>);
        const field = (id: string) => screen.findAllByTestId(id).find(node => typeof node.props.onChangeText === 'function');
        await waitForHomeGovernance(() => expect(field('settings-provider-authoring-base-url')?.props.value).toBe('https://peer-provider.test/v1'));
        await React.act(async () => { field('settings-provider-authoring-name')!.props.onChangeText('Updated peer provider'); });
        await screen.pressByTestIdAsync('settings-provider-authoring-save');
        await waitForHomeGovernance(() => expect(peer.connections[0]).toMatchObject({
            id: peerRow.id, revision: 4, source: { kind: 'custom', template: { name: 'Updated peer provider' } },
        }));
        expect(account.catalogMutations).toEqual([]);
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: active } });
        expect(rpc.state.requests).toEqual([]);

        const { t } = await import('@/text');
        const count = t('settingsProvidersCollection.modelsShown', { shown: 2, total: 2 });
        expect(detail.findAllByTestId('provider-connection-header').flatMap(node => node.props.meta ?? []))
            .toContainEqual({ key: 'models', text: count });
    });

    it('edits the addressed Home’s picker visibility and retires the captured control with that Home', async () => {
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Custom source', baseUrl: 'https://custom-source.test/v1', requiresApiKey: false });
        const catalog = (displayName: string, shown: boolean) => ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_colliding', source: { kind: 'custom', template }, role: 'named',
                displayName, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            modelPickerVisibilityByConnectionId: { pc_colliding: shown },
        });
        const focused = catalog('Focused connection', false);
        await account.restore({ catalog: focused, serverIdentityId: 'srv_visibility_active', machines: [] });
        const peerServerId = await account.addHome({ name: 'Peer Home', serverUrl: 'https://visibility-peer.test',
            serverIdentityId: 'srv_visibility_peer', accountId: 'peer-account', active: false });
        let peer = catalog('Peer connection', true);
        let revision = 1;
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: peer } } }),
        });
        account.home.answer(peerServerId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe(revision);
                if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain Account catalog');
                peer = mutation.content.v;
                revision += 1;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });
        await account.selectMachine(peerServerId, 'missing-peer-machine');
        const { ProviderConnectionDetailScreen } = await import('./ProviderConnectionDetailScreen');
        const screen = await renderScreen(<NavigationBoundary>
            <ProviderConnectionDetailScreen connectionId="pc_colliding" />
        </NavigationBoundary>);
        const control = () => screen.findAllByTestId('provider-connection-picker-visibility')
            .find(node => typeof node.props.rightElement?.props?.onValueChange === 'function')
            ?.props.rightElement.props as { value: boolean; onValueChange: (value: boolean) => void } | undefined;

        await waitForHomeGovernance(() => expect(control()?.value).toBe(true));
        await React.act(async () => { control()?.onValueChange(false); });
        await waitForHomeGovernance(() => expect(control()?.value).toBe(false));
        expect(peer).toMatchObject({ modelPickerVisibilityByConnectionId: { pc_colliding: false } });
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: focused } });

        const setShown = control()!.onValueChange;
        const profiles = await import('@/sync/domains/server/serverProfiles');
        await React.act(async () => { await profiles.removeServerProfile(profiles.getServerProfileById(peerServerId)!.id); });
        await React.act(async () => { setShown(true); });
        expect(revision).toBe(2);
        expect(account.catalogMutations).toEqual([]);
    });

    it.each(['Home selection', 'peer Account replacement', 'Home removal'] as const)(
        'retires native name and manual-model drafts on %s without sending them to another Account', async change => {
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Private draft source', baseUrl: 'https://private-draft.test/v1', requiresApiKey: false });
        const catalog = (displayName: string) => ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_colliding', source: { kind: 'custom', template }, role: 'named',
                displayName, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const activeCatalog = catalog('Active Account name');
        await account.restore({ catalog: activeCatalog, serverIdentityId: 'srv_draft_active', machines: [],
            waivedActions: ['providers.connections.update', 'providers.models.manual.add'] });
        const peerUrl = 'https://draft-peer.test';
        const peerServerId = await account.addHome({ name: 'Draft peer', serverUrl: peerUrl,
            serverIdentityId: 'srv_draft_peer', accountId: 'peer-a', active: false });
        account.home.answer(peerServerId, 'GET /v2/account/settings', { body: { version: 1,
            content: { t: 'plain', v: { actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: {}, approvalWaivedSurfaces: {
                    'providers.connections.update': ['ui'], 'providers.models.manual.add': ['ui'],
                },
            }) } },
        } });
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog('Peer Account A name') } },
        });
        const [{ useProviderCatalog }, { useServerCredentialAccountScopeBinding }] = await Promise.all([
            import('@/sync/store/useProviderCatalog'), import('@/sync/domains/scope/useServerCredentialAccountScopes'),
        ]);
        const peerCatalog = await renderHook(() => {
            const { binding } = useServerCredentialAccountScopeBinding(peerServerId);
            return useProviderCatalog(binding?.scope ?? null);
        });
        await waitForHomeGovernance(() => expect(peerCatalog.getCurrent()).toMatchObject({ status: 'ready', revision: 1 }));
        await account.selectMachine(change === 'Home selection' ? account.serverId : peerServerId, 'missing-draft-machine');
        const { ProviderConnectionDetailScreen } = await import('./ProviderConnectionDetailScreen');
        const { ProviderConnectionModelsScreen } = await import('./models/ProviderConnectionModelsScreen');
        const screen = await renderScreen(<NavigationBoundary>
            <ProviderConnectionDetailScreen connectionId="pc_colliding" />
        </NavigationBoundary>);
        const modelsScreen = await renderScreen(<NavigationBoundary>
            <ProviderConnectionModelsScreen connectionId="pc_colliding" startAdding />
        </NavigationBoundary>);
        const field = (id: string) => [screen, modelsScreen].flatMap(view => view.findAllByTestId(id))
            .find(node => typeof node.props.onChangeText === 'function');
        await waitForHomeGovernance(() => expect(field('provider-manual-model-ids')).toBeDefined());
        await React.act(async () => {
            field('provider-connection-name')!.props.onChangeText('Private draft name');
            field('provider-manual-model-ids')!.props.onChangeText('private-draft-model');
        });
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const selectedProfile = profiles.getServerProfileById(change === 'Home selection' ? account.serverId : peerServerId)!;
        await React.act(async () => { await profiles.upsertServerProfile({ serverUrl: selectedProfile.serverUrl, name: 'Renamed same Account Home' }); });
        expect(field('provider-connection-name')!.props.value).toBe('Private draft name');
        expect(field('provider-manual-model-ids')!.props.value).toBe('private-draft-model');
        if (change === 'Home selection') {
            await React.act(async () => { await account.selectMachine(peerServerId, 'missing-draft-machine'); });
        } else if (change === 'peer Account replacement') {
            account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
                body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog('Peer Account B name') } },
            });
            await React.act(async () => { await account.home.switchAccount(peerServerId, 'peer-b'); });
        } else {
            await React.act(async () => { await profiles.removeServerProfile(selectedProfile.id); });
        }
        if (change === 'Home removal') {
            await waitForHomeGovernance(() => expect(screen.findByTestId('settings.providers.administration.target.state')).not.toBeNull());
            expect(field('provider-connection-name')).toBeUndefined();
            expect(field('provider-manual-model-ids')).toBeUndefined();
        } else {
            const expectedName = change === 'Home selection' ? 'Peer Account A name' : 'Peer Account B name';
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(expectedName));
            // The separate Models page reads the newly addressed Account independently of Detail.
            await waitForHomeGovernance(() => expect(field('provider-manual-model-ids')?.props.value).toBe(''));
            await React.act(async () => {
                field('provider-connection-name')!.props.onBlur?.();
                await flushHookEffects({ cycles: 2, turns: 3 });
            });
            expect({ name: field('provider-connection-name')?.props.value,
                manualModels: field('provider-manual-model-ids')?.props.value,
                writes: account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)
                    .filter(request => ProviderConnectionsRowMutationV1Schema.safeParse(request.input).success),
            }).toEqual({ name: expectedName, manualModels: '', writes: [] });
        }
        expect(account.catalogMutations).toEqual([]);
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: activeCatalog } });
        expect(rpc.state.requests).toEqual([]);
    });
    it.each(['same', 'foreign', 'removed', 'ambiguous'] as const)('preserves the selected missing %s Home instead of adopting an active colliding connection', async home => {
        const privateTitle = 'Private active Detail connection';
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Private source', baseUrl: 'https://private-models.test/v1', requiresApiKey: false });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_colliding', source: { kind: 'custom', template }, role: 'named',
                displayName: privateTitle, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const { serverId } = await account.restore({ catalog, serverIdentityId: 'srv_detail_active', machines: [] });
        const { useProviderCatalogForServer } = await import('@/sync/store/useProviderCatalog');
        const catalogReader = await renderHook(() => useProviderCatalogForServer(serverId));
        await waitForHomeGovernance(() => expect(catalogReader.getCurrent()).toMatchObject({ status: 'ready', revision: 1 }));
        const selectedServerId = home === 'same' ? serverId : await account.addHome({
            name: 'Foreign Detail Home', serverUrl: 'https://foreign-detail-home.test', accountId: 'peer-account',
            serverIdentityId: 'srv_detail_foreign', active: false,
        });
        await account.selectMachine(selectedServerId, 'missing-detail-machine');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        if (home === 'foreign') {
            const peerCatalog = ProviderConnectionsCatalogV1Schema.parse({ ...catalog,
                connections: catalog.connections.map(row => ({ ...row, displayName: 'Addressed peer Detail connection' })),
            });
            account.home.answer(selectedServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
                body: { status: 'present', revision: 1, content: { t: 'plain', v: peerCatalog } },
            });
            const [{ useProviderCatalog }, { useServerCredentialAccountScopeBinding }] = await Promise.all([
                import('@/sync/store/useProviderCatalog'), import('@/sync/domains/scope/useServerCredentialAccountScopes'),
            ]);
            const peerReader = await renderHook(() => {
                const { binding } = useServerCredentialAccountScopeBinding(selectedServerId);
                return useProviderCatalog(binding?.scope ?? null);
            });
            await waitForHomeGovernance(() => expect(peerReader.getCurrent()).toMatchObject({ status: 'ready', revision: 1 }));
        } else if (home === 'removed') {
            const selectedProfile = profiles.getServerProfileById(selectedServerId);
            expect(selectedProfile).not.toBeNull();
            await profiles.removeServerProfile(selectedProfile!.id);
            expect(profiles.resolveServerProfileForPortableIdentity('srv_detail_foreign').kind).toBe('missing');
        } else if (home === 'ambiguous') {
            // Persisted device profile storage is the genuine boundary. Keep the real
            // profile parser/resolver, including its explicitly supported ambiguity refusal.
            const [{ MMKV }, { scopedStorageId, readStorageScopeFromEnv }] = await Promise.all([
                import('react-native-mmkv'), import('@/utils/system/storageScope'),
            ]);
            const device = new MMKV({ id: scopedStorageId('server-profiles', readStorageScopeFromEnv()) });
            const persisted = JSON.parse(device.getString('server-state-v1')!) as {
                servers: Record<string, import('@/sync/domains/server/serverProfiles').ServerProfile>;
            };
            const selectedProfile = profiles.getServerProfileById(selectedServerId)!;
            persisted.servers['duplicate-foreign-profile'] = { ...selectedProfile, id: 'duplicate-foreign-profile',
                serverIdentityId: 'srv_detail_duplicate', legacyServerIds: ['srv_detail_foreign'],
                serverUrl: 'https://ambiguous-foreign-detail-home.test', canonicalServerUrl: 'https://ambiguous-foreign-detail-home.test' };
            device.set('server-state-v1', JSON.stringify(persisted));
            expect(profiles.resolveServerProfileForPortableIdentity('srv_detail_foreign').kind).toBe('ambiguous');
        }
        const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');
        const target = await renderHook(() => useProviderSettingsTarget());
        expect(target.getCurrent().selection.selectedTarget).toEqual({
            serverIdentityId: home === 'same' ? 'srv_detail_active' : 'srv_detail_foreign', machineId: 'missing-detail-machine',
        });
        expect(target.getCurrent().selection.state.kind).not.toBe('online');
        expect(target.getCurrent().selectedTargetServerMatchesActiveAccount).toBe(home === 'same');
        expect(target.getCurrent().resolveCurrentTarget()).toBeNull();
        expect(target.getCurrent().accountAddressAvailable).toBe(home === 'same' || home === 'foreign');
        const { ProviderConnectionDetailScreen } = await import('./ProviderConnectionDetailScreen');
        const screen = await renderScreen(<NavigationBoundary><ProviderConnectionDetailScreen connectionId="pc_colliding" /></NavigationBoundary>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('provider-connection-header')
            ?? screen.findByTestId('settings.providers.administration.target.state')).not.toBeNull());
        expect(account.catalogMutations).toEqual([]);
        expect(rpc.state.requests).toEqual([]);
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: catalog } });
        if (home === 'same') expect(screen.getTextContent()).toContain(privateTitle);
        else {
            expect(screen.getTextContent()).not.toContain(privateTitle);
            if (home === 'foreign') expect(screen.getTextContent()).toContain('Addressed peer Detail connection');
        }
    });

    it('forwards explicit unavailable address admission to the existing Account mutation client', async () => {
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Active mutation source', baseUrl: 'https://active-mutation.test/v1', requiresApiKey: false });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_colliding', source: { kind: 'custom', template }, role: 'named',
                displayName: 'Retained active connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const { serverId } = await account.restore({ catalog, machines: [], waivedActions: ['providers.connections.delete'] });
        const [{ useProviderActionClient }, { useProviderConnectionMutation }] = await Promise.all([
            import('@/providers/actions/useProviderActionClient'), import('@/providers/hooks/useProviderConnectionMutation'),
        ]);
        const input = { resolveTarget: () => null, serverId, refresh: async () => undefined, initiatingLifetime: null };
        const mutation = await renderHook(() => ({ ...useProviderConnectionMutation(input),
            ready: useProviderActionClient(serverId).ready }));
        await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(true));
        await React.act(async () => { await mutation.getCurrent().run({ action: 'delete', connectionId: 'pc_colliding' }); });
        expect(account.catalogMutations).toEqual([]);
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: catalog } });
        expect(mutation.getCurrent().error).toMatchObject({ code: 'provider_authorization_changed' });
        expect(rpc.state.requests).toEqual([]);
    });

    it('refuses a captured peer write after its Home is removed without adopting an active colliding connection', async () => {
        const template = buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
            name: 'Private source', baseUrl: 'https://private-models.test/v1', requiresApiKey: false });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_colliding', source: { kind: 'custom', template }, role: 'named',
                displayName: 'Private active connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        await account.restore({ catalog, serverIdentityId: 'srv_detail_active', machines: [], waivedActions: ['providers.connections.delete'] });
        const peerServerId = await account.addHome({ name: 'Peer Detail Home', serverUrl: 'https://peer-detail-home.test',
            serverIdentityId: 'srv_detail_peer', accountId: 'peer-account', active: false });
        account.home.answer(peerServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
        await account.selectMachine(peerServerId, 'missing-peer-machine');
        const [{ useProviderSettingsTarget }, { useProviderConnectionMutation }, { useProviderActionClient }, profiles] = await Promise.all([
            import('@/providers/hooks/targetMachine'), import('@/providers/hooks/useProviderConnectionMutation'),
            import('@/providers/actions/useProviderActionClient'), import('@/sync/domains/server/serverProfiles'),
        ]);
        const refresh = async () => undefined;
        const mutation = await renderHook(() => {
            const target = useProviderSettingsTarget();
            const initiatingLifetime = target.accountAddressAvailable ? undefined : null;
            return { ...useProviderConnectionMutation({ resolveTarget: target.resolveCurrentTarget,
                serverId: target.accountServerId, initiatingLifetime, refresh }),
                ready: useProviderActionClient(target.accountServerId, initiatingLifetime).ready };
        });
        await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(true));
        const capturedRun = mutation.getCurrent().run;
        await React.act(async () => { await profiles.removeServerProfile(profiles.getServerProfileById(peerServerId)!.id); });
        await mutation.rerender();
        await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(false));
        await React.act(async () => { await expect(capturedRun({ action: 'delete', connectionId: 'pc_colliding' })).resolves.toBeNull(); });
        expect(account.catalogMutations).toEqual([]);
        expect(account.readCatalogRow()).toMatchObject({ revision: 1, content: { t: 'plain', v: catalog } });
        expect(account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)
            .filter(request => ProviderConnectionsRowMutationV1Schema.safeParse(request.input).success)).toEqual([]);
        expect(rpc.state.requests).toEqual([]);
    });
});
