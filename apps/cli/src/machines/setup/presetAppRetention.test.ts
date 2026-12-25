import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildMachineSetupWorkflow } from './composeMachineSetup';
import { prepareMachineSetupApps, type MachineSetupAppPreparationHost } from './prepareMachineSetupApps';
import { prepareMachineSetupPlanV1, type MachineSetupLocalPlanInputV1 } from './prepareMachineSetupPlan';
import { prepareMachineSetupAcceptedAppRuns, projectMachineSetupAcceptedAppBlockIds, readMachineSetupAcceptedAppRuns } from './acceptedAppRuns';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { executeManagedMachinePresetCaptureV1, readMachinePresetCaptureSetupV1 } from '@happier-dev/cli-common/machines/managed';
import { projectManagedOpaqueSetupSourcesV1 } from '@happier-dev/cli-common/machines/managed';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { StoredAppPresetInputV1Schema, type StoredAppPresetInputV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { buildMachineSetupTargetApplyInput, machineSetupApplyTargetFromPlanV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { openManagedMachinePresetRecipientProjectionV1, projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { getMachineSetupDesiredV1, MachineSetupDesiredV1Schema, MachineSetupSourceV1Schema, mutateMachineSetupDesiredV1, projectMachineSetupSavedSourceReferenceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

it('retains the exact one-time Apps across Preset Update while Capture saves only their authored intent', async () => {
  const homeId = 'probe-home', machineId = 'probe-machine', runId = 'probe-run';
  const accountId = 'probe-account', installationId = 'probe-installation';
  const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
    serverIdentityId: homeId, runtimeAccountId: accountId };
  const targetIdentity = { homeId, machineId };
  const stableProject = 'explicit-existing-project';
  const direct = { kind: 'direct', setup: { scripts: [{ body: 'echo probe-owner', affects: 'none' as const }] } } as const;
  const ownPreset = 'probe-preset';
  function sources(revision: number, alphaPin: string, presetId = ownPreset) {
    const app = (itemId: string, version: string, project: StoredAppPresetInputV1['project']) => ({ kind: 'app', definition: StoredAppPresetInputV1Schema.parse({
      name: itemId, project, definition: { from: 'catalogApp', templateRef: {
        sourceId: 'probe-catalog', itemId, version, ref: { kind: 'version', version },
      } }, bindings: [],
    }) });
    return MachineSetupSourceV1Schema.parse([{ kind: 'accountPreset', presetId, presetRevision: revision,
      contentEncryptionMode: 'plain', setup: { items: [app('alpha', alphaPin, { kind: 'create' }),
        app('beta', '4.0.0', { kind: 'existing', projectSourceId: stableProject })] } }, direct]);
  }

  // Machine metadata and Account Action transports are disposable system boundaries.
  let metadataVersion = 0;
  let metadata: Record<string, unknown> = {};
  const port: MachineMetadataFieldPortV1 = {
    read: async () => ({ status: 'ready', metadata, metadataVersion }),
    compareAndSwap: async ({ metadata: next, expectedMetadataVersion }) => {
      assert.equal(expectedMetadataVersion, metadataVersion);
      metadata = structuredClone(next);
      return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
    },
  };
  let execute: Parameters<typeof readMachineSetupAcceptedAppRuns>[0]['execute'];
  let templatePreviews = 0;
  const host: MachineSetupAppPreparationHost = { installationId, readAppRuntime: () => ({ execute, isCurrent: async () => true }),
    // P45 admission is owned separately. This fixture provides only its exact input and preview.
    prepareDeploymentTemplateInstantiation: async ({ input }) => {
      templatePreviews++;
      return { input, preview: { templateRef: input.templateRef, profiles: [], services: [], bindings: [], generatedSecrets: [], domains: [] } };
    },
  };
  async function plan(proposed?: MachineSetupLocalPlanInputV1['sources']) {
    const input: MachineSetupLocalPlanInputV1 = { ...targetIdentity, mode: 'effects', ...(proposed ? { sources: proposed } : {}) };
    const base = await prepareMachineSetupPlanV1({ input, current: await getMachineSetupDesiredV1(port) });
    assert.ok(!('errorCode' in base), JSON.stringify(base));
    const reviewed = await prepareMachineSetupApps(input, base, context, host);
    assert.ok(!('errorCode' in reviewed) && reviewed.review?.apps, JSON.stringify(reviewed));
    return { ...reviewed, review: { ...reviewed.review, apps: reviewed.review.apps } };
  }
  const used = await plan(sources(1, '1.0.0'));
  assert.equal(templatePreviews, 2);
  assert.equal(used.appChildren?.length, 2);
  assert.deepEqual(used.review.apps.map(app => app.kind), ['new', 'new']);
  const exactTarget = machineSetupApplyTargetFromPlanV1(targetIdentity,
    { ...used, sources: projectManagedOpaqueSetupSourcesV1(used.sources) });
  const apply = buildMachineSetupTargetApplyInput(exactTarget);
  const accepted = await materializeWorkflowAcceptedSnapshotV1({
    definition: buildMachineSetupWorkflow(apply),
    context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/fixture', checkoutRootPath: '/fixture' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
  });
  assert.ok(accepted.ok, JSON.stringify(accepted));
  const { snapshot } = accepted;
  const blockIds = projectMachineSetupAcceptedAppBlockIds(apply, snapshot.materializedLeaves);
  assert.deepEqual(blockIds, ['app-0-0', 'app-0-1']);
  assert.ok(blockIds);
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
  const run = WorkflowRunGetResultV1Schema.parse({ run: storage.run(), callerAccess: { canEdit: true },
    definition: snapshot.definition, authoredDefinition: snapshot.authoredDefinition, checkpoint: null,
    acceptedContext: { startedBy: 'user', source: snapshot.source, inputs: snapshot.inputs, machineId,
      executionTarget: snapshot.executionTarget, materializedLeaves: snapshot.materializedLeaves,
      frozenChildren: snapshot.frozenChildren, workspaceTarget: snapshot.workspaceTarget, origin: { kind: 'direct' } } });
  const now = '2026-01-01T00:00:00.000Z';
  const index = { runId, attempt: '0', contentRevision: '1', createdAt: now, updatedAt: now };
  const root = WorkflowInvocationDetailV1Schema.parse({ parentRevision: 1,
    index: { ...index, id: 'root', sequence: '0', parentRecordId: null, memberOrdinal: '0', lifecycle: 'running' },
    progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: 'root',
      invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0' } });
  const externalIds = ['unrelated-existing-environment', 'created-environment-alpha', 'created-environment-beta',
    'created-deployment-alpha', 'created-deployment-beta', 'created-project-alpha'];
  const rows = [root, ...blockIds.map((blockId, appIndex) => {
    const child = exactTarget.appChildren?.[appIndex];
    assert.ok(child?.actionId === 'deployments.templates.instantiate');
    const rowId = `${blockId}-row`;
    const ordinal = String(snapshot.definition.blocks.findIndex(block => block.id === blockId));
    const environmentId = externalIds[appIndex + 1];
    return WorkflowInvocationDetailV1Schema.parse({ parentRevision: 1,
      index: { ...index, id: rowId, sequence: ordinal, parentRecordId: root.index.id, memberOrdinal: ordinal, lifecycle: 'completed' },
      progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: rowId,
        invocationPath: { blockId, scope: [] }, blockKind: 'action', attempt: '0',
        execution: { kind: 'action', localInputId: `${blockId}-input`, actionId: child.actionId,
          actionRequestId: `${blockId}-request`, input: child.input },
        result: { kind: 'applied', environmentId, revision: 1, targetLinkId: `${blockId}-target`,
          definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, savedSecrets: [],
          deployment: { ok: true, environmentId, revision: 2, deploymentId: externalIds[appIndex + 3], deploymentRevision: 2, state: 'succeeded' } } } });
  })];
  execute = async (actionId, request) => {
    assert.ok(request && typeof request === 'object');
    assert.equal(Reflect.get(request, 'runId'), runId);
    if (actionId === 'workflow.run.get') return { ok: true, result: run };
    assert.equal(actionId, 'workflow.run.invocations.list');
    const { invocationId, parentRecordId, memberOrdinal } = request as { invocationId?: string; parentRecordId?: string; memberOrdinal?: string };
    const selected = rows.filter(row => invocationId ? row.index.id === invocationId
      : row.index.parentRecordId === parentRecordId && (memberOrdinal === undefined || row.index.memberOrdinal === memberOrdinal));
    return { ok: true, result: { invocations: selected.map(row => row.index), invocationDetails: selected, parentRevision: 1 } };
  };
  const runContext: RpcActionExecutorContext = { ...context, executionRunWorkflowRunId: runId,
    actionCaller: { kind: 'workflowRun', runId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
    externalActionExecutionAuthorization: { v: 1, token: 'home-signed-setup', binding: {
      accountId, authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: homeId, machineId,
      custodianAccountId: accountId, installationId, actionId: 'machines.setup.apply', requestId: 'setup-apply',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId } } },
    machineSetupAppBlockIds: blockIds };
  const facts = await prepareMachineSetupAcceptedAppRuns({ input: exactTarget, localSources: used.sources,
    context: runContext, isCurrent: async () => true });
  assert.deepEqual(facts?.[`account:${ownPreset}`]?.acceptedAppRuns?.map(app => app.blockId), blockIds);
  assert.ok(facts);
  assert.equal(await prepareMachineSetupAcceptedAppRuns({ input: exactTarget, localSources: used.sources,
    context: { ...runContext, machineSetupAppBlockIds: [] }, isCurrent: async () => true }), null);
  assert.equal((await mutateMachineSetupDesiredV1({ expectedDesiredRevision: used.desiredRevision, sources: used.sources,
    exclusions: used.exclusions, observedSourceFacts: facts }, port)).status, 'applied');
  const completed = await plan(undefined);
  const expected = [
    { sourceIndex: 0, itemIndex: 0, kind: 'completed', environmentId: externalIds[1] },
    { sourceIndex: 0, itemIndex: 1, kind: 'completed', environmentId: externalIds[2] },
  ];
  assert.deepEqual(completed.review.apps, expected);
  assert.equal(completed.appChildren?.length ?? 0, 0);

  let saved: ManagedMachinePresetV1 | undefined;
  let writes = 0;
  const captureInput: Parameters<typeof executeManagedMachinePresetCaptureV1>[0] = { homeId, owner: { kind: 'account', accountId }, id: 'probe-derived-preset', capture: {
    machineId, desiredRevision: completed.desiredRevision, name: 'Derived',
    sources: completed.sources.map(projectMachineSetupSavedSourceReferenceV1),
  } };
  type CaptureDeps = Parameters<typeof executeManagedMachinePresetCaptureV1>[2];
  const open: CaptureDeps['custody']['open'] = ({ presetId, mode, projection }) => {
    assert.equal(mode, 'plain');
    return openManagedMachinePresetRecipientProjectionV1({ presetId, mode: 'plain', projection });
  };
  const captureDeps: CaptureDeps = {
    readCaptureMachineSetup: async id => {
      assert.equal(id, machineId);
      return readMachinePresetCaptureSetupV1({ metadata, access: { role: 'manage' } });
    },
    create: async input => { writes++; saved = structuredClone({ ...input, revision: 1 }); return { kind: 'saved', preset: saved }; },
    custody: { accountId, open, withE2eeAccountKey: () => assert.fail('Plain capture requested an Account key'), readWriterMode: async () => 'plain',
      readRecipientCensus: async () => ({ kind: 'ready', contentEncryptionMode: 'plain', recipients: [] }) },
    readSelectedProvisioners: async () => assert.fail('setup-only capture contacted a provisioner'),
    randomBytes: () => assert.fail('Plain capture requested random bytes'),
  };
  const captured = await executeManagedMachinePresetCaptureV1(captureInput, context, captureDeps);
  assert.deepEqual(captured, { kind: 'captured', presetId: 'probe-derived-preset', revision: 1 });
  assert.ok(saved);
  const opened = await open({ presetId: saved.id, mode: saved.contentEncryptionMode, projection: projectManagedMachinePresetForRecipientV1({
    content: saved.content, recipients: saved.recipients, recipientAccountId: accountId,
  }) });
  assert.ok(opened?.setup);
  assert.deepEqual(opened.setup, { items: completed.sources[0]?.setup.items, scripts: direct.setup.scripts });
  assert.equal(opened.launch, undefined);
  for (const value of [...externalIds, runId, ...blockIds, 'acceptedAppRuns']) assert.ok(!JSON.stringify(opened).includes(value));
  const denied = await executeManagedMachinePresetCaptureV1(captureInput, context, { ...captureDeps,
    readCaptureMachineSetup: async () => readMachinePresetCaptureSetupV1({ metadata, access: { role: 'read' } }),
  });
  expect(denied).toMatchObject({ ok: false, errorCode: 'permission_denied' });
  const stale = await executeManagedMachinePresetCaptureV1({ ...captureInput,
    capture: { ...captureInput.capture, desiredRevision: captureInput.capture.desiredRevision - 1 } }, context, captureDeps);
  expect(stale).toMatchObject({ ok: false, errorCode: 'request_conflict' });
  assert.equal(writes, 1);

  const revision2 = sources(2, '2.0.0');
  const update = await plan(revision2);
  assert.equal(update.appChildren?.length ?? 0, 0);
  assert.equal(templatePreviews, 2);
  assert.equal((await mutateMachineSetupDesiredV1({ expectedDesiredRevision: update.desiredRevision, sources: update.sources,
    exclusions: update.exclusions }, port)).status, 'applied');
  const reopen = await plan(undefined);
  const unrelated = await plan(sources(1, '1.0.0', 'different-preset'));
  assert.deepEqual(unrelated.review.apps.map(app => app.kind), ['unknown', 'unknown']);
  const retainedMetadata = metadata;
  const swappedSetup = MachineSetupDesiredV1Schema.parse(metadata.setup);
  const [alpha, beta] = swappedSetup.sourceFacts?.[`account:${ownPreset}`]?.acceptedAppRuns ?? [];
  assert.ok(alpha && beta && swappedSetup.sourceFacts);
  metadata = { ...metadata, setup: { ...swappedSetup, sourceFacts: { ...swappedSetup.sourceFacts,
    [`account:${ownPreset}`]: { acceptedAppRuns: [{ ...alpha, blockId: beta.blockId }, { ...beta, blockId: alpha.blockId }] },
  } } };
  const mismatched = await plan(undefined);
  assert.deepEqual(mismatched.review.apps.map(app => app.kind), ['unknown', 'unknown']);
  assert.ok(mismatched.review.apps.every(app => !('environmentId' in app)));
  metadata = retainedMetadata;
  const stop = await plan(MachineSetupSourceV1Schema.parse([direct]));
  assert.deepEqual(stop.review.apps, []);
  assert.equal(stop.appChildren?.length ?? 0, 0);
  expect({ update: update.review.apps, reopen: reopen.review.apps }).toEqual({ update: expected, reopen: expected });
});
