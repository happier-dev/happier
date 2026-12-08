import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderScreen } from '@/dev/testkit';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';

import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop';

import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { WorkflowEditorCanvas } from './WorkflowEditorCanvas';
import { WorkflowFlowView } from './WorkflowFlowView';
import { projectWorkflowFlow } from './workflowFlowProjection';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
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
    wait('post'),
  ],
} as never);

const dragScope = { serverId: 'home-a', accountId: 'account-a' } as const;

async function renderCanvas(selectedBlockId: string | null, inspectedRun?: NonNullable<React.ComponentProps<typeof WorkflowEditorCanvas>['runId']>) {
  const store = createWorkflowEditorReadable<WorkflowEditorDraft>(
    buildWorkflowEditorDraftFromDefinition({ draftId: 'draft-1', name: 'Weekly triage', definition }),
  );
  const draftDefinition = inspectedRun ? { ...definition, blocks: [...definition.blocks].reverse() } : definition;
  const changes: {
    draft: WorkflowEditorDraft;
    label?: string;
    committed?: boolean;
  }[] = [];
  const onCommitChange = vi.fn();
  const onSelectBlock = vi.fn();
  const screen = await renderScreen(
    <WorkflowEditorCanvas
      draftStore={store}
      projection={projectWorkflowFlow(draftDefinition)}
      definition={draftDefinition}
      onChange={(next, label, committed) => {
        store.set(next);
          changes.push({ draft: next, label, committed });
      }}
      onCommitChange={onCommitChange}
      selectedBlockId={selectedBlockId}
      onSelectBlock={onSelectBlock}
      onEditStep={vi.fn()}
      triggers={null}
      result={null}
      runId={inspectedRun ?? null}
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
    ids: () => store.get().blocks.map((block) => block.id),
  };
}

describe('workflow canvas authoring', () => {
  it('keeps accepted Run statuses on their step IDs after the draft order changes', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const previous = storage.getState();
    const runId = 'canvas-reordered-run';
    try {
      previous.applyWorkflowRunInvocationPage({
        runId, scope: dragScope, parentRevision: 1, mode: 'replace', nextCursor: null,
        invocations: [
          createWorkflowInvocationIndexFixture({ runId, id: 'root', lifecycle: 'running' }),
          createWorkflowInvocationIndexFixture({ runId, id: 'fetch-result', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'completed' }),
          createWorkflowInvocationIndexFixture({ runId, id: 'post-result', parentRecordId: 'root', memberOrdinal: '2', sequence: '2', lifecycle: 'waiting_for_review' }),
        ],
        invocationDetails: [],
      });
      const { screen } = await renderCanvas(null, runId);
      const { runStates } = screen.root.findByType(WorkflowFlowView).props;
      expect(runStates.get('fetch')?.[0]?.lifecycle).toBe('completed');
      expect(runStates.get('post')?.[0]?.lifecycle).toBe('waiting_for_review');
    } finally {
      await act(async () => storage.setState(previous));
    }
  });

  it('moves the selected step to a connection with one edit, without a drag', async () => {
    const canvas = await renderCanvas('fetch');
    await canvas.press('canvas-move');
    // The step's own connections would leave it in place, so they take nothing.
    expect(
      canvas.screen.root.findAll(
        (node) => node.props.testID === 'canvas-slot-root-0',
      ),
    ).toHaveLength(0);
    await canvas.press('canvas-slot-root-3');
    expect(canvas.ids()).toEqual(['group', 'post', 'fetch']);
    expect(canvas.changes).toHaveLength(1);
    expect(canvas.changes[0]!.label).toBe('workflows.editor.history.moveStep');
    expect(canvas.onSelectBlock).toHaveBeenLastCalledWith('fetch');
    // The carry ends with the move: the connections are (+) again.
    expect(
      canvas.screen.root.findAll(
        (node) => node.props.testID === 'canvas-cancel-move',
      ),
    ).toHaveLength(0);
  });

  it("moves a step into a group through the group's own connection", async () => {
    const canvas = await renderCanvas('post');
    await canvas.press('canvas-move');
    await canvas.press('canvas-slot-group-0');
    expect(canvas.ids()).toEqual(['fetch', 'group']);
    const group = canvas.changes[0]!.draft.blocks[1] as Extract<
      WorkflowEditorDraft['blocks'][number],
      { kind: 'group' }
    >;
    expect(group.body.map((block) => block.id)).toEqual(['post', 'draft']);
  });

  it('renames the step in place through the draft rename and commits when it is left', async () => {
    const canvas = await renderCanvas('draft');
    await canvas.press('canvas-rename');
    const field = canvas.screen.root.find(
      (node) =>
        node.props.testID === 'canvas-rename-draft' &&
        typeof node.props.onChangeText === 'function',
    );
    await act(async () => field.props.onChangeText('Draft notes'));
    expect(canvas.changes.at(-1)!.draft.blocks[1]).toMatchObject({
      body: [{ id: 'draft', name: 'Draft notes' }],
    });
    expect(canvas.changes.at(-1)!.committed).toBe(false);
    await act(async () => field.props.onBlur());
    expect(canvas.onCommitChange).toHaveBeenCalledTimes(1);
    expect(
      canvas.screen.root.findAll(
        (node) => node.props.testID === 'canvas-rename-draft',
      ),
    ).toHaveLength(0);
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

  it('says a configured retry apart from any observed attempt', async () => {
    const canvas = await renderCanvas(null);
    const chip = canvas.screen.root.find(
      (node) => node.props.testID === 'canvas-node-fetch-retry',
    );
    expect(chip.props.label).toBe('workflows.canvas.retryCount:{"count":2}');
    expect(
      canvas.screen.root.findAll(
        (node) => node.props.testID === 'canvas-node-post-retry',
      ),
    ).toHaveLength(0);
  });
});
