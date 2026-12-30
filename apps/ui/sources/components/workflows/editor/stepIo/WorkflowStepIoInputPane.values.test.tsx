import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunGetResultV1Schema, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { workflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';
import { Item } from '@/components/ui/lists/Item';
import { VirtualizedList } from '@/components/ui/lists/virtualized';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { useWorkflowRunInvocationHistory } = await import('../../run/useWorkflowRunInvocationHistory');
const { useWorkflowInputProducerProgress } = await import('../useWorkflowTestRunPresentation');
const { useWorkflowEditorRun } = await import('../useWorkflowEditorRun');
const { useActiveServerAccountScopeLifetime } = await import('@/sync/domains/state/storage');
const { WorkflowStepIoInputPane } = await import('./WorkflowStepIoInputPane');
const { WorkflowStepIoOverlay } = await import('./WorkflowStepIoOverlay');
const { t: translate } = await import('@/text');

/** Opens every folded source this step can read, but the named ones. */
async function openSources(screen: Awaited<ReturnType<typeof renderScreen>>, ...except: readonly string[]) {
  const kept = [translate('workflows.input.notAvailableHere'), ...except];
  const folded = new Set(screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith('-toggle')
    && node.props.expanded === false && typeof node.props.accessibilityLabel === 'string' && !kept.includes(node.props.accessibilityLabel))
    .map(node => node.props.testID as string));
  for (const testID of folded) await screen.pressByTestIdAsync(testID);
}
const { createWorkflowEditorReadable } = await import('../workflowEditorDraftStore');
const { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');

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
  it('explains why a later variable source is disabled while earlier sources can still be inserted', async () => {
    const { t } = await import('@/text');
    const producer = (id: string) => ({ kind: 'step' as const, id, name: id,
      document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      producer('earlier'), { kind: 'code', id: 'consumer', code: 'return input;', input: [] }, producer('later'),
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Scope', definition }));
    const insert = vi.fn();
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer"
      pins={[]} onInsert={insert} testIDPrefix="editor-step-io" />);
    const row = (blockId: string) => screen.findAllByType(Item).find(item => String(item.props.testID).includes(`"blockId":"${blockId}"`));
    // What this step cannot read stays folded until it is asked for.
    expect(row('later')).toBeUndefined();
    const unavailable = screen.findAll(node => node.props.accessibilityLabel === t('workflows.input.notAvailableHere')
      && typeof node.props.testID === 'string' && node.props.expanded === false).at(-1);
    await screen.pressByTestIdAsync(unavailable!.props.testID);
    expect(row('later')?.props).toMatchObject({ disabled: true, subtitle: t('workflows.input.scopeRunsLater') });
    expect(row('later')?.props.onPress).toBeUndefined();
    await screen.pressByTestIdAsync(row('earlier')?.props.testID);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ reference: expect.objectContaining({
      producer: expect.objectContaining({ blockId: 'earlier' }),
    }) }));
  });

  it('opens the nearest source and the workflow inputs, and leaves the other sources folded', async () => {
    const step = (id: string) => ({ kind: 'step' as const, id, name: id,
      document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
    const definition = createWorkflowDefinitionFixture({ inputs: [{ name: 'repo', valueType: 'string', required: true }],
      blocks: [step('first'), step('second'), step('consumer')] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Scope', definition }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer"
      pins={[]} onInsert={() => {}} testIDPrefix="editor-step-io" />);
    const sections = () => new Map(screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith('-toggle')
      && typeof node.props.expanded === 'boolean').map(node => [node.props.testID as string, node.props.expanded as boolean]));
    const [nearest, further] = [...sections().keys()];
    expect(screen.findAll(node => node.props.testID === nearest && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel).toBe('second');
    const rest = [...sections()].slice(2).map(([, expanded]) => expanded);
    expect(sections().get(nearest!)).toBe(true);
    expect(sections().get(further!)).toBe(false);
    expect(rest).toContain(true);
    // A source the person opens stays open; its filter shows it without another press.
    await screen.pressByTestIdAsync(further!);
    expect(sections().get(further!)).toBe(true);
    await screen.pressByTestIdAsync(further!);
    await screen.pressByTestIdAsync('editor-step-io-input-filter-step:first');
    expect(sections().get(further!)).toBe(true);
  });

  it('lets Values recover a failed selected Run while Schema remains usable', async () => {
    const definition = createWorkflowDefinitionFixture({
      inputs: [{ name: 'repo', valueType: 'string', required: true }],
      blocks: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
    });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Read retry', definition }));
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'input-values-account', origin: { kind: 'direct' } });
    if (!run.machineId) throw new Error('Expected the recorded Machine for the Workflow Run');
    const machineId = run.machineId;
    const recordedRepo = 'recorded-repository';
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: { repo: recordedRepo }, machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(`fixture_acceptance_failed:${accepted.error.code}`);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: run.ownerAccountId, runId },
      acceptedSnapshot: accepted.snapshot,
    }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: run.ownerAccountId,
      access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null,
      recipients: [], ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    const failFirstRead = createDeferred<void>();
    let detailReads = 0;
    home.answer(serverId, route, { select: raw => {
      const { operation } = raw as { operation?: string };
      if (operation === 'invocations.list') return { body: { invocations: [], parentRevision: run.revision } };
      if (operation !== 'get') throw new Error(`Unexpected storage operation: ${operation}`);
      detailReads += 1;
      if (detailReads === 1) return { status: 503, body: { error: 'unavailable' }, respondAfter: failFirstRead.promise };
      return { body: { run, acceptedEnvelope, keyCensus, checkpointEnvelope: null, resultEnvelope: null } };
    } });
    function Pane() {
      const { detail, history, lifetime } = useWorkflowEditorRun(runId);
      return <WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer" pins={[]} runId={runId}
        runDefinition={detail?.definition ?? null} runDetail={detail ?? null} runHistory={history}
        runLifetime={lifetime} testIDPrefix="editor-step-io" />;
    }
    const screen = await renderScreen(<Pane />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const card = (kind: string) => screen.findAllByType(SurfaceStateCard).find(node => node.props.kind === kind);
    await waitForHomeGovernance(() => expect(detailReads).toBe(1));
    expect(card('loading')).toBeDefined();
    await act(async () => failFirstRead.resolve());
    await waitForHomeGovernance(() => expect(card('error')?.props.action).toBeDefined());
    const inputId = `editor-step-io-input-option-${JSON.stringify({ kind: 'input', name: 'repo' })}`;
    await screen.pressByTestIdAsync('editor-step-io-input-mode:schema');
    expect(screen.findAllByType(Item).some(row => row.props.testID === inputId)).toBe(true);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    await act(async () => card('error')!.props.action.onPress());
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(recordedRepo));
    expect(detailReads).toBe(2);
    expect(card('loading')).toBeUndefined();
  });


  it.each([false, true])('shows an absent Workflow input before accepted inputs are available (selected Run: %s)', async selectedRun => {
    const { t } = await import('@/text');
    const definition = createWorkflowDefinitionFixture({
      inputs: [{ name: 'repo', valueType: 'string', required: true }],
      blocks: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
    });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Draft inputs', definition }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer" pins={[]}
      runId={selectedRun ? runId : null} runDefinition={selectedRun ? definition : null} testIDPrefix="editor-step-io" />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const inputId = `editor-step-io-input-option-${JSON.stringify({ kind: 'input', name: 'repo' })}`;
    const detail = selectedRun ? t('workflows.run.stepIo.notRecordedInRun') : t('workflows.run.stepIo.noRunValue');
    expect(screen.findAllByType(Item).find(row => row.props.testID === inputId)?.props.detail).toBe(detail);
  });

  it.each(['step added after Run', 'definition loading'] as const)('keeps Values tabs usable for %s and restores draft inputs in Schema', async state => {
    const consumer = { kind: 'code' as const, id: 'consumer', code: 'return input;', input: [] };
    const definition = createWorkflowDefinitionFixture({ inputs: [{ name: 'repo', valueType: 'string', required: true }], blocks: [consumer] });
    const recorded = state === 'definition loading' ? null : createWorkflowDefinitionFixture({ inputs: [{ name: 'repo', valueType: 'string', required: true }],
      blocks: [{ ...consumer, id: 'existing-recorded-step' }] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Added step', definition }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer" pins={[]}
      runId={runId} runDefinition={recorded} testIDPrefix="editor-step-io" />);
    const inputId = `editor-step-io-input-option-${JSON.stringify({ kind: 'input', name: 'repo' })}`;
    expect(screen.findAllByType(Item).some(row => row.props.testID === inputId)).toBe(true);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    if (state === 'definition loading') {
      expect(screen.findAllByType(SurfaceStateCard).some(card => card.props.kind === 'loading')).toBe(true);
    } else {
      const { t } = await import('@/text');
      expect(screen.findAllByType(Text).some(text => text.props.children === t('workflows.run.stepIo.notRecordedInRun'))).toBe(true);
    }
    await screen.pressByTestIdAsync('editor-step-io-input-mode:schema');
    expect(screen.findAllByType(Item).some(row => row.props.testID === inputId)).toBe(true);
    expect(home.requestsFor(route)).toEqual([]);
  });

  it('keeps removed producers readable but inserts only references still available in the draft', async () => {
    const producer = (id: string) => ({ kind: 'step' as const, id, name: id,
      document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
    const consumer = { kind: 'code' as const, id: 'consumer', code: 'return input;', input: [] };
    const recorded = createWorkflowDefinitionFixture({ blocks: [producer('removed'), producer('retained'), consumer] });
    const definition = createWorkflowDefinitionFixture({ blocks: [producer('retained'), consumer] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Removed producer', definition }));
    const insert = vi.fn();
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer"
      pins={[{ occurrencePath: { blockId: 'removed', scope: [] }, output: 'Historical removed result' },
        { occurrencePath: { blockId: 'retained', scope: [] }, output: 'Retained result' }]}
      runId={runId} runDefinition={recorded} onInsert={insert} testIDPrefix="editor-step-io" />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    await openSources(screen);
    const reference = (blockId: string) => ({ kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [] });
    const rowId = (blockId: string) => `editor-step-io-input-option-${JSON.stringify(reference(blockId))}`;
    const removed = screen.findAllByType(Item).find(row => row.props.testID === rowId('removed'));
    expect(removed?.props.detail).toBe('Historical removed result');
    expect(removed?.props.onPress).toBeUndefined();
    expect(screen.findAllByType(Item).find(row => row.props.testID === rowId('retained'))?.props.detail).toBe('Retained result');
    await screen.pressByTestIdAsync(rowId('retained'));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ reference: reference('retained') }));
    expect(insert.mock.calls.some(([option]) => option.reference.producer?.blockId === 'removed')).toBe(false);
    expect(home.requestsFor(route)).toEqual([]);
  });
  it('uses the recorded scope for Values after a structural draft edit without an explicit occurrence path', async () => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'loop', id: 'recorded-loop',
      repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
    }] });
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Moved consumer', definition });
    const edited = updateWorkflowBlock(draft, 'recorded-loop', block => block.kind === 'loop' ? { ...block,
      body: [{ kind: 'loop', id: 'new-draft-loop', repetition: { kind: 'count', count: { kind: 'literal', value: 9 } }, body: block.body }],
    } : block);
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={createWorkflowEditorReadable(edited)} blockId="consumer"
      runId={runId} runDefinition={definition} pins={[]} testIDPrefix="editor-step-io" />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const row = screen.findAllByType(Item).find(row => row.props.testID ===
      `editor-step-io-input-option-${JSON.stringify({ kind: 'iteration', field: 'count' })}`);
    expect(row?.props.detail).toBe('3');
    expect(home.requestsFor(route)).toEqual([]);
  });

  it('keeps mounted overlay Values in the recorded scope when no Run occurrence was recorded', async () => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'loop', id: 'recorded-loop',
      repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
    }] });
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Moved consumer', definition });
    const edited = updateWorkflowBlock(draft, 'recorded-loop', block => block.kind === 'loop' ? { ...block,
      body: [{ kind: 'loop', id: 'new-draft-loop', repetition: { kind: 'count', count: { kind: 'literal', value: 9 } }, body: block.body }],
    } : block);
    const screen = await renderScreen(<WorkflowStepIoOverlay draftStore={createWorkflowEditorReadable(edited)} blockId="consumer"
      editable compact initialTab="settings" anchorRef={{ current: null }} onChange={() => {}} onClose={() => {}}
      onInsertPromptValue={vi.fn()}
      renderStepTab={null} settings={null} runId={runId} runChoices={[]} onSelectRun={() => {}}
      runDefinition={definition} runHistory={{ pending: false, failure: null, attempt: 1,
        retry: () => {}, reportFailure: () => {} }} runLifetime={null} debugCut={null} canSeedRun={false}
      pinScope={null} testIDPrefix="editor" />);
    await screen.pressByTestIdAsync('editor-step-io-tabs:input');
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const row = screen.findAllByType(Item).find(row => row.props.testID ===
      `editor-step-io-input-option-${JSON.stringify({ kind: 'iteration', field: 'count' })}`);
    expect(row?.props.detail).toBe('3');
    expect(home.requestsFor(route)).toEqual([]);
  });

  it('replaces a Code binding in place and retains operand positions after save and reopen', async () => {
    const { t } = await import('@/text');
    const inputs = [
      { name: 'first', valueType: 'string' as const, required: true },
      { name: 'replacement', valueType: 'string' as const, required: true },
      { name: 'second', valueType: 'string' as const, required: true },
    ];
    const first = { kind: 'input' as const, name: 'first' };
    const second = { kind: 'input' as const, name: 'second' };
    const block = { kind: 'code' as const, id: 'check', code: 'return { first: input[0] };', input: [first, second] };
    const definition = createWorkflowDefinitionFixture({ inputs, blocks: [block] });
    const run = createWorkflowRunSummaryFixture({ id: runId, origin: { kind: 'direct' } });
    const runDetail = WorkflowRunGetResultV1Schema.parse({
      run, definition, authoredDefinition: definition, callerAccess: { canEdit: true }, checkpoint: null,
      acceptedContext: {
        startedBy: 'user', source: { kind: 'inline' }, inputs: { first: 'alpha', second: 'beta' },
        machineId: run.machineId, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
        workspaceTarget: { project: { machineId: run.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        materializedLeaves: [], frozenChildren: {},
      },
    });
    const store = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId,
      name: 'Ordered Code inputs', definition }));
    onTestFinished(withPopoverWebGlobals());
    const screen = await renderScreen(<WorkflowStepIoOverlay draftStore={store} blockId={block.id}
      editable compact initialTab="input" anchorRef={{ current: null }} onChange={store.set} onClose={() => {}}
      onInsertPromptValue={() => {}} renderStepTab={() => null} settings={null}
      runId={runId} runChoices={[]} onSelectRun={() => {}} runDefinition={definition} runDetail={runDetail}
      runHistory={{ pending: false, failure: null, attempt: 1, retry: () => {}, reportFailure: () => {} }}
      runLifetime={null} debugCut={{ fromOccurrencePath: { blockId: block.id, scope: [] }, sourceAttemptId: runId }}
      canSeedRun={false} pinScope={null} testIDPrefix="editor" />, {
        createNodeMock: element => element.type === 'View'
          ? { measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) =>
              receive(24, 40, 160, 32) }
          : null,
      });
    const badge = t('workflows.run.stepIo.editedSinceRun');

    const replacement = { kind: 'input' as const, name: 'replacement' };
    const position = 'editor-step-io-code-input-0-value';
    expect(screen.getTextContent()).not.toContain(badge);
    await screen.pressByTestIdAsync(`${position}-trigger`);
    await flushHookEffects({ frames: 1 });
    await act(async () => { reportPopoverContentLayout(screen, { width: 260, height: 240 }); });
    await flushHookEffects({ cycles: 2, frames: 1 });
    await screen.pressByTestIdAsync(`${position}-option-${JSON.stringify(replacement)}`);
    expect(store.get().blocks).toMatchObject([{ ...block, input: [replacement, second] }]);
    expect(screen.getTextContent()).toContain(badge);

    const saved = buildWorkflowDefinitionCandidate(store.get());
    const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId,
      name: store.get().name, definition: JSON.parse(JSON.stringify(saved)) });
    expect(reopened.blocks).toMatchObject([{ ...block, input: [replacement, second] }]);
  });

  it('restores the CI starter checks object in its original Code argument after save and reopen', async () => {
    const { getWorkflowStarterExamplesV1 } = await import('@happier-dev/protocol/workflows/builtins/examples');
    const { validateWorkflowDefinition } = await import('@happier-dev/protocol/workflows/workflowValidationV1');
    const { readWorkflowTriggerEventValueV1, sealWorkflowTriggerEventValuesV1 } = await import('@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1');
    const { GITHUB_AUTOMATION_EVENT_CATALOG, normalizeGithubAutomationEvent } = await import('../../../../../../../packages/plugins/scm-github/src/githubAutomationEvents');
    const { WorkflowEventValueContext } = await import('../WorkflowEventValueContext');
    const { listWorkflowConditionValueOptions } = await import('../workflowConditionValueOptions');

    const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'check-first-ci-failure');
    const block = starter?.definition.blocks[0];
    if (!starter?.eventSeed || block?.kind !== 'code') throw new Error('Expected the CI starter Code step');
    const event = starter.eventSeed.eventRef;
    const declaration = GITHUB_AUTOMATION_EVENT_CATALOG.find(contribution => contribution.localId === event.localId);
    if (!declaration) throw new Error('Expected the GitHub checks event declaration');
    const valueContext = { triggerEvents: [{ event, payloadSchema: declaration.payloadSchema }] };
    const repository = { kind: 'trigger_event' as const, event, path: ['repository', 'nameWithOwner'] };
    const checks = { kind: 'trigger_event' as const, event, path: ['checks'] };
    const state = { kind: 'trigger_event' as const, event, path: ['checks', 'state'] };
    expect(block.input).toEqual([repository, checks]);

    onTestFinished(withPopoverWebGlobals());
    const makeDraft = (definition: typeof starter.definition) => buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'CI starter', definition,
    });
    const mount = (store: ReturnType<typeof createWorkflowEditorReadable<ReturnType<typeof makeDraft>>>) => renderScreen(
      <WorkflowEventValueContext.Provider value={valueContext}>
        <WorkflowStepIoOverlay draftStore={store} blockId={block.id}
          editable compact initialTab="input" anchorRef={{ current: null }} onChange={store.set} onClose={() => {}}
          onInsertPromptValue={() => {}} renderStepTab={() => null} settings={null} valueContext={valueContext}
          runId={null} runChoices={[]} onSelectRun={() => {}} runDefinition={null} runDetail={null}
          runHistory={{ pending: false, failure: null, attempt: 1, retry: () => {}, reportFailure: () => {} }}
          runLifetime={null} debugCut={null} canSeedRun={false} pinScope={null} testIDPrefix="ci-starter" />
      </WorkflowEventValueContext.Provider>, {
        createNodeMock: element => element.type === 'View'
          ? { measureInWindow: (receive: (x: number, y: number, width: number, height: number) => void) =>
              receive(24, 40, 160, 32) }
          : null,
      });
    const chooseSecondArgument = async (screen: Awaited<ReturnType<typeof mount>>, reference: typeof checks) => {
      const field = 'ci-starter-step-io-code-input-1-value';
      await screen.pressByTestIdAsync(`${field}-trigger`);
      await flushHookEffects({ frames: 1 });
      await act(async () => { reportPopoverContentLayout(screen, { width: 260, height: 240 }); });
      await flushHookEffects({ cycles: 2, frames: 1 });
      await screen.pressByTestIdAsync(`${field}-option-${JSON.stringify(reference)}`);
    };
    const save = (draft: ReturnType<typeof makeDraft>) => {
      const serialized = JSON.stringify(buildWorkflowDefinitionCandidate(draft));
      const result = validateWorkflowDefinition(JSON.parse(serialized), valueContext);
      if (!result.valid || !result.normalizedDefinition) throw new Error(JSON.stringify(result.issues));
      return result.normalizedDefinition;
    };

    const initial = createWorkflowEditorReadable(makeDraft(starter.definition));
    const editor = await mount(initial);
    await chooseSecondArgument(editor, state);
    const edited = save(initial.get());
    expect(edited.blocks[0]).toMatchObject({ input: [repository, state] });
    await editor.unmount();

    const reopened = createWorkflowEditorReadable(makeDraft(edited));
    const reopenedEditor = await mount(reopened);
    const checksRowId = `ci-starter-step-io-input-option-${JSON.stringify(checks)}`;
    expect(reopenedEditor.findAllByType(Item).find(row => row.props.testID === checksRowId)?.props.onPress).toBeDefined();
    await chooseSecondArgument(reopenedEditor, checks);
    const restored = save(reopened.get());
    const restoredBlock = restored.blocks[0];
    if (restoredBlock?.kind !== 'code') throw new Error('Expected the restored Code step');
    expect(restoredBlock.input).toEqual([repository, checks]);

    const conditionOptions = listWorkflowConditionValueOptions(reopened.get(), block.id, undefined, valueContext);
    expect(conditionOptions.map(option => option.reference)).toContainEqual(state);
    expect(conditionOptions.map(option => option.reference)).not.toContainEqual(checks);

    const head = 'a'.repeat(40);
    const snapshot = { pullRequestNumber: 7, headSha: head, currentHeadSha: head, selection: 'all' as const,
      state: 'failed' as const, complete: true, passed: false };
    const occurrence = normalizeGithubAutomationEvent({ kind: 'checksCompleted', checks: snapshot,
      repository: { repositoryId: '77', nameWithOwner: 'acme/widgets' } });
    const sealed = sealWorkflowTriggerEventValuesV1([restored], { event: occurrence.eventRef, payload: occurrence.payload });
    expect(restoredBlock.input.map(reference => reference.kind === 'trigger_event'
      ? readWorkflowTriggerEventValueV1(sealed, reference) : undefined)).toEqual(['acme/widgets', snapshot]);
  });

  it('marks a Group body result in Always without marking the previous Always step', async () => {
    const step = (id: string, name: string) => ({
      kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      step('earlier', 'Prepare'),
      { kind: 'group', id: 'release', body: [step('extract', 'Extract cards')],
        always: [step('record', 'Record report'), step('notify', 'Notify')] },
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Group cleanup', definition,
    }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="notify"
      pins={[]} testIDPrefix="editor-step-io" />);
    await openSources(screen);
    const { t } = await import('@/text');
    const warning = t('workflows.run.stepIo.mightNotHaveRun');
    const sourceRow = (blockId: string, scope: { kind: 'current' } | { kind: 'outer'; levels: number }) =>
      screen.findAllByType(Item).find(row => row.props.testID ===
        `editor-step-io-input-option-${JSON.stringify({ kind: 'result', producer: { blockId, scope }, path: [] })}`);
    expect(sourceRow('extract', { kind: 'current' })?.props.detail)
      .toContain(warning);
    expect(sourceRow('record', { kind: 'current' })).toBeDefined();
    expect(sourceRow('record', { kind: 'current' })?.props.detail)
      .not.toContain(warning);
    expect(sourceRow('earlier', { kind: 'outer', levels: 1 })).toBeDefined();
    expect(home.requestsFor(route)).toEqual([]);
  });

  it('keeps a resolved body value free of an unrun warning and labels missing selected Run values', async () => {
    const step = (id: string, name: string) => ({
      kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      step('earlier', 'Prepare'),
      { kind: 'group', id: 'release', body: [step('extract', 'Extract cards')],
        always: [step('record', 'Record report'), step('notify', 'Notify')] },
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Group cleanup', definition,
    }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="notify"
      pins={[{ occurrencePath: { blockId: 'extract', scope: [] }, output: 'Recorded body result' }]} runId={runId} runDefinition={definition} testIDPrefix="editor-step-io" />);
    await openSources(screen);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const { t } = await import('@/text');
    const warning = t('workflows.run.stepIo.mightNotHaveRun');
    const sourceRow = (blockId: string, scope: { kind: 'current' } | { kind: 'outer'; levels: number }) =>
      screen.findAllByType(Item).find(row => row.props.testID ===
        `editor-step-io-input-option-${JSON.stringify({ kind: 'result', producer: { blockId, scope }, path: [] })}`);
    expect(sourceRow('extract', { kind: 'current' })?.props.detail).toBe('Recorded body result');
    expect(sourceRow('record', { kind: 'current' })?.props.detail).toBe(t('workflows.run.stepIo.notRecordedInRun'));
    expect(sourceRow('record', { kind: 'current' })).toBeDefined();
    expect(sourceRow('record', { kind: 'current' })?.props.detail)
      .not.toContain(warning);
    expect(sourceRow('earlier', { kind: 'outer', levels: 1 })).toBeDefined();
    expect(home.requestsFor(route)).toEqual([]);
  });

  it.each(['removed', 'changed'] as const)('retains the accepted qualified Event value after its declaration is %s', async declarationChange => {
    const event = { pluginId: 'example.events', localId: 'checks' };
    const otherEvent = { pluginId: 'example.other', localId: 'checks' };
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'wait', id: 'consumer', document: { text: 'Consume', references: [], attachments: [] },
        onlyWhen: { kind: 'exists', value: { kind: 'trigger_event', event, path: ['status'] } } },
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Debug trigger values', definition,
    }));
    const payloadSchema = { type: 'object', properties: {
      status: { type: 'string', title: 'Current-only status' },
    } } satisfies PluginJsonSchemaV2;
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'input-values-account', origin: { kind: 'direct' } });
    if (!run.machineId) throw new Error('Expected the recorded Machine for the Workflow Run');
    const machineId = run.machineId;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('unexpected_leaf_admission'); },
        eventOccurrence: { event, payload: { status: 'selected-frozen-status', summary: 'unreferenced-value' } } },
      effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: {}, machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(`trigger_fixture_failed:${accepted.error.code}`);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: run.ownerAccountId, runId },
      acceptedSnapshot: accepted.snapshot,
    }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: run.ownerAccountId,
      access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
      recipients: [], visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    home.answer(serverId, route, { body: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } });
    const runDetail = await workflowRunDetailActions.getRun(runId, undefined, { includeUsage: false });
    expect(runDetail.triggerEventValues).toEqual([{ event, path: ['status'], value: 'selected-frozen-status' }]);
    const detailReads = home.requestsFor(route).length;
    const insert = vi.fn();
    const screen = await renderScreen(
      <WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer" onInsert={insert}
        valueContext={{ triggerEvents: declarationChange === 'removed' ? [] : [{ event: otherEvent, payloadSchema }] }}
        runId={runId} runDefinition={runDetail.definition} runDetail={runDetail} runLifetime={null} pins={[]} testIDPrefix="editor-step-io" />,
    );
    expect(screen.getTextContent()).not.toContain('selected-frozen-status');
    expect(screen.getTextContent().includes('Current-only status')).toBe(declarationChange === 'changed');
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    expect(screen.getTextContent()).toContain('selected-frozen-status');
    expect(screen.getTextContent()).not.toContain('unreferenced-value');
    expect(screen.getTextContent()).not.toContain('Current-only status');
    const acceptedRow = screen.findAllByType(Item).find(row => row.props.testID ===
      `editor-step-io-input-option-${JSON.stringify({ kind: 'trigger_event', event, path: ['status'] })}`);
    expect(acceptedRow?.props.detail).toContain('selected-frozen-status');
    expect(acceptedRow?.props.onPress).toBeUndefined();
    expect(insert).not.toHaveBeenCalled();
    expect(home.requestsFor(route)).toHaveLength(detailReads);
  });

  it.each(['items', 'count'] as const)('reads a nested %s repetition from the selected parent item', async (kind) => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'outer', repetition: {
        kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
        items: { kind: 'literal', value: [
          { children: ['wrong parent'], total: 1 },
          { children: ['first child', 'selected child', 'third child'], total: 4 },
        ] },
      },
      body: [{
        kind: 'loop', id: 'inner',
        repetition: kind === 'items'
          ? { kind, execution: 'sequential', failurePolicy: 'collect_outcomes',
              items: { kind: 'item', field: 'value', path: ['children'] } }
          : { kind, count: { kind: 'item', field: 'value', path: ['total'] } },
        body: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
      }],
    }] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Nested repetition', definition,
    }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer"
      occurrencePath={{ blockId: 'consumer', scope: [
        { kind: 'iteration', blockId: 'outer', index: 1 },
        { kind: 'iteration', blockId: 'inner', index: 2 },
      ] }} pins={[]} testIDPrefix="editor-step-io" />);

    await openSources(screen);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const valueFor = (reference: { kind: 'iteration' | 'item'; field: 'count' | 'value' | 'position' }) =>
      screen.findAllByType(Item).find(row => row.props.testID ===
        `editor-step-io-input-option-${JSON.stringify(reference)}`)?.props.detail;
    expect(valueFor({ kind: 'iteration', field: 'position' })).toBe('3');
    expect(valueFor({ kind: 'iteration', field: 'count' })).toBe(kind === 'items' ? '3' : '4');
    expect(valueFor({ kind: 'item', field: 'count' })).toBe(kind === 'items' ? '3' : '2');
    expect(valueFor({ kind: 'item', field: 'value' })).toBe(kind === 'items'
      ? 'third child'
      : JSON.stringify({ children: ['first child', 'selected child', 'third child'], total: 4 }));
    expect(home.requestsFor(route)).toEqual([]);
  });

  it.each(['items', 'count'] as const)('reads the recorded nested %s repetition after the draft loop changes', async (kind) => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'outer', repetition: {
        kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
        items: { kind: 'literal', value: [
          { children: ['wrong parent'], total: 1 },
          { children: ['first child', 'selected child', 'third child'], total: 4 },
        ] },
      },
      body: [{
        kind: 'loop', id: 'inner',
        repetition: kind === 'items'
          ? { kind, execution: 'sequential', failurePolicy: 'collect_outcomes',
              items: { kind: 'item', field: 'value', path: ['children'] } }
          : { kind, count: { kind: 'item', field: 'value', path: ['total'] } },
        body: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
      }],
    }] });
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Nested repetition', definition });
    const edited = updateWorkflowBlock(draft, 'outer', block => block.kind === 'loop' ? {
      ...block, repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
        items: { kind: 'literal', value: [{ children: ['edited'], total: 99 }, { children: ['wrong draft'], total: 88 }] } },
    } : block);
    const draftStore = createWorkflowEditorReadable(edited);
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="consumer" runId={runId} runDefinition={definition}
      occurrencePath={{ blockId: 'consumer', scope: [
        { kind: 'iteration', blockId: 'outer', index: 1 },
        { kind: 'iteration', blockId: 'inner', index: 2 },
      ] }} pins={[]} testIDPrefix="editor-step-io" />);

    await openSources(screen);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const valueFor = (reference: { kind: 'iteration' | 'item'; field: 'count' | 'value' | 'position' }) =>
      screen.findAllByType(Item).find(row => row.props.testID ===
        `editor-step-io-input-option-${JSON.stringify(reference)}`)?.props.detail;
    expect(valueFor({ kind: 'iteration', field: 'position' })).toBe('3');
    expect(valueFor({ kind: 'iteration', field: 'count' })).toBe(kind === 'items' ? '3' : '4');
    expect(valueFor({ kind: 'item', field: 'count' })).toBe(kind === 'items' ? '3' : '2');
    expect(valueFor({ kind: 'item', field: 'value' })).toBe(kind === 'items'
      ? 'third child'
      : JSON.stringify({ children: ['first child', 'selected child', 'third child'], total: 4 }));
    expect(home.requestsFor(route)).toEqual([]);
  });

  it('finds the contents of the selected value only in Values without reading Home', async () => {
    const step = (id: string, name: string) => ({
      kind: 'step' as const, id, name, document: { text: name, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Search Values', definition: createWorkflowDefinitionFixture({ blocks: [
        step('extract', 'Extract cards'), step('summarize', 'Draft summary'), step('notify', 'Notify'),
      ] }),
    }));
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={draftStore} blockId="notify" pins={[
      { occurrencePath: { blockId: 'extract', scope: [] }, output: 'Release 813 is ready' },
      { occurrencePath: { blockId: 'summarize', scope: [] }, output: 'Unrelated note' },
    ]} testIDPrefix="editor-step-io" />);
    await act(async () => { screen.changeTextByTestId('editor-step-io-input-search', 'release 813'); });
    expect(screen.getTextContent()).not.toContain('Release 813 is ready');
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    expect(screen.getTextContent()).toContain('Release 813 is ready');
    expect(screen.getTextContent()).not.toContain('Unrelated note');
    await act(async () => { screen.changeTextByTestId('editor-step-io-input-search', 'draft summary'); });
    expect(screen.getTextContent()).toContain('Unrelated note');
    expect(screen.getTextContent()).not.toContain('Release 813 is ready');
    expect(home.requestsFor(route)).toEqual([]);
  });

  it.each([
    { recorded: 'a cause', failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'deploy_refused', httpStatus: null }, errorCode: 'deploy_refused' },
    { recorded: 'only a reason', failureCause: undefined, errorCode: 'action_failed' },
  ])('shows a failure step what the failed step recorded when it left $recorded', async ({ failureCause, errorCode }) => {
    const step = (id: string) => ({ kind: 'step' as const, id, name: id,
      document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { ...step('deploy'), onFailure: { then: 'stop', steps: [step('notify')] } },
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Failure values', definition,
    }));
    const root = createWorkflowInvocationIndexFixture({ id: 'root', runId, sequence: '0' });
    const failed = createWorkflowInvocationIndexFixture({
      id: 'deploy-0', runId, parentRecordId: root.id, memberOrdinal: '0', sequence: '1', lifecycle: 'failed',
    });
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'input-values-account', runId, recordId: failed.id,
        sequence: failed.sequence, parentRecordId: failed.parentRecordId, memberOrdinal: failed.memberOrdinal, attempt: failed.attempt },
      progress: WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: failed.attempt,
        logicalInvocationRecordId: failed.id, invocationPath: { blockId: 'deploy', scope: [] },
        reason: { code: 'action_failed', message: 'The deployment was refused.', ...(failureCause ? { failureCause } : {}) },
      }),
    }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId, ownerAccountId: 'input-values-account', access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null,
      callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    home.answer(serverId, route, {
      select: raw => {
        const { invocationId, invocationIds } = raw as Readonly<{ invocationId?: string; invocationIds?: readonly string[] }>;
        return { body: invocationId === undefined && invocationIds === undefined
          ? { invocations: [root, failed], parentRevision: 2 }
          : { invocations: [failed], parentRevision: 2, keyCensus, progressEnvelopesByInvocationId: { [failed.id]: envelope } } };
      },
    });
    function Pane() {
      const lifetime = useActiveServerAccountScopeLifetime();
      const history = useWorkflowRunInvocationHistory(runId, lifetime);
      return <WorkflowStepIoInputPane draftStore={draftStore} blockId="notify" pins={[]} runId={runId}
        runDefinition={definition} runHistory={history} runLifetime={lifetime} testIDPrefix="editor-step-io" />;
    }
    const screen = await renderScreen(<Pane />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const detail = (field: 'errorCode' | 'cause') => screen.findAllByType(Item).find(row => row.props.testID ===
      `editor-step-io-input-option-${JSON.stringify({ kind: 'step_failure', field })}`)?.props.detail;
    await waitForHomeGovernance(() => { expect(detail('errorCode')).toBe(errorCode); });
    expect(detail('cause')).toBe(JSON.stringify(failureCause ?? { errorCode }));
  });

  it('opens the selected If branch to identify an ambiguous earlier producer from cold indexes', async () => {
    const code = (id: string) => ({ kind: 'code' as const, id, code: 'return input;', input: [] });
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'if', id: 'if', when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [code('a'), code('b')], otherwise: [code('c')] },
    ] });
    const draftStore = createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({
      draftId: sourceArtifactId, name: 'Conditional values', definition,
    }));
    const root = createWorkflowInvocationIndexFixture({ id: 'root', runId, sequence: '0' });
    const decision = createWorkflowInvocationIndexFixture({
      id: 'decision', runId, parentRecordId: root.id, memberOrdinal: '0', sequence: '1', lifecycle: 'completed',
    });
    const producer = createWorkflowInvocationIndexFixture({
      id: 'producer', runId, parentRecordId: decision.id, memberOrdinal: '0', sequence: '2', lifecycle: 'completed',
    });
    const consumer = createWorkflowInvocationIndexFixture({
      id: 'consumer', runId, parentRecordId: decision.id, memberOrdinal: '1', sequence: '3', lifecycle: 'completed',
    });
    const envelope = (index: typeof producer, data: Record<string, unknown>) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'input-values-account', runId, recordId: index.id,
        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', attempt: index.attempt, logicalInvocationRecordId: index.id, ...data,
      }),
    }));
    const envelopes = {
      [decision.id]: envelope(decision, { blockKind: 'if', invocationPath: { blockId: 'if', scope: [] },
        container: { kind: 'if', selected: 'then', nextBlockOrdinal: '2' } }),
      [producer.id]: envelope(producer, { blockKind: 'code', invocationPath: { blockId: 'a', scope: [] }, result: 'Selected branch result' }),
    };
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId, ownerAccountId: 'input-values-account', access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null,
      callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    const bodyReads: string[] = [];
    home.answer(serverId, route, {
      select: raw => {
        const { invocationId, invocationIds } = raw as Readonly<{ invocationId?: string; invocationIds?: readonly string[] }>;
        const ids = invocationId === undefined ? invocationIds : [invocationId];
        if (!ids) return { body: { invocations: [root, decision, producer, consumer], parentRevision: 4 } };
        bodyReads.push(...ids);
        const invocations = [decision, producer].filter(row => ids.includes(row.id));
        return { body: { invocations, parentRevision: 4, keyCensus, progressEnvelopesByInvocationId:
          Object.fromEntries(invocations.map(row => [row.id, envelopes[row.id]])) } };
      },
    });
    function Pane() {
      const lifetime = useActiveServerAccountScopeLifetime();
      const history = useWorkflowRunInvocationHistory(runId, lifetime);
      return <WorkflowStepIoInputPane draftStore={draftStore} blockId="b" pins={[]} runId={runId}
        runDefinition={definition} runHistory={history} runLifetime={lifetime} testIDPrefix="editor-step-io" />;
    }
    const screen = await renderScreen(<Pane />);
    await waitForHomeGovernance(() => expect(home.requestsFor(route).length).toBeGreaterThan(0));
    expect(bodyReads).toEqual([]);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Selected branch result'));
    expect(bodyReads).toEqual([decision.id, producer.id]);
  });

  it.each(['until', 'evaluate'] as const)('shows the accepted maximum in a reopened %s round', async kind => {
    const definition = createWorkflowDefinitionFixture({ blocks: [{
      kind: 'loop', id: 'rounds',
      repetition: kind === 'until'
        ? { kind, maxIterations: 7, stopWhen: { kind: 'exists', value: { kind: 'literal', value: true } } }
        : { kind, maxIterations: 7, history: 'all', evaluator: { kind: 'step', id: 'verdict',
            document: { text: 'Evaluate', references: [], attachments: [] }, input: [],
            result: { kind: 'decision', decisions: ['continue', 'stop'] } } },
      body: [{ kind: 'code', id: 'consumer', code: 'return input;', input: [] }],
    }] });
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Check rounds', definition });
    const edited = updateWorkflowBlock(draft, 'rounds', block => block.kind === 'loop'
      && (block.repetition.kind === 'until' || block.repetition.kind === 'evaluate')
      ? { ...block, repetition: { ...block.repetition, maxIterations: 11 } } : block);
    const screen = await renderScreen(<WorkflowStepIoInputPane draftStore={createWorkflowEditorReadable(edited)}
      blockId="consumer" runId={runId} runDefinition={definition} pins={[]} testIDPrefix="editor-step-io"
      occurrencePath={{ blockId: 'consumer', scope: [{ kind: 'iteration', blockId: 'rounds', index: 2 }] }} />);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    const valueFor = (field: 'position' | 'count') => screen.findAllByType(Item).find(row =>
      row.props.testID === `editor-step-io-input-option-${JSON.stringify({ kind: 'iteration', field })}`)?.props.detail;
    expect(valueFor('position')).toBe('3');
    expect(valueFor('count')).toBe('7');
  });

  it('reads the chosen earlier loop item in Values after the draft changes its selection', async () => {
    const authored = {
      kind: 'result' as const,
      producer: { blockId: 'generate', scope: { kind: 'item' as const, loopBlockId: 'variants',
        index: { kind: 'result' as const, producer: { blockId: 'choose', scope: { kind: 'current' as const } }, path: ['index'] } } },
      path: [],
    };
    const definition = createWorkflowDefinitionFixture({ blocks: [
      { kind: 'loop', id: 'variants', repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'second'] },
        execution: 'sequential', failurePolicy: 'collect_outcomes' },
        body: [{ kind: 'code', id: 'generate', code: 'return item;', input: [] }] },
      { kind: 'code', id: 'choose', code: 'return { index: 1 };', input: [] },
      { kind: 'code', id: 'review', code: 'return input;', input: [authored] },
    ] });
    const recorded = buildWorkflowEditorDraftFromDefinition({ draftId: sourceArtifactId, name: 'Choose a variant', definition });
    const edited = updateWorkflowBlock(recorded, 'review', block => block.kind === 'code' ? {
      ...block, input: [{ ...authored, producer: { ...authored.producer,
        scope: { ...authored.producer.scope, index: { kind: 'literal', value: 0 } } } }],
    } : block);
    const draftStore = createWorkflowEditorReadable(edited);
    const root = createWorkflowInvocationIndexFixture({ id: 'root', runId, sequence: '0' });
    const invocation = (id: string, parentRecordId: string, memberOrdinal: string, sequence: string) =>
      createWorkflowInvocationIndexFixture({ id, runId, parentRecordId, memberOrdinal, sequence, lifecycle: 'completed' });
    const loop = invocation('loop', root.id, '0', '1');
    const first = invocation('item-0', loop.id, '0', '2');
    const second = invocation('item-1', loop.id, '1', '4');
    const choose = invocation('choose', root.id, '1', '6');
    const candidates = [
      { index: loop, blockId: 'variants', scope: [], result: ['first', 'second'] },
      { index: invocation('generate-0', first.id, '0', '3'), blockId: 'generate',
        scope: [{ kind: 'iteration' as const, blockId: 'variants', index: 0 }], result: 'Wrong draft variant' },
      { index: invocation('generate-1', second.id, '0', '5'), blockId: 'generate',
        scope: [{ kind: 'iteration' as const, blockId: 'variants', index: 1 }], result: 'Recorded selected variant' },
      { index: choose, blockId: 'choose', scope: [], result: { index: 1 } },
    ];
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId, ownerAccountId: 'input-values-account', access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null,
      callerDataEncryptionKey: null, visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, recipients: [],
    });
    const bodyDemands: string[][] = [];
    home.answer(serverId, route, {
      select: raw => {
        const { invocationId, invocationIds } = raw as Readonly<{ invocationId?: string; invocationIds?: readonly string[] }>;
        const ids = invocationIds ?? (invocationId === undefined ? [] : [invocationId]);
        if (ids.length === 0) return { body: { invocations: [root, first, second, ...candidates.map(entry => entry.index)], parentRevision: 2 } };
        bodyDemands.push([...ids]);
        const selected = candidates.filter(entry => ids.includes(entry.index.id));
        return { body: { invocations: selected.map(entry => entry.index), parentRevision: 2, keyCensus,
          progressEnvelopesByInvocationId: Object.fromEntries(selected.map(({ index, blockId, scope, result }) => [
            index.id, serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
              mode: 'plain',
              binding: { v: 1, purpose: 'invocation_progress', accountId: 'input-values-account', runId, recordId: index.id,
                sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
              progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: blockId === 'variants' ? 'loop' : 'code',
                attempt: index.attempt, logicalInvocationRecordId: index.id, invocationPath: { blockId, scope }, result }),
            })),
          ])) } };
      },
    });
    function Pane() {
      const lifetime = useActiveServerAccountScopeLifetime();
      const history = useWorkflowRunInvocationHistory(runId, lifetime);
      return <WorkflowStepIoInputPane draftStore={draftStore} blockId="review" pins={[]} runId={runId}
        runDefinition={definition} runHistory={history} runLifetime={lifetime} testIDPrefix="editor-step-io" />;
    }
    const screen = await renderScreen(<Pane />);
    expect(bodyDemands).toEqual([]);
    await openSources(screen);
    await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
    await waitForHomeGovernance(() => {
      const row = screen.findAllByType(Item).find(item => item.props.testID ===
        `editor-step-io-input-option-${JSON.stringify(authored)}`);
      expect(row?.props.detail).toBe('Recorded selected variant');
    });
    expect(bodyDemands).toEqual([['loop', 'choose'], ['generate-1']]);
    expect(screen.getTextContent()).not.toContain('Wrong draft variant');
  });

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
              name: 'Read files',
              document: { text: 'Produce', references: [], attachments: [] },
              input: [],
              result: { kind: 'text' },
            },
            {
              kind: 'step',
              id: 'consumer',
              name: 'Read files',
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
        workspace: { descriptor: {
          machineId: 'machine-1',
          directory: `/worktrees/producer-${item}/src`,
          checkoutRootPath: `/worktrees/producer-${item}`,
        } },
      });
      const consumerProgress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        attempt: consumerIndex.attempt,
        logicalInvocationRecordId: consumerIndex.id,
        invocationPath: consumerPath,
        ...(item === 1 ? {
          reason: { code: 'selected_attempt_failure', message: 'Checks were unavailable on the selected attempt.' },
          result: { checked: 'Yes' },
          resultContract: { kind: 'json', schema: { type: 'object', properties: {
            checked: { type: 'string', title: 'Checks recorded on this run' },
          } } },
        } : item === 0 ? { result: 'Consumer output 0' } : {}),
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
    const laterAttempt = createWorkflowInvocationIndexFixture({
      ...items[1]!.consumerIndex, id: 'consumer-1-retry', sequence: '11', attempt: '1',
    });
    const otherOccurrenceAttempts = ['1', '2'].map(attempt => createWorkflowInvocationIndexFixture({
      ...items[2]!.consumerIndex, id: `consumer-2-retry-${attempt}`, sequence: `1${Number(attempt) + 1}`, attempt,
    }));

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
                : [entry.frame, entry.producerIndex, entry.consumerIndex]), laterAttempt, ...otherOccurrenceAttempts],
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
      run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: scope.accountId }),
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

      const selectInputGroup = async (group: '0' | 'all' | 'step:producer' | 'step:consumer') => {
        await screen.pressByTestIdAsync(`editor-step-io-input-filter-${group}`);
        await flushHookEffects({ frames: 1 });
      };

      // Every source but Workspace is open before Values asks, so one request can carry them all.
      const { t } = await import('@/text');
      await openSources(screen, t('workflows.workspace.title'));

      await selectInputGroup('0');
      await screen.pressByTestIdAsync('editor-step-io-input-mode:values');
      await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('happier-repo');
        expect(screen.getTextContent()).not.toContain('Producer output 1');
      });
      await flushHookEffects({ cycles: 2, frames: 1 });
      expect.soft(progressRequests(), 'the Inputs group sends no body requests').toEqual([]);

      await selectInputGroup('all');
      // The Workspace group starts folded; its producer path shows only once it is opened.
      const workspace = screen.findAll(node => node.props.accessibilityLabel === t('workflows.workspace.title')
        && typeof node.props.testID === 'string' && typeof node.props.expanded === 'boolean').at(-1);
      expect(workspace?.props.expanded).toBe(false);
      expect(screen.getTextContent()).not.toContain('/worktrees/producer-1/src');
      await screen.pressByTestIdAsync(workspace!.props.testID);
      await waitForHomeGovernance(() => {
        const text = screen.getTextContent();
        expect(text).toContain('Producer output 1');
        expect(text).toContain('Producer output 0');
        expect(text).toContain('happier-repo');
        expect(text).toContain('Beta');
        expect(text).toContain('/worktrees/producer-1/src');
        expect(text).toMatch(/\/worktrees\/producer-1(?:\s|$)/u);
        expect(text).not.toContain('/worktrees/producer-0/src');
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


      expect(screen.getTextContent()).toContain('Consumer output 0');
      await selectInputGroup('step:consumer');
      expect(screen.getTextContent()).toContain('Consumer output 0');
      expect(screen.getTextContent()).not.toContain('Producer output 1');
      await selectInputGroup('step:producer');
      expect(screen.getTextContent()).toContain('Producer output 1');
      expect(screen.getTextContent()).not.toContain('Consumer output 0');
      await screen.pressByTestIdAsync('editor-step-io-input-mode:schema');
      const sections = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith('-toggle')
        && typeof node.props.accessibilityLabel === 'string').map(node => node.props.accessibilityLabel);
      expect(sections).toContain('1 · Read files');
      expect(sections.filter(name => name.startsWith('2 · '))).toEqual([]);

      // The exact recorded Output uses the contract opened with the invocation.
      await screen.pressByTestIdAsync('editor-step-io-tabs:output');
      await waitForHomeGovernance(() => {
        expect(screen.findByType(VirtualizedList as never)?.props.data).toEqual(expect.arrayContaining([
          expect.objectContaining({ label: 'Checks recorded on this run', text: 'Yes' }),
        ]));
      });
      expect(screen.getTextContent()).toContain('Checks were unavailable on the selected attempt.');
      expect(screen.getTextContent()).toContain('Attempt 1 of 2');
      expect(openedBodyIds).not.toContain(laterAttempt.id);
      expect(screen.getTextContent()).not.toContain('Edited since the run');
      await act(async () => {
        const draft = draftStore.get();
        draftStore.set(updateWorkflowBlock(draft, 'producer', block => block.kind === 'step'
          ? { ...block, document: { ...block.document, text: 'Change a different prompt' } } : block));
      });
      expect(screen.getTextContent()).not.toContain('Edited since the run');
      await act(async () => {
        const draft = draftStore.get();
        draftStore.set(updateWorkflowBlock(draft, 'consumer', block => block.kind === 'step'
          ? { ...block, document: { ...block.document, text: 'Consume with the fix' } } : block));
      });
      expect(screen.getTextContent()).toContain('Edited since the run');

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
      // The Input pane remounted after the Output tab, so its further sources start folded again.
      await openSources(screen);

      await waitForHomeGovernance(() => {
        const text = screen.getTextContent();
        expect(text).toContain('Producer output 0');
        expect(text).toContain('Alpha');
        expect(text).toContain('/worktrees/producer-0/src');
        expect(text).toMatch(/\/worktrees\/producer-0(?:\s|$)/u);
        expect(text).not.toContain('/worktrees/producer-1/src');
      });

      // Query both exact occurrences again on the same loaded Run. A warm lookup
      // serializes each requested path once, without re-encoding candidate paths.
      const producerPaths = items.slice(0, 2).map(item => item.producerPath);
      const producerProgress = await renderHook((paths: typeof producerPaths) => useWorkflowInputProducerProgress({
        enabled: true, runId, definition, visitProducerPaths: read => { paths.forEach(path => read(path)); },
      }), { initialProps: producerPaths.slice(0, 1) });
      const stringify = JSON.stringify;
      let pathSerializations = 0;
      const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
        if (value?.blockId === 'producer' && Array.isArray(value.scope)) pathSerializations += 1;
        return Reflect.apply(stringify, JSON, [value, ...args]);
      });
      try {
        const progress = await producerProgress.rerender(producerPaths);
        expect([...progress.values()].map(producer => producer.result)).toEqual(['Producer output 0', 'Producer output 1']);
        expect(pathSerializations).toBeLessThanOrEqual(producerPaths.length);

        // The third item reached the consumer without running this producer.
        const missing = await producerProgress.rerender([items[2]!.producerPath]);
        expect(missing.size).toBe(0);
      } finally {
        stringifySpy.mockRestore();
        await producerProgress.unmount();
      }
    } finally {
      await screen.unmount();
      restorePopoverGlobals();
    }
  });
});
