import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, createDeferred, createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const routeMock = vi.hoisted(() => ({ resetParams: () => {}, push: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const boundary = createExpoRouterMock({ pathname: '/plugins', params: { view: 'installed' } });
    routeMock.resetParams = boundary.resetParams;
    routeMock.push = boundary.spies.push;
    return boundary.module;
});
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { InstalledPage } = await import('./InstalledPage');
const { t } = await import('@/text');
const { MachineInventoryBlock } = await import('@/components/machines/page/MachineInventoryBlock');
const { storage } = await import('@/sync/domains/state/storage');
const { useManagedInventory } = await import('./useManagedInventory');
const { renderHook } = await import('@/dev/testkit');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { refreshMcpServerCatalog } = await import('@/sync/engine/settings/mcpServerCatalogEngine');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
function Boundary({ children }: React.PropsWithChildren) { return <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary>; }

afterEach(async () => { standardCleanup(); routeMock.resetParams(); await account.reset(); rpc.reset(); });

it.each(['machine group', 'machine filter'])('opens an Installed plugin in Settings on the viewed machine from a %s', async mode => {
    const { router } = await import('expo-router');
    const { buildPluginDetailRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { createInstalledPluginCapabilityFixture } = await import('@/dev/testkit/fixtures/pluginCapabilityFixtures');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { PluginDetailRoute } = await import('@/components/settings/plugins/detail/PluginDetailRoute');
    const { MachineAdministrationContextBar } = await import('@/components/settings/machines/MachineAdministrationContextBar');
    const serverIdentityId = 'srv_installed_plugin_entry';
    const machines = ['looked-at', 'remembered'].map((id, index) => createMachineFixture({
        id, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!, displayName: index === 0 ? 'Viewed computer' : 'Remembered computer' },
    }));
    await account.restore({ serverIdentityId, machines });
    const scope = storage.getState().settingsScope!;
    const viewed = { serverId: serverIdentityId, machineId: machines[0]!.id };
    const viewedKey = inventoryMachineKey(scope, { serverIdentityId, machineId: viewed.machineId });
    const plugin = createInstalledPluginCapabilityFixture({ pluginId: 'example.installed', title: 'Installed plugin' });
    rpc.intercept('capabilities.detect', () => ({ protocolVersion: 1, results: {
        'tool.plugins': { ok: true, checkedAt: 1, data: { installedPlugins: [plugin] } },
    } }));
    await act(async () => {
        await account.selectMachine(scope.serverId, machines[1]!.id, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins);
        if (mode === 'machine group') router.setParams({ group: 'machine' });
        else router.setParams({ filters: JSON.stringify({ machine: { include: [viewedKey], exclude: [] } }) });
        storage.setState({ isDataReady: true });
    });
    const inventory = await renderHook(() => useManagedInventory({ scope, machine: null, projectKey: null, presented: true }), { wrapper: Boundary });
    await vi.waitFor(() => expect(inventory.getCurrent().families.plugin.coverage).toBe('available'));
    await act(async () => { replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 2,
        intentReads: [], snapshots: [], inventoryComplete: true,
        materializations: machines.map(machine => ({
            serverIdentityId, machineId: machine.id, materializationId: machine.id, pluginId: plugin.pluginId,
            version: '1.0.0', sourceClass: 'localPath', portableRelease: false, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: 1,
        })) } }); });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    const section = mode === 'machine group' ? viewedKey : 'plugin';
    const row = `store.installed.section.${section}.row.${serverAccountScopedResourceKey(scope, 'plugin', plugin.pluginId)}`;
    await waitForHomeGovernance(() => expect(page.findHostByTestId(row)).not.toBeNull());
    await page.pressByTestIdAsync(row);
    const href = routeMock.push.mock.calls.at(-1)?.[0];
    expect(href).toEqual(buildPluginDetailRoute('settings', plugin.pluginId, null, undefined, viewed));
    await page.unmount();
    await inventory.unmount();
    const settings = await renderScreen(<DestinationInstanceHost tabId="installed-plugin" ref={{ kind: 'plugins', params: href.params }}
        pathname={href.pathname} focused visible navigation={{ push: () => {}, pushRetainingCurrent: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
        <PluginDetailRoute />
    </DestinationInstanceHost>);
    await waitForHomeGovernance(() => {
        expect(settings.getTextContent()).toContain('Installed plugin');
        const bar = settings.findAllByType(MachineAdministrationContextBar)
            .find(node => node.props.testIDPrefix === 'settings.plugins.detail.administration.target');
        expect(bar?.props.selection.selectedTarget).toEqual({ serverIdentityId, machineId: viewed.machineId });
    });
});

it('keeps desktop Installed visibly loading while an inventory family is unresolved', async () => {
    const gate = createDeferred<void>();
    onTestFinished(() => gate.resolve());
    const home = await account.restore({ serverIdentityId: 'srv_installed_cold', machines: [] });
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, { body: {
        status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } },
    }, respondAfter: gate.promise });
    const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    expect(screen.findByTestId('store.installed.loading')).not.toBeNull();
});

it('waits for the saved Machine filter on a cold link, then distinguishes removal', async () => {
    const { router } = await import('expo-router');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const serverIdentityId = 'srv_installed_cold_filter';
    const machine = createMachineFixture({
        id: 'cold-target', metadata: { ...createMachineFixture().metadata!,
            displayName: 'Cold target', agentInventory: { checkedAt: 1, installedAgentIds: ['codex'] } },
    });
    const home = await account.restore({ serverIdentityId, machines: [] });
    const scope = storage.getState().settingsScope!;
    const key = inventoryMachineKey(scope, { serverIdentityId, machineId: machine.id });
    await act(async () => {
        storage.setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, [scope.serverId]: 'loading' } }));
        router.setParams({ filters: JSON.stringify({ machine: { include: [key], exclude: [] } }) });
    });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    expect(page.findByTestId('store.installed.loading')).not.toBeNull();
    expect(page.findByTestId('store.installed.coverage.unavailable')).toBeNull();
    await act(async () => { await account.publishMachines(home.serverId, [machine]); });
    const row = `store.installed.section.agent.row.${serverAccountScopedResourceKey(scope, 'agent', 'machineAgent', 'codex')}`;
    await waitForHomeGovernance(() => expect(page.findHostByTestId(row)).not.toBeNull());
    await act(async () => { await account.publishMachines(home.serverId, []); });
    await waitForHomeGovernance(() => {
        expect(page.findAllByTestId('store.installed.coverage.unavailable').some(node =>
            String(node.props.diagnosticCode).includes('missingMachine'))).toBe(true);
    });
    expect(page.findByTestId('store.installed.loading')).toBeNull();
    expect(page.findAllByTestId('store.installed.searchPartial').some(node =>
        node.props.primaryAction?.label === t('storeInstalled.clear'))).toBe(true);
});

it('keeps the active Machine filter clearable when only an included skill remains', async () => {
    const { InstalledBody } = await import('./InstalledPage');
    const { FilteredManagedInventorySections } = await import('./ManagedInventorySections');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const { createSkillsSurfaceItem } = await import('@/dev/testkit/harness/skillsSurfaceHarness');
    const { ItemList } = await import('@/components/ui/lists/ItemList');
    const serverIdentityId = 'srv_inventory_included_only';
    const machine = { serverIdentityId, machineId: 'filtered' };
    await account.restore({ serverIdentityId, machines: [createMachineFixture({ id: machine.machineId })] });
    const scope = storage.getState().settingsScope!;
    const input = { scope, machine, projectKey: null };
    const field = { label: 'Filter', icon: 'board' as const, valueLabel: (value: string) => value };
    const fields = { kind: field, status: field, machine: field, project: field };
    const empty = { rows: [], coverage: 'available' } as const;
    const navigation = { hasNextPage: false, hasPreviousPage: false, nextPage() {}, previousPage() {}, refresh: async () => {} };
    const rows = [{ kind: 'skill' as const, key: 'included', scope, reach: [],
        native: createSkillsSurfaceItem('happier:hatch-pet', { name: 'hatch-pet', provenance: { kind: 'first_party' } }) }];
    const inventory: import('./useManagedInventory').ManagedInventoryView = {
        rows, attention: [], noticeSource: null, coverage: 'complete', loading: false,
        families: { app: { ...empty, navigation }, theme: { ...empty, appliesToScope: true },
            asset: { ...empty, appliesToScope: true }, browserExtension: empty, mcpServer: empty, agent: empty,
            provider: empty, plugin: empty, software: empty, skill: { ...empty, rows } },
        operationalFamilies: { watchedService: empty, configuredCheck: empty,
            configuredBackup: { ...empty, navigation } },
    };
    function FilteredPage() {
        const [query, setQuery] = React.useState('');
        const [filters, setFilters] = React.useState<import('@/components/settings/shell/settingsCollectionAdapter').SettingsCollectionFilter>(
            { machine: { include: [inventoryMachineKey(scope, machine)], exclude: [] } });
        const draft = { query, setQuery, filters, setFilters };
        return <ItemList><FilteredManagedInventorySections inventory={inventory} input={input} groupBy="kind"
            openKey={null} onOpenChange={() => {}} draft={draft} fields={fields} presented>
            {state => <InstalledBody state={state} pendingMachine={false} input={input} draft={draft} groupBy="kind" onGroupBy={() => {}} />}
        </FilteredManagedInventorySections></ItemList>;
    }
    const page = await renderScreen(<FilteredPage />);
    expect(page.findByTestId('store.installed.search')).not.toBeNull();
    expect(page.findByTestId('store.installed.empty')).toBeNull();
    await act(async () => page.changeTextByTestId('store.installed.search', 'no matching skill'));
    const noMatch = page.findAllByTestId('store.installed.noMatch').find(node => 'primaryAction' in node.props);
    expect(noMatch?.props.primaryAction.label).toBe(t('storeInstalled.clear'));
    await act(async () => noMatch!.props.primaryAction.onPress());
    expect(page.findByTestId('store.installed.empty')).toBeNull();
    expect(page.findByTestId('store.installed.search')).not.toBeNull();
    // Its section says where it comes from; the row says what it is, by a name a person reads.
    const row = page.findAllByTestId('store.installed.section.included.row.included').find(node => 'qualifier' in node.props);
    expect(row?.props).toMatchObject({ title: t('builtInSkills.names.hatchPet'), qualifier: t('capabilities.store.kindWord.skill') });
    expect(page.getTextContent()).not.toContain('hatch-pet');
});

it('summarizes all-Machine membership once and keeps a subset explicit in the actual Installed rows', async () => {
    const { createSkillsSurfaceHarness } = await import('@/dev/testkit/harness/skillsSurfaceHarness');
    const home = await createSkillsSurfaceHarness('https://store-every-machine.test');
    onTestFinished(() => home.dispose());
    const machines = ['a', 'b'].map(id => createMachineFixture({ id, metadata: { ...createMachineFixture().metadata!,
        displayName: `Machine ${id}`, agentInventory: { checkedAt: 1, installedAgentIds: id === 'a' ? ['codex', 'claude'] : ['codex'] } } }));
    await act(async () => { storage.getState().applyMachines(machines, true,
        { sourceServerId: home.scope.serverId, sourceAccountId: home.scope.accountId }); });
    const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    const row = (id: string) => screen.findAllByTestId(`store.installed.section.agent.row.${serverAccountScopedResourceKey(home.scope, 'agent', 'machineAgent', id)}`)
        .find(node => 'whereSummary' in node.props);
    await vi.waitFor(() => expect(row('codex')).toBeDefined());
    expect(row('codex')!.props.whereSummary).toBe(t('storeInstalled.everyMachine'));
    expect(row('claude')!.props.whereSummary).toBe('Machine a');
    const { router } = await import('expo-router');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const serverIdentityId = getServerProfileById(home.scope.serverId)!.serverIdentityId!;
    const target = { serverIdentityId, machineId: 'b' };
    await act(async () => { router.setParams({ group: 'machine' }); });
    const id = `store.installed.section.${inventoryMachineKey(home.scope, target)}.row.${serverAccountScopedResourceKey(home.scope, 'agent', 'machineAgent', 'codex')}`;
    await screen.pressByTestIdAsync(id);
    expect(routeMock.push.mock.calls.at(-1)?.[0]).toContain(`machineId=b&serverIdentityId=${encodeURIComponent(serverIdentityId)}`);
    expect(rpc.state.requests).toHaveLength(0);
});

it('renders recorded Software and watches in Installed and shares the Software projection with its Machine door', async () => {
    const identity = 'srv_installed_page_software';
    const machine = createMachineFixture({ id: 'software-machine', metadata: {
        ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: [] },
        serviceWatchesV1: { v: 1, watches: [{ v: 1, watchId: 'database-watch', name: 'Database watch',
            adapter: { pluginId: 'example.service', localId: 'native' }, nativeResourceId: 'database', lifecyclePurpose: 'infrastructure' }] },
        setup: { version: 1, revision: 1, exclusions: [], sources: [{ kind: 'direct', setup: { toolchain: { adapterId: 'recorded-toolchain', config: 'node=22' } } }] },
    } });
    await account.restore({ serverIdentityId: identity, machines: [machine] });
    const scope = storage.getState().settingsScope!;
    const inventory = await renderHook(() => useManagedInventory({ scope, machine: null, projectKey: null, presented: true }), { wrapper: Boundary });
    await vi.waitFor(() => expect(inventory.getCurrent().families.software.rows).toHaveLength(1));
    const row = inventory.getCurrent().families.software.rows[0]!;
    const watch = inventory.getCurrent().operationalFamilies.watchedService.rows[0]!;
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    await vi.waitFor(() => expect(page.findByTestId(`store.installed.section.software.row.${row.key}`)).not.toBeNull());
    expect(page.findHostByTestId(`store.installed.section.watchedService.row.${watch.key}`)).not.toBeNull();
    expect(rpc.state.requests).toHaveLength(0);
    await page.unmount();
    const embed = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
        <MachineInventoryBlock serverId={scope.serverId} machineId={machine.id} scope={scope} />
    </PluginSurfaceFocusEligibilityProvider>);
    await vi.waitFor(() => expect(embed.findByTestId(`machine.inventory.section.installed.row.${row.key}`)).not.toBeNull());
    expect(rpc.state.requests.filter(request => request.method !== 'capabilities.detect')).toHaveLength(0);
});

it('shows one Provider attention cause on the Machine row and in Installed’s Needs you', async () => {
    const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } =
        await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
    const { countManagedInventoryToolsAttention } = await import('./inventoryAttention');
    const serverIdentityId = 'srv_installed_provider_attention';
    const machine = createMachineFixture({ id: 'provider-machine', metadata: { ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: [] } } });
    const displayName = 'Unreachable provider';
    const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: 'pc_attention', source: { kind: 'contribution', contributionKey: 'example.provider/unavailable-source' },
            role: 'named', displayName, displayNameMode: 'custom', deployment: { kind: 'external' }, revision: 1, createdAt: 1, updatedAt: 1 }],
        machineGrants: [{ v: 1, connectionId: 'pc_attention', machineId: machine.id, endpointSetFingerprint: 'retained-endpoints',
            connectionSecurityFingerprint: 'retained-security', confirmedAt: 1 }],
    });
    await account.restore({ serverIdentityId, catalog, machines: [machine] });
    const scope = storage.getState().settingsScope!;
    const inventory = await renderHook(() => useManagedInventory({
        scope, machine: { serverIdentityId, machineId: machine.id }, projectKey: null, presented: true, kinds: ['provider'],
    }), { wrapper: Boundary });
    await waitForHomeGovernance(() => expect(countManagedInventoryToolsAttention(inventory.getCurrent().attention)).toBe(1));

    const machinePage = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
        <MachineInventoryBlock serverId={scope.serverId} machineId={machine.id} scope={scope} sections={['installed']} />
    </PluginSurfaceFocusEligibilityProvider>);
    const reason = t('settingsProviders.status.sourceUnavailable');
    await waitForHomeGovernance(() => expect(machinePage.getTextContent()).toContain(displayName));
    expect(machinePage.getTextContent().split(reason)).toHaveLength(2);
    expect(machinePage.findByTestId('machine.inventory.needs')).toBeNull();
    await machinePage.unmount();

    const installed = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    await waitForHomeGovernance(() => {
        expect(installed.findByTestId('store.installed.needs')).not.toBeNull();
        expect(installed.getTextContent().split(reason)).toHaveLength(2);
    });
});

it.each([0, 4, 5])('keeps Open in Installed available with %i Machine rows', async count => {
    const machine = createMachineFixture({ id: 'preview-machine', metadata: {
        ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: [] },
        setup: { version: 1, revision: 1, exclusions: [], sources: [{ kind: 'direct', setup: { items:
            Array.from({ length: count }, (_unused, index) => ({
                kind: 'softwareRecipe', selection: { ref: { pluginId: 'example.software', recipeId: `preview-${index}`, revision: '1' }, inputs: {} },
            })) } }] },
    } });
    await account.restore({ serverIdentityId: 'srv_installed_preview', machines: [machine] });
    const scope = storage.getState().settingsScope!;
    const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>
        <MachineInventoryBlock serverId={scope.serverId} machineId={machine.id} scope={scope} sections={['installed']} />
    </PluginSurfaceFocusEligibilityProvider>);
    const section = 'machine.inventory.section.installed';
    if (count > 0) await vi.waitFor(() => expect(screen.getTextContent()).toContain('preview-0'));
    if (count > 4) {
        expect(screen.findHostByTestId(`${section}.all`)).not.toBeNull();
        expect(screen.findHostByTestId('machine.inventory.openInInstalled')).not.toBeNull();
        await screen.pressByTestIdAsync(`${section}.all`);
        expect(screen.findHostByTestId(`${section}.fewer`)).not.toBeNull();
    }
    await screen.pressByTestIdAsync('machine.inventory.openInInstalled');
    expect(routeMock.push.mock.calls.at(-1)?.[0]).toContain(machine.id);
});

it('shows each grouped recipe’s recorded presence, including a computer that has never reported it', async () => {
    const serverIdentityId = 'srv_installed_presence';
    const ref = { pluginId: 'example.software', recipeId: 'owned', revision: '1' };
    const machines = (['satisfied', 'drifted', null] as const).map((status, index) => createMachineFixture({
        id: `software-${index}`, activeAt: Date.now(), metadata: { ...createMachineFixture().metadata!,
            agentInventory: { checkedAt: 1, installedAgentIds: [] },
            setup: { version: 1, revision: 1, exclusions: [], sources: [{ kind: 'direct', setup: {
                items: [{ kind: 'softwareRecipe', selection: { ref, inputs: {} } }],
            } }] },
        }, daemonState: status ? { status: 'running', setup: { version: 1, desiredRevision: 1, status, recipes: [{ ref, status, steps: [] }] } } : null,
    }));
    await account.restore({ serverIdentityId, machines });
    const scope = storage.getState().settingsScope!;
    const { router } = await import('expo-router');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const { CapabilityRow } = await import('@/components/capabilities/row/CapabilityRow');
    const inventory = await renderHook(() => useManagedInventory({ scope, machine: null, projectKey: null, presented: true }), { wrapper: Boundary });
    await waitForHomeGovernance(() => {
        expect(inventory.getCurrent().families.software.rows[0]?.installations.map(installation =>
            'observation' in installation ? installation.observation?.status : undefined)).toEqual(['satisfied', 'drifted', undefined]);
    });
    const rowKey = inventory.getCurrent().families.software.rows[0]!.key;
    router.setParams({ group: 'machine' });
    const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    const label = (machineId: string) => {
        const group = inventoryMachineKey(scope, { serverIdentityId, machineId });
        return screen.findAllByType(CapabilityRow).find(node => node.props.testID === `store.installed.section.${group}.row.${rowKey}`)?.props.lead;
    };
    await waitForHomeGovernance(() => {
        expect(label('software-0'), screen.getTextContent()).toBe(t('deps.ui.installed'));
        expect(label('software-1')).toBe(t('machinePresets.setup.tab.recipeDrifted'));
        expect(label('software-2')).toBe(t('machinePresets.setup.tab.recipeUnchecked'));
    });
    expect(screen.findByTestId('store.installed.needs')).toBeNull();
});

it('names installed Software by its declared recipe and toolchain titles, never their ids', async () => {
    const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const dispose = await installRealActionExecutorModuleLoader();
    onTestFinished(dispose);
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/machine-recipes/src/manifest');
    const machine = createMachineFixture({ id: 'named-software', metadata: { ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: [] },
        setup: { version: 1, revision: 1, exclusions: [], sources: [{ kind: 'direct', setup: {
            toolchain: { adapterId: 'mise', config: 'node=22' },
            items: [{ kind: 'softwareRecipe', selection: { ref: { pluginId: PLUGIN_MANIFEST.id, recipeId: 'ffmpeg', revision: '1' }, inputs: {} } }],
        } }] },
    } });
    await account.restore({ serverIdentityId: 'srv_installed_software_names', machines: [machine] });
    const scope = storage.getState().settingsScope!;
    const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: { pluginId: PLUGIN_MANIFEST.id, desiredVersion: PLUGIN_MANIFEST.version, enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
        release: { ref: { pluginId: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            normalizedManifest: PLUGIN_MANIFEST, collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
        packageAssets: [], uiArtifacts: [] });
    await act(async () => { replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
        intentReads: [{ pluginId: PLUGIN_MANIFEST.id, response }], materializations: [], snapshots: [] } }); });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    await waitForHomeGovernance(async () => { await flushHookEffects(); expect(page.getTextContent()).toContain('FFmpeg'); });
    expect(page.getTextContent()).toContain('Mise');
    expect(page.getTextContent()).not.toMatch(/\bffmpeg\b|\bmise\b/);
});

it.each([
    { count: 2, outcome: 'approval', grouped: false },
    { count: 2, outcome: 'approval', grouped: true },
    { count: 1, outcome: 'cancel', grouped: false },
    { count: 1, outcome: 'refused selection change', grouped: false },
    { count: 1, outcome: 'failed selection change', grouped: false },
    { count: 1, outcome: 'password before the receipt', grouped: false },
])('reviews removal of one explicit installed Software Machine ($count installations, $outcome, grouped=$grouped)', async ({ count, outcome, grouped }) => {
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { ExternalActionRequestEnvelopeV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema,
        ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { PluginProjectedMachineRecipeEntryV1Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { getMachineSetupDesiredV1, machineSetupItemKeyV1 } = await import('@happier-dev/protocol/machines/setup/machineSetupSourcesV1');
    const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
    const { createCombinedMachineSetupActionDeps } = await import('../../../../../cli/src/machines/setup/composeMachineSetup');
    const { prepareMachineSetupPlanV1, MachineSetupLocalPlanInputV1Schema } = await import('../../../../../cli/src/machines/setup/prepareMachineSetupPlan');
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const dispose = await installRealActionExecutorModuleLoader();
    onTestFinished(dispose);
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('software-removal');
    onTestFinished(() => show.mockRestore());
    const item = { kind: 'softwareRecipe' as const, selection: {
        ref: { pluginId: 'example.software', recipeId: 'owned', revision: '1' }, inputs: {},
    } };
    const { default: sodium } = await import('libsodium-wrappers');
    const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    await sodium.ready;
    const installationKey = sodium.crypto_sign_seed_keypair(new Uint8Array(32).fill(23));
    const sources = [{ kind: 'direct' as const, setup: { items: [item] } }];
    const sourceFacts = { direct: { firstPresence: { [machineSetupItemKeyV1(item)]: 'absent' as const } } };
    const machines = ['software-a', 'software-b'].slice(0, count).map(id => createMachineFixture({ id, activeAt: Date.now(), installationPublicKey: encodeBase64(installationKey.publicKey, 'base64'), metadata: {
        ...createMachineFixture().metadata!, displayName: id,
        agentInventory: { checkedAt: 1, installedAgentIds: [] },
        setup: { version: 1, revision: 1, sources, sourceFacts, exclusions: [] },
    } }));
    const home = await account.restore({ currentAccount: true, serverIdentityId: `srv_installed_software_remove_${count}`, machines: [
        ...machines, createMachineFixture({ id: 'not-installed', metadata: { ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: [] } } }),
    ] });
    const scope = storage.getState().settingsScope!;
    const recipe = PluginProjectedMachineRecipeEntryV1Schema.parse({ id: 'example.software/owned', pluginId: 'example.software', pluginVersion: '1',
        definition: { id: 'owned', revision: '1', title: 'Owned package', software: true,
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            steps: [{ id: 'install', kind: 'command', executable: 'install-owned', args: [], check: { executable: 'test', args: ['-e', 'owned'], unsatisfiedExitCodes: [1] } }],
            removeSteps: [{ id: 'remove', kind: 'command', executable: 'remove-owned', args: [], check: { executable: 'test', args: ['!', '-e', 'owned'], unsatisfiedExitCodes: [1] } }],
        } });
    const current = await getMachineSetupDesiredV1({ read: async () => ({ status: 'ready', metadataVersion: 1,
        metadata: { setup: { version: 1, revision: 1, sources, sourceFacts, exclusions: [] } } }),
        compareAndSwap: async () => { throw new Error('Review must not write desired Software'); } });
    const planned: string[] = [];
    const deps = createActionExecutorBoundaryFixture({ machineSetupPlan: async ({ input }) => {
        if ('targets' in input) throw new Error('The native leaf receives one Machine');
        planned.push(input.machineId);
        return prepareMachineSetupPlanV1({ input: MachineSetupLocalPlanInputV1Schema.parse(input), current, readRecipes: async () => [recipe], runNative: async command => {
            if (command.executable !== 'test') throw new Error('Review must not run an effect');
            return { code: command.args.includes('!') ? 1 : 0, stdout: '', stderr: '' };
        } });
    } });
    const combined = createCombinedMachineSetupActionDeps({ readDeps: () => deps, targetPlan: deps.machineSetupPlan!,
        readHostFacts: async () => ({ machines: machines.map(machine => ({ machineId: machine.id, online: true })) }), orchestrationDirectory: '.',
        startCombined: async () => { throw new Error('Review must not start a Run'); }, waitForRun: async () => { throw new Error('Review must not await a Run'); },
        readInvocations: async () => { throw new Error('Review must not read Run invocations'); } });
    const executor = createActionExecutor({ ...deps, machineSetupPlan: combined.machineSetupPlan });
    let failReplan = false;
    account.home.answer(home.serverId, '/v1/actions/machines.setup.plan', { select: async input => {
        const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : input);
        if (failReplan && outcome === 'failed selection change') throw new Error('Home request failed');
        const execution = failReplan && outcome === 'refused selection change'
            ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }
            : await executor.execute('machines.setup.plan', envelope.input, { surface: 'ui', authority: 'present_user' });
        return { body: { v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId, execution } };
    } });
    const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
    const { readOriginalAccountActionAuthentication } = await import('@/sync/api/externalActionAccountTransport');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const captured = await captureLazyActionAccountContext(home.serverId);
    onTestFinished(() => captured.dispose());
    for (const actionId of ['machines.setup.plan', 'machines.setup.remove'] as const) {
        account.home.answer(home.serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: input => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
            if (envelope.target?.kind !== 'machine') throw new Error('Setup needs one exact Machine');
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'removal-test-authorization', binding: {
                accountId: scope.accountId, authentication: readOriginalAccountActionAuthentication(captured.credentials.token),
                serverIdentityId: captured.serverIdentityId, machineId: envelope.target.machineId, custodianAccountId: scope.accountId,
                installationId: 'test-installation', accountEncryptionMode: 'plain', actionId,
                requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            }, installationRecipient: installationRecipientAnswerFixture({ publicKey: installationKey.publicKey, secretKey: installationKey.privateKey }, 'test-installation') }) };
        } });
    }
    const removals: unknown[] = [];
    const receipt = createDeferred<void>();
    let removalRequestId: string | undefined;
    account.home.answer(home.serverId, '/v1/actions/machines.setup.remove', { select: async input => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.success ? request.data.envelope : input);
        removals.push(envelope.input);
        removalRequestId = envelope.requestId;
        if (outcome === 'password before the receipt') {
            await receipt.promise;
            return { body: { v: 1, actionId: 'machines.setup.remove', requestId: envelope.requestId,
                execution: { ok: true, result: { operationId: 'software-removal-operation' } } } };
        }
        return { body: { v: 1, actionId: 'machines.setup.remove', requestId: envelope.requestId,
            execution: { ok: true, result: { kind: 'approval_request_created', actionId: 'machines.setup.remove', artifactId: 'software-removal-approval' } } } };
    } });
    const inventory = await renderHook(() => useManagedInventory({ scope, machine: null, projectKey: null, presented: true }), { wrapper: Boundary });
    await vi.waitFor(() => expect(inventory.getCurrent().families.software.rows).toHaveLength(1));
    const row = inventory.getCurrent().families.software.rows[0]!;
    expect(row.installations.map(installation => installation.machineId)).toEqual(machines.map(machine => machine.id));
    const prefix = count === 1 ? 'machine.inventory' : 'store.installed';
    const { router } = await import('expo-router');
    const { inventoryMachineKey } = await import('./inventoryRows');
    const machineGroup = inventoryMachineKey(scope, { serverIdentityId: `srv_installed_software_remove_${count}`, machineId: 'software-b' });
    if (grouped) router.setParams({ group: 'machine' });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active>{count === 1
        ? <MachineInventoryBlock serverId={scope.serverId} machineId="software-a" scope={scope} /> : <InstalledPage />}</PluginSurfaceFocusEligibilityProvider>);
    // The Machine door groups Software under its Installed section (Agents & tools, lab b4).
    const id = `${prefix}.section.${count === 1 ? 'installed' : grouped ? machineGroup : 'software'}.row.${row.key}`;
    await vi.waitFor(() => expect(page.findByTestId(id)).not.toBeNull());
    if (grouped) {
        const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
        await page.pressByTestIdAsync(id);
        expect(routeMock.push).toHaveBeenLastCalledWith(machinePageHref({ door: 'rail',
            target: { serverId: scope.serverId, machineId: 'software-b' }, tab: { id: 'setup' } }));
    }
    // Removal sits behind the row's "…" menu (J50), not inline on the row.
    expect(page.findAllHostsByTestId(`${id}.remove`)).toHaveLength(0);
    expect(page.findAllHostsByTestId(`${id}.more`)).toHaveLength(1);
    expect(planned).toEqual([]);
    await page.pressByTestIdAsync(`${id}.more`);
    await page.pressByTestIdAsync(`${id}.remove`);
    const config = show.mock.calls[0]![0];
    const close = vi.fn();
    function PresentedModal() {
        const [chrome, setChrome] = React.useState<import('@/modal/types').CustomModalChromeConfig | null>(null);
        // Match CustomModal's content identity: publishing chrome must not rerender its content.
        const content = React.useMemo(() => <config.component {...config.props} onClose={close} setChrome={setChrome} />, []);
        return <>{content}{chrome?.kind === 'card' ? chrome.footer : null}</>;
    }
    const modal = await renderScreen(<PresentedModal />);
    if (grouped) expect(modal.findByTestId('store.software.review.machine')).toBeNull();
    if (count > 1 && !grouped) {
        const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
        const { filter: picker } = modal.findByType(SelectionListFilterChip).props;
        expect(picker.options.map((entry: { id: string }) => entry.id).sort()).toEqual(['software-a', 'software-b']);
        expect(picker.options.every((entry: { disabled?: boolean }) => !entry.disabled)).toBe(true);
        expect(picker.selectedId).toBeNull();
        expect(picker.muted).toBe(true);
        expect(picker.valueLabel).toBeTruthy();
        expect(planned).toEqual([]);
        await act(async () => { picker.onChange('software-b'); });
    }
    const selected = count === 1 ? 'software-a' : 'software-b';
    const { MachineSetupPlanReview } = await import('@/components/settings/machines/managed/MachineSetupPlanReview');
    await waitForHomeGovernance(async () => { await flushHookEffects(); expect({
        reviews: modal.findAllByType(MachineSetupPlanReview).length,
        error: modal.findByTestId('store.software.review.error')?.props.diagnosticCode,
        planned,
    }, JSON.stringify({ actionPaths: account.home.requests.filter(request => request.path.includes('machines.setup')).map(request => request.path), text: modal.getTextContent() })).toMatchObject({ reviews: 1, error: undefined, planned: expect.arrayContaining([selected]) }); });
    expect(new Set(planned)).toEqual(new Set([selected]));
    expect(modal.findByType(MachineSetupPlanReview).props.prepared.input).toMatchObject({ machineId: selected, removeItemKeys: [machineSetupItemKeyV1(item)] });
    const switchId = `store.software.review.remove.${selected}.${machineSetupItemKeyV1(item)}.switch`;
    expect(modal.findByTestId(switchId)?.props.value).toBe(true);
    expect(modal.findByType(MachineSetupPlanReview).props.prepared.input.removalPlans[0].plan.steps[0].executable).toBe('remove-owned');
    const reviewedInput = modal.findByType(MachineSetupPlanReview).props.prepared.input;
    if (outcome === 'password before the receipt') {
        const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
        const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { actionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationRuntime');
        onTestFinished(() => { actionOperationStore.reset(); actionOperationPresentationCoordinator.reset(); });
        // The window loads its content on demand; loading it here keeps a busy computer out of the wait below.
        await import('@/components/inbox/actionOperations/ActionOperationDetailModal');
        try {
            await modal.pressByTestIdAsync('store.software.review.remove');
            await waitForHomeGovernance(() => expect(removals).toEqual([reviewedInput]));
            const operation = ActionOperationSnapshotV1Schema.parse({
                version: 1, operationId: 'software-removal-operation', requestId: removalRequestId,
                revision: 3, actionId: 'machines.setup.remove', state: 'running',
                scope: { accountId: scope.accountId, machineId: selected }, title: 'Remove software',
                createdAt: 1_000, startedAt: 1_001, cancellation: 'supported',
                domainRef: { kind: 'machineSetup', serverId: home.serverId, machineId: selected,
                    setupTask: { id: 'removal-task', taskKind: 'machine.setup.remove.v1',
                        prompt: { kind: 'sudo.password', adminUsername: 'ops.admin' } } },
            });
            await act(async () => {
                await consumeActionOperationSnapshotPush({
                    update: { type: 'action-operation-updated', machineId: selected, content: { t: 'plain', v: operation } },
                    accountEncryptionMode: 'plain', accountId: scope.accountId, sourceServerId: home.serverId,
                    store: actionOperationStore, readSnapshot: async () => ({ kind: 'found', operation }),
                    onSnapshot: actionOperationPresentationCoordinator.observe,
                });
            });
            expect(show).toHaveBeenCalledTimes(2);
            const detail = show.mock.calls[1]![0];
            expect(detail.props).toMatchObject({ serverId: home.serverId, operationId: 'software-removal-operation' });
            const details = await renderScreen(<detail.component {...detail.props} onClose={() => {}} />);
            await waitForHomeGovernance(() => {
                expect(details.findHostByTestId('action-operation-sudo-password')?.props.secureTextEntry).toBe(true);
            });
        } finally {
            receipt.resolve();
        }
        await waitForHomeGovernance(() => expect(close).toHaveBeenCalledOnce());
        expect(show).toHaveBeenCalledTimes(2);
    } else if (count > 1) {
        expect(removals).toEqual([]);
        await modal.pressByTestIdAsync('store.software.review.remove');
        await waitForHomeGovernance(() => expect(removals).toEqual([reviewedInput]));
        expect(removals[0]).toMatchObject({ machineId: 'software-b', removeItemKeys: [machineSetupItemKeyV1(item)] });
        expect(removals[0]).not.toHaveProperty('targets');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(modal.findByTestId('store.software.review.waiting')).not.toBeNull(); });
    } else {
        const failedSelectionChange = outcome === 'refused selection change' || outcome === 'failed selection change';
        failReplan = failedSelectionChange;
        await act(async () => { modal.findByTestId(switchId)!.props.onValueChange(false); });
        if (failedSelectionChange) {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(modal.findByTestId('store.software.review.error')).not.toBeNull();
            });
            expect(modal.findByTestId('store.software.review.remove')).toBeNull();
            expect(removals).toEqual([]);

            failReplan = false;
            await modal.pressByTestIdAsync('store.software.review.retry');
        }
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(modal.findByType(MachineSetupPlanReview).props.prepared.input).toMatchObject({ removeItemKeys: [], removalPlans: [] });
        });
        if (failedSelectionChange) {
            await modal.pressByTestIdAsync('store.software.review.remove');
            await waitForHomeGovernance(() => {
                expect(removals).toEqual([expect.objectContaining({ removeItemKeys: [], removalPlans: [] })]);
            });
        } else {
            await modal.pressByTestIdAsync('store.software.review.cancel');
            expect(close).toHaveBeenCalledOnce();
            expect(removals).toEqual([]);
        }
    }
});

it('opens Browser Profile Extensions only for a Machine named by the link', async () => {
    const { router } = await import('expo-router');
    const { StoreBrowserProfileScreen } = await import('../StoreBrowserProfileScreen');
    const { buildStoreBrowserProfileRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const { BrowserProfileExtensionsSection } = await import('@/components/browser/profile/BrowserProfileExtensionsSection');
    const serverIdentityId = 'srv_store_browser_profile';
    await account.restore({ serverIdentityId, machines: ['viewed', 'remembered'].map(id =>
        createMachineFixture({ id, activeAt: Date.now() })) });
    await act(async () => {
        await account.selectMachine(storage.getState().settingsScope!.serverId, 'remembered', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins);
        router.setParams({ browserProfile: 'work' });
    });
    const page = await renderScreen(<StoreBrowserProfileScreen />);
    expect(page.findByTestId('store.browserProfile.extensions')).toBeNull();
    await page.unmount();

    const url = new URL(buildStoreBrowserProfileRoute({ serverId: serverIdentityId, machineId: 'viewed' }, 'work'), 'https://store.test');
    await act(async () => { router.setParams(Object.fromEntries(url.searchParams)); });
    const linked = await renderScreen(<StoreBrowserProfileScreen />);
    expect(linked.findAllByType(BrowserProfileExtensionsSection).map(section => ({
        machineId: section.props.machineId, profileId: section.props.profileId,
    }))).toEqual([{ machineId: 'viewed', profileId: 'work' }]);
});

it('labels a Project placement with its admitted Project name', async () => {
    const machine = createMachineFixture({ id: 'project-machine', metadata: { ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: ['codex'] } } });
    const home = await account.restore({ serverIdentityId: 'srv_inventory_project_label', machines: [machine] });
    const scope = storage.getState().settingsScope!;
    await act(async () => { applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'atlas-checkout',
        serverId: scope.serverId, machineId: machine.id, rootPath: '/work/atlas', projectKey: 'atlas',
        label: 'Atlas platform', createdAtMs: 1 }] }); });
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, servers: [{ id: 'atlas-docs', name: 'atlas-docs', transport: 'stdio',
            stdio: { command: 'docs', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }], bindings: [{ id: 'atlas-on',
            serverId: 'atlas-docs', enabled: true, target: { t: 'project', projectKey: 'atlas' }, createdAt: 1, updatedAt: 1 }] } } } });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage projectKey="atlas" /></PluginSurfaceFocusEligibilityProvider>);
    await vi.waitFor(() => expect(page.findByTestId('store.installed.section.mcpServer')).not.toBeNull());
    await page.pressByTestIdAsync('store.installed.group.project');
    expect(page.findAllByTestId('store.installed.section.atlas').find(node => typeof node.props.title === 'string')?.props.title).toBe('Atlas platform');
    const { router } = await import('expo-router');
    await act(async () => { router.setParams({ group: undefined, filters: JSON.stringify({ project: { include: ['atlas'], exclude: [] } }) }); });
    await vi.waitFor(() => expect(page.getTextContent()).toContain('Atlas platform'));
    expect(page.findByTestId('store.installed.section.atlas')).toBeNull();
    expect(rpc.state.requests).toHaveLength(0);
});

it('keeps a native failed-family reason and recovery beside retained rows and no matches through every grouping', async () => {
    const home = await account.restore({ serverIdentityId: 'srv_installed_page_coverage', machines: [] });
    const scope = storage.getState().settingsScope!;
    const available = { body: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, servers: [{ id: 'retained', name: 'retained', title: 'Retained docs', transport: 'stdio',
            stdio: { command: 'docs', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }], bindings: [] } } } };
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, available);
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    await vi.waitFor(() => expect(page.findByTestId('store.installed.section.mcpServer')).not.toBeNull());
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, { status: 503, body: { error: 'unreachable' } });
    await act(async () => { await refreshMcpServerCatalog(scope); });
    for (const group of ['kind', 'machine', 'project']) {
        if (group !== 'kind') await page.pressByTestIdAsync(`store.installed.group.${group}`);
        const failure = page.findAllByTestId('store.installed.coverage.unavailable').find(node => node.props.diagnosticCode);
        expect(failure).toBeDefined();
        expect(failure?.props.diagnosticCode.split(', ')).toContain('unreachable');
        const section = group === 'kind' ? 'mcpServer' : group === 'machine' ? 'account' : 'unassigned';
        expect(page.findByTestId(`store.installed.section.${section}.row.${serverAccountScopedResourceKey(scope, 'mcpServer', 'retained')}`)).not.toBeNull();
    }
    await act(async () => { page.changeTextByTestId('store.installed.search', 'no matching resource'); });
    expect(page.findByTestId('store.installed.noMatch')).toBeNull();
    expect(page.findByTestId('store.installed.searchPartial')).not.toBeNull();
    expect(page.findByTestId('store.installed.coverage.unavailable')).not.toBeNull();
    account.home.answer(home.serverId, `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, available);
    const failure = page.findAllByTestId('store.installed.coverage.unavailable').find(node => node.props.diagnosticCode);
    await act(async () => { await failure?.props.action.onPress(); });
    // The one unavailable line stops naming MCP servers; other kinds this harness never answers may still be named.
    const mcp = t('capabilities.store.kinds.mcpServer.title');
    await vi.waitFor(() => expect(page.findAllByTestId('store.installed.coverage.unavailable')
        .some(node => String(node.props.title ?? '').includes(mcp))).toBe(false));
    expect(rpc.state.requests).toHaveLength(0);
});

it('moves the App family by its native pages and keeps each Environment home reachable', async () => {
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1} = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const identity = 'srv_installed_page_app_pages';
    const home = await account.restore({ serverIdentityId: identity, machines: [createMachineFixture({ id: 'controller' })] });
    const scope = { ...storage.getState().settingsScope!, serverId: identity };
    const context = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => context.dispose());
    const env = (id: string) => createDeploymentEnvironmentHeaderV1({ id, contentArtifactId: `${id}-label`, projectSourceId: `${id}-source`,
        serverId: identity, controllerMachineId: 'controller', buildMachineId: 'controller' });
    const first = env('first-app');
    const second = env('second-app');
    // Page 1 holds more rows than the preview: the native page rail stays out of the closed preview.
    const firstPage = [first, ...['a', 'b', 'c', 'd'].map((suffix) => env(`first-app-${suffix}`))];
    for (const environment of [...firstPage, second]) await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.id }, body: '{}' });
    account.home.answer(home.serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const later = new URL(request.url).searchParams.get('cursor') === 'page-2';
        return { body: { ok: true, items: later ? [second] : firstPage, runtimeTargetLinks: [], coverage: 'complete',
            nextCursor: later ? null : 'page-2' } };
    } });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><Boundary><InstalledPage /></Boundary></PluginSurfaceFocusEligibilityProvider>);
    const row = (environment: typeof first) => `store.installed.section.app.row.${serverAccountScopedResourceKey(scope, 'app', environment.id)}`;
    await vi.waitFor(() => expect(page.findByTestId(row(first))).not.toBeNull());
    const shown = page.findAllByTestId(row(first)).find(node => 'description' in node.props);
    expect(shown?.props.description).toBeNull();
    expect(shown?.props.onPress).toBeTypeOf('function');
    await page.pressByTestIdAsync(row(first));
    expect(routeMock.push).toHaveBeenLastCalledWith(buildDeploymentEnvironmentHref({ serverId: identity,
        projectSourceId: first.projectSourceId, environmentId: first.id }));
    // Under the preview there is no page rail: Next would skip this page's unseen rows.
    expect(page.findByTestId('store.installed.section.app.next')).toBeNull();
    await page.pressByTestIdAsync('store.installed.section.app.all');
    // After All, the rail sits at the end with Fewer beside it, so a long page closes where it ends.
    expect(page.findByTestId('store.installed.section.app.paging.fewer')).not.toBeNull();
    await page.pressByTestIdAsync('store.installed.section.app.next');
    await vi.waitFor(() => expect(page.findByTestId(row(second))).not.toBeNull());
    expect(page.findAllByTestId(row(second)).find(node => 'onPress' in node.props)?.props.onPress).toBeTypeOf('function');
    await page.pressByTestIdAsync(row(second));
    expect(routeMock.push).toHaveBeenLastCalledWith(buildDeploymentEnvironmentHref({ serverId: identity,
        projectSourceId: second.projectSourceId, environmentId: second.id }));
    expect(page.findByTestId('store.installed.section.app.previous')).not.toBeNull();
    expect(page.findByTestId('store.installed.section.app.next')).toBeNull();
});

it('opens backup history from the configured Team App row while keeping the owning Account row unchanged', async () => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const home = await account.restore({ serverIdentityId: 'srv_installed_shared_backups', machines: [] });
    const scope = storage.getState().settingsScope!;
    const shared = createDeploymentEnvironmentHeaderV1({
        id: 'team-app', contentArtifactId: 'team-app-content', serverId: scope.serverId,
        owner: { kind: 'team', teamId: 'team' },
        capabilities: { role: 'reader', read: true, deploy: false, editData: false, manage: false,
            manageBindings: false, manageTargets: false, delete: false },
    });
    const owned = createDeploymentEnvironmentHeaderV1({
        id: 'own-app', contentArtifactId: 'own-app-content', serverId: scope.serverId,
        owner: { kind: 'account', accountId: scope.accountId },
    });
    const context = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => context.dispose());
    for (const environment of [shared, owned]) {
        const { content } = createDeploymentEnvironmentDetailV1({ environment });
        await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.id },
            body: JSON.stringify({ ...content, backup: {
                configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'open' },
                occurrenceId: 'destination', config: {}, credentialBindings: [],
                sources: [{ kind: 'volume', sourceId: 'files', service: 'app', volume: 'files', consistency: 'stopDuringCopy' }],
                ownership: { environmentId: environment.id, prefix: 'backups' }, retention: { kind: 'keepEverything' },
            } }),
        });
    }
    account.home.answer(home.serverId, '/v1/deployments/environments', { body: {
        ok: true, items: [shared, owned], runtimeTargetLinks: [], coverage: 'complete', nextCursor: null,
    } });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    const rowId = (id: string) => `store.installed.section.app.row.${serverAccountScopedResourceKey(scope, 'app', id)}`;
    const description = (id: string) => page.findAllByTestId(rowId(id)).find(node => 'description' in node.props)?.props.description;
    await waitForHomeGovernance(() => expect(page.findHostByTestId(rowId(owned.id))).not.toBeNull());
    expect(description(shared.id)).toBe('Backup configured');
    expect(page.getTextContent()).toContain('Backup configured');
    expect(page.getTextContent()).toContain(t('projects.deployments.databaseHistoryTitle'));
    expect(description(owned.id)).toBeNull();
    expect(page.findByTestId(`${rowId(owned.id)}.backupHistory`)).toBeNull();
    expect(page.findByTestId('store.installed.section.configuredBackup')).toBeNull();

    await page.pressByTestIdAsync(`${rowId(shared.id)}.backupHistory`);
    expect(routeMock.push).toHaveBeenLastCalledWith(buildDeploymentEnvironmentHref({ serverId: shared.serverId,
        projectSourceId: shared.projectSourceId, environmentId: shared.id, tab: 'settings', section: 'backups' }));
    await page.pressByTestIdAsync(rowId(shared.id));
    expect(routeMock.push).toHaveBeenLastCalledWith(buildDeploymentEnvironmentHref({ serverId: shared.serverId,
        projectSourceId: shared.projectSourceId, environmentId: shared.id }));
    await page.pressByTestIdAsync(rowId(owned.id));
    expect(routeMock.push).toHaveBeenLastCalledWith(buildDeploymentEnvironmentHref({ serverId: owned.serverId,
        projectSourceId: owned.projectSourceId, environmentId: owned.id }));
});

it('lists what is installed and leaves saved Checks, Backups and Setups to their own homes', async () => {
    const { AutomationDefinitionDetailSchema, HomeMonitorStoredAutomationDefinitionV1Schema } = await import('@happier-dev/protocol/automations/automationApiV3');
    const { HOME_MONITOR_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { DeploymentBackupConfigurationV1Schema } = await import('@happier-dev/protocol/deployments/deploymentBackupActionsV1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { FilteredManagedInventorySections } = await import('./ManagedInventorySections');
    const identity = 'srv_installed_own_kinds';
    const check = AutomationDefinitionDetailSchema.parse({
        id: 'site-up', name: 'Site up', description: null, enabled: true, targetType: null, existingSessionId: null,
        observationOnly: { kind: 'observationOnly', templateVersion: 1 }, templateVersion: 1,
        lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
        triggers: [{ id: '33333333-3333-4333-8333-333333333333', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
            kind: 'pluginEvent', eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor,
            sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
            triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({ v: 1,
                definition: { kind: 'http', target: { endpoint: 'https://site.example/ready', expectStatus: 200 },
                    intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 } })),
        }],
    });
    const machine = createMachineFixture({ id: 'shared-machine', metadata: { ...createMachineFixture().metadata!,
        agentInventory: { checkedAt: 1, installedAgentIds: [] },
        setup: { version: 1, revision: 1, exclusions: [], sources: [
            { kind: 'bundledPreset', ref: { pluginId: 'happier.machine.recipes', localId: 'web-host', revision: '1' }, setup: { items: [] } },
            { kind: 'direct', setup: { items: [] } }] } } });
    const home = await account.restore({ serverIdentityId: identity, machines: [machine], httpAnswers: {
        'POST /v3/automations/query': { body: { automations: [check], nextCursor: null } },
    } });
    const scope = storage.getState().settingsScope!;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'shop', serverId: scope.serverId,
        owner: { kind: 'account', accountId: scope.accountId }, contentArtifactId: 'shop-content' });
    const detail = createDeploymentEnvironmentDetailV1({ environment });
    detail.content.backup = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
        destinationRef: { pluginId: 'example.storage', localId: 'open' }, occurrenceId: 'destination', config: { bucket: 'recovery' },
        credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }],
        ownership: { environmentId: 'shop', prefix: 'backups' }, retention: { kind: 'keepEverything' } });
    const context = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => context.dispose());
    await context.createArtifactDocument({ artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop' }, body: JSON.stringify(detail.content) });
    account.home.answer(home.serverId, '/v1/deployments/environments', { body: {
        ok: true, items: [environment], runtimeTargetLinks: [], coverage: 'complete', nextCursor: null } });
    // Its Setup page names the attached preset, also to a person who only uses it.
    const admitted = storage.getState().machines[machine.id]!;
    await act(async () => {
        storage.getState().applyMachines([{ ...admitted, access: { role: 'use', custodian: { accountId: 'other-person', displayName: 'Other' },
            resourceMode: 'plain', accessState: 'ready' } }], false, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
        storage.setState({ isDataReady: true });
    });
    const page = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><InstalledPage /></PluginSurfaceFocusEligibilityProvider>);
    await waitForHomeGovernance(() => expect(page.findHostByTestId('store.installed.section.app')).not.toBeNull());
    await flushHookEffects();
    const inventory = page.findAllByType(FilteredManagedInventorySections)[0]!.props.inventory as ReturnType<typeof useManagedInventory>;
    expect(inventory.families.app.rows[0]?.native.backupConfigured).toBe(true);
    // Rows feed the groups, the header count and the filter's Kind values alike.
    expect(inventory.rows.map(row => row.kind).sort()).toEqual(['app']);
    expect(page.findHostByTestId('store.installed.section.setup')).toBeNull();
    expect(page.findHostByTestId('store.installed.section.configuredBackup')).toBeNull();
    expect(page.findHostByTestId('store.installed.section.configuredCheck')).toBeNull();
    expect(account.home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query')).toEqual([]);
});
