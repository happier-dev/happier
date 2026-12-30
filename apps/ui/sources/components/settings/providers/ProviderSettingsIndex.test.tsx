import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc';

import { createMachineFixture, renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import {
    createProviderConnectionViewFixture,
    createProviderConnectionsDescribeFixture,
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Text } from '@/components/ui/text/Text';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';

const route = vi.hoisted(() => ({
    params: {} as Record<string, string>,
    Outlet: null as React.ComponentType | null,
    navigations: [] as string[],
    resetParams: () => {},
}));

// Static imports reach transport consumers before the account harness is configured.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installSettingsViewCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const root = '/settings/providers';
        const record = (path: string) => {
            route.navigations.push(path);
            if (route.navigations.length > 6) throw new Error(`Providers repeatedly navigated: ${route.navigations.join(' → ')}`);
        };
        const router = createExpoRouterMock({
            pathname: root,
            params: () => route.params,
            router: {
                push: (href) => {
                    const path = String(href).replace('/(app)', '');
                    record(path);
                    router.module.router.setParams({ connectionId: path.slice(root.length + 1) || undefined });
                },
                back: () => {
                    record(root);
                    router.module.router.setParams({ connectionId: undefined });
                },
            },
        });
        route.resetParams = router.resetParams;
        // Only Expo's outlet is substituted. It mounts the route inside the real measured detail pane.
        const Stack = Object.assign(function Stack() {
            return route.Outlet ? <route.Outlet /> : null;
        }, { Screen: router.module.Stack.Screen });
        return {
            ...router.module,
            Stack,
            usePathname: () => {
                const { connectionId } = router.module.useGlobalSearchParams();
                return typeof connectionId === 'string' ? `${root}/${connectionId}` : root;
            },
        };
    },
    storage: 'real',
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

// Load real screen owners after boundary setup, outside behavior deadlines.
const providerRpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(providerRpc);
const account = createProviderSettingsAccountHarness();
const { ProviderSettingsIndex } = await import('./ProviderSettingsIndex');
const { ProviderCollectionPane } = await import('./ProviderSettingsLayout');
const { ProviderConnectionsSettingsScreen } = await import('./ProviderConnectionsSettingsScreen');
const { default: ProviderSettingsLayoutRoute } = await import('@/app/(app)/settings/providers/_layout');
const { default: ProviderSettingsIndexRoute } = await import('@/app/(app)/settings/providers/index');
const { default: ProviderConnectionRoute } = await import('@/app/(app)/settings/providers/[connectionId]');
const { useLocalSearchParams, router } = await import('expo-router');
const { useHappierCollectionIndexView } = await import('@happier-dev/plugin-ui/presentation');
const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
let currentAccountId = '';
let releaseRead: (() => void) | null = null;
let restoreCredentialRead: (() => void) | null = null;

describe('ProviderSettingsIndex', () => {
    beforeEach(async () => {
        providerRpc.reset();
        const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_provider_index' });
        currentAccountId = accountId;
        await account.publishMachines(serverId, []);
    });
    afterEach(async () => {
        releaseRead?.();
        releaseRead = null;
        restoreCredentialRead?.();
        restoreCredentialRead = null;
        standardCleanup();
        route.params = {};
        route.Outlet = null;
        route.navigations.length = 0;
        route.resetParams();
        await account.reset();
    });

    function answerPopulatedCollection() {
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_a', source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-chat'), name: 'Acme', baseUrl: 'https://models.example.test/v1', requiresApiKey: false,
            }) }, role: 'named', displayName: 'Acme', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
    }

    async function mountCollection() {
        const views: string[] = [];
        route.Outlet = function ProviderOutlet() {
            const view = useHappierCollectionIndexView();
            const { connectionId } = useLocalSearchParams();
            React.useLayoutEffect(() => {
                views.push(view);
                // Bound the loop by committed view changes, including oscillation with no URL change.
                if (views.length > 6) throw new Error(`Providers index repeatedly changed views: ${views.join(' → ')}`);
            }, [view]);
            return connectionId ? <ProviderConnectionRoute /> : <ProviderSettingsIndexRoute />;
        };
        const screen = await renderScreenWithHappierUi(<ProviderSettingsLayoutRoute />);
        const resize = async (width: number) => {
            await act(async () => {
                screen.findHostByTestId('settings-providers-layout')!.props.onLayout({
                    nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } },
                });
            });
        };
        return { screen, resize, views };
    }

    it.each([600, 390])('keeps the populated provider list at %i px', async (width) => {
        answerPopulatedCollection();
        const { screen, resize, views } = await mountCollection();
        await resize(width);
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-providers-page.providers')).not.toBeNull());
        expect(screen.findHostByTestId('settings-providers-home.providers')).toBeNull();
        expect(views).toEqual(['pending', 'list']);
        expect(route.navigations).toEqual([]);
    });

    it('opens a deep-linked provider beside its rail and returns to a working list after resizing and going back', async () => {
        answerPopulatedCollection();
        route.params = { connectionId: 'pc_a' };
        const { screen, resize } = await mountCollection();
        await resize(1440);
        await vi.waitFor(() => expect(screen.findHostByTestId('provider-connection-detail')).not.toBeNull());
        expect(screen.findHostByTestId('settings-provider-connection:pc_a')).not.toBeNull();

        await resize(600);
        expect(screen.findHostByTestId('settings-provider-connection:pc_a')).toBeNull();
        expect(screen.findHostByTestId('provider-connection-detail')).not.toBeNull();
        await act(async () => router.back());
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-providers-page.providers')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-provider-connection:pc_a');
        await vi.waitFor(() => expect(screen.findHostByTestId('provider-connection-detail')).not.toBeNull());

        await resize(1440);
        expect(screen.findHostByTestId('settings-provider-connection:pc_a')).not.toBeNull();
        expect(screen.findHostByTestId('provider-connection-detail')).not.toBeNull();
        expect(route.navigations).toEqual(['/settings/providers', '/settings/providers/pc_a']);
    });

    it('reserves the whole pane for a collection setting requested from search', async () => {
        answerPopulatedCollection();
        route.params = { setting: 'providers.custom' };
        const { screen, resize } = await mountCollection();
        await resize(1440);
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-providers-page.providers')).not.toBeNull());
        expect(screen.findHostByTestId('settings-providers-all')).toBeNull();
        await act(async () => router.setParams({ setting: undefined }));
        expect(screen.findHostByTestId('settings-providers-all')).not.toBeNull();
        expect(screen.findHostByTestId('settings-providers-home.providers')).not.toBeNull();
    });

    it('keeps a searched collection control on screen instead of landing on a detail in split layout', async () => {
        route.params = { setting: 'providers.custom' };
        const screen = await renderScreenWithHappierUi(<ProviderSettingsIndex />, 'split');
        expect(screen.findByTestId('settings-providers-screen')).not.toBeNull();
    });

    it('keeps the root home reachable for a setting outside the Providers collection', async () => {
        route.params = { setting: 'appearance.density' };
        const screen = await renderScreenWithHappierUi(<ProviderSettingsIndex />, 'split');
        await vi.waitFor(() => expect(screen.findByTestId('settings-providers-screen')).not.toBeNull());
        expect(screen.findAllByType('Redirect')).toHaveLength(0);
    });

    it('keeps one presented filter owner when a populated root reveals a setting and returns home', async () => {
        route.params = { setting: 'providers.custom' };
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_a', source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-chat'), name: 'Acme', baseUrl: 'https://models.example.test/v1', requiresApiKey: false,
            }) }, role: 'named', displayName: 'Acme', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
        const tree = () => <ProviderCollectionPane>{claimed => <>
            <Text testID={claimed ? 'provider-pane.owned' : 'provider-pane.shared'}>pane</Text>
            {claimed ? null : <ProviderConnectionsSettingsScreen variant="rail" />}
            <ProviderSettingsIndex />
        </>}</ProviderCollectionPane>;
        const screen = await renderScreenWithHappierUi(tree(), 'split');
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-provider-connection:pc_a')).not.toBeNull());
        expect(screen.findHostByTestId('provider-pane.owned')).not.toBeNull();
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            scopeAction: ({ actionId, input, context }) => invokeScopeAction(actionId, input, context),
        }));
        const get = () => executor.execute('settings.column.filter.get', {
            column: 'providers', serverId: account.serverId, accountId: currentAccountId,
        }, { surface: 'agent', serverId: account.serverId, runtimeAccountId: currentAccountId });
        expect(await get()).toMatchObject({ ok: true, result: { column: 'providers', searchQuery: '', matchedCount: 1 } });
        await screen.unmount();
        route.params = {};
        const home = await renderScreenWithHappierUi(tree(), 'split');
        await vi.waitFor(() => expect(home.getTextContent()).toContain('Acme'));
        expect(home.findHostByTestId('provider-pane.shared')).not.toBeNull();
        expect(await get()).toMatchObject({ ok: true, result: { column: 'providers', searchQuery: '', matchedCount: 1 } });
        expect(providerRpc.state.requests).toHaveLength(0);
    });

    it('shows the Account and Machine Provider projections in a visible unfocused pane', async () => {
        route.params = { setting: 'providers.custom' };
        const machine = createMachineFixture({ id: 'machine-a', kind: 'persistent', activeAt: Date.now() });
        await account.publishMachines(account.serverId, [machine]);
        await account.selectMachine(account.serverId, machine.id);
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_a', source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-chat'), name: 'Saved provider',
                baseUrl: 'https://models.example.test/v1', requiresApiKey: false,
            }) }, role: 'named', displayName: 'Saved provider', displayNameMode: 'custom',
            revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
        const pending = createDeferred<void>();
        releaseRead = pending.resolve;
        const machineProjection = createProviderConnectionsDescribeFixture({ connections: [
            createProviderConnectionViewFixture({ connectionId: 'pc_a', contributionKey: null,
                displayName: 'Machine provider', providerName: 'Machine provider', role: 'named',
                displayNameMode: 'custom', runtime: { health: 'available', modelCount: 0,
                    checkedAt: 1, endpoints: [] } }),
        ] });
        providerRpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, async () => {
            await pending.promise;
            return machineProjection;
        });
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        let setVisible: React.Dispatch<React.SetStateAction<boolean>> = () => { throw new Error('Providers pane is not mounted'); };
        function ProvidersPane() {
            const [visible, setPaneVisible] = React.useState(false);
            setVisible = setPaneVisible;
            return <DestinationInstanceContext.Provider value={{
                tabId: 'providers', ref: { kind: 'settings', params: { setting: 'providers.custom' } },
                pathname: '/settings/providers', stackOwned: true, visible, focused: false, isFocused: () => false,
            }}><ProviderSettingsIndex /></DestinationInstanceContext.Provider>;
        }
        const priorReads = account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1).length;
        const screen = await renderScreenWithHappierUi(<ProvidersPane />, 'split');
        expect(account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(priorReads);
        expect(providerRpc.state.requests).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('Saved provider');
        await act(async () => setVisible(true));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Saved provider'));
        expect(screen.getTextContent()).not.toContain('Machine provider');
        await act(async () => { pending.resolve(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Machine provider'));
        const { describeProviderConnections } = await import('@/providers/actions/client');
        const consumed = await describeProviderConnections({ machineId: machine.id, serverId: account.serverId });
        expect(DaemonProviderConnectionsDescribeResponseV1Schema.parse(consumed))
            .toMatchObject({ status: 'success', connections: [{ connectionId: 'pc_a', runtime: { modelCount: 0 } }] });
        expect(providerRpc.state.requests.map(request => ({ method: request.method, machineId: request.machineId,
            serverId: request.serverId }))).toContainEqual({
            method: RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE,
            machineId: machine.id,
            serverId: 'srv_provider_index',
        });
    });

    it('does not resurrect a deleted Account connection from the selected Machine list', async () => {
        route.params = { setting: 'providers.custom' };
        const machine = createMachineFixture({ id: 'machine-a', kind: 'persistent', activeAt: Date.now() });
        await account.publishMachines(account.serverId, [machine]);
        await account.selectMachine(account.serverId, machine.id);
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connectionTombstones: [{ v: 1, id: 'pc_deleted', contributionKey: null, lastDisplayName: 'Deleted Work', deletedAt: 2 }],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
        providerRpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, async () =>
            createProviderConnectionsDescribeFixture({ connections: [
                createProviderConnectionViewFixture({ connectionId: 'pc_deleted', contributionKey: null, displayName: 'Deleted Work' }),
                createProviderConnectionViewFixture({ connectionId: 'pc_machine_only', contributionKey: null, displayName: 'Machine only' }),
            ] }));

        const screen = await renderScreenWithHappierUi(<ProviderSettingsIndex />, 'split');
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-provider-connection:pc_machine_only')).not.toBeNull());
        expect(screen.findHostByTestId('settings-provider-connection:pc_deleted')).toBeNull();
    });

    it.each(['populated', 'empty', 'error'] as const)('shows pending Account data in the detail pane then %s, without a machine', async (result) => {
        const pending = createDeferred<void>();
        releaseRead = pending.resolve;
        if (result === 'error') {
            // Device credential access is an external Account boundary; the scope/read owners stay real.
            const credentialRead = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
            const workingRead = credentialRead.getMockImplementation()!;
            restoreCredentialRead = () => credentialRead.mockImplementation(workingRead);
            credentialRead.mockImplementation(async () => {
                await pending.promise;
                throw new Error('device credential store unavailable');
            });
        }
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: result === 'populated' ? [{ v: 1, id: 'pc_a', source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-chat'), name: 'Acme', baseUrl: 'https://models.example.test/v1', requiresApiKey: false,
            }) }, role: 'named', displayName: 'Acme', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }] : [],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            respondAfter: pending.promise, body: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } },
        });
        const screen = await renderScreenWithHappierUi(
            <ProviderCollectionPane>{claimed => <>
                <Text testID={claimed ? 'provider-pane.owned' : 'provider-pane.shared'}>pane</Text>
                <ProviderSettingsIndex />
            </>}</ProviderCollectionPane>, 'split');
        expect(screen.findByTestId('settings-providers-loading')).not.toBeNull();
        expect(screen.findHostByTestId('provider-pane.shared')).not.toBeNull();
        expect(screen.findByTestId('settings-providers-invitation')).toBeNull();
        await act(async () => { pending.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('settings-providers-loading')).toBeNull());
        if (result === 'populated') {
            expect(screen.findHostByTestId('provider-pane.shared')).not.toBeNull();
            expect(screen.findAllByType('Redirect')).toHaveLength(0);
            expect(screen.findByTestId('settings-providers-home')).not.toBeNull();
            expect(screen.findHostByTestId('settings-provider-connection:pc_a')).not.toBeNull();
            expect(screen.findByTestId('settings-providers-invitation')).toBeNull();
        } else if (result === 'empty') {
            expect(screen.findHostByTestId('provider-pane.owned')).not.toBeNull();
            expect(screen.findByTestId('settings-providers-invitation')).not.toBeNull();
        } else {
            expect(screen.findHostByTestId('provider-pane.owned')).not.toBeNull();
            expect(screen.findByTestId('settings-providers-invitation')).toBeNull();
            const retry = screen.root.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('provider-error-action:') && typeof node.props.onPress === 'function')[0];
            expect(retry).toBeDefined();
            restoreCredentialRead?.();
            account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
                body: { status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } },
            });
            await act(async () => { await retry.props.onPress(); });
            await vi.waitFor(() => expect(screen.findByTestId('settings-providers-invitation')).not.toBeNull());
        }
    });
});
