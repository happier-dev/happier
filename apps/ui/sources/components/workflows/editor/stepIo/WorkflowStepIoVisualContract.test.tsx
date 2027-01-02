import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildWorkflowResultFieldsContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { createWorkflowEditorReadable } from '../workflowEditorDraftStore';
import type { WorkflowBlockAction } from '../WorkflowBlockActionsMenu';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { View } from 'react-native';
import { WORKFLOW_STEP_IO_COLUMNS_MIN_PX } from './workflowStepIoLayout';
import { rememberWorkflowStepIoPaneWidth } from './workflowStepIoPaneWidths';
import { act } from 'react-test-renderer';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

const mockFactRef = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string) => key,
  }),
);
vi.mock('../useWorkflowTestRunPresentation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useWorkflowTestRunPresentation')>();
  return {
    ...actual,
    useWorkflowRunStepOutput: (input: { runId: string | null; history: WorkflowRunInvocationHistoryRead }) =>
      actual.projectWorkflowRunStepOutput({
        runId: input.runId,
        fact: mockFactRef.current as Parameters<typeof actual.projectWorkflowRunStepOutput>[0]['fact'],
        pending: input.history.pending,
        failure: input.history.failure,
        retry: input.history.retry,
      }),
    useWorkflowInputProducerProgress: () => new Map(),
    useWorkflowStepOccurrences: () => [],
  };
});

const { WorkflowStepIoInputPane } = await import('./WorkflowStepIoInputPane');
const { WorkflowStepIoOutputPane } = await import('./WorkflowStepIoOutputPane');
const { WorkflowStepIoFrame, WorkflowStepIoOverlay } = await import('./WorkflowStepIoOverlay');
const { WorkflowStepPaneHost } = await import('./WorkflowStepPaneHost');
const { WorkflowBlockActionsMenu } = await import('../WorkflowBlockActionsMenu');
const { WorkflowLoopOptions } = await import('../WorkflowLoopEditor');

const twoStepDefinition: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'step',
      id: 'step-1',
      name: 'Fetch release board',
      document: { text: 'Fetch', references: [], attachments: [] },
      input: [],
      result: { kind: 'text' },
    },
    {
      kind: 'step',
      id: 'step-2',
      name: 'Extract cards',
      document: { text: 'Extract', references: [], attachments: [] },
      input: [],
      result: { kind: 'text' },
    },
    {
      kind: 'loop',
      id: 'loop-1',
      repetition: {
        kind: 'count',
        count: { kind: 'literal', value: 2 },
      },
      body: [],
    },
  ],
};

const emptyHistory: WorkflowRunInvocationHistoryRead = {
  pending: false,
  failure: null,
  attempt: 1,
  retry: vi.fn(),
  reportFailure: vi.fn(),
};

describe('Workflow Step I/O & Loop visual contracts', () => {
  afterEach(() => {
    mockFactRef.current = null;
    standardCleanup();
  });

  it('uses content-sized compact SegmentedTabBar for Schema | Values in Input pane so Schema never truncates at 260px', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoInputPane
        draftStore={draftStore}
        blockId="step-2"
        pins={[]}
        testIDPrefix="wf"
      />,
    );

    const bars = screen.findAllByType(SegmentedTabBar);
    const modeBar = bars.find((bar) => bar.props.testIDPrefix === 'wf-input-mode');
    expect(modeBar).toBeDefined();
    expect(modeBar?.props.compact).toBe(true);
    expect(modeBar?.props.segmentSizing).toBe('content');
  });

  it('uses content-sized compact SegmentedTabBar for Output format tabs', async () => {
    mockFactRef.current = {
      id: 'inv-1',
      contentRevision: 1,
      status: 'succeeded',
      attempt: '0',
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:05.000Z',
      opened: {
        index: { contentRevision: 1 },
        progress: { result: { ok: true } },
      },
    };
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoOutputPane
        format="preview" onSelectFormat={vi.fn()}
        draftStore={draftStore}
        blockId="step-2"
        onChange={vi.fn()}
        editable={false}
        runId="run-1"
        runDefinition={twoStepDefinition}
        runHistory={emptyHistory}
        runLifetime={null}
        invocationId="inv-1"
        occurrencePath={{ blockId: 'step-2', scope: [] }}
        pinScope={null}
        pins={[]}
        testIDPrefix="wf"
      />,
    );

    const bars = screen.findAllByType(SegmentedTabBar);
    const formatBar = bars.find((bar) => bar.props.testIDPrefix === 'wf-output-format');
    expect(formatBar).toBeDefined();
    expect(formatBar?.props.compact).toBe(true);
    expect(formatBar?.props.segmentSizing).toBe('content');
  });

  it('uses content-sized compact SegmentedTabBar for Step | Settings in Step I/O overlay', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoOverlay
        draftStore={draftStore}
        blockId="step-2"
        initialTab="step"
        onChange={vi.fn()} onInsertPromptValue={vi.fn()}
        editable
        compact={false}
        anchorRef={{ current: null }}
        renderStepTab={() => null}
        settings={null}
        runId={null}
        runChoices={[]}
        onSelectRun={vi.fn()}
        runDefinition={null}
        runHistory={emptyHistory}
        runLifetime={null}
        debugCut={null}
        canSeedRun={false}
        pinScope={null}
        onClose={vi.fn()}
        testIDPrefix="wf"
      />,
    );

    const bars = screen.findAllByType(SegmentedTabBar);
    const centreBar = bars.find((bar) => bar.props.testIDPrefix === 'wf-step-io-centre-tabs');
    expect(centreBar).toBeDefined();
    expect(centreBar?.props.compact).toBe(true);
    expect(centreBar?.props.segmentSizing).toBe('content');
  });

  it('offers the open step its own edits: a copy opens here and a deleted step closes the overlay', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition,
      blocks: twoStepDefinition.blocks.map(block => block.id === 'step-2' && block.kind === 'step' ? { ...block, retry: { maxAttempts: 3 } } : block) });
    const blockEdits = { readDraft: draftStore.get, onChange: vi.fn((next: WorkflowEditorDraft) => draftStore.set(next)), onSelect: vi.fn(), onBlockRemoved: vi.fn() };
    const onClose = vi.fn(); const onOpenBlock = vi.fn(); const onCopyBlockYaml = vi.fn();
    const overlay = (editable: boolean) => (
      <WorkflowStepIoOverlay draftStore={draftStore} blockId="step-2" initialTab="settings"
        onChange={vi.fn()} onInsertPromptValue={vi.fn()} editable={editable} compact={false} anchorRef={{ current: null }}
        renderStepTab={null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
        runDefinition={null} runHistory={emptyHistory} runLifetime={null} debugCut={null} canSeedRun={false}
        pinScope={null} onClose={onClose} onOpenBlock={onOpenBlock} blockEdits={blockEdits} onCopyBlockYaml={onCopyBlockYaml} testIDPrefix="wf" />
    );
    const screen = await renderScreen(overlay(true));
    const actions = () => screen.findAllByType(WorkflowBlockActionsMenu)[0]!.props.actions as readonly WorkflowBlockAction[];
    const choose = (id: string) => act(async () => { actions().find(action => action.id === id)!.onSelect(); });
    expect(screen.getTextContent()).toContain('workflows.canvas.retryCount');
    expect(actions().map(({ id }) => id)).toEqual(['rename', 'duplicate', 'copyYaml', 'remove']);

    await choose('copyYaml');
    expect(onCopyBlockYaml.mock.calls[0]?.[0]).toMatchObject({ id: 'step-2' });

    await choose('duplicate');
    const copy = draftStore.get().blocks[2]!;
    expect(copy).toMatchObject({ kind: 'step', name: 'Extract cards' });
    expect(onOpenBlock).toHaveBeenCalledExactlyOnceWith(copy.id);
    expect(onClose).not.toHaveBeenCalled();

    // Somebody who can only read it can still take it along.
    await screen.update(overlay(false));
    expect(actions().map(({ id }) => id)).toEqual(['copyYaml']);
    await screen.update(overlay(true));

    await choose('remove');
    expect(draftStore.get().blocks.map(({ id }) => id)).toEqual(['step-1', copy.id, 'loop-1']);
    expect(blockEdits.onBlockRemoved).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenBlock).toHaveBeenCalledOnce();
  });

  it('shows the configured Agent mark and the Repeat source and concurrency in Step headers', async () => {
    const repeatDefinition: WorkflowDefinitionV1 = {
      ...twoStepDefinition,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: twoStepDefinition.blocks.map(block => block.kind === 'step' && block.id === 'step-1' ? {
        ...block,
        result: buildWorkflowResultFieldsContract([{ name: 'web', required: true, type: 'list', itemType: 'text' }]),
      } : block.kind === 'loop' ? {
        kind: 'loop', id: 'loop-1', name: 'For each web PR', body: [],
        repetition: { kind: 'items', items: { kind: 'result', producer: { blockId: 'step-1', scope: { kind: 'current' } }, path: ['web'] },
          execution: 'parallel', failurePolicy: 'fail_stop', maxConcurrent: 2 },
      } : block),
    };
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...repeatDefinition });
    const renderOverlay = (blockId: string) => (
      <WorkflowStepIoOverlay draftStore={draftStore} blockId={blockId} initialTab="settings"
        onChange={vi.fn()} onInsertPromptValue={vi.fn()} editable compact={false} anchorRef={{ current: null }}
        renderStepTab={null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
        runDefinition={null} runHistory={emptyHistory} runLifetime={null} debugCut={null} canSeedRun={false}
        pinScope={null} onClose={vi.fn()} testIDPrefix="wf" />
    );
    const screen = await renderScreen(renderOverlay('step-2'));
    const icons = screen.findAllByType(AgentIcon);
    const mark = screen.findHostByTestId('wf-step-io-mark');
    expect.soft(mark?.findAll(node => icons.includes(node)).map(icon => icon.props.agentId)).toEqual(['claude']);
    await screen.update(renderOverlay('loop-1'));
    const detail = screen.findHostByTestId('wf-step-io-kind');
    expect(detail?.props.children).toContain('workflows.page.inspector.forEachIn');
    expect(detail?.props.children).toContain('workflows.page.inspector.atATime');
  });

  it('keeps the selected tab and panel in sync when the open overlay narrows or widens', async () => {
    const renderFrame = (compact: boolean) => (
      <WorkflowStepIoFrame
        testID="step-io"
        label="Extract cards"
        initialTab="step"
        compact={compact}
        anchorRef={{ current: null }}
        onClose={vi.fn()}
        inputPane={null}
        outputPane={null}
        renderStepTab={() => <View testID="step-panel" />}
        settings={<View testID="settings-panel" />}
      />
    );
    const screen = await renderScreen(renderFrame(false));
    await screen.pressByTestIdAsync('step-io-centre-tabs:settings');
    expect(screen.findHostByTestId('settings-panel')).not.toBeNull();

    await screen.update(renderFrame(true));
    expect(screen.findHostByTestId('settings-panel')).not.toBeNull();
    expect(screen.findHostByTestId('step-io-tabs:settings')?.props['aria-selected']).toBe(true);
    expect(screen.findHostByTestId('step-io-tabs:step')?.props['aria-selected']).toBe(false);

    await screen.pressByTestIdAsync('step-io-tabs:step');
    await screen.update(renderFrame(false));
    expect(screen.findHostByTestId('step-panel')).not.toBeNull();
    expect(screen.findHostByTestId('step-io-centre-tabs:step')?.props['aria-selected']).toBe(true);
  });

  it('keeps the released divider and its neighbour where they were drawn in compressed columns', async () => {
    const screen = await renderScreen(<WorkflowStepIoFrame
      testID="resize-step" label="Measure" initialTab="step" compact={false}
      anchorRef={{ current: null }} onClose={() => {}}
      inputPane={<View />} outputPane={<View />} settings={<View />}
      expansion={{ expanded: true, onChange: () => {} }} />);
    try {
      const host = screen.findHostByTestId('resize-step')!;
      await act(async () => host.props.onLayout({ nativeEvent: { layout: { width: WORKFLOW_STEP_IO_COLUMNS_MIN_PX + 48 } } }));
      const width = (side: 'input' | 'output') => screen.findHostByTestId('resize-step-' + side + '-pane')!.props.style.width;
      const before = { input: width('input'), output: width('output') };
      const divider = screen.findHostByTestId('resize-step-input-pane-resize-right')!;
      await act(async () => divider.props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} }));
      expect({ input: width('input'), output: width('output') }).toEqual({ input: before.input + 8, output: before.output });
    } finally {
      await screen.unmount();
      rememberWorkflowStepIoPaneWidth('input', null);
      rememberWorkflowStepIoPaneWidth('output', null);
    }
  });

  it('settles at a 950 px host across repeated measurements and expansion', async () => {
    const frame = (compact: boolean, expanded: boolean) => <WorkflowStepIoFrame
      testID="step-io" label="Measure" initialTab="step" compact={compact}
      anchorRef={{ current: null }} onClose={() => {}}
      inputPane={<View testID="input-panel" />} outputPane={<View testID="output-panel" />}
      renderStepTab={() => <View />} settings={<View />}
      expansion={{ expanded, onChange: () => {} }} />;
    const screen = await renderScreen(frame(false, false));
    const mode = () => screen.findHostByTestId('step-io-tabs:step') ? 'tabs' : 'columns';
    const measure = async (expanded = false) => {
      const host = screen.findHostByTestId('step-io')!;
      const measured = typeof host.props.onLayout === 'function' ? host :
        host.findAll(node => typeof node.type === 'string' && node.props.accessibilityViewIsModal === true &&
          typeof node.props.onLayout === 'function')[0]!;
      // The host is 950 px. An unexpanded column frame takes 24 px off each side.
      const width = measured !== host && !expanded && mode() === 'columns' ? 950 - 2 * 24 : 950;
      await act(async () => measured.props.onLayout({ nativeEvent: { layout: { width } } }));
    };
    const unexpanded: string[] = [];
    for (let i = 0; i < 3; i++) {
      await measure();
      unexpanded.push(mode());
    }
    expect(unexpanded).toEqual(['tabs', 'tabs', 'tabs']);
    await screen.update(frame(false, true));
    await measure(true);
    expect(mode()).toBe('columns');
    await screen.update(frame(true, true));
    await measure(true);
    expect(mode()).toBe('tabs');
  });

  it('keeps a trigger’s side-pane selection across layouts and always shows its Settings in the centre', async () => {
    const renderFrame = (compact: boolean) => (
      <WorkflowStepIoFrame
        testID="trigger-io"
        label="When a change is pushed"
        initialTab="settings"
        compact={compact}
        anchorRef={{ current: null }}
        onClose={vi.fn()}
        inputPane={<View testID="trigger-input" />}
        outputPane={<View testID="trigger-output" />}
        settings={<View testID="trigger-settings" />}
      />
    );
    const screen = await renderScreen(renderFrame(true));
    expect(screen.findHostByTestId('trigger-io-tabs:step')).toBeNull();
    for (const pane of ['input', 'output']) {
      await screen.pressByTestIdAsync(`trigger-io-tabs:${pane}`);
      expect(screen.findHostByTestId(`trigger-${pane}`)).not.toBeNull();
      expect(screen.findHostByTestId('trigger-settings')).toBeNull();
      await screen.update(renderFrame(false));
      expect(screen.findHostByTestId('trigger-input')).not.toBeNull();
      expect(screen.findHostByTestId('trigger-output')).not.toBeNull();
      expect(screen.findHostByTestId('trigger-settings')).not.toBeNull();
      await screen.update(renderFrame(true));
      expect(screen.findHostByTestId(`trigger-io-tabs:${pane}`)?.props['aria-selected']).toBe(true);
      expect(screen.findHostByTestId(`trigger-${pane}`)).not.toBeNull();
    }
  });

  it('navigates the numbered root end cards in the same order as the Workflow', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({
      draftId: 'step-io',
      name: 'Weekly triage',
      ...twoStepDefinition,
      onRunFailure: [{ kind: 'wait', id: 'notify', document: { text: 'Notify', references: [], attachments: [] } }],
      alwaysAtEnd: [{ kind: 'wait', id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] } }],
    });
    function Inspector() {
      const [blockId, setBlockId] = React.useState('notify');
      return <WorkflowStepIoOverlay
        draftStore={draftStore}
        blockId={blockId}
        initialTab="step"
        onChange={vi.fn()} onInsertPromptValue={vi.fn()}
        editable
        compact={false}
        anchorRef={{ current: null }}
        renderStepTab={() => null}
        settings={null}
        runId={null}
        runChoices={[]}
        onSelectRun={vi.fn()}
        runDefinition={null}
        runHistory={emptyHistory}
        runLifetime={null}
        debugCut={null}
        canSeedRun={false}
        pinScope={null}
        onClose={vi.fn()}
        onOpenBlock={setBlockId}
        testIDPrefix="wf"
      />;
    }

    const screen = await renderScreen(<Inspector />);
    const number = () => screen.findHostByTestId('wf-step-io-number')?.props.children;
    expect(number()).toBe(3);
    await screen.pressByTestIdAsync('wf-step-io-previous');
    expect(number()).toBe(2);
    await screen.pressByTestIdAsync('wf-step-io-next');
    expect(number()).toBe(3);
    await screen.pressByTestIdAsync('wf-step-io-next');
    expect(number()).toBe(4);
    expect(screen.findHostByTestId('wf-step-io-next')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('wf-step-io-previous');
    expect(number()).toBe(3);
  });

  it('gives a phone header to the re-run while a Run is debugged, without the step count', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition });
    const blockId = twoStepDefinition.blocks[0]!.id;
    const render = (compact: boolean) => renderScreen(<WorkflowStepIoOverlay
      draftStore={draftStore} blockId={blockId} initialTab="step" onChange={vi.fn()} onInsertPromptValue={vi.fn()} editable compact={compact}
      anchorRef={{ current: null }} renderStepTab={() => null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
      runDefinition={null} runHistory={emptyHistory} runLifetime={null} canSeedRun={false} pinScope={null} onClose={vi.fn()} onOpenBlock={vi.fn()}
      onTestStep={vi.fn()} debugCut={{ sourceAttemptId: 'attempt-1', fromOccurrencePath: { blockId, scope: [] } }}
      debugRerun={{ stepNumber: '1', pending: false, onPress: vi.fn() }} testIDPrefix="wf" />);
    const wide = await render(false);
    expect(wide.findByTestId('wf-step-io-position')).not.toBeNull();
    await wide.unmount();
    const phone = await render(true);
    expect(phone.findByTestId('wf-step-io-position')).toBeNull();
    expect(phone.findByTestId('wf-step-io-debug-rerun')).not.toBeNull();
    expect(phone.findByTestId('wf-step-io-test-step')?.props.accessibilityLabel).toBe('workflows.run.stepIo.testStep');
    expect(phone.getTextContent()).not.toContain('workflows.run.stepIo.testStep');
  });

  it('opens under the tool band and heads the step with its mark, its kind and its place among the numbered steps', async () => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition });
    const onOpenBlock = vi.fn();
    const screen = await renderScreen(
      <WorkflowStepPaneHost topInsetPx={64}><WorkflowStepIoOverlay
        draftStore={draftStore}
        blockId="step-2"
        initialTab="step"
        onChange={vi.fn()} onInsertPromptValue={vi.fn()}
        editable
        compact={false}
        anchorRef={{ current: null }}
        renderStepTab={() => null}
        settings={null}
        runId={null}
        runChoices={[]}
        onSelectRun={vi.fn()}
        runDefinition={null}
        runHistory={emptyHistory}
        runLifetime={null}
        debugCut={null}
        canSeedRun={false}
        pinScope={null}
        onClose={vi.fn()}
        onOpenBlock={onOpenBlock}
        testIDPrefix="wf"
      /></WorkflowStepPaneHost>,
    );

    const layer = screen.findHostByTestId('wf-step-io');
    const layerStyle = Object.assign({}, ...[layer?.props.style].flat(Infinity).filter(Boolean));
    expect(layerStyle.top).toBe(64);
    expect(screen.findByTestId('wf-step-io-mark')).not.toBeNull();
    // The head reads as the lab's (LAB-PARITY D7): the step's number before its name, and what runs it after its kind.
    expect(screen.findHostByTestId('wf-step-io-number')?.props.children).toBe(2);
    expect(screen.findHostByTestId('wf-step-io-kind')?.props.children).toBe('workflows.editor.addStep · agentInput.agent.unselected');
    expect(screen.findByTestId('wf-step-io-position')).not.toBeNull();
    // Extract cards is step 2 of 2 (the Repeat is a container, not a numbered step): Next has nowhere to go.
    expect(screen.findByTestId('wf-step-io-next')?.props.disabled).toBe(true);
    screen.pressByTestId('wf-step-io-previous');
    expect(onOpenBlock).toHaveBeenCalledWith('step-1');
    // Each earlier step's result is named by its step, so two results never read alike.
    const { Item } = await import('@/components/ui/lists/Item');
    const inputs = screen.findAllByType(Item).filter((node) => String(node.props.testID).startsWith('wf-step-io-input-option-'))
      .map((node) => node.props.accessibilityLabel as string);
    expect(inputs).toContain('Fetch release board');
  });

  it.each([
    ['Tell me it failed', 'workflows.page.blocks.menuAction \u00b7 workflows.triggers.then.notifyMe'],
    // With no name of its own, the head already names the Action: the kind stands alone.
    [undefined, 'workflows.page.blocks.menuAction'],
  ])('says what an Action named %s runs after its kind (lab io-blocks-errstep)', async (name, kindLine) => {
    const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({ draftId: 'step-io', name: 'Weekly triage', defaults: {}, inputs: [], blocks: [
      { kind: 'action', id: 'tell-me', ...(name === undefined ? {} : { name }), actionId: 'notifications.notify_me', input: {} },
    ] });
    const screen = await renderScreen(
      <WorkflowStepIoOverlay
        draftStore={draftStore} blockId="tell-me" initialTab="step" onChange={vi.fn()} onInsertPromptValue={vi.fn()} editable compact={false}
        anchorRef={{ current: null }} renderStepTab={() => null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
        runDefinition={null} runHistory={emptyHistory} runLifetime={null} debugCut={null} canSeedRun={false} pinScope={null}
        onClose={vi.fn()} testIDPrefix="wf"
      />,
    );
    expect(screen.findHostByTestId('wf-step-io-kind')?.props.children).toBe(kindLine);
  });

  it('does not duplicate the Repeat group title above the Repeat mode control in WorkflowLoopOptions', async () => {
    const draft: WorkflowEditorDraft = { draftId: 'step-io', name: 'Weekly triage', ...twoStepDefinition };
    const loopBlock = twoStepDefinition.blocks[2];
    if (!loopBlock || loopBlock.kind !== 'loop') throw new Error('Expected loop block');

    const screen = await renderScreen(
      <WorkflowLoopOptions
        draft={draft}
        block={loopBlock}
        onChange={vi.fn()}
        testIDPrefix="wf"
      />,
    );

    const groups = screen.findAllByType(ItemGroup);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups[0]?.props.title).toBeUndefined();
  });
});
