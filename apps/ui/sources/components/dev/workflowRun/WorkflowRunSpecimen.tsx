import * as React from 'react';
import { resolveWorkflowRunReuseAvailability } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { t } from '@/text';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { renderDiscussionContextBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import {
  WorkflowProgressEnvelopeV1Schema,
  type WorkflowProgressEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import {
  createWorkflowDefinitionFixture,
  createWorkflowInvocationIndexFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { projectWorkflowRunFailure } from '@/components/workflows/run/workflowRunDetailPresentation';
import { createWorkflowRunItemsFixture } from '@/dev/testkit/fixtures/workflowRunItemsFixture';
import {
  WorkflowRunContent,
  type WorkflowRunDetailView,
} from '@/components/workflows/run/WorkflowRunContent';

/**
 * Dev-only specimen of Run detail (workflows lab run-R1), rendered through the real Run owners with
 * schema-parsed Run, invocation and progress records. It reaches states a QA stack cannot produce on
 * demand: a step that failed with a typed code, a succeeded Run whose step retains an older reason, and
 * an Action that failed before dispatch because its target Machine was offline (the coordinator's
 * `machine_unavailable` cause and message, WF-PREDISPATCH-1110), with Run again offered.
 * And an interrupted Run whose cloud computer sleeps, whose one way on is Retry.
 * And a paused Run whose cloud computer, made for only this Run, keeps using hours.
 * And an interrupted Run whose step can go on two ways, and a step tried again: its first attempt keeps its failure and
 * what it was told about the Session, and a measurement that gave no number.
 * `?scene=failed|succeeded|offline|asleep|paused|interrupted|retried`. No RPC is issued.
 */
export type WorkflowRunSpecimenScene = 'failed' | 'succeeded' | 'offline' | 'asleep' | 'paused' | 'interrupted' | 'retried';

const NOT_PREPARED = { kind: 'unavailable', reason: 'recovery_not_prepared' } as const;

const definition = createWorkflowDefinitionFixture({
  blocks: [
    {
      kind: 'step',
      id: 'gather',
      name: 'Gather changes',
      document: {
        text: 'Collect closed issues and commits since 0.2',
        references: [],
        attachments: [],
      },
      input: [],
      result: { kind: 'text' },
    },
    {
      kind: 'step',
      id: 'tests',
      name: 'Run test suite',
      document: {
        text: 'Run the full test suite and report whether it passed',
        references: [],
        attachments: [],
      },
      input: [],
      result: { kind: 'text' },
    },
    {
      kind: 'step',
      id: 'publish',
      name: 'Publish summary',
      document: {
        text: 'Publish the release summary',
        references: [],
        attachments: [],
      },
      input: [],
      result: { kind: 'text' },
    },
  ],
});

/**
 * Every Run has one root invocation; its steps are its members. Without it each step projects
 * as the Run itself and every Activity row reads "Untitled run".
 */
function rootInvocation(lifecycle: 'completed' | 'failed' | 'running' | 'needs_attention') {
  return createWorkflowInvocationIndexFixture({
    id: 'inv-root',
    sequence: '0',
    memberOrdinal: '0',
    lifecycle,
  });
}

const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({
  kind: 'happier.workflow-progress.v1',
  invocationPath: { blockId: '$root', scope: [] },
  blockKind: 'root',
  attempt: '0',
  logicalInvocationRecordId: 'inv-root',
});

function progress(
  blockId: string,
  invocationId: string,
  extra: Readonly<Record<string, unknown>> = {},
): WorkflowProgressEnvelopeV1 {
  return WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    invocationPath: { blockId, scope: [] },
    blockKind: 'step',
    attempt: '0',
    logicalInvocationRecordId: invocationId,
    ...extra,
  });
}

const offlineDefinition = createWorkflowDefinitionFixture({
  blocks: [
    {
      kind: 'action',
      id: 'close-preview',
      name: 'Close preview',
      actionId: 'deployments.teardown',
      input: {},
    },
  ],
});

function offlineSceneData() {
  return {
    run: createWorkflowRunSummaryFixture({
      id: 'run-specimen-offline',
      state: 'failed',
      workflowCustodyState: 'settled',
      availability: { pause: false, cancel: false },
    }),
    invocations: [
      rootInvocation('failed'),
      createWorkflowInvocationIndexFixture({
        id: 'inv-close',
        parentRecordId: 'inv-root',
        sequence: '1',
        memberOrdinal: '0',
        lifecycle: 'failed',
      }),
    ],
    byId: new Map<string, WorkflowProgressEnvelopeV1>([
      ['inv-root', rootProgress],
      [
        'inv-close',
        WorkflowProgressEnvelopeV1Schema.parse({
          kind: 'happier.workflow-progress.v1',
          invocationPath: { blockId: 'close-preview', scope: [] },
          blockKind: 'action',
          attempt: '0',
          logicalInvocationRecordId: 'inv-close',
          reason: {
            code: 'machine_unavailable',
            message: "The target Machine was offline; Retry when it's back.",
          },
        }),
      ],
    ]),
  };
}

const asleepDefinition = createWorkflowDefinitionFixture({
  blocks: [{ kind: 'action', id: 'command', name: 'Run a command', actionId: 'machine.command.run', input: {} }],
});

function asleepSceneData() {
  return {
    run: createWorkflowRunSummaryFixture({
      id: 'run-specimen-asleep',
      state: 'interrupted',
      workflowCustodyState: 'settled',
      availability: { pause: false, cancel: true },
    }),
    invocations: [
      rootInvocation('needs_attention'),
      createWorkflowInvocationIndexFixture({ id: 'inv-command', parentRecordId: 'inv-root', sequence: '1', memberOrdinal: '0',
        lifecycle: 'failed' }),
    ],
    byId: new Map<string, WorkflowProgressEnvelopeV1>([
      ['inv-root', rootProgress],
      ['inv-command', progress('command', 'inv-command', { blockKind: 'action',
        reason: { code: 'command_failed', message: 'The command failed.' } })],
    ]),
  };
}

function pausedSceneData() {
  return {
    run: createWorkflowRunSummaryFixture({
      id: 'run-specimen-paused',
      state: 'paused',
      availability: { pause: false, cancel: true, resumeBoundary: true },
    }),
    invocations: [
      rootInvocation('running'),
      createWorkflowInvocationIndexFixture({ id: 'inv-gather', parentRecordId: 'inv-root', sequence: '1', memberOrdinal: '0',
        lifecycle: 'completed' }),
    ],
    byId: new Map<string, WorkflowProgressEnvelopeV1>([
      ['inv-root', rootProgress],
      ['inv-gather', progress('gather', 'inv-gather', { result: 'Found 500 closed issues and 1,284 commits.' })],
    ]),
  };
}

const goalDefinition = createWorkflowDefinitionFixture({
  blocks: [
    { kind: 'action', id: 'keep', name: 'Keep the result', actionId: 'machine.command.run', input: {} },
    { kind: 'step', id: 'check', name: 'Check progress', document: { text: 'Check the goal and the most recent turn.', references: [], attachments: [] },
      input: [{ kind: 'session_context', recentTurns: 1 }], result: { kind: 'text' } },
  ],
});

const UNREADABLE_ANSWER = { code: 'invalid_output', message: 'Agent output did not match the required result contract (not_json).' };

/** What the coordinator seals once a step's input was handed over: its words, then each value with its reference. */
function handedOver(text: string, values: readonly Readonly<{ reference: WorkflowValueReference; value: JsonValue }>[]) {
  return { document: { text, references: [], attachments: [] }, input: values.map(({ value }) => value),
    renderedText: `${text}\n\n${renderDiscussionContextBlockV1(values.flatMap(({ reference, value }) => [
      { kind: 'host_reference_metadata' as const, text: JSON.stringify({ reference }) },
      { author: { kind: 'agent_session' as const, displayName: 'Workflow' }, text: JSON.stringify(value) },
    ]))}` };
}

function interruptedSceneData() {
  return {
    run: createWorkflowRunSummaryFixture({ id: 'run-specimen-interrupted', state: 'interrupted', availability: { pause: false, cancel: true } }),
    invocations: [
      rootInvocation('needs_attention'),
      createWorkflowInvocationIndexFixture({ id: 'inv-check', parentRecordId: 'inv-root', sequence: '1', memberOrdinal: '1', lifecycle: 'failed' }),
    ],
    byId: new Map<string, WorkflowProgressEnvelopeV1>([
      ['inv-root', rootProgress],
      ['inv-check', progress('check', 'inv-check', { reason: UNREADABLE_ANSWER,
        input: handedOver('Check the goal and the most recent turn.', [{ reference: { kind: 'session_context', recentTurns: 1 },
          value: { usage: { kind: 'unavailable' }, turns: [], truncated: false } }]) })],
    ]),
  };
}

function retriedSceneData() {
  const { run, invocations, byId } = interruptedSceneData();
  return {
    run: { ...run, id: 'run-specimen-retried', state: 'running' as const },
    invocations: [
      rootInvocation('running'),
      { ...invocations[1]!, lifecycle: 'superseded' as const },
      createWorkflowInvocationIndexFixture({ id: 'inv-check-2', parentRecordId: 'inv-root', sequence: '2', memberOrdinal: '1', attempt: '1', lifecycle: 'running' }),
    ],
    byId: new Map<string, WorkflowProgressEnvelopeV1>([
      ...byId,
      ['inv-check', progress('check', 'inv-check', { reason: UNREADABLE_ANSWER,
        input: handedOver('Check the goal and the most recent turn.', [
          { reference: { kind: 'session_context', recentTurns: 1 }, value: { usage: { kind: 'accounted', tokensUsed: 18_420 }, truncated: true,
            goal: { id: 'goal', kind: 'goal', origin: 'vendor', status: 'active', title: 'Every price in the shop matches the list', updatedAt: 1 },
            turns: [{ initiator: 'user', text: 'Fix the glaze prices first.\n\nI changed **12 prices**. Two still differ: the large bowl and the tea set.' }] } },
          { reference: { kind: 'result', producer: { blockId: 'keep', scope: { kind: 'current' } }, path: [] },
            value: { reading: { kind: 'unavailable', reason: 'malformed_report' } } },
        ]) })],
      ['inv-check-2', progress('check', 'inv-check-2', { attempt: '1', previousAttemptRecordId: 'inv-check' })],
    ]),
  };
}

/** Each invocation belongs to its scene's Run, as the Run read returns them, so Activity reads its own rows. */
function sceneData(scene: WorkflowRunSpecimenScene) {
  const data = sceneRecords(scene);
  return { ...data, invocations: data.invocations.map((invocation) => ({ ...invocation, runId: data.run.id })) };
}

function sceneRecords(scene: WorkflowRunSpecimenScene) {
  if (scene === 'offline') return offlineSceneData();
  if (scene === 'asleep') return asleepSceneData();
  if (scene === 'paused') return pausedSceneData();
  if (scene === 'interrupted') return interruptedSceneData();
  if (scene === 'retried') return retriedSceneData();
  const failed = scene === 'failed';
  const invocations = [
    rootInvocation(failed ? 'failed' : 'completed'),
    createWorkflowInvocationIndexFixture({
      id: 'inv-gather',
      parentRecordId: 'inv-root',
      sequence: '1',
      memberOrdinal: '0',
      lifecycle: 'completed',
    }),
    createWorkflowInvocationIndexFixture({
      id: 'inv-tests',
      parentRecordId: 'inv-root',
      sequence: '2',
      memberOrdinal: '1',
      lifecycle: failed ? 'failed' : 'completed',
    }),
    createWorkflowInvocationIndexFixture({
      id: 'inv-publish',
      parentRecordId: 'inv-root',
      sequence: '3',
      memberOrdinal: '2',
      lifecycle: failed ? 'skipped' : 'completed',
    }),
  ];
  const byId = new Map<string, WorkflowProgressEnvelopeV1>([
    ['inv-root', rootProgress],
    [
      'inv-gather',
      progress('gather', 'inv-gather', {
        result: 'Found 500 closed issues and 1,284 commits.',
      }),
    ],
    [
      'inv-tests',
      progress(
        'tests',
        'inv-tests',
        failed
          ? {
              reason: {
                code: 'result_contract_violation',
                message:
                  'The step finished, but its result was missing the required field Passed, so later steps couldn’t use it.',
              },
            }
          : // A succeeded step that still carries an older attempt's reason (FX-51's stale storage_unavailable).
            ({
              result: '1,904 tests ran; all passed.',
              reason: {
                code: 'storage_unavailable',
                message: 'The Run store could not be written.',
              },
            }),
      ),
    ],
    [
      'inv-publish',
      progress(
        'publish',
        'inv-publish',
        failed
          ? { reason: { code: 'condition_false' } }
          : ({ result: 'Published.' }),
      ),
    ],
  ]);
  return {
    run: createWorkflowRunSummaryFixture({
      id: `run-specimen-${scene}`,
      state: failed ? 'failed' : 'succeeded',
      workflowCustodyState: 'settled',
      availability: { pause: false, cancel: false },
    }),
    invocations,
    byId,
  };
}

export function WorkflowRunSpecimen(
  props: Readonly<{ scene: WorkflowRunSpecimenScene }>,
) {
  const data = React.useMemo(() => sceneData(props.scene), [props.scene]);
  // The real route publishes its exact invocation reads before Content renders; Activity reads that same keyed
  // owner, so the specimen publishes its fixture there too (opened rows carry their progress).
  const scope = useActiveServerAccountScope(null);
  React.useLayoutEffect(() => {
    getStorage().getState().applyWorkflowRunInvocationPage({ runId: data.run.id, scope,
      invocations: data.invocations.map((index) => {
        const progress = data.byId.get(index.id);
        return progress === undefined ? index : { ...index, opened: { index, progress, parentRevision: data.run.revision } };
      }),
      mode: 'replace', nextCursor: null, parentRevision: data.run.revision });
  }, [data, scope]);
  const offline = props.scene === 'offline';
  const asleep = props.scene === 'asleep';
  const paused = props.scene === 'paused';
  const goal = props.scene === 'interrupted' || props.scene === 'retried';
  const recoveryAvailability = { reattach: NOT_PREPARED, retry: { kind: 'available' as const, causalInvocationIds: ['inv-check'] },
    continueSameConversation: { kind: 'available' as const }, continueFreshAgent: { kind: 'available' as const }, restoreWorkspace: NOT_PREPARED };
  const interruptedStep = props.scene !== 'interrupted' ? undefined : data.invocations.find((row) => row.id === 'inv-check');
  const [selected, setSelected] = React.useState<string | null>(
    offline ? 'inv-close' : asleep ? 'inv-command' : paused ? 'inv-gather' : props.scene === 'interrupted' ? null : props.scene === 'retried' ? 'inv-check' : 'inv-tests',
  );
  const [view, setView] = React.useState<WorkflowRunDetailView>('activity');
  return (
    <View testID="workflow-run-specimen" style={styles.root}>
      <WorkflowRunContent
        active={false}
        run={data.run}
        title={offline ? 'Close preview pr-482' : asleep ? 'Ask command' : goal ? 'Keep going until done' : 'Prepare the 0.3 release'}
        machineName={asleep || paused ? 'B cloud · f7dd' : 'MacBook Pro'}
        machineReachable={!offline && !asleep}
        {...(asleep ? {
          machineStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: t('managedPower.asleep'), glyph: 'pause' } as const,
          waitingMachine: { title: '', tone: 'neutral', action: { label: t('workflows.recovery.retry'), onPress: () => {} } } as const,
          onCancel: () => {},
        } : {})}
        {...(interruptedStep ? { onCancel: () => {}, onRetrySameConversation: () => {}, onRetryFreshAgent: () => {},
          selectedInvocationRecoveryAvailability: selected === 'inv-check' ? recoveryAvailability : null,
          failurePresentation: projectWorkflowRunFailure({ run: data.run, invocation: interruptedStep, progress: data.byId.get('inv-check') ?? null,
            machineHomeDirectory: null, structure: new Map(), projection: null, recoveryAvailability }) } : {})}
        {...(paused ? { ownComputerHours: { kind: 'home', size: 'small' } as const, onResume: () => {}, onCancel: () => {} } : {})}
        definition={offline ? offlineDefinition : goal ? goalDefinition : asleep ? asleepDefinition : definition}
        invocations={data.invocations}
        invocationsLoaded
        invocationHistoryComplete
        firstFailedInvocationId={
          offline ? 'inv-close' : asleep ? 'inv-command' : props.scene === 'interrupted' ? 'inv-check' : props.scene === 'failed' ? 'inv-tests' : null
        }
        firstFailedInvocationResolution="resolved"
        selectedInvocationId={selected}
        selectedInvocationProgress={
          selected === null ? null : (data.byId.get(selected) ?? null)
        }
        invocationProgressById={data.byId}
        onSelectInvocation={setSelected}
        onDeselectInvocation={() => setSelected(null)}
        view={view}
        onChangeView={setView}
        // The offline scene offers Run again exactly when the Run-again owner would: never while its Machine is away.
        {...(offline && resolveWorkflowRunReuseAvailability({ run: data.run, canEdit: true, hasAcceptedContext: true,
          machineReachable: !offline }).canRepeatExactly ? { onRunAgain: () => {} } : {})}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.surface.base },
}));

/** A Run over 240 pieces: `items` half an hour in, `items-reading` while older pages are still away, `items-ended` stopped early. */
export function WorkflowRunItemsSpecimen(props: Readonly<{ scene: 'items' | 'items-reading' | 'items-ended' }>) {
  const data = React.useMemo(() => createWorkflowRunItemsFixture({
    total: 240,
    states: Array.from({ length: props.scene === 'items-reading' ? 60 : 206 }, (_, index) => (
      index === 31 || index === 118 ? 'failed' : index === 77 || index === 140 || index === 141 ? (props.scene === 'items-ended' ? 'cancelled' : 'waiting_for_review')
        : index < 196 ? 'completed' : props.scene === 'items-ended' ? 'cancelled' : 'running')),
    ...(props.scene === 'items-ended' ? { runState: 'cancelled' as const } : {}),
  }), [props.scene]);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [view, setView] = React.useState<WorkflowRunDetailView>('items');
  return (
    <View testID="workflow-run-specimen" style={styles.root}>
      <WorkflowRunContent active={false} run={data.run} title="Translate the shop" machineName="Nora’s laptop" machineReachable
        definition={data.definition} invocations={data.invocations} invocationsLoaded
        invocationHistoryComplete={props.scene !== 'items-reading'} firstFailedInvocationId={null} firstFailedInvocationResolution="resolved"
        invocationEvidenceById={data.invocationEvidenceById} canInspectExecution
        {...(props.scene === 'items-reading' ? { onLoadMoreInvocations: () => {} } : {})}
        selectedInvocationId={selected}
        selectedInvocationProgress={selected === null ? null : data.invocationEvidenceById.get(selected)?.progress ?? null}
        onSelectInvocation={setSelected} onDeselectInvocation={() => setSelected(null)} view={view} onChangeView={setView} />
    </View>
  );
}
