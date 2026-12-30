import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import type { SessionWorkStateSnapshot } from '@/sync/domains/session/workState/sessionWorkStateTypes';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { SessionWorkStateContent } from './SessionWorkStateContent';
import { SessionWorkStatePopover } from './SessionWorkStatePopover';
import { AgentInputActionMenuSubmenuContext } from '@/components/sessions/agentInput/selection/agentInputActionMenuSubmenu';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { WorkflowTriggerUpdateRequestV1Schema, WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AutomationDefinitionListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const confirm = vi.hoisted(() => vi.fn());
const alert = vi.hoisted(() => vi.fn());
// The Action front door is the relay to the daemon that owns `workflow.trigger.*`: the boundary.
const execute = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => execute,
    createFrontDoorUiActionExecutor: () => execute,
}));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { alert, confirm },
}).module);

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).installTextModuleMock({
    translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
})());

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Text', props, props.children),
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props, null),
}));

vi.mock('@/components/ui/popover', async () => ({
    ...await import('@/components/ui/popover/modalAwareFloatingPopoverPortalOptions'),
    Popover: (props: any) => React.createElement('Popover', props, props.open ? (
        typeof props.children === 'function' ? props.children({ maxHeight: 360 }) : props.children
    ) : null),
}));

vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
    FloatingOverlay: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('FloatingOverlay', props, props.children),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: (props: Record<string, unknown>) => React.createElement('Switch', props, null),
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).installReactNativeWebMock({
    View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('View', props, props.children),
    Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Pressable', props, props.children),
    ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('ScrollView', props, props.children),
})());

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).installUnistylesMock()());

const SESSION_ID = 'session-goal-1';
const MACHINE_ID = 'machine-1';
let portableHome: string;
const renderedTrees: renderer.ReactTestRenderer[] = [];
let accountNumber = 0;

function goalSnapshot(goal: Readonly<{ tokenBudget?: number }> = {}): SessionWorkStateSnapshot {
    return {
        v: 1,
        backendId: 'opencode',
        updatedAt: 10,
        primaryItemId: 'goal:1',
        items: [{
            id: 'goal:1',
            kind: 'goal',
            origin: 'vendor',
            status: 'active',
            title: 'Every retry state has customer copy',
            updatedAt: 10,
            ...(goal.tokenBudget === undefined ? {} : { tokenBudget: goal.tokenBudget }),
        }],
    } as SessionWorkStateSnapshot;
}

function keepGoingSet(inputs: Record<string, unknown>) {
    return {
        automationId: 'automation-keep-going',
        scopeSessionId: SESSION_ID,
        revision: 3,
        enabled: true,
        health: 'available',
        target: { kind: 'workflow', ref: 'builtin:keep-going' },
        context: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inputs },
        triggers: [{
            id: 'trigger-keep-going',
            revision: 1,
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            kind: 'sessionLifecycle',
            subject: { kind: 'session', serverId: portableHome, sessionId: SESSION_ID },
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
            remainingOccurrences: null,
            status: { state: 'waiting', runId: null },
            triggerDefinitionEnvelope: 'opened-definition',
        }],
    };
}

function installTriggerHost(initialSets: readonly unknown[]) {
    let sets = [...initialSets];
    execute.mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
        if (actionId === 'workflow.trigger.list') return { ok: true, result: { lifetimeSession: { sessionId: SESSION_ID }, sets, pullRequestLinks: [] } };
        if (actionId === 'workflow.trigger.add') {
            const set = keepGoingSet(input.inputs as Record<string, unknown>);
            sets = [set];
            return { ok: true, result: { set, triggerId: 'trigger-keep-going' } };
        }
        if (actionId === 'workflow.trigger.remove') {
            const removed = sets[0] as ReturnType<typeof keepGoingSet>;
            sets = [];
            return { ok: true, result: { set: { ...removed, revision: removed.revision + 1, triggers: [] } } };
        }
        if (actionId === 'workflow.trigger.update') {
            const request = WorkflowTriggerUpdateRequestV1Schema.parse(input);
            const current = sets[0] as ReturnType<typeof keepGoingSet>;
            if (request.expectedRevision !== current.revision) return { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' };
            const set = { ...current, revision: current.revision + 1,
                context: { ...current.context, inputs: request.patch.inputs ?? current.context.inputs } };
            sets = [set];
            return { ok: true, result: { set } };
        }
        return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    });
    return { replaceSets: (next: readonly unknown[]) => { sets = [...next]; } };
}

function callsOf(actionId: string): unknown[][] {
    return execute.mock.calls.filter((call) => call[0] === actionId);
}

function goalControlElement(params: Readonly<{
    nativeGoalOwner: boolean;
    accountLifetime?: ServerAccountScopeLifetime;
    snapshot?: SessionWorkStateSnapshot;
    onSetGoal?: Mock;
    onClearGoal?: Mock;
    requestClose?: Mock;
}>) {
    return <SessionWorkStateContent
        open
        snapshot={params.snapshot ?? goalSnapshot()}
        editableGoal
        showEmptyGoalControls
        requestClose={params.requestClose ?? vi.fn()}
        onSetGoal={params.onSetGoal ?? vi.fn(async () => ({ ok: true }))}
        onClearGoal={params.onClearGoal ?? vi.fn(async () => ({ ok: true }))}
        continuation={{
            sessionId: SESSION_ID,
            machineId: MACHINE_ID,
            accountLifetime: params.accountLifetime ?? captureActiveServerAccountScopeLifetime(),
            nativeGoalOwner: params.nativeGoalOwner,
            agentLabel: 'OpenCode',
        }}
    />;
}

async function renderGoalControl(params: Parameters<typeof goalControlElement>[0]): Promise<renderer.ReactTestRenderer> {
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => { tree = renderer.create(goalControlElement(params)); });
    await act(async () => { await Promise.resolve(); });
    renderedTrees.push(tree!);
    return tree!;
}

/** The node carrying `testID` that owns the given prop (host or composite), so assertions read real props. */
function findByTestId(tree: renderer.ReactTestRenderer, testID: string, prop = 'value') {
    const nodes = tree.root.findAll((node) => node.props.testID === testID);
    const match = nodes.find((node) => prop in node.props) ?? nodes[0];
    if (!match) throw new Error(`No node with testID ${testID}`);
    return match;
}

function hasTestId(tree: renderer.ReactTestRenderer, testID: string): boolean {
    return tree.root.findAll((node) => node.props.testID === testID).length > 0;
}

describe('the Goal control: one continuation owner (FIN 04 §5.5, 07 S16c)', () => {
    afterEach(() => { act(() => { for (const tree of renderedTrees.splice(0)) tree.unmount(); }); });
    beforeEach(async () => {
        const { getServerProfileById, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        await upsertAndActivateServer({ serverUrl: 'https://goal-home.test', scope: 'tab' });
        const profile = getServerProfileById(getActiveServerSnapshot().serverId);
        if (!profile) throw new Error('Expected the selected Home profile');
        portableHome = profile.serverIdentityId ?? 'srv_goal_home';
        await setServerProfileIdentityForUrl(profile.serverUrl, portableHome);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ profileScope: { serverId: getActiveServerSnapshot().serverId, accountId: `goal-reader-${++accountNumber}` },
            automations: {}, workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
        execute.mockReset();
        confirm.mockReset();
        alert.mockReset();
    });

    it('closes the whole + menu once the Goal is saved and goes back to it on Cancel', async () => {
        installTriggerHost([]);
        const returnToMenu = vi.fn();
        const requestClose = vi.fn();
        const onSetGoal = vi.fn(async () => ({ ok: true }));
        const inMenu = (snapshot: SessionWorkStateSnapshot) => (
            <AgentInputActionMenuSubmenuContext.Provider value={{ returnToMenu, onSurfacePointerChange: () => {} }}>
                {goalControlElement({ nativeGoalOwner: false, snapshot, onSetGoal, requestClose })}
            </AgentInputActionMenuSubmenuContext.Provider>
        );
        let tree!: renderer.ReactTestRenderer;
        await act(async () => { tree = renderer.create(inMenu({ ...goalSnapshot(), primaryItemId: null, items: [] })); });
        renderedTrees.push(tree);

        await act(async () => findByTestId(tree, 'session-goal-cancel-button', 'onPress').props.onPress());
        expect(returnToMenu).toHaveBeenCalledTimes(1);
        expect(requestClose).not.toHaveBeenCalled();

        await act(async () => { tree.unmount(); });
        await act(async () => { tree = renderer.create(inMenu({ ...goalSnapshot(), primaryItemId: null, items: [] })); });
        renderedTrees.splice(renderedTrees.length - 1, 1, tree);
        await act(async () => findByTestId(tree, 'session-goal-objective-input', 'onChangeText').props.onChangeText('Every retry state has customer copy'));
        await act(async () => findByTestId(tree, 'session-goal-save-button', 'onPress').props.onPress());
        expect(onSetGoal).toHaveBeenCalledTimes(1);
        await act(async () => { tree.update(inMenu(goalSnapshot())); });

        expect(requestClose).toHaveBeenCalledTimes(1);
        expect(returnToMenu).toHaveBeenCalledTimes(1);
    });

    it('offers Retry when the first Keep going read fails and recovers the enabled switch', async () => {
        installTriggerHost([keepGoingSet({ maxRounds: 5, strikes: 2, secondOpinion: false })]);
        execute.mockResolvedValueOnce({ ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' });
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        await vi.waitFor(() => expect(hasTestId(tree, 'session-goal-keep-going-read-failed-action')).toBe(true));
        await act(async () => findByTestId(tree, 'session-goal-keep-going-read-failed-action', 'onPress').props.onPress());
        await vi.waitFor(() => expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(true));
        expect(hasTestId(tree, 'session-goal-keep-going-read-failed-action')).toBe(false);
    });

    it('detaches Keep going from the opened Home while another Home stays focused', async () => {
        const focusedScope = storage.getState().profileScope!;
        const addressedScope = { serverId: 'home-b', accountId: 'account-b' };
        const accountLifetime: ServerAccountScopeLifetime = {
            scope: addressedScope,
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const focusedSet = keepGoingSet({ maxRounds: 4, strikes: 3, secondOpinion: false });
        const addressedSet = keepGoingSet({ maxRounds: 9, strikes: 2, secondOpinion: true });
        storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse(focusedSet), queryKey: `session:${SESSION_ID}`,
        });
        installTriggerHost([addressedSet]);
        const addressedHost = execute.getMockImplementation()!;
        execute.mockImplementation((actionId, input, context) =>
            context.runtimeAccountId === addressedScope.accountId
                ? addressedHost(actionId, input, context)
                : { ok: true, result: { lifetimeSession: { sessionId: SESSION_ID }, sets: [focusedSet], pullRequestLinks: [] } });

        const goal = () => goalControlElement({ nativeGoalOwner: false, accountLifetime });
        const screen = await renderScreen(goal());
        const tree = screen.tree;
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('9');
        const toggle = findByTestId(tree, 'session-goal-keep-going-switch');
        expect(toggle.props.value).toBe(true);
        await act(async () => { toggle.props.onValueChange(false); });

        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(false);
        expect(callsOf('workflow.trigger.remove')).toEqual([[
            'workflow.trigger.remove', { automationId: addressedSet.automationId, triggerId: addressedSet.triggers[0].id },
            expect.objectContaining({ serverId: addressedScope.serverId, runtimeAccountId: addressedScope.accountId }),
        ]]);
        await screen.unmount();
        const reopened = await renderScreen(goal());
        await vi.waitFor(() => {
            expect(findByTestId(reopened.tree, 'session-goal-keep-going-switch').props).toMatchObject({
                disabled: false, value: false,
            });
        });
        expect(storage.getState().profileScope).toEqual(focusedScope);
        expect(storage.getState().workflowTriggerSetsById[focusedSet.automationId]).toMatchObject(focusedSet);
    });

    it('reflects another writer updating and removing Keep going while the Goal stays open', async () => {
        const host = installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: true })]);
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse({ ...keepGoingSet({ maxRounds: 8, strikes: 2, secondOpinion: false }), revision: 4 }),
            queryKey: `session:${SESSION_ID}`,
        }); });
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('8');
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.onChangeText(''); });
        const updated = { ...keepGoingSet({ maxRounds: 8, strikes: 4, secondOpinion: false }), revision: 5 };
        host.replaceSets([updated]);
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse(updated), queryKey: `session:${SESSION_ID}`,
        }); });
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('');
        expect(findByTestId(tree, 'session-goal-keep-going-strikes', 'onChangeText').props.value).toBe('4');
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.onChangeText('9'); });
        expect(hasTestId(tree, 'session-goal-keep-going-error')).toBe(false);
        expect(storage.getState().workflowTriggerSetsById['automation-keep-going'].context?.inputs).toMatchObject({ maxRounds: 9, strikes: 4 });
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse({ ...keepGoingSet({}), revision: 7, triggers: [] }),
            queryKey: `session:${SESSION_ID}`,
        }); });
        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(false);
    });

    it('refreshes on the existing Session trigger change signal and ignores unrelated changes', async () => {
        const host = installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: true })]);
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        const reads = callsOf('workflow.trigger.list').length;
        const publish = (id: string, sessionId: string) => storage.getState().upsertAutomation(
            createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
                id, name: 'Keep going', description: null, enabled: true, triggers: [],
                scopeSessionId: sessionId, targetType: 'existingSession', existingSessionId: sessionId,
                templateVersion: 4, lastRunAt: null, createdAt: 1, updatedAt: 2, assignments: [],
            })),
        );
        await act(async () => { publish('unrelated', 'other-session'); });
        expect(callsOf('workflow.trigger.list')).toHaveLength(reads);
        host.replaceSets([]);
        await act(async () => { publish('automation-keep-going', SESSION_ID); });
        expect(callsOf('workflow.trigger.list')).toHaveLength(reads + 1);
        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(false);
    });

    it('keeps clean fields live after a refused detach', async () => {
        const host = installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: false })]);
        const transport = execute.getMockImplementation()!;
        execute.mockImplementation((actionId, ...args) => actionId === 'workflow.trigger.remove'
            ? Promise.resolve({ ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' })
            : transport(actionId, ...args));
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-switch').props.onValueChange(false); });
        expect(hasTestId(tree, 'session-goal-keep-going-error')).toBe(true);
        const updated = { ...keepGoingSet({ maxRounds: 8, strikes: 4, secondOpinion: true }), revision: 4 };
        host.replaceSets([updated]);
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse(updated), queryKey: `session:${SESSION_ID}`,
        }); });
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('8');
        expect(findByTestId(tree, 'session-goal-keep-going-strikes', 'onChangeText').props.value).toBe('4');
    });

    it('shows a new canonical attachment after a successful detach', async () => {
        const host = installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: false })]);
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-switch').props.onValueChange(false); });
        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(false);
        const updated = { ...keepGoingSet({ maxRounds: 8, strikes: 4, secondOpinion: true }), revision: 5 };
        host.replaceSets([updated]);
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse(updated), queryKey: `session:${SESSION_ID}`,
        }); });
        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(true);
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('8');
        expect(findByTestId(tree, 'session-goal-keep-going-strikes', 'onChangeText').props.value).toBe('4');
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.onChangeText('9'); });
        expect(storage.getState().workflowTriggerSetsById['automation-keep-going'].context?.inputs)
            .toMatchObject({ maxRounds: 9, strikes: 4, secondOpinion: true });
    });

    it('merges queued dirty fields with the latest canonical clean fields', async () => {
        const host = installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: false })]);
        const transport = execute.getMockImplementation()!;
        let releaseFirst: (() => void) | undefined;
        let finishSecond: (() => void) | undefined;
        const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
        const secondResponse = new Promise<void>(resolve => { finishSecond = resolve; });
        let writes = 0;
        execute.mockImplementation(async (actionId, ...args) => {
            const result = await transport(actionId, ...args);
            if (actionId === 'workflow.trigger.update') {
                if (++writes === 1) await firstResponse;
                else finishSecond!();
            }
            return result;
        });
        const tree = await renderGoalControl({ nativeGoalOwner: false });
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.onChangeText('7'); });
        await act(async () => { findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.onChangeText('8'); });
        const updated = { ...keepGoingSet({ maxRounds: 7, strikes: 4, secondOpinion: false }), revision: 5 };
        host.replaceSets([updated]);
        await act(async () => { storage.getState().upsertWorkflowTriggerSet({
            set: WorkflowTriggerSetV1Schema.parse(updated), queryKey: `session:${SESSION_ID}`,
        }); });
        await act(async () => { releaseFirst!(); await secondResponse; });
        expect(storage.getState().workflowTriggerSetsById['automation-keep-going'].context?.inputs)
            .toMatchObject({ maxRounds: 8, strikes: 4 });
    });

    it('attaches Keep going as a When-a-turn-ends session trigger with the prefilled limits', async () => {
        installTriggerHost([]);
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot: goalSnapshot({ tokenBudget: 50_000 }) });

        const keepGoing = findByTestId(tree, 'session-goal-keep-going-switch');
        expect(keepGoing.props.value).toBe(false);
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('4');
        expect(findByTestId(tree, 'session-goal-keep-going-strikes', 'onChangeText').props.value).toBe('3');
        expect(findByTestId(tree, 'session-goal-keep-going-second-opinion').props.value).toBe(false);
        // The agent's usage reporting has no named owner yet (LEAD-1): the fallback line is the truthful one.
        expect(hasTestId(tree, 'session-goal-keep-going-budget')).toBe(true);

        await act(async () => { await keepGoing.props.onValueChange(true); });

        expect(callsOf('workflow.trigger.add')).toEqual([[
            'workflow.trigger.add',
            {
                lifetimeSession: { sessionId: SESSION_ID },
                target: { kind: 'workflow', ref: 'builtin:keep-going' },
                inputs: { maxRounds: 4, strikes: 3, secondOpinion: false },
                trigger: {
                    kind: 'sessionLifecycle',
                    enabled: true,
                    subject: { kind: 'session', serverId: portableHome, sessionId: SESSION_ID },
                    events: ['parentTurnCompleted'],
                    policy: { kind: 'everyMatch' },
                },
            },
            expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: MACHINE_ID } }),
        ]]);
        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(true);

    });

    it('lets an agent with native goals keep going on its own and writes no trigger', async () => {
        installTriggerHost([]);
        const onSetGoal = vi.fn(async () => ({ ok: true }));
        const tree = await renderGoalControl({ nativeGoalOwner: true, onSetGoal });

        expect(hasTestId(tree, 'session-goal-keep-going-rounds')).toBe(false);
        expect(hasTestId(tree, 'session-goal-keep-going-strikes')).toBe(false);
        expect(hasTestId(tree, 'session-goal-keep-going-second-opinion')).toBe(false);
        const native = findByTestId(tree, 'session-goal-keep-going-switch');
        expect(native.props.value).toBe(true);

        await act(async () => { await native.props.onValueChange(false); });

        expect(callsOf('workflow.trigger.add')).toEqual([]);
        expect(callsOf('workflow.trigger.remove')).toEqual([]);
        expect(onSetGoal).toHaveBeenCalledWith({ status: 'paused' }, expect.any(AbortSignal));

    });

    it('reads Keep going and delegates the complete clear to the Goal Action', async () => {
        installTriggerHost([keepGoingSet({ maxRounds: 6, strikes: 2, secondOpinion: true })]);
        confirm.mockResolvedValue(true);
        const onClearGoal = vi.fn(async () => ({ ok: true }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, onClearGoal });

        expect(findByTestId(tree, 'session-goal-keep-going-switch').props.value).toBe(true);
        expect(findByTestId(tree, 'session-goal-keep-going-rounds', 'onChangeText').props.value).toBe('6');
        expect(findByTestId(tree, 'session-goal-keep-going-strikes', 'onChangeText').props.value).toBe('2');
        expect(findByTestId(tree, 'session-goal-keep-going-second-opinion').props.value).toBe(true);

        act(() => { findByTestId(tree, 'session-goal-actions-overflow', 'onPress').props.onPress(); });
        await act(async () => { await findByTestId(tree, 'session-goal-clear-button', 'onPress').props.onPress(); });
        await act(async () => { await Promise.resolve(); });

        expect(onClearGoal).toHaveBeenCalledTimes(1);
        expect(callsOf('workflow.trigger.remove')).toEqual([]);

    });

    it('shows the typed failure instead of either owner when Keep going is still attached under native goals', async () => {
        installTriggerHost([keepGoingSet({ maxRounds: 4, strikes: 3, secondOpinion: false })]);
        const tree = await renderGoalControl({ nativeGoalOwner: true });

        expect(hasTestId(tree, 'session-goal-continuation-failure')).toBe(true);
        expect(hasTestId(tree, 'session-goal-keep-going-switch')).toBe(false);

    });

    it.each([
        ['changed meanwhile', 'goal_revision_conflict', 'session.workState.notChangedTitle', 'goalControl.conditions.changedMeanwhile'],
        ['an older computer', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, 'session.workState.unsupportedTitle', 'session.staleRunner.banner.updateDaemonBody'],
    ])('sends the changed lines against the Goal the person saw, and keeps them when the save is refused (%s)', async (_name, code, title, message) => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const condition = { id: 'offer', name: 'Offer', kind: 'qualitative' as const, words: 'The same everywhere', mustStay: false, proof: 'self' as const };
        const at = (revision: string): SessionWorkStateSnapshot => ({ ...base, items: [{ ...base.items[0]!, revision, conditions: [condition] }] });
        const onSetGoal = vi.fn(async () => ({ ok: false as const, error: code, errorCode: code }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot: at('r1'), onSetGoal });
        const press = (testID: string) => act(async () => { await findByTestId(tree, testID, 'onPress').props.onPress(); });
        const target = () => findByTestId(tree, 'session-goal-condition-edit-offer-target', 'onChangeText').props;
        await press('session-goal-edit-button');
        await act(async () => { target().onChangeText('10% off everywhere'); });
        await act(async () => { tree.update(goalControlElement({ nativeGoalOwner: false, snapshot: at('r2'), onSetGoal })); });
        await press('session-goal-save-button');
        expect(onSetGoal).toHaveBeenCalledWith({
            conditions: [{ ...condition, words: '10% off everywhere' }], expectedRevision: 'r1', resumeInactiveWithInitialGoal: false,
        }, expect.anything());
        expect(alert).toHaveBeenCalledWith(title, message);
        expect(target().value).toBe('10% off everywhere');
        await press('session-goal-cancel-edit-button');
        await press('session-goal-edit-button');
        expect(target().value).toBe('The same everywhere');
    });

    it.each([
        ['a first Goal, while somebody else sets one', false],
        ['another sentence, while somebody else changes it', true],
    ])('keeps %s, and saves nothing over the other change', async (_name, existing) => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const at = (title: string, revision: string): SessionWorkStateSnapshot => ({ ...base, items: [{ ...base.items[0]!, title, revision }] });
        const before: SessionWorkStateSnapshot = existing ? at('Sell the planters', 'r1') : { ...base, items: [], primaryItemId: null };
        const onSetGoal = vi.fn(async () => ({ ok: true as const }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot: before, onSetGoal });
        const press = (testID: string) => act(async () => { await findByTestId(tree, testID, 'onPress').props.onPress(); });
        const sentence = () => findByTestId(tree, 'session-goal-objective-input', 'onChangeText').props;
        if (existing) await press('session-goal-edit-button');
        await act(async () => { sentence().onChangeText('Sell the last forty'); });
        await act(async () => { tree.update(goalControlElement({ nativeGoalOwner: false, snapshot: at('Give them away', 'r2'), onSetGoal })); });
        expect(sentence().value).toBe('Sell the last forty');
        await press('session-goal-save-button');
        expect(onSetGoal).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith('session.workState.notChangedTitle', 'goalControl.conditions.changedMeanwhile');
        expect(sentence().value).toBe('Sell the last forty');
        // Cancel shows the Goal as it is now, and a new change of it is saved.
        await press('session-goal-cancel-edit-button');
        await press('session-goal-edit-button');
        expect(sentence().value).toBe('Give them away');
        await act(async () => { sentence().onChangeText('Give them all away'); });
        await press('session-goal-save-button');
        expect(onSetGoal).toHaveBeenCalledWith({ objective: 'Give them all away', resumeInactiveWithInitialGoal: false }, expect.anything());
    });

    it('sends a person\'s answer for the Goal they read, stays open, and says so when it was not saved', async () => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const mine = { id: 'mine', name: 'Copy', kind: 'qualitative' as const, words: 'Reads well', mustStay: false, proof: 'person' as const };
        const at = (goalCapabilities: Record<string, boolean>): SessionWorkStateSnapshot => ({ ...base, items: [{ ...base.items[0]!, goalCapabilities,
            revision: 'r1', conditions: [mine, { ...mine, id: 'checked', proof: 'self' as const }] }] });
        const requestClose = vi.fn();
        const onSetGoal = vi.fn(async (): Promise<{ ok: true } | { ok: false; error: string; errorCode: string }> => ({ ok: true }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot: at({ canEdit: true }), onSetGoal, requestClose });
        expect(hasTestId(tree, 'session-goal-condition-checked-looked')).toBe(false);
        const yes = () => act(async () => { await findByTestId(tree, 'session-goal-condition-mine-looked', 'onPress').props.onPress(); });
        await yes();
        expect(onSetGoal).toHaveBeenCalledWith({ conditionAnswer: { conditionId: 'mine', revision: 'r1', answer: 'yes' } }, expect.anything());
        expect(alert).not.toHaveBeenCalled();
        expect(requestClose).not.toHaveBeenCalled();

        onSetGoal.mockResolvedValueOnce({ ok: false, error: 'goal_revision_conflict', errorCode: 'goal_revision_conflict' });
        await yes();
        expect(alert).toHaveBeenCalledWith('session.workState.notChangedTitle', 'goalControl.conditions.answerNotSaved');

        const reader = await renderGoalControl({ nativeGoalOwner: false, snapshot: at({ canEdit: false }) });
        expect(hasTestId(reader, 'session-goal-condition-mine')).toBe(true);
        expect(hasTestId(reader, 'session-goal-condition-mine-looked')).toBe(false);
    });

    it('opens the pressed line to change it, and leaves a condition nobody can answer out only after asking', async () => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const known = { id: 'offer', name: 'Offer', kind: 'qualitative' as const, words: 'The same everywhere', mustStay: false, proof: 'self' as const };
        const phone = { ...known, id: 'phone', name: 'It works on an old iPhone', words: 'Every page' };
        const invocation = { runId: 'run', invocationId: 'check' } as never;
        const answer = { conditionId: 'phone', revision: 'r1', verdict: 'not_known' as const, invocation,
            condition: { kind: 'qualitative' as const, name: phone.name, words: phone.words } } as never;
        const snapshot: SessionWorkStateSnapshot = { ...base, items: [{ ...base.items[0]!, revision: 'r1', conditions: [known, phone], conditionAnswers: [answer] }] };
        const onSetGoal = vi.fn(async () => ({ ok: false as const, error: 'goal_revision_conflict', errorCode: 'goal_revision_conflict' }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot, onSetGoal });
        const press = (testID: string) => act(async () => { await findByTestId(tree, testID, 'onPress').props.onPress(); });

        // Only the line that was looked at and couldn't be answered offers it.
        expect(hasTestId(tree, 'session-goal-condition-offer-leave-out')).toBe(false);
        await press('session-goal-condition-phone-leave-out');
        expect(onSetGoal).not.toHaveBeenCalled();
        await press('session-goal-condition-phone-leave-out-yes');
        expect(onSetGoal).toHaveBeenCalledWith({ conditions: [known], expectedRevision: 'r1', resumeInactiveWithInitialGoal: false }, expect.anything());
        expect(alert).toHaveBeenCalledWith('session.workState.notChangedTitle', 'goalControl.conditions.leaveOutNotSaved');

        await press('session-goal-condition-offer-edit');
        expect(findByTestId(tree, 'session-goal-condition-edit-offer-target', 'autoFocus').props.autoFocus).toBe(true);
        expect(findByTestId(tree, 'session-goal-condition-edit-phone-target', 'autoFocus').props.autoFocus).toBe(false);
    });

    it('takes a condition with fixed cases out only with a reason, from its line and from the editor', async () => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const known = { id: 'offer', name: 'Offer', kind: 'qualitative' as const, words: 'The same everywhere', mustStay: false, proof: 'self' as const };
        const suite = { ...known, id: 'suite', name: 'All services answer', caseIds: ['pay', 'mail'] };
        const answer = { conditionId: 'suite', revision: 'r1', verdict: 'not_known' as const, invocation: { runId: 'run', invocationId: 'check' },
            condition: { kind: 'qualitative' as const, name: suite.name, words: suite.words } } as never;
        const snapshot: SessionWorkStateSnapshot = { ...base, items: [{ ...base.items[0]!, revision: 'r1', conditions: [known, suite], conditionAnswers: [answer] }] };
        const onSetGoal = vi.fn(async () => ({ ok: false as const, error: 'goal_revision_conflict', errorCode: 'goal_revision_conflict' }));
        const tree = await renderGoalControl({ nativeGoalOwner: false, snapshot, onSetGoal });
        const press = (testID: string) => act(async () => { await findByTestId(tree, testID, 'onPress').props.onPress(); });
        const say = (testID: string, words: string) => act(async () => { findByTestId(tree, testID, 'onChangeText').props.onChangeText(words); });
        const saved = { conditions: [known], expectedRevision: 'r1', conditionChangeReason: 'Mail was retired.', resumeInactiveWithInitialGoal: false };

        await press('session-goal-condition-suite-leave-out');
        expect(findByTestId(tree, 'session-goal-condition-suite-leave-out-yes', 'onPress').props.disabled).toBe(true);
        await say('session-goal-condition-suite-leave-out-reason', ' Mail was retired. ');
        await press('session-goal-condition-suite-leave-out-yes');
        expect(onSetGoal).toHaveBeenLastCalledWith(saved, expect.anything());
        // It was refused: the words are still there for the next try.
        await press('session-goal-condition-suite-leave-out');
        expect(findByTestId(tree, 'session-goal-condition-suite-leave-out-reason', 'onChangeText').props.value).toBe(' Mail was retired. ');

        onSetGoal.mockClear();
        await press('session-goal-edit-button');
        expect(hasTestId(tree, 'session-goal-condition-reason')).toBe(false);
        await press('session-goal-condition-edit-suite-remove');
        await press('session-goal-save-button');
        expect(onSetGoal).not.toHaveBeenCalled();
        await say('session-goal-condition-reason', 'Mail was retired.');
        await press('session-goal-save-button');
        expect(onSetGoal).toHaveBeenLastCalledWith(saved, expect.anything());
    });

    it('says where a waiting Goal stands from the badge above the message field too', async () => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const waiting: SessionWorkStateSnapshot = { ...base, items: [{ ...base.items[0]!, status: 'pending', goalApplication: { status: 'pending' } }] };
        storage.setState({ sessions: { [SESSION_ID]: createSessionFixture({ id: SESSION_ID, serverId: getActiveServerSnapshot().serverId }) } });
        const { continuation } = goalControlElement({ nativeGoalOwner: true }).props;
        let tree: renderer.ReactTestRenderer | undefined;
        await act(async () => { tree = renderer.create(<SessionWorkStatePopover open anchorRef={{ current: null }} snapshot={waiting}
            editableGoal continuation={continuation} onRequestClose={vi.fn()} onSetGoal={vi.fn()} onClearGoal={vi.fn()} />); });
        renderedTrees.push(tree!);
        expect(hasTestId(tree!, 'session-goal-standing-start')).toBe(true);
        expect(hasTestId(tree!, 'session-goal-keep-going-switch')).toBe(true);
    });

    it('gives a Goal the agent refused to it again, with the same sentence', async () => {
        installTriggerHost([]);
        const base = goalSnapshot();
        const refused: SessionWorkStateSnapshot = { ...base, items: [{ ...base.items[0]!, status: 'blocked',
            goalApplication: { status: 'refused', errorCode: 'native_goal_refused' } }] };
        const onSetGoal = vi.fn(async () => ({ ok: true as const }));
        storage.setState({ sessions: { [SESSION_ID]: createSessionFixture({ id: SESSION_ID, serverId: getActiveServerSnapshot().serverId }) } });
        const tree = await renderGoalControl({ nativeGoalOwner: true, snapshot: refused, onSetGoal });
        await act(async () => { await findByTestId(tree, 'session-goal-standing-set-again', 'onPress').props.onPress(); });
        expect(onSetGoal).toHaveBeenCalledWith({
            objective: 'Every retry state has customer copy', resumeInactiveWithInitialGoal: false,
        }, expect.anything());
    });
});
