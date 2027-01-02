import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, createDirectRunKeyFixture, currentness, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sessionInputBoundary, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, ActionIdSchema, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { WorkflowRunStartRequestV1Schema, WorkflowRunAddressedSummariesRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.each([
  ['retained failures', undefined, ['setup-step', 'first', 'cleanup']],
  // The App sends the reviewed steps themselves, bound to the saved suite they come from.
  ['retained failures of an App start', undefined, ['setup-step', 'first', 'cleanup']],
  // CI names only the computer and the folder. The first Run saved the Workspace found for them.
  ['retained failures of a repository suite', undefined, ['setup-step', 'first', 'cleanup']],
  ['explicit', { kind: 'exact', tests: [{ blockId: 'second' }] }, ['setup-step', 'second', 'cleanup']],
  ['loop row', { kind: 'exact', tests: [{ blockId: 'second', scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }] }] },
    ['setup-step', 'second', 'cleanup']],
  ['W1 wrapped loop row', { kind: 'exact', tests: [{ blockId: 'second', scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }] }] },
    ['setup-step', 'before-second', 'second', 'after-second', 'cleanup']],
  ['changed', { kind: 'changed_files', complete: true, paths: ['src/second/file.ts'] }, ['setup-step', 'second', 'cleanup']],
  ['unpatterned', { kind: 'changed_files', complete: true, paths: ['other/file.ts'] }, ['setup-step', 'third', 'cleanup']],
  ['none', { kind: 'changed_files', complete: true, paths: ['other/file.ts'] }, []],
  ['incomplete', { kind: 'changed_files', complete: false, paths: ['other/file.ts'] }, ['setup-step', 'first', 'second', 'third', 'cleanup']],
  ['unavailable', { kind: 'changed_files', complete: true }, ['setup-step', 'first', 'second', 'third', 'cleanup']],
] as const)('starts a saved suite with %s test selection', async (scenario, testSelection, expected) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const tests = new Map<string, { revision: typeof revision; definition: WorkflowDefinitionV1 }>();
  const blocks = ['first', 'second', 'third'].map(id => {
    const artifactId = randomUUID();
    tests.set(artifactId, { revision, definition: { version: 1, purpose: 'test',
      ...(scenario === 'unpatterned' && id === 'third' ? {} : { pathPatterns: [`src/${id}/**`] }),
      inputs: [], defaults: retainedConversationDefaults(), blocks: [step(id)] } });
    return { kind: 'workflow' as const, id, workflowRef: artifactId, input: {}, onFailure: { then: 'continue' as const } };
  });
  const wrapped = scenario === 'W1 wrapped loop row';
  const loopRow = wrapped || scenario === 'loop row';
  const members: WorkflowDefinitionV1['blocks'] = wrapped ? blocks.map((test) => ({
    kind: 'group', id: `wrap-${test.id}`,
    body: [...(test.id === 'third' ? [] : [{
      kind: 'group' as const, id: `setup-${test.id}`, purpose: 'setup' as const, body: [step(`before-${test.id}`)],
    }]), test],
    always: [step(`after-${test.id}`)],
  })) : blocks;
  const testBlocks: WorkflowDefinitionV1['blocks'] = loopRow ? [members[0]!, {
    kind: 'loop', id: 'matrix', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [members[1]!],
  }, members[2]!] : members;
  const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'group', id: 'setup', purpose: 'setup', body: [step('setup-step')] }, ...testBlocks], alwaysAtEnd: [step('cleanup')] };
  const saved = structuredClone(definition);
  let currentDefinition = definition;
  const retainedFailures = testSelection === undefined;
  const workflow = 'repo:.happier/workflows/suite.yaml';
  const fromRepository = scenario === 'retained failures of a repository suite';
  const source = () => fromRepository ? { kind: 'repo', workflow } : scenario === 'retained failures of an App start'
    ? { kind: 'inline', sourceArtifactId: definitionId, definition: currentDefinition } : { kind: 'saved', definitionId, revision };
  const nextRunId = randomUUID();
  const next = createWorkflowRunStorageTestkit({ runId: nextRunId, machineId, origin: { kind: 'direct' } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const prepareWorkspace = vi.fn(async () => ({ ok: true as const,
    workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory,
      ...(fromRepository ? { workspaceRefId: 'suite-checkout' } : {}) } } }));
  const admitProjectWorkspace = vi.fn(async () => ({ ok: true as const, prepareWorkspace,
    ...(fromRepository ? { openRepository: async () => ({ get: async () => ({ workflow, path: '.happier/workflows/suite.yaml',
      digest: 'a'.repeat(64), consent: 'trusted' as const, yaml: 'suite',
      document: { kind: 'happier.workflow' as const, version: 1 as const, definition: currentDefinition } }) }) } : {}) }));
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: { execute: async (operation, options) =>
      await (operation.runId === nextRunId ? next : storage).execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition: currentDefinition, metadata: { title: 'Suite selection' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async ref => ref.kind === 'artifact'
        ? { sourceKey: ref.artifactId, definitionId: ref.artifactId, ...tests.get(ref.artifactId)! } : null,
    } }),
    admitProjectWorkspace,
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  await owner.execute({
    actionId: 'workflow.run.start',
    input: WorkflowRunStartRequestV1Schema.parse({ runId, source: source(), testSelection }),
    context,
  });
  const sessionInput = sessionInputBoundary(retainedFailures ? { first: 'failed', second: 'failed' } : {});
  const result = await workflowDaemonProcess({ directory, storage, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope: storage.acceptedEnvelope()!,
  });
  if (retainedFailures) {
    expect(result).toMatchObject({ state: 'failed' });
    currentDefinition = { ...definition, blocks: definition.blocks.filter(block => block.id !== 'second') };
    const start = () => owner.execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId: nextRunId, source: source(),
        testSelection: { kind: 'failed_in_run', runId } }),
      context,
    });
    const selection = { tests: [{ blockId: 'first', scope: [] }], missingTests: [{ blockId: 'second', scope: [] }] };
    expect(await start()).toMatchObject({ admission: 'created', testSelection: selection });
    expect(await start()).toMatchObject({ admission: 'existing', testSelection: selection });
    const retryInput = sessionInputBoundary();
    expect(await workflowDaemonProcess({ directory, storage: next, sessionInput: retryInput })({
      runId: nextRunId, attempt: 0, expectedRevision: next.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: next.acceptedEnvelope()!,
    })).toMatchObject({ state: 'succeeded' });
    expect(retryInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(expected);
    return;
  }
  expect(result).toMatchObject(scenario === 'none' ? { state: 'skipped', reason: 'no_matching_tests' } : { state: 'succeeded' });
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(expected);
  if (scenario === 'none') {
    expect(admitProjectWorkspace).not.toHaveBeenCalled();
    expect(prepareWorkspace).not.toHaveBeenCalled();
  }
  if (scenario === 'explicit' || scenario === 'changed' || loopRow) {
    for (const id of ['first', 'third']) {
      const row = rowFor(storage, id)!;
      expect(row.lifecycle).toBe('skipped');
      expect(openRowProgress(storage, row).reason?.code).toBe('not_selected');
    }
  }
  if (loopRow) {
    const occurrences = storage.rows().flatMap(({ index }) => {
      const progress = openRowProgress(storage, index);
      return progress.invocationPath.blockId === 'second' && progress.invocationPath.scope.length === 1 ? [{
        scope: progress.invocationPath.scope, lifecycle: index.lifecycle, reason: progress.reason?.code,
      }] : [];
    });
    expect(occurrences).toEqual([
      { scope: [{ kind: 'iteration', blockId: 'matrix', index: 0 }], lifecycle: 'skipped', reason: 'not_selected' },
      { scope: [{ kind: 'iteration', blockId: 'matrix', index: 1 }], lifecycle: 'completed', reason: undefined },
    ]);
  }
  if (scenario === 'incomplete' || scenario === 'unavailable') {
    const reopened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context });
    expect(reopened).toMatchObject({ acceptedContext: { testSelection: { changedFilesIncomplete: true } } });
  }
  expect(definition).toEqual(saved);
});

it('runs commands added to Starting state around the saved suite test', async () => {
  const { addSuiteCommand, readSuiteStartingState } = await import(
    '../../../../../apps/ui/sources/sync/domains/workflows/workflowSuiteStartingState');
  const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import(
    '../../../../../apps/ui/sources/sync/domains/workflows/workflowAuthoring');
  const { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } = await import(
    '@happier-dev/protocol/workflows/workflowDocumentV1');

  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const testId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const draft = buildWorkflowEditorDraftFromDefinition({ draftId: definitionId, name: 'Command suite', definition: {
    version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'workflow', id: 'check', workflowRef: testId, input: {}, onFailure: { then: 'continue' } }],
  } });
  const commands = ['printf "before test"', 'printf "after test"'];
  const edited = addSuiteCommand(addSuiteCommand(draft, 'beforeAll', commands[0]!), 'afterAll', commands[1]!);
  const validated = validateWorkflowEditorDraft(edited);
  if (!validated.valid || !validated.normalizedDefinition) throw new Error(JSON.stringify(validated.issues));
  const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1({
    kind: 'happier.workflow', version: 1, title: edited.name, definition: validated.normalizedDefinition,
  }));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const definition = parsed.document.definition;
  const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: definitionId, name: edited.name, definition });
  expect(readSuiteStartingState(reopened).moments.map(({ moment }) => moment)).toEqual(['beforeAll', 'afterAll']);

  const child: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('inside-test')] };
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage,
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: edited.name } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === testId
        ? { sourceKey: testId, definitionId: testId, revision, definition: child } : null,
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({
      ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
    }) }),
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
  const source = { kind: 'saved', definitionId, revision } as const;
  await owner.execute({
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: WorkflowRunStartRequestV1Schema.parse({ runId, source }), context,
  });
  const sessionInput = sessionInputBoundary();
  const machineCommandRun = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
  const action = { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), machineCommandRun }),
    buildContext: async (execution: Parameters<typeof buildWorkflowActionContext>[0]) => ({
      ...buildWorkflowActionContext(execution), bypassApprovals: true,
    }), observeRun: async () => { throw new Error('Command does not launch a Run'); } };
  await expect(workflowDaemonProcess({ directory, storage, sessionInput, action })({ runId, attempt: 0,
    expectedRevision: storage.run().revision, accountCurrentness: currentness, acceptedEnvelope: storage.acceptedEnvelope()! }))
    .resolves.toMatchObject({ state: 'succeeded' });
  expect(machineCommandRun.mock.calls).toEqual(commands.map(command => [expect.objectContaining({ command }), expect.anything()]));
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['inside-test']);
  const [before, after] = machineCommandRun.mock.invocationCallOrder;
  expect(before).toBeLessThan(sessionInput.enqueue.mock.invocationCallOrder[0]!);
  expect(after).toBeGreaterThan(sessionInput.enqueue.mock.invocationCallOrder[0]!);
});

it.each(['plain', 'e2ee'] as const)('settles saved Suite tests on the branch that each Run admitted (%s)', async mode => {
  const checkoutRootPath = await projectDirectory();
  const workflow = 'repo:.happier/workflows/billing.yaml';
  const projectKey = randomUUID();
  const workspaceId = randomUUID();
  const serverId = 'server-1';
  const project = { machineId, directory: checkoutRootPath, workspaceRefId: workspaceId };
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'suite', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [{ kind: 'workflow', id: 'billing', workflowRef: workflow, input: {}, onFailure: { then: 'continue' } }] };
  const child: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('charge')] };
  const keys = await createDirectRunKeyFixture(mode);
  const stores = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
  const branchNames = ['billing-review-branch', 'billing-fixed-branch', 'billing-retry-branch', 'billing-replay-branch'] as const;
  let branch: string = branchNames[0];
  let canOpenProject = true;
  const admitProjectWorkspace = vi.fn(async () => canOpenProject ? {
    ok: true as const, prepareWorkspace: async () => ({ ok: true as const, workspaceTarget: { project: { ...project, checkoutRootPath } } }),
    openRepository: async () => ({ get: async (ref: string) => {
      expect(ref).toBe(workflow);
      return { workflow, path: workflow.slice('repo:'.length), digest: 'c'.repeat(64), consent: 'trusted' as const, yaml: 'billing',
        branch, checkout: { projectKey, workspace: { serverId, workspaceId, machineId, rootPath: checkoutRootPath } },
        document: { kind: 'happier.workflow' as const, version: 1 as const, definition: child } };
    } }),
  } : { ok: false as const, code: 'workspace_unavailable' as const });
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId, storage: { execute: async (operation, options) => {
      const id = operation.operation === 'summaries'
        ? WorkflowRunAddressedSummariesRequestV1Schema.parse(operation.request).runIds[0] : operation.runId;
      return stores.get(String(id))!.execute(operation, options);
    } },
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Billing' } }) },
    resolveEncryption: async () => keys.encryption, randomBytes,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    admitProjectWorkspace,
  });
  const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
    externalActionTarget: { kind: 'machine', machineId, project } } as const;
  const newStore = () => {
    const id = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId: id, machineId, origin: { kind: 'direct' }, keyCensus: keys.admissionCensus(id) });
    stores.set(id, storage);
    return { id, storage };
  };
  const first = newStore();
  const second = newStore();
  const retry = newStore();
  const replay = newStore();
  const source = { kind: 'saved', definitionId, revision } as const;
  const reviewed = { kind: 'inline', definition, sourceArtifactId: definitionId } as const;
  const start = (id: string, input: object = {}) => owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: WorkflowRunStartRequestV1Schema.parse({ runId: id, source, ...input }), context });
  const settle = async ({ id, storage }: ReturnType<typeof newStore>, fail = false) => {
    const sessionInput = sessionInputBoundary(fail ? { charge: 'failed' } : {});
    await expect(workflowDaemonProcess({ directory: checkoutRootPath, storage, sessionInput, encryption: keys.encryption })({
      runId: id, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: keys.encryption.witness,
      acceptedEnvelope: storage.acceptedEnvelope()!,
    })).resolves.toMatchObject({ state: fail ? 'failed' : 'succeeded' });
  };
  await expect(start(first.id)).resolves.toMatchObject({ admission: 'created' });
  await settle(first, true);
  const firstBytes = first.storage.acceptedEnvelope();
  branch = branchNames[1];
  await expect(start(first.id)).resolves.toMatchObject({ admission: 'existing' });
  expect(first.storage.acceptedEnvelope()).toBe(firstBytes);
  await expect(start(second.id, { source: reviewed })).resolves.toMatchObject({ admission: 'created' });
  await settle(second);
  branch = branchNames[2];
  await expect(start(retry.id, { testSelection: { kind: 'failed_in_run', runId: first.id } })).resolves.toMatchObject({
    admission: 'created', testSelection: { tests: [{ blockId: 'billing', scope: [] }] },
  });
  await settle(retry);
  branch = branchNames[3];
  await expect(start(replay.id, { source: { kind: 'inline', definition, replay: { runId: first.id } } }))
    .resolves.toMatchObject({ admission: 'created' });
  await settle(replay);

  canOpenProject = false;
  admitProjectWorkspace.mockClear();
  for (const [position, { id, storage }] of [first, second, retry, replay].entries()) {
    const result = await owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [id] }, context: {} });
    expect(result).toMatchObject({ runSummaries: [{ runId: id, memberResults: [{ workflowRef: workflow,
      outcome: position === 0 ? 'failed' : 'passed', invocationId: expect.any(String),
      repositorySource: { branch: branchNames[position], checkout: { projectKey, workspace: { serverId, workspaceId } } },
    }] }] });
    expect(JSON.stringify(result)).not.toContain(checkoutRootPath);
    if (mode === 'e2ee') {
      const home = JSON.stringify(storage.calls);
      expect(home).not.toContain(checkoutRootPath);
      for (const branchName of branchNames) expect(home).not.toContain(branchName);
    }
  }
  expect(admitProjectWorkspace).not.toHaveBeenCalled();
});
