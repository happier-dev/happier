import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderScreen } from '@/dev/testkit';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { WorkflowDraftBlockSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { buildWorkflowResultFieldsContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { Icon } from '@/components/ui/icons/Icon';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';

import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop';

import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { WorkflowEditorCanvas } from './WorkflowEditorCanvas';
import { WorkflowFlowView } from './WorkflowFlowView';
import { projectWorkflowFlow } from './workflowFlowProjection';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { get OS() { return nativeCanvas.active ? 'android' : 'web'; } },
    useWindowDimensions: () => ({ width: 1200, height: 1000, scale: 1, fontScale: 1 }),
  }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
);

const wait = (id: string) => ({
  kind: 'wait' as const,
  id,
  document: { text: id, references: [], attachments: [] },
});
const definition = createWorkflowDefinitionFixture({
  blocks: [
    { kind: 'step', id: 'fetch', document: { text: 'Fetch the board', references: [], attachments: [] },
      input: [], result: { kind: 'text' }, retry: { maxAttempts: 3 } },
    { kind: 'group', id: 'group', body: [wait('draft')] },
    { ...wait('post'), name: 'Approve the list' },
  ],
} as never);

const dragScope = { serverId: 'home-a', accountId: 'account-a' } as const;

const nativeCanvas = vi.hoisted(() => ({ active: false }));

async function renderCanvas(
  selectedBlockId: string | null,
  inspectedRun?: NonNullable<React.ComponentProps<typeof WorkflowEditorCanvas>['runId']>,
  highlightedBlockIds?: readonly string[],
  runTitle?: string,
  authoredDefinition = definition,
  projectionOptions?: Parameters<typeof projectWorkflowFlow>[3],
  touchViewport = false,
  runShown?: React.ComponentProps<typeof WorkflowEditorCanvas>['runShown'],
  move?: React.ComponentProps<typeof WorkflowEditorCanvas>['move'],
) {
  const store = createWorkflowEditorReadable<WorkflowEditorDraft>(
    buildWorkflowEditorDraftFromDefinition({ draftId: 'draft-1', name: 'Weekly triage', definition: authoredDefinition }),
  );
  const draftDefinition = inspectedRun ? { ...authoredDefinition, blocks: [...authoredDefinition.blocks].reverse() } : authoredDefinition;
  const changes: {
    draft: WorkflowEditorDraft;
    label?: string;
    committed?: boolean;
    edit?: unknown;
  }[] = [];
  const onCommitChange = vi.fn();
  const onSelectBlock = vi.fn();
  const onEditStep = vi.fn();
  const onBlockRemoved = vi.fn();
  const onOpenSettings = vi.fn();
  const screen = await renderScreen(
    <WorkflowEditorCanvas
      touchViewport={touchViewport}
      {...(move === undefined ? {} : { move })}
      editable={move !== undefined ? false : nativeCanvas.active && inspectedRun !== undefined ? false : undefined}
      highlightedBlockIds={highlightedBlockIds}
      draftStore={store}
      projection={projectWorkflowFlow(draftDefinition, {}, {}, projectionOptions)}
      definition={draftDefinition}
      onChange={(next, label, committed, edit) => {
        store.set(next);
          changes.push({ draft: next, label, committed, ...(edit === undefined ? {} : { edit }) });
      }}
      onCommitChange={onCommitChange}
      onBlockRemoved={onBlockRemoved}
      onOpenSettings={onOpenSettings}
      selectedBlockId={selectedBlockId}
      onSelectBlock={onSelectBlock}
      onEditStep={onEditStep}
      triggers={null}
      result={null}
      runId={inspectedRun ?? null}
      {...(runTitle === undefined ? {} : { runTitle })}
      {...(runShown === undefined ? {} : { runShown })}
      runDefinition={inspectedRun ? definition : null}
      runScope={dragScope}
      dragScope={dragScope}
      testIDPrefix="canvas"
    />,
  );
  const press = async (testID: string) => {
    const target = screen.root.find(
      (node) =>
        node.props.testID === testID &&
        typeof node.props.onPress === 'function',
    );
    await act(async () => target.props.onPress());
  };
  return {
    screen,
    changes,
    press,
    onCommitChange,
    onSelectBlock,
    onEditStep,
    onBlockRemoved,
    onOpenSettings,
    ids: () => store.get().blocks.map((block) => block.id),
  };
}

describe('workflow canvas authoring', () => {
  const renderTouchCanvas = () => renderCanvas(null, undefined, undefined, undefined, definition, { editableLists: true }, true);

  it('opens a phone card immediately even when the pointer reports a click count', async () => {
    const canvas = await renderTouchCanvas();
    const flow = canvas.screen.root.findByType(WorkflowFlowView);
    const { onSelectNode } = flow.props;
    if (!onSelectNode) throw new Error('Expected the workflow node selection handler');
    await act(async () => onSelectNode('fetch', 1));
    expect(canvas.onEditStep).toHaveBeenCalledExactlyOnceWith({ kind: 'prompt', blockId: 'fetch' });
    expect(canvas.changes).toHaveLength(0);
    expect(canvas.screen.findByTestId('canvas-grip-fetch')).toBeNull();
    await canvas.screen.unmount();
  });

  it.each([false, true])('cancels the native card responder as soon as the second finger lands (editable: %s)', async (editable) => {
    nativeCanvas.active = true;
    try {
      const canvas = await renderCanvas(null, editable ? undefined : 'run-1', undefined, undefined,
        definition, { editableLists: editable }, true);
      type TouchHandler = (event: { numberOfTouches: number; state: number },
        manager: { activate: () => void; end: () => void; fail: () => void }) => void;
      type GestureFixture = { gestures?: GestureFixture[]; __config?: { testId?: string };
        __handlers?: Record<string, TouchHandler> };
      const find = (gesture: GestureFixture): GestureFixture | undefined =>
        gesture.__config?.testId === 'media-native-multitouch' ? gesture
          : gesture.gestures?.map(find).find(Boolean);
      const recognizer = canvas.screen.root.findAll(node => typeof node.props.gesture === 'object')
        .map(node => find(node.props.gesture)).find(Boolean);
      expect(recognizer?.__config).toMatchObject({ cancelsTouchesInView: true });
      const { State } = await import('react-native-gesture-handler');
      const manager = { activate: vi.fn(), end: vi.fn(), fail: vi.fn() };
      const callbacks = recognizer!.__handlers!;
      callbacks.onTouchesDown({ numberOfTouches: 1, state: State.BEGAN }, manager);
      expect(manager.activate).not.toHaveBeenCalled();
      callbacks.onTouchesDown({ numberOfTouches: 2, state: State.BEGAN }, manager);
      expect(manager.activate).toHaveBeenCalledOnce();
      callbacks.onTouchesUp({ numberOfTouches: 1, state: State.ACTIVE }, manager);
      expect(manager.end).not.toHaveBeenCalled();
      callbacks.onTouchesUp({ numberOfTouches: 0, state: State.ACTIVE }, manager);
      expect(manager.end).toHaveBeenCalledOnce();
      callbacks.onTouchesDown({ numberOfTouches: 1, state: State.BEGAN }, manager);
      callbacks.onTouchesUp({ numberOfTouches: 0, state: State.BEGAN }, manager);
      expect(manager.activate).toHaveBeenCalledOnce();
      expect(manager.fail).toHaveBeenCalledOnce();
      expect(canvas.changes).toHaveLength(0);
      expect(canvas.onEditStep).not.toHaveBeenCalled();
      await canvas.press('canvas-node-fetch');
      expect(canvas.onEditStep).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ blockId: 'fetch' }));
      await canvas.screen.unmount();
    } finally {
      nativeCanvas.active = false;
    }
  });

  it('moves an authored step by choosing a connection without dragging', async () => {
    const canvas = await renderTouchCanvas();
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const move = async () => {
      await canvas.screen.pressByTestIdAsync('canvas-node-fetch-actions');
      const menu = canvas.screen.root.findAllByType(DropdownMenu)
        .find(node => node.props.items.some((item: { id: string }) => item.id === 'move'));
      expect(menu).toBeDefined();
      await act(async () => menu!.props.onSelect('move'));
    };
    await move();
    expect(canvas.screen.findByTestId('canvas-slot-root-0')).toBeNull();
    await canvas.screen.pressByTestIdAsync('canvas-move-cancel');
    expect(canvas.changes).toHaveLength(0);
    await move();
    await canvas.screen.pressByTestIdAsync('canvas-slot-root-3');
    expect(canvas.ids()).toEqual(['group', 'post', 'fetch']);
    expect(canvas.changes.map(change => change.label)).toEqual(['workflows.editor.history.moveStep']);
    expect(canvas.changes[0]?.draft.blocks[0]).toMatchObject({ id: 'group', body: [{ id: 'draft' }] });
    expect(canvas.onEditStep).not.toHaveBeenCalled();
    expect(canvas.screen.findByTestId('canvas-move-cancel')).toBeNull();
    await canvas.screen.unmount();
  });

  it('shows the whole of a tall map with Fit, and leads back to the reading size', async () => {
    const { screen, press } = await renderCanvas(null);
    const map = screen.root.findAll((node) => typeof node.props.onLayout === 'function'
      && node.props.children?.type === WorkflowFlowView)[0]!;
    const frame = screen.root.findAll((node) => typeof node.props.onLayout === 'function'
      && node.props.children?.props?.children?.type === WorkflowFlowView)[0]!;
    const viewport = screen.findByTestId('canvas-viewport')!;
    const layout = (width: number, height: number) => ({ nativeEvent: { layout: { width, height, x: 0, y: 0 } } });
    await act(async () => {
      viewport.props.onLayout?.(layout(800, 900));
      frame.props.onLayout(layout(800, 1300));
      map.props.onLayout(layout(800, 1300));
    });
    const readZoom = () => screen.findByTestId('canvas-zoom')?.props.accessibilityLabel.split(',')[0];
    const readPercent = () => Number(/"percent":(\d+)/.exec(readZoom())?.[1]);
    expect(readPercent()).toBe(100);
    await press('canvas-zoom-fit');
    const fitted = readZoom();
    expect(readPercent()).toBeLessThan(100);
    expect(1300 * readPercent() / 100).toBeLessThanOrEqual(900);
    // As large as the whole map allows: one more percent wouldn't fit between the page's 40 above and the zoom's 80 below.
    expect(1300 * (readPercent() + 1) / 100).toBeGreaterThan(900 - 40 - 80);
    await press('canvas-zoom-fit');
    expect(readZoom()).toEqual(fitted);
    await press('canvas-zoom-in');
    await press('canvas-zoom-fit');
    expect(readZoom()).toEqual(fitted);
    await act(async () => map.props.onLayout(layout(800, 2100)));
    await press('canvas-zoom-fit');
    expect(readPercent()).toBeLessThan(50);
    expect(2100 * readPercent() / 100).toBeLessThanOrEqual(900);
    expect(screen.findByTestId('canvas-zoom-out')?.props.disabled).toBe(true);
    await press('canvas-zoom-in');
    expect(readPercent()).toBe(50);
    await press('canvas-zoom-fit');
    expect(readPercent()).toBeLessThan(50);
    await press('canvas-zoom');
    expect(readPercent()).toBe(100);
    await screen.unmount();
  });

  it('shows the configured Agent mark on the authored Canvas step', async () => {
    const configured = { ...definition, defaults: { agentTarget: {
      kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    } } } as const;
    const { screen } = await renderCanvas(null, undefined, undefined, undefined, configured);
    const marks = screen.findAllByType(AgentIcon);
    const agentCard = screen.findByTestId('canvas-node-fetch');
    expect(agentCard?.findAll(node => marks.includes(node)).map(mark => mark.props.agentId)).toEqual(['claude']);
    expect(screen.findByTestId('canvas-node-post')?.findAll(node => marks.includes(node))).toHaveLength(0);
  });

  it('shows the Repeat source and concurrency on the authored Canvas', async () => {
    const configured = createWorkflowDefinitionFixture({
      blocks: [
        { kind: 'step', id: 'fetch', name: 'Fetch open PRs', document: { text: 'Fetch PRs', references: [], attachments: [] },
          input: [], result: buildWorkflowResultFieldsContract([
            { name: 'web', required: true, type: 'list', itemType: 'text' },
          ]) },
        { kind: 'loop', id: 'repeat', name: 'For each web PR', body: [wait('review')],
          repetition: {
            kind: 'items', items: { kind: 'result', producer: { blockId: 'fetch', scope: { kind: 'current' } }, path: ['web'] },
            execution: 'parallel', failurePolicy: 'fail_stop', maxConcurrent: 2,
          } },
      ],
    });
    const { screen } = await renderCanvas(null, undefined, undefined, undefined, configured, { cardNames: true });
    const card = screen.findByTestId('canvas-node-repeat');
    expect(card?.props.accessibilityLabel).toContain('For each web PR');
    expect(screen.getTextContent()).toContain('workflows.page.inspector.forEachIn');
    expect(screen.getTextContent()).toContain('workflows.page.inspector.atATime');
  });

  it('marks only the Canvas card changed by the Agent', async () => {
    const { screen } = await renderCanvas(null, undefined, ['fetch']);
    const changed = screen.findHostByTestId('canvas-node-fetch');
    expect(changed).not.toBeNull();
    expect(screen.findHostByTestId('canvas-node-post')).not.toBeNull();
    expect(changed!.findAll((node) => node.props.testID === 'workflow-agent-change:fetch').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain('sideChat.agentEdit.changed');
    expect(screen.findHostByTestId('workflow-agent-change:post')).toBeNull();
  });

  it('reads a step\'s number inline in its title, with no chip beside the mark (LAB-PARITY D3)', async () => {
    const { screen } = await renderCanvas(null);
    const label = screen.findHostByTestId('canvas-node-fetch-label');
    expect(label?.findAll((node) => node.props.testID === 'canvas-node-fetch-label-ordinal'
      && String(node.props.children).trim() === '1').length).toBeGreaterThan(0);
    expect(screen.root.findAll((node) => node.props.testID === 'canvas-node-fetch-ordinal')).toHaveLength(0);
  });

  it('says under an Agent step\'s name what runs it, as its List card does (LAB-PARITY D3)', async () => {
    const { screen } = await renderCanvas(null);
    const engine = screen.findHostByTestId('canvas-node-fetch-engine');
    // No Agent is chosen in this draft, so the engine owner says so in its own words.
    expect(engine?.props.children).toBe('agentInput.agent.unselected');
    expect(screen.findHostByTestId('canvas-node-post-engine')).toBeNull();
    // A named step of another kind says what it is there; an unnamed one is already called that.
    expect(screen.findHostByTestId('canvas-node-post-kind')?.props.children).toBe('workflows.page.blocks.waitTitle');
    expect(screen.findHostByTestId('canvas-node-draft-kind')).toBeNull();
    expect(screen.findHostByTestId('canvas-run-provenance')).toBeNull();
  });

  it('keeps accepted Run statuses and the Wait kind mark after the draft order changes', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const previous = storage.getState();
    const runId = 'canvas-reordered-run';
    try {
      previous.applyWorkflowRunInvocationPage({
        runId, scope: dragScope, parentRevision: 1, mode: 'replace', nextCursor: null,
        invocations: [
          createWorkflowInvocationIndexFixture({ runId, id: 'root', lifecycle: 'running' }),
          createWorkflowInvocationIndexFixture({ runId, id: 'fetch-result', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'running' }),
          createWorkflowInvocationIndexFixture({ runId, id: 'post-result', parentRecordId: 'root', memberOrdinal: '2', sequence: '2', lifecycle: 'completed' }),
        ],
        invocationDetails: [],
      });
      const { screen } = await renderCanvas(null, runId, undefined, 'Run 2 in history');
      const { runStates } = screen.root.findByType(WorkflowFlowView).props;
      expect(runStates?.get('fetch')?.[0]?.lifecycle).toBe('running');
      expect(runStates?.get('post')?.[0]?.lifecycle).toBe('completed');
      const waitCard = screen.findByTestId('canvas-node-post');
      const kindMarks = waitCard?.findAllByType(Icon).filter(mark => mark.props.name === WORKFLOW_BLOCK_KIND_GLYPH.wait);
      expect(kindMarks).toHaveLength(1);
      expect(screen.findHostByTestId('canvas-run-provenance')?.props.children ?? '').toContain('Run 2 in history');
      expect(screen.findHostByTestId('canvas-node-fetch-engine')).not.toBeNull();
    } finally {
      await act(async () => storage.setState(previous));
    }
  });

  it('says on the debugged Run\'s cards what failed, on which attempt, and what was never reached', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const previous = storage.getState();
    const runId = 'canvas-debugged-run';
    try {
      previous.applyWorkflowRunInvocationPage({
        runId, scope: dragScope, parentRevision: 1, mode: 'replace', nextCursor: null,
        invocations: [
          createWorkflowInvocationIndexFixture({ runId, id: 'root', lifecycle: 'failed' }),
          createWorkflowInvocationIndexFixture({ runId, id: 'fetch-result', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'failed', attempt: '1' }),
        ],
        invocationDetails: [],
      });
      const shown = await renderCanvas(null, runId, undefined, undefined, definition, undefined, false, { unreachedLabel: 'Not reached' });
      expect(shown.screen.findHostByTestId('canvas-node-fetch-attempt')).not.toBeNull();
      expect(shown.screen.findHostByTestId('canvas-node-fetch-state')).not.toBeNull();
      expect(shown.screen.findHostByTestId('canvas-node-fetch-not-started')).toBeNull();
      expect(shown.screen.findHostByTestId('canvas-node-post-not-started')?.props.children).toBe('Not reached');
      expect(shown.screen.findHostByTestId('canvas-node-group-not-started')?.props.children).toBe('Not reached');
      // A test that has ended leaves the workflow open for its next step.
      expect(shown.screen.findByTestId('canvas-slot-root-0')).not.toBeNull();
      await shown.screen.unmount();
      // While a test runs, or a Run is debugged, the map draws that Run and offers no places between its steps.
      const only = await renderCanvas(null, runId, undefined, undefined, definition, undefined, false, { onlyRun: true });
      expect(only.screen.findHostByTestId('canvas-node-fetch-state')).not.toBeNull();
      expect(only.screen.findByTestId('canvas-slot-root-0')).toBeNull();
      expect(only.screen.findByTestId('canvas-grip-fetch')).toBeNull();
      await only.screen.unmount();
      // The last Run behind ordinary editing takes nothing away from the steps it never reached.
      const { screen } = await renderCanvas(null, runId);
      expect(screen.findHostByTestId('canvas-node-post-not-started')).toBeNull();
    } finally {
      await act(async () => storage.setState(previous));
    }
  });

  it('opens a pressed step in its editor directly, with no action bar to press first', async () => {
    const canvas = await renderCanvas('fetch');
    await canvas.press('canvas-node-fetch');
    expect(canvas.onSelectBlock).toHaveBeenLastCalledWith('fetch');
    expect(canvas.onEditStep).toHaveBeenLastCalledWith({ kind: 'prompt', blockId: 'fetch' });
    await canvas.press('canvas-node-group');
    expect(canvas.onEditStep).toHaveBeenLastCalledWith(expect.objectContaining({ blockId: 'group' }));
    // A selected step carries no floating Edit / Rename / Move bar: the card itself is the way in.
    for (const testID of ['canvas-edit-step', 'canvas-rename', 'canvas-move']) {
      expect(canvas.screen.root.findAll((node) => node.props.testID === testID)).toHaveLength(0);
    }
  });

  it('renames a step in place on a double-click and opens it a beat after a single click (C14)', async () => {
    const canvas = await renderCanvas(null);
    const click = async (testID: string, detail: number) => {
      const card = canvas.screen.root.find(
        (node) => node.props.testID === testID && typeof node.props.onPress === 'function',
      );
      await act(async () => card.props.onPress({ nativeEvent: { detail } }));
    };
    vi.useFakeTimers();
    try {
      await click('canvas-node-fetch', 1);
      await click('canvas-node-fetch', 2);
      await act(async () => { vi.advanceTimersByTime(1000); });
      // The double-click renames; the first click of it never opened the step.
      expect(canvas.onEditStep).not.toHaveBeenCalled();
      expect(canvas.screen.root.findAll((node) => node.props.testID === 'canvas-rename-fetch').length).toBeGreaterThan(0);
      await click('canvas-node-post', 1);
      expect(canvas.onEditStep).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(canvas.onEditStep).toHaveBeenLastCalledWith(expect.objectContaining({ blockId: 'post' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers Open, Rename, Duplicate and Delete from a step card\'s ⋯, Delete being one labelled edit Undo reverses (C16, C21)', async () => {
    const canvas = await renderCanvas(null);
    const choose = async (actionId: string) => {
      await canvas.screen.pressByTestIdAsync('canvas-node-fetch-actions');
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(canvas.screen.findByTestId(`canvas-node-fetch-actions-${actionId}`)).not.toBeNull();
      });
      await canvas.screen.pressByTestIdAsync(`canvas-node-fetch-actions-${actionId}`);
    };
    // The menu runs its action a frame after it closes, so each choice waits for what it does.
    const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
    await choose('rename');
    await settled(() => expect(canvas.screen.root.findAll((node) => node.props.testID === 'canvas-rename-fetch').length).toBeGreaterThan(0));
    await choose('open');
    await settled(() => expect(canvas.onEditStep).toHaveBeenLastCalledWith(expect.objectContaining({ blockId: 'fetch' })));
    await choose('duplicate');
    await settled(() => expect(canvas.changes.at(-1)?.draft.blocks).toHaveLength(definition.blocks.length + 1));
    // As in the List's menu: the step gets its own "If it fails" steps.
    await choose('addFailureSteps');
    await settled(() => expect(canvas.changes.at(-1)?.draft.blocks.find((block) => block.id === 'fetch'))
      .toMatchObject({ onFailure: { then: 'stop', steps: [{ kind: 'step' }] } }));
    await choose('remove');
    await settled(() => expect(canvas.changes.at(-1)?.draft.blocks.some((block) => block.id === 'fetch')).toBe(false));
    const removal = canvas.changes.at(-1);
    // The same labelled edit as the List's Remove, so the editor's Undo names it and puts the step back.
    expect(removal?.label).toMatch(/^workflows\.editor\.removedBlock/);
    expect(canvas.onBlockRemoved).toHaveBeenCalledWith(expect.objectContaining({ block: expect.objectContaining({ id: 'fetch' }) }));
  });

  it('draws a card\'s ⋯ as the lab does: a mark on every row, F2 beside Rename, and Delete set apart at the end (canvas-rename-menu)', async () => {
    const canvas = await renderCanvas(null);
    await canvas.screen.pressByTestIdAsync('canvas-node-fetch-actions');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const menu = await vi.waitFor(async () => {
      await act(async () => {});
      const found = canvas.screen.root.findAll((node) => node.type === DropdownMenu)
        .find((node) => node.props.items.some((item: { testID?: string }) => item.testID === 'canvas-node-fetch-actions-remove'));
      expect(found).toBeDefined();
      return found!;
    });
    const items = menu.props.items as readonly Readonly<{ id: string; title: string; icon?: unknown; shortcut?: string; category?: string }>[];
    expect(items.every((item) => item.icon != null)).toBe(true);
    expect(items.find((item) => item.id === 'rename')?.shortcut).toBe('F2');
    expect(items.at(-1)).toMatchObject({ id: 'remove', title: 'common.delete' });
    // Delete stands in its own section after a hairline; the other rows share one.
    expect(menu.props.separateCategories).toBe(true);
    expect(new Set(items.slice(0, -1).map((item) => item.category)).size).toBe(1);
    expect(items.at(-1)?.category).not.toBe(items[0]?.category);
  });

  it('ends the Starts card with Inputs, Defaults and Roles, each opening Workflow settings (C08)', async () => {
    const canvas = await renderCanvas(null);
    for (const part of ['inputs', 'defaults', 'roles']) {
      expect(canvas.screen.findByTestId(`canvas-starts-${part}`)).not.toBeNull();
    }
    await canvas.screen.pressByTestIdAsync('canvas-starts-roles');
    expect(canvas.onOpenSettings.mock.calls).toEqual([['roles']]);
  });

  it.each([false, true])('moves a step of a map that otherwise only reads, where the host still takes it (phone: %s)', async (phone) => {
    const move = { dragScope, offers: (blockId: string) => blockId === 'fetch',
      takes: (after: WorkflowEditorDraft, blockId: string) => blockId === 'fetch' && after.blocks.at(-1)?.id === 'fetch' };
    const canvas = await renderCanvas(null, undefined, undefined, undefined, undefined, undefined, phone, undefined, move);
    if (phone) {
      const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
      expect(canvas.screen.findHostByTestId('canvas-node-post-actions')).toBeNull();
      await canvas.screen.pressByTestIdAsync('canvas-node-fetch-actions');
      const menu = canvas.screen.root.findAllByType(DropdownMenu).find(node => node.props.items.some((item: { id: string }) => item.id === 'move'))!;
      expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['move']);
      await act(async () => menu.props.onSelect('move'));
      expect(canvas.screen.findByTestId('canvas-slot-root-2')).toBeNull();
      await canvas.screen.pressByTestIdAsync('canvas-slot-root-3');
    } else {
      const runtime = useEntityDragDropRuntime();
      const unregister = runtime.registerSource({ id: 'test-source:own', scope: dragScope, isCurrent: () => true,
        getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId: 'draft-1', blockId: 'fetch' }) });
      const open = runtime.getDestinations('test-source:own').filter(({ admission }) => admission.status === 'allowed');
      expect(open.map(({ targetId }) => targetId.split(':')[0])).toEqual(['canvas-slot-root-3']);
      await act(async () => { await runtime.perform('test-source:own', open[0]!.targetId); });
      unregister();
    }
    expect(canvas.ids()).toEqual(['group', 'post', 'fetch']);
    expect(canvas.changes).toMatchObject([{ label: 'workflows.editor.history.moveStep', edit: { kind: 'reordered', blockId: 'fetch' } }]);
    await canvas.screen.unmount();
  });


  it('moves an upcoming Run step between other steps inside a repetition', async () => {
    const runDefinition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'pieces', repetition: {
        kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
        items: { kind: 'literal', value: ['first piece', 'second piece', 'third piece'] },
      },
      body: ['source', 'step-1', 'gate', 'move', 'inspect', 'tail'].map(wait),
    }] } as never);
    const move = {
      dragScope,
      offers: (blockId: string) => blockId === 'move',
      takes: (after: WorkflowEditorDraft, blockId: string) => {
        const loop = after.blocks.find(block => block.id === 'pieces');
        return blockId === 'move' && loop?.kind === 'loop' && loop.body[2]?.id === 'move';
      },
    };
    const canvas = await renderCanvas(null, undefined, undefined, undefined, runDefinition, undefined, false, undefined, move);
    const runtime = useEntityDragDropRuntime();
    const sourceId = 'carried-wrap-step';
    const unregister = runtime.registerSource({ id: sourceId, scope: dragScope, isCurrent: () => true,
      getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId: 'draft-1', blockId: 'move' }) });
    try {
      const targets = runtime.getDestinations(sourceId).filter(({ admission }) => admission.status === 'allowed');
      expect(targets.map(({ targetId }) => targetId.split(':')[0])).toEqual(['canvas-slot-pieces-2']);
      await act(async () => { await runtime.perform(sourceId, targets[0]!.targetId); });
      const loop = canvas.changes[0]?.draft.blocks[0];
      expect(loop?.kind === 'loop' && loop.body.map(({ id }) => id))
        .toEqual(['source', 'step-1', 'move', 'gate', 'inspect', 'tail']);
    } finally {
      unregister();
      await canvas.screen.unmount();
    }
  });

  it('drops a carried step on a connection as one "Move step" edit and refuses a step from another draft', async () => {
    const canvas = await renderCanvas(null);
    const runtime = useEntityDragDropRuntime();
    const carry = (draftId: string, blockId: string) => {
      const id = `test-source:${draftId}:${blockId}`;
      const unregister = runtime.registerSource({
        id,
        scope: dragScope,
        getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId, blockId }),
        isCurrent: () => true,
      });
      return { id, unregister };
    };
    const slot = (sourceId: string, testID: string) =>
      runtime
        .getDestinations(sourceId)
        .find((destination) => destination.targetId.startsWith(`${testID}:`));

    const foreign = carry('draft-other', 'fetch');
    // Another draft's step is never a move here: the place refuses it, with a reason.
    expect(slot(foreign.id, 'canvas-slot-root-3')?.admission).toMatchObject({
      status: 'refused',
      reason: { code: 'workflow_block_other_draft' },
    });
    foreign.unregister();

    const own = carry('draft-1', 'fetch');
    // Its own connections leave it in place, so they take nothing.
    expect(slot(own.id, 'canvas-slot-root-0')).toBeUndefined();
    const target = slot(own.id, 'canvas-slot-root-3');
    expect(target?.admission.status).toBe('allowed');
    let outcome: unknown;
    await act(async () => {
      outcome = await runtime.perform(own.id, target!.targetId);
    });
    own.unregister();
    expect(outcome).toEqual({ status: 'applied' });
    expect(canvas.ids()).toEqual(['group', 'post', 'fetch']);
    expect(canvas.changes).toHaveLength(1);
    expect(canvas.changes[0]!.label).toBe('workflows.editor.history.moveStep');
    expect(canvas.onSelectBlock).toHaveBeenLastCalledWith('fetch');
  });

  it('offers no way on after a Finish that always ends its branch, and keeps the one before it', async () => {
    const branch = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'literal', value: true } },
      then: [{ kind: 'finish', id: 'stop', outcome: 'no_work' }], otherwise: [wait('review')],
    }] } as never);
    const { screen } = await renderCanvas(null, undefined, undefined, undefined, branch, { editableLists: true });
    const slot = (id: string) => screen.findByTestId(`canvas-slot-${id}`);
    expect(slot('gate#then-0')).not.toBeNull();
    expect(slot('gate#then-1')).toBeNull();
    expect(slot('gate#otherwise-1')).not.toBeNull();
  });

  it.each([false, true])('offers insertion before Always and the evaluator, and inside Always (populated: %s)', async (populated) => {
    const body = populated ? [wait('review')] : [];
    const authored = { version: 1 as const, inputs: [], defaults: {}, blocks: [
      { kind: 'group', id: 'group', body },
      {
        kind: 'loop', id: 'loop', body: populated ? [wait('prepare')] : [],
        repetition: {
          kind: 'evaluate', maxIterations: 3, history: 'latest',
          evaluator: {
            kind: 'step', id: 'judge', document: { text: 'Is the draft ready?', references: [], attachments: [] },
            input: [], result: { kind: 'decision', decisions: ['continue', 'stop'] },
          },
        },
      },
    ].map(block => WorkflowDraftBlockSchema.parse(block)) };
    const { screen } = await renderCanvas(null, undefined, undefined, undefined, authored, { editableLists: true });
    const slot = (id: string) => screen.findByTestId(`canvas-slot-${id}`);
    expect(slot(`group-${body.length}`)).not.toBeNull();
    expect(slot(`loop-${body.length}`)).not.toBeNull();
    expect(slot('group#always-0')).not.toBeNull();
    expect.soft(slot(`group-${body.length + 1}`) !== null, 'after Always').toBe(false);
    expect.soft(slot(`loop-${body.length + 1}`) !== null, 'after the evaluator').toBe(false);
    await screen.unmount();
  });

  it('says a configured retry apart from any observed attempt', async () => {
    const canvas = await renderCanvas(null);
    const chip = canvas.screen.root.find(
      (node) => node.props.testID === 'canvas-node-fetch-retry' && node.props.label !== undefined,
    );
    expect(chip.props.label).toBe('workflows.canvas.retryCount:{"count":2}');
    expect(canvas.screen.findHostByTestId('canvas-node-post-retry')).toBeNull();
  });
});
