import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowEditorReadable } from '../workflowEditorDraftStore';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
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
    useWorkflowInputProducerOutputs: () => new Map(),
    useWorkflowStepOccurrences: () => [],
  };
});

const { WorkflowStepIoInputPane } = await import('./WorkflowStepIoInputPane');
const { WorkflowStepIoOutputPane } = await import('./WorkflowStepIoOutputPane');
const { WorkflowStepIoOverlay } = await import('./WorkflowStepIoOverlay');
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
  invocations: [],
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
    const draftStore = createWorkflowEditorReadable({ name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoInputPane
        draftStore={draftStore}
        blockId="step-2"
        pins={[]}
        testIDPrefix="wf"
      />,
    );

    const bars = screen.findAllByType(SegmentedTabBar);
    const modeBar = bars.find((bar) => bar.props.testID === 'wf-input-mode');
    expect(modeBar).toBeDefined();
    expect(modeBar?.props.compact).toBe(true);
    expect(modeBar?.props.segmentSizing).toBe('content');
  });

  it('uses content-sized compact SegmentedTabBar for Output format tabs', async () => {
    mockFactRef.current = {
      id: 'inv-1',
      contentRevision: 1,
      status: 'succeeded',
      attemptNumber: 1,
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:05.000Z',
      opened: {
        index: { contentRevision: 1 },
        progress: { result: { ok: true } },
      },
    };
    const draftStore = createWorkflowEditorReadable({ name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoOutputPane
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
    const draftStore = createWorkflowEditorReadable({ name: 'Weekly triage', ...twoStepDefinition });
    const screen = await renderScreen(
      <WorkflowStepIoOverlay
        draftStore={draftStore}
        blockId="step-2"
        initialTab="step"
        onChange={vi.fn()}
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
    const centreBar = bars.find((bar) => bar.props.testID === 'wf-step-io-centre-tabs');
    expect(centreBar).toBeDefined();
    expect(centreBar?.props.compact).toBe(true);
    expect(centreBar?.props.segmentSizing).toBe('content');
  });

  it('opens under the tool band and heads the step with its mark, its kind and its place among the numbered steps', async () => {
    const draftStore = createWorkflowEditorReadable({ name: 'Weekly triage', ...twoStepDefinition });
    const onOpenBlock = vi.fn();
    const screen = await renderScreen(
      <WorkflowStepIoOverlay
        draftStore={draftStore}
        blockId="step-2"
        initialTab="step"
        onChange={vi.fn()}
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
        topInsetPx={64}
        testIDPrefix="wf"
      />,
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
      .map((node) => node.props.title as string);
    expect(inputs).toContain('Fetch release board');
  });

  it.each([
    ['Tell me it failed', 'workflows.page.blocks.menuAction \u00b7 workflows.triggers.then.notifyMe'],
    // With no name of its own, the head already names the Action: the kind stands alone.
    [undefined, 'workflows.page.blocks.menuAction'],
  ])('says what an Action named %s runs after its kind (lab io-blocks-errstep)', async (name, kindLine) => {
    const draftStore = createWorkflowEditorReadable({ name: 'Weekly triage', version: 1, defaults: {}, inputs: [], blocks: [
      { kind: 'action', id: 'tell-me', ...(name === undefined ? {} : { name }), actionId: 'notifications.notify_me', input: {} },
    ] } satisfies WorkflowDefinitionV1 & { name: string });
    const screen = await renderScreen(
      <WorkflowStepIoOverlay
        draftStore={draftStore} blockId="tell-me" initialTab="step" onChange={vi.fn()} editable compact={false}
        anchorRef={{ current: null }} renderStepTab={() => null} settings={null} runId={null} runChoices={[]} onSelectRun={vi.fn()}
        runDefinition={null} runHistory={emptyHistory} runLifetime={null} debugCut={null} canSeedRun={false} pinScope={null}
        onClose={vi.fn()} testIDPrefix="wf"
      />,
    );
    expect(screen.findHostByTestId('wf-step-io-kind')?.props.children).toBe(kindLine);
  });

  it('does not duplicate the Repeat group title above the Repeat mode control in WorkflowLoopOptions', async () => {
    const draft = { name: 'Weekly triage', ...twoStepDefinition };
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
