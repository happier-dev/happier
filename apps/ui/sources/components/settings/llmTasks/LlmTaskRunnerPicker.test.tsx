import * as React from 'react';
import '@/dev/testkit/harness/syncSingletonLoader';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import type { LlmTaskIdV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

const { describeDaemonProjection } = vi.hoisted(() => ({ describeDaemonProjection: vi.fn() }));

// Home HTTP and Machine RPC are the boundaries; Action admission, the account action path,
// the shared engine controls and the runner adapter stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const invoke = async (request: Readonly<{ method: string }>): Promise<unknown> => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            describeDaemonProjection();
            return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                projection: { v: 2, generation: 1, familiesById: {} } });
        }
        return {};
    };
    return createServerScopedMachineRpcBoundaryMock(invoke as typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope);
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@expo/vector-icons/Ionicons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    const icons = createExpoVectorIconsMock();
    return { default: icons.Ionicons, Ionicons: icons.Ionicons };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('expo-image', () => ({ Image: 'Image' }));

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const disposeActionLoader = await installRealActionExecutorModuleLoader();
afterAll(disposeActionLoader);
const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { renderSettingsView } = await import('@/dev/testkit/harness/settingsViewHarness');
const { getStorage } = await import('@/sync/domains/state/storage');
const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { standardCleanup } = await import('@/dev/testkit/cleanup/standardCleanup');
const { LlmTaskRunnerControls, LlmTaskRunnerPicker, LLM_TASK_RUNNER_AUTO_OPTION_ID } = await import('./LlmTaskRunnerPicker');

const CODEX_TARGET = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const CODEX_KEY = 'agent:happier.agent.codex/codex';
const LUNA = { agentTargetKey: CODEX_KEY, providerConnectionId: null, modelId: 'gpt-6-luna' };

type Answer = (input: Record<string, unknown>) => unknown;

async function setup(answer: Answer, fixtureId = 'task-runner') {
    const serverUrl = `https://${fixtureId}.example.test`;
    const serverIdentityId = `srv_${fixtureId.replaceAll('-', '_')}`;
    const accountId = `${fixtureId}-account`;
    const token = `test.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.test`;
    const homeId = await homes.addHome({ name: 'Task runner', serverUrl, serverIdentityId,
        accountId, credentials: { token }, accountEncryptionMode: 'plain', currentAccount: true });
    homes.answer(homeId, '/v1/account/encryption/currentness', { body: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } });
    const machine = createMachineFixture({ id: 'task-runner-machine', activeAt: Date.now() });
    const inputs: Record<string, unknown>[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId,
        machineId: machine.id, actionId: 'agents.models.list', tokenEpoch: 1,
        execute(input) {
            const record = input as Record<string, unknown>;
            inputs.push(record);
            return { items: [], llmTaskRunner: answer(record) };
        } });
    for (const path of ['/v1/machines', '/v1/machines/read-batch', '/v1/actions/agents.models.list/execution-authorization', '/v1/actions/agents.models.list']) {
        homes.answer(homeId, path, { select: async input => {
            const response = await boundary.handle(new URL(path, serverUrl), input === undefined ? undefined
                : { method: 'POST', body: JSON.stringify(input) });
            if (!response) throw new Error(`Unexpected boundary path: ${path}`);
            return { body: await response.json() };
        } });
    }
    const scope = { serverId: homeId, accountId };
    getStorage().setState({ settingsScope: scope, profileScope: scope,
        machines: { [machine.id]: machine }, machineListByServerId: { [homeId]: [machine] } });
    const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
    const facts = {
        agentPickerContext: { machineId: machine.id, serverId: homeId, directory: null },
        agentTargets: [{ id: entry.backendTargetKey, label: 'Codex', target: CODEX_TARGET, agentId: 'codex', pickerEntry: entry }],
    };
    async function publishOnlineMachine() {
        const { fetchAndApplyMachines } = await import('@/sync/engine/machines/syncMachines');
        const { publishMachineActivity } = await import('@/sync/domains/machines/machineActivity');
        await fetchAndApplyMachines({
            credentials: { token }, expectedAccountMode: 'plain', encryption: null, machineDataKeys: new Map(),
            sourceServerId: homeId, throwOnError: true, replace: true,
            request: (path, init) => homes.request(new URL(path, serverUrl), init),
            applyMachines: (rows, replace) => getStorage().getState().applyMachines(rows, replace, {
                sourceServerId: homeId, sourceAccountId: accountId,
            }),
            onListComplete: () => getStorage().getState().markMachineListSettled(homeId),
        });
        publishMachineActivity(machine, { active: true, activeAt: machine.activeAt }, []);
    }
    return { homeId, serverUrl, machine, inputs, facts, publishOnlineMachine };
}

async function renderPicker(task: LlmTaskIdV1, initial: LlmTaskRunnerChoiceV1 | null, env: Awaited<ReturnType<typeof setup>>,
    extra: Readonly<{ unsetMeansAuto?: boolean; sessionAgentTargetKey?: string }> = {}) {
    const changes: LlmTaskRunnerChoiceV1[] = [];
    function Host() {
        const [value, setValue] = React.useState(initial);
        return <LlmTaskRunnerControls task={task} value={value} machineId={env.machine.id} serverId={env.homeId} facts={env.facts}
            {...extra} onChange={next => { changes.push(next); setValue(next); }} />;
    }
    const screen = await renderSettingsView(<Host />);
    const engineChip = () => screen.findAll(node => node.props?.controlId === 'engine' && node.props?.valueLabel !== undefined)[0]!;
    const popover = () => screen.findAll(node => node.type === AgentInputChipPickerPopover)[0]!;
    const permission = () => screen.findAll(node => node.type === SegmentedChoiceItem);
    return { screen, changes, engineChip, popover, permission };
}

describe('background task runner picker', () => {
    const initialStorage = getStorage().getState();
    beforeEach(async () => { await homes.reset(); });
    afterEach(async () => { standardCleanup(); getStorage().setState(initialStorage, true); await homes.reset(); });

    it('reads Auto as what the Machine runs right now, from the task runner owner', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna',
            runner: { v: 1, modelSelection: LUNA, permissionMode: 'no_tools',
                sessionConfigOptionOverrides: { v: 1, updatedAt: 0, overrides: { reasoning_effort: { value: 'low', updatedAt: 0 } } } } }));
        const picker = await renderPicker('memory_hints', null, env);
        await vi.waitFor(() => expect(picker.engineChip().props.valueLabel).toBe('Auto — currently Codex · GPT-6-Luna · Low'));
        expect(env.inputs[0]).toMatchObject({ purpose: 'llm_task_runner', task: 'memory_hints', machineId: env.machine.id,
            choice: { v: 1, mode: 'auto', permissionMode: 'no_tools' } });
        expect(picker.engineChip().props.selectedOptionId).toBe(LLM_TASK_RUNNER_AUTO_OPTION_ID);
        expect(picker.changes).toEqual([]);
    });

    it('shows task-specific Auto runners under inherited Background Tasks settings', async () => {
        const env = await setup(input => ({
            ok: true, source: 'auto', title: input.task === 'session_title' ? 'Title model' : 'Dictation model',
            runner: { v: 1, modelSelection: LUNA, permissionMode: 'no_tools' },
        }), 'background-default-tasks');
        await env.publishOnlineMachine();
        getStorage().setState(state => ({ settings: {
            ...state.settings, backgroundTasksDefaultRunnerV1: { v: 1, mode: 'auto' },
            sessionTitleRunnerV1: null, voiceCleanupRunnerV1: 'inherit',
        } }));
        const { BackgroundTasksSettingsView } = await import('./BackgroundTasksSettingsView');
        const { BACKGROUND_TASKS_SETTINGS: { settings: refs } } = await import('./backgroundTasksSettings');
        const screen = await renderSettingsView(<BackgroundTasksSettingsView />);
        const press = async (anchor: string) => {
            await act(async () => { screen.pressRow(`background-tasks-${anchor}`); });
        };
        const engineLabel = (row: string) => screen.findAllByTestId(`background-tasks-${row}-agentTarget`)
            .find(node => node.props?.controlId === 'engine')?.props.valueLabel;

        await press(refs.sessionTitleRunner.anchor);
        await vi.waitFor(() => expect(engineLabel('session_title')).toContain('Title model'));
        await press(refs.voiceCleanupRunner.anchor);
        await vi.waitFor(() => expect(engineLabel('voice_cleanup')).toContain('Dictation model'));
        await press(refs.defaultRunner.anchor);
        expect(engineLabel('default-runner')).toBe('Auto');
        expect(env.inputs.map(({ task }) => task)).toEqual(['session_title', 'voice_cleanup']);
        expect(getStorage().getState().settings).toMatchObject({ sessionTitleRunnerV1: null, voiceCleanupRunnerV1: 'inherit' });
    });

    it('says nothing is ready when the owner refuses, instead of naming another Agent', async () => {
        const env = await setup(() => ({ ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', reason: 'no_ready_agent',
            unavailableAgents: [{ agentTargetKey: CODEX_KEY, reason: 'sign_in_required' }] }));
        const picker = await renderPicker('session_replay_summary', null, env);
        await vi.waitFor(() => expect(picker.engineChip().props.valueLabel).toBe('Auto — nothing ready'));
    });

    it('writes an explicit engine as a runner, keeps its connected route and effort, and returns to Auto', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna', runner: { v: 1, modelSelection: LUNA } }));
        const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
        const effort = { v: 1 as const, updatedAt: 1, overrides: { reasoning_effort: { value: 'low', updatedAt: 1 } } };
        const picker = await renderPicker('memory_hints', { v: 1, modelSelection: LUNA, connectedServices,
            sessionConfigOptionOverrides: effort, permissionMode: 'no_tools' }, env);
        expect(env.inputs).toEqual([]);
        // Read-only keeps the chosen Agent, model, connected route and effort.
        await act(async () => { picker.permission()[0]!.props.onChange('read_only'); });
        expect(picker.changes.at(-1)).toEqual({ v: 1, modelSelection: LUNA, connectedServices,
            sessionConfigOptionOverrides: effort, permissionMode: 'read_only' });
        await act(async () => { picker.popover().props.onSelect(LLM_TASK_RUNNER_AUTO_OPTION_ID); });
        expect(picker.changes.at(-1)).toEqual({ v: 1, mode: 'auto', permissionMode: 'read_only' });
        // Choosing the Agent from Auto starts an explicit runner on its own default model.
        await act(async () => { picker.popover().props.onSelect(picker.popover().props.options.find((option: { id: string }) => option.id !== LLM_TASK_RUNNER_AUTO_OPTION_ID).id); });
        expect(picker.changes.at(-1)).toEqual({ v: 1, modelSelection: { agentTargetKey: CODEX_KEY, providerConnectionId: null, modelId: 'default' },
            permissionMode: 'read_only' });
    });

    it('offers only the permission levels the task allows', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna', runner: { v: 1, modelSelection: LUNA } }));
        const memory = await renderPicker('memory_hints', null, env);
        expect(memory.permission().map(item => item.props.options.map((option: { id: string }) => option.id))).toEqual([['no_tools', 'read_only']]);
        standardCleanup();
        const commit = await renderPicker('scm_commit_message', null, env);
        expect(commit.permission()).toEqual([]);
    });

    it('asks the machine about the Session\'s own Agent when the surface has a Session', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna', runner: { v: 1, modelSelection: LUNA } }));
        const picker = await renderPicker('scm_diff_summary', { v: 1, mode: 'auto' }, env, { sessionAgentTargetKey: CODEX_KEY });
        await vi.waitFor(() => expect(picker.engineChip().props.valueLabel).toBe('Auto — currently Codex · GPT-6-Luna'));
        expect(env.inputs[0]).toMatchObject({ purpose: 'llm_task_runner', task: 'scm_diff_summary', sessionAgentTargetKey: CODEX_KEY });
    });

    it('waits for the inherited Side Question picker to open before reading either cold catalog', async () => {
        const env = await setup(() => { throw new Error('Inheriting the Session never needs an Auto runner'); }, 'inherited-side-question-runner');
        const { ACP_CATALOG_ROWS_ROUTE_V1: acpPath } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        homes.answer(env.homeId, acpPath, { body: { status: 'deleted', revision: 1 } });
        const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
        const acpRequests = () => homes.requestsFor(acpPath).filter(request => request.serverUrl === env.serverUrl);
        describeDaemonProjection.mockClear();
        const screen = await renderSettingsView(<LlmTaskRunnerPicker task="side_question" leading="session"
            value={{ v: 1, mode: 'session' }} onChange={vi.fn()} machineId={env.machine.id} serverId={env.homeId}
            testIDPrefix="inherited-runner" />);
        expect(acpRequests()).toHaveLength(0);
        expect(describeDaemonProjection).not.toHaveBeenCalled();
        const trigger = screen.findAll(node => node.props.testID === 'inherited-runner-agentTarget' && typeof node.props.onPress === 'function')[0];
        expect(trigger).toBeDefined();
        await act(async () => { trigger!.props.onPress(); });
        await vi.waitFor(() => {
            expect(getAcpCatalogSnapshot(getStorage().getState().settingsScope)?.catalog.status).toBe('ready');
            expect(describeDaemonProjection).toHaveBeenCalledTimes(1);
        });
        expect(acpRequests()).toHaveLength(1);
        expect(env.inputs).toEqual([]);
    });

    it('shows an unset replay runner as not chosen, and choosing Auto stores Auto', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna', runner: { v: 1, modelSelection: LUNA } }));
        const picker = await renderPicker('session_replay_summary', null, env, { unsetMeansAuto: false });
        expect(picker.engineChip().props.selectedOptionId).not.toBe(LLM_TASK_RUNNER_AUTO_OPTION_ID);
        expect(env.inputs).toEqual([]);
        expect(picker.permission()).toEqual([]);
        await act(async () => { picker.popover().props.onSelect(LLM_TASK_RUNNER_AUTO_OPTION_ID); });
        expect(picker.changes).toEqual([{ v: 1, mode: 'auto', permissionMode: 'no_tools' }]);
    });

    it('loads the unset replay runner catalogs only after opening the engine picker', async () => {
        const env = await setup(() => { throw new Error('An unset replay summary has no Auto runner'); }, 'unset-replay-runner');
        const { ACP_CATALOG_ROWS_ROUTE_V1: acpPath } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        homes.answer(env.homeId, acpPath, { body: { status: 'deleted', revision: 1 } });
        homes.answer(env.homeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
        const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
        const acpRequests = () => homes.requestsFor(acpPath).filter(request => request.serverUrl === env.serverUrl);
        describeDaemonProjection.mockClear();
        const screen = await renderSettingsView(<LlmTaskRunnerPicker task="session_replay_summary"
            value={null} unsetMeansAuto={false} onChange={vi.fn()} machineId={env.machine.id} serverId={env.homeId} />);
        expect(acpRequests()).toHaveLength(0);
        expect(describeDaemonProjection).not.toHaveBeenCalled();

        const trigger = screen.findAll(node => node.props.testID === 'llm-task-runner-session_replay_summary-agentTarget'
            && typeof node.props.onPress === 'function')[0];
        expect(trigger).toBeDefined();
        await act(async () => { trigger!.props.onPress(); });
        await vi.waitFor(() => {
            expect(getAcpCatalogSnapshot(getStorage().getState().settingsScope)?.catalog.status).toBe('ready');
            expect(describeDaemonProjection).toHaveBeenCalledTimes(1);
        });
        expect(acpRequests()).toHaveLength(1);
        expect(env.inputs).toEqual([]);
    });

    it('defers cold catalogs and Auto runner resolution until opened when deferReadUntilOpen is set', async () => {
        const env = await setup(() => ({ ok: true, source: 'auto', title: 'GPT-6-Luna', runner: { v: 1, modelSelection: LUNA } }), 'deferred-deploy-runner');
        const { ACP_CATALOG_ROWS_ROUTE_V1: acpPath } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        homes.answer(env.homeId, acpPath, { body: { status: 'deleted', revision: 1 } });
        homes.answer(env.homeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
        const acpRequests = () => homes.requestsFor(acpPath).filter(request => request.serverUrl === env.serverUrl);
        describeDaemonProjection.mockClear();
        const screen = await renderSettingsView(<LlmTaskRunnerPicker task="deploy_suggestion"
            value={null} deferReadUntilOpen onChange={vi.fn()} machineId={env.machine.id} serverId={env.homeId}
            testIDPrefix="deferred-deploy-runner" />);
        expect(acpRequests()).toHaveLength(0);
        expect(describeDaemonProjection).not.toHaveBeenCalled();
        expect(env.inputs).toEqual([]);

        const trigger = screen.findAll(node => node.props.testID === 'deferred-deploy-runner-agentTarget'
            && typeof node.props.onPress === 'function')[0];
        expect(trigger).toBeDefined();
        await act(async () => { trigger!.props.onPress(); });
        await vi.waitFor(() => {
            expect(describeDaemonProjection).toHaveBeenCalledTimes(1);
            expect(acpRequests()).toHaveLength(1);
            expect(env.inputs).toHaveLength(1);
        });
    });
});
