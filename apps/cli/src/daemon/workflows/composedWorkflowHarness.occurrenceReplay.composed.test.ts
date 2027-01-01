import { fanOutDefinition } from './composedWorkflowHarnessCases.composed.testkit';
import { accountId, agentTarget, createDirectRunKeyFixture, currentness, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, ActionIdSchema, WorkflowActionOutputSchemasV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, resolveWorkflowRunDataKeyV1, WorkflowRunRecipientCensusResponseV1Schema, type WorkflowDefinitionV1, type WorkflowRunDataKeyV1, type WorkflowStep } from '@happier-dev/protocol';
import type { WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.each([
  ['root', 'failed', false],
  ['group', 'failed', false],
  ['group', 'failed', true],
  ['nested', 'failed', false],
  ['item', 'failed', false],
  ['group', 'recovered', false],
  ['group', 'cleanup_failed', false],
  ['group', 'condition_false', false],
  ['group', 'no_work', false],
  ['group', 'cancelled', false],
] as const)('replays an edited cleanup with the original body outcome (%s, %s, restart: %s)', async (scope, outcome, restart) => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'safe-yolo' as const,
    externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory } } };
  const stopped = outcome === 'no_work' || outcome === 'cancelled';
  const finishSummary = 'No files needed review in this revision.';

  const makeDefinition = (prompt: string): WorkflowDefinitionV1 => {
    const body: WorkflowDefinitionV1['blocks'] = outcome === 'no_work'
      ? [step('inspect'), { kind: 'finish', id: 'work', outcome: 'no_work',
        summary: { kind: 'result', producer: { blockId: 'inspect', scope: { kind: 'current' } }, path: [] } }, step('after')]
      : [...(scope === 'root' ? [step('successful-neighbour')] : []), step('work', outcome === 'recovered' ? { onFailure: { then: 'continue', steps: [step('explain')] } }
        : outcome === 'condition_false' ? { onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 },
          right: { kind: 'literal', value: 2 } } } : {}),
        ...(outcome === 'cancelled' ? [step('after')] : [])];
    const always = [step('cleanup', { document: { text: prompt, references: [], attachments: [] } })];
    const group: WorkflowDefinitionV1['blocks'][number] = { kind: 'group', id: 'group', body, always };
    const blocks: WorkflowDefinitionV1['blocks'] = scope === 'root' ? body
      : [scope === 'nested' ? { kind: 'group', id: 'outer', body: [group, step('later')], always: [step('outer-cleanup')] }
        : scope === 'item' ? { kind: 'loop', id: 'items', body: [group],
          repetition: { kind: 'items', items: { kind: 'literal', value: ['only'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' } }
        : group, step('publish')];
    return { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks,
      ...(scope === 'root' ? { alwaysAtEnd: always } : stopped ? { alwaysAtEnd: [step('root-cleanup')] } : {}) };
  };
  const definition = makeDefinition('cleanup');
  // Collecting item outcomes lets the Run go on after the failed item, as in the source Run.
  const publishes = (!stopped && outcome !== 'failed') || scope === 'item';
  const following = [...(scope === 'nested' ? ['outer-cleanup'] : []), ...(publishes ? ['publish'] : []),
    ...(stopped ? ['root-cleanup'] : [])];
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with cleanup' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const start = async (definition: WorkflowDefinitionV1, prior?: WorkflowRunStorageTestkit) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    await owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', sourceArtifactId, definition,
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: rowFor(prior, 'cleanup')!.id,
          fromOccurrencePath: { blockId: 'cleanup',
            scope: scope === 'item' ? [{ kind: 'iteration', blockId: 'items', index: 0 }] : [] } } } : {}) } }),
      context,
    });
    return storage;
  };
  const run = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>, signal?: AbortSignal) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
      ...(signal ? { signal, storageSignal: signal } : {}),
    });
  };
  const original = await start(definition);
  const originalInput = sessionInputBoundary(outcome === 'cancelled'
    ? { work: { kind: 'cancelled', message: 'Provider stopped the turn' }, cleanup: 'failed' }
    : outcome === 'no_work' ? { inspect: { kind: 'final_text', text: finishSummary }, cleanup: 'failed' }
    : outcome === 'cleanup_failed' || outcome === 'condition_false' ? { cleanup: 'failed' } : { work: 'failed' });
  const originalResult = await run(original, originalInput);
  const failure = { state: 'failed', reason: 'session_input_failed' };
  const bodyStop = outcome === 'no_work' ? { state: 'skipped', reason: 'no_work' }
    : { state: 'cancelled', reason: 'session_input_cancelled' };
  expect(originalResult).toMatchObject(stopped ? bodyStop : outcome === 'recovered' || scope === 'item'
    ? { state: 'succeeded' } : failure);
  expect(rowFor(original, 'work')?.lifecycle).toBe(outcome === 'no_work' || outcome === 'cleanup_failed' ? 'completed'
    : outcome === 'cancelled' ? 'cancelled' : outcome === 'condition_false' ? 'skipped' : 'failed');
  const reopen = (storage: WorkflowRunStorageTestkit) =>
    owner.execute({ actionId: 'workflow.run.get', input: { runId: storage.run().id }, context });
  if (outcome === 'no_work') {
    await expect(reopen(original)).resolves.toMatchObject({ run: { state: 'skipped', skippedSummary: finishSummary } });
    const replacement = sessionInputBoundary();
    const { settledTerminalCustody, ...durableOutcome } = originalResult;
    expect(settledTerminalCustody).toBe(true);
    await expect(run(original, replacement)).resolves.toEqual(durableOutcome);
    expect(replacement.enqueue).not.toHaveBeenCalled();
  }
  if (stopped) {
    // The failed cleanup is selectable in Debug, even when the body stopped quietly.
    expect(rowFor(original, 'cleanup')?.lifecycle).toBe('failed');
    expect(originalInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual([outcome === 'cancelled' ? 'work' : 'inspect', 'cleanup', 'root-cleanup']);
  }

  let prior = original;
  for (const prompt of outcome === 'failed' || outcome === 'no_work' ? ['revised cleanup', 'final cleanup'] : ['revised cleanup']) {
    const replay = await start(makeDefinition(prompt), prior);
    const interruption = new AbortController();
    const cleanupFails = outcome === 'no_work' && prior === original;
    const sessionInput = sessionInputBoundary(cleanupFails ? { [prompt]: 'failed' } : {}, { onObserve: async label => {
      if (restart && prior === original && label === prompt && !interruption.signal.aborted) {
        interruption.abort(new Error('daemon_restart'));
        interruption.signal.throwIfAborted();
      }
    } });
    if (restart && prior === original) {
      await expect(run(replay, sessionInput, interruption.signal)).rejects.toThrow();
      expect(interruption.signal.aborted).toBe(true);
      expect(rowFor(replay, 'cleanup')?.lifecycle).toBe('running');
      expect(rowFor(replay, 'publish')).toBeUndefined();
    }
    const result = await run(replay, sessionInput);
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text));
    expect(sent).toEqual([prompt, ...following]);
    expect(result).toMatchObject(stopped ? bodyStop : publishes ? { state: 'succeeded' } : failure);
    expect(replay.run().state).toBe(stopped ? bodyStop.state : publishes ? 'succeeded' : 'failed');
    if (stopped) {
      expect.soft(await reopen(replay)).toMatchObject({ run: { state: bodyStop.state,
        ...(outcome === 'no_work' ? { skippedSummary: finishSummary } : {}) } });
    }
    expect(rowFor(replay, 'work')).toBeUndefined();
    expect(rowFor(replay, 'cleanup')?.lifecycle).toBe(cleanupFails ? 'failed' : 'completed');
    if (scope === 'root') {
      await expect(reopen(replay)).resolves.toMatchObject({
        run: { state: 'failed' },
        replay: {
          reused: [{ blockId: 'successful-neighbour', scope: [] }],
          reusedFailures: [{ blockId: 'work', scope: [] }],
        },
      });
    }
    prior = replay;
  }
});

it.each(['A', 'B'] as const)('opens the actual Run %s producer after two edited occurrence replays', async (producerRun) => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const resultReference = { kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] } as const;
  const makeDefinition = (first: string, second: string, handler = 'explain'): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [
      step('first', { document: { text: first, references: [], attachments: [] } }),
      step('second', { document: { text: second, references: [], attachments: [] }, input: [{ ...resultReference }],
        onFailure: { then: 'stop', steps: [step('explain', { document: { text: handler, references: [], attachments: [] } })] } }),
    ],
    finalOutput: { ...resultReference },
  });
  const definition = makeDefinition('first', 'second');
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for repeated replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const run = async (definition: WorkflowDefinitionV1, sessionInput: ReturnType<typeof sessionInputBoundary>,
    prior?: WorkflowRunStorageTestkit, cut?: string) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    const attempt = prior && cut ? rowFor(prior, cut)! : undefined;
    if (attempt) expect(attempt.lifecycle).toBe(cut === 'first' ? 'completed' : 'failed');
    const admitted = await actions({
      actionId: 'workflow.run.start',
      input: { runId, source: { kind: 'inline', sourceArtifactId, definition,
        ...(prior && attempt ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: attempt.id,
          fromOccurrencePath: openRowProgress(prior, attempt).invocationPath } } : {}) } },
      context,
    });
    expect(admitted).toMatchObject({ admission: 'created' });
    const result = await workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
    return { storage, result, prompts: sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)) };
  };

  const a = await run(definition, sessionInputBoundary({ second: 'failed', explain: 'failed' }));
  expect(a.result.state).toBe('failed');
  expect(a.prompts).toEqual(['first', 'second', 'explain']);
  expect(rowFor(a.storage, 'second')?.lifecycle).toBe('failed');
  expect(rowFor(a.storage, 'explain')?.lifecycle).toBe('failed');
  if (producerRun === 'A') {
    const handler = await run(makeDefinition('first', 'second', 'edited handler'), sessionInputBoundary(), a.storage, 'explain');
    expect(handler.result).toMatchObject({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(handler.prompts).toEqual([]);
  }
  const b = await run(makeDefinition(producerRun === 'A' ? 'first' : 'edited first', 'edited second'),
    sessionInputBoundary({ 'edited second': 'failed' }), a.storage, producerRun === 'A' ? 'second' : 'first');
  expect(b.result.state).toBe('failed');
  expect(b.prompts).toEqual(producerRun === 'A' ? ['edited second', 'explain'] : ['edited first', 'edited second', 'explain']);
  const inputs = sessionInputBoundary();
  const c = await run(makeDefinition(producerRun === 'A' ? 'first' : 'edited first', 'final second'), inputs, b.storage, 'second');
  expect(c.result.state).toBe('succeeded');
  expect(c.prompts).toEqual(['final second']);
  const answer = producerRun === 'A' ? 'first' : 'edited first';
  expect(inputs.enqueue.mock.calls[0]?.[0].text).toContain(answer);
  const result = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(
    await actions({ actionId: 'workflow.run.get', input: { runId: c.storage.run().id }, context }));
  expect(result).toMatchObject({ result: answer, replay: { sourceRunId: b.storage.run().id } });
  const source = result.finalOutputSource!;
  const opened = await actions({ actionId: 'workflow.run.invocations.get',
    input: { runId: source.runId, invocationId: source.recordId }, context });
  const producer = producerRun === 'A' ? a.storage : b.storage;
  expect(opened).toMatchObject({ invocation: {
    index: { runId: producer.run().id, id: rowFor(producer, 'first')!.id }, progress: { result: answer },
  } });
});

it.each(['plain', 'e2ee'] as const)('retains the original failed Command reading after two occurrence replays (%s)', async mode => {
  const directory = await projectDirectory();
  const { encryption, admissionCensus } = await createDirectRunKeyFixture(mode);
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [
    { kind: 'action', id: 'measure', actionId: 'machines.command.run', report: { kind: 'reading' },
      input: { command: { kind: 'literal', value: 'exit 7' } },
      onFailure: { then: 'continue', steps: [step('record-failure')] } },
    step('report'),
  ] };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with a failed measurement' } }) },
    resolveEncryption: async () => encryption, randomBytes,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const report = { reading: { kind: 'unavailable', reason: 'command_failed' },
    revision: 'original-commit', environment: 'source', runner: machineId } as const;
  const machineCommandRun = vi.fn(async () => ({ exitCode: 7, stdout: '', stderr: '', report }));
  const action = { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), bypassApprovals: true,
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  const run = async (prompt: string, prior?: Readonly<{ storage: WorkflowRunStorageTestkit; runCrypto: WorkflowRunDataKeyV1 }>) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    stores.set(runId, storage);
    const fromOccurrencePath = { blockId: 'report', scope: [] };
    await expect(actions({ actionId: 'workflow.run.start', context, input: { runId,
      source: { kind: 'inline', sourceArtifactId, definition: { ...definition,
        blocks: [definition.blocks[0]!, step('report', { document: { text: prompt, references: [], attachments: [] } })] },
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.storage.run().id,
          sourceAttemptId: rowFor(prior.storage, 'report', prior.runCrypto)!.id,
          fromOccurrencePath } } : {}) },
    } })).resolves.toMatchObject({ admission: 'created' });
    const acceptedEnvelope = storage.acceptedEnvelope()!;
    const sessionInput = sessionInputBoundary();
    await expect(workflowDaemonProcess({ directory, storage, sessionInput, action, encryption })({ runId, attempt: 0,
      expectedRevision: storage.run().revision, accountCurrentness: encryption.witness, acceptedEnvelope }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text)))
      .toEqual(prior ? [prompt] : ['record-failure', prompt]);
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census: WorkflowRunRecipientCensusResponseV1Schema.parse(
      await storage.execute({ operation: 'run-key.census', runId })) });
    if (resolved.kind !== 'available') throw new Error(resolved.reason);
    return { storage, runCrypto: resolved.encryption.runCrypto };
  };
  const original = await run('report');
  const originalInvocation = rowFor(original.storage, 'measure', original.runCrypto)!;
  const { runId, id, attempt } = originalInvocation;
  const reading = { reading: report.reading, source: { revision: report.revision, environment: report.environment, runner: report.runner,
    invocation: { runId, invocationRecordId: id, invocationAttempt: attempt } } };
  await expect(actions({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: id }, context })).resolves.toMatchObject({
    invocation: { index: { lifecycle: 'failed' }, progress: { reason: { code: 'command_failed' }, reading } },
  });

  let prior = original;
  for (const prompt of ['edited report', 'final report']) {
    const replay = await run(prompt, prior);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...replay.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: replay.storage.run().id },
      envelope: parseWorkflowStoredContentEnvelopeV1(replay.storage.acceptedEnvelope()!),
    });
    if (opened.kind !== 'available' || !('executionSeed' in opened.content) || opened.content.executionSeed?.kind !== 'replay') {
      throw new Error('Replay seed did not open');
    }
    const priorCommand = opened.content.executionSeed.source.facts.find(fact => fact.index.id === id);
    expect.soft(priorCommand, prompt).toMatchObject({ index: { runId, id, lifecycle: 'failed' },
      progress: { reason: { code: 'command_failed' }, reading } });
    expect(priorCommand?.progress.result).toBeUndefined();
    expect(rowFor(replay.storage, 'measure', replay.runCrypto)).toBeUndefined();
    prior = replay;
  }
  expect(machineCommandRun).toHaveBeenCalledOnce();
});

it('preserves the typed reason from a mixed Parallel result across occurrence replays', async () => {
  const directory = await projectDirectory();
  const sourceArtifactId = 'def-1';
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const result = { kind: 'result' as const, producer: { blockId: 'fan', scope: { kind: 'current' as const } }, path: [] };
  const makeDefinition = (prompt: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [fanOutDefinition('collect_outcomes').blocks[0]!, {
      kind: 'if', id: 'check-outcomes', when: {
        kind: 'all', conditions: [
          { kind: 'compare', operator: 'eq', left: { ...result, path: [0, 'status'] }, right: { kind: 'literal', value: 'completed' } },
          { kind: 'compare', operator: 'eq', left: { ...result, path: [1, 'reason'] }, right: { kind: 'literal', value: 'session_input_failed' } },
        ],
      },
      then: [step('matched', { document: { text: prompt, references: [], attachments: [] } })],
      otherwise: [step('other-outcome')],
    }],
  });
  const definition = makeDefinition('matched');
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow with branch outcomes' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  let prior: WorkflowRunStorageTestkit | undefined;
  for (const prompt of ['matched', 'matched again', 'matched once more']) {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    stores.set(runId, storage);
    await owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', sourceArtifactId, definition: makeDefinition(prompt),
        ...(prior ? { replay: { intent: 'from_occurrence', runId: prior.run().id, sourceAttemptId: rowFor(prior, 'check-outcomes')!.id,
          fromOccurrencePath: { blockId: 'check-outcomes', scope: [] } } } : {}) } }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
    });
    const sessionInput = sessionInputBoundary({ bad: 'failed' });
    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: storage.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: 'succeeded' });
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
    expect(sent.map(leafLabel)).toEqual(prior ? [prompt] : expect.arrayContaining(['good', 'bad', prompt]));
    expect(rowFor(storage, 'other-outcome')).toBeUndefined();
    prior = storage;
  }
});

it.each(['Run Role override', 'saved Role'] as const)('checks the %s when replaying an edited Workflow', async (roleSource) => {
  const directory = await projectDirectory();
  const roleId = 'local-reviewer';
  const savedRole = roleSource === 'saved Role';
  const roleOverrides = savedRole ? [] : [{ roleId, secondOpinion: 'encouraged' as const }];
  const role = {
    roleId, name: 'Local reviewer', runsAs: { kind: 'session' as const },
    engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
    instructions: roleInstructionsFromTextV1('Check the original assumptions.'),
  };
  let savedInstructions = role.instructions;
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: { conversation: retainedConversationDefaults().conversation, roleId },
    ...(savedRole ? {} : { roles: [role] }), blocks: [
      step('first'),
      step('second', { input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] }),
    ],
  };
  const sourceArtifactId = 'def-1';
  const sourceRunId = randomUUID();
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const start = (input: unknown, storage: WorkflowRunStorageTestkit) => createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for Role replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({
      ...(savedRole ? { roleSelection: { settingsRoles: { [roleId]: {
        name: role.name, engine: role.engine, runsAs: role.runsAs, instructions: savedInstructions,
        workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true,
      } } } } : {}),
      effects: { resolveTargetAvailability: async () => true },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  }).execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
  });
  const execute = async (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition }, roleOverrides }, source);
  const originalInputs = sessionInputBoundary();
  originalInputs.observe.mockImplementationOnce(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: 'answer from the source Run' } };
  });
  await expect(execute(source, originalInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(originalInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');

  const revised = { ...definition, blocks: [definition.blocks[0]!, step('second', {
    ...(definition.blocks[1] as WorkflowStep),
    document: { text: 'revised second', references: [], attachments: [] },
  })] };
  for (const explicitlyResend of [true, false]) {
    const runId = randomUUID();
    const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const input = {
      runId, source: { kind: 'inline', sourceArtifactId, definition: revised, replay: { intent: 'from_occurrence', runId: sourceRunId,
        sourceAttemptId: rowFor(source, 'second')!.id, fromOccurrencePath: { blockId: 'second', scope: [] } } },
      ...(explicitlyResend ? { roleOverrides } : {}),
    };
    await start(input, destination);
    const replayInputs = sessionInputBoundary();
    await expect(execute(destination, replayInputs)).resolves.toMatchObject({ state: 'succeeded' });
    expect(replayInputs.enqueue.mock.calls).toHaveLength(1);
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('revised second');
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');
    expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(destination.acceptedEnvelope()!),
    })).toMatchObject({ kind: 'available', content: { roleOverrides,
      materializedLeaves: expect.arrayContaining([expect.objectContaining({ blockId: 'second',
        role: expect.objectContaining({ secondOpinion: savedRole ? 'off' : 'encouraged' }) })]),
    } });
    await expect(start(input, destination)).resolves.toMatchObject({ run: { id: runId } });
  }

  const replayWith = (roleOverrides: unknown, storage: WorkflowRunStorageTestkit, runId: string) => start({
    runId, source: { kind: 'inline', sourceArtifactId, definition: revised, replay: { intent: 'from_occurrence', runId: sourceRunId,
      sourceAttemptId: rowFor(source, 'second')!.id, fromOccurrencePath: { blockId: 'second', scope: [] } } }, roleOverrides,
  }, storage);
  if (savedRole) {
    savedInstructions = roleInstructionsFromTextV1('Check the revised documentation.');
    const repeatId = randomUUID();
    const repeat = createWorkflowRunStorageTestkit({ runId: repeatId, machineId, origin: { kind: 'direct' } });
    await start({ runId: repeatId, source: { kind: 'inline', definition, replay: { runId: sourceRunId } } }, repeat);
    const repeatedInputs = sessionInputBoundary();
    await expect(execute(repeat, repeatedInputs)).resolves.toMatchObject({ state: 'succeeded' });
    expect(repeatedInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the original assumptions.');

    const editedId = randomUUID();
    const edited = createWorkflowRunStorageTestkit({ runId: editedId, machineId, origin: { kind: 'direct' } });
    await expect(replayWith([], edited, editedId)).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
    expect(edited.acceptedEnvelope()).toBeFalsy();
    return;
  }
  const sameChoiceId = randomUUID();
  const sameChoice = createWorkflowRunStorageTestkit({ runId: sameChoiceId, machineId, origin: { kind: 'direct' } });
  await replayWith([{ roleId, secondOpinion: 'encouraged', workspaceWrites: 'allow' }], sameChoice, sameChoiceId);
  const sameChoiceInputs = sessionInputBoundary();
  await expect(execute(sameChoice, sameChoiceInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(sameChoiceInputs.enqueue).toHaveBeenCalledOnce();
  expect(sameChoiceInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');

  const changedId = randomUUID();
  const changed = createWorkflowRunStorageTestkit({ runId: changedId, machineId, origin: { kind: 'direct' } });
  await expect(replayWith([{ roleId, secondOpinion: 'off' }], changed, changedId)).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
  expect(changed.acceptedEnvelope()).toBeFalsy();
});

it('replays an edited Workflow from its failed step after a conditional Role loses its default Agent', async () => {
  const directory = await projectDirectory();
  const roleId = 'local-reviewer';
  const defaultAgentKey = buildBackendTargetKeyV2(agentTarget);
  const laterAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const laterAgentKey = buildBackendTargetKeyV2(laterAgent);
  const sourceArtifactId = 'def-1';
  const sourceRunId = randomUUID();
  const runId = randomUUID();
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const first = step('first', { execution: { roleId } });
  const second = step('second', { execution: { agentTarget: laterAgent },
    input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] });
  const condition = { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } } as const;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { conversation: retainedConversationDefaults().conversation },
    blocks: [{ kind: 'if', id: 'check', when: condition, then: [first, second], otherwise: [] }] };
  const settingsRoles = { [roleId]: {
    name: 'Local reviewer', runsAs: { kind: 'session' as const }, instructions: roleInstructionsFromTextV1('Check the assumptions.'),
    workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true,
  } };
  let availableAgentTargetKeys = [defaultAgentKey, laterAgentKey];
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : destination).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Workflow for conditional Role replay' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({
      roleSelection: { settingsRoles, defaultEngine: { agentTargetKey: defaultAgentKey }, availableAgentTargetKeys },
      effects: { resolveTargetAvailability: async ({ selection }) =>
        !selection.agentTarget || availableAgentTargetKeys.includes(buildBackendTargetKeyV2(selection.agentTarget)) },
    }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } },
  });
  const execute = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition } });
  const originalInputs = sessionInputBoundary({ second: 'failed' });
  originalInputs.observe.mockImplementationOnce(async request => {
    await request.onInputMaterialized?.(Date.now());
    return { ok: true, sessionId: request.sessionId, localId: request.localId,
      result: { kind: 'final_text', text: 'answer from the source Run' } };
  });
  await expect(execute(source, originalInputs)).resolves.toMatchObject({ state: 'interrupted', reason: 'session_input_failed' });
  expect(originalInputs.enqueue.mock.calls).toHaveLength(2);
  expect(originalInputs.enqueue.mock.calls[0]?.[0].text).toContain('Check the assumptions.');
  expect(originalInputs.enqueue.mock.calls[1]?.[0].text).toContain('answer from the source Run');
  expect(rowFor(source, 'first')?.lifecycle).toBe('completed');
  const failed = rowFor(source, 'second')!;
  expect(failed.lifecycle).toBe('failed');

  availableAgentTargetKeys = [laterAgentKey];
  const revised = { ...definition, blocks: [{ kind: 'if', id: 'check', when: condition, then: [first, step('second', {
    ...second, document: { text: 'revised second', references: [], attachments: [] },
  })], otherwise: [] }] };
  await expect(start({ runId, source: { kind: 'inline', sourceArtifactId, definition: revised,
    replay: { intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId: failed.id,
      fromOccurrencePath: { blockId: 'second', scope: [] } } } })).resolves.toMatchObject({ run: { id: runId } });
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(destination.acceptedEnvelope()!),
  });
  expect(accepted.kind).toBe('available');
  if (accepted.kind !== 'available') throw new Error(accepted.kind);
  const unavailable = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'first');
  expect(unavailable).toMatchObject({ unavailableEngine: { code: 'target_unavailable', reason: 'engine_unavailable', roleId } });
  expect(unavailable?.role).toBeUndefined();
  const replayInputs = sessionInputBoundary();
  await expect(execute(destination, replayInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect(replayInputs.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['revised second']);
  expect(replayInputs.enqueue.mock.calls[0]?.[0].text).toContain('answer from the source Run');
});

it('replays a parallel item with only the finished sibling carried forward', async () => {
  const directory = await projectDirectory();
  const sourceRunId = randomUUID();
  const runId = randomUUID();
  const sourceArtifactId = 'def-1';
  const source = createWorkflowRunStorageTestkit({ runId: sourceRunId, machineId, origin: { kind: 'direct' } });
  const destination = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'batch', repetition: {
      kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first-item', 'middle-item', 'last-item'] },
    }, body: [step('process', { input: [{ kind: 'item', field: 'value' }] })] }],
  };
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => (operation.runId === sourceRunId ? source : destination).execute(operation, options) },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Batch processing' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input), context,
  });
  const execute = async (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ storage, sessionInput, directory })({
      runId: id, attempt: 0, expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
    });
  };
  const identifyItems = (boundary: ReturnType<typeof sessionInputBoundary>) => {
    boundary.enqueue.mockImplementation(async ({ text }) => {
      const item = ['first-item', 'middle-item', 'last-item'].find(value => text.includes(value));
      if (!item) throw new Error('Missing item in Session input');
      return { status: 'accepted', localId: item };
    });
  };
  const path = (blockId: string, index: number) => ({
    blockId, scope: [{ kind: 'iteration' as const, blockId: 'batch', index }],
  });
  const frames = (storage: WorkflowRunStorageTestkit) => storage.rows().flatMap(({ index }) => {
    const progress = openRowProgress(storage, index);
    return progress.frame?.source.kind === 'item' ? [[progress.frame.source.index, index.lifecycle]] : [];
  }).sort();

  await start({ runId: sourceRunId, source: { kind: 'inline', sourceArtifactId, definition } });
  const sourceInputs = sessionInputBoundary({
    'first-item': 'failed', 'middle-item': 'failed',
    'last-item': { kind: 'final_text', text: 'result from the source Run' },
  });
  identifyItems(sourceInputs);
  await expect(execute(source, sourceInputs)).resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
  expect(frames(source)).toEqual([['0', 'failed'], ['1', 'failed'], ['2', 'completed']]);
  const fromOccurrencePath = path('process', 1);
  const cut = source.rows().find(({ index }) => {
    const { invocationPath } = openRowProgress(source, index);
    return invocationPath.blockId === 'process' && invocationPath.scope[0]?.kind === 'iteration' && invocationPath.scope[0].index === 1;
  });
  expect(cut).toBeDefined();

  const revised: WorkflowDefinitionV1 = { ...definition,
    finalOutput: { kind: 'result', producer: { blockId: 'batch', scope: { kind: 'current' } }, path: [] },
  };
  await start({
    runId, source: { kind: 'inline', sourceArtifactId, definition: revised,
      replay: { intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId: cut!.index.id, fromOccurrencePath } },
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
    definitions: unexpectedWorkflowDefinitions(), runs: owner });
  const getReplay = () => actions({ actionId: 'workflow.run.get', input: { runId }, context });
  const expectedReplay = { sourceRunId, reused: [path('batch', 2), path('process', 2)] };
  expect.soft(await getReplay()).toMatchObject({ replay: expectedReplay });

  const destinationInputs = sessionInputBoundary();
  identifyItems(destinationInputs);
  await expect(execute(destination, destinationInputs)).resolves.toMatchObject({ state: 'succeeded' });
  expect.soft(destinationInputs.observe.mock.calls.map(([request]) => request.localId).sort()).toEqual(['first-item', 'middle-item']);
  expect.soft(frames(destination)).toEqual([['0', 'completed'], ['1', 'completed']]);
  expect(await getReplay()).toMatchObject({
    replay: expectedReplay,
    result: [
      { index: 0, status: 'completed', results: { process: 'first-item' } },
      { index: 1, status: 'completed', results: { process: 'middle-item' } },
      { index: 2, status: 'completed', results: { process: 'result from the source Run' } },
    ],
  });
});

describe.each(['plain', 'e2ee'] as const)('composed occurrence-seeded workflow (%s)', (mode) => {
  it.each(['cut output', 'upstream Report', 'refused cut', 'changed input'] as const)('reports reuse for an admitted cut with an independent destination key (%s)', async (output) => {
    const sourceRunId = 'c0c01212-9bc5-4efe-a8ed-b8ff8a399914';
    const destinationRunId = 'd47661d6-e1fd-482b-8fa4-9da4683ef74a';
    const directory = await projectDirectory();
    const { encryption, prepare } = await createDirectRunKeyFixture(mode);
    const sourceDefinition: WorkflowDefinitionV1 = { version: 1,
      inputs: [{ name: 'topic', valueType: 'string', required: true }], defaults: retainedConversationDefaults(), blocks: [
      step('first', { input: [{ kind: 'input', name: 'topic' }] }), step('second'),
      step('third', { input: [{ kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] }] }),
    ], ...(output === 'upstream Report' ? { finalOutput: { kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] } } : {}) };
    const execute = async (id: string, definition: WorkflowDefinitionV1, byte: number, executionSeed?: WorkflowRunExecutionSeedV1,
      refusal?: 'workflow_seed_cut_invalid' | 'workflow_seed_input_changed') => {
      const { runCrypto, keyCensus } = await prepare(id, byte);
      const acceptedEnvelope = await sealDirectAccepted({ runId: id, definition, directory, runCrypto, executionSeed,
        inputs: { topic: refusal === 'workflow_seed_input_changed' ? 'changed' : 'original' } });
      const storage = createWorkflowRunStorageTestkit({ runId: id, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
      const sessionInput = sessionInputBoundary({ first: { kind: 'final_text', text: 'sealed source result' } });
      await expect(workflowDaemonProcess({ storage, sessionInput, directory, encryption })({ runId: id, attempt: 0,
        expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope })).resolves.toMatchObject(refusal
        ? { state: 'failed', reason: refusal } : { state: 'succeeded' });
      return { storage, runCrypto, sessionInput };
    };
    const source = await execute(sourceRunId, sourceDefinition, 3);
    const facts = source.storage.rows().map(({ index }) => {
      const { invocationPath, blockKind, attempt, frame, container, result } = openRowProgress(source.storage, index, source.runCrypto);
      return { index, progress: { invocationPath, blockKind, attempt,
        ...(frame ? { frame } : {}), ...(container ? { container } : {}), ...(result !== undefined ? { result } : {}) } };
    });
    const cut = facts.find(row => row.progress.invocationPath.blockId === 'third')!;
    const priorCut = sourceDefinition.blocks[2] as WorkflowStep;
    const revised = { ...sourceDefinition, blocks: [...sourceDefinition.blocks.slice(0, 2),
      { ...priorCut, document: { ...priorCut.document, text: 'revised third' } }] };
    const refusal = output === 'refused cut' ? 'workflow_seed_cut_invalid'
      : output === 'changed input' ? 'workflow_seed_input_changed' : undefined;
    const targetDefinition = output === 'refused cut' ? { ...revised, defaults: { ...revised.defaults,
      conversation: { ...retainedConversationDefaults().conversation, sessionId: 'another-session' } } } : revised;
    const destination = await execute(destinationRunId, targetDefinition, 4, { kind: 'replay', fromOccurrencePath: cut.progress.invocationPath,
      source: { seededFromRunId: sourceRunId, sourceAttemptId: cut.index.id, definition: sourceDefinition, frozenChildren: {}, inputs: { topic: 'original' }, facts } }, refusal);
    if (refusal) {
      expect(destination.sessionInput.enqueue).not.toHaveBeenCalled();
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: destination.storage,
        definitions: unexpectedWorkflowDefinitions(), resolveEncryption: async () => encryption });
      const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
        definitions: unexpectedWorkflowDefinitions(), runs: owner });
      await expect(actions({ actionId: 'workflow.run.get', input: { runId: destinationRunId },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } }))
        .resolves.toMatchObject({ run: { state: 'failed', errorCode: refusal }, replay: { sourceRunId, reused: [] } });
      return;
    }
    expect(destination.sessionInput.enqueue).toHaveBeenCalledOnce();
    expect(destination.sessionInput.enqueue.mock.calls[0]?.[0]?.text).toContain('sealed source result');
    expect(rowFor(destination.storage, 'first', destination.runCrypto)).toBeUndefined();
    expect(rowFor(destination.storage, 'second', destination.runCrypto)).toBeUndefined();
    const target = rowFor(destination.storage, 'third', destination.runCrypto)!;
    expect(target.lifecycle).toBe('completed');
    if (mode === 'e2ee') expect(() => openRowProgress(destination.storage, target, source.runCrypto)).toThrow('contentInvalid');
    else expect([source.runCrypto, destination.runCrypto]).toEqual([{ mode: 'plain' }, { mode: 'plain' }]);
    if (output === 'upstream Report') {
      const owner = createWorkflowRunActionOwner({ resolveAccountId: async () => accountId, storage: destination.storage,
        definitions: { get: async () => { throw new Error('unexpected_definition_read'); } }, resolveEncryption: async () => encryption });
      const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true,
        definitions: unexpectedWorkflowDefinitions(), runs: owner });
      const result = await actions({ actionId: 'workflow.run.get', input: { runId: destinationRunId },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      expect(result).toMatchObject({ result: 'sealed source result', finalOutputSource: { runId: sourceRunId,
        recordId: rowFor(source.storage, 'first', source.runCrypto)!.id } });
      expect(result).not.toHaveProperty('finalOutputInvocationId');
      expect(result).toMatchObject({ replay: { sourceRunId,
        reused: [{ blockId: 'first', scope: [] }, { blockId: 'second', scope: [] }] } });
      const history = await actions({ actionId: 'workflow.run.invocations.list',
        input: { runId: destinationRunId, includeContent: true },
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } });
      for (const detail of history.invocationDetails ?? []) expect(detail.progress).not.toHaveProperty('replay');
      const sourceRoot = source.storage.rows().find(({ index }) => index.parentRecordId === null)!;
      expect(openRowProgress(source.storage, sourceRoot.index, source.runCrypto)).not.toHaveProperty('replay');
    }
  });
});
