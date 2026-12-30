import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AcpBackendDefinitionV1Schema, type AcpBackendDefinitionV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { AcpCatalogRowMutationV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { DEFAULT_CURATED_MARKETPLACE_SOURCE_URL } from '@happier-dev/protocol/marketplace';

import { standardCleanup } from '@/dev/testkit';
import { createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { installPromptRegistriesCommonModuleMocks, promptRegistriesRouterPushSpy } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

installPromptRegistriesCommonModuleMocks({
    storage: original => original(),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module,
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key, params) => {
            const detail = params?.machines ?? params?.file ?? params?.version;
            return typeof detail === 'string' ? `${key}(${detail})` : key;
        },
    }),
});
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
await Promise.all([import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverRuntime'),
    import('@/sync/domains/state/storage'), import('@/utils/system/runtimeFetch'),
    import('@/sync/runtime/orchestration/appliedActiveServerRuntime')]);
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { renderSettingsView } = await import('@/dev/testkit/harness/settingsViewHarness');
const { AgentAddModal } = await import('./agentAddModalConfig');
const { CapabilityAddModalBody } = await import('@/components/capabilities/add/CapabilityAddModal');
const { StoreAgentListing } = await import('@/components/store/StoreAgentListing');
const actionFrontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

const ACP = 'builtin:acp-registry';
const ACP_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

function observeReads() {
    const calls: { action: string; input: unknown }[] = [];
    const create = actionFrontDoor.createFrontDoorActionExecute;
    // Observe physical Action dispatch without replacing registry admission or setup logic.
    const spy = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
        const execute = create(...args);
        return Object.assign((...invocation: Parameters<typeof execute>) => {
            if (invocation[0].startsWith('registries.items.') || invocation[0].startsWith('agents.acp.')
                || invocation[0] === 'plugins.install') calls.push({ action: invocation[0], input: invocation[1] });
            return execute(...invocation);
        }, { prepare: execute.prepare, confirmed: (...invocation: Parameters<typeof execute>) => {
            if (invocation[0].startsWith('registries.items.') || invocation[0].startsWith('agents.acp.')
                || invocation[0] === 'plugins.install') calls.push({ action: invocation[0], input: invocation[1] });
            return execute.confirmed(...invocation);
        } });
    });
    onTestFinished(() => spy.mockRestore());
    return calls;
}

async function setup(suffix: string, definitions: readonly AcpBackendDefinitionV1[] = [], registryAgentId?: string,
    options?: { archiveUrl?: string; serverIdentityId?: string; machineReads?: boolean }) {
    const homeUrl = `https://agent-add-${suffix}.test`;
    const sourceUrl = `${homeUrl}/plugins.json`;
    const plugins = createRegistryPluginCatalogFixture({ sourceUrl, entries: [{ pluginId: 'sample.agent', title: 'Plugin Agent' }] });
    const curated = createRegistryPluginCatalogFixture({ sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, kind: 'curated', entries: [] });
    type RegistryFixtureAgent = { id: string; name: string; version: string; description: string; distribution: {
        npx?: { package: string; args: string[] }; binary?: Record<string, { archive: string; cmd: string; args: string[] }>;
    } };
    const agents = Array.from<unknown, RegistryFixtureAgent>({ length: 100 }, (_, index) => ({ id: `agent-${index}`, name: `Agent ${index}`, version: '1.2.3',
        description: 'An executable coding agent.', distribution: { npx: { package: `agent-${index}@1.2.3`, args: ['--acp'] } } }));
    if (registryAgentId) agents.unshift({
        id: registryAgentId, name: 'Goose', version: '1.78.2', description: 'An executable coding agent.',
        distribution: { npx: { package: 'registry-acp-fixture@1.78.2', args: ['--acp'] } },
    });
    if (options?.archiveUrl) agents[0]!.distribution = { binary: {
        'linux-x86_64': { archive: options.archiveUrl, cmd: './agent-0', args: ['--acp'] },
    } };
    let acpContent: unknown = { t: 'plain', v: { v: 1, definitions } };
    let acpRevision = 1;
    let acpWrites = 0;
    let pendingAck: Promise<void> | null = null;
    let pendingPluginRead: Promise<void> | null = null;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(homeUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: plugins.source.id, title: 'Plugin Agents',
            format: 'happier-catalog', kinds: ['agent', 'plugin'], url: sourceUrl, enabled: true, addedAt: 1 }] },
    }, 'updated', {
        handleRequest: async (path, init) => {
            if (options?.machineReads && path.startsWith('/v1/machines/')) {
                const { createPlainMachineReadHttpResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
                return createPlainMachineReadHttpResponseFixture(path, init);
            }
            if (path === '/plugins.json') { await pendingPluginRead; return Response.json(plugins); }
            if (path !== '/v1/account/entity-rows/acp') return null;
            if (init?.method !== 'POST') return Response.json({ status: 'present', revision: acpRevision, content: acpContent });
            const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
            expect(mutation.expectedRevision).toBe(acpRevision);
            acpContent = mutation.content;
            acpWrites += 1;
            const revision = ++acpRevision;
            await pendingAck;
            return Response.json({ status: 'updated', revision, cursor: revision });
        },
        handleExternalRequest: async url => url === ACP_URL ? Response.json({ version: '1.0.0', agents })
            : url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL ? Response.json(curated)
                : url.startsWith('https://registry.npmjs.org/-/v1/search') ? Response.json({ total: 0, objects: [] }) : null,
    });
    if (options?.serverIdentityId) {
        const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        await setServerProfileIdentityForUrl(homeUrl, options.serverIdentityId, fixture.home.id);
        await fixture.hydrateAccountSettings();
    }
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    return { fixture, plugins, publishAgentVersion: (version: string) => {
        agents[0]!.version = version;
        const npm = agents[0]!.distribution.npx;
        if (npm) npm.package = `agent-0@${version}`;
    }, acpWrites: () => acpWrites, acpContent: () => acpContent, holdAcpAck: (pending: Promise<void> | null) => { pendingAck = pending; },
        holdPluginRead: (pending: Promise<void> | null) => { pendingPluginRead = pending; } };
}

async function mount(params: Parameters<typeof AgentAddModal>[0]['params']) {
    const onClose = vi.fn();
    const onAddedStay = vi.fn();
    const screen = await renderSettingsView(<AgentAddModal onClose={onClose} onAddedStay={onAddedStay} params={params} />);
    const config = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]!.props.config;
    const measure = async (width: number) => {
        const stage = screen.findAll(node => node.props.testID === 'agents.add:collection:stage'
            && typeof node.props.onLayout === 'function')[0]!;
        await act(async () => stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } }));
    };
    return { screen, config, measure, onClose, onAddedStay };
}

const callbacks = () => ({ onOpenAgent: vi.fn(), onOpenDefinition: vi.fn() });

it('keeps a command draft across modes and asks once on a dirty exit from Browse', async () => {
    const { acpWrites } = await setup('command-draft');
    const { Modal } = await import('@/modal');
    const { openAgentAddModal } = await import('./agentAddModalConfig');
    vi.mocked(Modal.show).mockClear();
    vi.mocked(Modal.alert).mockClear();
    openAgentAddModal({ ...callbacks(), sourceId: ACP });
    const opened = vi.mocked(Modal.show).mock.calls.at(-1)![0];
    const screen = await renderSettingsView(React.createElement(opened.component, { ...opened.props, onClose: vi.fn() }));
    const commandId = 'settings.acpCatalog.backendEditor.command';
    const titleId = 'settings.acpCatalog.backendEditor.title';
    await screen.pressByTestIdAsync('agents.add:mode:command');
    await act(async () => screen.changeTextByTestId(titleId, 'Sample agent'));
    let invalidDecision: Promise<unknown>;
    await act(async () => { invalidDecision = Promise.resolve(opened.onDismissRequest?.('shared')); });
    expect(Modal.alert).toHaveBeenCalledOnce();
    expect(vi.mocked(Modal.alert).mock.calls[0]?.[2]?.map(button => button.style)).toEqual(['destructive', 'cancel']);
    await act(async () => {
        vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.style === 'cancel')?.onPress?.();
    });
    await expect(invalidDecision!).resolves.toBe(false);
    expect(acpWrites()).toBe(0);
    vi.mocked(Modal.alert).mockClear();
    await act(async () => screen.changeTextByTestId(commandId, 'sample-agent'));
    await screen.pressByTestIdAsync('agents.add:mode:browse');
    expect(Modal.alert).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('agents.add:mode:command');
    expect(screen.findAllByTestId(commandId).some(node => node.props.value === 'sample-agent')).toBe(true);
    await screen.pressByTestIdAsync('agents.add:mode:browse');
    let decision: Promise<unknown>;
    await act(async () => { decision = Promise.resolve(opened.onDismissRequest?.('shared')); });
    expect(Modal.alert).toHaveBeenCalledOnce();
    expect(vi.mocked(Modal.alert).mock.calls[0]?.[2]?.map(button => button.style)).toContain('default');
    await act(async () => {
        vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.style === 'cancel')?.onPress?.();
    });
    await expect(decision!).resolves.toBe(false);
    expect(acpWrites()).toBe(0);
});

it('keeps the exact Agent seed and Plugin review continuation in a Store listing controller', async () => {
    const { plugins } = await setup('store-controller-plugin');
    const calls = observeReads();
    const onClose = vi.fn();
    promptRegistriesRouterPushSpy.mockClear();
    const screen = await renderSettingsView(<StoreAgentListing selection={{ sourceId: plugins.source.id, itemId: 'sample.agent', version: '1.2.3' }}
        onClose={onClose}>{state => <CapabilityAddModalBody config={state.config} onClose={onClose} />}</StoreAgentListing>);
    const config = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]!.props.config;
    await waitForHomeGovernance(() => expect(config().catalog.items).toHaveLength(1));
    const stage = screen.findAll(node => node.props.testID === 'agents.add:collection:stage' && typeof node.props.onLayout === 'function')[0]!;
    await act(async () => stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1080, height: 600 } } }));
    await waitForHomeGovernance(() => expect(config().detailFooter(config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    await act(async () => { await config().detailFooter(config().catalog.items[0]).primary.onPress(); });
    expect(onClose).toHaveBeenCalledOnce();
    expect(promptRegistriesRouterPushSpy).toHaveBeenCalledWith(expect.objectContaining({ params: {
        sourceId: plugins.source.id, itemId: 'sample.agent', pluginId: 'sample.agent', version: '1.2.3',
    } }));
    expect(calls.filter(call => call.action === 'registries.items.list' || call.action.startsWith('agents.acp.') || call.action === 'plugins.install')).toHaveLength(0);
});

it('reads no Agent bodies on a cold phone list and only the first selected wide item among 100 results', async () => {
    await setup('demand');
    const calls = observeReads();
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    await modal.measure(390);
    expect(calls.filter(call => call.action === 'registries.items.read')).toHaveLength(0);
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(calls.filter(call => call.action === 'registries.items.read')).toHaveLength(1));
    expect(calls.find(call => call.action === 'registries.items.read')?.input).toEqual({ kind: 'agent', sourceId: ACP, itemId: 'agent-0', version: '1.2.3' });
    expect(modal.onAddedStay.mock.calls.filter(([id]) => typeof id === 'string')).toHaveLength(0);
});

it.each(['available', 'missing pin', 'withdrawn source'] as const)('uses an exact Agent seed without listing or silent replacement: %s', async state => {
    await setup(`seed-${state.replaceAll(' ', '-')}`);
    const calls = observeReads();
    const sourceId = state === 'withdrawn source' ? 'removed-source' : ACP;
    const modal = await mount({ ...callbacks(), initialSelection: { sourceId, itemId: 'agent-42', version: state === 'missing pin' ? '9.9.9' : '1.2.3' } });
    await waitForHomeGovernance(() => expect(modal.config().catalog.loading).toBe(false));
    expect(modal.config().initialItemKey).toBe(`${sourceId}|agent-42`);
    expect(modal.config().catalog.items.map((row: { summary: { itemId: string } }) => row.summary.itemId)).toEqual(state === 'available' ? ['agent-42'] : []);
    expect(calls.filter(call => call.action === 'registries.items.list')).toHaveLength(0);
    if (state === 'available') {
        await modal.measure(1080);
        await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    }
    await act(async () => { modal.config().catalog.onQueryChange('Agent'); });
    try {
        await waitForHomeGovernance(() => expect(modal.config().catalog.items.some((row: { summary: { itemId: string } }) => row.summary.itemId === 'agent-42')).toBe(true));
    } catch (error) {
        console.error('Agent seed recovery:', JSON.stringify({ state, calls, failures: modal.config().catalog.sourceFailures,
            source: modal.screen.findAll(node => node.props.filter?.testID === 'agents.add.registries.select')[0]?.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.selectedOptionId }));
        throw error;
    }
    expect(calls.some(call => call.action === 'registries.items.list')).toBe(true);
});

it('routes an Agent-browse Plugin payload to its exact existing review and never invokes ACP setup', async () => {
    const serverId = 'srv_agent_plugin_review';
    const { plugins } = await setup('plugin', [], undefined, { serverIdentityId: serverId });
    const { storage } = await import('@/sync/domains/state/storage');
    const { writeMachineAdministrationTargetPreferenceToDevice } = await import('@/sync/domains/state/machineAdministrationUiState');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { readStoreMachineRoute } = await import('../../plugins/model/pluginsSurfaceRoutes');
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected the mounted Account');
    const target = { serverIdentityId: serverId, machineId: 'agent-studio' };
    await act(async () => {
        await publishMachineInventoryForTest({ serverId, accountId: scope.accountId },
            [target.machineId, 'plugin-laptop'].map(id => createHydratedPlainMachineFixture({
                id, accountId: scope.accountId, machine: { activeAt: Date.now() },
            })));
        writeMachineAdministrationTargetPreferenceToDevice(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents, target);
        writeMachineAdministrationTargetPreferenceToDevice(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins,
            { ...target, machineId: 'plugin-laptop' });
    });
    promptRegistriesRouterPushSpy.mockClear();
    const calls = observeReads();
    const modal = await mount({ ...callbacks(), ...{ initialSelection: { sourceId: plugins.source.id, itemId: 'sample.agent', version: '1.2.3' } } });
    await waitForHomeGovernance(() => expect(modal.config().catalog.loading).toBe(false));
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(1));
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    await act(async () => { await modal.config().detailFooter(modal.config().catalog.items[0]).primary.onPress(); });
    expect(modal.onClose).toHaveBeenCalledOnce();
    expect(promptRegistriesRouterPushSpy).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({
        sourceId: plugins.source.id, itemId: 'sample.agent', pluginId: 'sample.agent', version: '1.2.3',
    }) }));
    expect(readStoreMachineRoute(promptRegistriesRouterPushSpy.mock.lastCall?.[0]?.params ?? {}))
        .toEqual({ serverId, machineId: target.machineId });
    expect(modal.onAddedStay.mock.calls.filter(([id]) => typeof id === 'string')).toHaveLength(0);
    expect(calls.filter(call => call.action === 'registries.items.list')).toHaveLength(0);
    expect(calls.filter(call => call.action.startsWith('agents.acp.') || call.action === 'plugins.install')).toHaveLength(0);
});

it.each(['source', 'Account'] as const)('retires an already prepared Plugin handoff when its %s is withdrawn', async authority => {
    const { plugins, fixture } = await setup(`retire-${authority.toLowerCase()}`);
    promptRegistriesRouterPushSpy.mockClear();
    const modal = await mount({ ...callbacks(), ...{ initialSelection: { sourceId: plugins.source.id, itemId: 'sample.agent', version: '1.2.3' } } });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(1));
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    const prepared = modal.config().detailFooter(modal.config().catalog.items[0]).primary;
    await act(async () => {
        if (authority === 'Account') {
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            await TokenStorage.removeCredentialsForServerUrl(fixture.home.serverUrl, { serverId: fixture.home.id });
        } else {
            const result = await actionFrontDoor.createFrontDoorActionExecute()('registries.sources.update', {
                sourceId: plugins.source.id, enabled: false,
            }, { surface: 'ui', authority: 'present_user', serverId: fixture.home.id });
            expect(result.ok).toBe(true);
        }
    });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(0));
    await act(async () => { await prepared.onPress(); });
    expect(modal.onClose).not.toHaveBeenCalled();
    expect(promptRegistriesRouterPushSpy).not.toHaveBeenCalled();
});

it('keeps a late Agent A acknowledgement on A while B is selected and registers only the presented added detail', async () => {
    const boundary = await setup('late-ack');
    let release!: () => void;
    boundary.holdAcpAck(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => release());
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    await act(async () => { modal.screen.pressByTestId('agents.add:primary'); });
    try {
        await waitForHomeGovernance(() => expect(boundary.acpWrites()).toBe(1));
    } catch (error) {
        console.error('Agent Add boundary:', JSON.stringify({ requests: boundary.fixture.requests, text: modal.screen.getTextContent() }));
        throw error;
    }
    const select = async (key: string) => {
        const collection = modal.screen.findAll(node => node.props.testID === 'agents.add:collection'
            && typeof node.props.model?.actions?.open === 'function')[0]!;
        await act(async () => collection.props.model.actions.open(key));
    };
    await select(`${ACP}|agent-1`);
    await act(async () => { release(); });
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).afterAdd).toBeDefined());
    expect(modal.onAddedStay.mock.calls.at(-1)?.[0] ?? null).toBeNull();
    expect(modal.onClose).not.toHaveBeenCalled();
    await select(`${ACP}|agent-0`);
    await waitForHomeGovernance(() => expect(modal.onAddedStay.mock.calls.at(-1)?.[0]).toEqual(expect.any(String)));
    expect(boundary.acpWrites()).toBe(1);
});

it.each([['adds on one press', false], ['asks once where the person chose Ask', true]] as const)('%s', async (_name, ask) => {
    const boundary = await setup(`one-question-${ask}`);
    const { storage } = await import('@/sync/domains/state/storage');
    if (ask) await act(async () => { storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: { v: 1, actions: {
        'agents.acp.backends.installFromRegistry': { approvalRequiredSurfaces: ['ui'] } } } } as never }); });
    const { Modal } = await import('@/modal');
    // The modal host answers a review through `confirm` as well, so each question counts once here.
    const questions = () => vi.mocked(Modal.confirm).mock.calls.length;
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    const before = questions();
    await act(async () => { modal.screen.pressByTestId('agents.add:primary'); });
    await waitForHomeGovernance(() => expect(boundary.acpWrites()).toBe(1));
    expect(questions() - before).toBe(ask ? 1 : 0);
});

it('opens an added registry Agent once after discarding a command draft', async () => {
    const boundary = await setup('registry-open-with-draft');
    const params = { ...callbacks(), sourceId: ACP };
    const { Modal } = await import('@/modal');
    const { openAgentAddModal } = await import('./agentAddModalConfig');
    openAgentAddModal(params);
    const opened = vi.mocked(Modal.show).mock.calls.at(-1)![0];
    const onClose = () => {
        void Promise.resolve(opened.onDismissRequest?.('action')).then(allowed => {
            if (allowed !== false) opened.onRequestClose?.();
        });
    };
    const screen = await renderSettingsView(React.createElement(opened.component, { ...opened.props, onClose }));
    await screen.pressByTestIdAsync('agents.add:mode:command');
    await act(async () => screen.changeTextByTestId('settings.acpCatalog.backendEditor.command', 'sample-agent'));
    await screen.pressByTestIdAsync('agents.add:mode:browse');
    const stage = screen.findAll(node => node.props.testID === 'agents.add:collection:stage' && typeof node.props.onLayout === 'function')[0]!;
    await act(async () => stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1080, height: 600 } } }));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('agents.add:primary')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('agents.add:primary');
    await waitForHomeGovernance(() => expect(screen.findByTestId('agents.add:open-added')).not.toBeNull());
    expect(screen.findByTestId('agents.add.adding.added')).not.toBeNull();
    vi.mocked(Modal.alert).mockClear();
    await screen.pressByTestIdAsync('agents.add:open-added');
    expect(Modal.alert).toHaveBeenCalledOnce();
    expect(params.onOpenDefinition).not.toHaveBeenCalled();
    await act(async () => vi.mocked(Modal.alert).mock.calls[0]![2]!.find(button => button.style === 'destructive')!.onPress!());
    const saved = AcpCatalogRowMutationV1Schema.shape.content.parse(boundary.acpContent());
    if (saved.t !== 'plain') throw new Error('Expected the plain Account catalog');
    expect(saved.v.definitions).toHaveLength(1);
    expect(params.onOpenDefinition).toHaveBeenCalledExactlyOnceWith(saved.v.definitions[0]?.id);
    expect(boundary.acpWrites()).toBe(1);
});

it('withdraws catalog demand while source administration is open, then reads current results on return', async () => {
    const { fixture, plugins } = await setup('source-demand');
    const calls = observeReads();
    const query = 'Agent 99';
    const modal = await mount({ ...callbacks(), sourceId: ACP, query });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items.map((row: { summary: { itemId: string } }) => row.summary.itemId)).toEqual(['agent-99']));
    // Sources reads the unfiltered ACP catalog to report its health. Only Browse owns this search.
    const addLists = () => calls.filter(({ action, input }) => action === 'registries.items.list' && input !== null
        && typeof input === 'object' && 'sourceIds' in input && Array.isArray(input.sourceIds)
        && input.sourceIds.length === 1 && input.sourceIds[0] === ACP && 'query' in input && input.query === query);
    expect(addLists()).toHaveLength(1);
    const selector = modal.screen.findAll(node => node.props.filter?.testID === 'agents.add.registries.select')[0]!;
    await act(async () => selector.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.onSelect('action:manage'));
    await waitForHomeGovernance(() => expect(modal.screen.findByTestId('agents.add.registries.view')).not.toBeNull());
    await act(async () => {
        const result = await actionFrontDoor.createFrontDoorActionExecute()('registries.sources.update', {
            sourceId: plugins.source.id, title: 'Renamed Plugin Agents',
        }, { surface: 'ui', authority: 'present_user', serverId: fixture.home.id });
        expect(result.ok).toBe(true);
    });
    expect(addLists()).toHaveLength(1);
    await act(async () => modal.screen.pressByTestId('agents.add:back'));
    try {
        await waitForHomeGovernance(() => expect(addLists()).toHaveLength(2));
    } catch (error) {
        console.error('Agent source demand:', JSON.stringify({ calls, text: modal.screen.getTextContent() }));
        throw error;
    }
});

it('keeps a former source preview inert while the newly selected source is still loading', async () => {
    const boundary = await setup('source-transition');
    const calls = observeReads();
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    await modal.measure(1080);
    await waitForHomeGovernance(() => expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    const previous = modal.config().detailFooter(modal.config().catalog.items[0]).primary;
    let release!: () => void;
    boundary.holdPluginRead(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => release());
    const selector = modal.screen.findAll(node => node.props.filter?.testID === 'agents.add.registries.select')[0]!;
    await act(async () => selector.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.onSelect(boundary.plugins.source.id));
    // The existing read owner retains the former source's rows during acquisition; they confer no new selection authority.
    expect(modal.config().catalog.items).toHaveLength(100);
    let invocation: Promise<unknown> | undefined;
    try {
        await act(async () => { invocation = previous.onPress(); });
        expect(calls.filter(call => call.action === 'agents.acp.backends.installFromRegistry')).toHaveLength(0);
        expect(boundary.acpWrites()).toBe(0);
    } finally {
        await act(async () => { release(); await invocation; });
    }
    await waitForHomeGovernance(() => expect(modal.config().catalog.items.map((row: { summary: { itemId: string } }) => row.summary.itemId)).toEqual(['sample.agent']));
});

it('From a command shows the custom-agent form in the dialog, and Save opens the new agent', async () => {
    const env = await setup('command-mode');
    const params = { ...callbacks(), sourceId: ACP };
    const { Modal } = await import('@/modal');
    const { openAgentAddModal } = await import('./agentAddModalConfig');
    openAgentAddModal(params);
    const opened = vi.mocked(Modal.show).mock.calls.at(-1)![0];
    const onClose = vi.fn(() => {
        expect(opened.onDismissRequest?.('action')).toBe(true);
        opened.onRequestClose?.();
    });
    const modal = { screen: await renderSettingsView(React.createElement(opened.component, { ...opened.props, onClose })), onClose };
    promptRegistriesRouterPushSpy.mockClear();
    await act(async () => { await modal.screen.pressByTestIdAsync('agents.add:mode:command'); });
    const editor = 'settings.acpCatalog.backendEditor';
    const field = (testID: string) => modal.screen.findAll(node => node.props?.testID === testID && typeof node.props?.onChangeText === 'function')[0];
    // The segment switches the dialog's body in place: no close, no navigation.
    await waitForHomeGovernance(() => expect(field(`${editor}.title`)).toBeDefined());
    expect(modal.onClose).not.toHaveBeenCalled();
    expect(promptRegistriesRouterPushSpy).not.toHaveBeenCalled();
    await act(async () => { field(`${editor}.title`)!.props.onChangeText('Kiro'); });
    await act(async () => { field(`${editor}.command`)!.props.onChangeText('kiro-cli'); });
    await waitForHomeGovernance(() => expect(modal.screen.findHostByTestId(`${editor}.save`)?.props.disabled).toBe(false));
    await act(async () => { await modal.screen.pressByTestIdAsync(`${editor}.save`); });
    await waitForHomeGovernance(() => expect(params.onOpenDefinition).toHaveBeenCalledWith('kiro'));
    expect(env.acpWrites()).toBe(1);
    expect(modal.onClose).toHaveBeenCalled();
});


it.each(['Save', 'Save on exit'] as const)('keeps edits made during command creation via %s', async (entry) => {
    const boundary = await setup('command-save-edits');
    const params = { ...callbacks(), sourceId: ACP };
    const { Modal } = await import('@/modal');
    const { openAgentAddModal } = await import('./agentAddModalConfig');
    vi.mocked(Modal.alert).mockClear();
    openAgentAddModal(params);
    const opened = vi.mocked(Modal.show).mock.calls.at(-1)![0];
    const onClose = vi.fn(() => {
        if (opened.onDismissRequest?.('action') === true) opened.onRequestClose?.();
    });
    const screen = await renderSettingsView(React.createElement(opened.component, { ...opened.props, onClose }));
    const editor = 'settings.acpCatalog.backendEditor';
    const value = (field: string) => screen.findAllByTestId(`${editor}.${field}`)
        .find(node => typeof node.props.onChangeText === 'function')?.props.value;
    await screen.pressByTestIdAsync('agents.add:mode:command');
    await act(async () => screen.changeTextByTestId(`${editor}.title`, 'Sample agent'));
    await act(async () => screen.changeTextByTestId(`${editor}.command`, 'sample-agent'));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${editor}.save`)?.props.disabled).toBe(false));

    let release!: () => void;
    boundary.holdAcpAck(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => release());
    let dismissal: Promise<unknown> | undefined;
    if (entry === 'Save on exit') {
        await act(async () => { dismissal = Promise.resolve(opened.onDismissRequest?.('shared')); });
        await act(async () => {
            vi.mocked(Modal.alert).mock.lastCall?.[2]?.find(button => button.style === 'default')?.onPress?.();
        });
    } else {
        await act(async () => { screen.pressByTestId(`${editor}.save`); });
    }
    await waitForHomeGovernance(() => expect(boundary.acpWrites()).toBe(1));
    if (entry === 'Save on exit') {
        await screen.pressByTestIdAsync(`${editor}.args.add`);
        await act(async () => screen.changeTextByTestId(`${editor}.args.item.0`, '--stdio'));
    } else {
        await act(async () => screen.changeTextByTestId(`${editor}.title`, 'Renamed agent'));
    }
    await act(async () => { release(); });
    if (dismissal) await expect(dismissal).resolves.toBe(false);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${editor}.editId`)).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(params.onOpenDefinition).not.toHaveBeenCalled();
    expect(value(entry === 'Save on exit' ? 'args.item.0' : 'title')).toBe(entry === 'Save on exit' ? '--stdio' : 'Renamed agent');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${editor}.save`)?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync(`${editor}.save`);
    await waitForHomeGovernance(() => expect(params.onOpenDefinition).toHaveBeenCalledExactlyOnceWith('sample-agent'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(boundary.acpWrites()).toBe(2);
    expect(boundary.acpContent()).toMatchObject({ v: { definitions: [{
        id: 'sample-agent',
        title: entry === 'Save on exit' ? 'Sample agent' : 'Renamed agent',
        launch: { args: entry === 'Save on exit' ? ['--stdio'] : [] },
    }] } });
});

it('offers first use when every compatible machine is offline, including a requested Now draft', async () => {
    await setup('offline-install-choice');
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    const { AgentRegistryDetail } = await import('./AgentRegistryDetail');
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const onDraft = vi.fn();
    const row = modal.config().catalog.items[0];
    const detail = await renderSettingsView(<AgentRegistryDetail row={row} sourceTitle="ACP Registry" sourceRevision="offline"
        machines={[{ machineId: 'linux', name: 'Linux', platform: 'linux', arch: 'x64', offline: true }]}
        serverId={null} added={null} onRetryInstall={async () => {}} existingDefinitionId={null}
        targetSelection={{ candidates: [], pickerRows: [], state: { kind: 'unselected', candidates: [] },
            selectedTarget: null, selectedTargetServerMatchesActiveAccount: false, canExecute: false,
            selectTarget: () => undefined, clearTarget: () => undefined, resolveExecutionTarget: () => null }}
        onDraft={onDraft} initialChoice="now" testID="offline-agent" />);
    await waitForHomeGovernance(() => expect(onDraft.mock.lastCall?.[0].item).not.toBeNull());
    const choice = detail.findAll(node => node.type === SegmentedChoiceItem)[0];
    expect(choice?.props.value).toBe('firstUse');
    expect(choice?.props.options.find((option: { id: string }) => option.id === 'now').disabled).toBe(true);
    expect(onDraft.mock.lastCall?.[0].choice).toBe('firstUse');
});

it('keeps Add usable for a matching computer when the archive filename cannot be decoded', async () => {
    const { fixture } = await setup('encoded-archive', [], undefined, {
        archiveUrl: 'https://downloads.example.test/agent-%E9.tar.gz',
    });
    const serverId = fixture.home.id;
    const { createHydratedPlainMachineFixture, createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { storage } = await import('@/sync/domains/state/storage');
    const accountId = storage.getState().profileScope?.accountId;
    if (!accountId) throw new Error('Expected the mounted Account');
    const metadata = createMachineFixture().metadata!;
    await act(async () => publishMachineInventoryForTest({ accountId, serverId }, [
        createHydratedPlainMachineFixture({ id: 'linux-studio', accountId, machine: {
            activeAt: Date.now(), metadata: { ...metadata, platform: 'linux', arch: 'x64' },
        } }),
    ]));
    const modal = await mount({ ...callbacks(), sourceId: ACP });
    await waitForHomeGovernance(() => expect(modal.config().catalog.items).toHaveLength(100));
    await modal.measure(1080);
    await waitForHomeGovernance(() =>
        expect(modal.config().detailFooter(modal.config().catalog.items[0]).primary.disabledReason).toBeUndefined());
    expect(modal.screen.getTextContent()).toContain('capabilities.agentAdd.detail.installsArchive(agent-%E9.tar.gz)');
});

function registryAgentWithUpdate() {
    return AcpBackendDefinitionV1Schema.parse({
        id: 'agent-0', name: 'agent-0', title: 'Agent 0',
        launch: { kind: 'npm', package: 'agent-0', version: '1.0.0', args: ['--acp'] },
        createdAt: 1, updatedAt: 1,
        origin: { kind: 'registry', provenance: {
            sourceId: ACP, format: 'acp-registry', sourceUrl: ACP_URL, itemId: 'agent-0',
            ref: { kind: 'version', version: '1.0.0' }, importedAt: 1,
        }, upstream: { state: 'update_available', latest: { kind: 'version', version: '1.2.3' } } },
    });
}

it('names only the affected computers beside the registry Agent Update button', async () => {
    const definition = registryAgentWithUpdate();
    const { fixture } = await setup('update-computers', [definition]);
    const { createHydratedPlainMachineFixture, createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { storage } = await import('@/sync/domains/state/storage');
    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
    const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
    const { RegistryAgentDetailScreen } = await import('../detail/RegistryAgentDetailScreen');
    const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    const serverId = 'srv_agent_update_computers';
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, serverId);
    const accountId = storage.getState().profileScope?.accountId;
    if (!accountId) throw new Error('Expected the mounted Account');
    const scope = { accountId, serverId };
    const now = Date.now();
    const defaultMetadata = createMachineFixture().metadata;
    const computers = ['Studio', 'Laptop', 'Travel'].map(displayName => createHydratedPlainMachineFixture({
        id: `agent-update-${displayName}`, accountId,
        machine: { activeAt: displayName === 'Travel' ? 1 : now,
            metadata: defaultMetadata && { ...defaultMetadata, displayName } },
    }));
    await act(async () => {
        await publishMachineInventoryForTest(scope, computers);
        for (const computer of computers) {
            machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', computer.id), {
                status: 'ready', lastCheckedAt: now, items: [{
                    agentId: buildConfiguredAcpAgentSelectionV1(definition.id).agentId, definitionId: definition.id, title: definition.title,
                    installed: computer.id !== 'agent-update-Laptop', version: '1.0.0', latestVersion: '1.2.3',
                    update: { supported: true, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
                    platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
                    dependencies: [],
                }],
            });
        }
    });
    const screen = await renderSettingsView(<RegistryAgentDetailScreen definition={definition} />);
    const source = 'settings.agents.registryDetail.source';
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(`${source}:update`)).not.toBeNull();
        expect(screen.findAll(node => typeof node.props.footnote === 'string'
            && node.props.footnote.includes('Studio')).length).toBeGreaterThan(0);
    });
    const versionRow = screen.findAll(node => node.props.testID === `${source}:version`
        && typeof node.props.subtitle === 'string')[0];
    expect(versionRow?.props.subtitle).toContain('Studio');
    expect(versionRow?.props.subtitle).not.toMatch(/Laptop|Travel/);
});

it('names the computer and refusal when updating a registry Agent partially succeeds', async () => {
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
    const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
    const { createHydratedPlainMachineFixture, createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const { Modal } = await import('@/modal');
    const { RegistryAgentDetailScreen } = await import('../detail/RegistryAgentDetailScreen');
    const definition = registryAgentWithUpdate();
    const item = {
        agentId: buildConfiguredAcpAgentSelectionV1(definition.id).agentId,
        definitionId: definition.id, title: definition.title, installed: true, version: '1.0.0', latestVersion: '1.2.3',
        update: { supported: true, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
        platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
        dependencies: [],
    } as const;
    const studio = 'partial-update-studio';
    const laptop = 'partial-update-laptop';
    const started: string[] = [];
    const projections = new Set<string>();
    const homeUrl = 'https://agent-add-partial-update.test';
    const serverId = 'srv_partial_registry_update';
    installDisconnectedServerSocketBoundary((socket, url) => {
        if (url && new URL(url).origin !== homeUrl) return;
        socket.connect = () => {
            socket.connected = true;
            for (const listener of socket.listeners('connect')) listener();
            return socket;
        };
        socket.emitWithAck = async (event, payload: { method: string; params: unknown }) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            const separator = payload.method.indexOf(':');
            const machine = payload.method.slice(0, separator);
            const method = payload.method.slice(separator + 1);
            if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                projections.add(machine);
                if (machine === laptop) return { ok: false, error: 'Machine inventory unavailable' };
                return { ok: true, result: { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } } };
            }
            if (method === RPC_METHODS.CAPABILITIES_DETECT) {
                return { ok: true, result: { protocolVersion: 1, results: { 'tool.acpAgentInventory': {
                    ok: true, checkedAt: Date.now(), data: { items: [{ ...item, managed: true, fit: { kind: 'can_run', via: 'npm' } }] },
                } } } };
            }
            if (method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START) {
                started.push(machine);
                return { ok: true, result: { ok: true, jobId: 'updated-studio', executionScope: 'machine' } };
            }
            throw new Error(`Unexpected Machine RPC: ${method}`);
        };
    });
    onTestFinished(() => { installDisconnectedServerSocketBoundary(); });
    const boundary = await setup('partial-update', [definition], undefined, { serverIdentityId: serverId, machineReads: true });
    const scope = storage.getState().settingsScope;
    if (!scope) throw new Error('Expected the mounted Account');
    const now = Date.now();
    const metadata = createMachineFixture().metadata!;
    await act(async () => {
        await publishMachineInventoryForTest(scope, [
            createHydratedPlainMachineFixture({ id: studio, accountId: scope.accountId,
                machine: { activeAt: now, metadata: { ...metadata, displayName: 'Studio' } } }),
            createHydratedPlainMachineFixture({ id: laptop, accountId: scope.accountId,
                machine: { activeAt: now, metadata: { ...metadata, displayName: 'Laptop' } } }),
        ]);
        for (const machineId of [studio, laptop]) {
            machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machineId), {
                status: 'ready', lastCheckedAt: now, items: [{ ...item, dependencies: [] }],
            });
        }
    });
    const screen = await renderSettingsView(<RegistryAgentDetailScreen definition={definition} />);
    const update = 'settings.agents.registryDetail.source:update';
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(update)).not.toBeNull();
        expect(screen.findAll(node => typeof node.props.subtitle === 'string'
            && node.props.subtitle.includes('Laptop') && node.props.subtitle.includes('Studio')).length).toBeGreaterThan(0);
    });
    vi.mocked(Modal.alert).mockClear();
    await screen.pressByTestIdAsync(update);
    await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledOnce());
    expect(projections, JSON.stringify({ writes: boundary.acpWrites(), alert: vi.mocked(Modal.alert).mock.lastCall?.[1] }))
        .toEqual(new Set([studio, laptop]));
    expect(started).toEqual([studio]);
    expect(boundary.acpContent()).toMatchObject({ v: { definitions: [{ launch: { version: '1.2.3' } }] } });
    const message = vi.mocked(Modal.alert).mock.lastCall?.[1];
    expect(message).toContain('Laptop');
    expect(message).toContain('machine_agent_inventory_unavailable');
    expect(message).not.toContain('Studio');
});

it('can check again in place after the offered registry version disappears before approval', async () => {
    const definition = registryAgentWithUpdate();
    const boundary = await setup('obsolete-update', [definition]);
    const { storage } = await import('@/sync/domains/state/storage');
    await act(async () => {
        storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: { v: 1, actions: {
            'agents.acp.backends.installFromRegistry': { approvalRequiredSurfaces: ['ui'] },
        } } } });
    });
    const { Modal } = await import('@/modal');
    const { RegistryAgentDetailScreen } = await import('../detail/RegistryAgentDetailScreen');
    const screen = await renderSettingsView(<RegistryAgentDetailScreen definition={definition} />);
    const source = 'settings.agents.registryDetail.source';
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${source}:update`)).not.toBeNull());
    vi.mocked(Modal.alert).mockClear();
    const confirm = vi.mocked(Modal.confirm);
    confirm.mockImplementationOnce(async () => {
        boundary.publishAgentVersion('1.3.0');
        return true;
    });
    await screen.pressByTestIdAsync(`${source}:update`);
    await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalled());
    expect(boundary.acpWrites()).toBe(0);
    expect(boundary.acpContent()).toMatchObject({ v: { definitions: [{ launch: { version: '1.0.0' } }] } });
    await screen.pressByTestIdAsync(`${source}:checkNow`);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('1.3.0'));
    expect(boundary.acpContent()).toMatchObject({ v: { definitions: [{ launch: { version: '1.0.0' } }] } });
});

it.each(['default', 'allow', 'decline'] as const)('updates a registry Agent using the saved Action policy (%s)', async (decision) => {
    const definition = registryAgentWithUpdate();
    const boundary = await setup(`update-${decision}`, [definition]);
    const { storage } = await import('@/sync/domains/state/storage');
    if (decision !== 'default') await act(async () => {
        storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1: { v: 1, actions: {
            'agents.acp.backends.installFromRegistry': { approvalRequiredSurfaces: ['ui'] },
        } } } });
    });
    const { Modal } = await import('@/modal');
    const { RegistryAgentDetailScreen } = await import('../detail/RegistryAgentDetailScreen');
    const screen = await renderSettingsView(<RegistryAgentDetailScreen definition={definition} />);
    const update = 'settings.agents.registryDetail.source:update';
    await waitForHomeGovernance(() => expect(screen.findByTestId(update)).not.toBeNull());
    const confirm = vi.mocked(Modal.confirm);
    const before = confirm.mock.calls.length;
    vi.mocked(Modal.alert).mockClear();
    if (decision === 'decline') confirm.mockResolvedValueOnce(false);
    await screen.pressByTestIdAsync(update);
    if (decision === 'decline') {
        expect(boundary.acpWrites()).toBe(0);
    } else {
        await waitForHomeGovernance(() => expect(boundary.acpWrites()).toBe(1));
        expect(boundary.acpContent()).toMatchObject({ v: { definitions: [{ launch: { version: '1.2.3' } }] } });
    }
    const questions = confirm.mock.calls.slice(before);
    expect(questions).toHaveLength(decision === 'default' ? 0 : 1);
    expect(questions.map(([title]) => title)).not.toContain('capabilities.agentAdd.confirm.title');
    expect(Modal.alert).not.toHaveBeenCalled();
});

it('adds the current Registry Goose from a retained choice in one press and clears the notice', async () => {
    const boundary = await setup('retained-goose', [], 'goose');
    const { MissingRegistryAgentNotice } = await import('./MissingRegistryAgentNotice');
    const { readPersistedBackendTargetRefV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const backendTarget = readPersistedBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'goose' });
    const screen = await renderSettingsView(<MissingRegistryAgentNotice backendTarget={backendTarget} />);
    const button = 'missing-registry-agent-add';
    await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId(button)?.props.disabled).toBe(false);
    });
    await screen.pressByTestIdAsync(button);
    await waitForHomeGovernance(() => expect(boundary.acpWrites()).toBe(1));
    const saved = AcpCatalogRowMutationV1Schema.shape.content.parse(boundary.acpContent());
    if (saved.t !== 'plain') throw new Error('Expected the plain Account catalog');
    expect(saved.v.definitions).toEqual([expect.objectContaining({
        id: backendTarget.kind === 'agent' ? backendTarget.definitionId : backendTarget.configuredBackendId,
        origin: expect.objectContaining({ provenance: expect.objectContaining({ sourceId: ACP, itemId: 'goose',
            ref: { kind: 'version', version: '1.78.2' } }) }),
    })]);
    await waitForHomeGovernance(() => expect(screen.findByTestId(button)).toBeNull());
});
