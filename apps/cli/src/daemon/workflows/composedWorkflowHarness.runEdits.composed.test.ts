import './composedWorkflowHarnessCases.composed.testkit';
import { readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1, type WorkflowRunEditedLeafV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, agentTarget, createDirectRunKeyFixture, currentness, freshSessionCreationTags, freshSessionRecords, leafLabel, machineId, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, step, unexpectedWorkflowDefinitions, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1, type WorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ScmComparisonCaptureActionInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { expect, it, vi } from 'vitest';
import axios, { AxiosError } from 'axios';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { getActionSpec, ActionIdSchema, WorkflowActionOutputSchemasV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowProgressSnapshotV1, parseWorkflowStoredContentEnvelopeV1, resolveWorkflowRunDataKeyV1, WorkflowRunRecipientCensusResponseV1Schema, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1, type WorkflowRunInvocationIndexV1, type WorkflowStep } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { encodeWorkflowRunDefinitionRevisionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { buildWorkflowActionContext, createWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { type StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { createWorkflowActionExecutor } from '@/session/actions/workflowActionExecutor';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { prepareWorkflowReplaySourceV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { WorkflowRuntimeInterruption } from './coordinator';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { type WorkflowJsonValue } from './input';
import { type WorkflowSessionStartup } from './sessionStepExecutor';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';


it.each([
  { scenario: 'continue after restart', mode: 'plain', maxTries: 4 },
  { scenario: 'continue with an earlier review reason', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after answer approval', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after pause and resume', mode: 'plain', maxTries: 4 },
  { scenario: 'continue after transport loss', mode: 'e2ee', maxTries: 4 },
  { scenario: 'continue with stale revision', mode: 'plain', maxTries: 4 },
  { scenario: 'continue with consent required', mode: 'plain', maxTries: 4 },
  { scenario: 'continue without editor attribution', mode: 'plain', maxTries: 4 },
  { scenario: 'continue without an update', mode: 'plain', maxTries: 4 },
  { scenario: 'changes the target', mode: 'plain', maxTries: 4 },
  { scenario: 'raises tries', mode: 'e2ee', maxTries: 3 },
  { scenario: 'lowers tries', mode: 'plain', maxTries: 4 },
  { scenario: 'lowers time', mode: 'plain', maxTries: 4 },
] as const)('edits the running catalog experiment for the next try: $scenario', async ({ scenario, mode, maxTries }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  runGit(directory, ['init', '--initial-branch=main']);
  const commit = (workspace: string, title: string) => runGit(workspace, [
    '-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.test', 'commit', '--allow-empty', '-m', title,
  ]);
  commit(directory, 'Initial version');
  const git = createGitWorkflowWorkspaceTestDependencies();

  const { encryption, admissionCensus, material, accountSecret } = await createDirectRunKeyFixture(mode);
  const credentials: StoredCredentials = { token: 'token',
    encryption: mode === 'e2ee' ? { type: 'legacy', secret: accountSecret } : null };
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
    keyCensus: admissionCensus(runId), now: new Date().toISOString() });
  const changesTarget = scenario === 'changes the target';
  const limitsOnly = !changesTarget && !scenario.startsWith('continue ');
  const refusal = scenario === 'continue with consent required' ? 'needs_new_start'
    : scenario === 'continue with stale revision' ? 'stale_revision'
      : scenario === 'continue without editor attribution' ? 'run_access_denied' : undefined;
  const includesUpdate = scenario !== 'continue without an update';
  let competingEdit: WorkflowRunRevisionAdmittedSubmissionV1 | undefined;
  let competingWrite: Promise<WorkflowRunUpdateResultV1> | undefined;
  let disconnectOnce = false;
  let loseRevisionReply = false;
  let loseRecoveryRead = false;
  let loseAnswerReply = false;
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const editorStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation !== 'run-revisions.submit') {
      const result = await storage.execute(operation.operation === 'invocations.complete_review'
        && scenario === 'continue without editor attribution' ? { ...operation, updateRequestId: undefined } : operation);
      if (operation.operation === 'invocations.complete_review' && loseAnswerReply) {
        loseAnswerReply = false;
        throw new AxiosError('Lost response', 'ECONNRESET');
      }
      return result;
    }
    const submission = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: operation.runId,
      requestId: operation.requestId, revisionRecord: operation.revisionRecord });
    const admitted = { ...submission, editorAccountId: accountId, editedAtMs: 42 };
    if (operation.requestId === 'competing-edit') {
      competingEdit = admitted;
      return { kind: 'accepted', revision: admitted.revisionRecord.revision };
    }
    if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
    return await submitRevision(admitted);
  } };
  const definitions = unexpectedWorkflowDefinitions();
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: editorStorage, definitions,
    resolveEncryption: async () => encryption, randomBytes,
    resolveMaterializationContext: async () => ({
      roleSelection: { defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
        availableAgentTargetKeys: [buildBackendTargetKeyV2(agentTarget)] },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      },
    }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({
      ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory },
        originalCommittedRevision: runGit(directory, ['rev-parse', 'HEAD']) },
    }) }),
  });
  const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
  const target = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
    runtimeAccountId: accountId, serverId: 'server-1', externalActionTarget: target } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: runId,
    binding: { serverIdentityId: 'server-1', accountId, custodianAccountId: accountId,
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId, installationId: 'installation',
      requestId: runId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: mode,
      target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
  const startContext = { ...context, actionCaller: { kind: 'host' }, serverIdentityId: 'server-1',
    actionRequestId: runId, externalActionContinuation: true,
    externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
      accountId, serverId: 'server-1', accountEncryptionMode: mode,
      projectAccountRowCipher: createProjectAccountRowCipherV1({ mode, material: material?.material ?? null,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }), randomBytes }),
      isCurrent: async () => true, readArtifact: async () => null,
    } },
  } as const;
  const objective = changesTarget ? 'Get the price page under 50 ms' : 'Reduce price page latency';
  const condition = { kind: 'measure', id: 'speed', name: changesTarget ? 'p95 under 50 ms' : 'Price page latency',
    measure: 'p95', unit: changesTarget ? 'ms' : 's', subject: 'price',
    comparator: 'lt', target: changesTarget ? '50' : '2', precision: 2, mustStay: false, proof: 'self' } as const;
  await expect(owner.execute({ actionId: 'workflow.run.start', context: startContext, input: { runId,
    source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' },
    inputs: { objective, conditions: [condition], ...(changesTarget ? { goodEnough: condition } : {}), measurement: './measure',
      measurementFiles: ['measure'], mode: 'keep_trying', boldness: 'careful', afterRound: limitsOnly || changesTarget ? 'continue' : 'ask_me', maxTries, maxElapsedMs: 60_000 },
  } })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });

  const gates = [2, 3].map(() => ({ entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }));
  const openedKey = await resolveWorkflowRunDataKeyV1({ encryption, census: WorkflowRunRecipientCensusResponseV1Schema.parse(
    await storage.execute({ operation: 'run-key.census', runId })) });
  if (openedKey.kind !== 'available') throw new Error(openedKey.reason);
  const runCrypto = openedKey.encryption.runCrypto;
  const samples = changesTarget ? [900, 800, 400, 220, 210] : limitsOnly ? [9, 10, 10, 6, 5, 4, 4] : [9, 10, 10, 6, 6, 6, 6];
  const commandRules: unknown[] = [];
  const machineCommandRun: NonNullable<Parameters<typeof createActionExecutor>[0]['machineCommandRun']> = async (command, target) => {
    const workspace = target.externalActionTarget?.kind === 'machine' && target.externalActionTarget.project?.directory;
    if (!workspace) throw new Error('Measurement has no workspace');
    const sample = commandRules.length;
    const value = samples[sample];
    if (value === undefined) throw new Error('Unexpected measurement');
    commandRules.push(command.stdin);
    const gate = gates[sample - 2];
    if (gate) {
      gate.entered.resolve();
      await gate.release.promise;
    }
    return { exitCode: 0, stdout: '', stderr: '', report: {
      reading: { kind: 'value', measure: condition.measure, unit: condition.unit, subject: condition.subject, value,
        coverage: 'complete', period: { from: 100, to: 200 } },
      revision: runGit(workspace, ['rev-parse', 'HEAD']), environment: 'bench', runner: 'runner',
    } };
  };
  const action: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['action']> = {
    executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun,
      scmActionExecute: async ({ input }) => {
        const { source, projection } = ScmComparisonCaptureActionInputSchema.parse(input);
        if (source?.kind !== 'revisionRange' || typeof source.baseOid !== 'string'
          || typeof source.headOid !== 'string' || projection?.kind !== 'changedPaths') {
          throw new Error('Expected measurement paths between two revisions');
        }
        return { success: true, changedPaths: runGit(directory, [
          'diff', '--name-only', source.baseOid, source.headOid, '--', ...projection.paths,
        ]).split('\n').filter(Boolean) };
      },
    }),
    buildContext: async execution => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId,
      bypassApprovals: true,
      externalActionTarget: { kind: 'machine' as const, machineId: execution.workspace.machineId,
        project: { machineId: execution.workspace.machineId, directory: execution.workspace.directory } },
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  const prompts: string[] = [];
  let builderNumber = 0;
  const sessionStartup: WorkflowSessionStartup = async ({ request }) => {
    if (!request.directory || !request.sessionCreationCorrespondence) throw new Error('Builder has no workspace or birth');
    commit(request.directory, 'Candidate version');
    const builderSessionId = `experiment-builder-${++builderNumber}`;
    const metadata = { machineId, path: request.directory, sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence };
    freshSessionRecords.set(builderSessionId, createSessionRecordFixture({ id: builderSessionId, active: true,
      machineId, encryptionMode: mode,
      metadata: mode === 'e2ee' ? encodeBase64(encryptLegacy(metadata, accountSecret)) : JSON.stringify(metadata) }));
    freshSessionCreationTags.set(request.sessionCreationCorrespondence.sessionCreationTag, builderSessionId);
    return { sessionId: builderSessionId };
  };
  vi.mocked(axios.get).mockImplementation(async url => {
    const [, builderSessionId] = /^\/v1\/sessions\/([^/]+)\/turns$/.exec(new URL(String(url)).pathname) ?? [];
    // The Session input stand-in returns the builder result without committing transcript turns.
    if (builderSessionId && freshSessionRecords.has(builderSessionId)) return { status: 200,
      data: buildSessionTurnsProjectionV1({ sessionId: builderSessionId, updatedAt: 1, turns: [] }) };
    return await readSessionReadiness(String(url));
  });
  const sessionInput = sessionInputBoundary({ builder: { kind: 'final_text',
    text: JSON.stringify({ idea: 'Candidate idea', change: 'Changed the implementation', lesson: 'Measure it' }) } });
  sessionInput.enqueue.mockImplementation(async ({ text }) => {
    prompts.push(text);
    return { status: 'accepted', localId: 'builder' };
  });
  const observeBuilder = sessionInput.observe.getMockImplementation()!;
  sessionInput.observe.mockImplementation(async request => {
    const reply = await observeBuilder(request);
    return reply.ok ? { ...reply, sessionId: request.sessionId } : reply;
  });
  const workerStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation === 'invocations.fact' && operation.lifecycle === 'waiting_for_review'
      && scenario === 'continue with an earlier review reason') {
      const row = storage.rowById(String(operation.invocationId));
      if (!row) throw new Error('Review invocation missing');
      const { id, sequence, parentRecordId, memberOrdinal, attempt } = row.index;
      const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
        recordId: id, sequence, parentRecordId, memberOrdinal, attempt };
      const opened = openWorkflowProgressSnapshotV1({ ...runCrypto, binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.contentEnvelope) });
      if (opened.kind !== 'available') throw new Error(opened.kind);
      if (opened.content.invocationPath.blockId === 'ask-me') {
        return await storage.execute({ ...operation, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({ ...runCrypto, binding,
            progress: { ...opened.content, reason: { code: 'invalid_result_contract' } } }),
        ) });
      }
    }
    if (operation.operation === 'invocations.current' && competingWrite) await competingWrite;
    if (operation.operation === 'transition' && operation.revisionRecord && loseRevisionReply) {
      await storage.execute(operation);
      loseRevisionReply = false;
      loseRecoveryRead = true;
      throw new AxiosError('Lost revision response', 'ECONNRESET');
    }
    if (operation.operation === 'get' && loseRecoveryRead) {
      loseRecoveryRead = false;
      throw new AxiosError('Lost recovery read', 'ECONNRESET');
    }
    if (operation.operation === 'run-revisions.read' && disconnectOnce
      && (operation.selector as { recordId?: string } | undefined)?.recordId ===
        workflowRunRevisionRecordIdV1(runId, accountId, 'continue-update')) {
      disconnectOnce = false;
      throw new AxiosError('Transport interrupted', 'ECONNRESET');
    }
    return await storage.execute(operation);
  } };
  const coordinate = (attempt: number) => workflowDaemonProcess({
    directory, storage: workerStorage, sessionInput, sessionStartup, action, encryption, credentials,
    prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input, inspectLocation: git.inspectLocation }),
  })({
    runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
    acceptedEnvelope: storage.acceptedEnvelope()!, registerRunRevisionSubmission: submit => {
      submitRevision = submit;
      if (competingEdit) competingWrite = submit(competingEdit);
    },
  });
  const admitted = (blockId: string, trial: number) => storage.rows().map(({ index }) => openRowProgress(storage, index, runCrypto))
    .findLast(progress => progress.invocationPath.blockId === blockId && progress.invocationPath.scope.some(frame =>
      frame.kind === 'iteration' && frame.blockId === 'trials' && frame.index === trial - 1));
  const readEditor = async () => {
    const { editor } = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await actions({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true }, context,
    }));
    if (editor?.kind !== 'available') throw new Error('Run editor is unavailable');
    return editor;
  };
  const editInput = (editor: Awaited<ReturnType<typeof readEditor>>, requestId: string, value: WorkflowJsonValue) => {
    const definition: WorkflowDefinitionV1 = { ...editor.definition, blocks: editor.definition.blocks.map(block =>
      block.kind === 'loop' && block.id === 'trials' ? { ...block, body: block.body.map(child =>
        child.kind === 'action' && child.id === 'what-counts-now'
          ? { ...child, input: { ...child.input, updates: { kind: 'literal', value } } } : child) } : block) };
    return { runId, requestId, expectedRevision: editor.revision, definition };
  };
  const update = (editor: Awaited<ReturnType<typeof readEditor>>, requestId: string, value: WorkflowJsonValue) =>
    actions({ actionId: 'workflow.run.update', context, input: editInput(editor, requestId, value) });
  const said = [{ id: 'pictures', text: 'Leave the pictures alone' }];
  const dontTryAgain = [{ id: 'images', tryName: 'Compress the product images' }];
  const running = coordinate(0);
  for (const { entered } of gates) {
    void entered.promise.catch(() => undefined);
    void running.then(result => entered.reject(new Error(
      `Run ended before a gated measurement (${result.state}: ${result.reason}, ${commandRules.length} measurements)`,
    )), entered.reject);
  }
  try {
    await gates[0]!.entered.promise;
    expect.soft(commandRules[2]).toEqual(admitted('what-counts-now', 2)?.result);
    const original = await readEditor();
    expect(original.steps).toContainEqual(expect.objectContaining({
      blockId: 'what-counts-now', remainingPieces: null, fields: expect.arrayContaining(['literalInputs']),
      literalInputNames: ['updates'],
    }));
    if (changesTarget) {
      expect(rowFor(storage, 'baseline-rule', runCrypto)?.lifecycle).toBe('completed');
      expect(original.steps).toContainEqual(expect.objectContaining({
        blockId: 'baseline-rule', remainingPieces: 0, fields: [],
      }));
      const { readExperimentEditor, readExperimentGoodEnough, withExperimentTarget, writeExperimentUpdates } =
        await import('../../../../../apps/ui/sources/sync/domains/workflows/experimentUpdates');
      const opened = readExperimentEditor(original);
      if (opened.kind !== 'open') throw new Error('Experiment editor is unavailable');
      const current = admitted('what-counts-now', 2)?.result;
      if (!current || typeof current !== 'object' || !('goodEnough' in current)) {
        throw new Error('The active round has no good-enough target');
      }
      const oldTarget = readExperimentGoodEnough({ goodEnough: current.goodEnough, ...opened.updates });
      if (!oldTarget) throw new Error('The active round has no good-enough target');
      const definition = writeExperimentUpdates(opened.definition, { ...opened.updates, said, dontTryAgain,
        goodEnough: withExperimentTarget(oldTarget, 250) });
      const mixedEdit: WorkflowDefinitionV1 = { ...definition, blocks: definition.blocks.map(block =>
        block.kind === 'action' && block.id === 'baseline-rule' ? { ...block, timeoutMs: 10_000 } : block) };
      await expect(actions({ actionId: 'workflow.run.update', context,
        input: { runId, expectedRevision: opened.revision, requestId: 'change-target-and-baseline', definition: mixedEdit },
      })).resolves.toEqual({ kind: 'needs_new_start', blockId: 'baseline-rule' });
      await expect(actions({ actionId: 'workflow.run.update', context,
        input: { runId, expectedRevision: opened.revision, requestId: 'change-target', definition },
      })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    } else {
      await expect(update(original, 'add-notes', { said, dontTryAgain })).resolves.toEqual({ kind: 'accepted', revision: 1 });
    }
    await expect(update(original, 'stale-edit', {})).resolves.toEqual({ kind: 'stale_revision', revision: 1 });
    const updated = await readEditor();
    await expect(owner.execute({ actionId: 'workflow.run.update', context,
      input: editInput(updated, 'invalid-edit', { said, dontTryAgain: [{ id: 'images', text: 'Wrong field' }] }),
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await readEditor()).toEqual(updated);

    gates[0]!.release.resolve();
    await gates[1]!.entered.promise;
    const trial3 = admitted('what-counts-now', 3)?.result;
    expect(trial3).toMatchObject({ said, dontTryAgain });
    expect(commandRules[3]).toEqual(trial3);
    expect(prompts[1]).not.toContain(said[0]!.text);
    expect(prompts[2]).toContain(said[0]!.text);
    expect(prompts[2]).toContain(dontTryAgain[0]!.tryName);
    if (changesTarget) {
      gates[1]!.release.resolve();
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      const target = { target: '250', name: condition.id };
      expect.soft(admitted('what-counts-now', 2)?.result).toMatchObject({ objective, conditions: [condition], goodEnough: condition });
      expect.soft(admitted('evaluate', 2)?.result).toMatchObject({ goodEnough: false });
      expect.soft(admitted('evaluate', 3)?.execution).toMatchObject({ kind: 'action', input: { rule: trial3 } });
      expect.soft(admitted('evaluate', 3)?.result).toMatchObject({ goodEnough: true,
        comparison: { candidates: [{ absolute: { conditions: [{ conditionId: condition.id, status: 'met' }] } }] } });
      expect.soft(prompts[1]).toContain(condition.name);
      expect.soft(prompts[2]).toContain('The current good-enough target is under 250 ms. It replaces any conflicting target in the original objective.');
      expect.soft(prompts[2]).toContain(objective);
      expect.soft(prompts[2]).not.toContain(condition.name);
      expect(trial3).toMatchObject({ goodEnough: target, conditions: [target] });
      return;
    }
    if (limitsOnly) {
      expect(updated.steps).toContainEqual(expect.objectContaining({
        blockId: 'trials', remainingPieces: null, fields: ['maxIterations', 'maxElapsedMs'],
        loopLimits: { maxIterations: maxTries, maxElapsedMs: 60_000 },
      }));
      const bounds = scenario === 'lowers time' ? { maxElapsedMs: 1 } : { maxIterations: scenario === 'raises tries' ? 5 : 2 };
      const definition: WorkflowDefinitionV1 = { ...updated.definition, blocks: updated.definition.blocks.map(block =>
        block.id === 'trials' && block.kind === 'loop' && block.repetition.kind === 'until'
          ? { ...block, repetition: { ...block.repetition, ...bounds } } : block) };
      const input = { runId, expectedRevision: updated.revision, requestId: 'change-limit', definition };
      await expect(actions({ actionId: 'workflow.run.update', context, input })).resolves.toEqual({ kind: 'accepted', revision: 2 });
      await expect(actions({ actionId: 'workflow.run.update', context, input })).resolves.toEqual({ kind: 'accepted', revision: 2 });
      expect((await readEditor()).steps).toContainEqual(expect.objectContaining({
        blockId: 'trials', loopLimits: { maxIterations: maxTries, maxElapsedMs: 60_000, ...bounds },
      }));
    }
    gates[1]!.release.resolve();
    await expect(running).resolves.toMatchObject({ state: limitsOnly ? 'succeeded' : 'waiting_for_review' });
    expect(admitted('evaluate', 3)?.execution).toMatchObject({ kind: 'action', input: { rule: trial3 } });
  } finally {
    for (const { release } of gates) release.resolve();
    await running;
  }

  if (limitsOnly) {
    const rounds = scenario === 'raises tries' ? 5 : 3;
    const trials = storage.rows().map(({ index }) => openRowProgress(storage, index, runCrypto))
      .find(progress => progress.invocationPath.blockId === 'trials' && progress.invocationPath.scope.length === 0);
    expect(trials?.container).toMatchObject({
      kind: 'loop', closing: { outcome: { kind: scenario === 'lowers time' ? 'time_limit' : 'exhausted', rounds } },
    });
    expect(admitted('what-counts-now', rounds)?.result).toMatchObject({ said, dontTryAgain });
    expect(admitted('what-counts-now', rounds + 1)).toBeUndefined();
    return;
  }
  const review = storage.rows().find(({ index }) => index.lifecycle === 'waiting_for_review'
    && openRowProgress(storage, index, runCrypto).invocationPath.blockId === 'ask-me')?.index;
  if (!review) throw new Error('Try 3 did not park for review');
  const earlierReason = scenario === 'continue with an earlier review reason' ? { code: 'invalid_result_contract' } : undefined;
  expect(openRowProgress(storage, review, runCrypto).reason).toEqual(earlierReason);
  const requestId = 'continue-update';
  let updateOperand;
  if (includesUpdate) {
    const editor = await readEditor();
    expect(editor.revision).toBe(1);
    if (scenario === 'continue with stale revision') {
      await update(editor, 'competing-edit', { said, dontTryAgain });
      expect(competingEdit?.revisionRecord.revision).toBe(2);
    }
    const { expectedRevision, definition } = editInput(editor, requestId, { said });
    const blocks = definition.blocks.map(block => {
      if (block.kind !== 'loop' || block.id !== 'trials' || block.repetition.kind !== 'until') return block;
      const body = refusal === 'needs_new_start' ? block.body.map(member => {
        if (member.kind !== 'group' || member.id !== 'trial-work') return member;
        return { ...member, body: member.body.map(versions => versions.kind === 'loop' && versions.id === 'candidates'
          ? { ...versions, body: versions.body.map(leaf => leaf.kind === 'step' && leaf.id === 'build'
            ? { ...leaf, retry: { maxAttempts: 2 } } : leaf) } : versions) };
      }) : block.body;
      return { ...block, repetition: { ...block.repetition, maxIterations: 5 }, body };
    });
    updateOperand = { requestId, expectedRevision, definition: { ...definition, blocks } };
  }
  const answer = { runId, invocation: { recordId: review.id }, expectedContentRevision: review.contentRevision,
    mode: 'use_result', value: 'continue', ...(updateOperand ? { update: updateOperand } : {}) };
  const answerContext = scenario === 'continue after answer approval'
    ? { ...context, approvedActionReplay: { artifactId: 'approved-answer' } }
    : context;
  const submitAnswer = () => actions({ actionId: 'workflow.run.invocations.complete_review', context: answerContext, input: answer });
  loseAnswerReply = true;
  await expect(submitAnswer()).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
  await expect(submitAnswer()).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
  const claim = (attempt: number) => storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
    expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
  await claim(1);
  if (scenario === 'continue after pause and resume') {
    await storage.execute({ operation: 'pause', runId, expectedRevision: storage.run().revision });
    await expect(coordinate(1)).resolves.toMatchObject({ state: 'paused' });
    expect(storage.run().state).toBe('paused');
    await expect(storage.execute({ operation: 'run-revisions.read', runId,
      selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }))
      .resolves.toMatchObject({ revisionRecord: null });
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await storage.execute({ operation: 'resume', runId, expectedRevision: storage.run().revision });
    await claim(2);
  }
  if (scenario === 'continue after transport loss') {
    disconnectOnce = true;
    await expect(coordinate(1)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await claim(2);
    loseRevisionReply = true;
    await expect(coordinate(2)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await expect(storage.execute({ operation: 'run-revisions.read', runId,
      selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }))
      .resolves.toMatchObject({ revisionRecord: { revision: 2 } });
    expect(admitted('what-counts-now', 4)).toBeUndefined();
    await claim(3);
  }
  const finalAttempt = scenario === 'continue after transport loss' ? 3 : scenario === 'continue after pause and resume' ? 2 : 1;
  await expect(coordinate(finalAttempt)).resolves.toMatchObject({ state: 'succeeded' });
  const rejoined = await submitAnswer();
  expect(rejoined).toMatchObject({ disposition: 'completed', invocation: { id: review.id } });
  const reviewed = admitted('ask-me', 3);
  expect(reviewed?.result).toBeDefined();
  const revision = await storage.execute({ operation: 'run-revisions.read', runId,
    selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) } }) as { revisionRecord?: WorkflowRunRevisionRecordV1 };
  if (refusal || !includesUpdate) {
    expect(reviewed?.reason?.code).toBe(refusal);
    expect(reviewed?.reason?.reviewUpdateRefused).toBe(refusal ? true : undefined);
    expect(admitted('what-counts-now', 4)?.result).toMatchObject({ said, dontTryAgain });
    expect(admitted('what-counts-now', 5)).toBeUndefined();
    expect(revision.revisionRecord).toBeNull();
    if (competingWrite) await expect(competingWrite).resolves.toEqual({ kind: 'accepted', revision: 2 });
    return;
  }
  expect(reviewed?.reason).toEqual(earlierReason);
  const acceptedRevision = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId, runId,
    selector: { recordId: workflowRunRevisionRecordIdV1(runId, accountId, requestId) }, revisionRecord: revision.revisionRecord });
  expect(acceptedRevision).toMatchObject({ kind: 'available', row: { revision: 2 },
    content: { settings: [{ blockId: 'trials' }, { blockId: 'what-counts-now' }],
      attribution: { editorAccountId: accountId, editedAtMs: Date.parse(storage.run().createdAt) } } });
  const retained = await storage.execute({ operation: 'run-revisions.read', runId, selector: { afterRevision: 0, throughRevision: 10 } });
  expect(retained).toMatchObject({ revisionRecords: [{ revision: 1 }, { revision: 2 }] });
  expect(admitted('what-counts-now', 5)).toBeDefined();
  const trial4 = admitted('what-counts-now', 4)?.result;
  expect(trial4).toMatchObject({ said });
  expect(trial4).not.toHaveProperty('dontTryAgain');
  expect(admitted('evaluate', 4)?.execution).toMatchObject({ kind: 'action', input: { rule: trial4 } });
  expect(commandRules[4]).toEqual(trial4);
  expect(prompts[3]).toContain(said[0]!.text);
  expect(prompts[3]).not.toContain(dontTryAgain[0]!.tryName);
}, 120_000);

it.each(['settings', 'omission', 'insertion'] as const)(
  'changes only unadmitted Workflow steps and keeps the accepted edit across reclaim and retry: %s', async (editKind) => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const requesterId = 'guest-account';
  const credentials: StoredCredentials = { token: 'guest-token', encryption: null };
  const machineAdmission = { actorAccountId: requesterId, custodianAccountId: accountId, machineId,
    installationId: 'fixture-installation', role: 'use' as const, encryptionMode: 'plain' as const };
  const pieces = ['done-piece', 'held-piece', 'next-piece', 'late-piece'] as const;
  const approachResult = { kind: 'result', producer: { blockId: 'approach', scope: { kind: 'current' } }, path: [] } satisfies WorkflowStep['input'][number];
  const definitionAt = (instructions: string): WorkflowDefinitionV1 => ({
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'loop', id: 'batch', repetition: {
      kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: [...pieces] },
    }, body: [
      step('approach', { input: [{ kind: 'item', field: 'value' }] }),
      step('target', { input: editKind === 'settings' ? [{ kind: 'item', field: 'value' }]
        : [{ kind: 'item', field: 'value' }, approachResult],
        document: { text: instructions, references: [], attachments: [] } }),
      ...(editKind === 'insertion' ? [step('finish', { input: [{ kind: 'item', field: 'value' }] })] : []),
    ] }],
  });
  const definition = definitionAt('Initial');
  const starterId = editKind === 'insertion' ? 'workflow-starter-account' : requesterId;
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, accountId: requesterId,
    authenticatedStarterV1: { requestRef: 'batch-start', requester: { serverId: 'server-1', accountId: starterId } } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterId, state: 'claimed',
    origin: { kind: 'direct' }, acceptedEnvelope });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const editorStorage = { ...storage, execute: async (operation: Parameters<typeof storage.execute>[0]) => {
    if (operation.operation !== 'run-revisions.submit') return await storage.execute(operation);
    const request = WorkflowRunRevisionSubmissionV1Schema.parse({ runId: operation.runId,
      requestId: operation.requestId, revisionRecord: operation.revisionRecord });
    if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
    return await submitRevision({ ...request, editedAtMs: 42, editorAccountId: requesterId });
  } };
  const settledInputs = new Set<string>();
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => requesterId, storage: editorStorage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    // The test Session host exposes whether the admitted turn has ended and
    // supports another turn. The Run Action still decides retry eligibility.
    observeRecovery: async ({ progress }) => {
      const delivery = progress.execution;
      if (delivery?.kind === 'session' && settledInputs.has(delivery.localInputId)) {
        return { activity: 'not_active', canReattach: true, canContinueConversation: true };
      }
      return { activity: 'unknown', canReattach: false, canContinueConversation: false };
    },
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
    }),
  });
  const target = (piece: typeof pieces[number]) => storage.rows().findLast(({ index }) => {
    const { invocationPath } = openRowProgress(storage, index);
    const scope = invocationPath.scope[0];
    return invocationPath.blockId === 'target' && scope?.kind === 'iteration' && scope.index === pieces.indexOf(piece);
  })?.index;
  const gate = () => Promise.withResolvers<void>();
  const waiting = new Map([
    ['Initial:held-piece', gate()], ['approach:next-piece', gate()], ['approach:late-piece', gate()],
    ['Changed:next-piece', gate()],
  ]);
  const observations = new Set<string>();
  const shipments: { id: string; text: string }[] = [];
  const failMiddle = gate();
  const boundary = (phase: 'initial' | 'reclaim' | 'retry') => {
    const input = sessionInputBoundary(phase === 'reclaim' ? { 'Changed:next-piece': 'failed' } : {}, {
      onObserve: async (id, signal) => {
        observations.add(id);
        const pending = phase === 'initial' ? waiting.get(id)
          : phase === 'reclaim' && id === 'Changed:next-piece' ? failMiddle : undefined;
        if (!pending) {
          settledInputs.add(id);
          return;
        }
        const onAbort = () => interrupted.reject(signal?.reason);
        const interrupted = Promise.withResolvers<void>();
        signal?.throwIfAborted();
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          await Promise.race([pending.promise, interrupted.promise]);
          settledInputs.add(id);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
    });
    input.enqueue.mockImplementation(async ({ text }) => {
      const piece = pieces.find(value => text.includes(value));
      if (!piece) throw new Error('Missing piece in Session input');
      const id = `${leafLabel(text)}:${piece}${phase === 'retry' ? ':retry' : ''}`;
      shipments.push({ id, text });
      return { status: 'accepted', localId: id };
    });
    return input;
  };
  let injectLostEditReply = false;
  let lostEditReply = false;
  let lostCheckpointRead = false;
  const coordinatorStorage = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    if (lostEditReply && !lostCheckpointRead && args[0].operation === 'get') {
      lostCheckpointRead = true;
      throw new Error('transport disconnected while reading the retained edit');
    }
    const result = await storage.execute(...args);
    if (injectLostEditReply && !lostEditReply && args[0].operation === 'transition' && args[0].revisionRecord !== undefined) {
      lostEditReply = true;
      throw new Error('transport disconnected after retaining the edit');
    }
    return result;
  } };
  const coordinate = (attempt: number, sessionInput: ReturnType<typeof boundary>, signal?: AbortSignal) =>
    workflowDaemonProcess({ directory, storage: coordinatorStorage, accountId: requesterId, credentials, sessionInput })({
      runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope, machineAdmission, signal, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  const lifetime = new AbortController();
  const first = coordinate(0, boundary('initial'), lifetime.signal);
  void first.catch(() => undefined);
  try {
    await vi.waitFor(() => {
      expect(target('done-piece')?.lifecycle).toBe('completed');
      expect(observations.has('Initial:held-piece')).toBe(true);
      expect(observations.has('approach:next-piece')).toBe(true);
      expect(observations.has('approach:late-piece')).toBe(true);
      expect(target('held-piece')).toBeDefined();
      expect(target('next-piece')).toBeUndefined();
      expect(target('late-piece')).toBeUndefined();
    });
    const admittedBeforeEdit = shipments.filter(({ id }) => id.startsWith('Initial:'));
    const admissionPayloadSizes = (row: WorkflowRunInvocationIndexV1, revision?: number) => {
      const admit = storage.calls.find(operation => operation.operation === 'invocations.admit'
        && Array.isArray(operation.invocations) && operation.invocations.some(invocation => invocation.id === row.id));
      if (!admit || !Array.isArray(admit.invocations)) throw new Error('Missing durable step admission');
      const invocation = admit.invocations.find(invocation => invocation.id === row.id);
      if (!invocation) throw new Error('Missing protected step input');
      const contentEnvelope = String(invocation.contentEnvelope);
      const progress = openWorkflowProgressSnapshotV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: requesterId, runId,
          recordId: row.id, sequence: row.sequence, parentRecordId: row.parentRecordId,
          memberOrdinal: row.memberOrdinal, attempt: row.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
      });
      if (progress.kind !== 'available' || progress.content.input === undefined) {
        throw new Error('Expected the serialized admission of authored step input');
      }
      const checkpointEnvelope = String(admit.checkpointEnvelope);
      const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId: requesterId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(checkpointEnvelope),
      });
      if (checkpoint.kind !== 'available') throw new Error('Missing protected checkpoint');
      const definitionRevision = revision === undefined ? undefined : encodeWorkflowRunDefinitionRevisionV1(revision);
      expect(checkpoint.content.definitionRevision).toBe(definitionRevision);
      expect(progress.content.definitionRevision).toBe(definitionRevision);
      // The counters grow with each piece. Only edited pieces add the fixed-width revision member.
      const pinBytes = definitionRevision === undefined ? 0 : Buffer.byteLength(JSON.stringify({ definitionRevision })) - 1;
      return {
        checkpoint: Buffer.byteLength(checkpointEnvelope) - checkpoint.content.nextSequence.length - pinBytes,
        invocation: Buffer.byteLength(contentEnvelope) - row.sequence.length - pinBytes,
      };
    };
    const basePayloadSizes = admissionPayloadSizes(target('held-piece')!);
    const edit = (requestId: string, expectedRevision: number, editedDefinition: WorkflowDefinitionV1) =>
      executor.execute(ActionIdSchema.parse('workflow.run.update'), {
        runId, requestId, expectedRevision, definition: editedDefinition,
      }, context);
    if (editKind !== 'settings') {
      const completedTarget = openRowProgress(storage, target('done-piece')!);
      const producer = storage.rows().find(({ index }) => {
        const { invocationPath } = openRowProgress(storage, index);
        const scope = invocationPath.scope[0];
        return invocationPath.blockId === 'approach' && scope?.kind === 'iteration' && scope.index === 0;
      })?.index;
      expect(producer?.lifecycle).toBe('completed');
      expect(openRowProgress(storage, producer!).result).toBe('approach:done-piece');
      expect(completedTarget.input?.input).toEqual(['done-piece', 'approach:done-piece']);
      const [batch] = definition.blocks;
      if (batch?.kind !== 'loop') throw new Error('Expected the batch');
      const [approach, targetStep, ...tail] = batch.body;
      if (!approach || targetStep?.kind !== 'step') throw new Error('Expected the two original steps');
      if (editKind === 'insertion') {
        const question = { kind: 'wait', id: 'inserted-question', input: [approachResult],
          document: { text: 'Is this piece ready?', references: [], attachments: [] }, result: { kind: 'text' } } satisfies Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'wait' }>;
        const consumer: WorkflowStep = { ...targetStep, input: [...targetStep.input, { kind: 'result',
          producer: { blockId: question.id, scope: { kind: 'current' } }, path: [] }] };
        const revised: WorkflowDefinitionV1 = { ...definition, blocks: [{ ...batch, body: [approach, question, consumer, ...tail] }] };
        await expect(edit(editKind, 0, revised)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
          .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 1,
            insertedSteps: [{ blockId: question.id, remainingPieces: 2 }],
          } } });
        const reclaim = async (attempt: number) => storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await reclaim(1);
        waiting.get('approach:next-piece')!.resolve();
        waiting.get('approach:late-piece')!.resolve();
        const secondLifetime = new AbortController();
        const second = coordinate(1, boundary('initial'), secondLifetime.signal);
        void second.catch(() => undefined);
        const questionFor = (index: number) => storage.rows().findLast(({ index: row }) => {
          const { invocationPath } = openRowProgress(storage, row);
          const scope = invocationPath.scope[0];
          return invocationPath.blockId === question.id && scope?.kind === 'iteration' && scope.index === index;
        })?.index;
        await vi.waitFor(() => {
          expect(questionFor(2)?.lifecycle).toBe('waiting_for_review');
          expect(questionFor(3)?.lifecycle).toBe('waiting_for_review');
        });
        expect(questionFor(0)).toBeUndefined();
        expect(questionFor(1)).toBeUndefined();
        expect(questionFor(2)?.memberOrdinal).toBe(String(batch.body.length));
        expect(openRowProgress(storage, questionFor(2)!).input?.input).toEqual(['approach:next-piece']);
        secondLifetime.abort(new WorkflowRuntimeInterruption());
        await expect(second.then(result => result.state, error => {
          if (!(error instanceof WorkflowRuntimeInterruption)) throw error;
          return 'interrupted';
        })).resolves.toEqual(expect.stringMatching(/^(waiting_for_review|interrupted)$/));
        const otherDevice = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          workflowAction: createWorkflowActionExecutor({
            isWorkflowFeatureEnabled: async () => true, definitions: unexpectedWorkflowDefinitions(), runs: owner,
          }),
        });
        const answer = (row: WorkflowRunInvocationIndexV1, value: string) =>
          otherDevice.execute(ActionIdSchema.parse('workflow.run.invocations.complete_review'), {
            runId, invocation: { recordId: row.id }, expectedContentRevision: row.contentRevision, mode: 'use_result', value,
          }, { ...context, surface: 'ui' });
        await expect(answer(questionFor(2)!, 'next-answer')).resolves.toMatchObject({ ok: true });
        await reclaim(2);
        const middleLifetime = new AbortController();
        const middleResult = gate();
        waiting.set('Initial:next-piece', middleResult);
        const middle = coordinate(2, boundary('initial'), middleLifetime.signal);
        void middle.catch(() => undefined);
        try {
          await vi.waitFor(() => expect(observations.has('Initial:next-piece')).toBe(true));
          expect(target('late-piece')).toBeUndefined();
          const secondQuestion = { ...question, id: 'second-question', input: [{
            kind: 'result', producer: { blockId: question.id, scope: { kind: 'current' } }, path: [],
          } satisfies WorkflowStep['input'][number]] };
          const secondEdit = await edit('insertion-second-edit', 1, {
            ...definition, blocks: [{ ...batch, body: [approach, question, consumer, secondQuestion, ...tail] }],
          });
          expect(secondEdit, JSON.stringify(secondEdit)).toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
          await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
            .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 2,
              insertedSteps: expect.arrayContaining([{ blockId: secondQuestion.id, remainingPieces: 2 }]),
            } } });
          waiting.get('Initial:held-piece')!.resolve();
          middleResult.resolve();
          await expect(middle).resolves.toMatchObject({ state: 'waiting_for_review' });
        } finally {
          middleLifetime.abort(new WorkflowRuntimeInterruption());
          await middle.catch(error => {
            if (!(error instanceof WorkflowRuntimeInterruption)) throw error;
          });
        }
        await expect(answer(questionFor(3)!, 'late-answer')).resolves.toMatchObject({ ok: true });
        await reclaim(3);
        await expect(coordinate(3, boundary('reclaim'))).resolves.toMatchObject({ state: 'waiting_for_review' });
        const secondQuestions = storage.rows().filter(({ index }) => openRowProgress(storage, index).invocationPath.blockId === 'second-question');
        expect(secondQuestions.map(({ index }) => index.lifecycle)).toEqual(['waiting_for_review', 'waiting_for_review']);
        expect(secondQuestions.map(({ index }) => openRowProgress(storage, index).input?.input))
          .toEqual(expect.arrayContaining([['next-answer'], ['late-answer']]));
        for (const { index } of secondQuestions) {
          await expect(answer(index, 'accepted')).resolves.toMatchObject({ ok: true });
        }
        await reclaim(4);
        await expect(coordinate(4, boundary('reclaim'))).resolves.toMatchObject({ state: 'succeeded' });
        const heldTail = storage.rows().find(({ index }) => {
          const { invocationPath } = openRowProgress(storage, index);
          const iteration = invocationPath.scope[0];
          return invocationPath.blockId === 'finish' && iteration?.kind === 'iteration' && iteration.index === 1;
        })?.index;
        expect(heldTail?.lifecycle).toBe('completed');
        expect(openRowProgress(storage, heldTail!).definitionRevision).toBe(encodeWorkflowRunDefinitionRevisionV1(1));
        const nextAdmission = target('next-piece')!;
        const lateAdmission = target('late-piece')!;
        expect(openRowProgress(storage, nextAdmission).input?.input)
          .toEqual(['next-piece', 'approach:next-piece', 'next-answer']);
        expect(openRowProgress(storage, lateAdmission).input?.input)
          .toEqual(['late-piece', 'approach:late-piece', 'late-answer']);
        expect(admissionPayloadSizes(nextAdmission, 1).checkpoint).toBe(basePayloadSizes.checkpoint);
        expect(admissionPayloadSizes(lateAdmission, 2).checkpoint).toBe(basePayloadSizes.checkpoint);
        expect(shipments.filter(shipment => shipment.id === 'Initial:next-piece')).toHaveLength(1);
        expect(shipments.filter(shipment => shipment.id === 'Initial:late-piece')).toHaveLength(1);
        expect(storage.calls.filter(operation => operation.operation === 'transition' && operation.revisionRecord)).toHaveLength(2);
        expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
        return;
      }
      await expect(edit('remove-needed-producer', 0, { ...definition, blocks: [{ ...batch, body: [targetStep] }] }))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input',
          details: { issues: expect.arrayContaining([expect.objectContaining({ code: 'missing_reference' })]) } });
      const body = [approach];
      await expect(edit(editKind, 0, { ...definition, blocks: [{ ...batch, body }] })).resolves.toMatchObject({
        ok: true, result: { kind: 'accepted', revision: 1 },
      });
      await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
        .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 1,
          omittedSteps: [{ blockId: 'target', remainingPieces: 2 }],
          definition: { blocks: [{ body: [expect.objectContaining({ id: 'approach' })] }] },
        }, definitionRevisionHistory: [{ revision: 1, blockIds: ['target'], omittedBlockIds: ['target'] }] } });
      expect(storage.calls.filter(operation => operation.operation === 'transition' && operation.revisionRecord)).toHaveLength(1);
      expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
      lifetime.abort(new WorkflowRuntimeInterruption());
      await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
        state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
      await expect(coordinate(1, boundary('reclaim'))).resolves.toMatchObject({ state: 'succeeded' });
      expect(target('held-piece')?.lifecycle).toBe('completed');
      expect(target('next-piece')).toBeUndefined();
      expect(target('late-piece')).toBeUndefined();
      expect(shipments.filter(({ id }) => id.startsWith('Initial:'))).toEqual(admittedBeforeEdit);
      return;
    }
    const beforeEdit = await executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context);
    const begunDefinition = definitionAt('Mixed change that must not take effect');
    const batch = begunDefinition.blocks[0];
    if (batch?.kind !== 'loop') throw new Error('Expected the batch');
    const approach = batch.body[0];
    if (approach?.kind !== 'step') throw new Error('Expected the approach step');
    const refused = await edit('begun-approach', 0, { ...begunDefinition,
      blocks: [{ ...batch, body: [{ ...approach, document: { text: "Reworded approach", references: [], attachments: [] } }, ...batch.body.slice(1)] }],
    });
    expect({ beforeEdit, refused }).toMatchObject({
      beforeEdit: { ok: true, result: { editor: { kind: 'available', steps: [
        { blockId: 'approach', remainingPieces: 0 },
        { blockId: 'target', remainingPieces: 2 },
      ] } } },
      refused: { ok: true, result: { kind: 'needs_new_start', blockId: 'approach' } },
    });
    injectLostEditReply = true;
    await edit('edit-first', 0, definitionAt('Changed'));
    expect(lostEditReply).toBe(true);
    expect(lostCheckpointRead).toBe(true);
    waiting.get('Initial:held-piece')!.resolve();
    waiting.get('approach:next-piece')!.resolve();
    await vi.waitFor(() => {
      expect(target('held-piece')?.lifecycle).toBe('completed');
      expect(observations.has('Changed:next-piece')).toBe(true);
    });
    await expect(edit('edit-first', 0, definitionAt('Changed'))).resolves.toMatchObject({
      ok: true, result: { kind: 'accepted', revision: 1 },
    });
    await expect(edit('stale-editor', 0, definitionAt('Updated'))).resolves.toMatchObject({
      ok: true, result: { kind: 'stale_revision', revision: 1 },
    });
    const afterEdit = definitionAt('Changed');
    await expect(edit('unsupported-handler-insertion', 1, { ...afterEdit, onRunFailure: [step('added')] })).resolves.toMatchObject({
      ok: true, result: { kind: 'unsupported_change' },
    });

    await expect(edit('edit-second', 1, definitionAt('Updated'))).resolves.toMatchObject({
      ok: true, result: { kind: 'accepted', revision: 2 },
    });
    expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
    expect(target('late-piece')).toBeUndefined();
    await expect(executor.execute(ActionIdSchema.parse('workflow.run.get'), { runId, includeEditableSteps: true }, context))
      .resolves.toMatchObject({ ok: true, result: { editor: { kind: 'available', revision: 2, steps: expect.arrayContaining([
        expect.objectContaining({ blockId: 'target', fields: expect.any(Array), remainingPieces: 1, lastEdit: expect.any(Object) }),
      ]) } } });

    lifetime.abort(new WorkflowRuntimeInterruption());
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    const claimAfterRestart = async (attempt: number) => await storage.execute({
      operation: 'transition', runId, parentAttempt: attempt, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()!,
    });
    await claimAfterRestart(1);
    const reclaim = coordinate(1, boundary('reclaim'));
    void reclaim.catch(() => undefined);
    try {
      await vi.waitFor(() => expect(target('late-piece')?.lifecycle).toBe('completed'));
      await expect(edit('opened-before-last-admission', 2, definitionAt('Too late'))).resolves.toMatchObject({
        ok: true, result: { kind: 'needs_new_start', blockId: 'target' },
      });
    } catch (error) {
      failMiddle.resolve();
      await reclaim.catch(() => undefined);
      throw error;
    }
    failMiddle.resolve();
    await expect(reclaim).resolves.toMatchObject({ state: 'interrupted' });
    expect(shipments.filter(({ id }) => id.startsWith('Initial:'))).toEqual(admittedBeforeEdit);
    expect(shipments.map(({ id }) => id)).toEqual(expect.arrayContaining([
      'Initial:done-piece', 'Initial:held-piece', 'Changed:next-piece', 'Updated:late-piece',
    ]));
    expect(new Set(shipments.map(({ id }) => id)).size).toBe(shipments.length);
    const prior = target('next-piece')!;
    expect(prior.lifecycle).toBe('failed');
    expect(admissionPayloadSizes(prior, 1)).toEqual(basePayloadSizes);
    expect(admissionPayloadSizes(target('late-piece')!, 2)).toEqual(basePayloadSizes);
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: prior.id }, context,
    }));
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('The middle piece must be retryable');
    await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
      runId, expectedRevision: storage.run().revision, invocation: { recordId: prior.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted' });
    await claimAfterRestart(2);
    const sentBeforeRetry = [...shipments];
    vi.mocked(axios.get).mockImplementation(async (url) => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      return readSessionReadiness(url);
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      if (new URL(url, 'http://workflow-home.test').pathname
        === `/v2/sessions/${sessionId}/pending/${encodeURIComponent('Changed:next-piece')}/withdraw`) {
        expect(settledInputs.has('Changed:next-piece')).toBe(true);
        return { status: 200, data: { outcome: 'already_delivered' } };
      }
      return writeSessionReadiness(url, body);
    });
    await expect(coordinate(2, boundary('retry'))).resolves.toMatchObject({ state: 'succeeded' });
    expect(target('next-piece')).toMatchObject({ attempt: '1', lifecycle: 'completed' });
    expect(shipments.slice(sentBeforeRetry.length)).toEqual([{
      id: 'Changed:next-piece:retry',
      text: sentBeforeRetry.find(({ id }) => id === 'Changed:next-piece')!.text,
    }]);
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    for (const pending of waiting.values()) pending.resolve();
    await first.catch(() => undefined);
  }
});

for (const { scenario, editorRequestedStart, inputError, conflictsAtSameRevision, lateFrontier, restart } of [
  { scenario: 'completion acknowledgement arrives after the next step edit', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: true },
  { scenario: 'completion acknowledgement arrives after the next step edit and then the daemon restarts', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: true, restart: true },
  { scenario: 'editor did not request the start', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'editor requested the start', editorRequestedStart: true, inputError: false, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'edited step fails during input resolution', editorRequestedStart: false, inputError: true, conflictsAtSameRevision: false, lateFrontier: false },
  { scenario: 'the Home refuses the edit without moving the parent revision', editorRequestedStart: false, inputError: false, conflictsAtSameRevision: true, lateFrontier: false },
]) {
  it(`preserves the admitted choices of an encrypted Run after an authenticated edit: ${scenario}`, async () => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const starterAccountId = 'starting-member';
    const editorAccountId = 'editing-member';
    const { encryption, prepare } = await createDirectRunKeyFixture('e2ee', 1, starterAccountId);
    const { runCrypto, keyCensus } = await prepare(runId, 11);
    if (runCrypto.mode !== 'e2ee') throw new Error('Expected the encrypted Run key');
    const definitionAt = (text: string, roleId?: string): WorkflowDefinitionV1 => ({
      version: 1, defaults: retainedConversationDefaults(),
      inputs: inputError ? [{ name: 'options', valueType: 'json', required: true }] : [],
      blocks: [step('wait'), step('next', { document: { text, references: [], attachments: [] },
        ...(inputError ? { input: [{ kind: 'input', name: 'options', path: ['missing'] }] } : {}),
        ...(roleId ? { execution: { roleId } } : {}) })],
    });
    const definition = definitionAt('Initial');
    const acceptedEnvelope = await sealDirectAccepted({
      runId, directory, definition, runCrypto, accountId: starterAccountId,
      ...(inputError ? { inputs: { options: { present: true } } } : {}),
      authenticatedStarterV1: { requestRef: 'original-start', requester: {
        serverId: 'server-1', accountId: editorRequestedStart ? editorAccountId : starterAccountId,
      } },
    });
    const storage = createWorkflowRunStorageTestkit({
      runId, machineId, accountId: starterAccountId, origin: { kind: 'direct' }, state: 'claimed', keyCensus, acceptedEnvelope,
    });
    const waiting = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    const sessionInput = sessionInputBoundary({}, { onObserve: async (id) => {
      if (id !== 'wait') return;
      entered.resolve();
      await waiting.promise;
    } });
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const refusal = Object.assign(new Error('Home refused the retained transition'), { response: { data: { error: 'currentness_conflict' } } });
    let conflictPending = conflictsAtSameRevision;
    const frontierCommitted = Promise.withResolvers<void>();
    const acknowledgeFrontier = Promise.withResolvers<void>();
    const coordinatorStorage = { execute: async (...args: Parameters<typeof storage.execute>) => {
      if (conflictPending && args[0].operation === 'transition' && args[0].revisionRecord !== undefined) {
        conflictPending = false;
        throw refusal;
      }
      const result = await storage.execute(...args);
      if (lateFrontier && args[0].operation === 'invocations.fact' && args[0].frontier && args[0].lifecycle === 'completed') {
        frontierCommitted.resolve();
        await acknowledgeFrontier.promise;
      }
      return result;
    } };
    const running = workflowDaemonProcess({ directory, storage: coordinatorStorage, encryption, accountId: starterAccountId, sessionInput })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
      acceptedEnvelope, signal: lifetime.signal, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
    void running.catch(entered.reject);
    const submit = async (
      requestId: string,
      expectedRevision: number,
      definition: WorkflowDefinitionV1,
      materializedLeaves: WorkflowRunEditedLeafV1[] = [],
    ) => {
      if (!submitRevision) throw new Error('Missing coordinator endpoint');
      const settings = readWorkflowRunStepSettingsV1(definition.blocks[1]!);
      if (!settings) throw new Error('Missing edited step');
      const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
      const revision = expectedRevision + 1;
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
        ...runCrypto, randomBytes,
        binding: { v: 1, purpose: 'run_revision', accountId: starterAccountId, runId, recordId, revision },
        revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision, definition }),
          settings: [settings], materializedLeaves,
          attribution: { editorAccountId: 'spoofed-account', editedAtMs: 1 } },
      }));
      return await submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision, contentEnvelope } });
    };
    try {
      await entered.promise;
      if (lateFrontier) {
        waiting.resolve();
        await frontierCommitted.promise;
      }
      if (conflictsAtSameRevision) {
        const parentRevision = storage.run().revision;
        await expect(submit('editor-instructions', 0, definitionAt('Edited by another member')))
          .rejects.toMatchObject({ response: { data: { error: 'currentness_conflict' } } });
        expect(storage.run().revision).toBe(parentRevision);
        waiting.resolve();
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Initial']);
        return;
      } else {
        await expect(submit('editor-instructions', 0, definitionAt('Edited by another member')))
          .resolves.toEqual({ kind: 'accepted', revision: 1 });
        const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, 'editor-instructions');
        const record = await storage.execute({ operation: 'run-revisions.read', runId, selector: { recordId } });
        const retained = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId: starterAccountId, runId,
          selector: { recordId }, revisionRecord: (record as { revisionRecord?: unknown }).revisionRecord });
        expect(retained.kind === 'available' ? retained.content.attribution : undefined).toEqual({
          editorAccountId, editedAtMs: expect.any(Number),
        });
      }
      const checkpoint = storage.checkpointEnvelope();
      await expect(submit('editor-new-role', 1, definitionAt('Edited by another member', 'new-role')))
        .resolves.toEqual({ kind: 'needs_new_start' });
      await expect(submit('editor-new-profile', 1, definitionAt('Edited by another member'),
        [{ sourceKey: '$root', blockId: 'next', selection: { profileId: 'new-profile' } }]))
        .resolves.toEqual({ kind: 'needs_new_start' });
      expect(storage.checkpointEnvelope()).toBe(checkpoint);
      if (restart) lifetime.abort(new WorkflowRuntimeInterruption());
      acknowledgeFrontier.resolve();
      waiting.resolve();
      if (restart) {
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait']);
        await storage.execute({ operation: 'transition', runId, parentAttempt: 1,
          expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
        const resumed = workflowDaemonProcess({ directory, storage, encryption, accountId: starterAccountId, sessionInput });
        await expect(resumed({ runId, attempt: 1, expectedRevision: storage.run().revision,
          accountCurrentness: encryption.witness, acceptedEnvelope })).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Edited by another member']);
      } else if (inputError) {
        await expect(running).resolves.toMatchObject({ state: 'failed', reason: 'missing_reference' });
        const failed = rowFor(storage, 'next', runCrypto);
        if (!failed) throw new Error('Missing failed step');
        expect(failed.lifecycle).toBe('failed');
        expect(openRowProgress(storage, failed, runCrypto)).toMatchObject({ definitionRevision: encodeWorkflowRunDefinitionRevisionV1(1) });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait']);
      } else {
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
        expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['wait', 'Edited by another member']);
      }
    } finally {
      acknowledgeFrontier.resolve();
      lifetime.abort(new WorkflowRuntimeInterruption());
      waiting.resolve();
      await running.catch(() => undefined);
    }
  });
}

it('opens a 240-piece Workflow step from the retained frontier before and after the batch', async () => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('before'), { kind: 'loop', id: 'batch', repetition: {
      kind: 'count', count: { kind: 'literal', value: 240 },
    }, body: [step('piece')] }, step('after')],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const before = Promise.withResolvers<void>();
  const after = Promise.withResolvers<void>();
  const beforeStarted = Promise.withResolvers<void>();
  const afterStarted = Promise.withResolvers<void>();
  let unreadableInvocation = false;
  const editorStorage = { ...storage, execute: async (...args: Parameters<typeof storage.execute>) => {
    const [operation] = args;
    const result = await storage.execute(...args);
    if (unreadableInvocation && operation.operation === 'invocations.current') {
      const current = result as { parentRevision: number; invocation: ReturnType<typeof storage.rows>[number] | null };
      if (current.invocation) {
        return { ...current, invocation: { ...current.invocation, contentEnvelope: acceptedEnvelope } };
      }
    }
    return result;
  } };
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'before') {
      beforeStarted.resolve();
      await before.promise;
    } else if (id === 'after') {
      afterStarted.resolve();
      await after.promise;
    }
  } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: editorStorage, definitions: unexpectedWorkflowDefinitions(),
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
  });
  const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const running = workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope,
  });
  void running.then(() => {
    beforeStarted.reject(new Error('Run ended before the first gate'));
    afterStarted.reject(new Error('Run ended before the last gate'));
  }, error => { beforeStarted.reject(error); afterStarted.reject(error); });
  void afterStarted.promise.catch(() => undefined);
  const read = async (remainingPieces: number) => {
    const firstCall = storage.calls.length;
    const opened = await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
    });
    expect.soft(opened).toMatchObject({ editor: { kind: 'available', steps: expect.arrayContaining([
      expect.objectContaining({ blockId: 'piece', remainingPieces }),
    ]) } });
    expect(storage.calls.slice(firstCall).filter(call => call.operation === 'invocations.list')).toEqual([]);
  };
  try {
    await beforeStarted.promise;
    await read(240);
    unreadableInvocation = true;
    const detail = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false }, context,
    }));
    expect(detail).toMatchObject({ run: { id: runId }, editor: { kind: 'available', steps: [
      { blockId: 'before', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
      { blockId: 'piece', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
      { blockId: 'after', remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) },
    ] } });
    unreadableInvocation = false;
    before.resolve();
    await afterStarted.promise;
    await read(0);
  } finally {
    before.resolve();
    after.resolve();
    await running;
  }
});


it.each(['the starter token is withdrawn', 'the assistant that started it is gone', 'the editor loses access'] as const)(
  'starts the changed step from a saved answer after %s', async withdrawal => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const editorAccountId = withdrawal === 'the editor loses access' ? 'editing-member' : accountId;
    const starter = { requestRef: 'original-start', requester: { serverId: 'server-1', accountId } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { ...retainedConversationDefaults(), permissionMode: 'read-only' }, blocks: [
      { kind: 'wait', id: 'question', document: { text: 'Which instructions?', references: [], attachments: [] },
        result: { kind: 'text' } },
      step('next'),
    ] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
      authenticatedStarterV1: starter,
      authorization: { admittedPermissionCeiling: 'read-only',
        principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'original-credential' },
        ...(withdrawal !== 'the assistant that started it is gone' ? {} : { sourceAuthority: { mediatorPluginId: 'com.happier.assistant',
          sourceRef: 'message-1', sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'request' as const } }) },
    });
    let starterTokenCurrent = true;
    const listAccountApiTokens = vi.fn(async () => ({ tokens: starterTokenCurrent ? [{
      tokenId: 'original-credential', label: { content: { t: 'plain' as const, v: 'Original' }, recipientEnvelope: null },
      displayPrefix: 'hap_v1_test', expiresAt: null, createdAt: '1999-01-01T00:00:00.000Z',
      lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
      parentTokenId: null, activeChildCount: 0, embedConfig: null, grant: API_TOKEN_FULL_GRANT_V1,
    }] : [] }));
    const checkAuthority = createWorkflowAcceptedAuthorizationCurrentness({ accountId, listAccountApiTokens,
      resolveCurrentPluginOccurrenceId: async () => 'installed-assistant', isMediatedSourceCurrent: async () => starterTokenCurrent });
    const storage = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, answeringAccountId: editorAccountId,
    });
    const sessionInput = sessionInputBoundary();
    const coordinate = (attempt: number) => workflowDaemonProcess({
      directory, storage, sessionInput, isAcceptedAuthorizationCurrent: checkAuthority,
    })({ runId, attempt, expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope });
    await expect(coordinate(0)).resolves.toMatchObject({ state: 'waiting_for_review' });
    const question = rowFor(storage, 'question')!;
    const definitions = unexpectedWorkflowDefinitions();
    let editorAccess: 'edit' | 'view' = 'edit';
    const editorStorage = { execute: async (...args: Parameters<typeof storage.execute>) => {
      const result = await storage.execute(...args);
      if (editorAccountId !== accountId && args[0].operation === 'get'
        && result && typeof result === 'object' && 'keyCensus' in result) {
        return { ...result, keyCensus: { ...WorkflowRunRecipientCensusResponseV1Schema.parse(result.keyCensus), access: editorAccess } };
      }
      return result;
    } };
    // The App can't look up what a Run was started with; only a computer can.
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => editorAccountId, storage: editorStorage, definitions,
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    });
    const answer = { runId, invocation: { recordId: question.id }, expectedContentRevision: question.contentRevision,
      mode: 'use_result' as const, value: 'Continue' };
    const person = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    // Only the person who writes the answer: no token, Agent, approved Ask, document of an Agent, plugin page or Voice.
    for (const notHere of [{ ...person, authority: 'account_automation' }, { ...person, surface: 'agent', authority: 'account_automation' },
      { ...person, surface: 'voice' }, { ...person, actionCaller: { kind: 'session', sessionId } },
      { ...person, agentAuthoredContent: true }, { ...person, approvedActionReplay: { artifactId: 'approved-ask' } },
      { ...person, presentedActionControlRequestId: 'page-button' }] as const) {
      await expect(owner.execute({ actionId: 'workflow.run.invocations.complete_review', input: answer, context: notHere }))
        .rejects.toMatchObject({ code: 'run_access_denied' });
    }
    const actions = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: async () => true, definitions, runs: owner });
    const changed: WorkflowDefinitionV1 = { ...definition, blocks: [definition.blocks[0]!,
      step('next', { document: { text: 'Changed instructions', references: [], attachments: [] } })] };
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo' } as const;
    await expect(actions({ actionId: 'workflow.run.invocations.complete_review',
      input: { runId, invocation: { recordId: question.id }, expectedContentRevision: question.contentRevision,
        mode: 'use_result', value: 'Continue', update: { requestId: 'change-in-answer', expectedRevision: 0, definition: changed } },
      context,
    })).resolves.toMatchObject({ disposition: 'completed', run: { state: 'queued' } });
    expect(openRowProgress(storage, rowFor(storage, 'question')!).result).toBe('Continue');
    expect(sessionInput.enqueue).not.toHaveBeenCalled();

    if (withdrawal === 'the editor loses access') {
      editorAccess = 'view';
      await expect(owner.execute({ actionId: 'workflow.run.update', context,
        input: { runId, requestId: 'another-change', expectedRevision: 0, definition: { ...definition, blocks: [
          definition.blocks[0]!, step('next', { document: { text: 'New instructions', references: [], attachments: [] } }),
        ] } },
      })).rejects.toMatchObject({ code: 'run_access_denied' });
    } else {
      starterTokenCurrent = false;
    }
    listAccountApiTokens.mockClear();
    await storage.execute({ operation: 'transition', runId, parentAttempt: 1, expectedRevision: storage.run().revision,
      state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
    await expect(coordinate(1)).resolves.toMatchObject({ state: 'succeeded' });
    expect(rowFor(storage, 'next')).toMatchObject({ lifecycle: 'completed' });
    expect.soft(openRowProgress(storage, rowFor(storage, 'question')!).reason).toBeUndefined();
    expect.soft(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['Changed instructions']);
    const [submitted] = sessionInput.enqueue.mock.calls[0] ?? [];
    expect(submitted).toMatchObject({ sessionId, permissionMode: 'read-only',
      actionRequestAttributionV1: { requester: starter.requester, requestRef: starter.requestRef } });
    if (withdrawal === 'the starter token is withdrawn') expect(listAccountApiTokens).not.toHaveBeenCalled();
  },
);

it.each(['settings edit', 'insertion'] as const)(
  'refuses to reuse a revised Run answer as the original or repeat the Run exactly after %s', async mode => {
  const directory = await projectDirectory();
  const sourceRunId = randomUUID();
  const sourceArtifactId = 'edited-step-source';
  const createStore = (runId: string) => createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const source = createStore(sourceRunId);
  const runs = new Map([[sourceRunId, source]]);
  const precedingResult = 'answer made by the preceding Agent';
  const revisedResult = 'answer made after editing';
  const first = step('first');
  const second = step('second', { input: [{ kind: 'input', name: 'seed' }] });
  const leftOut = step('left-out');
  const consumingSecond = { ...second, input: [
    ...second.input,
    { kind: 'result', producer: { blockId: first.id, scope: { kind: 'current' } }, path: [] },
  ] } satisfies typeof second;
  const inputs = { seed: 'the original Run input' };
  const definition: WorkflowDefinitionV1 = { version: 1,
    inputs: [{ name: 'seed', valueType: 'string', required: true }], defaults: retainedConversationDefaults(),
    blocks: [step('wait'), ...(mode === 'settings edit' ? [first, consumingSecond] : [leftOut, second])] };
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: async (operation, options) => {
      if (operation.operation === 'run-revisions.submit') {
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editedAtMs: 42, editorAccountId: accountId });
      }
      const storage = runs.get(operation.runId);
      if (!storage) throw new Error('Unknown fixture Run');
      return await storage.execute(operation, options);
    } },
    definitions: { get: async () => ({ definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      definition, metadata: { title: 'Edited answer' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const start = (input: unknown) => owner.execute({
    actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input), context,
  });
  const execute = (storage: WorkflowRunStorageTestkit, sessionInput: ReturnType<typeof sessionInputBoundary>) => {
    const { id, revision } = storage.run();
    return workflowDaemonProcess({ directory, storage, sessionInput })({ runId: id, attempt: 0,
      expectedRevision: revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()!,
      registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
  };
  await start({ runId: sourceRunId, inputs, source: { kind: 'inline', sourceArtifactId, definition } });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({
    wait: { kind: 'final_text', text: precedingResult },
    'Revised first': { kind: 'final_text', text: revisedResult },
  }, { onObserve: async label => {
      if (label === 'wait') {
        entered.resolve();
        await resume.promise;
      }
    } });
  const running = execute(source, sessionInput);
  void running.catch(entered.reject);
  const withText = (text: string) => ({ text, references: [], attachments: [] });
  const revisedFirst = { ...first, document: withText('Revised first'),
    ...(mode === 'insertion' ? { input: [
      { kind: 'result', producer: { blockId: 'wait', scope: { kind: 'current' } }, path: [] },
    ] } : {}) } satisfies typeof first;
  try {
    await entered.promise;
    await expect(owner.execute({ actionId: 'workflow.run.update', context, input: { runId: sourceRunId,
      requestId: 'edit-before-first', expectedRevision: 0,
      definition: { ...definition, blocks: [definition.blocks[0]!, revisedFirst,
        mode === 'insertion' ? { ...consumingSecond, document: withText('Revised second') } : consumingSecond] },
    } })).resolves.toEqual({ kind: 'accepted', revision: 1 });
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  if (mode === 'insertion') expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain(precedingResult);
  expect(sessionInput.enqueue.mock.calls[2]?.[0].text).toContain(revisedResult);
  const fromOccurrencePath = { blockId: 'second', scope: [] };
  const sourceAttemptId = rowFor(source, 'second')!.id;
  const partialReplayDefinition = { ...definition, blocks: [
    ...definition.blocks.slice(0, -1), { ...definition.blocks.at(-1)!, document: withText('Revised second') },
  ] };
  for (const inputSource of [
    { kind: 'inline', sourceArtifactId, definition: partialReplayDefinition, replay: {
      intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId, fromOccurrencePath,
    } },
    { kind: 'inline', sourceArtifactId, definition, testStep: { fromOccurrencePath,
      seed: { seededFromRunId: sourceRunId, sourceAttemptId },
    } },
  ]) {
    const runId = randomUUID();
    const destination = createStore(runId);
    runs.set(runId, destination);
    if (mode === 'insertion') {
      await expect(start({ runId, source: inputSource })).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
      expect(destination.acceptedEnvelope()).toBeFalsy();
    } else {
      await start({ runId, source: inputSource });
      const destinationInput = sessionInputBoundary();
      await expect(execute(destination, destinationInput)).resolves.toMatchObject({
        state: 'failed', reason: 'workflow_seed_cut_invalid',
      });
      expect(destinationInput.enqueue).not.toHaveBeenCalled();
    }
  }
  await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId: sourceRunId, includeUsage: false }, context }))
    .resolves.toMatchObject({ acceptedContext: { repeatSettings: { repeatExactly: false, firstRevision: 0, lastRevision: 1 } } });
  const exactRunId = randomUUID();
  runs.set(exactRunId, createStore(exactRunId));
  await expect(start({ runId: exactRunId, source: { kind: 'inline', definition, replay: { runId: sourceRunId } } }))
    .rejects.toMatchObject({ code: 'ineligible_state' });
  if (mode === 'insertion') {
    for (const steps of ['first', 'last'] as const) {
      const runId = randomUUID();
      const destination = createStore(runId);
      runs.set(runId, destination);
      const request = WorkflowRunStartRequestV1Schema.parse({ runId,
        source: { kind: 'inline', definition, replay: { runId: sourceRunId, steps } } });
      const prepared = await prepareWorkflowReplaySourceV1({ runId: sourceRunId, targetMachineId: machineId,
        request, storage: source, encryption: { witness: { mode: 'plain' } } });
      expect(prepared?.selectedRepeat).toMatchObject({ inputs, source: { sourceArtifactId,
        definition: { blocks: (steps === 'first' ? ['wait', 'left-out', 'second'] : ['wait', 'first', 'second']).map(id => ({ id })) } } });
      await expect(start(request))
        .resolves.toMatchObject({ run: { id: runId }, admission: 'created' });
      await expect(start(request)).resolves.toMatchObject({ run: { id: runId }, admission: 'existing' });
      const newResult = 'answer produced only in the new Run';
      const repeatedInput = sessionInputBoundary({ wait: { kind: 'final_text', text: newResult } });
      await expect(execute(destination, repeatedInput)).resolves.toMatchObject({ state: 'succeeded' });
      const prompts = repeatedInput.enqueue.mock.calls.map(([request]) => request.text);
      expect(prompts.map(leafLabel)).toEqual(steps === 'first'
        ? ['wait', 'left-out', 'second'] : ['wait', 'Revised first', 'Revised second']);
      expect(prompts[2]).toContain(inputs.seed);
      if (steps === 'last') {
        expect(prompts[1]).toContain(newResult);
        expect(prompts[1]).not.toContain(precedingResult);
      }
    }
  }
});
