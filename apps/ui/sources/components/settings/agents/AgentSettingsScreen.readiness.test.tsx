import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createMachineFixture, flushHookEffects, renderHook, renderInCollectionLayout, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { storage } from '@/sync/domains/state/storageStore';
import type { CollectionConditionEdit, CollectionConditionModel } from '@happier-dev/plugin-ui/components';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import type { MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import type { ConnectSheetAccountRequest } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { BadgeGrid } from '@/components/ui/layout/BadgeGrid';
import { PLUGIN_MANIFEST as KIMI_MANIFEST } from '../../../../../../packages/plugins/kimi/src/manifest';

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string>, pathname: '/settings/agents', push: vi.fn(), replace: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => navigation.params, pathname: () => navigation.pathname,
    router: { push: navigation.push, replace: navigation.replace },
}).module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const daemon = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(daemon);
const account = createProviderSettingsAccountHarness();
const { AgentSettingsScreen } = await import('./AgentSettingsScreen');
const { AgentCollectionRail, AgentCollectionList } = await import('./collection/AgentCollectionList');
const { AgentSettingsIndex } = await import('./AgentSettingsIndex');
const { useAgentsAdministrationTargetSelection, useAgentAdministrationCatalog } = await import('./collection/useAgentAdministrationCatalog');
const { useOpenSessionReadinessRepair } = await import('@/components/sessions/readiness/SessionReadinessChecklist');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AgentDetailHeader } = await import('./detail/AgentDetailHeader');
const { CapabilityMachineTruth } = await import('@/components/capabilities/detail/CapabilityMachineTruth');
const { useSettingPreview } = await import('@/sync/store/settingsPreview');
const { useConnectedAccountPurposeDefaults } = await import('@/hooks/server/connectedServices/useConnectedAccountPurposeDefaults');
const { CapabilityRow } = await import('@/components/capabilities/row/CapabilityRow');

afterEach(async () => { standardCleanup(); navigation.params = {}; navigation.pathname = '/settings/agents'; navigation.push.mockClear(); navigation.replace.mockClear(); daemon.reset(); await account.reset(); vi.unstubAllGlobals(); });

it.each([
    ['codex', true], ['coderabbit', true], ['codex', false], ['coderabbit', false],
] as const)('shows Session identity and defaults only for the declared Session Agent: %s (Machine: %s)', async (agentId, withMachine) => {
    const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS[agentId];
    if (!declaration) throw new Error(`Missing bundled declaration ${agentId}`);
    const sessionAgent = agentId === 'codex';
    daemon.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () =>
        DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            v: 2, generation: 1, agentsById: { [agentId]: {
                id: agentId, title: agentId, identity: declaration.identity, cli: declaration.cli,
                capabilities: sessionAgent
                    ? { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } }
                    : { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } },
            } },
        } }));
    const { serverId } = await account.restore({ serverIdentityId: 'srv_agent_primary', machines: withMachine ? [
        createMachineFixture({ id: 'primary-machine', activeAt: Date.now() }),
    ] : [] });
    if (withMachine) await account.selectMachine(serverId, 'primary-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    navigation.params = { agentId, pluginId: declaration.identity.pluginId };
    const screen = await renderScreen(<AppPaneProvider><AgentSettingsScreen /></AppPaneProvider>);
    if (withMachine) await vi.waitFor(() => expect(screen.findByType(AgentDetailHeader).props.identityCurrent).toBe(true));
    const description = screen.findByType(AgentDetailHeader).props.description;
    expect(description.includes('settingsAgents.detailPage.kindCodingAgent')).toBe(sessionAgent);
    expect(description.includes('settingsAgents.detailPage.usedByNewSessions')).toBe(sessionAgent);
    expect(screen.findAll(node => node.props.title === 'settingsAgents.detailPage.sessionDefaultsTitle').length > 0).toBe(sessionAgent);
    expect(screen.findHostByTestId('settings.agents.detail.machines')).not.toBeNull();
});

it('renders local control from the current Agent declaration for a managed Kimi Session', async () => {
    const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS.kimi;
    const kimi = KIMI_MANIFEST.contributes.agents?.[0];
    if (!declaration || !kimi) throw new Error('Missing Kimi declaration');
    daemon.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () =>
        DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            v: 2, generation: 1, agentsById: { kimi: {
                id: 'kimi', title: 'Kimi', identity: declaration.identity, cli: declaration.cli, capabilities: kimi.capabilities,
            } },
        } }));
    const machine = createMachineFixture({ id: 'kimi-machine', activeAt: Date.now() });
    const { serverId } = await account.restore({ serverIdentityId: 'srv_kimi_agent', machines: [machine] });
    await account.selectMachine(serverId, machine.id, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    navigation.params = { agentId: 'kimi', pluginId: declaration.identity.pluginId };
    const screen = await renderScreen(<AppPaneProvider><AgentSettingsScreen /></AppPaneProvider>);
    const header = 'settings.agents.detail.capabilities.header';
    await vi.waitFor(() => expect(screen.findHostByTestId(header)).not.toBeNull());
    await screen.pressByTestIdAsync(header);
    const badges = screen.findByType(BadgeGrid).props.items;
    expect(badges.find((item: { id: string }) => item.id === 'localControl')).toMatchObject({
        status: 'negative', detail: 'settingsAgents.notSupported',
    });
    expect(badges.find((item: { id: string }) => item.id === 'resume')).toMatchObject({ status: 'positive' });
});

it('opens a Provider from Agents on the selected computer even when Providers has a different saved selection', async () => {
    const { installBundledProviderDeclarationsRpcBoundary } = await import('@/dev/testkit/harness/providerSettingsHarness');
    const { readMachineAdministrationTargetRouteParams } = await import('@/sync/domains/machines/administration/targetSelection');
    const providerKey = 'happier.provider.deepseek/deepseek';
    installBundledProviderDeclarationsRpcBoundary(daemon, {}, { contributionKeys: [providerKey] });
    const describe = daemon.state.interceptors.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)!;
    daemon.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async (request, next) =>
        request.machineId === 'agent-studio' ? await describe(request, next)
            : DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {}, familiesById: {} },
            }));
    const serverIdentityId = 'srv_agent_provider_route';
    const { serverId } = await account.restore({ serverIdentityId,
        machines: ['agent-studio', 'provider-laptop'].map(id => createMachineFixture({ id, activeAt: Date.now() })) });
    await account.selectMachine(serverId, 'agent-studio', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    await account.selectMachine(serverId, 'provider-laptop', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers);
    const screen = await renderInCollectionLayout(<AppPaneProvider><AgentSettingsIndex /></AppPaneProvider>, 'split');
    const provider = `settings-agents-home.models.provider.${providerKey}`;
    await vi.waitFor(() => expect(screen.findByTestId(provider)).not.toBeNull());
    await screen.pressByTestIdAsync(provider);
    const route = new URL(navigation.push.mock.lastCall?.[0], 'https://app.test');
    expect(route.pathname).toBe('/(app)/settings/providers/new');
    expect(route.searchParams.get('contributionKey')).toBe(providerKey);
    expect(readMachineAdministrationTargetRouteParams(Object.fromEntries(route.searchParams)))
        .toEqual({ serverIdentityId, machineId: 'agent-studio' });
});

it.each(['none', 'offline'] as const)('keeps the Agents root reachable with %s Machine availability and returns there from an explicit detail', async availability => {
    await account.restore({ serverIdentityId: 'srv_agent_home', machines: availability === 'offline'
        ? [createMachineFixture({ id: 'offline-agent-home', active: false, activeAt: 0 })] : [] });
    if (availability === 'offline') await account.selectMachine(account.serverId, 'offline-agent-home', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const screen = await renderInCollectionLayout(<AppPaneProvider><AgentSettingsIndex /></AppPaneProvider>, 'split');
    // Beside the column the root is the Agents home, never an automatic detail.
    await vi.waitFor(() => expect(screen.findHostByTestId('settings-agents-home')).not.toBeNull());
    expect(screen.findAllByType('Redirect')).toHaveLength(0);
    expect(daemon.state.requests).toHaveLength(0);
    await screen.update(<AppPaneProvider><AgentCollectionRail /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.findHostByTestId('settings-agents-collection.row.codex')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-agents-collection.row.codex');
    expect(navigation.push).toHaveBeenCalledWith('/(app)/settings/agents/codex?pluginId=happier.agent.codex');
    navigation.pathname = '/settings/agents/codex';
    navigation.params = { agentId: 'codex', pluginId: 'happier.agent.codex' };
    await screen.update(<AppPaneProvider><AgentCollectionRail /></AppPaneProvider>);
    await screen.pressByTestIdAsync('settings-agents-collection.all');
    expect(navigation.replace).toHaveBeenCalledWith('/(app)/settings/agents');
    expect(daemon.state.requests).toHaveLength(0);
});

it.each(['codex', 'coderabbit'] as const)('keeps Overview sign-in repair without attributing Sessions to an execution-only Agent: %s', async agentId => {
    const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS[agentId];
    if (!declaration) throw new Error(`Missing bundled declaration ${agentId}`);
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_agent_overview', machines: [
        createMachineFixture({ id: 'overview-machine', activeAt: Date.now(), metadata: {
            ...createMachineFixture().metadata!, displayName: 'Overview Machine',
            agentInventory: { checkedAt: 1, installedAgentIds: [agentId] },
        } }),
    ] });
    await account.selectMachine(serverId, 'overview-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const screen = await renderInCollectionLayout(<AppPaneProvider><AgentSettingsIndex /></AppPaneProvider>, 'split');
    await vi.waitFor(() => expect(screen.findHostByTestId('settings-agents-home')).not.toBeNull());
    await act(async () => machineAgentInventoryStore.publish(serverAccountScopedResourceKey({
        serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId,
    }, 'machine-agents', 'overview-machine'), { status: 'ready', lastCheckedAt: 2, items: [{
        agentId, title: agentId, installed: true, version: '1.0.0', latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
        platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
    }] }));
    const row = () => screen.findAllByType(CapabilityRow).find(node => node.props.testID === `settings-agents-home.needs.${agentId}`);
    await vi.waitFor(() => expect(row()).toBeDefined());
    expect(Boolean(row()?.props.description)).toBe(agentId === 'codex');
    // "Sign in" signs in here, without the Agent's page and its second "Sign in"; the row itself still opens that page.
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'agent-setup');
    navigation.push.mockClear();
    await screen.pressByTestIdAsync(`settings-agents-home.needs.${agentId}.fix`);
    await vi.waitFor(() => expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ props: { target:
        expect.objectContaining({ agent: expect.objectContaining({ agentId }), machineId: 'overview-machine', machineName: 'Overview Machine' }) } })));
    expect(navigation.push).not.toHaveBeenCalled();
    await act(async () => row()!.props.onPress());
    const destination = navigation.push.mock.calls.at(-1)?.[0];
    expect(typeof destination).toBe('string');
    const opened = new URL(destination, 'https://happier.test');
    expect(opened.pathname).toBe(`/(app)/settings/agents/${agentId}`);
    expect(opened.searchParams.get('pluginId')).toBe(declaration.identity.pluginId);
});

it('keeps Agent preference previews live without rendering for unrelated settings arrivals', async () => {
    await account.restore({ serverIdentityId: 'srv_agent_previews', machines: [] });
    vi.stubGlobal('isTauri', true);
    navigation.params = { agentId: 'codex' };
    let commits = 0;
    const screen = await renderScreen(<AppPaneProvider><React.Profiler id="agent-preferences" onRender={() => { commits++; }}>
        <AgentSettingsScreen />
    </React.Profiler></AppPaneProvider>);
    const preview = await renderHook(() => ({
        enabled: useSettingPreview('backendEnabledByTargetKey'),
        permission: useSettingPreview('sessionDefaultPermissionModeByTargetKey'),
        cliSource: useSettingPreview('backendCliSourcePreferenceByTargetKey'),
    }));
    const permission = () => screen.find(node =>
        node.props.itemTrigger?.itemProps?.testID === 'settings.agents.detail.permissionMode').props;
    await vi.waitFor(() => expect(screen.findByType(AgentDetailHeader).props.enabled?.value).toBe(true));
    const targetKey = screen.findByType(AgentDetailHeader).props.projection.backendTargetKey as string;
    await act(async () => {
        preview.getCurrent().enabled({ [targetKey]: false });
        preview.getCurrent().permission({ [targetKey]: 'read-only' });
        preview.getCurrent().cliSource({ [targetKey]: 'managed-first' });
    });
    expect(screen.findByType(AgentDetailHeader).props.enabled?.value).toBe(false);
    expect(permission().selectedId).toBe('read-only');
    expect(screen.find(node => node.props.testID === 'settings-provider-cli-source-preference' && node.props.options).props.value).toBe('managed-first');
    await act(async () => {
        preview.getCurrent().enabled(undefined);
        preview.getCurrent().permission(undefined);
        preview.getCurrent().cliSource(undefined);
        storage.getState().applySettingsLocal({ sessionDefaultPermissionModeByTargetKey: { [targetKey]: 'yolo' } });
    });
    expect(screen.findByType(AgentDetailHeader).props.enabled?.value).toBe(true);
    expect(permission().selectedId).toBe('yolo');
    await flushHookEffects();
    const baseline = commits;
    for (let index = 0; index < 25; index++) await act(async () => {
        storage.getState().applySettingsLocal({ showLineNumbers: !storage.getState().settings.showLineNumbers });
    });
    expect(commits - baseline).toBe(0);
});

it('keeps the Connected Account defaults reader still through unrelated settings arrivals', async () => {
    await account.restore({ serverIdentityId: 'srv_purpose_defaults', machines: [] });
    const counter = createRenderCommitCounter();
    await renderHook(() => {
        useRenderCommitCounter(counter);
        return useConnectedAccountPurposeDefaults(undefined, { enabled: false });
    });
    counter.reset();
    for (let index = 0; index < 25; index++) await act(async () => {
        storage.getState().applySettingsLocal({ showLineNumbers: !storage.getState().settings.showLineNumbers });
    });
    expect(counter.read()).toEqual({ renders: 0, commits: 0 });
});

it.each(['rail', 'page'] as const)('narrows the actual Agents %s through shared status and Machine conditions without reacquisition', async variant => {
    daemon.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () =>
        DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            v: 2, generation: 1, agentsById: Object.fromEntries((['codex', 'claude'] as const).map(id => {
                const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS[id];
                if (!declaration) throw new Error(`Missing bundled declaration ${id}`);
                return [id, { id, title: id, identity: declaration.identity, cli: declaration.cli,
                    capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }];
            })),
        } }));
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_agent_conditions', settings: {
        backendEnabledByTargetKey: { [resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' })]: false },
    }, machines: [createMachineFixture({ id: 'conditions-machine', activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, displayName: 'Workstation' } })] });
    await account.selectMachine(serverId, 'conditions-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    function Collection() {
        const catalog = useAgentAdministrationCatalog();
        return <AgentCollectionList variant={variant} catalog={catalog} />;
    }
    // Positioned overlays listen to the genuine browser window boundary.
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const screen = await renderScreen(<AppPaneProvider><Collection /></AppPaneProvider>);
    try {
        // Rows wait unnamed until the Machine has answered what is installed on it.
        await act(async () => machineAgentInventoryStore.publish(serverAccountScopedResourceKey({
            serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId,
        }, 'machine-agents', 'conditions-machine'), { status: 'ready', lastCheckedAt: 2, items: (['codex', 'claude'] as const).map(agentId => ({
            agentId, title: agentId, installed: true, version: '1.0.0', latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown' as const, loginSupport: 'unsupported' as const },
            platform: { supported: true }, install: { available: false, mode: 'none' as const, sizeBytes: null, guideUrl: null }, dependencies: [],
        })) }));
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-agents-collection.row.claude')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-agents-collection-filter-open');
        const editor = () => {
            const node = screen.findAll(candidate => candidate.props.filter?.testID === 'settings-agents-collection-editor')[0];
            if (!node) throw new Error('The actual shared condition editor must be mounted');
            return node.props.filter as { model: CollectionConditionModel; onChange: (edit: CollectionConditionEdit) => void };
        };
        expect(editor().model.availableFields.map(field => field.id)).toEqual(['status', 'machine']);
        expect(editor().model.availableFields.find(field => field.id === 'machine')?.valueOptions)
            .toContainEqual({ value: 'conditions-machine', label: 'Workstation' });
        const requests = daemon.state.requests.length;
        await act(async () => editor().onChange({ type: 'add', condition: { fieldId: 'status', operator: 'is', values: ['disabled'] } }));
        expect(screen.findHostByTestId('settings-agents-collection.row.codex')).not.toBeNull();
        expect(screen.findHostByTestId('settings-agents-collection.row.claude')).toBeNull();
        expect(screen.findHostByTestId('settings-agents-collection-filter-token:status')).not.toBeNull();
        // Unrelated arrivals retain the actual editor model and narrowed rows without more Machine demand.
        const retainedModel = editor().model;
        await act(async () => {
            for (let index = 0; index < 100; index++) storage.setState({ artifactsLoaded: !storage.getState().artifactsLoaded });
        });
        expect(editor().model).toBe(retainedModel);
        expect(screen.findHostByTestId('settings-agents-collection.row.claude')).toBeNull();
        await act(async () => editor().onChange({ type: 'add', condition: { fieldId: 'machine', operator: 'is', values: ['not-held'] } }));
        expect(screen.findHostByTestId('settings-agents-collection.row.codex')).toBeNull();
        await act(async () => editor().onChange({ type: 'clear' }));
        expect(screen.findHostByTestId('settings-agents-collection.row.claude')).not.toBeNull();
        expect(screen.findHostByTestId('settings-agents-collection.row.codex')).not.toBeNull();
        expect(daemon.state.requests).toHaveLength(requests);
    } finally { await screen.unmount(); vi.unstubAllGlobals(); }
});

it.each(['rail', 'page'] as const)('says once that the Machine is offline, and calls none of its Agents ready (%s)', async variant => {
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_agent_offline', machines: [
        createMachineFixture({ id: 'offline-machine', active: false, activeAt: 0, metadata: { ...createMachineFixture().metadata!, displayName: 'Workstation' } })] });
    await account.selectMachine(serverId, 'offline-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    function Collection() {
        return <AgentCollectionList variant={variant} catalog={useAgentAdministrationCatalog()} />;
    }
    const screen = await renderScreen(<AppPaneProvider><Collection /></AppPaneProvider>);
    try {
        await act(async () => machineAgentInventoryStore.publish(serverAccountScopedResourceKey({
            serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId,
        }, 'machine-agents', 'offline-machine'), { status: 'offline', lastCheckedAt: 2, items: [{
            agentId: 'codex', title: 'codex', installed: true, version: '1.0.0', latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
        }] }));
        await vi.waitFor(() => expect(screen.findHostByTestId('settings-agents-collection.row.codex')).not.toBeNull());
        const text = screen.getTextContent();
        expect(text.split('machineDetailPage.offline')).toHaveLength(2);
        for (const ready of ['capabilities.agentsHome.readyTitle', 'settingsAgents.collection.ready', 'machineAgents.signedIn']) expect(text).not.toContain(ready);
    } finally { await screen.unmount(); }
});

it('keeps held installation counts without a selected Machine or successful local check and marks incomplete totals', async () => {
    const metadata = { ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: ['codex', 'custom-acp'] } };
    await account.restore({ serverIdentityId: 'srv_unselected_held_summary', machines: [
        createMachineFixture({ id: 'known-offline', active: false, activeAt: 0, metadata }),
        createMachineFixture({ id: 'unknown-offline', active: false, activeAt: 0 }),
        createMachineFixture({ id: 'revoked-held', active: false, activeAt: 0, revokedAt: 1, metadata }),
    ] });
    const requests = daemon.state.requests.length;
    const screen = await renderScreen(<AppPaneProvider><AgentCollectionRail /></AppPaneProvider>);
    await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'settings-agents-collection.row.codex' })
        .find(node => typeof node.props.subtitle === 'string')?.props.subtitle)
        .toBe('settingsAgents.collection.machineCountAtLeast(count=1)'));
    expect(screen.getTextContent()).toContain('settingsAgents.collection.machineCountAtLeast(count=1)');
    expect(daemon.state.requests).toHaveLength(requests);
});

it('renders held published installation counts through the real rail and Item subtitle owner', async () => {
    const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS.codex;
    if (!declaration) throw new Error('The bundled Codex declaration must exist');
    // The physical daemon boundary advertises the real bundled identity/CLI; catalog and row decisions stay real.
    daemon.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () =>
        DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            v: 2, generation: 1, agentsById: { codex: {
                id: 'codex', title: 'Codex', identity: declaration.identity, cli: declaration.cli,
                capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            } },
        } }));
    // A native Agent's held count must not depend on probing unrelated ACP definitions.
    const metadata = { ...createMachineFixture().metadata!, agentInventory: { checkedAt: 1, installedAgentIds: ['codex', 'custom-acp'] } };
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_held_summary', machines: [
        createMachineFixture({ id: 'summary-active', activeAt: Date.now(), metadata }),
        createMachineFixture({ id: 'summary-cold', active: false, activeAt: 0, metadata }),
    ] });
    await account.selectMachine(serverId, 'summary-active', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const screen = await renderScreen(<AppPaneProvider><AgentCollectionRail /></AppPaneProvider>);
    await vi.waitFor(() => {
        const row = screen.tree.root.findAllByProps({ testID: 'settings-agents-collection.row.codex' })
            .find(node => typeof node.props.subtitle === 'string');
        expect(row?.props.subtitle).toBe('projects.identity.machineCount(count=2)');
    });
    expect(screen.getTextContent()).toContain('projects.identity.machineCount(count=2)');
    const requests = daemon.state.requests.length;
    const heldScope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const heldFact: MachineAgentInventoryItem = { agentId: 'codex', title: 'Codex', installed: true,
        version: '2.1.4', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] };
    await act(async () => {
        for (const machineId of ['summary-active', 'summary-cold']) machineAgentInventoryStore.publish(
            serverAccountScopedResourceKey(heldScope, 'machine-agents', machineId),
            { status: 'ready', items: [heldFact], lastCheckedAt: 2 });
    });
    expect(screen.tree.root.findAllByProps({ testID: 'settings-agents-collection.row.codex' })
        .find(node => typeof node.props.subtitle === 'string')?.props.subtitle)
        .toBe('projects.identity.machineCount(count=2) · 2.1.4');
    expect(daemon.state.requests).toHaveLength(requests);
    expect(daemon.state.requests.filter(request => request.machineId === 'summary-cold')).toEqual([]);
});

it('opens native repair on the Bot exact Home and Machine instead of the saved settings Machine', async () => {
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'settings-machine', activeAt: Date.now() }),
        createMachineFixture({ id: 'bot-machine', activeAt: Date.now() }),
    ] });
    await account.selectMachine(serverId, 'settings-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const scope = { serverId, accountId };
    const repair = await renderHook(() => useOpenSessionReadinessRepair(scope));
    repair.getCurrent()({ actionId: 'machines.agents.signIn.start', input: { machineId: 'bot-machine', agentId: 'codex', method: 'native' } });
    expect(navigation.push).toHaveBeenCalledWith({ pathname: '/(app)/settings/agents/[agentId]',
        params: { agentId: 'codex', machineId: 'bot-machine', serverIdentityId: 'srv_readiness' } });
});

it('opens the expired operation account reconnect continuation on the exact Home and Machine', async () => {
    const { serverId, accountId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'settings-machine', activeAt: Date.now() }),
        createMachineFixture({ id: 'bot-machine', activeAt: Date.now() }),
    ] });
    const repair = await renderHook(() => useOpenSessionReadinessRepair({ serverId, accountId }));
    repair.getCurrent()({ actionId: 'connectedServices.authentication.beginReconnect', input: {
        machineId: 'bot-machine', account: { service: { pluginId: 'acme.external', localId: 'account' }, accountId: 'work' },
    } });
    const { Modal } = await import('@/modal');
    expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({ request: expect.objectContaining({
        scope: { serverId, accountId }, service: { pluginId: 'acme.external', localId: 'account' },
        account: { service: { pluginId: 'acme.external', localId: 'account' }, accountId: 'work' }, intent: 'reconnect',
        initialMachineTarget: { serverIdentityId: 'srv_readiness', machineId: 'bot-machine' },
    }) }) }));
    expect(navigation.push).not.toHaveBeenCalled();
});

it('consumes the reconnect route target before its authentication continuation can choose the saved Machine', async () => {
    const { serverId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'settings-machine', activeAt: Date.now() }),
        createMachineFixture({ id: 'bot-machine', activeAt: Date.now() }),
    ] });
    await account.selectMachine(serverId, 'settings-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts);
    navigation.params = { service: 'happier.agent.codex/openai-codex', accountId: 'work', machineId: 'bot-machine', serverIdentityId: 'srv_readiness' };
    const { ConnectedServiceConnectRoute } = await import('@/components/settings/connectedServices/setup/ConnectedServiceConnectRoute');
    await renderScreen(<AppPaneProvider><ConnectedServiceConnectRoute /></AppPaneProvider>);
    const { Modal } = await import('@/modal');
    // This is the typed sheet request at the modal presentation boundary.
    const request = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props?.request as ConnectSheetAccountRequest | undefined;
    if (!request) throw new Error('Expected reconnect sheet request');
    expect(request).toMatchObject({ service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
        initialMachineTarget: { serverIdentityId: 'srv_readiness', machineId: 'bot-machine' } });
    const { useMachineAdministrationTargetSelection } = await import('@/sync/domains/machines/administration/useTargetSelection');
    const selection = await renderHook(() => useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts, { initialTarget: request.initialMachineTarget }));
    await vi.waitFor(() => expect(selection.getCurrent().selectedTarget)
        .toEqual({ serverIdentityId: 'srv_readiness', machineId: 'bot-machine' }));
});

it('refuses reconnect continuation after its execution Account changes under the existing Credentials header', async () => {
    await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'bot-machine', activeAt: Date.now() }),
    ] });
    navigation.params = { service: 'happier.agent.codex/openai-codex', accountId: 'work', machineId: 'bot-machine',
        serverIdentityId: 'srv_readiness', expectedAccountId: 'another-account' };
    const { ConnectedServiceConnectRoute } = await import('@/components/settings/connectedServices/setup/ConnectedServiceConnectRoute');
    const { PageHeader } = await import('@/components/ui/layout/PageHeader');
    const screen = await renderScreen(<AppPaneProvider><ConnectedServiceConnectRoute /></AppPaneProvider>);
    expect(screen.tree.root.findAllByProps({ testID: 'connected-account-purpose-unavailable' }).length).toBeGreaterThan(0);
    expect(screen.findByType(PageHeader).props.alwaysShowTitle).toBe(true);
});

it('consumes the exact sign-in route target without requiring an install request', async () => {
    const { serverId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'settings-machine', activeAt: Date.now() }),
        createMachineFixture({ id: 'bot-machine', activeAt: Date.now() }),
    ] });
    await account.selectMachine(serverId, 'settings-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    navigation.params = { agentId: 'codex', machineId: 'bot-machine', serverIdentityId: 'srv_readiness' };
    const screen = await renderScreen(<AppPaneProvider><AgentSettingsScreen /></AppPaneProvider>);
    await vi.waitFor(() => expect(daemon.state.requests.map(request => request.machineId)).toContain('bot-machine'));
    // The page lists the Agent on every Machine of the Account, not only the routed one.
    await vi.waitFor(() => expect(screen.findByType(CapabilityMachineTruth).props.rows.map((row: { machineId: string }) => row.machineId).sort())
        .toEqual(['bot-machine', 'settings-machine']));
    // The route names the first target; a later choice on the same page replaces it.
    const selected = await renderHook(() => useAgentsAdministrationTargetSelection(navigation.params, 'choices'));
    await vi.waitFor(() => expect(selected.getCurrent().selectedTarget).toEqual({ serverIdentityId: 'srv_readiness', machineId: 'bot-machine' }));
    await act(async () => selected.getCurrent().selectTarget({ serverIdentityId: 'srv_readiness', machineId: 'settings-machine' }));
    expect(selected.getCurrent().selectedTarget?.machineId).toBe('settings-machine');
});

it('keeps an unknown repair Machine unavailable instead of using the saved settings target', async () => {
    const { serverId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'settings-machine', activeAt: Date.now() }),
    ] });
    await account.selectMachine(serverId, 'settings-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const selected = await renderHook(() => useAgentsAdministrationTargetSelection({ machineId: 'missing-bot', serverIdentityId: 'srv_readiness' }));
    expect(selected.getCurrent().selectedTarget).toEqual({ serverIdentityId: 'srv_readiness', machineId: 'missing-bot' });
    expect(selected.getCurrent().state.kind).toBe('missing');
    expect(selected.getCurrent().resolveExecutionTarget()).toBeNull();
});

it('qualifies equal Machine ids by the repair Home', async () => {
    const { serverId } = await account.restore({ serverIdentityId: 'srv_readiness', machines: [
        createMachineFixture({ id: 'same-machine', activeAt: Date.now() }),
    ] });
    await account.selectMachine(serverId, 'same-machine', MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents);
    const peer = await account.addHome({ name: 'Bot Home', serverUrl: 'https://bot-home.test',
        serverIdentityId: 'srv_bot_home', accountId: 'account-a', active: false });
    await account.publishMachines(peer, [createMachineFixture({ id: 'same-machine', activeAt: Date.now() })]);
    const selected = await renderHook(() => useAgentsAdministrationTargetSelection({ machineId: 'same-machine', serverIdentityId: 'srv_bot_home' }));
    await vi.waitFor(() => expect(selected.getCurrent().selectedTarget).toEqual({ serverIdentityId: 'srv_bot_home', machineId: 'same-machine' }));
    await vi.waitFor(() => expect(selected.getCurrent().resolveExecutionTarget()?.target).toEqual({ serverIdentityId: 'srv_bot_home', machineId: 'same-machine' }));
});
