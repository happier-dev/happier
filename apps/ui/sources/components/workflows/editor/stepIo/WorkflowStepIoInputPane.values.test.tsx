import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';
import { VirtualizedList } from '@/components/ui/lists/virtualized';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { useWorkflowRunInvocationHistory } = await import('../../run/useWorkflowRunInvocationHistory');
const { useWorkflowInputProducerOutputs } = await import('../useWorkflowTestRunPresentation');
const { useActiveServerAccountScopeLifetime } = await import('@/sync/domains/state/storage');
const { WorkflowStepIoOverlay } = await import('./WorkflowStepIoOverlay');
const { createWorkflowEditorReadable } = await import('../workflowEditorDraftStore');
const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');

const route = '/v3/automations/runs/workflow-storage';
let serverId: string;
const sourceArtifactId = '00000000-0000-4000-8000-000000000011';
const runId = '00000000-0000-4000-8000-000000000012';
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

beforeEach(async () => {
  previous = storage.getState();
  applied = getAppliedActiveServerSnapshot();
  available = isAppliedActiveServerRuntimeAvailable();
  await home.reset();
  serverId = await home.addHome({ name: 'Input Values Home', serverUrl: 'https://workflow-input-values.test', accountId: 'input-values-account' });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  storage.setState({
    ...previous,
    profileScope: { serverId, accountId: 'input-values-account' },
    workflowRunsById: {},
    workflowRunInvocationsByRunId: {},
  });
  home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
  home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
  publishHomeAccountChange(serverId);
});

afterEach(async () => {
  await standardCleanup();
  retireActiveServerAccountScopeLifetime();
  await home.reset();
  storage.setState(previous);
  publishAppliedActiveServerSnapshot(applied, available);
});

describe('WorkflowStepIoInputPane hydrated Run values (D-C1)', () => {
  it('opens the selected and previous producer bodies in one Values request', async () => {
    const scope = { serverId, accountId: 'input-values-account' };

    const definition = createWorkflowDefinitionFixture({
      inputs: [{ name: 'repo', valueType: 'string', required: true }],
      blocks: [
        {
          kind: 'loop',
          id: 'files',
          repetition: {
            kind: 'items',
            items: { kind: 'literal', value: ['Alpha', 'Beta', 'Gamma'] },
            execution: 'sequential',
            failurePolicy: 'collect_outcomes',
          },
          body: [
            {
              kind: 'step',
              id: 'producer',
              name: 'Producer',
              document: { text: 'Produce', references: [], attachments: [] },
              input: [],
              result: { kind: 'text' },
            },
            {
              kind: 'step',
              id: 'consumer',
              name: 'Consumer',
              document: { text: 'Consume', references: [], attachments: [] },
              input: [],
              result: { kind: 'text' },
            },
          ],
        },
      ],
    });

    const draftStore = createWorkflowEditorReadable(
      buildWorkflowEditorDraftFromDefinition({
        draftId: sourceArtifactId,
        name: 'Debug Input Values',
        definition,
      }),
    );

    const root = createWorkflowInvocationIndexFixture({ id: 'root', runId, sequence: '0' });
    const loop = createWorkflowInvocationIndexFixture({ id: 'loop', runId, parentRecordId: root.id, sequence: '1' });

    const items = [0, 1, 2].map((item) => {
      const frame = createWorkflowInvocationIndexFixture({
        id: `item-${item}`,
        runId,
        parentRecordId: loop.id,
        memberOrdinal: String(item),
        sequence: String(2 + item * 3),
      });
      const producerIndex = createWorkflowInvocationIndexFixture({
        id: `producer-${item}`,
        runId,
        parentRecordId: frame.id,
        memberOrdinal: '0',
        sequence: String(3 + item * 3),
        lifecycle: 'completed',
      });
      const consumerIndex = createWorkflowInvocationIndexFixture({
        id: `consumer-${item}`,
        runId,
        parentRecordId: frame.id,
        memberOrdinal: '1',
        sequence: String(4 + item * 3),
        lifecycle: 'failed',
      });
      const producerPath = { blockId: 'producer', scope: [{ kind: 'iteration' as const, blockId: 'files', index: item }] };
      const consumerPath = { blockId: 'consumer', scope: [{ kind: 'iteration' as const, blockId: 'files', index: item }] };
      const producerProgress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        attempt: producerIndex.attempt,
        logicalInvocationRecordId: producerIndex.id,
        invocationPath: producerPath,
        result: item === 0 ? 'Producer output 0' : 'Producer output 1',
      });
      const consumerProgress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        attempt: consumerIndex.attempt,
        logicalInvocationRecordId: consumerIndex.id,
        invocationPath: consumerPath,
        ...(item === 1 ? {
          result: { checked: 'Yes' },
          resultContract: { kind: 'json', schema: { type: 'object', properties: {
            checked: { type: 'string', title: 'Checks recorded on this run' },
          } } },
        } : {}),
      });
      const seal = (index: typeof producerIndex, progress: typeof producerProgress) =>
        serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain',
            binding: {
              v: 1,
              purpose: 'invocation_progress',
              accountId: scope.accountId,
              runId,
              recordId: index.id,
              sequence: index.sequence,
              parentRecordId: index.parentRecordId,
              memberOrdinal: index.memberOrdinal,
              attempt: index.attempt,
            },
            progress,
          }),
        );
      return {
        frame,
        producerIndex,
        consumerIndex,
        producerPath,
        consumerPath,
        producerEnvelope: seal(producerIndex, producerProgress),
        consumerEnvelope: seal(consumerIndex, consumerProgress),
      };
    });

    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId,
      ownerAccountId: scope.accountId,
      access: 'owner',
      encryptionMode: 'plain',
      dataEncryptionKey: null,
      callerDataEncryptionKey: null,
      visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      recipients: [],
    });

    type InvocationSelection = Readonly<{
      operation?: string;
      invocationId?: string;
      invocationIds?: readonly string[];
      progressEnvelopes?: boolean;
    }>;
    const selectedIds = (input: InvocationSelection) =>
      input.invocationIds ?? (input.invocationId === undefined ? [] : [input.invocationId]);
    const openedBodyIds: string[] = [];
    const progressRequests = () => home.requestsFor(route).filter(({ input: raw }) => {
      const input = raw as InvocationSelection;
      return input.operation === 'invocations.list' && input.progressEnvelopes === true;
    });
    const bodies = items.flatMap(item => [
      { index: item.producerIndex, envelope: item.producerEnvelope },
      { index: item.consumerIndex, envelope: item.consumerEnvelope },
    ]);
    home.answer(serverId, route, {
      select: (raw) => {
        const ids = selectedIds(raw as InvocationSelection);
        if (ids.length === 0) {
          return {
            body: {
              invocations: [root, loop, ...items.flatMap((entry, item) => item === 2
                ? [entry.frame, entry.consumerIndex]
                : [entry.frame, entry.producerIndex, entry.consumerIndex])],
              parentRevision: 2,
            },
          };
        }
        const selected = bodies.filter(body => ids.includes(body.index.id));
        if (selected.length !== ids.length) throw new Error(`Unexpected invocation selection: ${ids.join(', ')}`);
        openedBodyIds.push(...selected.map(body => body.index.id));
        return {
          body: {
            invocations: selected.map(body => body.index),
            parentRevision: 2,
            keyCensus,
            progressEnvelopesByInvocationId: Object.fromEntries(selected.map(body => [body.index.id, body.envelope])),
          },
        };
      },
    });

    const runDetail = {
      definition,
      authoredDefinition: definition,
      acceptedContext: {
        inputs: { repo: 'happier-repo' },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
      },
    } as unknown as WorkflowRunGetResultV1;

    function Overlay() {
      const lifetime = useActiveServerAccountScopeLifetime();
      const history = useWorkflowRunInvocationHistory(runId, lifetime);
      const [cut, setCut] = React.useState<WorkflowDebugOccurrence>({
        fromOccurrencePath: items[1]!.consumerPath,
        sourceAttemptId: items[1]!.consumerIndex.id,
      });
      return (
        <WorkflowStepIoOverlay
          draftStore={draftStore}
          blockId="consumer"
          editable
          compact
          initialTab="settings"
          anchorRef={React.useRef(null)}
          onChange={() => {}}
          onInsertPromptValue={() => {}}
          onClose={() => {}}
          renderStepTab={null}
          settings={null}
          runId={runId}
          runChoices={[]}
          onSelectRun={() => {}}
          runDefinition={definition}
          runDetail={runDetail}
          runHistory={history}
          runLifetime={lifetime}
          debugCut={cut}
          onSelectDebugOccurrence={setCut}
          canSeedRun
          pinScope={{ scope, workflowId: sourceArtifactId }}
          testIDPrefix="editor"
        />
      );
    }

    const restorePopoverGlobals = withPopoverWebGlobals();
    const screen = await renderScreen(<Overlay />, {
      createNodeMock: (element) =>
        element.type === 'View'
          ? {
              measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) =>
                receive(24, 40, 160, 32),
            }
          : null,
    });

    try {
      await screen.pressByTestIdAsync('editor-step-io-tabs:input');
      await flushHookEffects({ cycles: 2, frames: 1 });
      // Schema mode must not eagerly open producer bodies.
      expect(progressRequests()).toEqual([]);

      // Switch to Values mode: must hydrate unpinned producer-1, captured input, and loop item 1.
      await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
      const { t } = await import('@/text');
      const workspace = screen.findAll(node => node.props.accessibilityLabel === t('workflows.workspace.title')
        && typeof node.props.testID === 'string' && typeof node.props.expanded === 'boolean').at(-1);
      expect(workspace?.props.expanded).toBe(false);
      expect(screen.getTextContent()).not.toContain('/worktrees/producer-1/src');
      await screen.pressByTestIdAsync(workspace!.props.testID);
      await waitForHomeGovernance(() => {
        const text = screen.getTextContent();
        expect(text).toContain('Producer output 1');
        expect(text).toContain('happier-repo');
        expect(text).toContain('Beta');
      });
      expect(openedBodyIds).toContain('producer-1');
      // The Values pane also displays the exact previous iteration's result.
      expect(openedBodyIds).toContain('producer-0');
      expect(openedBodyIds).not.toContain('producer-2');
      const requests = progressRequests();
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        serverId,
        method: 'POST',
        token: expect.any(String),
        input: { runId },
      });
      // The consumer's previous loop iteration is also a readable producer.
      expect([...selectedIds(requests[0]!.input as InvocationSelection)].sort()).toEqual([
        items[0]!.consumerIndex.id,
        items[0]!.producerIndex.id,
        items[1]!.producerIndex.id,
      ].sort());

      // The exact recorded Output uses the contract opened with the invocation.
      await screen.pressByTestIdAsync('editor-step-io-tabs:output');
      await waitForHomeGovernance(() => {
        expect(screen.findByType(VirtualizedList as never)?.props.data).toEqual(expect.arrayContaining([
          expect.objectContaining({ label: 'Checks recorded on this run', text: 'Yes' }),
        ]));
      });

      // Switch occurrence to iteration 0 via Output occurrence selector, then return to Input Values.
      await screen.pressByTestIdAsync('editor-step-io-select-occurrence');
      await flushHookEffects({ frames: 1 });
      await act(async () => {
        reportPopoverContentLayout(screen, { width: 260, height: 240 });
      });
      await flushHookEffects({ cycles: 2, frames: 1 });
      await screen.pressByTestIdAsync('editor-step-io-occurrence-consumer-0');
      await screen.pressByTestIdAsync('editor-step-io-tabs:input');
      await screen.pressByTestIdAsync('editor-step-io-input-mode:values');

      await waitForHomeGovernance(() => {
        const text = screen.getTextContent();
        expect(text).toContain('Producer output 0');
        expect(text).toContain('Alpha');
      });

      // Query both exact occurrences again on the same loaded Run. A warm lookup
      // serializes each requested path once, without re-encoding candidate paths.
      const producerPaths = items.slice(0, 2).map(item => item.producerPath);
      const producerOutputs = await renderHook((paths: typeof producerPaths) => useWorkflowInputProducerOutputs({
        enabled: true, runId, definition, producerPaths: paths,
      }), { initialProps: producerPaths.slice(0, 1) });
      const stringify = JSON.stringify;
      let pathSerializations = 0;
      const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
        if (value?.blockId === 'producer' && Array.isArray(value.scope)) pathSerializations += 1;
        return Reflect.apply(stringify, JSON, [value, ...args]);
      });
      try {
        const outputs = await producerOutputs.rerender(producerPaths);
        expect([...outputs.values()]).toEqual(['Producer output 0', 'Producer output 1']);
        expect(pathSerializations).toBeLessThanOrEqual(producerPaths.length);

        // The third item reached the consumer without running this producer.
        const missing = await producerOutputs.rerender([items[2]!.producerPath]);
        expect(missing.size).toBe(0);
      } finally {
        stringifySpy.mockRestore();
        await producerOutputs.unmount();
      }
    } finally {
      await screen.unmount();
      restorePopoverGlobals();
    }
  });
});
