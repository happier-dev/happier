// @vitest-environment jsdom

import * as React from 'react';
import { StyleSheet as NativeStyleSheet } from 'react-native';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { findTestInstanceByTypeContainingText, flushHookEffects, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { t } from '@/text';

const promptCosts = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock();
    // Count mounted Wait prompt content at the native boundary; the editor,
    // immutable draft updates and the real composer remain unmocked.
    const View = React.forwardRef<React.ComponentRef<typeof native.View>, React.ComponentProps<typeof native.View>>((props, ref) => {
        const counter = React.useMemo(() => {
            const value = createRenderCommitCounter();
            if (/^workflow-editor-wait-cost-\d+$/.test(props.testID ?? '')) promptCosts.set(props.testID!, value);
            return value;
        }, [props.testID]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
// Navigation is a platform boundary: Open › on a Run a workflow card pushes the child's route.
const routerMock = vi.hoisted(() => ({ spies: null as unknown as { push: ReturnType<typeof vi.fn> } }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock();
    routerMock.spies = mock.spies;
    return mock.module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The native recycler needs viewport geometry unavailable to this host renderer.
// Render its rows through the shared boundary harness; filtering, navigation,
// activation and the editor's inserted draft remain real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});
// The popover portal is a platform boundary; the menu content itself is the
// behaviour under test, so it renders inline here.
const MACHINE_COMPOSER_SCOPE = {
    kind: 'machine' as const,
    machineId: 'machine-1',
    serverId: 'server-a',
    directory: '/repo/project',
    machineHomeDir: '/Users/me',
};

vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 480, maxWidth: 420, placement: 'bottom' });
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
let restoreExecutorLoader: (() => void) | undefined;
let restoreAppliedHome: (() => void) | undefined;
let restorePopoverGlobals: (() => void) | undefined;
let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests> | undefined;

// HTTP, credential storage and Socket.IO are boundaries; the Action executor,
// saved-workflow reader, scoped composer and plugin resource owner run for real.
beforeEach(async () => {
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    // Test Renderer cannot mount a ReactDOM portal into jsdom; keep its contents in this renderer.
    portalBoundary = installReactDomPortalBoundaryForTests();
    installHomeGovernanceBoundaries(home);
    const applied = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previous = applied.getAppliedActiveServerSnapshot();
    const wasAvailable = applied.isAppliedActiveServerRuntimeAvailable();
    restoreAppliedHome = () => applied.publishAppliedActiveServerSnapshot(previous, wasAvailable);
    const serverId = await home.addHome({ name: 'Editor Home', serverUrl: 'https://blocklist-editor.test', accountId: 'account-a' });
    MACHINE_COMPOSER_SCOPE.serverId = serverId;
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' } });
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    applied.publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
}, 300_000);

afterAll(async () => {
    restoreExecutorLoader?.();
});

afterEach(async () => {
    await standardCleanup();
    promptCosts.clear();
    portalBoundary?.restore();
    portalBoundary = undefined;
    restorePopoverGlobals?.();
    restorePopoverGlobals = undefined;
    restoreAppliedHome?.();
    await home.reset();
});

// Compile the real owner graph once at collection, before any case's lifecycle
// budget starts. The native/HTTP adapters above are already installed.
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
restoreExecutorLoader = await installRealActionExecutorModuleLoader();
await loadHarness();
// The app entry registers the sync runtime; Step options' Machine and Project readers ask it for their rows.
await import('@/sync/syncEngine');

const AGENT_TARGET = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };

async function loadHarness() {
    const editor = await import('./WorkflowBlockListEditor');
    const draftModule = await import('@/sync/domains/workflows/workflowEditorDraft');
    const edits = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const authoring = await import('@/sync/domains/workflows/workflowAuthoring');
    const custody = await import('@/components/sessions/authoring/authoringComposerCustody');
    const loop = await import('./WorkflowLoopEditor');
    const group = await import('./WorkflowGroupEditor');
    const heading = await import('./WorkflowBlockHeading');
    const composer = await import('@/components/sessions/agentInput');
    const actionFieldOptions = await import('@/components/sessions/actions/sessionActionFieldOptions');
    return { ...editor, ...draftModule, ...edits, ...authoring, ...custody, ...loop, ...group, ...heading, ...composer, ...actionFieldOptions };
}

type Harness = Awaited<ReturnType<typeof loadHarness>>;

it.each(['main', 'end'])('reads frozen Action choices by their saved names through the editor options owner (%s)', async (section) => {
    const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const definitionId = '00000000-0000-4000-8000-000000000061';
    await createWorkflowDefinition({ definitionId, definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review release', references: [], attachments: [] } }] }),
        metadata: { title: 'Release rehearsal' }, context: { serverId: MACHINE_COMPOSER_SCOPE.serverId } });
    const actions = Array.from({ length: section === 'main' ? 8 : 1 }, (_, index) => ({
        kind: 'action' as const, id: `saved-${index}`, actionId: 'workflow.definition.get',
        input: { definitionId: { kind: 'literal' as const, value: definitionId } },
    }));
    const definition = createWorkflowDefinitionFixture(section === 'main' ? { blocks: actions } : { alwaysAtEnd: actions });
    const requestsBeforeOpen = home.requests.length;
    const screen = await renderScreen(<WorkflowRunSteps runId="saved-names" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={definition} invocations={[]} structure={new Map()} selectedInvocationId={null}
        onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="saved-steps" />);
    expect(screen.getTextContent()).not.toContain(definitionId);
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Release rehearsal');
    });
    expect(screen.getTextContent()).not.toContain(definitionId);
    const inventoryReads = home.requests.slice(requestsBeforeOpen).filter(request => request.method === 'GET'
        && request.path.split('?')[0] === '/v1/artifacts');
    expect(inventoryReads).toHaveLength(1);
});

it('keeps missing declared choices distinct from ordinary literal Action values', async () => {
    const harness = await loadHarness();
    const missingId = '00000000-0000-4000-8000-000000000062';
    const draft = buildDraft(harness, [{ kind: 'action', id: 'saved', actionId: 'workflow.definition.get',
        input: { definitionId: { kind: 'literal', value: missingId } } },
    { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Release ready' } } }]);
    const screen = await renderList(harness, { draft, presentation: { editable: false }, resolveActionFieldOptions: () => [] });
    expect(screen.getTextContent()).not.toContain(missingId);
    expect(screen.getTextContent()).toContain('Release ready');
    expect(screen.getTextContent()).toContain('common.unavailable');
});

it('reads a goal status by its option name, as other choice fields read (FIN-DESIGN-ACCEPT-4 D)', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [{ kind: 'action', id: 'goal', actionId: 'session.goal.set',
        input: { status: { kind: 'literal', value: 'complete' } } }]);
    const screen = await renderList(harness, { draft, presentation: { editable: false } });
    const text = screen.getTextContent();
    expect(text).toContain('Complete');
    expect(text).not.toMatch(/\bcomplete\b/u);
});

it('reads unconditional Run branches and distinguishes an untaken branch from future work', async () => {
    const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { projectWorkflowInvocationStructure, projectWorkflowFlowRunStates } = await import('../run/workflowInvocationStructure');
    const { projectWorkflowFlow } = await import('../flow/workflowFlowProjection');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const { WORKFLOW_CONDITION_UNSET } = await import('../presentation/workflowConditionRules');
    const { Text } = await import('@/components/ui/text/Text');
    const wait = (id: string) => ({ kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] } });
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'if', id: 'choice', name: 'Release choice', when: WORKFLOW_CONDITION_UNSET,
        then: [wait('taken')], otherwise: [wait('untaken')] }, wait('future')] });
    const invocation = createWorkflowInvocationIndexFixture({ id: 'taken-invocation', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: '0',
        logicalInvocationRecordId: invocation.id, blockKind: 'wait', invocationPath: { blockId: 'taken', scope: [] } });
    const progressById = new Map([[invocation.id, progress]]);
    const structure = projectWorkflowInvocationStructure({ definition, invocations: [invocation], progressByInvocationId: progressById });
    const flowProjection = projectWorkflowFlow(definition);
    const flowRunStates = projectWorkflowFlowRunStates({ invocations: [invocation], structure, progressByInvocationId: progressById,
        projection: flowProjection, formatOccurrence: () => undefined });
    const screen = await renderScreen(<WorkflowRunSteps runId="choice-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={definition} invocations={[invocation]} structure={structure} progressById={progressById}
        flowProjection={flowProjection} flowRunStates={flowRunStates} notStartedLabel="Future work"
        selectedInvocationId={null} onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="choice-steps" />);
    expect(screen.getTextContent()).toContain('workflows.condition.always');
    expect(screen.getTextContent()).toContain('workflows.map.notTaken');
    expect(screen.getTextContent()).toContain('Future work');
    const untaken = screen.findByTestId('choice-steps-wait-untaken-label-heading-actions')!;
    const future = screen.findByTestId('choice-steps-wait-future-label-heading-actions')!;
    expect(findTestInstanceByTypeContainingText(untaken, Text, 'workflows.map.notTaken')).toBeDefined();
    expect(findTestInstanceByTypeContainingText(future, Text, 'Future work')).toBeDefined();
    expect(findTestInstanceByTypeContainingText(future, Text, 'workflows.map.notTaken')).toBeUndefined();
    expect(screen.getTextContent()).not.toContain('workflows.condition.unsetSentence');
});

it('identifies the exact model participant in a selected frozen occurrence', async () => {
    const harness = await loadHarness();
    const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { projectWorkflowInvocationStructure } = await import('../run/workflowInvocationStructure');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const participants = ['claude', 'codex'].map(agent => ({ kind: 'model' as const, launch: {
        executionTarget: { serverId: MACHINE_COMPOSER_SCOPE.serverId, machineId: 'machine-1' },
        directory: { kind: 'path' as const, path: '/repo' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.' + agent, localId: agent } },
        modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.' + agent + '/' + agent,
            providerConnectionId: null, modelId: agent + '-frozen-model' } },
    } }));
    const definition = createWorkflowDefinitionFixture({ inputs: [{ name: 'participants', valueType: 'json', required: true }],
        blocks: [{ kind: 'loop', id: 'opinions',
            repetition: { kind: 'items', items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [{ kind: 'step', id: 'answer', document: { text: 'Answer independently', references: [], attachments: [] },
                input: [], result: { kind: 'text' }, execution: { participant: { kind: 'item', field: 'value' } } }] }] });
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs: { participants }, machineId: 'machine-1', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    if (!admitted.ok) throw new Error('Participant admission refused: ' + JSON.stringify(admitted.error));
    const invocation = createWorkflowInvocationIndexFixture({ id: 'second-model-answer', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: '0',
        logicalInvocationRecordId: invocation.id, blockKind: 'step',
        invocationPath: { blockId: 'answer', scope: [{ kind: 'iteration', blockId: 'opinions', index: 1 }] },
        execution: { kind: 'session', sessionId: 'spawned-codex-session', localInputId: 'answer-input' } });
    const progressById = new Map([[invocation.id, progress]]);
    const structure = projectWorkflowInvocationStructure({ definition, invocations: [invocation], progressByInvocationId: progressById });
    const screen = await renderScreen(<WorkflowRunSteps runId="model-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={admitted.snapshot.authoredDefinition} materializedLeaves={admitted.snapshot.materializedLeaves} inputs={admitted.snapshot.inputs}
        sessionDisplayLabelsById={new Map([['spawned-codex-session', 'Second reviewer']])}
        invocations={[invocation]} progressById={progressById} structure={structure} selectedInvocationId={invocation.id}
        onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="model-steps" />);
    const composer = screen.findByTestId('model-steps-step-answer-prompt')!.findByType(harness.AgentInput);
    expect(composer.props.agentType).toBe('codex');
    expect(composer.props.modelMode).toBe('codex-frozen-model');
    // Duplicate roster entries cannot shift the occurrence onto another admitted choice.
    const duplicated = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs: { participants: [participants[0]!, participants[0]!, participants[1]!] },
            machineId: 'machine-1', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    if (!duplicated.ok) throw new Error('Duplicate participant admission refused');
    const laterProgress = WorkflowProgressEnvelopeV1Schema.parse({ ...progress,
        invocationPath: { ...progress.invocationPath, scope: [{ kind: 'iteration', blockId: 'opinions', index: 2 }] } });
    const laterProgressById = new Map([[invocation.id, laterProgress]]);
    await screen.update(<WorkflowRunSteps runId="model-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={duplicated.snapshot.authoredDefinition} materializedLeaves={duplicated.snapshot.materializedLeaves} inputs={duplicated.snapshot.inputs}
        invocations={[invocation]} progressById={laterProgressById}
        structure={projectWorkflowInvocationStructure({ definition, invocations: [invocation], progressByInvocationId: laterProgressById })}
        selectedInvocationId={invocation.id} onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="model-steps" />);
    expect(screen.findByTestId('model-steps-step-answer-prompt')!.findByType(harness.AgentInput).props.agentType).toBe('codex');
    await screen.update(<WorkflowRunSteps runId="model-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={admitted.snapshot.authoredDefinition} materializedLeaves={admitted.snapshot.materializedLeaves.filter(leaf => leaf.sourceKey !== '$root')}
        inputs={admitted.snapshot.inputs} invocations={[invocation]} progressById={progressById} structure={structure}
        selectedInvocationId={invocation.id} onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="model-steps" />);
    expect(screen.findByTestId('model-steps-step-answer-prompt')!.findByType(harness.AgentInput).props.agentType).not.toBe('codex');
});

function findComposer(screen: Awaited<ReturnType<typeof renderScreen>>, harness: Harness, blockId: string) {
    const composer = screen.findAllByType(harness.AgentInput).find(node => node.props.composerRef?.blockId === blockId);
    if (!composer) throw new Error(`Missing real composer for ${blockId}`);
    return composer;
}

function buildDraft(harness: Harness, blocks?: Parameters<Harness['createWorkflowEditorDraft']>[0]['blocks']) {
    return harness.setWorkflowDefaultField(
        harness.createWorkflowEditorDraft({
            draftId: 'draft-1',
            name: 'Review',
            ...(blocks === undefined ? {} : { blocks }),
        }),
        'agentTarget',
        AGENT_TARGET,
    );
}

type AddStep = SelectionListStep;

/** The shared dropdown opens after the press and commits after its overlay closes. */
async function openBlockActionsMenu(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    menuTestID: string,
    availableActionTestID: string,
): Promise<void> {
    await screen.pressByTestIdAsync(menuTestID);
    await vi.waitFor(async () => {
        await act(async () => {});
        expect(screen.findByTestId(availableActionTestID)).not.toBeNull();
    });
}

async function chooseBlockAction(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    menuTestID: string,
    actionTestID: string,
    assertCommitted: () => void,
): Promise<void> {
    await openBlockActionsMenu(screen, menuTestID, actionTestID);
    await screen.pressByTestIdAsync(actionTestID);
    await vi.waitFor(async () => {
        await act(async () => {});
        assertCommitted();
    });
}

/** Opens a scope's Add menu and returns the step the canonical popover was handed. */
async function openAddMenu(screen: Awaited<ReturnType<typeof renderScreen>>, addTestID: string): Promise<AddStep> {
    await screen.pressByTestIdAsync(addTestID);
    const picker = screen.findAllByType(SelectionList).at(-1);
    if (!picker) throw new Error('Add menu did not open');
    const step: AddStep = picker.props.rootStep;
    return step;
}

/** Chooses an Add option by id, walking into a pushed step when `path` names one. */
async function chooseAdd(screen: Awaited<ReturnType<typeof renderScreen>>, addTestID: string, path: readonly string[]): Promise<void> {
    await openAddMenu(screen, addTestID);
    for (const optionId of path) {
        if (optionId.includes('-action:')) {
            await act(async () => screen.changeTextByTestId('selection-list:header:input', optionId.split(':')[1]!));
        }
        const row = await vi.waitFor(() => {
            const match = screen.findAll((node) => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('selection-list:')
                && node.props.testID.endsWith(`:option:${optionId}`)
                && typeof node.props.onPress === 'function').at(-1);
            if (!match) throw new Error(`No Add option ${optionId}`);
            return match;
        });
        await screen.pressByTestIdAsync(row.props.testID);
        // A real web click finishes its deferred close before the next click.
        await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    }
}

function buildListElement(harness: Harness, options: Readonly<{
    draft: ReturnType<typeof buildDraft>;
    onChange?: React.ComponentProps<Harness['WorkflowBlockListEditor']>['onChange'];
    onSelect?: (id: string | null) => void;
    selectedBlockId?: string | null;
    composerScope?: React.ComponentProps<Harness['WorkflowBlockListEditor']>['composerScope'];
    highlightedBlockIds?: readonly string[];
    presentation?: Record<string, unknown>;
    resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
    createNodeMock?: NonNullable<Parameters<typeof renderScreen>[1]>['createNodeMock'];
    /** The one prompt being edited: every other written prompt is its resting summary. */
    editingBlockId?: string | null;
}>) {
    return React.createElement(harness.WorkflowBlockListEditor, {
        ...(options.presentation === undefined ? {} : { presentation: options.presentation as never }),
        ...(options.editingBlockId === undefined ? {} : { editingBlockId: options.editingBlockId, onRequestEditBlock: () => {} }),
        ...(options.resolveActionFieldOptions === undefined ? {} : { resolveActionFieldOptions: options.resolveActionFieldOptions }),
        draft: options.draft,
        list: { kind: 'root' },
        blocks: options.draft.blocks,
        depth: 0,
        composerScope: options.composerScope ?? MACHINE_COMPOSER_SCOPE,
        composerCustody: harness.createWorkflowAuthoringComposerCustody(options.draft.draftId),
        selectedBlockId: options.selectedBlockId ?? null,
        highlightedBlockIds: options.highlightedBlockIds,
        validation: harness.validateWorkflowEditorDraft(options.draft),
        onChange: options.onChange ?? (() => {}),
        onSelect: options.onSelect ?? (() => {}),
        onCustomize: () => {},
    });
}

async function renderList(harness: Harness, options: Parameters<typeof buildListElement>[1]) {
    return renderScreen(buildListElement(harness, options), { createNodeMock: options.createNodeMock });
}

it.each([8, 500])('keeps unaffected prompt content quiet for one keystroke in a %s-item editor', async count => {
    const harness = await loadHarness();
    const initial = buildDraft(harness, Array.from({ length: count }, (_, index) => ({
        kind: 'wait', id: `cost-${index}`, document: { text: 'Review', references: [], attachments: [] },
    })));
    let current = initial;
    function Controlled() {
        const [draft, setDraft] = React.useState(initial);
        const [custody] = React.useState(() => harness.createWorkflowAuthoringComposerCustody(initial.draftId));
        current = draft;
        return <harness.WorkflowBlockListEditor draft={draft} list={{ kind: 'root' }} blocks={draft.blocks} depth={0}
            composerScope={MACHINE_COMPOSER_SCOPE} composerCustody={custody} selectedBlockId={null}
            validation={harness.validateWorkflowEditorDraft(draft)} onChange={setDraft} onSelect={() => {}} onCustomize={() => {}} />;
    }
    const screen = await renderScreen(<Controlled />);
    await flushHookEffects();
    expect(promptCosts.size).toBe(count);
    for (const counter of promptCosts.values()) counter.reset();
    const prompt = screen.findHostByTestId('workflow-editor-wait-cost-0-prompt');
    const input = prompt?.findAll(node => node.props.testID === 'new-session-composer-input'
        && typeof node.props.onComposerChange === 'function').at(-1);
    expect(input).toBeDefined();
    await act(async () => {
        input!.props.onComposerChange({ nativeEvent: {
            text: 'Reviewx', selection: { start: 7, end: 7 }, eventCount: 1, references: [],
        } });
    });
    await flushHookEffects();
    expect(current.blocks[0]?.kind === 'wait' && current.blocks[0].document.text).toBe('Reviewx');
    const edited = promptCosts.get('workflow-editor-wait-cost-0')!.read();
    const unaffected = [...promptCosts].filter(([id]) => id !== 'workflow-editor-wait-cost-0')
        .reduce((sum, [, counter]) => sum + counter.read().renders, 0);
    console.info('Workflow editor key cost', { items: count, edited: edited.renders, unaffected });
    expect(edited.renders).toBeGreaterThan(0);
    expect(unaffected).toBe(0);
});

it('shows editable names on every kind and evaluator without replacing catalog Action identity', async () => {
    const harness = await loadHarness();
    const agent = { kind: 'step' as const, id: 'inspect', name: 'Inspect', document: { text: 'Read the diff', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const draft = buildDraft(harness, [agent,
        { kind: 'action', id: 'notify', name: 'Announce it', actionId: 'notifications.notify_me', input: {} },
        { kind: 'wait', id: 'approve', name: 'Approve release', document: { text: 'Confirm', references: [], attachments: [] } },
        { kind: 'workflow', id: 'child', name: 'Review release', workflowRef: 'builtin:plan-with-a-panel', input: {} },
        { kind: 'parallel', id: 'panel', name: 'Panel', failurePolicy: 'fail_stop', branches: [{ id: 'lane', blocks: [] }] },
        { kind: 'if', id: 'decision', name: 'Check readiness', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [], otherwise: [] },
        { kind: 'loop', id: 'keep', name: 'Keep going', body: [], repetition: { kind: 'evaluate', maxIterations: 2, history: 'latest', evaluator: { ...agent, id: 'judge', name: 'Judge progress', result: { kind: 'decision', decisions: ['continue', 'done'] } } } },
    ]);
    const screen = await renderList(harness, { draft });
    for (const [kind, id, name] of [['step', 'inspect', 'Inspect'], ['action', 'notify', 'Announce it'], ['wait', 'approve', 'Approve release'], ['workflow', 'child', 'Review release'], ['parallel', 'panel', 'Panel'], ['if', 'decision', 'Check readiness'], ['loop', 'keep', 'Keep going'], ['step', 'judge', 'Judge progress']]) {
        expect(screen.findByTestId(`workflow-editor-${kind}-${id}-label`)?.props.value).toBe(name);
    }
});

/** Step options for one block: the inspector content the editor anchors beside the step (lab editor-L1). */
async function renderStepOptions(harness: Harness, options: Readonly<{
    draft: ReturnType<typeof buildDraft>;
    blockId: string;
    onChange?: (next: ReturnType<typeof buildDraft>) => void;
    documentEditable?: boolean;
}>) {
    const { WorkflowInspector } = await import('./WorkflowInspector');
    return renderScreen(React.createElement(WorkflowInspector, {
        subject: { kind: 'block', blockId: options.blockId }, presentation: 'popover',
        draft: options.draft, onChange: (next) => options.onChange?.(next as ReturnType<typeof buildDraft>),
        ...(options.documentEditable === undefined ? {} : { documentEditable: options.documentEditable }),
        testIDPrefix: 'workflow-editor-inspector',
    }));
}

it('keeps the default run-when edge quiet and names only a non-default one in the gap, as text', async () => {
    const harness = await loadHarness();
    const agent = { kind: 'step' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const draft = buildDraft(harness, [agent, { ...agent, id: 'next' }, { ...agent, id: 'rescue', runWhen: 'failure' as const }]);
    const screen = await renderList(harness, { draft });
    // "If it succeeds" is the document's reading order: nothing is drawn for it (lab E1).
    expect(screen.getTextContent()).not.toContain('workflows.runWhen.ifSuccess');
    expect(screen.findHostByTestId('workflow-editor-next-run-when')).toBeNull();
    // A step that runs after a failure says so in its gap, as a caption rather than a floating control.
    const caption = screen.findByTestId('workflow-editor-rescue-run-when');
    expect(screen.getTextContent()).toContain('workflows.runWhen.ifFailure');
    expect(caption?.props.onPress).toBeUndefined();
});

it('authors a step\'s own failure handling and retries in Step options, never a positional run-when edge', async () => {
    const harness = await loadHarness();
    const onlyWhen = { kind: 'exists' as const, value: { kind: 'literal' as const, value: true } };
    const agent = { kind: 'step' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const draft = buildDraft(harness, [agent, { ...agent, id: 'next', onlyWhen }]);
    let updated = draft;
    const options = await renderStepOptions(harness, { draft, blockId: 'next', onChange: (next) => { updated = next; } });
    // The retired positional rule is not offered for a step that follows another.
    expect(options.findByTestId('workflow-editor-inspector-run-when:failure')).toBeNull();
    await options.pressByTestIdAsync('workflow-editor-inspector-on-failure:continue');
    expect(updated.blocks[1]).toMatchObject({ onFailure: { then: 'continue' }, onlyWhen });
    expect(updated.blocks[1]).not.toHaveProperty('runWhen');
    await options.unmount();
    // Back to the default (stop the run, no handler steps) deletes the field rather than writing the default.
    const reset = await renderStepOptions(harness, { draft: updated, blockId: 'next', onChange: (next) => { updated = next; } });
    await reset.pressByTestIdAsync('workflow-editor-inspector-on-failure:stop');
    expect(updated.blocks[1]).not.toHaveProperty('onFailure');
    await reset.unmount();
    // An Agent step can repeat what it did: its retries stay off until the author allows them, in their own control.
    const off = await renderStepOptions(harness, { draft: updated, blockId: 'next', onChange: (next) => { updated = next; } });
    expect(off.findByTestId('workflow-editor-inspector-retry.increment')).toBeNull();
    await off.pressByTestIdAsync('workflow-editor-inspector-retry-allow');
    expect(updated.blocks[1]).toMatchObject({ retry: { maxAttempts: 2, allowSideEffects: true } });
    await off.unmount();
    // Changing the number keeps the consent the author gave; it never grants it.
    const retry = await renderStepOptions(harness, { draft: updated, blockId: 'next', onChange: (next) => { updated = next; } });
    await retry.pressByTestIdAsync('workflow-editor-inspector-retry.increment');
    expect(updated.blocks[1]).toMatchObject({ retry: { maxAttempts: 3, allowSideEffects: true } });
    await retry.unmount();
    const turnedOff = await renderStepOptions(harness, { draft: updated, blockId: 'next', onChange: (next) => { updated = next; } });
    await turnedOff.pressByTestIdAsync('workflow-editor-inspector-retry-off');
    expect(updated.blocks[1]).not.toHaveProperty('retry');
    await turnedOff.unmount();
});

it('reads an older positional run-when in Step options and updates it through the canonical migration, not a segment', async () => {
    const harness = await loadHarness();
    const agent = { kind: 'step' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const draft = buildDraft(harness, [agent, { ...agent, id: 'rescue', runWhen: 'failure' as const }]);
    let updated = draft;
    const options = await renderStepOptions(harness, { draft, blockId: 'rescue', onChange: (next) => { updated = next; } });
    expect(options.findByTestId('workflow-editor-inspector-run-when:failure')).toBeNull();
    expect(options.findByTestId('workflow-editor-inspector-legacy-run-when')).not.toBeNull();
    await options.pressByTestIdAsync('workflow-editor-inspector-legacy-run-when-update');
    // The rescue becomes the previous step's own failure handler: one ordered list, no positional field left.
    expect(JSON.stringify(updated)).not.toContain('runWhen');
    expect(updated.blocks).toHaveLength(1);
    expect(updated.blocks[0]).toMatchObject({ id: 'work', onFailure: { steps: [expect.objectContaining({ id: 'rescue' })] } });
    await options.unmount();
});

it('reads a step\'s compound Only when line as one sentence with its values as tokens, not as raw arms', async () => {
    const harness = await loadHarness();
    const { WorkflowReferenceSentence } = await import('./WorkflowStepDataEditor');
    const reference = { kind: 'result' as const, producer: { blockId: 'inspect', scope: { kind: 'current' as const } }, path: [] };
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'inspect', name: 'Inspect build', document: { text: 'Inspect', references: [], attachments: [] },
            input: [], result: { kind: 'text' } },
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: reference },
            onlyWhen: { kind: 'all', conditions: [{ kind: 'exists', value: { ...reference, path: ['verdict'] } },
                { kind: 'compare', operator: 'neq', left: reference, right: { kind: 'literal', value: 'skip' } }] } },
    ]);
    const custody = harness.createWorkflowAuthoringComposerCustody(draft.draftId);
    const screen = await renderScreen(<harness.WorkflowBlockListEditor draft={draft} blocks={draft.blocks} list={{ kind: 'root' }} depth={0}
        composerScope={MACHINE_COMPOSER_SCOPE} composerCustody={custody} selectedBlockId={null}
        validation={harness.validateWorkflowEditorDraft(draft)} onChange={() => {}} onSelect={() => {}} onCustomize={() => {}} />);
    const line = screen.findByTestId('workflow-editor-action-notify-only-when')!;
    expect(line.findAllByType(WorkflowReferenceSentence).length).toBe(1);
    expect(line.props.accessibilityLabel).not.toContain('workflows.page.inspector.conditionAll');
    await screen.unmount();
});

it('updates an unselected Action reference, condition and revealed issue when its producer changes', async () => {
    const harness = await loadHarness();
    const reference = { kind: 'result' as const, producer: { blockId: 'inspect', scope: { kind: 'current' as const } }, path: [] };
    const initial = buildDraft(harness, [
        { kind: 'step', id: 'inspect', name: 'Inspect build', document: { text: 'Inspect', references: [], attachments: [] },
            input: [], result: { kind: 'text' } },
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: reference },
            onlyWhen: { kind: 'compare', operator: 'neq', left: reference, right: { kind: 'literal', value: '' } } },
    ]);
    let change: React.Dispatch<React.SetStateAction<typeof initial>> = () => { throw new Error('Editor not mounted'); };
    function Controlled() {
        const [draft, setDraft] = React.useState(initial);
        change = setDraft;
        const [custody] = React.useState(() => harness.createWorkflowAuthoringComposerCustody(initial.draftId));
        return <harness.WorkflowBlockListEditor draft={draft} blocks={draft.blocks} list={{ kind: 'root' }} depth={0}
            composerScope={MACHINE_COMPOSER_SCOPE} composerCustody={custody} selectedBlockId={null}
            validation={harness.validateWorkflowEditorDraft(draft)} revealIssues
            onChange={setDraft} onSelect={() => {}} onCustomize={() => {}} />;
    }
    const screen = await renderScreen(<Controlled />);
    const message = () => screen.findByTestId('workflow-editor-action-notify-field-message')!;
    // A reference chip keeps its words together with non-breaking spaces; read them as words.
    const words = () => message().findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join(' ').replace(/\u00A0/g, ' ');
    expect(words()).toContain('Inspect build');
    expect(screen.findByTestId('workflow-editor-action-notify-field-message-issue')).toBeNull();
    await act(async () => change(draft => harness.setWorkflowBlockName(draft, 'inspect', 'Check release')));
    expect(words()).toContain('Check release');
    expect(words()).not.toContain('Inspect build');
    expect(screen.getTextContent()).toContain('Check release');
    await act(async () => change(draft => ({ ...draft, blocks: draft.blocks.filter(block => block.id !== 'inspect') })));
    expect(screen.findByTestId('workflow-editor-action-notify-field-message-issue')).not.toBeNull();
});

it('says a block condition once: the Notify me card carries no options of its own', async () => {
    const harness = await loadHarness();
    const reported = { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['reported'] };
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'check', name: 'Quiet check', document: { text: 'Check', references: [], attachments: [] }, input: [],
            result: { kind: 'json', schema: { type: 'object', properties: { reported: { type: 'boolean' } } } } },
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Reported' } },
            onlyWhen: { kind: 'compare', operator: 'eq', left: reported, right: { kind: 'literal', value: true } } },
    ]);
    const screen = await renderList(harness, { draft });
    expect(screen.getTextContent().split('workflows.page.inspector.onlyWhenSentence').length - 1).toBe(1);
    // Step-level settings live in Step options (owner, 2026-10-11): the card has no inline offer.
    expect(screen.findByTestId('workflow-editor-action-notify-only-reported')).toBeNull();
});

it('reads an existing "agent reported" condition as the quiet Notify me offer, and turning it off removes that condition', async () => {
    const harness = await loadHarness();
    const reported = { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['reported'] };
    const report = { kind: 'compare' as const, operator: 'eq' as const, left: reported, right: { kind: 'literal' as const, value: true } };
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'check', document: { text: 'Check', references: [], attachments: [] }, input: [],
            result: { kind: 'json', schema: { type: 'object', properties: { reported: { type: 'boolean' } } } } },
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Reported' } }, onlyWhen: report },
    ]);
    let updated = draft;
    const options = await renderStepOptions(harness, { draft, blockId: 'notify', onChange: (next) => { updated = next; } });
    const toggle = options.findByTestId('workflow-editor-inspector-only-reported');
    // One owner, one state: the switch is the Only run when condition's reading.
    expect(toggle?.props.value).toBe(true);
    expect(toggle?.props.disabled).toBe(false);
    await act(async () => { toggle?.props.onValueChange(false); });
    expect(updated.blocks[1]).not.toHaveProperty('onlyWhen');
});

it('makes Notify me quiet using the Agent text result while preserving a custom condition', async () => {
    const harness = await loadHarness();
    const report = { kind: 'result' as const, producer: { blockId: 'inspect', scope: { kind: 'current' as const } }, path: [] };
    const custom = { kind: 'exists' as const, value: { kind: 'literal' as const, value: true } };
    const agent = { kind: 'step' as const, id: 'inspect', document: { text: 'Inspect', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
    const draft = buildDraft(harness, [agent, { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: report }, onlyWhen: custom }]);
    let updated = draft;
    const options = await renderStepOptions(harness, { draft, blockId: 'notify', onChange: (next) => { updated = next; } });
    const toggle = options.findByTestId('workflow-editor-inspector-only-reported');
    expect(toggle?.props.value).toBe(false);
    await act(async () => { toggle?.props.onValueChange(true); });
    const quiet = { kind: 'compare', operator: 'neq', left: report, right: { kind: 'literal', value: '' } };
    expect(updated.blocks[1]).toMatchObject({ input: { message: report }, onlyWhen: { kind: 'all', conditions: [custom, quiet] } });
    expect(harness.validateWorkflowEditorDraft(updated).valid).toBe(true);
    await options.unmount();

    const enabled = await renderStepOptions(harness, { draft: updated, blockId: 'notify', onChange: (next) => { updated = next; } });
    expect(enabled.findByTestId('workflow-editor-inspector-only-reported')?.props.value).toBe(true);
    await act(async () => { enabled.findByTestId('workflow-editor-inspector-only-reported')?.props.onValueChange(false); });
    expect(updated.blocks[1]).toMatchObject({ onlyWhen: custom, input: { message: report } });
});

it('explains quiet Notify me prerequisites without inventing a report source', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'inspect', document: { text: 'Inspect', references: [], attachments: [] }, input: [], result: { kind: 'json', schema: {} } },
        { kind: 'action', id: 'literal', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Finished' } } },
        { kind: 'action', id: 'json', actionId: 'notifications.notify_me', input: { message: { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: [] } } },
        { kind: 'action', id: 'forward', actionId: 'notifications.notify_me', input: { message: { kind: 'result', producer: { blockId: 'later', scope: { kind: 'current' } }, path: [] } } },
        { kind: 'step', id: 'later', document: { text: 'Later', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ]);
    const onChange = vi.fn();
    for (const id of ['literal', 'json', 'forward']) {
        const options = await renderStepOptions(harness, { draft, blockId: id, onChange });
        const toggle = options.findByTestId('workflow-editor-inspector-only-reported');
        expect(toggle, id).not.toBeNull();
        expect(toggle?.props.disabled).toBe(true);
        expect(toggle?.props.onValueChange).toBeUndefined();
        expect(options.getTextContent()).toContain('sessionWork.scheduled.notifyOnlyReportedNeedsResult');
        await options.unmount();
    }
    expect(onChange).not.toHaveBeenCalled();
});

it('removes a quiet-only Notify me condition through Step options', async () => {
    const harness = await loadHarness();
    const report = { kind: 'result' as const, producer: { blockId: 'inspect', scope: { kind: 'current' as const } }, path: [] };
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'inspect', document: { text: 'Inspect', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: report }, onlyWhen: {
            kind: 'compare', operator: 'neq', left: report, right: { kind: 'literal', value: '' },
        } },
    ]);
    let updated = draft;
    const options = await renderStepOptions(harness, { draft, blockId: 'notify', onChange: (next) => { updated = next; } });
    await act(async () => { options.findByTestId('workflow-editor-inspector-only-reported')?.props.onValueChange(false); });
    expect(updated.blocks[1]).not.toHaveProperty('onlyWhen');
    expect(updated.blocks[1]).toMatchObject({ input: { message: report } });
});

it('names a continued Session by its title, keeping its id only for a Session this device cannot read', async () => {
    const harness = await loadHarness();
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const step = (id: string, sessionId: string) => ({ kind: 'step' as const, id, document: { text: 'Check', references: [], attachments: [] }, input: [],
        result: { kind: 'text' as const }, execution: { conversation: { kind: 'existing_session' as const, sessionId, machineId: 'machine-1' } } });
    // fe9de9f1f7 reads the exact Home-qualified Session, even with its chooser closed.
    getStorage().setState({ sessions: { 'session-named': createSessionFixture({ id: 'session-named', serverId: MACHINE_COMPOSER_SCOPE.serverId,
        metadata: { path: '/repo', host: 'host', machineId: 'machine-1', summary: { text: 'Nightly quiet check', updatedAt: 1 } } as never }) } });
    const screen = await renderList(harness, { draft: buildDraft(harness, [step('named', 'session-named'), step('gone', 'session-gone')]) });
    const conversation = (stepId: string) => screen.findHostByTestId(`workflow-editor-step-${stepId}-changed-conversation`)?.props.accessibilityLabel;
    expect(conversation('named')).toContain('Nightly quiet check');
    expect(conversation('named')).not.toContain('session-named');
    expect(conversation('gone')).toContain('session-gone');
});

it('keeps repair hints and source facts available while editing a heading', async () => {
    const harness = await loadHarness();
    const screen = await renderScreen(<harness.WorkflowBlockHeading ordinal={1} displayName="Inspect" sourceLabel="Plugin source"
        issue="Repair required" actions={[]} onSelect={() => {}} testID="heading" actionsTestID="heading-actions"
        nameEditor={{ value: 'Inspect', placeholder: 'Agent step', accessibilityLabel: 'Rename Inspect', onChangeText: () => {} }} />);
    expect(screen.findByTestId('heading')?.props.accessibilityHint).toBe('Repair required');
    expect(screen.getTextContent()).toContain('Plugin source');
});

it('edits authored step names through draft history and keeps readonly headings selectable', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [{ kind: 'step', id: 'inspect', name: 'Inspect', document: { text: 'Read the diff', references: [], attachments: [] }, input: [], result: { kind: 'text' } }]);
    const onChange = vi.fn();
    const screen = await renderList(harness, { draft, onChange });
    const field = screen.findByTestId('workflow-editor-step-inspect-label')!;
    expect(field.props.value).toBe('Inspect');
    await act(async () => { field.props.onFocus(); field.props.onChangeText('  Inspect carefully  '); });
    expect(onChange.mock.calls.at(-1)?.[0].blocks[0].name).toBe('Inspect carefully');
    expect(onChange.mock.calls.at(-1)?.[1]).toBe('workflows.editor.history.renameStep');
    expect(onChange.mock.calls.at(-1)?.[2]).toBe(false);
    await act(async () => { field.props.onKeyPress({ nativeEvent: { key: 'Escape' }, preventDefault: () => {} }); });
    expect(onChange.mock.calls.at(-1)?.[0].blocks[0].name).toBe('Inspect');
    await screen.unmount();
    const onSelect = vi.fn();
    const reading = await renderList(harness, { draft, onChange, onSelect, presentation: { editable: false } });
    await reading.pressByTestIdAsync('workflow-editor-step-inspect-label');
    expect(onSelect).toHaveBeenCalledWith('inspect');
    expect(reading.getTextContent()).toContain('Inspect');
});

it('labels a lane rename separately from a step rename in document history', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [{ kind: 'parallel', id: 'panel', failurePolicy: 'fail_stop',
        branches: [{ id: 'lane', name: 'Issues', blocks: [] }] }]);
    const onChange = vi.fn();
    const screen = await renderList(harness, { draft, onChange });
    const field = screen.findByTestId('workflow-editor-parallel-panel-branch-lane-label')!;
    await act(async () => { field.props.onChangeText('Changelog'); });
    expect(onChange.mock.calls.at(-1)?.[0].blocks[0].branches[0].name).toBe('Changelog');
    expect(onChange.mock.calls.at(-1)?.[1]).toBe('workflows.editor.history.renameLane');
});

it('renders a read-only document note through Text, never as a raw View child', async () => {
    const harness = await loadHarness();
    const note = 'Part of Happier';
    const screen = await renderList(harness, {
        draft: buildDraft(harness, []),
        presentation: { editable: false, note },
    });
    expect(screen.getTextContent()).toContain(note);
    const rawNotes = screen.root.findAll((node) => (node.type as unknown) === 'View'
        && node.children.some((child) => child === note));
    expect(rawNotes, 'React Native Views cannot render raw text').toHaveLength(0);
});

it('reads a step role by its display name and keeps a read-only step input on its footer line', async () => {
    const harness = await loadHarness();
    const screen = await renderList(harness, {
        draft: buildDraft(harness, [
            { kind: 'step', id: 'gather', document: { text: 'Gather', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'check', document: { text: 'Check', references: [], attachments: [] },
                input: [{ kind: 'result', producer: { blockId: 'gather', scope: { kind: 'current' } }, path: [] }],
                execution: { roleId: 'second_opinion' }, result: { kind: 'text' } },
        ]),
        presentation: { editable: false },
    });
    // The built-in role's own name, never its id, on the card's engine chip (round 1116b).
    expect(screen.findHostByTestId('workflow-editor-step-check-engine-agentTarget')?.props.accessibilityLabel)
        .toContain(t('roles.settings.secondOpinionTitle'));
    // The input token sits on the step's one footer line, not a band of its own.
    const footer = screen.findHostByTestId('workflow-editor-step-check-footer');
    expect(footer?.findAll((node) => node.props?.testID === 'workflow-editor-step-check-input-0').length).toBeGreaterThan(0);
});

it('reads admitted engines from their frozen source in Run Steps, including colliding nested block ids', async () => {
    const harness = await loadHarness();
    const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const { roleInstructionsFromTextV1 } = await import('@happier-dev/protocol/prompts/roles/roleInstructionsV1');
    const role = (name: string, modelId: string) => ({ roleId: 'reviewer', name, instructions: roleInstructionsFromTextV1('Review the changes'),
        runsAs: { kind: 'session' as const }, engine: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId } });
    const child = createWorkflowDefinitionFixture({ defaults: { roleId: 'reviewer' }, roles: [role('Frozen reviewer', 'accepted-child-model')] });
    const definition = createWorkflowDefinitionFixture({ defaults: { roleId: 'reviewer' }, roles: [role('Root reviewer', 'accepted-root-model')],
        blocks: [...createWorkflowDefinitionFixture().blocks, { kind: 'workflow', id: 'call', workflowRef: 'builtin:child', input: {} }] });
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, readWorkflowDefinition: async () => ({ definition: child, sourceKey: 'builtin:child' }) },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    if (!admitted.ok) throw new Error(`Run fixture admission refused: ${JSON.stringify(admitted.error)}`);
    const snapshot = admitted.snapshot;
    const props = { runId: 'finished-run', machineId: 'machine-1', serverId: MACHINE_COMPOSER_SCOPE.serverId,
        definition: snapshot.authoredDefinition, frozenChildren: snapshot.frozenChildren, materializedLeaves: snapshot.materializedLeaves,
        invocations: [], structure: new Map(), selectedInvocationId: null, onSelectInvocation: vi.fn(), occurrenceLabel: () => null,
        testIDPrefix: 'frozen-steps' };
    const screen = await renderScreen(<WorkflowRunSteps {...props} />);
    const rootComposer = () => screen.findByTestId('frozen-steps-step-analyze-prompt')!.findByType(harness.AgentInput);
    const childComposer = () => screen.findByTestId('frozen-steps-call-step-analyze-prompt')!.findByType(harness.AgentInput);
    expect(rootComposer().props.agentLabel).toBe('Root reviewer');
    expect(rootComposer().props.engineLabel).toContain('accepted-root-model');
    expect(childComposer().props.agentLabel).toBe('Frozen reviewer');
    expect(childComposer().props.engineLabel).toContain('accepted-child-model');
    expect(childComposer().props.agentPickerOptions ?? []).toEqual([]);
    expect(childComposer().props.onAgentPickerSelect).toBeUndefined();
    expect(screen.getTextContent()).toContain('accepted-root-model');
    expect(screen.getTextContent()).toContain('accepted-child-model');
    // A same-id root leaf is not authority for the child when its exact sidecar is absent.
    await screen.update(<WorkflowRunSteps {...props} materializedLeaves={snapshot.materializedLeaves.filter(leaf => leaf.sourceKey === '$root')} />);
    expect(childComposer().props.engineLabel).toBeUndefined();
});

it('uses a binding-only Team model for the editable step prompt', async () => {
    const harness = await loadHarness();
    const modelId = 'team-editor-model';
    const binding = {
        v: 1, slot: { kind: 'provider_model' }, teamId: 'team-a',
        resourceId: 'resource-a', expectedResourceRevision: 1, deliveryMode: 'brokered',
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId },
    } as const;
    const draft = buildDraft(harness, [{
        kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] },
        input: [], result: { kind: 'text' },
        execution: {
            modelSelection: null,
            teamCredentialBindings: [binding],
        },
    }]);
    const editor = buildListElement(harness, { draft, editingBlockId: 'analyze' });
    const screen = await renderScreen(editor);

    expect(screen.getTextContent()).toContain(modelId);
    expect(findComposer(screen, harness, 'analyze').props.modelMode).toBe(modelId);

    const nextModelId = 'another-team-editor-model';
    const next = harness.setWorkflowStepExecutionField(draft, 'analyze', 'teamCredentialBindings', [{
        ...binding, providerModelSelection: { ...binding.providerModelSelection, modelId: nextModelId },
    }]);
    await screen.update(React.cloneElement(editor, {
        draft: next,
        blocks: next.blocks,
        validation: harness.validateWorkflowEditorDraft(next),
    }));

    expect(screen.getTextContent()).toContain(nextModelId);
    expect(findComposer(screen, harness, 'analyze').props.modelMode).toBe(nextModelId);
});

it('shows the Team model selected by Run again in Run Steps history', async () => {
    const harness = await loadHarness();
    const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const modelId = 'team-replay-model';
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget } });
    const materialize = { definition, admission: { kind: 'user' as const },
        effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' as const }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' as const },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' as const }, authorization: { principal: { kind: 'host' as const } } } };
    const original = await materializeWorkflowAcceptedSnapshotV1(materialize);
    if (!original.ok) throw new Error(original.error.code);
    const replay = await materializeWorkflowAcceptedSnapshotV1({ ...materialize, replay: {
        snapshot: original.snapshot,
        agentOverride: { sourceKey: '$root', blockId: 'analyze', agentTarget, modelSelection: null,
            teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, teamId: 'team-a',
                resourceId: 'resource-a', expectedResourceRevision: 1, deliveryMode: 'brokered',
                providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId } }] },
    } });
    if (!replay.ok) throw new Error(replay.error.code);
    const screen = await renderScreen(<WorkflowRunSteps runId="replayed-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={replay.snapshot.authoredDefinition} materializedLeaves={replay.snapshot.materializedLeaves}
        invocations={[]} structure={new Map()} selectedInvocationId={null} onSelectInvocation={() => {}}
        occurrenceLabel={() => null} testIDPrefix="replayed-steps" />);
    expect(screen.getTextContent()).toContain(modelId);
    expect(screen.findByTestId('replayed-steps-step-analyze-prompt')!.findByType(harness.AgentInput).props.modelMode).toBe(modelId);
});

it('reads admitted engines for participant steps from the exact executed Session rather than an authoring choice', async () => {
    const harness = await loadHarness();
    const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { ActionSessionAddressV1Schema } = await import('@happier-dev/protocol/actions/sessionTargetV1');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { projectWorkflowInvocationStructure } = await import('../run/workflowInvocationStructure');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const participants = ['first-session', 'second-session'].map(sessionId => ({ kind: 'session' as const, session: { serverId: MACHINE_COMPOSER_SCOPE.serverId, sessionId } }));
    const definition = createWorkflowDefinitionFixture({ inputs: [{ name: 'participants', valueType: 'json', required: true }],
        blocks: [{ kind: 'loop', id: 'opinions', repetition: { kind: 'items', items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [{ kind: 'step', id: 'answer', document: { text: 'Answer independently', references: [], attachments: [] }, input: [], result: { kind: 'text' },
                execution: { participant: { kind: 'item', field: 'value' } } }] },
            { kind: 'step', id: 'continued', document: { text: 'Keep reviewing', references: [], attachments: [] }, input: [], result: { kind: 'text' },
                execution: { conversation: { kind: 'existing_session', sessionId: 'continuation', machineId: 'machine-1' } } }] });
    const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, resolveSessionTarget: async value => ({ address: ActionSessionAddressV1Schema.parse(value), machineId: 'machine-1' }) },
        context: { source: { kind: 'inline' }, inputs: { participants }, machineId: 'machine-1', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    if (!admitted.ok) throw new Error(`Participant fixture admission refused: ${JSON.stringify(admitted.error)}`);
    const invocation = createWorkflowInvocationIndexFixture({ id: 'second-answer', lifecycle: 'completed' });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: '0', logicalInvocationRecordId: invocation.id, blockKind: 'step',
        invocationPath: { blockId: 'answer', scope: [{ kind: 'iteration', blockId: 'opinions', index: 1 }] },
        execution: { kind: 'session', sessionId: 'second-session', localInputId: 'second-answer-input' } });
    const progressById = new Map([[invocation.id, progress]]);
    const structure = projectWorkflowInvocationStructure({ definition, invocations: [invocation], progressByInvocationId: progressById });
    const screen = await renderScreen(<WorkflowRunSteps runId="participant-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={admitted.snapshot.authoredDefinition} materializedLeaves={admitted.snapshot.materializedLeaves} inputs={admitted.snapshot.inputs}
        sessionDisplayLabelsById={new Map([['first-session', 'First reviewer'], ['second-session', 'Second reviewer']])}
        invocations={[invocation]} progressById={progressById} structure={structure} selectedInvocationId={invocation.id}
        onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="participant-steps" />);
    const composer = screen.findByTestId('participant-steps-step-answer-prompt')!.findByType(harness.AgentInput);
    expect(composer.props.agentLabel).toBe('Second reviewer');
    expect(composer.props.engineLabel).toBe('Second reviewer');
    expect(composer.props.agentPickerOptions ?? []).toEqual([]);
    expect(composer.props.onAgentPickerSelect).toBeUndefined();
    expect(composer.props.engineLabel).not.toContain('First reviewer');
    expect(screen.getTextContent()).toContain('Second reviewer');
    const continuedLeaf = admitted.snapshot.materializedLeaves.find(leaf => leaf.blockId === 'continued');
    expect(continuedLeaf?.selection.conversation?.kind).toBe('existing_session');
    expect(continuedLeaf?.selection.agentTarget).toBeUndefined();
    expect(continuedLeaf?.participant).toBeUndefined();
    const continuedInvocation = createWorkflowInvocationIndexFixture({ id: 'continued-invocation', lifecycle: 'completed' });
    const continuedProgress = WorkflowProgressEnvelopeV1Schema.parse({ ...progress, logicalInvocationRecordId: continuedInvocation.id,
        invocationPath: { blockId: 'continued', scope: [] },
        execution: { kind: 'session', sessionId: 'continuation', localInputId: 'continued-input' } });
    const continuedProgressById = new Map([[continuedInvocation.id, continuedProgress]]);
    await screen.update(<WorkflowRunSteps runId="participant-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={admitted.snapshot.authoredDefinition} materializedLeaves={admitted.snapshot.materializedLeaves}
        sessionDisplayLabelsById={new Map([['continuation', 'Release reviewer']])}
        invocations={[continuedInvocation]} progressById={continuedProgressById}
        structure={projectWorkflowInvocationStructure({ definition, invocations: [continuedInvocation], progressByInvocationId: continuedProgressById })}
        selectedInvocationId={continuedInvocation.id} onSelectInvocation={() => {}} occurrenceLabel={() => null} testIDPrefix="participant-steps" />);
    expect(screen.findByTestId('participant-steps-step-continued-prompt')!.findByType(harness.AgentInput).props.engineLabel).toBe('Release reviewer');
});

it('shows repeated completed steps as occurrences while an unvisited step is skipped', async () => {
    await loadHarness();
    const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { projectWorkflowInvocationStructure } = await import('../run/workflowInvocationStructure');
    const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
    const step = (id: string, text: string) => ({
        kind: 'step' as const, id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' as const },
    });
    const definition = createWorkflowDefinitionFixture({ blocks: [
        { kind: 'loop', id: 'repeat', repetition: { kind: 'items', items: { kind: 'input', name: 'items' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [step('completed', 'Check the item')] },
        step('unvisited', 'Unvisited step'),
    ], inputs: [{ name: 'items', valueType: 'json', required: true }] });
    const invocations = [0, 1].map(index => createWorkflowInvocationIndexFixture({ id: `check-${index}`, lifecycle: 'completed' }));
    const progressById = new Map(invocations.map((invocation, index) => [invocation.id, WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', attempt: '0', logicalInvocationRecordId: invocation.id, blockKind: 'step',
        invocationPath: { blockId: 'completed', scope: [{ kind: 'iteration', blockId: 'repeat', index }] },
        execution: { kind: 'session', sessionId: `session-${index}`, localInputId: `input-${index}` },
    })]));
    const structure = projectWorkflowInvocationStructure({ definition, invocations, progressByInvocationId: progressById });
    const screen = await renderScreen(<WorkflowRunSteps runId="repeat-run" machineId="machine-1" serverId={MACHINE_COMPOSER_SCOPE.serverId}
        definition={definition} invocations={invocations} progressById={progressById} structure={structure} selectedInvocationId={null}
        onSelectInvocation={() => {}} occurrenceLabel={() => null} notStartedLabel="Skipped" testIDPrefix="repeat-steps" />);
    expect(screen.findByTestId('repeat-steps-completed-select-occurrence')).toBeTruthy();
    expect(screen.findByTestId('repeat-steps-step-completed')).toBeTruthy();
    expect(screen.findByTestId('repeat-steps-step-unvisited')).toBeTruthy();
    const skipped = (blockId: string) => screen.findByTestId(`repeat-steps-step-${blockId}`)!
        .findAll(node => node.children.includes('Skipped'));
    expect(skipped('unvisited')).not.toHaveLength(0);
    expect(skipped('completed')).toHaveLength(0);
});

it('keeps an If row options control with the heading actions, so a wrapping sentence cannot orphan it', async () => {
    const harness = await loadHarness();
    const screen = await renderList(harness, {
        draft: buildDraft(harness, [{ kind: 'if', id: 'gate',
            when: { kind: 'exists', value: { kind: 'input', name: 'goal' } },
            then: [{ kind: 'step', id: 'go', document: { text: 'Go', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            otherwise: [] }]),
    });
    const actions = screen.findHostByTestId('workflow-editor-if-gate-label-heading-actions');
    expect(actions?.findAll((node) => node.props.testID === 'workflow-editor-if-gate-summary').length).toBeGreaterThan(0);
});

it('reads a compound condition as one compact sentence, and leaves an empty Otherwise out of a reading document', async () => {
    const harness = await loadHarness();
    const screen = await renderList(harness, {
        draft: buildDraft(harness, [{ kind: 'if', id: 'gate',
            when: { kind: 'any', conditions: [
                { kind: 'exists', value: { kind: 'input', name: 'goal' } },
                { kind: 'exists', value: { kind: 'input', name: 'budget' } },
            ] },
            then: [{ kind: 'step', id: 'go', document: { text: 'Go', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            otherwise: [] }]),
        presentation: { editable: false },
    });
    const summary = screen.findByTestId('workflow-editor-if-gate-sentence');
    // The heading line carries the compound's own words, not its arms run together.
    const textOf = (node: typeof summary): string => node === null || node === undefined ? ''
        : node.children.map((child) => typeof child === 'string' ? child : textOf(child)).join('');
    // Its first arm and how many more (lab E1 reads one line); every arm is in Step options.
    expect(textOf(summary).split('workflows.condition.exists').length - 1).toBe(1);
    expect(textOf(summary)).toContain('workflows.page.inspector.conditionMore:');
    expect(screen.findByTestId('workflow-editor-if-gate-summary-arms')).toBeNull();
    expect(screen.getTextContent()).not.toContain('workflows.editor.otherwise');
});

it('reads a named If\u2019s condition whole where its branch starts, and keeps an ordinary lane name to one line', async () => {
    const harness = await loadHarness();
    const screen = await renderList(harness, {
        draft: buildDraft(harness, [
            { kind: 'if', id: 'gate', name: 'If the second opinion disagrees',
                when: { kind: 'exists', value: { kind: 'input', name: 'goal' } }, then: [],
                otherwise: [{ kind: 'step', id: 'go', document: { text: 'Go', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
        ]),
        presentation: { editable: false },
    });
    expect(screen.findHostByTestId('workflow-editor-if-gate-then-label')!.props.numberOfLines).toBeUndefined();
    expect(screen.findHostByTestId('workflow-editor-if-gate-otherwise-label')!.props.numberOfLines).toBe(1);
});

it('names a conditional container separately from its ordinal', async () => {
    const harness = await loadHarness();
    const screen = await renderList(harness, {
        draft: buildDraft(harness, [{ kind: 'if', id: 'condition',
            when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [], otherwise: [] }]),
        presentation: { editable: false },
    });
    expect(screen.findByTestId('workflow-editor-if-condition-label')?.props.accessibilityLabel)
        .toBe('workflows.editor.addIf');
});

it('duplicates a nested block with fresh identities and keeps its internal references inside the copy', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [{ kind: 'parallel', id: 'group', failurePolicy: 'fail_stop', branches: [
        { id: 'branch', blocks: [
            { kind: 'step', id: 'producer', document: { text: 'Produce', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'consumer', document: { text: 'Consume', references: [], attachments: [] },
                input: [{ kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: [] }],
                execution: { conversation: { kind: 'from_step', producer: { blockId: 'producer', scope: { kind: 'current' } } },
                    workspace: { kind: 'from_step', producer: { blockId: 'producer', scope: { kind: 'current' } } } }, result: { kind: 'text' } },
        ] },
    ] }]);
    const changed = vi.fn();
    const selected = vi.fn();
    const screen = await renderList(harness, { draft, onChange: changed, onSelect: selected });
    await chooseBlockAction(screen, 'workflow-editor-parallel-group-actions',
        'workflow-editor-parallel-group-actions-duplicate', () => expect(changed).toHaveBeenCalled());
    const next = changed.mock.calls.at(-1)?.[0] as typeof draft;
    expect(next.blocks).toHaveLength(2);
    expect(next.blocks[0]).toBe(draft.blocks[0]);
    const copy = next.blocks[1];
    if (copy?.kind !== 'parallel') throw new Error('Expected parallel copy');
    expect(copy.id).not.toBe('group');
    expect(copy.branches[0]?.id).not.toBe('branch');
    const [producer, consumer] = copy.branches[0]!.blocks;
    expect(producer?.id).not.toBe('producer');
    expect(consumer).toMatchObject({ input: [{ producer: { blockId: producer!.id } }],
        execution: { conversation: { kind: 'from_step', producer: { blockId: producer!.id } }, workspace: { kind: 'from_step', producer: { blockId: producer!.id } } } });
    expect(selected).toHaveBeenCalledWith(copy.id);
});

// Round 1116b step options A: the engine is the card header's Session chip, quiet while inherited and bordered once
// the step sets it; the foot holds only what the step changes, as bordered chips, then "…" for the rest.
it('reads a step’s engine and changes as its own chips, and opens the rest from "…"', async () => {
    const harness = await loadHarness();
    const base = buildDraft(harness, [
        { kind: 'step', id: 'engine', document: { text: 'Engine', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        { kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' }, pauseForReview: true },
    ]);
    const draft = harness.setWorkflowStepExecutionField(base, 'engine', 'agentTarget', AGENT_TARGET);
    const opened = vi.fn();
    const anchor = { measureInWindow: vi.fn() };
    const screen = await renderScreen(React.createElement(harness.WorkflowBlockListEditor, {
        draft,
        list: { kind: 'root' },
        blocks: draft.blocks,
        depth: 0,
        composerScope: MACHINE_COMPOSER_SCOPE,
        composerCustody: harness.createWorkflowAuthoringComposerCustody(draft.draftId),
        selectedBlockId: null,
        validation: harness.validateWorkflowEditorDraft(draft),
        onChange: () => {},
        onSelect: () => {},
        onCustomize: opened,
    }), { createNodeMock: node => node.props.collapsable === false ? anchor : null });

    const engineChip = (stepId: string) => screen.findHostByTestId(`workflow-editor-step-${stepId}-engine-agentTarget`);
    // Set for this step: the bordered chip says so; inherited: the quiet chip says nothing more.
    expect(engineChip('engine')?.props.accessibilityHint).toBe('workflows.page.changedForStep');
    expect(engineChip('review')?.props.accessibilityHint).toBeUndefined();
    // The composer no longer carries its own engine chip or Step options.
    const composer = findComposer(screen, harness, 'engine');
    expect(composer?.findAll((node) => node.props?.testID === 'workflow-editor-step-engine-customize')).toHaveLength(0);
    // Only the review step changes an option: one bordered chip at its foot; nothing reads "Workflow defaults".
    expect(screen.findHostByTestId('workflow-editor-step-review-changed-review')).not.toBeNull();
    expect(screen.findHostByTestId('workflow-editor-step-engine-changed-review')).toBeNull();
    expect(screen.getTextContent()).not.toContain('workflows.page.blocks.workflowDefaults');
    await screen.pressByTestIdAsync('workflow-editor-step-engine-customize');
    expect(opened).toHaveBeenCalledExactlyOnceWith('engine', { current: anchor });
    // At rest a text step's footer says nothing ("Returns text" is authoring machinery, DESIGN-5 M1).
    expect(screen.findHostByTestId('workflow-editor-step-engine-returns')).toBeNull();
    expect(screen.getTextContent()).not.toContain('workflows.input.label');
});

it('marks exactly the agent-returned block IDs, not the selected or neighbouring block', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness, [
        { kind: 'step', id: 'first', document: { text: 'First', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        { kind: 'step', id: 'second', document: { text: 'Second', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        { kind: 'step', id: 'third', document: { text: 'Third', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ]);
    const screen = await renderList(harness, { draft, selectedBlockId: 'first', highlightedBlockIds: ['second'] });
    const highlights = screen.root.findAll((node) => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('workflow-agent-change:'));
    expect(highlights.map((node) => node.props.testID)).toEqual(['workflow-agent-change:second']);
});

/**
 * A container's options are Step options content (04 §4.3, §5.2): the document
 * shows the container as a sentence, and its owner renders the option rows.
 */
async function renderContainerOptions(harness: Harness, options: Readonly<{
    draft: ReturnType<typeof buildDraft>;
    blockId: string;
    onChange?: (next: ReturnType<typeof buildDraft>) => void;
}>) {
    const block = harness.findWorkflowBlock(options.draft, options.blockId);
    if (block?.kind === 'loop') {
        return renderScreen(React.createElement(harness.WorkflowLoopOptions, {
            draft: options.draft, block, onChange: (next) => options.onChange?.(next as ReturnType<typeof buildDraft>), testIDPrefix: 'workflow-editor',
        }));
    }
    if (block?.kind === 'parallel') {
        return renderScreen(React.createElement(harness.WorkflowGroupOptions, {
            draft: options.draft, block, onChange: (next) => options.onChange?.(next as ReturnType<typeof buildDraft>), testIDPrefix: 'workflow-editor',
        }));
    }
    throw new Error(`No container options for ${options.blockId}`);
}

describe('workflow block list editor', () => {
    it('renders every authored step with a stable ordinal and its prompt', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'implement', document: { text: 'Implement', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const screen = await renderList(harness, { draft });

        expect(screen.findByTestId('workflow-editor-step-analyze')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-implement')).not.toBeNull();
        expect(findComposer(screen, harness, 'implement').props.value).toBe('Implement');
    });

    /**
     * The block list is an ordered list a screen reader can count: every block
     * is a real item carrying its position in the set, its prompt field is named
     * for the step it belongs to on the input itself, and the heading that
     * selects the block through focus on its editable name.
     */
    it('exposes ordered list items, a step-named prompt input and an editable heading', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'implement', document: { text: 'Implement', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const onSelect = vi.fn();
        const screen = await renderList(harness, { draft, onSelect });

        const items = screen.root.findAll((node) => (
            typeof node.type === 'string' && node.props.role === 'listitem'
        ));
        expect(items.map((item) => [item.props['aria-posinset'], item.props['aria-setsize']])).toEqual([
            [1, 2],
            [2, 2],
        ]);

        const implementContext = `workflows.a11y.stepContext:${JSON.stringify({ block: 'workflows.editor.addStep', position: 2, total: 2 })}`;
        expect(findComposer(screen, harness, 'implement').props.inputAccessibilityLabel)
            .toBe(implementContext);

        const heading = screen.findByTestId('workflow-editor-step-implement-label');
        expect(typeof heading?.props.onChangeText).toBe('function');
        expect(heading?.props.accessibilityLabel).toBe(implementContext);
        await act(async () => {
            heading?.props.onFocus();
        });
        expect(onSelect).toHaveBeenCalledWith('implement');
    });

    it('keeps portable references controlled by the workflow document and retires only deleted tokens', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{
            kind: 'step',
            id: 'analyze',
            document: {
                text: 'Review @src/a.ts and @src/b.ts',
                references: [
                    { kind: 'happier.file', ref: 'file:src/a.ts', token: '@src/a.ts' },
                    { kind: 'happier.file', ref: 'file:src/b.ts', token: '@src/b.ts' },
                ],
                attachments: [],
            },
            input: [],
            result: { kind: 'text' },
        }]);
        const changes: ReturnType<typeof buildDraft>[] = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });

        expect(screen.findHostByTestId('new-session-composer-input')?.props.references).toMatchObject([
            { ref: 'file:src/a.ts', token: '@src/a.ts' },
            { ref: 'file:src/b.ts', token: '@src/b.ts' },
        ]);
        // Deliver the actual input event: the native editor reports the text, the caret and the
        // inline references that survive the edit, which the real composer reconciles by token range.
        const text = 'Review @src/b.ts';
        const start = text.indexOf('@src/b.ts');
        await act(async () => {
            screen.findByTestId('new-session-composer-input')?.props.onComposerChange({ nativeEvent: {
                text, selection: { start: text.length, end: text.length }, eventCount: 1,
                references: [{ ref: 'file:src/b.ts', token: '@src/b.ts', start, end: start + '@src/b.ts'.length }],
            } });
        });

        const step = changes.at(-1)?.blocks[0];
        expect(step?.kind).toBe('step');
        if (step?.kind === 'step') {
            expect(step.document.text).toBe(text);
            expect(step.document.references).toEqual([
                { kind: 'happier.file', ref: 'file:src/b.ts', token: '@src/b.ts' },
            ]);
        }
    });

    it('renders the same document read-only with its note and per-step slots in fixed places', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'implement', document: { text: 'Implement', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: unknown[] = [];
        const screen = await renderList(harness, {
            draft,
            onChange: (next) => changes.push(next),
            presentation: {
                editable: false,
                note: React.createElement('Text', { testID: 'frozen-note' }, 'This run uses the version it started with.'),
                step: (blockId: string) => blockId === 'analyze' ? {
                    state: React.createElement('Text', { testID: 'slot-state' }, 'Completed'),
                    reviewedCard: React.createElement('View', { testID: 'slot-reviewed' }),
                    footer: React.createElement('Text', { testID: 'slot-footer' }, 'Open conversation'),
                } : null,
            },
        });

        // Nothing edits: no Add row or block menus. Step options stay readable.
        expect(screen.findHostByTestId('workflow-editor-add-root')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-step-analyze-actions')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-step-analyze-customize')).not.toBeNull();
        // The composer is the same one, rendered not editable.
        expect(screen.root.findAll((node) => (
            node.props?.editable === false && node.props?.custody !== undefined
        )).length).toBeGreaterThan(0);
        // The note sits above the first block; each slot sits in its block.
        const noteIndex = screen.getTextContent().indexOf('This run uses the version it started with.');
        expect(noteIndex).toBeGreaterThanOrEqual(0);
        expect(noteIndex).toBeLessThan(screen.getTextContent().indexOf('Completed'));
        const analyze = screen.findByTestId('workflow-editor-step-analyze');
        for (const slot of ['slot-state', 'slot-reviewed', 'slot-footer']) {
            expect(analyze?.findAll((node) => node.props?.testID === slot).length, slot).toBeGreaterThan(0);
        }
        // The footer fact ends the "Returns …" line (run-A_steps), not a row of its own.
        const returnsLine = screen.findHostByTestId('workflow-editor-step-analyze-footer');
        expect(returnsLine?.findAll((node) => node.props?.testID === 'slot-footer').length).toBeGreaterThan(0);
        const implement = screen.findByTestId('workflow-editor-step-implement');
        expect(implement?.findAll((node) => node.props?.testID === 'slot-state')).toHaveLength(0);
        expect(changes).toHaveLength(0);
    });

    it('offers the step kinds, then structure, and inserts an Action or a Wait for you as one change', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>),
            composerScope: { kind: 'machine', machineId: null, serverId: MACHINE_COMPOSER_SCOPE.serverId } });

        await chooseAdd(screen, 'workflow-editor-add-root', [
            'workflow-editor-add-root-action', 'workflow-editor-add-root-action:notifications.notify_me',
        ]);
        expect(changes.at(-1)?.blocks.at(-1)).toMatchObject({ kind: 'action', actionId: 'notifications.notify_me', input: {} });

        await chooseAdd(screen, 'workflow-editor-add-root', ['workflow-editor-add-root-wait']);
        expect(changes.at(-1)?.blocks.at(-1)).toMatchObject({ kind: 'wait' });
        expect(changes.at(-1)?.blocks.at(-1)).not.toHaveProperty('result');
    });

    it('renders every step kind the definition admits, with its fields, never as nothing', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Ship it' } } },
            { kind: 'workflow', id: 'review', workflowRef: 'builtin:review-and-converge', input: {} },
            { kind: 'wait', id: 'check', document: { text: 'Check the notes', references: [], attachments: [] }, result: { kind: 'text' } },
            { kind: 'action', id: 'unknown', actionId: 'acme.plugin.unknown_action', input: { target: { kind: 'literal', value: 'x' } } },
        ] as never);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        // The Action step is selected: its "more settings" disclosure belongs to the selected step (round 1116 S6).
        const screen = await renderList(harness, { draft, selectedBlockId: 'notify',
            composerScope: { kind: 'machine', machineId: null, serverId: MACHINE_COMPOSER_SCOPE.serverId },
            onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });

        // Action: one row per declared field, bound or not; options nobody set wait behind one
        // "more settings" control (lab round 1106 F1), never as nothing.
        // An unnamed typed card's heading carries its card's identity, mark included; a Wait's
        // heading is its number and name (lab .uwe-sh), its kind said by its own footer line.
        for (const id of ['action-notify', 'workflow-review']) {
            const mark = screen.findHostByTestId(`workflow-editor-${id}-label-kind-mark`);
            expect(mark, id).not.toBeNull();
            expect(mark?.props.accessibilityElementsHidden).toBe(true);
        }
        expect(screen.findHostByTestId('workflow-editor-wait-check-label-kind-mark')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-action-notify-field-message')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-action-notify-more-settings');
        for (const field of ['message', 'title', 'channels']) {
            expect(screen.findHostByTestId(`workflow-editor-action-notify-field-${field}`), field).not.toBeNull();
        }
        // An Action this client does not know keeps its block and its bound fields.
        expect(screen.findHostByTestId('workflow-editor-action-unknown')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-action-unknown-field-target')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.page.blocks.actionUnavailable');
        // A nested workflow names the child and lists its declared inputs.
        expect(screen.findHostByTestId('workflow-editor-workflow-review')).not.toBeNull();
        expect(screen.findAll((node) => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('workflow-editor-workflow-review-input-')).length).toBeGreaterThan(0);
        // A Wait for you is the same authoring composer, not a second editor.
        expect(findComposer(screen, harness, 'check').props.value).toBe('Check the notes');

        // Setting an unbound field binds it as a literal on that Action alone.
        await screen.pressByTestIdAsync('workflow-editor-action-notify-field-title-set');
        expect(changes.at(-1)?.blocks[0]).toMatchObject({
            kind: 'action',
            input: { message: { kind: 'literal', value: 'Ship it' }, title: { kind: 'literal', value: '' } },
        });
    });

    it('authors the native Session launch target as one structured Workflow operand', async () => {
        const harness = await loadHarness();
        const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const draft = buildDraft(harness, [
            { kind: 'action', id: 'spawn', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {} },
        ]);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const onChange = (next: ReturnType<typeof buildDraft>) => { changes.push(next); };
        const screen = await renderList(harness, { draft, selectedBlockId: 'spawn', onChange });
        const fieldId = 'workflow-editor-action-spawn-field-executionTarget';
        await screen.pressByTestIdAsync(`${fieldId}-set`);
        await screen.unmount();

        const executionTarget = { serverId: MACHINE_COMPOSER_SCOPE.serverId, machineId: 'machine-1' };
        for (const [key, value] of Object.entries(executionTarget)) {
            const bound = await renderList(harness, { draft: changes.at(-1)!, selectedBlockId: 'spawn', onChange });
            const editor = bound.findAllByTestId(`${fieldId}-literal:executionTarget.${key}`)
                .find(node => typeof node.props.onChangeText === 'function');
            await act(async () => { invokeTestInstanceHandler(editor, 'onChangeText', value, key); });
            await bound.unmount();
        }
        expect(changes.at(-1)?.blocks[0]).toMatchObject({
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            input: { executionTarget: { kind: 'literal', value: executionTarget } },
        });
    });

    /**
     * Plan 03's ordered roster replaces engineIds, retaining each participant's
     * per-selection input through the Action's canonical JSON field.
     */
    it('binds a review Action roster with independent engine and required-person selections', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'action', id: 'review', actionId: 'review.start', input: {} },
        ] as never);
        const asked: Array<string | undefined> = [];
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const inventoryOptions = harness.buildSessionActionFieldOptionsResolver({
            'review.engines.available': [{ value: 'claude', label: 'Claude Code' }, { value: 'acme-reviewer', label: 'Acme reviewer' }],
        });
        const screen = await renderList(harness, {
            draft,
            onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>),
            resolveActionFieldOptions: (field) => {
                asked.push(field.optionsSourceId);
                return inventoryOptions(field);
            },
        });

        await screen.pressByTestIdAsync('workflow-editor-action-review-field-reviewers-set');
        expect(changes.at(-1)?.blocks[0]).toMatchObject({ input: { reviewers: { kind: 'literal', value: '' } } });
        await screen.unmount();

        // The bound field is edited on its selected step (DESIGN-6 N5: values read as values at rest).
        const remainingInventoryOptions = harness.buildSessionActionFieldOptionsResolver({
            'review.engines.available': [{ value: 'acme-reviewer', label: 'Acme reviewer' }],
        });
        const bound = await renderList(harness, {
            draft: changes.at(-1)!,
            selectedBlockId: 'review',
            onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>),
            resolveActionFieldOptions: (field) => {
                asked.push(field.optionsSourceId);
                return remainingInventoryOptions(field);
            },
            createNodeMock: (node) => node.type === 'View' ? {
                measureInWindow(receive: (x: number, y: number, width: number, height: number) => void) {
                    receive(24, 40, 160, 32);
                },
            } : null,
        });
        // Authored JSON is a typed selection, not an inventory lookup for one engine.
        expect(asked).toEqual([]);
        const { ReviewStartInputFieldsSchema } = await import('@happier-dev/protocol/reviews/reviewStart');
        const roster = ReviewStartInputFieldsSchema.shape.reviewers.parse([
            { kind: 'engine', engineId: 'acme-reviewer', modelId: 'chosen-model' },
            { kind: 'person', principal: { kind: 'account', accountId: 'reviewer-account' }, required: true },
        ]);
        const editor = bound.findByTestId('workflow-editor-action-review-field-reviewers')!
            .find(node => typeof node.type === 'string' && typeof node.props.onChangeText === 'function');
        await act(async () => { await invokeTestInstanceHandler(editor, 'onChangeText', JSON.stringify(roster)); });
        expect(changes.at(-1)?.blocks[0]).toMatchObject({ input: { reviewers: { kind: 'literal', value: roster } } });
    });

    /**
     * 04 §4.3: the between-block inserter opens the same Add menu bound to its
     * exact position, so the new block lands in that gap, not at the end; it
     * is visible on touch only while a block in its list is selected.
     */
    it('inserts a block into the gap it was opened from', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'b', document: { text: 'B', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });
        // One inserter per gap, none after the last block (the end row adds there).
        expect(screen.findHostByTestId('workflow-editor-insert-after-a')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-insert-after-b')).toBeNull();
        const inserter = () => screen.findHostByTestId('workflow-editor-insert-after-a')!;
        const insetStyle = () => NativeStyleSheet.flatten(inserter().props.style({ pressed: false }));
        expect(insetStyle()?.opacity).toBe(0);
        await act(async () => { inserter().props.onHoverIn(); });
        expect(insetStyle()?.opacity ?? 1).toBeGreaterThan(0);
        await act(async () => { inserter().props.onHoverOut(); });
        expect(insetStyle()?.opacity).toBe(0);
        expect(inserter().props.role ?? inserter().props.accessibilityRole).toBe('button');
        // Keyboard modality is recorded at the document before the focused control's handler.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { inserter().props.onFocus({ target: { matches: () => true } }); });
        expect(insetStyle()?.opacity ?? 1).toBeGreaterThan(0);
        await act(async () => { inserter().props.onBlur(); });
        await flushHookEffects({ cycles: 2, frames: 1 });
        expect(insetStyle()?.opacity).toBe(0);

        await chooseAdd(screen, 'workflow-editor-insert-after-a', ['workflow-editor-insert-after-a-wait']);
        const ids = changes.at(-1)!.blocks.map((block) => block.kind);
        expect(ids).toEqual(['step', 'wait', 'step']);
        expect(changes.at(-1)!.blocks[2]?.id).toBe('b');
    });

    it('adds a block at the active scope and selects it without touching other scopes', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: unknown[] = [];
        const selections: (string | null)[] = [];
        const screen = await renderList(harness, {
            draft,
            onChange: (next) => changes.push(next),
            onSelect: (id) => selections.push(id),
        });

        await chooseAdd(screen, 'workflow-editor-add-root', ['workflow-editor-add-root-step']);

        expect(changes).toHaveLength(1);
        const next = changes[0] as ReturnType<typeof buildDraft>;
        expect(next.blocks.map((block) => block.id)).toEqual(['analyze', expect.any(String)]);
        expect(next.blocks[1]!.id).not.toBe('analyze');
        expect(selections).toEqual([next.blocks[1]!.id]);
        // "Analyze → Implement" without an output schema: the step added after
        // another step reads that step's result until the author says otherwise.
        expect(next.blocks[1]!.kind === 'step' ? next.blocks[1]!.input : null).toEqual([
            { kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] },
        ]);
    });

    it('supplies no input default when the previous block is not one unambiguous producer', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            {
                kind: 'parallel',
                id: 'fan-out',
                failurePolicy: 'fail_stop',
                branches: [
                    { id: 'branch-1', blocks: [] },
                    { id: 'branch-2', blocks: [] },
                ],
            },
        ]);
        const changes: unknown[] = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next) });

        await chooseAdd(screen, 'workflow-editor-add-root', ['workflow-editor-add-root-step']);

        const next = changes[0] as ReturnType<typeof buildDraft>;
        const added = next.blocks[1]!;
        expect(added.kind === 'step' ? added.input : null).toEqual([]);
    });

    it('reorders through Move up without changing any block id', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'b', document: { text: 'B', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: unknown[] = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next) });

        await chooseBlockAction(screen, 'workflow-editor-step-b-actions',
            'workflow-editor-step-b-actions-moveUp', () => expect(changes).toHaveLength(1));

        const next = changes[0] as ReturnType<typeof buildDraft>;
        expect(next.blocks.map((block) => block.id)).toEqual(['b', 'a']);
    });

    it('offers Move up only where it can make progress', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'b', document: { text: 'B', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const screen = await renderList(harness, { draft });

        await openBlockActionsMenu(screen, 'workflow-editor-step-a-actions', 'workflow-editor-step-a-actions-moveDown');
        expect(screen.findByTestId('workflow-editor-step-a-actions-moveUp')).toBeNull();
        expect(screen.findByTestId('workflow-editor-step-a-actions-moveDown')).not.toBeNull();
    });

    it('moves selection to a surviving control before removing a block', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'b', document: { text: 'B', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: unknown[] = [];
        const selections: (string | null)[] = [];
        const screen = await renderList(harness, {
            draft,
            onChange: (next) => changes.push(next),
            onSelect: (id) => selections.push(id),
        });

        await chooseBlockAction(screen, 'workflow-editor-step-a-actions',
            'workflow-editor-step-a-actions-remove', () => expect(changes).toHaveLength(1));

        expect(selections).toEqual(['b']);
        expect((changes[0] as ReturnType<typeof buildDraft>).blocks.map((block) => block.id)).toEqual(['b']);
    });

    it('edits a prompt through the controlled owner rather than local state', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const changes: unknown[] = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next) });

        await act(async () => { findComposer(screen, harness, 'a').props.onChangeText('Analyze the repository'); });
        const next = changes[0] as ReturnType<typeof buildDraft>;
        expect((next.blocks[0] as { document: { text: string } }).document.text).toBe('Analyze the repository');
    });

    it('shows a parallel group with its authored policy and says No workflow limit when concurrency is omitted', async () => {
        const harness = await loadHarness();
        const parallel = harness.createWorkflowBlock('parallel', new Set<string>());
        const draft = buildDraft(harness, [parallel]);
        const screen = await renderList(harness, { draft });

        expect(screen.findByTestId(`workflow-editor-parallel-${parallel.id}`)).not.toBeNull();
        // The document reads the group as one sentence that opens its options.
        expect(screen.getTextContent()).toContain('workflows.failurePolicy.failStop');
        expect(screen.findByTestId(`workflow-editor-parallel-${parallel.id}-failure-policy:fail_stop`)).toBeNull();
        await screen.unmount();

        const options = await renderContainerOptions(harness, { draft, blockId: parallel.id });
        expect(options.findByTestId(`workflow-editor-parallel-${parallel.id}-failure-policy:fail_stop`)).not.toBeNull();
        expect(options.findByTestId(`workflow-editor-parallel-${parallel.id}-max-concurrent-omitted`)).not.toBeNull();
    });

    it('renders each parallel branch as its own nested block list', async () => {
        const harness = await loadHarness();
        const parallel = harness.createWorkflowBlock('parallel', new Set<string>());
        if (parallel.kind !== 'parallel') throw new Error('unreachable');
        const draft = buildDraft(harness, [parallel]);
        const screen = await renderList(harness, { draft });

        for (const branch of parallel.branches) {
            for (const block of branch.blocks) {
                expect(screen.findByTestId(`workflow-editor-step-${block.id}`)).not.toBeNull();
            }
        }
        expect(screen.findAllHostsByTestId('workflow-editor-list-parallelBranch').length).toBe(parallel.branches.length);
    });

    it('adds an Otherwise from the If\'s own menu and draws no empty Otherwise lane (lab E1; DESIGN-5 N12)', async () => {
        const harness = await loadHarness();
        const conditional = harness.createWorkflowBlock('if', new Set<string>());
        if (conditional.kind !== 'if') throw new Error('unreachable');
        const draft = buildDraft(harness, [conditional]);
        const changes: ReturnType<typeof buildDraft>[] = [];
        const screen = await renderList(harness, {
            draft,
            onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>),
        });

        // No always-visible "+" for an empty Otherwise, so it can never stack on the gap's own inserter.
        expect(screen.findHostByTestId('workflow-editor-add-ifOtherwise')).toBeNull();
        expect(screen.findHostByTestId(`workflow-editor-if-${conditional.id}-otherwise-label`)).toBeNull();
        await chooseBlockAction(screen, `workflow-editor-if-${conditional.id}-actions`,
            `workflow-editor-if-${conditional.id}-actions-addOtherwise`, () => expect(changes).toHaveLength(1));

        const next = changes[0]!;
        expect(next.blocks[0]).toMatchObject({
            kind: 'if',
            otherwise: [{ kind: 'step', id: expect.any(String) }],
        });
    });

    it('reveals the parallel-items concurrency field only in parallel mode', async () => {
        const harness = await loadHarness();
        const loop = harness.createWorkflowBlock('loop', new Set<string>());
        const withItems = harness.updateWorkflowBlock(
            buildDraft(harness, [loop]),
            loop.id,
            (block) => (block.kind === 'loop'
                ? {
                    ...block,
                    repetition: {
                        kind: 'items',
                        items: { kind: 'literal', value: [] },
                        execution: 'sequential',
                        failurePolicy: 'fail_stop',
                    },
                }
                : block),
        );

        const sequential = await renderContainerOptions(harness, { draft: withItems, blockId: loop.id });
        expect(sequential.findByTestId(`workflow-editor-loop-${loop.id}-max-concurrent`)).toBeNull();
        await sequential.unmount();

        const asParallel = harness.updateWorkflowBlock(withItems, loop.id, (block) => (
            block.kind === 'loop' && block.repetition.kind === 'items'
                ? { ...block, repetition: { ...block.repetition, execution: 'parallel' } }
                : block
        ));
        const parallel = await renderContainerOptions(harness, { draft: asParallel, blockId: loop.id });
        expect(parallel.findByTestId(`workflow-editor-loop-${loop.id}-max-concurrent`)).not.toBeNull();
    });

    it('drops an inert concurrency value when the author returns items to sequential', async () => {
        const harness = await loadHarness();
        const loop = harness.createWorkflowBlock('loop', new Set<string>());
        const draft = harness.updateWorkflowBlock(
            buildDraft(harness, [loop]),
            loop.id,
            (block) => (block.kind === 'loop'
                ? {
                    ...block,
                    repetition: {
                        kind: 'items',
                        items: { kind: 'literal', value: [] },
                        execution: 'parallel',
                        failurePolicy: 'collect_outcomes',
                        maxConcurrent: 4,
                    },
                }
                : block),
        );
        const changes: unknown[] = [];
        const screen = await renderContainerOptions(harness, { draft, blockId: loop.id, onChange: (next) => changes.push(next) });

        await screen.pressByTestIdAsync(`workflow-editor-loop-${loop.id}-items:sequential`);
        const next = changes[0] as ReturnType<typeof buildDraft>;
        const repetition = (next.blocks[0] as { repetition: Record<string, unknown> }).repetition;
        expect(repetition.execution).toBe('sequential');
        expect(repetition).not.toHaveProperty('maxConcurrent');
        expect(repetition.failurePolicy).toBe('collect_outcomes');
    });

    it('assigns a globally unique evaluator step id when multiple loops switch to agent evaluation', async () => {
        const harness = await loadHarness();
        const firstLoop = harness.createWorkflowBlock('loop', new Set<string>());
        const takenAfterFirst = new Set(harness.walkWorkflowBlocks([firstLoop]).map((block) => block.id));
        const secondLoop = harness.createWorkflowBlock('loop', takenAfterFirst);
        if (firstLoop.kind !== 'loop' || secondLoop.kind !== 'loop') throw new Error('unreachable');

        const firstChanges: ReturnType<typeof buildDraft>[] = [];
        const initial = buildDraft(harness, [firstLoop, secondLoop]);
        const firstScreen = await renderContainerOptions(harness, {
            draft: initial,
            blockId: firstLoop.id,
            onChange: (next) => firstChanges.push(next),
        });
        await firstScreen.pressByTestIdAsync(`workflow-editor-loop-${firstLoop.id}-mode:evaluate`);
        await firstScreen.unmount();

        const afterFirst = firstChanges[0]!;
        const secondChanges: ReturnType<typeof buildDraft>[] = [];
        const secondScreen = await renderContainerOptions(harness, {
            draft: afterFirst,
            blockId: secondLoop.id,
            onChange: (next) => secondChanges.push(next),
        });
        await secondScreen.pressByTestIdAsync(`workflow-editor-loop-${secondLoop.id}-mode:evaluate`);

        const ids = harness.walkWorkflowBlocks(secondChanges[0]!.blocks).map((block) => block.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('shows a blocking validation issue on the exact step it belongs to', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'a', document: { text: 'A', references: [], attachments: [] }, input: [{ kind: 'result', producer: { blockId: 'ghost', scope: { kind: 'current' } }, path: [] }], result: { kind: 'text' } },
            { kind: 'step', id: 'b', document: { text: 'B', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const screen = await renderList(harness, { draft });

        expect(screen.findByTestId('workflow-editor-step-a-issue')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-b-issue')).toBeNull();
    });

    it('labels the per-block overflow trigger as more actions, not as Add', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const screen = await renderList(harness, { draft });

        const trigger = screen.findByTestId('workflow-editor-step-analyze-actions');
        // Announcing "Add a block to this workflow" on the overflow menu told
        // every screen-reader user the wrong thing about what pressing it does.
        expect(trigger?.props.accessibilityLabel).toBe('common.moreActions');
        expect(trigger?.props.accessibilityHint).toBe('workflows.editor.addStep');
    });

    it('reports a removal so the editor can offer an in-place Undo', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'implement', document: { text: 'Implement', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const removals: unknown[] = [];
        const element = React.createElement(harness.WorkflowBlockListEditor, {
            draft,
            list: { kind: 'root' },
            blocks: draft.blocks,
            depth: 0,
            composerScope: MACHINE_COMPOSER_SCOPE,
            composerCustody: harness.createWorkflowAuthoringComposerCustody(draft.draftId),
            selectedBlockId: null,
            validation: harness.validateWorkflowEditorDraft(draft),
            onChange: () => {},
            onSelect: () => {},
            onCustomize: () => {},
            onBlockRemoved: (removal: unknown) => removals.push(removal),
        } as never);
        const screen = await renderScreen(element);

        await chooseBlockAction(screen, 'workflow-editor-step-analyze-actions',
            'workflow-editor-step-analyze-actions-remove', () => expect(removals).toHaveLength(1));

        expect(removals).toEqual([{
            list: { kind: 'root' },
            index: 0,
            block: draft.blocks[0],
        }]);
    });

    it('restores a removed block at its original position through the draft owner', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'analyze', document: { text: 'Analyze', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'implement', document: { text: 'Implement', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ]);
        const removal = harness.removeWorkflowBlock(draft, 'analyze');
        expect(removal.removal).toEqual({ list: { kind: 'root' }, index: 0, block: draft.blocks[0] });

        const restored = harness.restoreWorkflowBlock(removal.draft, removal.removal!);
        expect(restored.blocks.map((block) => block.id)).toEqual(['analyze', 'implement']);
    });

    /**
     * An authored number is the exact text's meaning or nothing. "0", "1.5",
     * "1x" and "-2" are recorded as the unresolved values the canonical
     * validator rejects — never read as a limit of 1, as no limit, or dropped —
     * while the exact text stays on screen; clearing an optional field is the
     * precise "no workflow limit" omission.
     */
    it('records unresolved concurrency text for the validator instead of coercing or dropping it', async () => {
        const harness = await loadHarness();
        const parallel = harness.createWorkflowBlock('parallel', new Set<string>());
        if (parallel.kind !== 'parallel') throw new Error('unreachable');
        // Authored branch prompts, so the validator reaches the concurrency
        // field instead of stopping at the strict schema's empty-prompt parse.
        let draft = buildDraft(harness, [{
            ...parallel,
            maxConcurrent: 4,
            branches: parallel.branches.map((branch) => ({
                ...branch,
                blocks: branch.blocks.map((block) => (block.kind === 'step'
                    ? { ...block, document: { ...block.document, text: 'Review' } }
                    : block)),
            })),
        }]);
        // The group's options, over the same controlled draft owner.
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            const block = current.blocks[0];
            if (block?.kind !== 'parallel') throw new Error('unreachable');
            return React.createElement(harness.WorkflowGroupOptions, {
                draft: current,
                block,
                onChange: (next) => setCurrent(next as typeof current),
                testIDPrefix: 'workflow-editor',
            });
        }
        const screen = await renderScreen(React.createElement(Controlled));
        const fieldId = `workflow-editor-parallel-${parallel.id}-max-concurrent`;
        const readMax = () => (draft.blocks[0] as { maxConcurrent?: number }).maxConcurrent;

        for (const [text, expected] of [['0', 0], ['1.5', 1.5], ['-2', -2]] as const) {
            await act(async () => { screen.changeTextByTestId(fieldId, text); });
            expect(readMax(), text).toBe(expected);
            expect(screen.findByTestId(fieldId)?.props.value, text).toBe(text);
            expect(screen.findByTestId(`${fieldId}-error`), text).not.toBeNull();
            expect(harness.validateWorkflowEditorDraft(draft).valid, text).toBe(false);
        }
        await act(async () => { screen.changeTextByTestId(fieldId, '1x'); });
        expect(Number.isNaN(readMax())).toBe(true);
        expect(screen.findByTestId(fieldId)?.props.value).toBe('1x');
        expect(screen.findByTestId(`${fieldId}-error`)?.props.accessibilityRole).toBe('alert');

        await act(async () => { screen.changeTextByTestId(fieldId, '3'); });
        expect(readMax()).toBe(3);
        expect(screen.findByTestId(`${fieldId}-error`)).toBeNull();

        await act(async () => { screen.changeTextByTestId(fieldId, ''); });
        expect(draft.blocks[0]).not.toHaveProperty('maxConcurrent');
        expect(screen.findByTestId(`${fieldId}-omitted`)).not.toBeNull();
        // The omission is said once, beside the field, never again as the empty field's placeholder.
        expect(screen.findByTestId(fieldId)?.props.placeholder).toBeUndefined();
        expect(harness.validateWorkflowEditorDraft(draft).valid).toBe(true);
    });

    it('keeps a cleared required round guard unresolved rather than silently keeping the old value', async () => {
        const harness = await loadHarness();
        const loop = harness.createWorkflowBlock('loop', new Set<string>());
        const draft = harness.updateWorkflowBlock(buildDraft(harness, [loop]), loop.id, (block) => (
            block.kind === 'loop'
                ? { ...block, repetition: { kind: 'until', maxIterations: 3, stopWhen: { kind: 'exists', value: { kind: 'literal', value: true } } } }
                : block
        ));
        const changes: ReturnType<typeof buildDraft>[] = [];
        const screen = await renderContainerOptions(harness, { draft, blockId: loop.id, onChange: (next) => changes.push(next) });

        await act(async () => { screen.changeTextByTestId(`workflow-editor-loop-${loop.id}-max-iterations`, ''); });
        const cleared = changes.at(-1)!.blocks[0] as { repetition: { maxIterations: number } };
        expect(Number.isNaN(cleared.repetition.maxIterations)).toBe(true);
        expect(harness.validateWorkflowEditorDraft(changes.at(-1)!).issues.map((issue) => issue.code))
            .toContain('invalid_repetition');
    });

    /**
     * Item and iteration facts are authorable by their canonical field, and are
     * offered only where the validator accepts them: the current item inside a
     * for-each loop, round facts inside any loop, neither at the root.
     */
    it('offers item and iteration reference fields only inside the loops that provide them', async () => {
        const harness = await loadHarness();
        const loop = harness.createWorkflowBlock('loop', new Set<string>());
        if (loop.kind !== 'loop') throw new Error('unreachable');
        const inside = loop.body[0]!.id;
        const itemsLoop = harness.updateWorkflowBlock(
            buildDraft(harness, [
                { kind: 'step', id: 'root-step', document: { text: 'Root', references: [], attachments: [] }, input: [{ kind: 'literal', value: '' }], result: { kind: 'text' } },
                loop,
            ]),
            loop.id,
            (block) => (block.kind === 'loop'
                ? { ...block, repetition: { kind: 'items', items: { kind: 'literal', value: ['a'] }, execution: 'sequential', failurePolicy: 'fail_stop' } }
                : block),
        );
        // The body prompt is authored so the validator reaches the reference
        // scope instead of stopping at the strict schema's empty-prompt parse.
        const withInput = harness.updateWorkflowBlock(itemsLoop, inside, (block) => (
            block.kind === 'step'
                ? {
                    ...block,
                    document: { ...block.document, text: 'Inspect the current item' },
                    input: [{ kind: 'literal', value: '' }],
                }
                : block
        ));
        const changes: ReturnType<typeof buildDraft>[] = [];
        // A step's binding editors show while it is selected (DESIGN-13).
        const rootScreen = await renderList(harness, { draft: withInput, selectedBlockId: 'root-step' });
        const screen = await renderList(harness, { draft: withInput, selectedBlockId: inside, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });

        // The picker offers exactly the values valid where the step sits.
        const fieldSelect = (root: typeof screen, testID: string) => {
            const select = root.findAll((node) => node.props?.testID === testID && typeof node.props?.onSelect === 'function')[0];
            if (select === undefined) throw new Error(`No field select ${testID}`);
            return select as unknown as { props: { items: ReadonlyArray<{ id: string; category?: string }>; selectedId: string | null; onSelect: (id: string) => void } };
        };
        const picker = (root: typeof screen, stepId: string) => fieldSelect(root, `workflow-editor-step-${stepId}-input-0-value`);
        const categories = (root: typeof screen, stepId: string) => picker(root, stepId).props.items.map((item) => item.category);
        // The root step is outside every loop: no item or round facts.
        expect(categories(rootScreen, 'root-step')).not.toContain('workflows.condition.thisItem');
        expect(categories(rootScreen, 'root-step')).not.toContain('workflows.condition.thisRound');
        await rootScreen.unmount();
        // The body step of a for-each loop can author both.
        expect(categories(screen, inside)).toEqual(expect.arrayContaining(['workflows.condition.thisItem', 'workflows.condition.thisRound']));
        const itemValue = picker(screen, inside).props.items.find((item) => item.id === JSON.stringify({ kind: 'item', field: 'value' }))!;
        await act(async () => { picker(screen, inside).props.onSelect(itemValue.id); });
        const readInput = () => harness.findWorkflowBlock(changes.at(-1)!, inside) as { input: unknown[] };
        expect(readInput().input[0]).toEqual({ kind: 'item', field: 'value' });

        // Rerender with the authored reference to reach its field choices.
        await screen.unmount();
        const authored = harness.updateWorkflowBlock(withInput, inside, (block) => (
            block.kind === 'step' ? { ...block, input: [{ kind: 'iteration', field: 'index' }] } : block
        ));
        const fields = await renderList(harness, { draft: authored, selectedBlockId: inside, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });
        // Each round fact is one value in the same list.
        const roundField = picker(fields, inside);
        const rounds = roundField.props.items.filter((item) => item.category === 'workflows.condition.thisRound').map((item) => JSON.parse(item.id).field);
        expect(rounds).toEqual(['index', 'position', 'count', 'stopReason']);
        expect(roundField.props.selectedId).toBe(JSON.stringify({ kind: 'iteration', field: 'index' }));
        await act(async () => { roundField.props.onSelect(JSON.stringify({ kind: 'iteration', field: 'stopReason' })); });
        expect(readInput().input[0]).toEqual({ kind: 'iteration', field: 'stopReason' });
        expect(harness.validateWorkflowEditorDraft(changes.at(-1)!).valid).toBe(true);
    });

    it('keeps an out-of-scope item reference visible for repair while the validator names it', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'root-step', document: { text: 'Root', references: [], attachments: [] }, input: [{ kind: 'item', field: 'count' }], result: { kind: 'text' } },
        ]);
        // Selected, its editor shows the authored choice even where the validator rejects it.
        const screen = await renderList(harness, { draft, selectedBlockId: 'root-step' });
        const itemField = screen.findAll((node) => node.props?.testID === 'workflow-editor-step-root-step-input-0-value'
            && typeof node.props?.onSelect === 'function')[0] as unknown as { props: { selectedId: string | null } } | undefined;
        expect(itemField?.props.selectedId).toBe(JSON.stringify({ kind: 'item', field: 'count' }));
        // It isn't offered here, so the trigger is what keeps it readable for repair.
        expect(screen.findHostByTestId('workflow-editor-step-root-step-input-0-value-trigger')?.props.accessibilityLabel).toContain('workflows.input.itemField.count');
        await screen.unmount();
        // At rest it stays on the page as its token, with the validator's issue beside it.
        const resting = await renderList(harness, { draft });
        expect(resting.findHostByTestId('workflow-editor-step-root-step-input-0')).not.toBeNull();
        const validation = harness.validateWorkflowEditorDraft(draft);
        expect(validation.issues.map((issue) => issue.code), JSON.stringify(validation.issues))
            .toContain('invalid_reference_scope');
    });
});

/**
 * DESIGN-4 (lab `editor-E1`, `editor-S6`): the document's anatomy — the nested workflow as the
 * Action card, containers with their kind mark, lanes on the rail and their actions in `⋯`, one
 * Add per document, literals as words, hidden inserters under a precise pointer, and issues named.
 */
describe('document anatomy (DESIGN-4)', () => {
    const step = (id: string, text: string) => ({ kind: 'step' as const, id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });

    it('draws Run a workflow as the Action card: its child, Open, label/value rows and no raw value forms (B1)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'workflow', id: 'review', name: 'Review the release', workflowRef: 'builtin:review-and-converge',
            input: { focus: { kind: 'literal', value: 'Read the changelog' } } }] as never);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });

        const card = screen.findByTestId('workflow-editor-workflow-review-card');
        expect(card).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-workflow-review-card-title')?.props.children).toBe('workflows.builtins.reviewAndConverge.title');
        await screen.pressByTestIdAsync('workflow-editor-workflow-review-open');
        expect(routerMock.spies.push).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent('builtin:review-and-converge')));
        // An unset input is "+ Set" (or its default), never an empty literal editor with a source select.
        expect(screen.findByTestId('workflow-editor-workflow-review-input-reviewers-set')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-workflow-review-input-reviewers-input-0-value-trigger')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-workflow-review-input-then-input-0-value-trigger')).toBeNull();
        // A declared default reads as the value the child will use, named by the built-in's own label.
        const disposition = screen.findByTestId('workflow-editor-workflow-review-input-then');
        expect(JSON.stringify(disposition?.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children))).toContain('Report findings');
        // Pressing the default binds it, ready to edit.
        await screen.pressByTestIdAsync('workflow-editor-workflow-review-input-then-set');
        expect(changes.at(-1)?.blocks[0]).toMatchObject({ input: { then: { kind: 'literal', value: 'report' } } });
        await screen.unmount();

        // Reading, an optional input nobody set and without a default is left out.
        const reading = await renderList(harness, { draft, presentation: { editable: false } });
        expect(reading.findHostByTestId('workflow-editor-workflow-review-input-steps')).toBeNull();
        // A field nobody set reads as nothing, required or not: a read-only built-in never says "Not set".
        expect(reading.findHostByTestId('workflow-editor-workflow-review-input-reviewers')).toBeNull();
        expect(reading.findHostByTestId('workflow-editor-workflow-review-input-then')).not.toBeNull();
        // A set literal reads as the value itself, without quotes (DESIGN-6 N5).
        expect(reading.getTextContent()).toContain('Read the changelog');
        expect(reading.getTextContent()).not.toContain('“Read the changelog”');
    });

    it('saves nested literals by the saved child input types and keeps its references', async () => {
        const harness = await loadHarness();
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { createWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { bindWorkflowLeafInputsV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const { resolveWorkflowRunStartInputsV1 } = await import('@happier-dev/protocol/workflows/workflowStartPreparationV1');
        const { StrictJsonValueSchema } = await import('@happier-dev/protocol/json/strictJsonValue');
        const definitionId = '00000000-0000-4000-8000-000000000062';
        const child = createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'release', document: { text: 'Release rehearsal', references: [], attachments: [] } }],
            inputs: [
                { name: 'digits', valueType: 'string', required: true },
                { name: 'answer', valueType: 'string', required: true },
                { name: 'amount', valueType: 'number', required: true },
                { name: 'approved', valueType: 'boolean', required: true },
                { name: 'source', valueType: 'string', required: true },
            ],
        });
        await createWorkflowDefinition({ definitionId, definition: child,
            metadata: { title: 'Release rehearsal' }, context: { serverId: MACHINE_COMPOSER_SCOPE.serverId },
        });
        const source = { kind: 'input' as const, name: 'source', path: [] };
        let draft: ReturnType<typeof buildDraft> = { ...buildDraft(harness, [{
            kind: 'workflow', id: 'call', workflowRef: definitionId, input: { source },
        }]), inputs: [{ name: 'source', valueType: 'string' as const, required: true }] };
        const options = () => ({ draft, selectedBlockId: 'call', onChange: (next: typeof draft) => { draft = next; } });
        const screen = await renderList(harness, options());
        const field = (name: string) => `workflow-editor-workflow-call-input-${name}`;
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`${field('digits')}-set`)).not.toBeNull());
        for (const [name, text] of [['digits', '123'], ['answer', 'true'], ['amount', '123'], ['approved', 'true']]) {
            await screen.pressByTestIdAsync(`${field(name)}-set`);
            await screen.update(buildListElement(harness, options()));
            await act(async () => screen.changeTextByTestId(`${field(name)}-input-0-literal`, text));
            await screen.update(buildListElement(harness, options()));
        }
        const validation = harness.validateWorkflowEditorDraft(draft);
        expect(validation.issues).toEqual([]);
        const parentId = '00000000-0000-4000-8000-000000000064';
        await createWorkflowDefinition({ definitionId: parentId, definition: validation.normalizedDefinition,
            metadata: { title: draft.name }, context: { serverId: MACHINE_COMPOSER_SCOPE.serverId } });
        const { definition: parent } = await getWorkflowDefinition({ definitionId: parentId });
        const nested = parent.blocks[0];
        if (nested?.kind !== 'workflow') throw new Error('Expected the normalized nested Workflow');
        expect(nested.input).toEqual({
            digits: { kind: 'literal', value: '123' }, answer: { kind: 'literal', value: 'true' },
            amount: { kind: 'literal', value: 123 }, approved: { kind: 'literal', value: true }, source,
        });
        const [bound] = bindWorkflowLeafInputsV1(parent, nested, { inputs: { source: 'from the parent' } }, 'run');
        const childInputs = Object.fromEntries(Object.entries(bound!).map(([name, value]) => [name, StrictJsonValueSchema.parse(value)]));
        expect(resolveWorkflowRunStartInputsV1(child, childInputs)).toEqual({
            digits: '123', answer: 'true', amount: 123, approved: true, source: 'from the parent',
        });
    });

    it('marks every container kind and keeps lane actions in the lane menu, never a destructive word at rest (M1)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'parallel', id: 'panel', name: 'Review in parallel', failurePolicy: 'fail_stop', branches: [
                { id: 'one', blocks: [step('a', 'Review correctness')] },
                { id: 'two', blocks: [step('b', 'Review tests')] },
            ] },
            { kind: 'loop', id: 'repair', name: 'Repair until it passes', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [step('c', 'Fix')] },
            { kind: 'if', id: 'bug', name: 'If this is a bug', when: { kind: 'exists', value: { kind: 'item', field: 'value' } }, then: [step('d', 'Fix the bug')], otherwise: [] },
        ] as never);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });

        for (const id of ['parallel-panel', 'loop-repair', 'if-bug']) {
            expect(screen.findHostByTestId(`workflow-editor-${id}-label-kind-mark`), id).not.toBeNull();
        }
        // Lanes are named on the rail; Remove is in each lane's menu, not a word at rest.
        expect(screen.findHostByTestId('workflow-editor-parallel-panel-branch-one-label')?.props.placeholder).toBe('workflows.page.inspector.lane:{"position":1}');
        expect(screen.findByTestId('workflow-editor-parallel-panel-branch-one-remove')).toBeNull();
        await chooseBlockAction(screen, 'workflow-editor-parallel-panel-branch-one-actions',
            'workflow-editor-parallel-panel-branch-one-actions-remove', () => expect(changes).toHaveLength(1));
        expect(changes.at(-1)?.blocks[0]).toMatchObject({ branches: [{ id: 'two' }] });
        // Add a lane lives in the group's own menu.
        expect(screen.findByTestId('workflow-editor-parallel-panel-add-branch')).toBeNull();
        await chooseBlockAction(screen, 'workflow-editor-parallel-panel-actions',
            'workflow-editor-parallel-panel-actions-addBranch', () => expect(changes).toHaveLength(2));
        const grown = changes.at(-1)?.blocks[0];
        expect(grown?.kind === 'parallel' ? grown.branches : []).toHaveLength(3);
        // A literal reads as the value itself: "Repeat 2 times", no reference token.
        const sentence = screen.findByTestId('workflow-editor-loop-repair-sentence');
        const tokens = sentence?.findAll((node) => typeof node.props?.children === 'string' && node.props.children.startsWith('↵')) ?? [];
        expect(tokens).toHaveLength(0);
        // The If reads its condition with its reference as a token.
        expect(screen.findByTestId('workflow-editor-if-bug-sentence')?.findAll((node) => typeof node.props?.children === 'string'
            && node.props.children.startsWith('↵')).length).toBeGreaterThan(0);
    });

    it('ends a nested list in its gap inserter, not a second bordered Add, and keeps an empty lane addable (M1)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'loop', id: 'repair', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [step('c', 'Fix')] },
            step('after', 'Report'),
        ] as never);
        const screen = await renderList(harness, { draft });
        const loopEnd = screen.findHostByTestId('workflow-editor-add-loopBody');
        expect(loopEnd).not.toBeNull();
        // The loop body's last gap is the hidden inserter; only the root keeps its "+ Add" row.
        expect(NativeStyleSheet.flatten(loopEnd!.props.style({ pressed: false }))?.opacity).toBe(0);
        // One "+ Add" in the whole document: the root's.
        expect(screen.root.findAll((node) => (node.type as unknown) === 'Text' && node.children.includes('workflows.editor.add'))).toHaveLength(1);
    });

    it.each(['loopBody', 'groupBody', 'parallelBranch', 'ifThen'] as const)(
        'replaces a deleted last step in the required %s lane', async (kind) => {
            const harness = await loadHarness();
            const only = step('only', 'The only step');
            const groups = {
                loopBody: { kind: 'loop', id: 'container', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [only] },
                groupBody: { kind: 'group', id: 'container', body: [only] },
                parallelBranch: { kind: 'parallel', id: 'container', failurePolicy: 'fail_stop', branches: [
                    { id: 'edited', blocks: [only] }, { id: 'other', blocks: [step('other-step', 'Another lane')] },
                ] },
                ifThen: { kind: 'if', id: 'container', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [only], otherwise: [] },
            } satisfies Record<typeof kind, NonNullable<Parameters<typeof buildDraft>[1]>[number]>;
            const lists = {
                loopBody: { kind: 'loopBody', loopId: 'container' },
                groupBody: { kind: 'groupBody', groupId: 'container' },
                parallelBranch: { kind: 'parallelBranch', parallelId: 'container', branchId: 'edited' },
                ifThen: { kind: 'ifThen', ifId: 'container' },
            } as const;
            let draft = buildDraft(harness, [groups[kind]]);
            const options = () => ({ draft, onChange: (next: typeof draft) => { draft = next; } });
            const screen = await renderList(harness, options());
            await chooseBlockAction(screen, 'workflow-editor-step-only-actions', 'workflow-editor-step-only-actions-remove',
                () => expect(harness.getWorkflowBlockList(draft, lists[kind])).toEqual([]));
            await screen.update(buildListElement(harness, options()));
            const add = `workflow-editor-add-${kind}`;
            const lane = screen.findAllHostsByTestId(`workflow-editor-list-${kind}`)
                .find(node => node.findAll(child => child.props.testID === 'workflow-editor-step-other-step-actions').length === 0);
            const trigger = lane?.findAll(node => node.props.testID === add && typeof node.props.onPress === 'function').at(-1);
            const { pressTestInstanceAsync } = await import('@/dev/testkit');
            await pressTestInstanceAsync(trigger, add);
            await screen.pressByTestIdAsync(`selection-list:add-root:option:${add}-wait`);
            const replacement = harness.getWorkflowBlockList(draft, lists[kind]);
            expect(replacement).toEqual([expect.objectContaining({ kind: 'wait' })]);
            const blockId = replacement![0]!.id;
            await screen.update(buildListElement(harness, options()));
            await act(async () => findComposer(screen, harness, blockId).props.onChangeText('Ready for the release?'));
            const validation = harness.validateWorkflowEditorDraft(draft);
            expect(validation.issues).toEqual([]);
            const { createWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
            const definitionId = '00000000-0000-4000-8000-000000000063';
            await createWorkflowDefinition({ definitionId, definition: validation.normalizedDefinition,
                metadata: { title: draft.name }, context: { serverId: MACHINE_COMPOSER_SCOPE.serverId } });
            const saved = await getWorkflowDefinition({ definitionId });
            expect(harness.getWorkflowBlockList(saved.definition, lists[kind])).toEqual([
                expect.objectContaining({ kind: 'wait', document: expect.objectContaining({ text: 'Ready for the release?' }) }),
            ]);
        },
    );

    it('keeps inserters hidden while a block is selected under a precise pointer (P2)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [step('a', 'A'), step('b', 'B')]);
        const screen = await renderList(harness, { draft, selectedBlockId: 'a' });
        const inserter = screen.findHostByTestId('workflow-editor-insert-after-a')!;
        expect(NativeStyleSheet.flatten(inserter.props.style({ pressed: false }))?.opacity).toBe(0);
        // The selected block says so on its ordinal instead.
        expect(NativeStyleSheet.flatten(screen.findHostByTestId('workflow-editor-step-a-label-ordinal')?.props.style)?.backgroundColor)
            .not.toBe(NativeStyleSheet.flatten(screen.findHostByTestId('workflow-editor-step-b-label-ordinal')?.props.style)?.backgroundColor);
    });

    it('gives a Wait for you the dictation composer and names what its empty prompt needs (P1, P3)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'wait', id: 'check', name: 'Check the notes', document: { text: '', references: [], attachments: [] }, result: { kind: 'text' } }] as never);
        const screen = await renderList(harness, { draft });
        expect(findComposer(screen, harness, 'check').props.voiceAffordance).toBe('dictation');
        // A Wait for you is a question to the person, so its empty prompt says so (DESIGN-5 P3).
        expect(screen.findByTestId('workflow-editor-wait-check-issue')?.props.children).toBe('workflows.issue.emptyWaitPrompt');
    });

    it('reads machine conditions as sentences: the first round and a run of the same verdict (M4)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'loop', id: 'turns', name: 'Keep going', body: [
            { ...step('continue', 'Keep going'), onlyWhen: { kind: 'compare', operator: 'gt', left: { kind: 'iteration', field: 'index' }, right: { kind: 'literal', value: 0 } } },
            step('check', 'Check'),
        ], repetition: { kind: 'until', maxIterations: 3, stopWhen: { kind: 'compare', operator: 'gte',
            left: { kind: 'loop_trailing_count', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'], equals: 'no_progress' },
            right: { kind: 'literal', value: 3 } } } }] as never);
        const screen = await renderList(harness, { draft, presentation: { editable: false } });
        const text = screen.getTextContent();
        expect(text).toContain('workflows.condition.notFirstRound');
        expect(text).not.toContain('workflows.input.iterationField.index');
        expect(text).toContain('workflows.condition.trailingCountAtLeast');
        // A verdict is a word in the sentence, not a quoted string (DESIGN-7 M4).
        expect(text).toContain('no progress');
        expect(text).not.toContain('“no progress”');
    });

    it('reads how a loop ended, and a result field as its step and field, never as wire paths (M4)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'loop', id: 'rounds', name: 'Review until it converges', body: [step('check', 'Check')],
                repetition: { kind: 'until', maxIterations: 3, stopWhen: { kind: 'compare', operator: 'eq',
                    left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] }, right: { kind: 'literal', value: 'converged' } } } },
            { kind: 'if', id: 'exhausted', name: 'If the review did not converge', when: { kind: 'compare', operator: 'eq',
                left: { kind: 'result', producer: { blockId: 'rounds', scope: { kind: 'current' } }, path: ['outcome', 'kind'] }, right: { kind: 'literal', value: 'exhausted' } },
                then: [step('tell', 'Tell me')], otherwise: [] },
            { kind: 'if', id: 'met', name: 'If the goal is met', when: { kind: 'compare', operator: 'eq',
                left: { kind: 'result', producer: { blockId: 'rounds', scope: { kind: 'current' } }, path: ['outcome'] }, right: { kind: 'literal', value: { kind: 'stop_condition', arm: 0 } } },
                then: [step('done', 'Done')], otherwise: [] },
        ] as never);
        const screen = await renderList(harness, { draft, presentation: { editable: false } });
        const text = screen.getTextContent();
        expect(text).toContain('workflows.condition.loopRanOutOfRounds');
        // The loop's one stop condition reads as itself (DESIGN-5 M4).
        expect(text).toContain('workflows.condition.loopStoppedBecause');
        expect(text).not.toContain('Outcome · Kind');
        // "Check · Verdict is converged", not "Check result · Verdict is “converged”" (DESIGN-7 M4).
        expect(screen.findByTestId('workflow-editor-loop-rounds-sentence')?.findAll((node) => typeof node.props?.children === 'string'
            && node.props.children.includes('workflows.input.previousResult')).length).toBe(0);
        expect(text).toContain('converged');
        expect(text).not.toContain('“converged”');
    });

    it('ends a loop\'s lane with its stop rule and round limit; the heading stays the name (lab round 1106 F1)', async () => {
        const harness = await loadHarness();
        const stopWhen = { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] },
            right: { kind: 'literal', value: 'converged' } };
        const until = (id: string, name: string | undefined, maxIterations: unknown) => ({ kind: 'loop', id, ...(name ? { name } : {}), body: [step(`${id}-check`, 'Check')],
            repetition: { kind: 'until', maxIterations, stopWhen } });
        const anyOf = { kind: 'any', conditions: [stopWhen, { kind: 'compare', operator: 'eq',
            left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] }, right: { kind: 'literal', value: 'stuck' } }] };
        const draft = {
            ...buildDraft(harness, [
                until('rounds', 'Review until it converges', 5),
                until('byInput', 'Review by input', { kind: 'input', name: 'rounds' }),
                until('anonymous', undefined, 5),
                { ...until('compound', 'Keep going', 4), repetition: { kind: 'until', maxIterations: 4, stopWhen: anyOf } },
            ] as never),
            inputs: [{ name: 'rounds', valueType: 'number', required: false, default: 4 }],
        } as never;
        const screen = await renderList(harness, { draft });
        type TextNode = string | { children: readonly TextNode[] };
        const read = (node: TextNode): string => typeof node === 'string' ? node : node.children.map(read).join('');
        const textOf = (testID: string) => { const host = screen.findHostByTestId(testID); return host ? read(host as never) : ''; };

        expect(screen.findHostByTestId('workflow-editor-loop-rounds-label-meta')).toBeNull();
        // One sentence where the round ends (owner 2026-11-15): "Repeats until …. At most 5 rounds."
        expect(textOf('workflow-editor-loop-rounds-turn')).toContain('workflows.loop.repeatsUntil');
        expect(textOf('workflow-editor-loop-rounds-turn')).toContain('workflows.loop.atMostRounds:{"count":5}');
        expect(textOf('workflow-editor-loop-rounds-turn')).not.toContain(' · ');
        // A round limit an input supplies reads as that input's default number.
        expect(textOf('workflow-editor-loop-byInput-turn')).toContain('workflows.loop.atMostRounds:{"count":4}');
        // Every arm of a compound stop rule is in the sentence, never "+1 more".
        expect(textOf('workflow-editor-loop-compound-turn')).toContain('workflows.condition.listOr');
        expect(textOf('workflow-editor-loop-compound-turn')).toContain('stuck');
        expect(textOf('workflow-editor-loop-compound-turn')).not.toContain('workflows.page.inspector.conditionMore');
        expect(screen.getTextContent()).toContain('workflows.loop.eachRound');
        // An unnamed loop's heading is its kind, so the rule still reads once: at the end of the lane.
        expect(textOf('workflow-editor-loop-anonymous-label-meta')).not.toContain('workflows.page.inspector.repeatUntil');
        expect(textOf('workflow-editor-loop-anonymous-turn')).toContain('workflows.loop.repeatsUntil');
    });

    it('keeps a container name whole on a narrow line: sized to its words, meta after it, the consequence wrapping beneath (DESIGN-5 N1)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'parallel', id: 'panel', name: 'Changelog and tests', failurePolicy: 'fail_stop',
            branches: [{ id: 'one', blocks: [step('a', 'A')] }, { id: 'two', blocks: [step('b', 'B')] }] }] as never);
        const screen = await renderList(harness, { draft });
        const input = () => screen.findHostByTestId('workflow-editor-parallel-panel-label')!;
        // The name is never a zero-basis flex child that the meta and policy can squeeze to a letter column.
        expect(NativeStyleSheet.flatten(input().props.style)?.flex).toBeUndefined();
        await act(async () => {
            screen.findHostByTestId('workflow-editor-parallel-panel-label-measure')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 150, height: 20 } } });
        });
        expect(NativeStyleSheet.flatten(input().props.style)?.width).toBeGreaterThanOrEqual(150);
        // The meta follows the name ("· 2 lanes"); the failure policy is the trailing select on the same wrapping line.
        expect(screen.findByTestId('workflow-editor-parallel-panel-label-meta')).not.toBeNull();
        let line = screen.findHostByTestId('workflow-editor-parallel-panel-summary')?.parent ?? null;
        while (line !== null && line.findAll((node) => node.props?.testID === 'workflow-editor-parallel-panel-label-meta').length === 0) line = line.parent;
        expect(NativeStyleSheet.flatten(line?.props.style)?.flexWrap).toBe('wrap');
    });

    it('names a lane in place, captions it with its name, and opens its menu from a caret beside it (07 lanes; DESIGN-5 N10)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'parallel', id: 'panel', name: 'Release', failurePolicy: 'fail_stop',
            branches: [{ id: 'one', name: 'Changelog', blocks: [step('a', 'A')] }, { id: 'two', blocks: [step('b', 'B')] }] }] as never);
        const changes: Array<ReturnType<typeof buildDraft>> = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });
        const lane = screen.findHostByTestId('workflow-editor-parallel-panel-branch-one-label')!;
        expect(lane.props.value).toBe('Changelog');
        expect(screen.findHostByTestId('workflow-editor-parallel-panel-branch-two-label')?.props.placeholder).toBe('workflows.page.inspector.lane:{"position":2}');
        await act(async () => { lane.props.onFocus(); lane.props.onChangeText('Issues'); });
        expect(changes.at(-1)?.blocks[0]).toMatchObject({ branches: [{ id: 'one', name: 'Issues' }, { id: 'two' }] });
        expect(screen.findAll((node) => node.props?.testID === 'workflow-editor-parallel-panel-branch-one-actions' && node.props?.iconName !== undefined)[0]?.props.iconName).toBe('caret-down');
        await screen.unmount();
        const reading = await renderList(harness, { draft, presentation: { editable: false } });
        expect(reading.findByTestId('workflow-editor-parallel-panel-branch-one-label')?.props.children).toBe('Changelog');
    });

    it('reads an Agent step at rest in the editor\'s one card: what runs it, its prompt, its kind and options (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [step('first', 'Find the cause'), step('second', 'Fix it')] as never);
        const screen = await renderList(harness, { draft, editingBlockId: 'first' });
        // The resting step is the open card's anatomy (owner 2026-11-17, WF-REDESIGN-1116): its engine chip in the
        // header, its prompt, and its Session chips at the foot, read-only until the step opens.
        const card = screen.findByTestId('workflow-editor-step-second-card');
        expect(card).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-second-engine-agentTarget')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-second-workspace')).not.toBeNull();
        expect(card?.findAll((node) => node.props?.testID === 'workflow-editor-step-second-summary-text').length).toBeGreaterThan(0);
        // No "Workflow defaults" words: the chips say it.
        expect(card?.findAll((node) => node.props?.testID === 'workflow-editor-step-second-summary-meta')).toHaveLength(0);
        // The prompt reads two lines at rest; the rest is one press away.
        expect(screen.findHostByTestId('workflow-editor-step-second-summary-text')?.props.numberOfLines).toBe(2);
        await screen.unmount();
        // Editing, the composer sits in the same card, and selection paints no grey plate behind it.
        const selected = await renderList(harness, { draft, selectedBlockId: 'first', editingBlockId: 'first' });
        expect(selected.findByTestId('workflow-editor-step-first-card')).not.toBeNull();
        expect(selected.findByTestId('workflow-editor-first-selected')).toBeNull();
    });

    it('shows readable inline labels in a resting prompt and keeps the following line', async () => {
        const harness = await loadHarness();
        const first = step('first', 'Find the cause');
        const second = step('second', 'Review');
        const draft = buildDraft(harness, [first, { ...second, document: {
            ...second.document,
            text: 'ECHO Prior result: [Check (JavaScript)](happier-ref:workflowInput:0)\nContinue.',
        } }]);
        const screen = await renderList(harness, { draft, editingBlockId: 'first' });
        expect(screen.findHostByTestId('workflow-editor-step-second-summary-text')?.props.children)
            .toBe('ECHO Prior result: Check (JavaScript)\nContinue.');
    });

    it('edits a text Action field as words with values inside, and Insert puts a value in them (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        const { WorkflowValuePicker } = await import('./WorkflowValuePicker');
        const draft = buildDraft(harness, [
            step('gather', 'Gather changes'),
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done:' } } },
        ] as never);
        let changed = draft;
        const screen = await renderList(harness, { draft, selectedBlockId: 'notify', onChange: (next) => { changed = next as typeof draft; } });
        // The field is typed into directly; no value-kind select stands before it.
        const field = screen.findAllByTestId('workflow-editor-action-notify-field-message-text')
            .find((node) => typeof node.props.onChangeText === 'function');
        expect(field?.props.value).toBe('Done:');
        await act(async () => { field!.props.onChangeText('Done: shipped'); });
        expect((changed.blocks[1] as { input: Record<string, unknown> }).input.message).toEqual({ kind: 'literal', value: 'Done: shipped' });
        // Insert opens the same value list; the chosen value lands inside the words as a token.
        const insert = screen.findAllByType(WorkflowValuePicker).find((node) => node.props.testID === 'workflow-editor-action-notify-field-message-insert-list');
        expect(insert).toBeDefined();
        const gatherResult = { kind: 'result', producer: { blockId: 'gather', scope: { kind: 'current' } }, path: [] };
        await act(async () => { insert!.props.onChange(gatherResult, {}); });
        const message = (changed.blocks[1] as { input: Record<string, { kind: string; document?: { text: string }; input?: unknown[] }> }).input.message;
        expect(message.kind).toBe('text');
        expect(message.document?.text.startsWith('Done:')).toBe(true);
        expect(message.input).toEqual([gatherResult]);
    });

    it('keeps a step\'s card free of Returns and Add lines, the same selected or at rest (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        const named = { ...step('gather', 'Gather'), result: { kind: 'json', schema: { type: 'object', properties: { issues: { type: 'array' }, summary: { type: 'string' } } } } };
        const draft = buildDraft(harness, [step('plain', 'Plain'), named] as never);
        for (const selectedBlockId of [null, 'plain']) {
            const screen = await renderList(harness, { draft, selectedBlockId });
            // No "Returns text · Add named results · Add input": Step options owns adding them.
            expect(screen.findHostByTestId('workflow-editor-step-plain-returns')).toBeNull();
            expect(screen.findHostByTestId('workflow-editor-step-plain-add-input')).toBeNull();
            expect(screen.findHostByTestId('workflow-editor-step-plain-add-named-results')).toBeNull();
            // Named results are Step options' Result row, not a line under the prompt.
            expect(screen.findHostByTestId('workflow-editor-step-gather-returns')).toBeNull();
            await screen.unmount();
        }
    });

    it('marks an unset required field with a quiet marker on its label line (DESIGN-5 N5)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {} }] as never);
        const screen = await renderList(harness, { draft });
        const marker = screen.findHostByTestId('workflow-editor-action-notify-field-message-required');
        expect(marker).not.toBeNull();
        // Same line as the label: the label column lays its words and the marker out as one row.
        let column = marker?.parent ?? null;
        while (column !== null && NativeStyleSheet.flatten(column.props.style)?.minWidth === undefined) column = column.parent;
        expect(NativeStyleSheet.flatten(column?.props.style)?.flexDirection).toBe('row');
    });

    it('opens an authored Goal revision comparison with its localized name', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [{
            kind: 'if', id: 'same-goal',
            when: { kind: 'compare', operator: 'eq', left: { kind: 'session_context_field', field: 'goal.currentRevision' },
                right: { kind: 'literal', value: 'revision-at-admission' } },
            then: [step('continue', 'Continue')], otherwise: [],
        }]);
        const screen = await renderList(harness, { draft });
        const text = screen.getTextContent();
        expect(text).toContain('workflows.input.goalRevision');
        expect(text).not.toContain('goal.currentRevision');
        expect(text).not.toContain('workflows.input.goalTokenBudget');
    });

    it('reads a guarded comparison and a stop condition as sentences, not their guards (DESIGN-5 M4)', async () => {
        const harness = await loadHarness();
        const used = { kind: 'session_context_field', field: 'usage.tokensUsed' };
        const budget = { kind: 'session_context_field', field: 'goal.tokenBudget' };
        const draft = buildDraft(harness, [
            { kind: 'loop', id: 'turns', name: 'Keep going', body: [step('check', 'Check')], repetition: { kind: 'until', maxIterations: 3,
                stopWhen: { kind: 'any', conditions: [
                    { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] }, right: { kind: 'literal', value: 'done' } },
                    { kind: 'all', conditions: [{ kind: 'exists', value: used }, { kind: 'exists', value: budget },
                        { kind: 'compare', operator: 'gte', left: used, right: budget }] },
                ] } } },
            { kind: 'if', id: 'met', name: 'If the goal is met', when: { kind: 'compare', operator: 'eq',
                left: { kind: 'result', producer: { blockId: 'turns', scope: { kind: 'current' } }, path: ['outcome'] }, right: { kind: 'literal', value: { kind: 'stop_condition', arm: 0 } } },
                then: [step('done', 'Done')], otherwise: [] },
        ] as never);
        const screen = await renderList(harness, { draft, presentation: { editable: false } });
        const text = screen.getTextContent();
        expect(text).not.toContain('workflows.condition.exists');
        expect(text).toContain('workflows.condition.loopStoppedBecause');
        expect(text).not.toContain('workflows.condition.loopEnded');
    });

    it('never says an unnamed block\'s kind twice: the kind in ink, a sentence as the title, a card naming itself (DESIGN-6 N19)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'parallel', id: 'panel', failurePolicy: 'fail_stop', branches: [{ id: 'one', blocks: [step('a', 'A')] }] },
            { kind: 'loop', id: 'again', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [step('b', 'B')] },
            step('c', 'C'),
        ] as never);
        const screen = await renderList(harness, { draft });
        // Side by side: the kind is the title, in ink, until it is named; an Agent step's is a quiet placeholder.
        const tone = (id: string) => screen.findHostByTestId(id)?.props.placeholderTextColor;
        expect(tone('workflow-editor-parallel-panel-label')).not.toBe(tone('workflow-editor-step-c-label'));
        // Repeat: the sentence is the title; the name field adds no second "Repeat".
        expect(screen.findHostByTestId('workflow-editor-loop-again-label')?.props.placeholder).toBe('');
        expect(screen.findHostByTestId('workflow-editor-loop-again-label-meta')?.children).not.toContain('· ');
    });

    it('lets an unnamed typed card\'s heading carry its identity once, never an empty row (DESIGN-7)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            step('c', 'C'),
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Ship it' } } },
            { kind: 'workflow', id: 'review', workflowRef: 'builtin:review-and-converge', input: {} },
            { kind: 'action', id: 'named', name: 'Announce it', actionId: 'notifications.notify_me', input: {} },
        ] as never);
        const screen = await renderList(harness, { draft });
        const placeholder = (id: string) => screen.findHostByTestId(`workflow-editor-${id}-label`)?.props.placeholder;
        const tone = (id: string) => screen.findHostByTestId(`workflow-editor-${id}-label`)?.props.placeholderTextColor;
        const sourceText = (id: string) => JSON.stringify(screen.findHostByTestId(`workflow-editor-${id}-label-source`)?.props.children ?? null);
        // Notify me: the heading reads the card's title in ink with its provenance; the card has no second header.
        const namedCardTitle = screen.findByTestId('workflow-editor-action-named-card-title')?.props.children;
        expect(typeof namedCardTitle).toBe('string');
        expect(placeholder('action-notify')).toBe(namedCardTitle);
        expect(tone('action-notify')).not.toBe(tone('step-c'));
        expect(sourceText('action-notify')).toContain('Happier');
        expect(screen.findByTestId('workflow-editor-action-notify-card-title')).toBeNull();
        // Run a workflow: the heading names the child, says "Built-in" and holds Open ›, once.
        expect(placeholder('workflow-review')).toBe('workflows.builtins.reviewAndConverge.title');
        expect(sourceText('workflow-review')).toContain('workflows.page.blocks.builtin');
        expect(screen.findByTestId('workflow-editor-workflow-review-card-title')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-workflow-review-open')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-workflow-review-card')?.findAll((node) => node.props?.testID === 'workflow-editor-workflow-review-open')).toHaveLength(0);
        // A default string reads as the value itself, never curly-quoted (DESIGN-7 M4).
        const focusText = JSON.stringify(screen.findByTestId('workflow-editor-workflow-review-input-focus')
            ?.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children));
        expect(focusText).toContain('Review the changes made in this session.');
        expect(focusText).not.toContain('“');
        // Named, the heading is the name and the card's own header names what runs (lab S6).
        expect(screen.findHostByTestId('workflow-editor-action-named-label')?.props.value).toBe('Announce it');
        expect(screen.findByTestId('workflow-editor-action-named-card-title')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-action-named-label-source')).toBeNull();
    });

    it('reads an Agent step\'s inputs as tokens until the step is selected, then edits them (DESIGN-13)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'step', id: 'gather', name: 'Gather changes', document: { text: 'List the changes', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'write', name: 'Write changelog', document: { text: 'Write the changelog', references: [], attachments: [] },
                input: [{ kind: 'result', producer: { blockId: 'gather', scope: { kind: 'current' } }, path: [] }], result: { kind: 'text' } },
        ] as never);
        const selections: (string | null)[] = [];
        const resting = await renderList(harness, { draft, onSelect: (id) => selections.push(id) });
        // At rest the step reads like the document it is: its input is a token on the footer line, no form controls.
        expect(resting.findHostByTestId('workflow-editor-step-write-input-0-value-trigger')).toBeNull();
        expect(resting.findHostByTestId('workflow-editor-step-write-input-0')).not.toBeNull();
        // Pressing the inputs selects the step, as pressing a typed card's value does.
        await resting.pressByTestIdAsync('workflow-editor-step-write-inputs-edit');
        expect(selections).toContain('write');
        await resting.unmount();
        const selected = await renderList(harness, { draft, selectedBlockId: 'write' });
        expect(selected.findHostByTestId('workflow-editor-step-write-input-0-value-trigger')).not.toBeNull();
        await selected.unmount();
    });

    it('edits only the values a prompt does not mention, and removing one keeps the prompt\'s token on its own value (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        const { WorkflowValueReferenceEditor } = await import('./WorkflowStepDataEditor');
        const draft = buildDraft(harness, [{ kind: 'step', id: 'write',
            document: { text: 'Write about @topic', references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@topic', label: '@topic' }], attachments: [] },
            input: [{ kind: 'literal', value: 'topic' }, { kind: 'literal', value: 'version' }], result: { kind: 'text' },
        }]);
        let changed = draft;
        const screen = await renderList(harness, { draft, selectedBlockId: 'write', onChange: next => { changed = next as typeof draft; } });
        // The mentioned value is its token in the prompt; only the trailing one has a row.
        const rows = screen.findAllByType(WorkflowValueReferenceEditor);
        expect(rows.map((row) => row.props.index)).toEqual([1]);
        await act(async () => { rows[0]!.props.onRemove!(); });
        expect(harness.validateWorkflowEditorDraft(changed).valid).toBe(true);
        expect(changed.blocks[0]).toMatchObject({ input: [{ kind: 'literal', value: 'topic' }],
            document: { references: [{ ref: 'workflowInput:0' }] } });
        await screen.unmount();
    });
    it('reads a typed card\'s set values as values until its step is selected, then edits them (DESIGN-6 N5)', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Ship it' }, title: { kind: 'literal', value: 'release_ready' } } },
        ] as never);
        const selections: (string | null)[] = [];
        const screen = await renderList(harness, { draft, onSelect: (id) => selections.push(id) });
        expect(screen.findHostByTestId('workflow-editor-action-notify-field-message-literal')).toBeNull();
        const value = screen.findHostByTestId('workflow-editor-action-notify-field-message-value');
        expect(value?.findAll((node) => node.props?.children === 'Ship it').length).toBeGreaterThan(0);
        // A literal reads as the value itself: no quotes, an identifier's underscores as spaces.
        expect(screen.findHostByTestId('workflow-editor-action-notify-field-title-value')
            ?.findAll((node) => node.props?.children === 'release ready').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('workflow-editor-action-notify-field-message-edit');
        expect(selections).toContain('notify');
        await screen.unmount();
        const selected = await renderList(harness, { draft, selectedBlockId: 'notify' });
        // Selected, a text field is its words, typed into directly (owner 2026-11-15).
        expect(selected.findHostByTestId('workflow-editor-action-notify-field-message-text')).not.toBeNull();
        await selected.unmount();
        // An empty value well says what goes in it, never a blank grey box (DESIGN-7 N5).
        const nested = buildDraft(harness, [{ kind: 'workflow', id: 'review', name: 'Review', workflowRef: 'builtin:review-and-converge',
            input: { reviewers: { kind: 'literal', value: '' }, focus: { kind: 'literal', value: '' } } }] as never);
        const editing = await renderList(harness, { draft: nested, selectedBlockId: 'review' });
        expect(editing.findHostByTestId('workflow-editor-workflow-review-input-focus-input-0-literal')?.props.placeholder)
            .toBe('workflows.condition.literalPlaceholder');
        await editing.unmount();
        // At rest a blank required value reads as unset and keeps its "Required" marker (DESIGN-7 N24).
        const resting = await renderList(harness, { draft: nested });
        expect(resting.findHostByTestId('workflow-editor-workflow-review-input-reviewers-required')).not.toBeNull();
        expect(resting.findHostByTestId('workflow-editor-workflow-review-input-reviewers-value')
            ?.findAll((node) => node.props?.children === 'workflows.page.blocks.notSet').length).toBeGreaterThan(0);
    });

    it('marks an offending card row and says a root Wait pauses the workflow (DESIGN-6 P3)', async () => {
        const harness = await loadHarness();
        const named = { ...step('judge', 'Judge'), result: { kind: 'json', schema: { type: 'object', properties: { missingEvidence: { type: 'string' } } } } };
        const draft = buildDraft(harness, [
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {} },
            { kind: 'wait', id: 'pause', document: { text: 'Check', references: [], attachments: [] }, result: { kind: 'text' } },
            named,
        ] as never);
        const screen = await renderList(harness, { draft });
        expect(screen.findHostByTestId('workflow-editor-action-notify-field-message-issue')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.page.blocks.waitSubRoot');
    });

    it('drops the authoring "waits until you continue" hint once a Run\'s Wait has settled, and keeps it before then', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness, [
            { kind: 'wait', id: 'pause', document: { text: 'Check', references: [], attachments: [] }, result: { kind: 'text' } },
        ] as never);
        const settled = await renderList(harness, { draft, presentation: { editable: false, step: () => ({
            state: React.createElement('Text', { testID: 'slot-state' }, 'Completed'), settled: true }) } });
        expect(settled.getTextContent()).not.toContain('workflows.page.blocks.waitSubRoot');
        await settled.unmount();
        const open = await renderList(harness, { draft, presentation: { editable: false, step: () => ({
            state: React.createElement('Text', { testID: 'slot-state' }, 'Needs you') }) } });
        expect(open.getTextContent()).toContain('workflows.page.blocks.waitSubRoot');
    });

    it('draws a step\'s own If it fails lane and the run\'s end lists, numbered after the run, and adds them (C24, C25)', async () => {
        const harness = await loadHarness();
        const draft = {
            ...buildDraft(harness, [
                { ...step('work', 'Draft notes'), onFailure: { then: 'continue' as const, steps: [step('rescue', 'Tell the owner')] } },
                step('plain', 'Publish'),
            ] as never),
            onRunFailure: [step('incident', 'File an incident')],
        };
        const changes: ReturnType<typeof buildDraft>[] = [];
        const screen = await renderList(harness, { draft, onChange: (next) => changes.push(next as ReturnType<typeof buildDraft>) });
        // The step's own failure steps hang under it and say how the run goes on.
        const lane = screen.findHostByTestId('workflow-editor-work-on-failure-label');
        expect(lane).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.sentence.thenContinue');
        expect(screen.findHostByTestId('workflow-editor-rescue-block')).not.toBeNull();
        // When the run fails holds its steps; Always at the end, empty, is offered.
        const runFailure = screen.findHostByTestId('workflow-editor-onRunFailure');
        expect(runFailure?.findAll((node) => node.props?.testID === 'workflow-editor-incident-block').length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('workflow-editor-alwaysAtEnd')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-offer-onRunFailure')).toBeNull();
        // One numbering for the document and the map: the run's end steps follow its own.
        const shown = (id: string) => screen.findHostByTestId(`workflow-editor-step-${id}-label-ordinal`)
            ?.findAll((node) => typeof node.props?.children === 'string')[0]?.props.children as string | undefined;
        expect(['work', 'rescue', 'plain', 'incident'].map(shown))
            .toEqual([1, 2, 3, 4].map((position) => `workflows.editor.stepOrdinal:${JSON.stringify({ position })}`));
        await screen.pressByTestIdAsync('workflow-editor-offer-alwaysAtEnd');
        expect(changes.at(-1)?.alwaysAtEnd).toEqual([expect.objectContaining({ kind: 'step' })]);
        // A step without failure steps starts them from its own menu; a leaf is never offered as a place to move into.
        await openBlockActionsMenu(screen, 'workflow-editor-step-plain-actions', 'workflow-editor-step-plain-actions-addFailureSteps');
        expect(screen.findHostByTestId('workflow-editor-step-plain-actions-moveIn')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-plain-actions-addFailureSteps');
        // The shared dropdown commits after its overlay closes.
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(changes.at(-1)?.blocks[1]).toMatchObject({ id: 'plain', onFailure: { then: 'stop', steps: [expect.objectContaining({ kind: 'step' })] } });
        });
    });

    it('shows a step that runs after the run as the Sentence view\'s one card (C27)', async () => {
        const harness = await loadHarness();
        const draft = { ...buildDraft(harness, [step('work', 'Draft notes')] as never), alwaysAtEnd: [step('cleanup', 'Remove the worktree')] };
        const custody = harness.createWorkflowAuthoringComposerCustody(draft.draftId);
        const screen = await renderScreen(<harness.WorkflowBlockListEditor draft={draft} blocks={draft.blocks} list={{ kind: 'root' }} depth={0}
            onlyBlockId="cleanup" composerScope={MACHINE_COMPOSER_SCOPE} composerCustody={custody} selectedBlockId={null}
            validation={harness.validateWorkflowEditorDraft(draft)} onChange={() => {}} onSelect={() => {}} onCustomize={() => {}} />);
        expect(screen.findHostByTestId('workflow-editor-cleanup-block')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-work-block')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-offer-alwaysAtEnd')).toBeNull();
        await screen.unmount();
    });

    it('numbers leaves 1…n across lanes and bodies, gives containers their mark instead, and agrees with the map (M1 c ruling)', async () => {
        const harness = await loadHarness();
        const { projectWorkflowFlow } = await import('../flow/workflowFlowProjection');
        const draft = buildDraft(harness, [
            step('gather', 'Gather'),
            { kind: 'parallel', id: 'lanes', failurePolicy: 'fail_stop', branches: [
                { id: 'changelog', blocks: [step('write', 'Write')] },
                { id: 'issues', blocks: [{ kind: 'loop', id: 'each', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [
                    step('check', 'Check'),
                    { kind: 'if', id: 'failed', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [step('reopen', 'Reopen')], otherwise: [] },
                ] }] },
            ] },
            step('publish', 'Publish'),
        ] as never);
        const screen = await renderList(harness, { draft });
        const shown = (id: string) => screen.findHostByTestId(`workflow-editor-step-${id}-label-ordinal`)
            ?.findAll((node) => typeof node.props?.children === 'string')[0]?.props.children as string | undefined;
        expect(['gather', 'write', 'check', 'reopen', 'publish'].map(shown))
            .toEqual([1, 2, 3, 4, 5].map((position) => `workflows.editor.stepOrdinal:${JSON.stringify({ position })}`));
        // Containers are unnumbered: their kind mark takes the ordinal column.
        for (const id of ['parallel-lanes', 'loop-each', 'if-failed']) {
            expect(screen.findHostByTestId(`workflow-editor-${id}-label-ordinal`), id).toBeNull();
            expect(screen.findHostByTestId(`workflow-editor-${id}-label-ordinal-mark`), id).not.toBeNull();
        }
        // The map numbers the same nodes the same way, from the same owner.
        const map = projectWorkflowFlow(harness.validateWorkflowEditorDraft(draft).normalizedDefinition!);
        expect(Object.fromEntries(map.nodes.filter((node) => node.stepOrdinal !== undefined).map((node) => [node.blockId, node.stepOrdinal])))
            .toEqual({ gather: '1', write: '2', check: '3', reopen: '4', publish: '5' });
    });

    it('marks each kind in the Add menu with the glyph its block heading uses (DESIGN-4 follow-up a)', async () => {
        const harness = await loadHarness();
        const { WORKFLOW_BLOCK_KIND_GLYPH } = await import('@/components/workflows/presentation/workflowBlockKindGlyph');
        const screen = await renderList(harness, { draft: buildDraft(harness, [step('a', 'A')]) });
        const root = await openAddMenu(screen, 'workflow-editor-add-root');
        const options = root.sections.flatMap((section) => section.kind === 'static' ? section.options : []) as unknown as ReadonlyArray<{ id: string; icon?: () => React.ReactElement<{ name: string }> }>;
        for (const kind of ['step', 'workflow', 'action', 'wait', 'parallel', 'loop', 'if'] as const) {
            const option = options.find((candidate) => candidate.id === `workflow-editor-add-root-${kind}`);
            expect(option?.icon?.().props.name, kind).toBe(WORKFLOW_BLOCK_KIND_GLYPH[kind]);
        }
    });
});


describe('Check first observation binding', () => {
    it('saves the generated root Check fingerprint despite id collisions and preserves it on another insertion', async () => {
        const harness = await loadHarness();
        const { addWorkflowEditorBlock } = await import('./WorkflowBlockListEditor');
        let draft = buildDraft(harness, [{ kind: 'code', id: 'check-1', code: 'return {};', input: [], output: { kind: 'json', schema: { type: 'object' } } }]);
        const add = () => addWorkflowEditorBlock({ draft, list: { kind: 'root' }, request: { kind: 'check_first' },
            onChange: next => { draft = next; }, onSelect: () => {} });
        add();
        const check = draft.blocks.find(block => block.kind === 'code' && block.id !== 'check-1')!;
        const expected = { kind: 'result', producer: { blockId: check.id, scope: { kind: 'current' } }, path: ['fingerprint'] };
        expect(draft.observationFingerprint).toEqual(expected);
        const validation = harness.validateWorkflowEditorDraft(draft);
        expect(validation.issues).toEqual([]);
        expect(validation.normalizedDefinition?.observationFingerprint).toEqual(expected);
        add();
        expect(draft.observationFingerprint).toEqual(expected);
    });

    it('preserves a custom binding and leaves nested Check first blocks without a root binding', async () => {
        const harness = await loadHarness();
        const { addWorkflowEditorBlock } = await import('./WorkflowBlockListEditor');
        const custom = { kind: 'literal' as const, value: 'custom-observation' };
        const draft = { ...buildDraft(harness, []), observationFingerprint: custom };
        addWorkflowEditorBlock({ draft, list: { kind: 'root' }, request: { kind: 'check_first' },
            onChange: next => { expect(next.observationFingerprint).toBe(custom); }, onSelect: () => {} });
        const nested = buildDraft(harness, [{ kind: 'group', id: 'group', body: [] }]);
        addWorkflowEditorBlock({ draft: nested, list: { kind: 'groupBody', groupId: 'group' }, request: { kind: 'check_first' },
            onChange: next => {
                expect(next.observationFingerprint).toBeUndefined();
                const group = next.blocks[0];
                expect(group?.kind === 'group' ? group.body.map(block => block.kind) : []).toEqual(['code', 'if']);
            }, onSelect: () => {} });
    });
});
