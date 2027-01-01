import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, renderScreen as renderAppScreen, standardCleanup } from '@/dev/testkit';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';
import { createMachineFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installBundledProviderDeclarationsRpcBoundary,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { WorkflowSessionAuthoringSelectionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AgentConfigOptionsProbeObservationSchema, AgentModelsProbeObservationSchema,
    type CapabilitiesInvokeRequest } from '@happier-dev/protocol/capabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { act } from 'react-test-renderer';

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
installAgentInputCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: 'Image' }));

const { useSessionAuthoringEnginePicker } = await import('./useSessionAuthoringEnginePicker');
const { t } = await import('@/text');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { resetDynamicModelProbeCacheForTests } = await import('@/sync/domains/models/dynamicModelProbeCache');
const account = createProviderSettingsAccountHarness();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

function renderScreen(element: React.ReactElement) {
    return renderAppScreen(<InjectedAuthProvider credentials={account.credentials}>{element}</InjectedAuthProvider>);
}
afterEach(async () => { await standardCleanup(); await account.reset(); rpc.reset(); });

async function restoreModelProbeMachine(machineId: string) {
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, request => ({ ok: true, result:
        (request.payload as CapabilitiesInvokeRequest).method === 'probeConfigOptions'
            ? AgentConfigOptionsProbeObservationSchema.parse({ configOptions: [] })
            : AgentModelsProbeObservationSchema.parse({ availableModels: [{ id: 'terra', name: 'Terra' }],
                supportsFreeform: false, runtimeDescriptorV1Accepted: true, source: 'dynamic' }),
    }));
    const restored = await account.restore({ currentAccount: true, waivedActions: ['agents.models.list', 'agents.config_options.list'] });
    resetDynamicModelProbeCacheForTests();
    return restored.serverId;
}

function nativeModelRequests() {
    return rpc.state.requests.filter(request => request.method === RPC_METHODS.CAPABILITIES_INVOKE)
        .map(request => request.payload as CapabilitiesInvokeRequest)
        .filter(payload => payload.method === 'probeModels');
}

it('reads the chosen Machine\'s Agents only once the open picker renders its demand', async () => {
    const machineId = 'machine-readiness';
    const serverId = await restoreModelProbeMachine(machineId);
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values: {}, onChangeFields: () => {},
        facts: { agentPickerContext: { machineId, serverId, directory: '/repo' } } }));
    // The Agent inventory starts with what this Machine's plugins contribute.
    const inventoryReads = () => rpc.state.requests
        .filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length;
    expect(inventoryReads()).toBe(0);
    await renderScreen(<>{hook.getCurrent().readinessDemand}</>);
    await vi.waitFor(() => expect(inventoryReads()).toBeGreaterThan(0));
});

it.each(['Workflow replay', 'reviewer'] as const)('offers Agent setup when opening the cold %s picker', async surface => {
    const machineId = surface === 'Workflow replay' ? 'replay-machine' : 'reviewer-machine';
    const serverId = await restoreModelProbeMachine(machineId);
    account.home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: {
        status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } },
    } });
    const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({
        protocolVersion: 1, projection: { ...projection, agentsById: {
            codex: { ...projection.agentsById.codex, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        } },
    }));
    const codex = capabilities.results['cli.codex']!;
    const checkedAt = Date.now();
    rpc.setResponse(RPC_METHODS.CAPABILITIES_DETECT, {
        ...capabilities, results: { 'cli.codex': { ...codex, checkedAt, data: { ...codex.data,
            installed: false, version: null, isLoggedIn: false,
            signIn: { ...codex.data.signIn, status: 'signedOut' },
            authStatus: { state: 'logged_out', checkedAt },
        } } },
    });
    const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
    const { WorkflowRunAgentOverrideField } = await import('@/components/workflows/run/WorkflowRunAgentOverrideField');
    const { useReviewerEngineChanges } = await import('@/components/reviews/detail/reviewerEngineChange');
    const placement = { serverId, machineId, directory: '/repo' };
    function Reviewer() {
        const { present } = useReviewerEngineChanges(placement);
        return <>{present({ id: 'lead', label: 'Lead', mark: null, continuity: 'fresh' }, undefined).engine}</>;
    }

    const screen = await renderScreen(surface === 'Workflow replay'
        ? <WorkflowRunAgentOverrideField {...placement} step="Check changes" value={undefined} disabled={false} onChange={vi.fn()} />
        : <Reviewer />);
    const reads = () => rpc.state.requests.filter(request => request.machineId === machineId && request.method === RPC_METHODS.CAPABILITIES_DETECT);
    expect(reads()).toHaveLength(0);
    await screen.pressByTestIdAsync(surface === 'Workflow replay'
        ? 'workflow-run-another-agent-field' : 'review-new-round:reviewer:lead:engine');
    const choice = () => screen.findAllByType(AgentInputChipPickerPopover)
        .flatMap(picker => picker.props.options).find(option => option.id === 'agent:happier.agent.codex/codex');
    await waitForHomeGovernance(() => expect(reads().length).toBeGreaterThan(0));
    await waitForHomeGovernance(() => expect(choice()).toMatchObject({ sectionId: 'notOnMachine' }));
    await screen.pressByTestIdAsync(`agent-input-chip-picker.option:${choice()!.id}`);
    expect(screen.findByTestId('engine-setup.codex.checkAgain')).not.toBeNull();
});

it('keeps the last engine choices on HTTP 503 and offers Retry through the picker', async () => {
    const answer = { body: { status: 'present', revision: 1, content: { t: 'plain', v: {
        v: 1, definitions: [{ id: 'qa-review', name: 'qa-review', title: 'QA Review',
            launch: { kind: 'command', command: 'review', args: [] }, env: {},
            capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
                supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 1 }],
    } } } };
    const { serverId } = await account.restore({ httpAnswers: { [ACP_CATALOG_ROWS_ROUTE_V1]: answer } });
    const { useSessionAuthoringControlFacts } = await import('./useSessionAuthoringControlFacts');
    const { invalidateAcpCatalogProjection } = await import('@/sync/engine/settings/acpCatalogEngine');
    const hook = await renderHook(() => {
        const facts = useSessionAuthoringControlFacts({ machineId: null, serverId });
        return useSessionAuthoringEnginePicker({ values: {}, facts, onChangeFields: () => {} });
    });
    const choice = () => hook.getCurrent().options.find(option => option.label === 'QA Review');
    const failure = () => hook.getCurrent().options.find(option => option.id === 'session-authoring-engine-catalog-unavailable');
    await vi.waitFor(() => expect(choice()).toMatchObject({ disabled: false }));
    account.home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { status: 503, body: { error: 'database_connection_unavailable' } });
    await act(async () => { await invalidateAcpCatalogProjection({ serverId, accountId: 'account-a' }); });
    expect.soft(choice()).toMatchObject({ disabled: true });
    const detail = failure()?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('The failed engine catalog has no Retry presentation');
    const screen = await renderScreen(detail);
    account.home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, answer);
    await screen.pressByTestIdAsync('session-authoring-engine-catalog-unavailable:action');
    await vi.waitFor(() => {
        expect(failure()).toBeUndefined();
        expect(choice()).toMatchObject({ disabled: false });
    });
});

it('honors unavailable rows and stages only the engine when choosing an existing-Session option', async () => {
    const { serverId } = await account.restore();
    const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex', 'claude'] });
    const agentTargets = entries.flatMap(entry => entry.backendTarget.kind === 'agent' ? [{
        id: entry.backendTargetKey, label: entry.title, agentId: entry.agentId,
        target: entry.backendTarget, pickerEntry: entry,
    }] : []);
    const current = agentTargets.find(option => option.agentId === 'codex')!;
    const blocked = agentTargets.find(option => option.agentId === 'claude')!;
    const onChangeFields = vi.fn();
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({
        values: {},
        facts: { agentTargets, agentPickerContext: { machineId: 'm1', serverId, directory: '/repo' } },
        engineOptions: [
            { id: current.id, label: current.label },
            { id: blocked.id, label: blocked.label, disabled: true, subtitle: t('workflows.input.unavailable') },
        ],
        onChangeFields,
    }));
    const picker = hook.getCurrent();
    expect(picker.options.find(option => option.id === blocked.id)).toMatchObject({
        disabled: true, subtitle: t('workflows.input.unavailable'),
    });
    picker.onSelect(blocked.id);
    expect(onChangeFields).not.toHaveBeenCalled();
    picker.onSelect(current.id);
    expect(onChangeFields).toHaveBeenCalledWith({ agentTarget: current.target,
        modelSelection: undefined, acpSessionModeId: undefined, sessionConfigOptionOverrides: undefined });
});

it.each(['same engine', 'mixed engines'] as const)('stages a model without clearing running modes or configuration for %s', async (recipients) => {
    const machineId = 'm1';
    const serverId = await restoreModelProbeMachine(machineId);
    const { planExistingSessionChanges } = await import('@happier-dev/protocol/sessions/authoring/existingSessionPlanner');
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    if (entry.backendTarget.kind !== 'agent') throw new Error('expected_agent_target');
    const agentTarget = entry.backendTarget;
    const onChangeFields = vi.fn();
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({
        values: WorkflowSessionAuthoringSelectionSchema.parse({
            agentTarget,
            profileId: 'workflow-profile',
            runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'served-pool' },
            } },
        }), onChangeFields,
        facts: { agentPickerContext: { machineId, serverId, directory: '/repo' },
            agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: agentTarget, agentId: 'codex', pickerEntry: entry }] },
        engineOptions: [{ id: entry.backendTargetKey, label: 'Codex' }],
    }));
    const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
    const screen = await renderScreen(detail);
    const optionId = 'model-picker-overlay-option:' + JSON.stringify([entry.backendTargetKey, null, 'terra']);
    await waitForHomeGovernance(() => expect(screen.findByTestId(optionId), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync(optionId);

    const current = { address: { serverId, sessionId: 'already-codex' }, agentId: 'happier.agent.codex/codex',
        machineId, availableModeIds: [],
        sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 1, overrides: { reasoning_effort: { value: 'high', updatedAt: 1 } } } };
    const other = { ...current, address: { serverId, sessionId: 'other' },
        agentId: recipients === 'mixed engines' ? 'happier.agent.claude/claude' : current.agentId };
    expect(onChangeFields).toHaveBeenCalled();
    const plan = planExistingSessionChanges(onChangeFields.mock.lastCall?.[0], [current, other], 'Hello');
    expect(plan.stages.map(stage => stage.actionId)).toEqual(recipients === 'mixed engines'
        ? ['session.agent.transition', 'session.model.set', 'session.message.send']
        : ['session.model.set', 'session.message.send']);
    expect(plan.stages.find(stage => stage.actionId === 'session.model.set')?.targets).toEqual(
        recipients === 'mixed engines' ? [current.address] : [current.address, other.address],
    );
    expect(plan.stages.at(-1)).toMatchObject({ targets: [current.address, other.address], input: { message: 'Hello', modelOverride: 'terra' } });
});

it.each([false, true])('offers an Agent and its model alone where the host takes nothing else (%s)', async agentAndModelOnly => {
    const machineId = 'm-run';
    const serverId = await restoreModelProbeMachine(machineId);
    rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, request => ({ ok: true, result:
        (request.payload as CapabilitiesInvokeRequest).method === 'probeConfigOptions'
            ? AgentConfigOptionsProbeObservationSchema.parse({ configOptions: [
                { id: 'reasoning_effort', category: 'thought_level', name: 'Thinking', type: 'select',
                    currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
                { id: 'mode', category: 'mode', name: 'Mode', type: 'select',
                    currentValue: 'review', options: [{ value: 'review', name: 'Review' }, { value: 'edit', name: 'Edit' }] },
                { id: 'speed', name: 'Speed', type: 'select',
                    currentValue: 'normal', options: [{ value: 'normal', name: 'Normal' }, { value: 'fast', name: 'Fast' }] },
            ] })
            : AgentModelsProbeObservationSchema.parse({ availableModels: [{ id: 'terra', name: 'Terra' }],
                supportsFreeform: false, runtimeDescriptorV1Accepted: true, source: 'dynamic' }),
    }));
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    if (entry.backendTarget.kind !== 'agent') throw new Error('expected_agent_target');
    const agentTarget = entry.backendTarget;
    const values = WorkflowSessionAuthoringSelectionSchema.parse({
        agentTarget,
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
        connectedServices: { v: 2, bindingsByServiceId: {} },
    });
    const onChangeFields = vi.fn();
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values, onChangeFields, agentAndModelOnly, facts: {
        agentPickerContext: { machineId, serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: agentTarget, agentId: 'codex', pickerEntry: entry }],
    } }));
    const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
    const screen = await renderScreen(detail);
    const optionId = 'model-picker-overlay-option:' + JSON.stringify([entry.backendTargetKey, null, 'terra']);
    await waitForHomeGovernance(() => expect(screen.findByTestId(optionId), screen.getTextContent()).not.toBeNull());
    expect(nativeModelRequests()[0]?.params).toMatchObject({ runtimeDescriptorV1: values.runtimeDescriptorV1 });
    const configControl = (id: string) => screen.findByTestId(`agent-input-config-option:${id}`);
    const configIds = ['reasoning_effort', 'mode', 'speed'];
    if (agentAndModelOnly) {
        for (const id of configIds) expect(configControl(id)).toBeNull();
    } else {
        await waitForHomeGovernance(() => {
            for (const id of configIds) expect(configControl(id), screen.getTextContent()).not.toBeNull();
        });
    }
    expect(onChangeFields).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(optionId);
    const written = onChangeFields.mock.lastCall![0];
    expect(written).toMatchObject({ agentTarget, modelSelection: { ref: { modelId: 'terra' } } });
    expect(Object.keys(written).sort().join()).toBe(agentAndModelOnly ? 'agentTarget,modelSelection'
        : 'acpSessionModeId,agentTarget,modelSelection,sessionConfigOptionOverrides');
});

it('offers models probed with the authored service, profile and runtime instead of Account defaults', async () => {
    const machineId = 'authored-machine';
    const serverId = await restoreModelProbeMachine(machineId);
    const values = WorkflowSessionAuthoringSelectionSchema.parse({
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        profileId: 'workflow-profile',
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
        connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'served-pool' },
        } },
    });
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values, facts: {
        agentPickerContext: { machineId, serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: values.agentTarget!, agentId: 'codex', pickerEntry: entry }],
    } }));
    expect(nativeModelRequests()).toEqual([]);
    const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
    const screen = await renderScreen(detail);
    await waitForHomeGovernance(() => {
        expect(nativeModelRequests()[0]?.params, screen.getTextContent()).toMatchObject({ connectedServices: values.connectedServices,
            profileId: values.profileId, runtimeDescriptorV1: values.runtimeDescriptorV1 });
    });
    await vi.waitFor(() => expect(screen.findByTestId('model-picker-overlay-option:["agent:happier.agent.codex/codex",null,"terra"]')).not.toBeNull());
});

it('chooses installed signed-out executables and opens setup for a missing executable', async () => {
    const { serverId } = await account.restore();
    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
    const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
    const { useSessionAuthoringControlFacts } = await import('./useSessionAuthoringControlFacts');
    const item = (agentId: string, installed: boolean, signIn: 'signedIn' | 'signedOut') => MachineAgentInventoryItemSchema.parse({
        agentId, title: agentId, installed, version: installed ? '1' : null, latestVersion: null, update: { supported: false, command: null },
        signIn: { status: signIn, loginSupport: 'login_terminal' }, platform: { supported: true },
        install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
    });
    machineAgentInventoryStore.publish(serverAccountScopedResourceKey({ serverId, accountId: 'account-a' }, 'machine-agents', 'm1'),
        { status: 'ready', lastCheckedAt: 1, items: [item('claude', true, 'signedIn'), item('codex', true, 'signedOut'), item('gemini', false, 'signedOut')] });
    const hook = await renderHook(() => {
        const facts = useSessionAuthoringControlFacts({ machineId: 'm1', serverId, directory: '/repo' });
        return useSessionAuthoringEnginePicker({ values: {}, facts, onChangeFields: () => {} });
    });
    const rows = hook.getCurrent().options;
    const row = (agentId: string) => rows.find(option => option.id.endsWith(`/${agentId}`)) as
        (typeof rows)[number] & { sectionId?: string; statusMarker?: unknown } | undefined;
    // Executable selection precedes credential admission, while missing executables need setup.
    const setupRows = rows.filter(option => (
        option.sectionId === 'notOnMachine' && option.onSelectImmediate === undefined && option.renderDetailContent
    ));
    expect(setupRows.map(option => option.id.split('/').pop()).sort()).toEqual(['gemini']);
    expect(row('claude')?.onSelectImmediate).toBeTypeOf('function');
    expect(row('codex')?.onSelectImmediate).toBeTypeOf('function');
    expect(row('gemini')?.sectionId).toBe('notOnMachine');
    expect(row('codex')?.sectionId).toBeUndefined();
    const detail = row('gemini')?.renderDetailContent?.({ onRequestClose: () => {} });
    if (!React.isValidElement(detail)) throw new Error('missing_setup_detail');
    const screen = await renderScreen(detail);
    expect(screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('engine-setup-pane.'))).not.toHaveLength(0);
});

it('keeps a saved not-ready Agent selected and says why, never swapping it', async () => {
    const { serverId } = await account.restore();
    const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude', 'codex'] });
    const codex = entries.find(entry => entry.agentId === 'codex')!;
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const facts = { agentPickerContext: { machineId: 'm1', serverId, directory: '/repo' },
        agentTargets: [{ id: codex.backendTargetKey, label: 'Codex', target, agentId: 'codex', pickerEntry: codex, readiness: 'needsSignIn' as const }] };
    const saved = await renderHook(() => useSessionAuthoringEnginePicker({ values: { agentTarget: target }, facts, onChangeFields: () => {} }));
    expect(saved.getCurrent().selectedOptionId).toBe(codex.backendTargetKey);
    expect(saved.getCurrent().selectedNotReadyReason).toBe(t('machineAgents.needsSignIn'));
    expect(saved.getCurrent().options.find(option => option.id === codex.backendTargetKey)).not.toMatchObject({ disabled: true });
});

it('offers "Same as session" as a first-class choice that clears the authored engine', async () => {
    const { serverId } = await account.restore();
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const onChangeFields = vi.fn();
    const facts = { agentPickerContext: { machineId: 'm1', serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: codex, agentId: 'codex', pickerEntry: entry }] };
    const inherited = await renderHook(() => useSessionAuthoringEnginePicker({ values: {}, facts, onChangeFields, inherit: { kind: 'session' } }));
    expect(inherited.getCurrent().selectedOptionId).toBe('inherit');
    const explicit = await renderHook(() => useSessionAuthoringEnginePicker({ values: { agentTarget: codex }, facts, onChangeFields, inherit: { kind: 'session' } }));
    expect(explicit.getCurrent().selectedOptionId).toBe(entry.backendTargetKey);
    explicit.getCurrent().options.find(option => option.id === 'inherit')?.onSelectImmediate?.();
    expect(onChangeFields).toHaveBeenLastCalledWith({ agentTarget: undefined, modelSelection: null, acpSessionModeId: null, sessionConfigOptionOverrides: null });
});

it('projects each Agent target\'s readiness on the exact Machine from the Machine Agent inventory', async () => {
    const { serverId } = await account.restore();
    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
    const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
    const { useSessionAuthoringControlFacts } = await import('./useSessionAuthoringControlFacts');
    const item = (agentId: string, signIn: 'signedIn' | 'signedOut') => MachineAgentInventoryItemSchema.parse({
        agentId, title: agentId, installed: true, version: '1', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: signIn, loginSupport: 'login_terminal' }, platform: { supported: true },
        install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
    });
    machineAgentInventoryStore.publish(serverAccountScopedResourceKey({ serverId, accountId: 'account-a' }, 'machine-agents', 'm1'),
        { status: 'ready', lastCheckedAt: 1, items: [item('claude', 'signedIn'), item('codex', 'signedOut')] });
    const hook = await renderHook(() => useSessionAuthoringControlFacts({ machineId: 'm1', serverId, directory: '/repo' }));
    const readiness = Object.fromEntries((hook.getCurrent().agentTargets ?? [])
        .filter(target => target.agentId === 'claude' || target.agentId === 'codex').map(target => [target.agentId, target.readiness]));
    expect(readiness).toEqual({ claude: 'ready', codex: 'needsSignIn' });
});

it('reads a Machine\'s Agent readiness itself while open, through the one inventory owner, and not while closed', async () => {
    const { serverId } = await account.restore();
    const { readMachineAgentsForScope } = await import('@/agents/machineAgents/useMachineAgents');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useSessionAuthoringControlFacts } = await import('./useSessionAuthoringControlFacts');
    const hook = await renderHook(() => {
        const facts = useSessionAuthoringControlFacts({ machineId: 'm-unread', serverId, directory: '/repo' });
        const picker = useSessionAuthoringEnginePicker({ values: {}, facts, onChangeFields: () => {} });
        return { picker, lifetime: useServerCredentialAccountScopeBinding(serverId).binding };
    });
    const status = () => readMachineAgentsForScope(hook.getCurrent().lifetime!, 'm-unread').status;
    // A closed picker and its facts only observe: nothing has read this Machine yet.
    expect(status()).toBe('idle');
    const demand = hook.getCurrent().picker.readinessDemand;
    if (!React.isValidElement(demand)) throw new Error('missing_readiness_demand');
    await renderScreen(demand);
    await vi.waitFor(() => expect(status()).not.toBe('idle'));
});

it('chooses no model while the Sessions it writes to differ, and says so on the running line (Mixed)', async () => {
    const { serverId } = await account.restore();
    resetDynamicModelProbeCacheForTests();
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const facts = { agentPickerContext: { machineId: 'm1', serverId, directory: '/repo' },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: codex, agentId: 'codex', pickerEntry: entry }] };
    const mixed = { label: 'Mixed', applyTiming: t('agentInput.model.applyTimingNextMessage') };
    const renderDetail = async (values: { agentTarget?: typeof codex }) => {
        const hook = await renderHook(() => useSessionAuthoringEnginePicker({ values, facts, onChangeFields: () => {}, mixedSelection: mixed }));
        const detail = hook.getCurrent().options[0]?.renderDetailContent?.({ onRequestClose: () => {} });
        if (!React.isValidElement(detail)) throw new Error('missing_picker_detail');
        const screen = await renderScreen(detail);
        const options = () => screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('model-picker-overlay-option:'));
        await vi.waitFor(() => expect(options().length).toBeGreaterThan(0));
        // A chosen card says so to assistive tech (web aria-selected, native accessibilityState).
        const chosen = () => new Set(screen.findAll(node => node.props['aria-selected'] === true
            || node.props.accessibilityState?.selected === true).map(node => String(node.props.id ?? node.props.testID ?? node.props.accessibilityLabel)));
        return { screen, chosen };
    };
    const unstaged = await renderDetail({});
    expect(unstaged.chosen().size).toBe(0);
    expect(unstaged.screen.getTextContent()).toContain(`${t('agentInput.model.running', { model: 'Mixed' })} · ${mixed.applyTiming}`);
    // Once an Agent is staged the pane shows that choice, as every other host does.
    const staged = await renderDetail({ agentTarget: codex });
    expect(staged.chosen().size).toBeGreaterThan(0);
});
