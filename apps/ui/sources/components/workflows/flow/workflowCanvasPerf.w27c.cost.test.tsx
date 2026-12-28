import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import * as workflowDefinitionEditV1 from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { EntityDragItemV1Schema } from '@happier-dev/protocol/plugins/ui/entityDragDrop';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { renderScreen } from '@/dev/testkit';
import {
  createWorkflowDefinitionFixture,
  createWorkflowInvocationIndexFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { listWorkflowConditionValueOptions } from '../editor/workflowConditionValueOptions';
import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { WorkflowEditorCanvas } from './WorkflowEditorCanvas';
import { WorkflowFlowView } from './WorkflowFlowView';
import { projectWorkflowFlow } from './workflowFlowProjection';
import { WorkMapView } from '@/components/work/map/WorkMapView';

const counters = vi.hoisted(() => ({
  stepContextTranslations: 0,
  addMenuRenders: 0,
  workMapViewRenders: 0,
  presentNodeIdentities: new Set<unknown>(),
}));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => {
      if (key === 'workflows.a11y.stepContext') {
        counters.stepContextTranslations += 1;
      }
      return params ? `${key}:${JSON.stringify(params)}` : key;
    },
  }),
);
vi.mock('../editor/WorkflowAddBlockMenu', () => ({
  WorkflowAddBlockMenu: (props: { testID?: string }) => {
    counters.addMenuRenders += 1;
    return React.createElement('WorkflowAddBlockMenu', { testID: props.testID });
  },
}));
vi.mock('@/components/work/map/WorkMapView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/work/map/WorkMapView')>();
  return {
    ...actual,
    WorkMapView: (props: Parameters<typeof actual.WorkMapView>[0]) => {
      counters.workMapViewRenders += 1;
      if (props.presentNode) counters.presentNodeIdentities.add(props.presentNode);
      return actual.WorkMapView(props);
    },
  };
});

const dragScope = { serverId: 'home-w27c', accountId: 'account-w27c' } as const;

function createLargeWorkflowDefinition(stepCount = 50): WorkflowDefinitionV1 {
  const blocks: WorkflowBlock[] = Array.from({ length: stepCount }, (_, index) => ({
    kind: 'step',
    id: `step-${index + 1}`,
    name: `Step ${index + 1}`,
    document: { text: `Execute step ${index + 1}`, references: [], attachments: [] },
    input: [],
    result: {
      kind: 'json',
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          score: { type: 'number' },
          approved: { type: 'boolean' },
          status: { type: 'string' },
        },
      },
    },
    ...(index % 5 === 0 ? { retry: { maxAttempts: 3 } } : {}),
  })) as WorkflowBlock[];
  return createWorkflowDefinitionFixture({ blocks });
}

describe('W27-C workflow visual canvas & authoring V2 cost contracts', () => {
  it('bounds selection (20x) and zoom (10x) work on a 50-node canvas without re-rendering untouched slots or rebuilding structure/presentNode', async () => {
    const definition = createLargeWorkflowDefinition(50);
    const projection = projectWorkflowFlow(definition);
    const store = createWorkflowEditorReadable<WorkflowEditorDraft>(
      buildWorkflowEditorDraftFromDefinition({
        draftId: 'draft-50',
        name: 'Large workflow',
        definition,
      }),
    );

    const onChange = vi.fn();
    const onSelectBlock = vi.fn();
    const onEditStep = vi.fn();

    const renderElement = (selectedBlockId: string | null) => (
      <WorkflowEditorCanvas
        draftStore={store}
        projection={projection}
        definition={definition}
        onChange={onChange}
        selectedBlockId={selectedBlockId}
        onSelectBlock={onSelectBlock}
        onEditStep={onEditStep}
        triggers={null}
        result={null}
        runId={null}
        dragScope={dragScope}
        testIDPrefix="canvas50"
      />
    );

    const screen = await renderScreen(renderElement(null));

    // Reset baseline counters after initial mount.
    counters.stepContextTranslations = 0;
    counters.addMenuRenders = 0;
    counters.workMapViewRenders = 0;
    counters.presentNodeIdentities.clear();

    // 20 node selections on the 50-node canvas.
    for (let i = 1; i <= 20; i += 1) {
      await screen.update(renderElement(`step-${i}`));
    }

    const selectionStepContextCalls = counters.stepContextTranslations;
    const selectionAddMenuRenders = counters.addMenuRenders;
    const selectionPresentNodeIdentities = counters.presentNodeIdentities.size;

    expect(selectionStepContextCalls).toBe(0);
    expect(selectionAddMenuRenders).toBe(0);
    expect(selectionPresentNodeIdentities).toBeLessThanOrEqual(1);

    // 10 zoom interactions on the 50-node canvas.
    counters.stepContextTranslations = 0;
    counters.addMenuRenders = 0;
    counters.workMapViewRenders = 0;

    const zoomIn = () =>
      screen.root.find(
        (node) => node.props.testID === 'canvas50-zoom-in' && typeof node.props.onPress === 'function',
      );
    const zoomOut = () =>
      screen.root.find(
        (node) => node.props.testID === 'canvas50-zoom-out' && typeof node.props.onPress === 'function',
      );

    for (let i = 0; i < 5; i += 1) {
      await act(async () => zoomIn().props.onPress());
    }
    for (let i = 0; i < 5; i += 1) {
      await act(async () => zoomOut().props.onPress());
    }

    expect(counters.workMapViewRenders).toBe(0);
    expect(counters.addMenuRenders).toBe(0);
    expect(counters.stepContextTranslations).toBe(0);

    await screen.unmount();
  });

  it('performs 0 full-draft edits/clones, 0 Zod safeParse, and 0 JSON.stringify during 30 drag frames on a 50-node canvas', async () => {
    const definition = createLargeWorkflowDefinition(50);
    const projection = projectWorkflowFlow(definition);
    const store = createWorkflowEditorReadable<WorkflowEditorDraft>(
      buildWorkflowEditorDraftFromDefinition({
        draftId: 'draft-drag-50',
        name: 'Drag 50',
        definition,
      }),
    );

    const editSpy = vi.spyOn(workflowDefinitionEditV1, 'applyWorkflowDefinitionEditsV1');
    const safeParseSpy = vi.spyOn(EntityDragItemV1Schema, 'safeParse');

    const screen = await renderScreen(
      <WorkflowEditorCanvas
        draftStore={store}
        projection={projection}
        definition={definition}
        onChange={vi.fn()}
        selectedBlockId="step-1"
        onSelectBlock={vi.fn()}
        onEditStep={vi.fn()}
        triggers={null}
        result={null}
        runId={null}
        dragScope={dragScope}
        testIDPrefix="drag50"
      />,
    );

    try {
      // Carry a step by pointer through the mounted canvas runtime (evaluates all 51 connection slots).
      editSpy.mockClear();
      const mounted = useEntityDragDropRuntime();
      const unregisterHeld = mounted.registerSource({
        id: 'w27c-held-step',
        scope: dragScope,
        getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId: 'draft-drag-50', blockId: 'step-1' }),
        isCurrent: () => true,
      });
      let held: ReturnType<typeof mounted.begin> = null;
      await act(async () => { held = mounted.begin('w27c-held-step', 'pointer'); });
      expect(held).not.toBeNull();
      expect(editSpy).toHaveBeenCalledTimes(0);
      await act(async () => held!.cancel());
      unregisterHeld();

      const runtime = createEntityDragDropRuntime();
      const bounds = { x: 0, y: 0, width: 200, height: 200 };
      const unregisterSource = runtime.registerSource({
        id: 'src-1',
        scope: dragScope,
        getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId: 'draft-drag-50', blockId: 'step-1' }),
        isCurrent: () => true,
        describe: () => ({ title: 'Step 1' }),
        getBounds: () => bounds,
      });
      const unregisterTarget = runtime.registerTarget({
        id: 'tgt-25',
        scope: dragScope,
        acceptedKinds: ['workflow-block'],
        getBounds: () => bounds,
        resolve: () => ({
          status: 'allowed',
          effect: {
            actionId: 'workflows.editor.internal.moveBlock',
            input: { draftId: 'draft-drag-50', blockId: 'step-1' },
            preview: { verb: 'Move', target: 'Step 1', glyph: 'move' },
          },
        }),
        execute: async () => ({ status: 'applied' }),
      });

      const carry = runtime.begin('src-1', 'pointer');
      expect(carry).not.toBeNull();

      safeParseSpy.mockClear();
      const stringifySpy = vi.spyOn(JSON, 'stringify');
      try {
        for (let frame = 1; frame <= 30; frame += 1) {
          carry!.move({ x: 10 + frame, y: 20 + frame });
        }
        expect(safeParseSpy).toHaveBeenCalledTimes(0);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
      } finally {
        stringifySpy.mockRestore();
        carry!.cancel();
        unregisterTarget();
        unregisterSource();
      }

      // Also verify resolving destinations on the mounted canvas runtime invokes 0 full-draft edits.
      const realmRuntime = useEntityDragDropRuntime();
      const sourceId = 'w27c-probe-source';
      const unregisterProbe = realmRuntime.registerSource({
        id: sourceId,
        scope: dragScope,
        getItem: () => ({ kind: 'workflow-block', scope: dragScope, draftId: 'draft-drag-50', blockId: 'step-1' }),
        isCurrent: () => true,
      });
      editSpy.mockClear();
      const destinations = realmRuntime.getDestinations(sourceId);
      unregisterProbe();
      expect(destinations.length).toBeGreaterThanOrEqual(45);
      expect(editSpy).toHaveBeenCalledTimes(0);
    } finally {
      editSpy.mockRestore();
      safeParseSpy.mockRestore();
      await screen.unmount();
    }
  });

  it('retains untouched 49/50 node slots and triggers 0 slot re-renders across 10 live single-step run-status ticks', async () => {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const previous = storage.getState();
    const definition = createLargeWorkflowDefinition(50);
    const projection = projectWorkflowFlow(definition);
    const store = createWorkflowEditorReadable<WorkflowEditorDraft>(
      buildWorkflowEditorDraftFromDefinition({
        draftId: 'draft-live-50',
        name: 'Live 50',
        definition,
      }),
    );
    const runId = 'w27c-live-run-50';

    const makeInvocations = (completedThrough: number) => [
      createWorkflowInvocationIndexFixture({ runId, id: 'root', lifecycle: 'running', contentRevision: String(completedThrough) }),
      ...Array.from({ length: 50 }, (_, index) =>
        createWorkflowInvocationIndexFixture({
          runId,
          id: `inv-${index + 1}`,
          parentRecordId: 'root',
          memberOrdinal: String(index),
          sequence: String(index + 1),
          lifecycle: index < completedThrough ? 'completed' : index === completedThrough ? 'running' : 'pending',
          contentRevision: index === completedThrough || index === completedThrough - 1 ? String(completedThrough) : '0',
        }),
      ),
    ];

    try {
      previous.applyWorkflowRunInvocationPage({
        runId,
        scope: dragScope,
        parentRevision: 1,
        mode: 'replace',
        nextCursor: null,
        invocations: makeInvocations(0),
        invocationDetails: [],
      });

      const screen = await renderScreen(
        <WorkflowEditorCanvas
          draftStore={store}
          projection={projection}
          definition={definition}
          onChange={vi.fn()}
          selectedBlockId={null}
          onSelectBlock={vi.fn()}
          onEditStep={vi.fn()}
          triggers={null}
          result={null}
          runId={runId}
          runDefinition={definition}
          runScope={dragScope}
          dragScope={dragScope}
          testIDPrefix="live50"
        />,
      );

      counters.stepContextTranslations = 0;
      counters.addMenuRenders = 0;

      const untouchedNode = projection.nodesById.get('step-50')!;
      const readUntouchedStatus = () => {
        const flowView = screen.root.findByType(WorkMapView);
        return flowView.props.renderStatus?.(untouchedNode);
      };
      const readUntouchedLeading = () => {
        const flowView = screen.root.findByType(WorkMapView);
        return flowView.props.renderLeading?.(untouchedNode);
      };
      const initialUntouchedStatus = readUntouchedStatus();
      const initialUntouchedLeading = readUntouchedLeading();

      for (let tick = 1; tick <= 10; tick += 1) {
        await act(async () => {
          storage.getState().applyWorkflowRunInvocationPage({
            runId,
            scope: dragScope,
            parentRevision: tick + 1,
            mode: 'replace',
            nextCursor: null,
            invocations: makeInvocations(tick),
            invocationDetails: [],
          });
        });
        expect(readUntouchedStatus()).toBe(initialUntouchedStatus);
        expect(readUntouchedLeading()).toBe(initialUntouchedLeading);
      }

      expect(counters.stepContextTranslations).toBe(0);
      expect(counters.addMenuRenders).toBe(0);
      expect(screen.root.findByType(WorkflowFlowView).props.runStates?.get('step-10')?.[0]?.lifecycle).toBe('completed');
      expect(screen.root.findByType(WorkflowFlowView).props.runStates?.get('step-11')?.[0]?.lifecycle).toBe('running');

      await screen.unmount();
    } finally {
      await act(async () => storage.setState(previous));
    }
  });

  it('lists condition/input value options in O(N) without per-field findWorkflowBlock tree walks on a 50-step workflow', () => {
    const definition = createLargeWorkflowDefinition(50);
    const draft = buildWorkflowEditorDraftFromDefinition({
      draftId: 'draft-io-50',
      name: 'IO 50',
      definition,
    });
    const findSpy = vi.spyOn(workflowDefinitionEditV1, 'findWorkflowBlock');
    try {
      for (let i = 0; i < 10; i += 1) {
        const options = listWorkflowConditionValueOptions(draft, 'step-50');
        expect(options.length).toBeGreaterThan(200);
      }
      expect(findSpy).toHaveBeenCalledTimes(0);
    } finally {
      findSpy.mockRestore();
    }
  });
});
