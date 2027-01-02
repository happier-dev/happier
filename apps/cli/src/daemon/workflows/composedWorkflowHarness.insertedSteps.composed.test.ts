import { omissionDefinition, startRunForOmissionRepair, holdOmissionTurn, insertedAgentInput } from './composedWorkflowHarnessCases.composed.testkit';
import { openWorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, agentTarget, currentness, leafLabel, openRowProgress, readSessionReadiness, rowFor, sessionId, sessionInputBoundary, step, unexpectedWorkflowDefinitions, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowRunRevisionRecordIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { buildComposerExpressionAttachmentV1, ComposerAttachmentInstanceIdV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { ActionsSettingsV1Schema, ActionIdSchema, WorkflowActionOutputSchemasV1, type WorkflowDefinitionV1, type WorkflowStep } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { encodeWorkflowRunDefinitionRevisionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createWorkflowActionReplayPolicyReader } from './workflowActionContext';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WorkflowRuntimeInterruption } from './coordinator';
import { type WorkflowSessionStartup } from './sessionStepExecutor';


it.each(['second editor', 'two restarts', 'refused Preset', 'omitted before start'] as const)(
  'materializes a newly inserted Agent for the Workflow starter: %s', async mode => {
    const source = step('source');
    const tail = step('tail');
    const starter = 'workflow-original-starter';
    const editor = 'workflow-other-editor';
    const sourceReady = Promise.withResolvers<void>();
    const letSourceFinish = Promise.withResolvers<void>();
    const agentReady = Promise.withResolvers<void>();
    const letAgentFinish = Promise.withResolvers<void>();
    const hold = async (gate: Promise<void>, signal?: AbortSignal) => {
      const stopped = Promise.withResolvers<void>();
      const abort = () => stopped.reject(signal?.reason);
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, { once: true });
      try { await Promise.race([gate, stopped.promise]); }
      finally { signal?.removeEventListener('abort', abort); }
    };
    const sourceResult = 'The first Agent produced this result';
    const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: sourceResult } }, { onObserve: async (id, signal) => {
      if (id === 'source') {
        sourceReady.resolve();
        await hold(letSourceFinish.promise, signal);
      }
      if (id === 'added') {
        agentReady.resolve();
        await hold(letAgentFinish.promise, signal);
      }
    } });
    const launches = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: 'inserted-session' }));
    const launchProfile = vi.fn(async () => LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
      id: 'starter-private-preset', name: 'Private Preset', createdAt: 1, updatedAt: 1 }));
    const heldFresh = step('held-fresh', { execution: { conversation: { kind: 'fresh' } },
      onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } } });
    const original = omissionDefinition([source, tail, heldFresh]);
    const inserted = step('added', { input: [insertedAgentInput], execution: {
      conversation: { kind: 'fresh' },
      ...(mode === 'refused Preset' ? { profileId: 'starter-private-preset' } : {}),
    } });
    const run = await startRunForOmissionRepair(original, {
      sessionInput, sessionStartup: launches, readLaunchProfile: launchProfile,
    }, undefined, undefined, undefined, { starter, editor });
    const reclaim = async (attempt: number) => run.storage.execute({ operation: 'transition', runId: run.runId,
      parentAttempt: attempt, expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    const firstLifetime = new AbortController();
    const secondLifetime = new AbortController();
    const first = run.coordinate(0, firstLifetime.signal);
    void first.then(() => sourceReady.reject(new Error('Source turn was never observed')), sourceReady.reject);
    let second: typeof first | undefined;
    try {
      await sourceReady.promise;
      const edited = await run.edit(0, omissionDefinition([source, inserted, tail, heldFresh]));
      if (mode === 'refused Preset') {
        expect(edited).toMatchObject({ ok: true, result: { kind: 'needs_new_start' } });
        expect(launchProfile).not.toHaveBeenCalled();
      } else {
        expect(edited).toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        const selector = { recordId: workflowRunRevisionRecordIdV1(run.runId, editor, 'omission-repair-0') };
        const retained = await run.storage.execute({ operation: 'run-revisions.read', runId: run.runId, selector });
        expect(openWorkflowRunRevisionRecordV1({ mode: 'plain', accountId: starter, runId: run.runId, selector,
          revisionRecord: (retained as { revisionRecord?: unknown }).revisionRecord })).toMatchObject({
          kind: 'available', content: { attribution: { editorAccountId: editor } },
        });
        expect(launches).not.toHaveBeenCalled();
      }
      if (mode === 'omitted before start') {
        await expect(run.edit(1, original)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
      }
      if (mode === 'two restarts') {
        firstLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(1);
        second = run.coordinate(1, secondLifetime.signal);
        void second.then(() => agentReady.reject(new Error('Inserted Agent turn was never observed')), agentReady.reject);
        letSourceFinish.resolve();
        await agentReady.promise;
        secondLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(second).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(2);
      }
      letSourceFinish.resolve();
      letAgentFinish.resolve();
      await expect(mode === 'two restarts' ? run.coordinate(2) : first).resolves.toMatchObject({ state: 'succeeded' });
      expect(openRowProgress(run.storage, rowFor(run.storage, 'source')!).result).toBe(sourceResult);
      expect(rowFor(run.storage, 'tail')?.lifecycle).toBe('completed');
      if (mode === 'refused Preset' || mode === 'omitted before start') {
        expect(launches).not.toHaveBeenCalled();
        expect(rowFor(run.storage, 'added')).toBeUndefined();
      } else {
        expect(launches).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          actionAdmission: expect.objectContaining({ context: expect.objectContaining({
            actionCaller: expect.objectContaining({ authenticatedStarterV1: { requestRef: 'initial-workflow-start',
              requester: { serverId: 'server-1', accountId: starter } } }),
          }) }),
        }));
        const inputs = sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added');
        expect(inputs).toHaveLength(1);
        expect(inputs[0]![0].text).toContain(sourceResult);
        expect(rowFor(run.storage, 'added')?.lifecycle).toBe('completed');
      }
    } finally {
      letSourceFinish.resolve();
      letAgentFinish.resolve();
      await Promise.allSettled([first, second]);
    }
  });

it.each(['sign-in', 'Saved Secret', 'approval profile', 'folder', 'transcript Action', 'Code',
  'Wait with the chat of the Run', 'Agent with the chat of the Run', 'Wait with a chat named by a step', 'Wait with the Discussion of the Run',
  'Agent with an attachment', 'Agent with an image by id', 'Agent with a skill'] as const)(
  'refuses a second editor inserting an unheld %s', async choice => {
    const source = step('source');
    const producedSessionId = 'session-named-by-the-preceding-agent';
    const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: producedSessionId } });
    const launches = vi.fn<WorkflowSessionStartup>(async () => ({ sessionId: 'do-not-launch' }));
    const readTranscript = vi.fn(async () => { throw new Error('Unheld transcript access'); });
    const engine = buildBackendTargetKeyV2(agentTarget);
    const operand = {
      'sign-in': { modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: engine,
        providerConnectionId: 'unheld-provider-connection', modelId: 'work-model' } } },
      'Saved Secret': { secretReferenceOverlay: { v: 1, bindings: {
        API_KEY: { ref: 'happier:shared-secret:v1:unheld-secret', revision: 1 },
      } } },
      'approval profile': { approvalProfileId: 'broader-approval-profile' },
      folder: { organizationPlacement: { folderId: 'unheld-folder', tagIds: [] } },
    };
    const wait = (input: NonNullable<WorkflowStep['input']>[number]): WorkflowDefinitionV1['blocks'][number] => ({ kind: 'wait', id: 'added',
      document: { text: 'Is this right?', references: [], attachments: [] }, input: [input], result: { kind: 'text' } });
    const fresh = { execution: { conversation: { kind: 'fresh' } } } as const;
    const reads = {
      'Wait with the chat of the Run': wait({ kind: 'session_context', recentTurns: 200 }),
      'Agent with the chat of the Run': step('added', { input: [{ kind: 'session_context', recentTurns: 200 }],
        execution: { conversation: { kind: 'fresh' } } } as Partial<WorkflowStep>),
      'Wait with a chat named by a step': wait({ kind: 'session_context', recentTurns: 200, session: insertedAgentInput }),
      'Wait with the Discussion of the Run': wait({ kind: 'discussion_context', scope: 'so_far' }),
      'Agent with an attachment': step('added', { ...fresh, document: { text: 'Look at this', references: [], attachments: [
        buildComposerExpressionAttachmentV1({ kind: 'pack_asset', packId: 'pack', assetId: 'asset', version: '1', label: 'Somebody else’s' }, ComposerAttachmentInstanceIdV1Schema.parse(randomUUID()), 'Task'),
      ] } } as Partial<WorkflowStep>),
      'Agent with an image by id': step('added', { ...fresh, input: [], imageInputs: [insertedAgentInput] } as Partial<WorkflowStep>),
      'Agent with a skill': step('added', { ...fresh, document: { text: 'Use it', attachments: [],
        references: [{ kind: 'happier.skill', ref: 'skill:private-notes', token: '@private-notes' }] } } as Partial<WorkflowStep>),
    };
    const added: WorkflowDefinitionV1['blocks'][number] = choice in reads ? reads[choice as keyof typeof reads] : choice === 'transcript Action'
      ? { kind: 'action', id: 'added', actionId: 'session.transcript.get', input: { sessionId: insertedAgentInput } }
      : choice === 'Code'
        ? { kind: 'code', id: 'added', input: [insertedAgentInput], code: 'return { value: input };', timeoutMs: 3_000 }
        : step('added', { input: [insertedAgentInput], execution: { conversation: { kind: 'fresh' }, ...operand[choice as keyof typeof operand] } } as Partial<WorkflowStep>);
    const heldFresh = step('held-fresh', { execution: { conversation: { kind: 'fresh' } },
      onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } } });
    const run = await startRunForOmissionRepair(omissionDefinition([source, heldFresh]), { sessionInput: held.input, sessionStartup: launches,
      action: { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionTranscriptGet: readTranscript }),
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
          serverId: 'server-1', runtimeAccountId: 'workflow-original-starter' }),
        observeRun: async () => { throw new Error('Leaf must not start a detached Run'); } },
    }, undefined, undefined, undefined, { starter: 'workflow-original-starter', editor: 'workflow-other-editor' });
    const running = run.coordinate(0);
    void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
    try {
      await held.started.promise;
      expect.soft(await run.edit(0, omissionDefinition([source, added, heldFresh]))).toMatchObject({
        ok: true, result: { kind: 'needs_new_start' },
      });
    } finally { held.release.resolve(); await running; }
    expect(launches).not.toHaveBeenCalled();
    expect(readTranscript).not.toHaveBeenCalled();
    expect(rowFor(run.storage, added.id)).toBeUndefined();
    expect(openRowProgress(run.storage, rowFor(run.storage, source.id)!).result).toBe(producedSessionId);
  },
);

it('runs the reworded inserted Agent with the real preceding result', async () => {
  const source = step('source');
  const actualResult = 'Prepared by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const added = step('added', { input: [insertedAgentInput] });
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, added])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.read()).resolves.toMatchObject({ ok: true, result: {
      editor: { steps: expect.arrayContaining([expect.objectContaining({ blockId: added.id,
        fields: expect.arrayContaining(['instructions']), remainingPieces: 1 })]) },
    } });
    await expect(run.edit(1, omissionDefinition([source, { ...added, document: { ...added.document, text: 'Reworded Agent' } }])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls[1]?.[0].text).toContain(actualResult);
  expect(leafLabel(held.input.enqueue.mock.calls[1]![0].text)).toBe('Reworded Agent');
  expect(openRowProgress(run.storage, rowFor(run.storage, added.id)!).definitionRevision).toBe(2);
});

it('counts present steps before and after the coordinator restarts with a Run edit', async () => {
  const source = step('source');
  const omitted = step('omitted');
  const added = step('added', { input: [insertedAgentInput] });
  const sourceReady = Promise.withResolvers<void>();
  const finishSource = Promise.withResolvers<void>();
  const startedAdded = Promise.withResolvers<void>();
  const finishAdded = Promise.withResolvers<void>();
  const lifetime = new AbortController();
  const stopped = Promise.withResolvers<void>();
  lifetime.signal.addEventListener('abort', () => stopped.resolve(), { once: true });
  const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: 'Result produced before restart' } }, {
    onObserve: async (id, signal) => {
      if (id === 'source') {
        sourceReady.resolve();
        await Promise.race([finishSource.promise, stopped.promise]);
        signal?.throwIfAborted();
      } else if (id === 'added') {
        startedAdded.resolve();
        await finishAdded.promise;
      }
    },
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source, omitted]), { sessionInput });
  const readProgress = async () => {
    const read = await run.read();
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error('Run details unavailable');
    const { run: summary } = WorkflowRunGetResultV1Schema.parse(read.result);
    return { state: summary.state, progress: summary.stepProgress };
  };
  const first = run.coordinate(0, lifetime.signal);
  void first.then(() => sourceReady.reject(new Error('Source turn was never observed')), sourceReady.reject);
  let restarted: typeof first | undefined;
  try {
    await sourceReady.promise;
    await expect(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 0 } });
    await expect(run.edit(0, omissionDefinition([source, added, omitted])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 3, completed: 0 } });
    await expect(run.edit(1, omissionDefinition([source, added])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 0 } });
    lifetime.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    restarted = run.coordinate(1);
    void restarted.then(() => startedAdded.reject(new Error('Inserted Agent turn was never observed')), startedAdded.reject);
    finishSource.resolve();
    await startedAdded.promise;
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'running', progress: { total: 2, completed: 1 } });
    finishAdded.resolve();
    await expect(restarted).resolves.toMatchObject({ state: 'succeeded' });
    await expect.soft(readProgress()).resolves.toMatchObject({ state: 'succeeded', progress: { total: 2, completed: 2, skipped: 0 } });
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    finishSource.resolve();
    finishAdded.resolve();
    await Promise.allSettled(restarted ? [first, restarted] : [first]);
  }
});

it('shows a completed inserted Agent in Workflow Run details for owners and viewers', async () => {
  const source = step('source');
  const tail = step('tail');
  const sourceResult = 'Prepared by the original step';
  const addedResult = 'Completed by the inserted step';
  const held = holdOmissionTurn('source', {
    source: { kind: 'final_text', text: sourceResult },
    added: { kind: 'final_text', text: addedResult },
  });
  const added = step('added', { name: 'New inspection', input: [insertedAgentInput] });
  const definition = omissionDefinition([source, tail]);
  const run = await startRunForOmissionRepair(definition, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: run.context }))
      .resolves.not.toHaveProperty('revisedDefinition');
    await expect(run.edit(0, omissionDefinition([source, added, tail])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls.find(([request]) => leafLabel(request.text) === 'added')?.[0].text).toContain(sourceResult);

  const ownerDetail = await run.owner.execute({ actionId: 'workflow.run.get',
    input: { runId: run.runId, includeEditableSteps: true }, context: run.context });
  expect(ownerDetail).toMatchObject({ editor: { kind: 'unavailable', reason: 'ineligible_state' },
    definition: { blocks: [{ id: 'source' }, { id: 'tail' }] } });

  const viewerAccount = 'workflow-view-only-account';
  const viewer = createWorkflowRunActionOwner({
    resolveAccountId: async () => viewerAccount,
    definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    storage: { ...run.storage, execute: async operation => {
      const result = await run.storage.execute(operation);
      // Home's authorized read for this viewer carries the same plain content with view access.
      if (result && typeof result === 'object' && 'keyCensus' in result && result.keyCensus
        && typeof result.keyCensus === 'object') {
        return { ...result, keyCensus: { ...result.keyCensus, access: 'view' } };
      }
      return result;
    } },
  });
  const viewerContext = { ...run.context, surface: 'ui' as const, authority: 'present_user' as const,
    runtimeAccountId: viewerAccount };
  const viewerDetail = await viewer.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: viewerContext });
  expect(viewerDetail).toMatchObject({ callerAccess: { canEdit: false }, run: { state: 'succeeded' },
    definition: { blocks: [{ id: 'source' }, { id: 'tail' }] } });
  expect(viewerDetail).not.toHaveProperty('editor');
  const invocations = await viewer.execute({ actionId: 'workflow.run.invocations.list',
    input: { runId: run.runId, includeContent: true }, context: viewerContext });
  expect(invocations).toMatchObject({ invocationDetails: expect.arrayContaining([expect.objectContaining({
    progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: added.id }), result: addedResult }),
  })]) });
  const revisedBlocks = [{ id: 'source' }, { id: 'added', name: 'New inspection' }, { id: 'tail' }];
  expect(ownerDetail).toMatchObject({ revisedDefinition: { blocks: revisedBlocks } });
  expect(viewerDetail).toMatchObject({ revisedDefinition: { blocks: revisedBlocks } });
  const insertedLeaf = { sourceKey: '$root', blockId: added.id, selection: { agentTarget } };
  expect.soft(ownerDetail).toMatchObject({ insertedStepLeaves: [insertedLeaf] });
  expect.soft(viewerDetail).toMatchObject({ insertedStepLeaves: [insertedLeaf] });
});

it.each(['words', 'model'] as const)('shows everybody the %s a step has now, while the Workflow Run goes on and after it ended', async change => {
  const { readWorkflowRunShownLeaves, readWorkflowRunShownSteps } = await import('../../../../../apps/ui/sources/sync/domains/workflows/workflowRunStepEdits');
  const modelSelection = { v: 1 as const, updatedAt: 1, ref: {
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: null, modelId: 'held-model' } };
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: 'Prepared' } });
  const source = step('source', { execution: { modelSelection } });
  const tail = step('tail');
  const definition = omissionDefinition([source, tail, step('last')]);
  const accounts = { starter: 'starting-member', editor: 'editing-member' };
  const run = change === 'model'
    ? await startRunForOmissionRepair(definition, { sessionInput: held.input }, undefined, undefined, undefined, accounts)
    : await startRunForOmissionRepair(definition, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  const read = async () => {
    const result = WorkflowRunGetResultV1Schema.parse(await run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: run.context }));
    const shown = readWorkflowRunShownSteps(result).blocks.map(block => block.kind === 'step' ? { id: block.id, text: block.document.text, execution: block.execution } : null);
    const model = readWorkflowRunShownLeaves(result.acceptedContext.materializedLeaves, result.insertedStepLeaves)
      ?.find(leaf => leaf.blockId === 'tail')?.selection.modelSelection;
    return { result, shown, model };
  };
  const now = change === 'words' ? step('tail', { document: { text: 'tail in green', references: [], attachments: [] } })
    : step('tail', { execution: { modelSelection } });
  let before: Awaited<ReturnType<typeof read>>;
  try {
    await held.started.promise;
    before = await read();
    expect(before.result).not.toHaveProperty('revisedDefinition');
    await expect(run.edit(0, omissionDefinition([source, now, step('last')])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.edit(1, omissionDefinition([source, now])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    const changed = before.shown.map(block => block?.id !== 'tail' ? block : change === 'words'
      ? { ...block, text: 'tail in green' } : { ...block, execution: expect.objectContaining({ modelSelection }) });
    const during = await read();
    expect(during.shown).toEqual(changed);
    expect(during.model?.ref).toEqual(change === 'words' ? undefined : modelSelection.ref);
    expect(during.result.definition).toEqual(before.result.definition);
    held.release.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    const ended = await read();
    expect(ended.shown).toEqual(changed);
    expect(ended.model).toEqual(during.model);
  } finally { held.release.resolve(); await running; }
});

it('queues an inserted Agent until a piece with its real preceding result has room to start', async () => {
  const sourcesReady = Promise.withResolvers<void>();
  const letSourcesFinish = Promise.withResolvers<void>();
  const agentReady = Promise.withResolvers<void>();
  const letAgentFinish = Promise.withResolvers<void>();
  const source = step('source');
  const added = step('added', { oneAtATime: true, input: [insertedAgentInput] });
  const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [1, 2] } }, body: [source] } satisfies WorkflowDefinitionV1['blocks'][number];
  const sessionInput = sessionInputBoundary({ source: { kind: 'final_text', text: 'Ready from the preceding Agent' } },
    { onObserve: async id => {
      if (id === 'source') { sourcesReady.resolve(); await letSourcesFinish.promise; }
      if (id === 'added') { agentReady.resolve(); await letAgentFinish.promise; }
    } });
  const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput });
  const running = run.coordinate(0);
  void running.then(() => {
    sourcesReady.reject(new Error('Source turn was never observed'));
    agentReady.reject(new Error('Inserted Agent turn was never observed'));
  }, error => { sourcesReady.reject(error); agentReady.reject(error); });
  void agentReady.promise.catch(() => undefined);
  const addedRows = () => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === 'added');
  try {
    await sourcesReady.promise;
    await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, added] }])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    letSourcesFinish.resolve();
    await agentReady.promise;
    await vi.waitFor(() => expect(addedRows().map(({ index }) => index.lifecycle).sort()).toEqual(['running', 'waiting_for_capacity']));
    expect(sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added')).toHaveLength(1);
  } finally { letSourcesFinish.resolve(); letAgentFinish.resolve(); await running; }
  expect(addedRows().map(({ index }) => index.lifecycle)).toEqual(['completed', 'completed']);
  const inputs = sessionInput.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'added');
  expect(inputs).toHaveLength(2);
  for (const [request] of inputs) expect(request.text).toContain('Ready from the preceding Agent');
});

it.each(['action', 'code'] as const)('materializes an inserted %s against the preceding Agent result', async kind => {
  const source = step('source');
  const actualResult = 'request-produced-by-source';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const actionInput = {
    v: 1, browserSessionId: 'browser-session', viewId: 'view', navigationGeneration: 1, requestedBy: 'agent',
    requesterRef: { kind: 'workflow', id: 'added' }, actionKind: 'waitFor', timeoutMs: 5_000,
    payload: { locator: 'text=Ready' },
  };
  const block: WorkflowDefinitionV1['blocks'][number] = kind === 'action'
    ? { kind, id: 'added', actionId: 'browser.automation.waitFor', input: {
      ...Object.fromEntries(Object.entries(actionInput).map(([field, value]) => [field, { kind: 'literal', value }])),
      automationRequestId: insertedAgentInput,
    } }
    : { kind, id: 'added', input: [insertedAgentInput], code: 'return { value: input };', timeoutMs: 3_000 };
  const runtimeActionExecute = vi.fn(async () => ({
    v: 1, automationRequestId: actualResult, status: 'succeeded',
    durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
    navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0,
  }));
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input, action: {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
      serverId: 'server-1', runtimeAccountId: accountId }),
    observeRun: async () => { throw new Error('Leaf must not start a detached Run'); },
  } });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, block])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  const retained = openRowProgress(run.storage, rowFor(run.storage, block.id)!);
  expect(retained.definitionRevision).toBe(1);
  if (kind === 'action') {
    expect(runtimeActionExecute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ actionId: 'browser.automation.waitFor',
        input: expect.objectContaining({ automationRequestId: actualResult }) }));
  } else {
    expect(retained.result).toEqual({ value: actualResult });
  }
});

it('replays the starter-approved inserted Action using the result of the preceding Agent', async () => {
  const source = step('source');
  const message = 'Produced by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: message } });
  const actionId = 'webhooks.call';
  const webhook = { kind: 'action', id: 'added', actionId, input: {
    url: { kind: 'literal', value: 'https://example.test/workflow' }, body: insertedAgentInput,
  } } satisfies WorkflowDefinitionV1['blocks'][number];
  const artifactId = 'inserted-action-approval';
  let approval: ApprovalRequest | null = null;
  let readReplay: ReturnType<typeof createWorkflowActionReplayPolicyReader>;
  const webhookCall = vi.fn<NonNullable<Parameters<typeof createActionExecutor>[0]['webhookCall']>>(async (input, context) => {
    expect(input.body).toBe(message);
    expect.soft(await readReplay(context)).toMatchObject({
      actionCaller: { kind: 'workflowRun', runId: run.runId,
        authenticatedStarterV1: { requester: { accountId, serverId: 'server-1' } } },
    });
    return { status: 200, body: 'received' };
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), webhookCall,
    approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
    approvalsGet: async () => approval,
    approvalsUpdate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input, action: {
    executor,
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'server-1',
      serverIdentityId: 'server-1', runtimeAccountId: accountId, actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
      }) }),
    observeApproval: async ({ artifactId, onApproved }) => {
      expect.soft(approval).toMatchObject({ actionId, actionArgs: { body: message }, status: 'open' });
      expect(webhookCall).not.toHaveBeenCalled();
      await onApproved?.();
      await expect(executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId }))
        .resolves.toMatchObject({ ok: true });
      if (!approval) throw new Error('Missing recorded approval');
      const recorded = buildActionExecuteResultFromRecordedApprovalExecution(approval);
      if (!recorded) throw new Error('Approval replay did not settle');
      return recorded;
    },
    observeRun: async () => { throw new Error('The webhook does not start a detached Run'); },
  } }, undefined, undefined, undefined, { starter: accountId, editor: accountId });
  readReplay = createWorkflowActionReplayPolicyReader(createWorkflowActionAdmissionReader({
    storage: run.storage, nativeAccountId: accountId, resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
  }), async execution => buildWorkflowActionContext(execution));
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, webhook])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  const outcome = await running;
  const row = rowFor(run.storage, webhook.id);
  const progress = row && openRowProgress(run.storage, row);
  expect(outcome, JSON.stringify({ outcome, progress, approval })).toMatchObject({ state: 'succeeded' });
  expect(webhookCall).toHaveBeenCalledTimes(1);
  expect(openRowProgress(run.storage, rowFor(run.storage, webhook.id)!)).toMatchObject({
    definitionRevision: 1, result: { status: 200, body: 'received' },
  });
});

it('leaves the preceding Agent result intact when an inserted child Workflow is refused', async () => {
  const source = step('source');
  const actualResult = 'Prepared by the preceding Agent';
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: actualResult } });
  const call = { kind: 'workflow', id: 'added', workflowRef: 'builtin:child',
    input: { prepared: insertedAgentInput } } satisfies WorkflowDefinitionV1['blocks'][number];
  const child: WorkflowDefinitionV1 = {
    ...omissionDefinition([step('child', { input: [{ kind: 'input', name: 'prepared' }] })]),
    inputs: [{ name: 'prepared', valueType: 'string', required: true }],
  };
  const run = await startRunForOmissionRepair(omissionDefinition([source]), { sessionInput: held.input },
    async () => ({ definition: child, sourceKey: call.workflowRef }));
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, call])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'unsupported_change' } });
  } finally { held.release.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(held.input.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['source']);
  expect(rowFor(run.storage, call.id)).toBeUndefined();
});

it.each(['without replacement', 'with an inserted handler'] as const)('hands off a failure when its handler is left out before admission: %s', async mode => {
  const source = step('source');
  const handler = { kind: 'action', id: 'omit', actionId: 'browser.automation.waitFor', runWhen: 'failure', input: {
    v: { kind: 'literal', value: 1 }, automationRequestId: { kind: 'literal', value: 'handler' },
    browserSessionId: { kind: 'literal', value: 'browser-session' }, viewId: { kind: 'literal', value: 'view' },
    navigationGeneration: { kind: 'literal', value: 1 }, requestedBy: { kind: 'literal', value: 'agent' },
    requesterRef: { kind: 'literal', value: { kind: 'workflow', id: 'handler' } },
    actionKind: { kind: 'literal', value: 'waitFor' }, timeoutMs: { kind: 'literal', value: 5000 },
    payload: { kind: 'literal', value: { locator: 'text=Ready' } },
  } } satisfies WorkflowDefinitionV1['blocks'][number];
  const last = step('last');
  const question = { kind: 'wait', id: 'replacement', runWhen: 'failure',
    document: { text: 'Can the Run recover?', references: [], attachments: [] },
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const waiting = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<void>();
  const run = await startRunForOmissionRepair(omissionDefinition([source, handler, last]), {
    sessionInput: sessionInputBoundary({ source: 'failed' }),
    action: {
      executor: createActionExecutor(createUnavailableActionTransportDeps()),
      buildContext: async execution => {
        waiting.resolve();
        await prepared.promise;
        return { ...buildWorkflowActionContext(execution), bypassApprovals: true };
      },
      observeRun: async () => { throw new Error('A left-out Action must not start'); },
    },
  });
  const running = run.coordinate(0);
  void running.then(() => waiting.reject(new Error('The handler was not prepared')), waiting.reject);
  try {
    await waiting.promise;
    await expect(run.edit(0, omissionDefinition([source, ...(mode === 'with an inserted handler' ? [question] : []), last])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { prepared.resolve(); }
  await expect(running).resolves.toMatchObject({
    state: mode === 'without replacement' ? 'failed' : 'waiting_for_review',
  });
  if (mode === 'with an inserted handler') {
    expect(rowFor(run.storage, question.id)?.lifecycle).toBe('waiting_for_review');
  }
  expect(rowFor(run.storage, 'last')).toBeUndefined();
});

it.each(['retained', 'left out'] as const)('hands off a failure when an inserted handler is %s', async mode => {
  const source = step('source');
  const last = step('last');
  const question = { kind: 'wait', id: 'handler', runWhen: 'failure',
    document: { text: 'Can the Run recover?', references: [], attachments: [] },
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const before = omissionDefinition([source, last]);
  const held = holdOmissionTurn('source', { source: 'failed' });
  const run = await startRunForOmissionRepair(before, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('The source did not start')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([source, question, last])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    if (mode === 'left out') {
      await expect(run.edit(1, before))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    }
  } finally { held.release.resolve(); }
  // The source is still recoverable when it fails with no handler. A former
  // handler must never let the ordinary successor execute past that failure.
  await expect(running).resolves.toMatchObject({ state: mode === 'retained' ? 'waiting_for_review' : 'interrupted' });
  expect(rowFor(run.storage, source.id)?.lifecycle).toBe('failed');
  expect(rowFor(run.storage, question.id)?.lifecycle).toBe(mode === 'retained' ? 'waiting_for_review' : undefined);
  expect(rowFor(run.storage, last.id)).toBeUndefined();
});

it('retries the result consumer on its admitted revision after inserting two questions', async () => {
  const source = step('source');
  const target = step('target');
  const firstQuestion = { kind: 'wait', id: 'question-one',
    document: { text: 'What should the next step read?', references: [], attachments: [] },
    input: [{ kind: 'result', producer: { blockId: source.id, scope: { kind: 'current' } }, path: [] }],
    result: { kind: 'text' } } satisfies WorkflowDefinitionV1['blocks'][number];
  const secondQuestion = { ...firstQuestion, id: 'question-two' };
  const consumer = { ...target, input: [{ kind: 'result', producer: { blockId: firstQuestion.id, scope: { kind: 'current' } }, path: [] }] } satisfies WorkflowStep;
  const sourceStarted = Promise.withResolvers<void>();
  const letSourceFinish = Promise.withResolvers<void>();
  const targetStarted = Promise.withResolvers<void>();
  const letTargetFail = Promise.withResolvers<void>();
  const input = sessionInputBoundary({ target: 'failed' }, { onObserve: async id => {
    if (id === 'source') {
      sourceStarted.resolve();
      await letSourceFinish.promise;
    }
    if (id === 'target') {
      targetStarted.resolve();
      await letTargetFail.promise;
    }
  } });
  const enqueue = input.enqueue.getMockImplementation()!;
  input.enqueue.mockImplementation(async request => {
    const reply = await enqueue(request);
    if (reply.localId !== 'target') return reply;
    const previouslyShipped = input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === 'target').length;
    return previouslyShipped === 1 ? reply : { ...reply, localId: 'target-retry' };
  });
  const run = await startRunForOmissionRepair(omissionDefinition([source, target]), { sessionInput: input },
    undefined, undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  const reclaim = async (attempt: number) => run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: attempt,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  const initial = run.coordinate(0);
  void initial.then(() => sourceStarted.reject(new Error('Source did not start')), sourceStarted.reject);
  try {
    await sourceStarted.promise;
    await expect(run.edit(0, omissionDefinition([source, firstQuestion, consumer])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { letSourceFinish.resolve(); }
  await expect(initial).resolves.toMatchObject({ state: 'waiting_for_review' });
  const openedQuestion = rowFor(run.storage, firstQuestion.id)!;
  await expect(run.executor.execute(ActionIdSchema.parse('workflow.run.invocations.complete_review'), {
    runId: run.runId, invocation: { recordId: openedQuestion.id }, expectedContentRevision: openedQuestion.contentRevision,
    mode: 'use_result', value: 'answer retained for retry',
  }, { ...run.context, surface: 'ui' })).resolves.toMatchObject({ ok: true });
  await reclaim(1);
  const middle = run.coordinate(1);
  void middle.then(() => targetStarted.reject(new Error('Target did not start')), targetStarted.reject);
  try {
    await targetStarted.promise;
    await expect(run.edit(1, omissionDefinition([source, firstQuestion, consumer, secondQuestion])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
  } finally { letTargetFail.resolve(); }
  await expect(middle).resolves.toMatchObject({ state: 'interrupted' });
  const prior = rowFor(run.storage, target.id)!;
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: prior.id }, context: run.context,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  expect(retry).toMatchObject({ kind: 'available' });
  if (retry?.kind !== 'available') throw new Error('Expected the middle consumer to be retryable');
  await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
    runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: prior.id },
    causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
  } })).resolves.toMatchObject({ disposition: 'accepted' });
  vi.mocked(axios.get).mockImplementation(async (url) => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
      return { status: 200, data: { pending: [] } };
    }
    return readSessionReadiness(url);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body) => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/target/withdraw`) {
      return { status: 200, data: { outcome: 'already_delivered' } };
    }
    return writeSessionReadiness(url, body);
  });
  await reclaim(2);
  await expect(run.coordinate(2)).resolves.toMatchObject({ state: 'waiting_for_review' });
  const retried = run.storage.rows().find(({ index }) => index.attempt === '1')?.index;
  expect(retried?.lifecycle).toBe('completed');
  expect(openRowProgress(run.storage, retried!)).toMatchObject({
    definitionRevision: encodeWorkflowRunDefinitionRevisionV1(1), input: { input: ['answer retained for retry'] },
  });
  expect(input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === 'target').map(([call]) => call.text))
    .toEqual([expect.stringContaining('answer retained for retry'), expect.stringContaining('answer retained for retry')]);
  expect(rowFor(run.storage, secondQuestion.id)?.lifecycle).toBe('waiting_for_review');
});

it.each([
  ['root', false], ['if', false], ['loop', false],
  ['root', true], ['if', true], ['loop', true],
] as const)('keeps additions on the correct side of a retried %s step (restart: %s)', async (kind, restart) => {
  const a = step('a');
  const b = step('b');
  const resultFrom = (id: string) => ({
    ...insertedAgentInput, producer: { ...insertedAgentInput.producer, blockId: id }, path: [],
  });
  const c = step('c', { input: [resultFrom(b.id)] });
  const before = step('before-c');
  const after = step('after-c', { input: [resultFrom(c.id)] });
  const yes = { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true },
    right: { kind: 'literal', value: true } } as const;
  type Blocks = WorkflowDefinitionV1['blocks'];
  const definition = (body: Blocks) => {
    const containers = {
      if: { kind: 'if', id: 'body', when: yes, then: body, otherwise: [] },
      loop: { kind: 'loop', id: 'body', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body },
    } satisfies Record<Exclude<typeof kind, 'root'>, Blocks[number]>;
    return omissionDefinition(kind === 'root' ? body : [containers[kind]]);
  };
  const reachedC = Promise.withResolvers<void>();
  const letCFail = Promise.withResolvers<void>();
  const resumedValue = 'Produced by the retried Agent';
  const predecessorValue = 'Produced by the second Agent';
  const input = sessionInputBoundary({
    [b.id]: { kind: 'final_text', text: predecessorValue },
    [c.id]: 'failed',
    'c-retry': { kind: 'final_text', text: resumedValue },
  }, { onObserve: async id => {
    if (id === c.id) {
      reachedC.resolve();
      await letCFail.promise;
    }
  } });
  const enqueue = input.enqueue.getMockImplementation()!;
  input.enqueue.mockImplementation(async request => {
    const reply = await enqueue(request);
    const count = input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === c.id).length;
    return reply.localId === c.id && count > 1 ? { ...reply, localId: 'c-retry' } : reply;
  });
  const prompts = () => input.enqueue.mock.calls.map(([call]) => call.text);
  const run = await startRunForOmissionRepair(definition([a, b, c]), { sessionInput: input },
    undefined, undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  let lostDaemon = false;
  if (restart) {
    const execute = run.storage.execute;
    vi.spyOn(run.storage, 'execute').mockImplementation(async operation => {
      if (!lostDaemon && operation.operation === 'transition' && operation.state === 'interrupted') {
        expect(rowFor(run.storage, c.id)?.lifecycle).toBe('failed');
        lostDaemon = true;
        throw new WorkflowRuntimeInterruption();
      }
      return execute(operation);
    });
  }
  const reclaim = async (attempt: number) => run.storage.execute({ operation: 'transition', runId: run.runId,
    parentAttempt: attempt, expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  const first = run.coordinate(0);
  void first.then(() => reachedC.reject(new Error('The third Agent did not start')), reachedC.reject);
  try {
    await reachedC.promise;
    expect(prompts()[2]).toContain(predecessorValue);
    await expect(run.edit(0, definition([a, before, b, c, after])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.read()).resolves.toMatchObject({ ok: true, result: { editor: {
      steps: expect.arrayContaining([expect.objectContaining({ blockId: before.id, remainingPieces: 0 })]),
    } } });
  } finally { letCFail.resolve(); }
  if (restart) {
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(lostDaemon).toBe(true);
    await reclaim(1);
    await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'interrupted' });
  } else {
    await expect(first).resolves.toMatchObject({ state: 'interrupted' });
  }
  expect(prompts().map(leafLabel)).toEqual([a.id, b.id, c.id]);
  expect(rowFor(run.storage, before.id)).toBeUndefined();
  expect(rowFor(run.storage, after.id)).toBeUndefined();
  const prior = rowFor(run.storage, c.id)!;
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: prior.id }, context: run.context,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  if (retry?.kind !== 'available') throw new Error('Expected Retry on the third Agent');
  vi.mocked(axios.get).mockImplementation(async url =>
    new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`
      ? { status: 200, data: { pending: [] } } : readSessionReadiness(url));
  vi.mocked(axios.post).mockImplementation(async (url, body) =>
    new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/${c.id}/withdraw`
      ? { status: 200, data: { outcome: 'already_delivered' } } : writeSessionReadiness(url, body));
  await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
    runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: prior.id },
    causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
  } })).resolves.toMatchObject({ disposition: 'accepted' });
  const attempt = restart ? 2 : 1;
  await reclaim(attempt);
  await run.coordinate(attempt);
  expect(prompts().map(leafLabel)).toEqual([a.id, b.id, c.id, c.id, after.id]);
  expect(prompts().at(-1)).toContain(resumedValue);
  expect(rowFor(run.storage, before.id)).toBeUndefined();
  expect(rowFor(run.storage, after.id)?.lifecycle).toBe('completed');
});
