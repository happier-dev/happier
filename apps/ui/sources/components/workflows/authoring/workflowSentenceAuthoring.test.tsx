import 'fake-indexeddb/auto';
import { createRef } from 'react';
import type { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { t } from '@/text';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { sessionAttentionAnswers } from '../../../../../../packages/protocol/src/workflows/__fixtures__/sessionAttentionAnswers.testkit';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WORKFLOW_AUTHORING_ACTION_ID } from '@happier-dev/protocol/actions/workflowAuthoringActionIds';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import * as authoring from './useWorkflowSentenceDraft';
import { createSessionWorkflowSentenceIntent } from './workflowSentenceAuthoring';
import { editWorkflowTriggerDraft } from '../triggers/workflowTriggerDraft';
import { useWorkflowSessionBinding } from '../editor/useWorkflowSessionBinding';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { buildUiActionDispatchRequestV1, UiActionChildExecuteRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createUiClientActionReverseHandler } from '@/sync/ops/actions/clientActionReverseDispatch';

// The invoking host supplies the Session's admission facts before the Action reaches the editor.
const agentCaller = { kind: 'session', sessionId: 'lifetime-session', starterDepth: 0, turnDepth: 0 } as const;
const sentenceAgentContext = {
    surface: 'agent', authority: 'account_automation', actionCaller: agentCaller,
    callerPermissionMode: 'default',
    agentStartContext: { caller: agentCaller, baseline: { machineId: 'machine-a', directory: '/repo' },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: 'default' },
} as const;

const sentenceSaveRequestId = 'mounted-sentence-save';
type SentenceChild = ReturnType<typeof UiActionChildExecuteRequestV1Schema.parse>;

async function mountAgentSentence(home: Awaited<ReturnType<typeof sourceHome>>, onClose?: () => void) {
    const hook = await renderHook(() => {
        const sentence = authoring.useWorkflowSentenceDraft({ name: 'Notify',
            step: { ...message, input: { ...message.input, sessionId: { kind: 'literal', value: agentCaller.sessionId } } }, trigger,
            project: { machineId: 'machine-a', directory: '/repo' } }, home.lifetime, onClose);
        useWorkflowSessionBinding({ context: { scope: home.lifetime.scope, draft: sentence.draftStore.get(), editable: true,
            whereMachineId: sentence.project?.machineId ?? null, candidates: [] }, onChange: sentence.onChange,
            whereName: null, machineName: id => id, draftActions: sentence.draftActions });
        return sentence;
    });
    const address = { scope: home.lifetime.scope, draftId: hook.getCurrent().draftStore.get().draftId };
    const receive = createUiClientActionReverseHandler({ ...home.lifetime.scope, machineId: 'machine-a',
        isCurrent: () => home.lifetime.isCurrent() });
    const save = () => receive(buildUiActionDispatchRequestV1({
        actionId: 'workflow.authoring.draft.save', input: address,
        context: { ...sentenceAgentContext, serverId: home.lifetime.scope.serverId,
            expectedAccountId: home.lifetime.scope.accountId, defaultSessionId: agentCaller.sessionId,
            actionRequestId: sentenceSaveRequestId },
    }), { signal: new AbortController().signal });
    return { hook, address, save };
}

it.each([false, true])('uses Action policy enabled=%s for a native sentence Save', async enabled => {
    const home = await sourceHome(enabled ? undefined : WORKFLOW_AUTHORING_ACTION_ID.draftSave);
    const close = vi.fn();
    const { hook } = await mountAgentSentence(home, close);
    await act(async () => { await hook.getCurrent().saveFromUi(); });
    expect(home.creates).toHaveLength(enabled ? 1 : 0);
    expect(close).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(hook.getCurrent().failed === null).toBe(enabled);
});

it('keeps the sentence open if a newer name is typed while Save is creating the definition', async () => {
    const home = await sourceHome();
    const close = vi.fn();
    const { hook } = await mountAgentSentence(home, close);
    const pending = createDeferred<Response | undefined>();
    home.interceptCreate(() => pending.promise);
    let saving!: Promise<void>;
    await act(async () => {
        saving = hook.getCurrent().saveFromUi();
        await vi.waitFor(() => expect(home.creates).toHaveLength(1));
    });
    await act(async () => hook.getCurrent().onChange({ ...hook.getCurrent().draftStore.get(), name: 'Notify the team' }));
    await act(async () => { pending.resolve(undefined); await saving; });

    expect(close).not.toHaveBeenCalled();
    const definitionId = hook.getCurrent().saved!.definitionId;
    const readSaved = () => getWorkflowDefinition({ definitionId, accountLifetime: home.lifetime });
    expect((await readSaved()).metadata.title).not.toBe('Notify the team');
    expect(hook.getCurrent().draftStore.get().name).toBe('Notify the team');

    await act(async () => { await hook.getCurrent().saveFromUi(); });
    expect((await readSaved()).metadata.title).toBe('Notify the team');
    expect(home.creates).toHaveLength(1);
    expect(close).toHaveBeenCalledTimes(1);
});

it.each([true, false])('saves an Environment sentence schedule with manage=%s', async canManage => {
    const home = await sourceHome();
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const environment = { serverId: 'srv_sentence-authoring', projectSourceId: 'source', environmentId: 'production' };
    const intent = { name: 'Production', trigger, project: { machineId: 'machine-a', directory: '/repo' },
        step: { kind: 'action', id: 'list-machines', actionId: 'machines.list', input: {} } satisfies WorkflowActionLeafV1,
        scheduleEnvironment: canManage ? environment : null };
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()} intent={intent}
            accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            expect(screen.getTextContent().includes(t('workflows.triggers.editor.privateEnvironmentSchedule'))).toBe(!canManage);
            await screen.pressByTestIdAsync('workflow-builder-save');
            await vi.waitFor(() => expect(home.automations.creates, screen.getTextContent()).toHaveLength(1));
            const recipe = home.automations.creates[0]?.executionRecipe;
            expect(recipe?.v === 2 ? recipe.deploymentEnvironment : undefined).toEqual(canManage ? environment : undefined);
        } finally { await screen.unmount(); }
    } finally { restorePopover(); }
});

it('keeps explicit Cron mode in the real Quick Sentence trigger owner', async () => {
    const home = await sourceHome();
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Weekly Cron draft', trigger: { ...trigger,
                schedule: { ...trigger.schedule, scheduleExpr: '0 9 * * 1' } } }}
            accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const section = () => screen.findAllByType(WorkflowTriggerSection)[0]!;
            const key = `new:${section().props.draft.adds[0]!.clientId}`;
            await screen.pressByTestIdAsync(`workflow-builder-sentence-trigger:${key}-detail`);
            const repeat = () => screen.findAll(node =>
                typeof node.props.testID === 'string' && node.props.testID.endsWith('-repeat') && typeof node.props.onSelect === 'function'
                || typeof node.props.testIDPrefix === 'string' && node.props.testIDPrefix.endsWith('-repeat') && typeof node.props.onSelectTab === 'function')[0]!;
            expect(repeat().props.selectedId ?? repeat().props.activeTabId).toBe('weekly');
            await act(async () => { const control = repeat(); (control.props.onSelect ?? control.props.onSelectTab)('custom'); });
            // The input reaches the shared editor owner, rather than a Section-local fallback.
            expect(section().props.scheduleModes?.state).toEqual({ [key]: true });
            expect(repeat().props.selectedId ?? repeat().props.activeTabId).toBe('custom');
            expect(screen.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityLabel === 'workflows.triggers.popover.expression')).not.toHaveLength(0);
        } finally { await screen.unmount(); }
    } finally { restorePopover(); }
});

it.each([false, true])('uses Action policy enabled=%s for a native sentence Cancel', async enabled => {
    const home = await sourceHome(enabled ? undefined : WORKFLOW_AUTHORING_ACTION_ID.draftDiscard);
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const close = vi.fn();
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Keep this draft', trigger }} accountLifetime={home.lifetime} onRequestClose={close} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {},
                removeEventListener() {},
                measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            await screen.pressByTestIdAsync('workflow-builder-cancel');
            await vi.waitFor(() => {
                if (enabled) expect(close).toHaveBeenCalledTimes(1);
                else expect(screen.findHostByTestId('workflow-builder-failed')).not.toBeNull();
            });
            expect(close).toHaveBeenCalledTimes(enabled ? 1 : 0);
            expect(home.creates).toEqual([]);
        } finally {
            await screen.unmount();
        }
    } finally {
        restorePopover();
    }
});

it('authors the mounted sentence through Actions with shared history and caller-scoped Save', async () => {
    const home = await sourceHome();
    let closed = false;
    const { hook, address, save } = await mountAgentSentence(home, () => { closed = true; });
    const executor = createDefaultActionExecutor();
    const context = { ...sentenceAgentContext,
        serverId: home.lifetime.scope.serverId, runtimeAccountId: home.lifetime.scope.accountId };
    const read = async () => {
        const result = await executor.execute('workflow.authoring.draft.get', address, context);
        expect(result).toMatchObject({ ok: true, result: { status: 'available' } });
        if (!result.ok || !result.result || typeof result.result !== 'object' || !('drafts' in result.result)) throw new Error('Missing mounted draft');
        const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
        const parsed = WorkflowDraftGetResultV1Schema.parse(result.result);
        if (parsed.status !== 'available') throw new Error('Missing mounted draft');
        return parsed.drafts[0]!;
    };
    const initial = await read();
    expect(initial.settings.triggers.rows).toHaveLength(1);
    await act(async () => {
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: initial.draftRevision,
            triggerEdit: { kind: 'removeAdded', clientId: initial.settings.triggers.rows[0]!.identity.clientId },
        }, context)).toMatchObject({ ok: true, result: { status: 'refused', reason: 'invalid_parameters' } });
    });
    expect(await read()).toEqual(initial);
    await act(async () => {
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address,
            expectedDraftRevision: initial.draftRevision, ops: [{ kind: 'rename', name: 'Agent notice' }],
            settings: { description: 'Authored together', projectTarget: { machineId: 'machine-a', directory: '/other' }, executionTarget: 'detached_run' } }, context))
            .toMatchObject({ ok: true, result: { status: 'applied' } });
    });
    expect(await read()).toMatchObject({ name: 'Agent notice', settings: { description: 'Authored together',
        projectTarget: { directory: '/other' }, executionTarget: 'detached_run' } });
    const transferred = hook.getCurrent().openInEditor();
    expect(transferred && readWorkflowDefinitionDraftSeed(transferred.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ description: 'Authored together', project: { directory: '/other' }, executionTarget: 'detached_run' });
    await act(async () => {
        expect(await executor.execute('workflow.authoring.draft.edit', { ...address, expectedDraftRevision: initial.draftRevision,
            ops: [{ kind: 'rename', name: 'Stale overwrite' }] }, context))
            .toMatchObject({ ok: true, result: { status: 'refused', reason: 'stale_draft_revision' } });
    });
    await act(async () => { await executor.execute('workflow.authoring.draft.undo', address, context); });
    expect(await read()).toMatchObject({ name: initial.name, settings: { description: '', projectTarget: { directory: '/repo' }, executionTarget: 'session' } });
    await act(async () => { await executor.execute('workflow.authoring.draft.redo', address, context); });
    home.refuseChild('workflow.definition.create');
    await act(async () => {
        expect(await save()).toMatchObject({ execution: { ok: true, result: { status: 'refused', reason: 'action_disabled' } } });
    });
    expect(home.children.map(child => child.actionId)).toEqual(['workflow.definition.create']);
    expect(home.creates).toHaveLength(0);
    home.refuseChild(undefined);
    await act(async () => {
        expect(await save()).toMatchObject({ execution: { ok: true, result: { status: 'applied' } } });
    });
    expect(home.children.map(child => child.actionId))
        .toEqual(['workflow.definition.create', 'workflow.definition.create', 'workflow.trigger.add']);
    const saved = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(saved.metadata).toMatchObject({ title: 'Agent notice', description: 'Authored together' });
    expect(home.automations.creates).toHaveLength(1);
    expect(closed).toBe(true);
    closed = false;
    const latest = await read();
    await act(async () => {
        await executor.execute('workflow.authoring.draft.edit', { ...address, expectedDraftRevision: latest.draftRevision,
            ops: [{ kind: 'rename', name: 'Unsaved later edit' }] }, context);
        expect(await executor.execute('workflow.authoring.draft.discard', address,
            { surface: 'ui', serverId: home.lifetime.scope.serverId, expectedAccountId: home.lifetime.scope.accountId }))
            .toMatchObject({ ok: true, result: { status: 'applied' } });
    });
    expect(closed).toBe(true);
});

it('authors the mounted sentence through Actions without upgrading a refused trigger child to UI', async () => {
    const home = await sourceHome();
    const { hook, save } = await mountAgentSentence(home);
    home.refuseChild('workflow.trigger.add');
    await act(async () => {
        expect(await save()).toMatchObject({ execution: { ok: true, result: { status: 'refused', reason: 'action_disabled' } } });
    });
    expect(home.children.map(child => child.actionId)).toEqual(['workflow.definition.create', 'workflow.trigger.add']);
    expect(home.creates).toHaveLength(1);
    expect(home.automations.creates).toHaveLength(0);
    expect(hook.getCurrent().failed).not.toBeNull();
    expect(hook.getCurrent().triggers.dirty).toBe(true);
});

it.each(['question', 'permission'] as const)('saves the starting request bindings for a %s response from the Session sheet', async kind => {
    const home = await sourceHome();
    const expected = sessionAttentionAnswers[kind];
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { AgentInputSelectionListPopover } = await import('@/components/sessions/agentInput/components/AgentInputSelectionListPopover');
    const { WorkflowActionBlockEditor } = await import('../editor/WorkflowActionBlockEditor');
    const subject = { kind: 'session', serverId: resolvePortableServerIdentityForRoutingId(home.lifetime.scope.serverId)!,
        sessionId: 'lifetime-session' } as const;
    const intent = createSessionWorkflowSentenceIntent({ name: 'Respond', session: { subject } });
    if (intent === null) throw new Error('Expected Session intake');
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={intent} accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const trigger = screen.findAllByType(WorkflowTriggerSection)[0]!.props.draft.adds[0]!;
            const start = `workflow-builder-sentence-trigger:new:${trigger.clientId}-start`;
            await screen.pressByTestIdAsync(start);
            const starts = screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${start}-menu`)!;
            expect(starts.props.items.map((item: { id: string }) => item.id)).toContain('session:needsYou');
            await act(async () => starts.props.onSelect('session:needsYou'));
            await screen.pressByTestIdAsync('workflow-builder-sentence-add-step');
            const menu = 'workflow-builder-sentence-add-step-menu';
            const { SelectionList } = await import('@/components/ui/selectionList');
            const actionId = `${menu}-action:${expected.actionId}`;
            const findAction = () => {
                const palette = screen.findAllByType(AgentInputSelectionListPopover).find(node => node.props.testID === `${menu}-menu`);
                const root = palette?.props.rootStep as React.ComponentProps<typeof SelectionList>['rootStep'] | undefined;
                const actionMenu = root?.sections.flatMap(section => section.kind === 'static' ? section.options : [])
                    .find(item => item.id === `${menu}-action`)?.openStep;
                return typeof actionMenu === 'function' ? undefined : actionMenu?.sections
                    .flatMap(section => section.kind === 'static' ? section.options : []).find(item => item.id === actionId);
            };
            await vi.waitFor(() => expect(findAction(), screen.getTextContent()).toBeDefined(), { timeout: 5000 });
            await act(async () => { findAction()!.onSelect?.(); });
            const editor = screen.findAllByType(WorkflowActionBlockEditor)[0]!;
            expect(editor.props.block.input).toMatchObject({ requestId: expected.input.requestId });
            // The trigger answers it, so it waits under more settings.
            const card = `${editor.props.testIDPrefix}-action-${editor.props.block.id}`;
            expect(screen.findHostByTestId(`${card}-field-requestId`)).toBeNull();
            await screen.pressByTestIdAsync(`${card}-more-settings`);
            const insert = `${card}-field-requestId-insert`;
            const choices = screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${insert}-list`)!;
            expect(choices.props.items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(
                ['sourceSessionId', 'sourceTurnId', 'requestId', 'requestKind', 'occurredAt'].map(field =>
                    JSON.stringify({ ...expected.input.requestId, path: [field] })),
            ));
            const answer: WorkflowActionLeafV1['input'] = kind === 'question' ? { answers: { kind: 'literal' as const, value: [{ question: 'native-question', values: ['native-yes'] }] } }
                : { decision: { kind: 'literal' as const, value: 'deny' } };
            await act(async () => editor.props.onChangeBlock({ ...editor.props.block, input: { ...editor.props.block.input, ...answer } }));
            await screen.pressByTestIdAsync('workflow-builder-save');
            await vi.waitFor(() => expect(home.automations.creates, screen.getTextContent()).toHaveLength(1));
            const definitionId = home.automations.creates[0]?.workflowDefinitionId;
            expect(definitionId).toBeTruthy();
            const saved = await getWorkflowDefinition({ definitionId: definitionId!, accountLifetime: home.lifetime });
            expect(saved.definition.blocks).toMatchObject([{ ...expected, id: editor.props.block.id }]);
        } finally { await screen.unmount(); }
    } finally { restorePopover(); }
});

it('undoes and redoes each Quick Sentence Decision filter as one authored row', async () => {
    const home = await sourceHome();
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
    const { buildTriggerDefinition } = await import('../triggers/sessionTriggerForm');
    const decision = buildTriggerDefinition({ when: { kind: 'needsYou' }, enabled: true, sessionId: null });
    if (decision === null) throw new Error('Expected an attention trigger');
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Decision notice', trigger: decision, step: message, project: { machineId: 'machine-a', directory: '/repo' } }}
            accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const section = () => screen.findAllByType(WorkflowTriggerSection)[0]!;
            const key = `new:${section().props.draft.adds[0]!.clientId}`;
            await screen.pressByTestIdAsync(`workflow-builder-sentence-trigger:${key}-detail`);
            await screen.pressByTestIdAsync('session-lifecycle-attention-kind-decision');
            await screen.pressByTestIdAsync('automation-event-filter-add-clause');
            await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-picker');
            await screen.pressByTestIdAsync('automation-event-filter-clause-draft-0-field-option-/launchProfileId');
            async function changeValue(value: string) {
                const input = screen.findByTestId('automation-event-filter-clause-draft-0-value')
                    ?? screen.findByTestId('automation-event-filter-clause-persisted-1-value');
                if (!input) throw new Error('Expected the Decision filter value');
                await act(async () => input.props.onChangeText(value));
            }
            const expectIncomplete = () => {
                expect(section().props.draft.adds).toHaveLength(0);
                expect(section().props.incomplete?.state.pending).toEqual([
                    expect.objectContaining({ when: expect.objectContaining({ kind: 'needsYou', filterInvalid: true }) }),
                ]);
            };
            const expectConfigured = () => {
                expect(section().props.incomplete?.state.pending).toHaveLength(0);
                const draft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = section().props.draft;
                expect(draft.adds.map(row => row.trigger)).toEqual([
                    expect.objectContaining({ filter: expect.objectContaining({ all: [
                        expect.objectContaining({ field: '/attentionKind', value: 'decision' }),
                        expect.objectContaining({ field: '/launchProfileId', value: 'review-profile' }),
                    ] }) }),
                ]);
            };
            const executor = createDefaultActionExecutor();
            const ctx = { surface: 'ui', authority: 'present_user' } as const;
            const scope = home.lifetime.scope;
            const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
            const mounted = await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftGet, { scope }, ctx);
            if (!mounted.ok) throw new Error('Expected the mounted Sentence draft');
            const result = WorkflowDraftGetResultV1Schema.parse(mounted.result);
            if (result.status !== 'available' || result.drafts.length !== 1) throw new Error('Expected one mounted draft');
            const address = { scope, draftId: result.drafts[0]!.draftId };
            const history = async (id: typeof WORKFLOW_AUTHORING_ACTION_ID.draftUndo | typeof WORKFLOW_AUTHORING_ACTION_ID.draftRedo) => {
                await act(async () => {
                    const outcome = await executor.execute(id, address, ctx);
                    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { status: 'applied' } });
                });
            };
            await changeValue('review-profile');
            expectConfigured();
            await changeValue('');
            expectIncomplete();
            await changeValue('review-profile');
            expectConfigured();
            await history(WORKFLOW_AUTHORING_ACTION_ID.draftUndo);
            expectIncomplete();
            await screen.pressByTestIdAsync('workflow-builder-save');
            expect(home.creates).toHaveLength(0);
            await history(WORKFLOW_AUTHORING_ACTION_ID.draftUndo);
            expectConfigured();
            await history(WORKFLOW_AUTHORING_ACTION_ID.draftRedo);
            expectIncomplete();
            await history(WORKFLOW_AUTHORING_ACTION_ID.draftRedo);
            expectConfigured();
        } finally { await screen.unmount(); }
    } finally { restorePopover(); }
});

it('opens both conditional Sentence branches in their existing cards and retains their edits', async () => {
    const home = await sourceHome();
    const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
    const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { WorkflowActionBlockEditor } = await import('../editor/WorkflowActionBlockEditor');
    const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
    const when = { kind: 'exists', value: { kind: 'literal', value: true } } as const;
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'if', id: 'gate',
        when,
        then: [{ ...message, id: 'then-message' }],
        otherwise: [{ ...message, id: 'otherwise-message' }],
    }] });
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Conditional notice', definition, trigger }} accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const read = async () => {
                const result = await createDefaultActionExecutor().execute('workflow.authoring.draft.get',
                    { scope: home.lifetime.scope }, { surface: 'ui', authority: 'present_user' });
                expect(result.ok).toBe(true);
                if (!result.ok) throw new Error('Expected the mounted conditional draft');
                const parsed = WorkflowDraftGetResultV1Schema.parse(result.result);
                if (parsed.status !== 'available' || parsed.drafts.length !== 1) throw new Error('Expected one mounted draft');
                return WorkflowDefinitionV1Schema.parse(parsed.drafts[0]!.definition);
            };
            for (const [id, text] of [['then-message', 'Then branch edited'], ['otherwise-message', 'Otherwise branch edited']] as const) {
                await screen.pressByTestIdAsync(`workflow-builder-sentence-step:${id}`);
                expect(screen.findAllByType(WorkflowStepIoOverlay).map(node => node.props.blockId)).toEqual([id]);
                await screen.pressByTestIdAsync('workflow-builder-step-io-close');
                const selected = screen.findAllByType(WorkflowActionBlockEditor).filter(node => node.props.selected);
                expect(selected.map(node => node.props.block.id)).toEqual([id]);
                expect(screen.findHostByTestId(`workflow-builder-action-${id}-card`)).not.toBeNull();
                await act(async () => screen.changeTextByTestId(`workflow-builder-action-${id}-field-message-text`, text));
            }
            await screen.pressByTestIdAsync('workflow-builder-sentence-step:then-message');
            expect(screen.findHostByTestId('workflow-builder-step-io-close')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            expect(screen.findHostByTestId('workflow-builder-step-io-close')).toBeNull();
            expect(screen.findAllByType(WorkflowActionBlockEditor).filter(node => node.props.selected)
                .map(node => node.props.block.id)).toEqual(['then-message']);
            const retained = await read();
            expect(retained).toMatchObject({ blocks: [{ kind: 'if', id: 'gate', when,
                then: [{ id: 'then-message', input: { message: { kind: 'literal', value: 'Then branch edited' } } }],
                otherwise: [{ id: 'otherwise-message', input: { message: { kind: 'literal', value: 'Otherwise branch edited' } } }],
            }] });
        } finally {
            await screen.unmount();
        }
    } finally {
        restorePopover();
    }
});

it('reads both mounted drafts while a Quick Sentence timeout is unfinished', async () => {
    const home = await sourceHome();
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { ModalProvider } = await import('@/modal');
    const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
    const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'code', id: 'check', code: 'return 1;' }] });
    const restorePopover = withPopoverWebGlobals();
    try {
        const { hook: other, address: otherAddress } = await mountAgentSentence(home);
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Check work', definition, trigger, project: { machineId: 'machine-a', directory: '/repo' } }}
            accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            wrapper: ({ children }) => <ModalProvider>{children}</ModalProvider>,
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : element.type === 'ScrollView' ? { scrollTo() {} } : null,
        });
        try {
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui', authority: 'present_user' } as const;
            const scope = home.lifetime.scope;
            const read = async (draftId?: string) => {
                const response = await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftGet,
                    draftId === undefined ? { scope } : { scope, draftId }, context);
                expect(response).toMatchObject({ ok: true, result: { status: 'available' } });
                if (!response.ok) throw new Error('Expected mounted drafts');
                const result = WorkflowDraftGetResultV1Schema.parse(response.result);
                if (result.status !== 'available') throw new Error('Expected mounted drafts');
                return result.drafts;
            };
            await screen.pressByTestIdAsync('workflow-builder-sentence-step:check');
            await screen.pressByTestIdAsync('workflow-builder-code-check-options');
            await screen.pressByTestIdAsync('workflow-builder-step-io-centre-tabs:step');

            const [otherBefore] = await read(otherAddress.draftId);
            const before = await read();
            expect(before).toHaveLength(2);
            const sentence = before.find(draft => draft.draftId !== otherAddress.draftId)!;
            expect(sentence.definition).toMatchObject({ blocks: [{ id: 'check' }] });

            const changeTimeout = (value: string) => act(async () => screen.changeTextByTestId('workflow-builder-step-io-code-timeout', value));
            await changeTimeout('45.');
            const [unfinished] = await read(sentence.draftId);
            expect(unfinished).toMatchObject({ dirty: true, definition: { blocks: [{ id: 'check', timeoutMs: null }] },
                validationIssues: expect.arrayContaining([expect.objectContaining({ path: '/blocks/0/timeoutMs' })]) });
            expect(await read(otherAddress.draftId)).toEqual([otherBefore]);
            expect(await read()).toEqual(expect.arrayContaining([unfinished, otherBefore]));
            await act(async () => {
                expect(await executor.execute(WORKFLOW_AUTHORING_ACTION_ID.draftSave, { scope, draftId: sentence.draftId }, context))
                    .toMatchObject({ ok: true, result: { status: 'refused', reason: 'invalid_workflow' } });
            });
            expect(home.creates).toHaveLength(0);

            await changeTimeout('45.5s');
            const [repaired] = await read(sentence.draftId);
            expect(repaired?.definition).toMatchObject({ blocks: [{ id: 'check', timeoutMs: 45_500 }] });
            expect(repaired?.validationIssues).not.toContainEqual(expect.objectContaining({ path: '/blocks/0/timeoutMs' }));
            expect(await read()).toEqual(expect.arrayContaining([repaired, otherBefore]));
        } finally {
            await screen.unmount();
            await other.unmount();
        }
    } finally {
        restorePopover();
    }
});

it('edits both a Check first script and another Code step from Quick Sentence', async () => {
    const home = await sourceHome();
    const { ModalProvider } = await import('@/modal');
    const { reportPopoverContentLayout } = await import('@/dev/testkit/harness/popoverHarness');
    const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
    const pin = { occurrencePath: { blockId: 'later-code', scope: [] }, output: 1 };
    const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const { buildCheckFirstSugar } = await import('../editor/checkFirstSugar');
    const { WorkflowNumberField } = await import('../editor/WorkflowNumberField');
    const { CodeEditor } = await import('@/components/ui/code/editor/CodeEditor');
    const { WorkflowStepIoInputPane } = await import('../editor/stepIo/WorkflowStepIoInputPane');
    const { findWorkflowBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const starter = buildCheckFirstSugar(new Set());
    const check = starter.blocks[0];
    if (check?.kind !== 'code') throw new Error('Expected the Check first Code step');
    const definition = WorkflowDefinitionV1Schema.parse({
        version: 1,
        ...starter,
        inputs: [{ name: 'findings', valueType: 'json', required: true }],
        blocks: [...starter.blocks, { kind: 'code', id: 'later-code', code: 'return 1;', input: [] }],
    });
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Check work', definition, trigger, project: { machineId: 'machine-a', directory: '/repo' } }} accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            wrapper: ({ children }) => <ModalProvider>{children}</ModalProvider>,
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : element.type === 'ScrollView' ? { scrollTo() {} } : null,
        });
        let pinId: string | undefined;
        try {
            const editorId = 'workflow-builder-step-io-code-editor';
            const source = () => screen.findAllByType(CodeEditor).find(node => node.props.testID === editorId);
            const openCode = async (id: string) => {
                await screen.pressByTestIdAsync(`workflow-builder-sentence-step:${id}`);
                await screen.pressByTestIdAsync(`workflow-builder-code-${id}-options`);
                await screen.pressByTestIdAsync('workflow-builder-step-io-centre-tabs:step');
            };
            await openCode(check.id);
            expect(source()?.props.value).toBe(check.code);
            const configured = check.code.replace('const findings = null;', 'const findings = input;');
            await act(async () => source()!.props.onChange(configured));
            const timeout = () => screen.findAllByType(WorkflowNumberField)
                .find(node => node.props.testID === 'workflow-builder-step-io-code-timeout');
            await act(async () => timeout()!.props.onChange(45_000));
            const findings = { kind: 'input', name: 'findings' };
            const inputId = `workflow-builder-step-io-input-option-${JSON.stringify(findings)}`;
            const draftStore = screen.findAllByType(WorkflowStepIoInputPane)[0]!.props.draftStore;
            await screen.pressByTestIdAsync(inputId);
            expect(findWorkflowBlock(draftStore.get(), check.id)).toMatchObject({ input: [findings] });
            expect(findWorkflowBlock(draftStore.get(), 'later-code')).toMatchObject({ input: [] });
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            await openCode('later-code');
            expect(source()?.props.value).toBe('return 1;');
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            await openCode(check.id);
            expect(source()?.props.value).toBe(configured);
            expect(timeout()?.props.value).toBe(45_000);
            expect(findWorkflowBlock(draftStore.get(), check.id)).toMatchObject({ input: [findings] });
            const configuredInput = 'workflow-builder-step-io-code-input-0';
            await screen.pressByTestIdAsync(`${configuredInput}-actions`);
            await act(async () => { reportPopoverContentLayout(screen, { width: 260, height: 240 }); });
            await screen.pressByTestIdAsync(`${configuredInput}-remove`);
            await vi.waitFor(() => expect(findWorkflowBlock(draftStore.get(), check.id)).toMatchObject({ input: [] }));
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            await openCode('later-code');
            pinId = draftStore.get().draftId;
            await act(async () => pinWorkflowOutput(home.lifetime.scope, draftStore.get().draftId, pin));
            expect(screen.findHostByTestId('workflow-builder-step-io-test-step')).not.toBeNull();
            expect(screen.findByTestId('workflow-builder-step-io-output-pinned')).not.toBeNull();
            expect(screen.findHostByTestId('workflow-builder-step-io-output-unpin')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-builder-step-io-test-step');
            await act(async () => { reportPopoverContentLayout(screen, { width: 520, height: 320 }); });
            await vi.waitFor(() => expect(screen.findHostByTestId('workflow-run-inputs-run')).not.toBeNull());
        } finally {
            const workflowId = pinId;
            if (workflowId !== undefined) await act(async () => unpinWorkflowOutput(home.lifetime.scope, workflowId, pin.occurrencePath));
            await screen.unmount();
        }
    } finally {
        restorePopover();
    }
});

it('opens inherited placement in Quick Sentence and remembers it for that step only', async () => {
    const home = await sourceHome();
    const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: ['first', 'second'].map(id => ({
        kind: 'step', id, document: { text: 'Write a summary', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
    })) });
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'Summaries', definition, trigger }} accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const openStep = async (id: string) => {
                await screen.pressByTestIdAsync(`workflow-builder-sentence-step:${id}`);
                await screen.pressByTestIdAsync(`workflow-builder-step-${id}-customize`);
            };
            const workspaceRow = () => screen.findByTestId('workflow-builder-inspector-workspace-row');
            await openStep('first');
            expect(workspaceRow()).toBeNull();
            await screen.pressByTestIdAsync('workflow-builder-inspector-group-where-header');
            expect(workspaceRow()).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            await openStep('second');
            expect(workspaceRow()).toBeNull();
            await screen.pressByTestIdAsync('workflow-builder-step-io-close');
            await openStep('first');
            expect(workspaceRow()).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    } finally {
        restorePopover();
    }
});

it('hands an agent-cleared Project to the full editor without reviving the source place', async () => {
    const home = await sourceHome();
    const project = { machineId: 'machine-a', directory: '/repo' };
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Notify', step: message, trigger, project }, home.lifetime));
    await act(async () => {
        expect(await hook.getCurrent().draftActions.execute('workflow.authoring.draft.edit', { scope: home.lifetime.scope,
            draftId: hook.getCurrent().draftStore.get().draftId, expectedDraftRevision: 0, settings: { projectTarget: null } }))
            .toMatchObject({ status: 'applied' });
    });
    const entry = hook.getCurrent().openInEditor();
    expect(entry && readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope)).not.toHaveProperty('project');
    await act(async () => { hook.getCurrent().history.undo(); });
    expect(hook.getCurrent().project).toEqual(project);
});

// Expo's native randomness adapter is outside the Node host renderer.
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
let disposeHome: (() => Promise<void>) | undefined;
let disposeLoader: (() => void) | undefined;
afterEach(async () => { await standardCleanup(); await disposeHome?.(); disposeHome = undefined; disposeLoader?.(); disposeLoader = undefined; });

const message: WorkflowActionLeafV1 = { kind: 'action', id: 'message', actionId: 'session.message.send', input: {
    sessionId: { kind: 'literal', value: 'addressed-session' }, message: { kind: 'literal', value: 'Deployment failed' },
} };
const trigger = { kind: 'schedule', enabled: true,
    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;

async function sourceHome(
    disabledAction?: typeof WORKFLOW_AUTHORING_ACTION_ID['draftSave' | 'draftDiscard'],
) {
    disposeLoader = await installRealActionExecutorModuleLoader();
    const accountId = 'sentence-author';
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const automations = createWorkflowAutomationHttpBoundary();
    const memory = createAuthoringMemoryHttpBoundary();
    let rejectMemoryWrite = false;
    const creates: unknown[] = [];
    const requests: string[] = [];
    const children: SentenceChild[] = [];
    let refusedChild: SentenceChild['actionId'] | undefined;
    let beforeCreate: (() => Promise<Response | undefined>) | undefined;
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://sentence-authoring.test', accountId,
        serverIdentityId: 'srv_sentence-authoring',
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            const emitWithAck = socket.emitWithAck.bind(socket);
            socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, raw: unknown) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return emitWithAck(event, raw);
                if (typeof raw !== 'object' || raw === null || !('method' in raw)
                    || raw.method !== `machine-a:${RPC_METHODS.UI_ACTION_CHILD_EXECUTE}` || !('params' in raw)) {
                    throw new Error('Unexpected mounted Sentence Machine RPC');
                }
                const child = UiActionChildExecuteRequestV1Schema.parse(raw.params);
                expect(child).toMatchObject({ parentRequestId: sentenceSaveRequestId, sessionId: agentCaller.sessionId });
                children.push(child);
                // This fixture is the daemon side of the real reverse RPC. It makes
                // the child decision before letting the accepted write reach the Home.
                const execution = child.actionId === refusedChild
                    ? { ok: false, errorCode: 'action_disabled', error: 'action_disabled' }
                    : await createDefaultActionExecutor().execute(child.actionId, child.input,
                        { surface: 'ui', authority: 'present_user', defaultSessionId: agentCaller.sessionId });
                return { ok: true, result: { v: 1, execution } };
            });
        },
        request: async (input, init) => {
            const url = new URL(String(input));
            requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (disabledAction !== undefined && url.pathname === '/v2/account/settings') {
                return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {
                    actionsSettingsV1: { v: 1, actions: { [disabledAction]: { enabled: false } } },
                } }, version: 1 }));
            }
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            const includeAccessClass = new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1';
            const machine = createPlainMachineReadHttpResponseFixture(url.pathname, init, accountId,
                includeAccessClass ? { accessClass: 'full' } : undefined);
            if (machine) return machine;
            if (url.pathname === '/v2/sessions/lifetime-session') return Response.json(createPlainSessionByIdResponseFixture(
                createSessionFixture({ id: 'lifetime-session', active: false, metadata: {
                    machineId: 'machine-a', path: '/repo', host: 'test',
                } })));
            if (url.pathname === '/v1/artifacts' && init?.method === 'POST') {
                creates.push(JSON.parse(String(init.body)));
                const intercepted = await beforeCreate?.();
                if (intercepted) return intercepted;
            }
            if (rejectMemoryWrite && init?.method === 'POST' && url.pathname.startsWith('/v1/account/authoring-memory/')) {
                return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
            }
            return await memory.handle(url, init) ?? await automations.handle(url, init) ?? await artifacts.handle(url.pathname + url.search, init)
                ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
        } });
    disposeHome = restored.dispose;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the sentence Account');
    if (disabledAction !== undefined) {
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await sync.refreshAccountSettingsFromServer(1, lifetime.scope);
    }
    return { creates, requests, automations, lifetime, children,
        rejectMemoryWrite: (reject: boolean) => { rejectMemoryWrite = reject; },
        refuseChild: (actionId: SentenceChild['actionId'] | undefined) => { refusedChild = actionId; },
        interceptCreate: (intercept: typeof beforeCreate) => { beforeCreate = intercept; } };
}

it('saves a mounted sentence once through the real definition and trigger Actions without executing its verb', async () => {
    const home = await sourceHome();
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Notify', step: message, trigger,
        project: { machineId: 'machine-a', directory: '/repo' } }, home.lifetime));
    expect(home.creates).toEqual([]);
    expect(home.automations.creates).toEqual([]);
    await act(async () => hook.getCurrent().onChange({ ...hook.getCurrent().draftStore.get(), name: 'Notify production' }));
    await act(async () => { const outcome = await hook.getCurrent().save(); expect(outcome, JSON.stringify(home.requests)).toEqual({ status: 'applied' }); });
    expect(home.creates).toHaveLength(1);
    expect(home.automations.creates).toHaveLength(1);
    expect(home.automations.creates[0]).toMatchObject({ triggers: [{ trigger }] });
    const saved = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(saved).toMatchObject({ metadata: { title: 'Notify production' }, definition: { blocks: [message] } });
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'unchanged' }); });
    expect(home.creates).toHaveLength(1);
    expect(home.automations.creates).toHaveLength(1);
});

it('saves a Session-lifetime sentence without a Project and carries that lifetime into the full editor', async () => {
    const home = await sourceHome();
    const lifetimeSession = { sessionId: 'lifetime-session' };
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Session schedule', step: message,
        trigger, lifetimeSession }, home.lifetime));
    const entry = hook.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary editor entry');
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ lifetimeSession });
    await act(async () => { expect(await hook.getCurrent().save(), JSON.stringify(home.requests)).toEqual({ status: 'applied' }); });
    expect(home.automations.creates).toHaveLength(1);
    expect(home.automations.creates[0]).toMatchObject({ scopeSessionId: lifetimeSession.sessionId });
    const saved = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(saved.definition.blocks).toEqual([message]);
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'unchanged' }); });
    expect(home.automations.creates).toHaveLength(1);
});

// Reviews U7: deliberate new all-Session habits belong to the Account; retained habits keep their lifetime.
it.each(['session', 'project', 'machine', 'any', 'chooseAny', 'chooseSession'] as const)('saves the shared sentence with its authored %s lifetime', async kind => {
    const home = await sourceHome();
    const subject = { kind: 'session', serverId: resolvePortableServerIdentityForRoutingId(home.lifetime.scope.serverId)!, sessionId: 'lifetime-session' } as const;
    const startContext = { session: { subject } };
    if (kind === 'session') {
        const other = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Another Session workflow', step: message,
            trigger, lifetimeSession: { sessionId: subject.sessionId } }, home.lifetime));
        await act(async () => { expect(await other.getCurrent().save()).toEqual({ status: 'applied' }); });
        await other.unmount();
    }
    const watched = kind === 'session' || kind === 'chooseSession' ? subject : kind === 'project'
        ? { kind, serverId: subject.serverId, projectKey: 'project-a' } as const : kind === 'machine'
            ? { kind, serverId: subject.serverId, machineId: 'machine-a' } as const : undefined;
    const accountHabit = kind === 'any' || kind === 'chooseAny';
    const intent = createSessionWorkflowSentenceIntent({ name: 'Session automation', session: startContext.session,
        ...(accountHabit || kind === 'chooseSession' ? { project: { machineId: 'machine-a', directory: '/repo' } } : {}) },
        kind === 'session' || kind === 'chooseAny' ? undefined : { subject: kind === 'chooseSession' ? undefined : watched });
    if (intent === null) throw new Error('Expected Session intake');
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ ...intent, step: message }, home.lifetime));
    expect(hook.getCurrent().triggers.draft.adds).toMatchObject([{ trigger: { kind: 'sessionLifecycle' } }]);
    if (kind === 'chooseAny' || kind === 'chooseSession') {
        const add = hook.getCurrent().triggers.draft.adds[0]!;
        if (add.trigger.kind !== 'sessionLifecycle' || !('events' in add.trigger) || 'triggerDefinitionEnvelope' in add.trigger) throw new Error('Expected lifecycle habit');
        const { subject: _subject, ...allSessions } = add.trigger;
        await act(async () => hook.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(hook.getCurrent().triggers.draft,
            { kind: 'add', clientId: add.clientId, trigger: kind === 'chooseSession' ? { ...allSessions, subject } : allSessions })));
    }
    const initialEntry = hook.getCurrent().openInEditor();
    if (!initialEntry) throw new Error('Expected the unsaved editor entry');
    const initialSeed = readWorkflowDefinitionDraftSeed(initialEntry.params.definitionDraftSeedId, home.lifetime.scope);
    if (accountHabit) expect(initialSeed).not.toHaveProperty('lifetimeSession');
    else expect(initialSeed).toHaveProperty('lifetimeSession', { sessionId: subject.sessionId });
    await act(async () => { expect(await hook.getCurrent().save(), JSON.stringify(home.requests)).toEqual({ status: 'applied' }); });
    if (accountHabit) expect(home.automations.creates.at(-1)).toMatchObject({ scopeSessionId: null });
    else expect(home.automations.creates.at(-1)).toMatchObject({ scopeSessionId: subject.sessionId });
    await vi.waitFor(() => expect(hook.getCurrent().triggers.set?.triggers[0]?.kind).toBe('sessionLifecycle'));
    const savedTrigger = hook.getCurrent().triggers.set!.triggers[0];
    expect(savedTrigger).toMatchObject({ kind: 'sessionLifecycle', policy: { kind: 'everyMatch' } });
    if (watched === undefined) expect(savedTrigger).not.toHaveProperty('subject');
    else expect(savedTrigger).toHaveProperty('subject', watched);
    const entry = hook.getCurrent().openInEditor();
    const savedSeed = entry && readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope);
    expect(savedSeed).toMatchObject({ startContext,
        triggers: { rows: [{ trigger: { kind: 'sessionLifecycle', policy: { kind: 'everyMatch' } } }] } });
    if (accountHabit) expect(savedSeed).not.toHaveProperty('lifetimeSession');
    else expect(savedSeed).toHaveProperty('lifetimeSession', { sessionId: subject.sessionId });
});

it.each([false, true])('saves the exact Session turn or shows the owner refusal when stale=%s', async (stale) => {
    const home = await sourceHome();
    const subject = { kind: 'session', serverId: resolvePortableServerIdentityForRoutingId(home.lifetime.scope.serverId)!, sessionId: 'lifetime-session' } as const;
    const source = { name: 'This turn', session: { subject } };
    const exactTurnPrefill = { sourceSessionId: subject.sessionId, sourceServerId: home.lifetime.scope.serverId,
        sourceTurnId: 'turn-a', events: ['parentTurnCompleted'] as const };
    expect(createSessionWorkflowSentenceIntent(source, { exactTurnPrefill: { ...exactTurnPrefill, sourceSessionId: 'another-session' } })).toBeNull();
    expect(createSessionWorkflowSentenceIntent(source, { exactTurnPrefill: { ...exactTurnPrefill, sourceServerId: 'another-home' } })).toBeNull();
    expect(createSessionWorkflowSentenceIntent(source, { subject: undefined, exactTurnPrefill })).toBeNull();
    const intent = createSessionWorkflowSentenceIntent(source, { exactTurnPrefill });
    if (intent === null) throw new Error('Expected exact-turn intake');
    const definition = { version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'wait', id: 'wait',
        document: { text: 'Acknowledge the QA trigger run.', references: [], attachments: [] } }] } satisfies NonNullable<Parameters<typeof authoring.useWorkflowSentenceDraft>[0]['definition']>;
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ ...intent, definition }, home.lifetime));
    // The editor's portable Workflow defaults to the Machine's Home folder. The watched Session is in /repo.
    await act(async () => hook.getCurrent().changeProject({ machineId: 'machine-a', directory: '~' }));
    const exactTrigger = { trigger: { subject, policy: { kind: 'currentTurn', sourceTurnId: 'turn-a' } } };
    expect(hook.getCurrent().triggers.draft.adds).toMatchObject([exactTrigger]);
    if (stale) home.automations.respondWith(method => method === 'POST'
        ? Response.json({ error: 'sourceTurnNotInProgress' }, { status: 400 })
        : undefined);
    await act(async () => {
        expect(await hook.getCurrent().save()).toMatchObject({ status: stale ? 'refused' : 'applied' });
    });
    expect(home.automations.creates).toHaveLength(1);
    expect(home.automations.creates[0]).toMatchObject({ scopeSessionId: subject.sessionId,
        executionRecipe: { workflow: { t: 'plain', v: { workspace: { directory: '/repo' } } } } });
    if (stale) {
        expect(home.automations.rows.size).toBe(0);
        expect(hook.getCurrent().triggers.draft.adds).toMatchObject([exactTrigger]);
        expect(hook.getCurrent().failed).toContain(t('automations.exactTurn.staleBody'));
        return;
    }
    await vi.waitFor(() => expect(hook.getCurrent().triggers.set?.triggers[0]).toMatchObject({
        subject, policy: { kind: 'currentTurn', sourceTurnId: 'turn-a' },
    }));
});

it('retains the failed create identity and current edits, then uses the ordinary revision owner on retry', async () => {
    const home = await sourceHome();
    home.interceptCreate(async () => Response.json({ error: 'storage_unavailable' }, { status: 503 }));
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Before', step: message }, home.lifetime));
    await act(async () => { expect(await hook.getCurrent().save()).toMatchObject({ status: 'refused' }); });
    expect(hook.getCurrent().failed).toBeTruthy();
    await act(async () => hook.getCurrent().onChange({ ...hook.getCurrent().draftStore.get(), name: 'After' }));
    home.interceptCreate(undefined);
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'applied' }); });
    expect(home.creates.length).toBeGreaterThanOrEqual(2);
    expect(home.creates.every(input => JSON.stringify(input) === JSON.stringify(home.creates[0]))).toBe(true);
    expect(hook.getCurrent().draftStore.get().name).toBe('After');
    const saved = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(saved.metadata.title).toBe('After');
    expect(hook.getCurrent().failed).toBeNull();
});

it('admits declared Action operands once while a save is pending', async () => {
    const home = await sourceHome();
    const accepted = createDeferred<void>();
    const entered = createDeferred<void>();
    home.interceptCreate(async () => { entered.resolve(); await accepted.promise; return undefined; });
    const actionStep: WorkflowActionLeafV1 = { ...message, input: { ...message.input,
        message: { kind: 'trigger_event', event: { kind: 'action', phase: 'before' }, path: ['requestId'] },
    } };
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Audit', step: actionStep,
        trigger: { kind: 'action', phase: 'before', actionIds: ['scm.commit.create'], enabled: true },
        project: { machineId: 'machine-a', directory: '/repo' },
    }, home.lifetime));
    let saving: ReturnType<ReturnType<typeof hook.getCurrent>['save']> | undefined;
    await act(async () => { saving = hook.getCurrent().save(); await entered.promise; });
    expect(hook.getCurrent().saving).toBe(true);
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'refused', reason: 'save_pending' }); });
    await act(async () => { accepted.resolve(); expect(await saving, JSON.stringify({ requests: home.requests,
        triggers: home.automations.creates.map(row => row.triggers) })).toEqual({ status: 'applied' }); });
    expect(home.creates).toHaveLength(1);
    expect(home.automations.creates).toHaveLength(1);
    expect(hook.getCurrent().saving).toBe(false);
    const saved = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(saved.definition.blocks).toEqual([actionStep]);
});

it('keeps history and current operands when opening the full editor, and refuses a retired Account save', async () => {
    const home = await sourceHome();
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Notify', step: message, trigger }, home.lifetime));
    const edited = { ...message, input: { ...message.input, message: { kind: 'literal' as const, value: 'Edited message' } } };
    await act(async () => hook.getCurrent().changeStep(edited));
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().blocks).toEqual([message]);
    await act(async () => hook.getCurrent().history.redo());
    const later = { ...trigger, schedule: { ...trigger.schedule, scheduleExpr: '0 12 * * *' } };
    const clientId = hook.getCurrent().triggers.draft.adds[0]!.clientId;
    await act(async () => hook.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(hook.getCurrent().triggers.draft,
        { kind: 'add', clientId, trigger: later })));
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().triggers.draft.adds[0]!.trigger).toEqual(trigger);
    await act(async () => hook.getCurrent().history.redo());
    const entry = hook.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary editor entry');
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ draft: { blocks: [edited] }, triggers: { rows: [{ trigger: later }] } });
    await hook.rerender();
    expect(hook.getCurrent().draftStore.get().blocks).toEqual([edited]);
    await disposeHome?.(); disposeHome = undefined;
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'unavailable' }); });
    expect(home.creates).toEqual([]);
});

it('derives the saved name from the current sentence and restores generated ownership with history', async () => {
    const home = await sourceHome();
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Initial suggestion',
        step: { ...message, name: 'Tell me' }, trigger, project: { machineId: 'machine-a', directory: '/repo' } }, home.lifetime));
    const initialName = hook.getCurrent().draftStore.get().name;
    expect(initialName).toContain('workflows.triggers.summary.everyDayAt(time=');
    expect(initialName).toContain(' → tell me');
    const clientId = hook.getCurrent().triggers.draft.adds[0]!.clientId;
    const when = { kind: 'action' as const, phase: 'before' as const, mode: 'wait' as const, onFailure: 'refuse' as const,
        actionIds: ['scm.commit.create'], enabled: true };
    await act(async () => hook.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(hook.getCurrent().triggers.draft,
        { kind: 'add', clientId, trigger: when })));
    const actionName = hook.getCurrent().draftStore.get().name;
    expect(actionName).toContain('workflows.triggers.link.beforeAction(action=');
    expect(actionName).toContain(' → tell me');
    expect(actionName).not.toContain('beforeWait');
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().name).toBe(initialName);
    expect(hook.getCurrent().triggers.draft.adds[0]!.trigger).toEqual(trigger);
    await act(async () => hook.getCurrent().history.redo());
    expect(hook.getCurrent().draftStore.get().name).toBe(actionName);
    await act(async () => hook.getCurrent().onChange({ ...hook.getCurrent().draftStore.get(), name: 'My own name' }));
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().name).toBe(actionName);
    await act(async () => hook.getCurrent().changeStep({ ...message, name: 'Notify the team' }));
    expect(hook.getCurrent().draftStore.get().name).toContain(' → notify the team');
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().name).toBe(actionName);
    await act(async () => hook.getCurrent().history.redo());
    const generated = hook.getCurrent().draftStore.get().name;
    home.interceptCreate(async () => new Response(null, { status: 503 }));
    await act(async () => { expect(await hook.getCurrent().save()).toMatchObject({ status: 'refused' }); });
    await act(async () => hook.getCurrent().changeStep({ ...message, name: 'Tell the team' }));
    const currentName = hook.getCurrent().draftStore.get().name;
    expect(currentName).not.toBe(generated);
    expect(currentName).toContain(' → tell the team');
    home.interceptCreate(undefined);
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'applied' }); });
    expect(home.creates.length).toBeGreaterThanOrEqual(2);
    expect(home.creates.every(create => JSON.stringify(create) === JSON.stringify(home.creates[0]))).toBe(true);
    const persisted = await getWorkflowDefinition({ definitionId: hook.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(persisted.metadata.title).toBe(currentName);
});

it('keeps an edited name through trigger and operand changes, undo and redo, and a pending save', async () => {
    const home = await sourceHome();
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Initial suggestion',
        step: { ...message, name: 'Tell me' }, trigger, project: { machineId: 'machine-a', directory: '/repo' } }, home.lifetime));
    await act(async () => hook.getCurrent().onChange({ ...hook.getCurrent().draftStore.get(), name: 'My own name' }));
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().name).not.toBe('My own name');
    await act(async () => hook.getCurrent().history.redo());
    const pending = createDeferred<Response | undefined>();
    home.interceptCreate(() => pending.promise);
    let saving!: Promise<unknown>;
    await act(async () => { saving = hook.getCurrent().save(); await vi.waitFor(() => expect(home.creates).toHaveLength(1)); });
    const clientId = hook.getCurrent().triggers.draft.adds[0]!.clientId;
    await act(async () => {
        hook.getCurrent().changeOperand('message', { kind: 'literal', value: 'Recovered' });
        hook.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(hook.getCurrent().triggers.draft,
            { kind: 'add', clientId, trigger: { ...trigger, schedule: { ...trigger.schedule, scheduleExpr: '0 12 * * *' } } }));
    });
    expect(hook.getCurrent().draftStore.get().name).toBe('My own name');
    await act(async () => hook.getCurrent().history.undo());
    await act(async () => hook.getCurrent().history.redo());
    expect(hook.getCurrent().draftStore.get().name).toBe('My own name');
    await act(async () => { pending.resolve(undefined); expect(await saving).toEqual({ status: 'applied' }); });
    expect(home.creates).toHaveLength(1);
    expect(hook.getCurrent().draftStore.get().name).toBe('My own name');
});

it('saves and hands over the place the sentence chose, not the place it started from', async () => {
    const home = await sourceHome();
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Notify', step: message, trigger,
        project: { machineId: 'machine-a', directory: '/repo' } }, home.lifetime));
    const chosen = { machineId: 'machine-b', directory: '/srv/app' };
    await act(async () => hook.getCurrent().changeProject(chosen));
    expect(hook.getCurrent().project).toEqual(chosen);
    const entry = hook.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary editor entry');
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope)).toMatchObject({ project: chosen });
    home.rejectMemoryWrite(true);
    await act(async () => { expect(await hook.getCurrent().save()).toMatchObject({ status: 'refused' }); });
    expect(hook.getCurrent().failed).toBeTruthy();
    home.rejectMemoryWrite(false);
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'applied' }); });
    expect(hook.getCurrent().failed).toBeNull();
    expect(home.creates).toHaveLength(1);
    expect(JSON.stringify(home.automations.creates[0])).toContain('machine-b');
    expect(JSON.stringify(home.automations.creates[0])).not.toContain('machine-a');
});

/** The sentence builder on wide web, with every element that was asked to take focus. */
async function withBuilder(
    home: Awaited<ReturnType<typeof sourceHome>>,
    intent: Parameters<typeof authoring.useWorkflowSentenceDraft>[0],
    run: (screen: Awaited<ReturnType<typeof renderScreen>>, focused: unknown[]) => Promise<void>,
) {
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const focused: unknown[] = [];
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={intent} accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => ({
                addEventListener() {}, removeEventListener() {}, focus: () => { focused.push(element.props); },
                measureInWindow: (callback: (...box: number[]) => void) => callback(0, 0, 300, 40),
            }),
        });
        try { await run(screen, focused); } finally { await screen.unmount(); }
    } finally { restorePopover(); }
}

it('names the empty Wait on its own card and goes there when Save is pressed', async () => {
    const home = await sourceHome();
    const { WorkflowAddBlockMenu } = await import('../editor/WorkflowAddBlockMenu');
    const { WorkflowWaitBlockEditor } = await import('../editor/WorkflowWaitBlockEditor');
    await withBuilder(home, { name: 'Ask me', trigger, project: { machineId: 'machine-a', directory: '/repo' } }, async (screen, focused) => {
        await screen.pressByTestIdAsync('workflow-builder-save');
        // Nothing is chosen yet, so there is no card to say it on.
        expect(screen.findHostByTestId('workflow-builder-failed')?.props.children).toBe(t('workflows.editor.stepsRequired'));

        await act(async () => screen.findAllByType(WorkflowAddBlockMenu)[0]!.props.onAdd({ kind: 'wait' }));
        const id = screen.findAllByType(WorkflowWaitBlockEditor)[0]!.props.block.id as string;
        const issue = `workflow-builder-wait-${id}-issue`;
        expect(screen.findHostByTestId('workflow-builder-failed')).toBeNull();
        expect(screen.findHostByTestId(issue)).toBeNull();

        focused.length = 0;
        await screen.pressByTestIdAsync('workflow-builder-save');
        expect(screen.findHostByTestId(issue)).not.toBeNull();
        expect(focused).toEqual([expect.objectContaining({ placeholder: t('workflows.page.blocks.waitPlaceholder') })]);
        expect(screen.findHostByTestId('workflow-builder-failed')).toBeNull();
        expect(home.creates).toEqual([]);

        await act(async () => {
            const editor = screen.findAllByType(WorkflowWaitBlockEditor)[0]!.props;
            editor.onChangeBlock({ ...editor.block, document: { ...editor.block.document, text: 'Is this ready to merge?' } });
        });
        expect(screen.findHostByTestId(issue)).toBeNull();
        await screen.pressByTestIdAsync('workflow-builder-save');
        expect(home.creates).toHaveLength(1);
    });
});

it('opens the folded field a step still needs when Save is pressed', async () => {
    const home = await sourceHome();
    const step: WorkflowActionLeafV1 = { kind: 'action', id: 'answer', actionId: 'session.user_action.answer',
        input: { sessionId: { kind: 'literal', value: 'lifetime-session' } } };
    await withBuilder(home, { name: 'Answer it', step, trigger, project: { machineId: 'machine-a', directory: '/repo' } }, async (screen) => {
        const field = 'workflow-builder-action-answer-field-decision';
        expect(screen.findHostByTestId(field)).toBeNull();
        await screen.pressByTestIdAsync('workflow-builder-save');
        expect(screen.findHostByTestId(field)).not.toBeNull();
        expect(home.creates).toEqual([]);
    });
});

it('asks for the missing name in the foot and puts focus in its field', async () => {
    const home = await sourceHome();
    await withBuilder(home, { name: 'Notify', step: message, trigger, project: { machineId: 'machine-a', directory: '/repo' } }, async (screen, focused) => {
        await act(async () => screen.changeTextByTestId('workflow-builder-name', ' '));
        focused.length = 0;
        await screen.pressByTestIdAsync('workflow-builder-save');
        expect(screen.findHostByTestId('workflow-builder-failed')?.props.children).toBe(t('workflows.save.nameRequired'));
        expect(focused).toEqual([expect.objectContaining({ testID: 'workflow-builder-name' })]);
        await act(async () => screen.changeTextByTestId('workflow-builder-name', 'Notify'));
        expect(screen.findHostByTestId('workflow-builder-failed')).toBeNull();
        expect(home.creates).toEqual([]);
    });
});

it('reports an unresolved placed Machine source from the sentence Save button', async () => {
    const home = await sourceHome();
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const nativeEvent = { key: 'machine-online', kind: 'machine', machineId: 'machine-a',
        event: 'online', sourceRevision: 1, occurredAt: Date.now(), coverage: 'live' } as const;
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<WorkflowSentenceBuilder anchorRef={createRef<View>()}
            intent={{ name: 'A computer comes online', step: message, nativeEvent, project: { machineId: 'machine-a', directory: '/repo' } }}
            accountLifetime={home.lifetime} onRequestClose={() => {}} />, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            await screen.pressByTestIdAsync('workflow-builder-save');
            expect(screen.getTextContent()).toContain(t('automations.form.trigger.sourceUnavailable'));
            expect(home.creates).toEqual([]);
            expect(home.automations.creates).toEqual([]);
        } finally { await screen.unmount(); }
    } finally { restorePopover(); }
});

it('does not turn an unresolved native Events seed into a manual workflow on Save', async () => {
    const home = await sourceHome();
    // QA-C r14-events-current-automate: a native Machine offline occurrence remains Set up.
    const nativeEvent = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
        sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'A Machine went offline', step: message, nativeEvent }, home.lifetime));
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'refused', reason: 'workflow_trigger_setup_required' }); });
    expect(home.creates).toEqual([]);
    expect(home.automations.creates).toEqual([]);
    expect(hook.getCurrent().saved).toBeNull();
    const entry = hook.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary full editor entry');
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ draft: { blocks: [message] }, incompleteTriggers: { pending: [{ nativeEvent }] } });
    await act(async () => hook.getCurrent().triggers.updateIncomplete(() => ({ pending: [],
        edits: { 'saved:offline-watch': { kind: 'pluginEvent', value: null } } })));
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'refused', reason: 'invalid_workflow' }); });
    expect(home.creates).toEqual([]);
    expect(hook.getCurrent().failed).toBe(t('workflows.triggers.card.incomplete'));
    // Deliberately removing the unfinished trigger is how this draft becomes manual.
    await act(async () => hook.getCurrent().triggers.updateIncomplete(() => ({ pending: [], edits: {} })));
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'applied' }); });
    expect(home.creates).toHaveLength(1);
    expect(home.automations.creates).toEqual([]);
    await act(async () => hook.getCurrent().triggers.updateIncomplete(() => ({ edits: {},
        pending: [{ clientId: 'another-offline', nativeEvent, when: { kind: 'pluginEvent', value: null } }] })));
    await act(async () => { expect(await hook.getCurrent().save()).toEqual({ status: 'refused', reason: 'workflow_trigger_setup_required' }); });
    expect(home.creates).toHaveLength(1);
    const resumed = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'A Machine went offline',
        step: { ...message, name: 'Tell the team' }, nativeEvent,
        project: { machineId: 'controller', directory: '/repo' } }, home.lifetime));
    const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
    const configured = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
        eventRef: { pluginId: 'acme.presence', localId: 'offline' }, sourceInstanceId: 'offline-machine',
        sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'When this Machine goes offline', filter: null,
        maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
            machineId: 'controller', pluginId: 'acme.presence', materializationId: 'presence-1',
        } } });
    await act(async () => {
        resumed.getCurrent().triggers.updateIncomplete(() => ({ pending: [], edits: {} }));
        resumed.getCurrent().triggers.setDraft(editWorkflowTriggerDraft(resumed.getCurrent().triggers.draft,
            { kind: 'add', clientId: 'configured-offline', trigger: configured }));
    });
    const derivedName = resumed.getCurrent().draftStore.get().name;
    expect(derivedName).toBe('When this Machine goes offline → tell the team');
    await act(async () => { expect(await resumed.getCurrent().save()).toEqual({ status: 'applied' }); });
    const persisted = await getWorkflowDefinition({ definitionId: resumed.getCurrent().saved!.definitionId, accountLifetime: home.lifetime });
    expect(persisted.metadata.title).toBe(derivedName);
    expect(home.automations.creates).toHaveLength(1);
});

it('carries unresolved native Event intent through sentence history and the full editor without reading the watched Machine', async () => {
    const home = await sourceHome();
    const nativeEvent = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
        sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
    const hook = await renderHook(() => authoring.useWorkflowSentenceDraft({ name: 'Offline', step: message, nativeEvent }, home.lifetime));
    expect(hook.getCurrent().triggers.incomplete.pending).toMatchObject([{ nativeEvent, when: { kind: 'pluginEvent', value: null } }]);
    expect(hook.getCurrent().triggers.incomplete.pending[0]?.when).not.toHaveProperty('eventRef');
    expect(hook.getCurrent().draftStore.get().name).not.toContain('manualSentence');
    expect(hook.getCurrent().draftStore.get().name).not.toContain('pluginEvent');
    const edited = { ...message, input: { ...message.input, message: { kind: 'literal' as const, value: 'Edited offline notice' } } };
    await act(async () => hook.getCurrent().changeStep(edited));
    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().blocks).toEqual([message]);
    await act(async () => hook.getCurrent().history.redo());
    const project = { machineId: 'controller', directory: '/repo' };
    await act(async () => hook.getCurrent().changeProject(project));
    const entry = hook.getCurrent().openInEditor();
    if (!entry) throw new Error('Expected the ordinary full editor entry');
    expect(readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ project, draft: { blocks: [edited] }, incompleteTriggers: { pending: [{ nativeEvent }] } });
    const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
    const { commitWorkflowTriggerWhen } = await import('../triggers/workflowTriggerStarts');
    // The configured source is the Event setup transport's result, including its authored presentation.
    const configured = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
        eventRef: { pluginId: 'acme.presence', localId: 'offline' }, sourceInstanceId: 'offline-machine',
        sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'When this Machine goes offline', filter: null,
        maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
            machineId: 'controller', pluginId: 'acme.presence', materializationId: 'presence-1',
        } } });
    if (configured.kind !== 'pluginEvent' || !('sourceInstanceId' in configured)) throw new Error('Expected a configured Event');
    const clientId = hook.getCurrent().triggers.incomplete.pending[0]!.clientId;
    const next = commitWorkflowTriggerWhen({ draft: hook.getCurrent().triggers.draft, row: { kind: 'new', clientId },
        when: { kind: 'pluginEvent', value: configured }, enabled: true, sessionId: null });
    if (next === null) throw new Error('Expected the completed Event to enter the draft');
    await act(async () => {
        hook.getCurrent().triggers.updateIncomplete(current => ({ ...current, pending: [] }));
        hook.getCurrent().triggers.setDraft(next);
    });
    expect(hook.getCurrent().draftStore.get().name).toContain('When this Machine goes offline → ');
    const completed = hook.getCurrent().openInEditor();
    expect(completed && readWorkflowDefinitionDraftSeed(completed.params.definitionDraftSeedId, home.lifetime.scope))
        .toMatchObject({ draft: { name: hook.getCurrent().draftStore.get().name }, triggers: { rows: [{ trigger: configured }] } });
    expect(home.requests.some(request => request.includes('offline-machine'))).toBe(false);
    expect(home.creates).toEqual([]);
    expect(home.automations.creates).toEqual([]);
});

it('opens a trigger\u2019s options inside the wide web Quick Sentence, never beneath it', async () => {
    const home = await sourceHome();
    const { Platform } = await import('react-native');
    const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
    const { WorkflowSentenceBuilder } = await import('../sentence/WorkflowSentenceBuilder');
    const restorePopover = withPopoverWebGlobals();
    const platform = Platform.OS;
    // Wide web: the builder hangs in the document body (here without a document it renders in place), above the
    // screen's overlay host that this provider stands for.
    Object.assign(Platform, { OS: 'web' });
    try {
        const screen = await renderScreen(<OverlayPortalProvider>
            <WorkflowSentenceBuilder anchorRef={createRef<View>()} intent={{ name: 'Nightly', trigger }}
                accountLifetime={home.lifetime} onRequestClose={() => {}} />
            <OverlayPortalHost />
        </OverlayPortalProvider>, {
            createNodeMock: element => element.type === 'View' ? {
                addEventListener() {}, removeEventListener() {}, measureInWindow: callback => callback(0, 0, 300, 40),
            } satisfies Pick<View, 'measureInWindow'> & Pick<EventTarget, 'addEventListener' | 'removeEventListener'> : null,
        });
        try {
            const chip = screen.findAll(node => typeof node.props.testID === 'string'
                && /^workflow-builder-sentence-trigger:.+-detail$/.test(node.props.testID))[0];
            expect(chip).toBeDefined();
            await screen.pressByTestIdAsync(chip!.props.testID);
            const options = screen.findHostByTestId(`${chip!.props.testID}-step-io`);
            expect(options).not.toBeNull();
            const ancestors: string[] = [];
            for (let node = options!.parent; node !== null; node = node.parent) {
                if (typeof node.props.testID === 'string') ancestors.push(node.props.testID);
            }
            expect(ancestors).toContain('workflow-builder');
        } finally { await screen.unmount(); }
    } finally {
        Object.assign(Platform, { OS: platform });
        restorePopover();
    }
});
