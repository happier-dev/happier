import { heldRoleCase } from './composedWorkflowHarnessCases.composed.testkit';
import { readWorkflowRunEditedLeafV1, readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1, type WorkflowRunEditedLeafV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, agentTarget, authorization, createDirectRunKeyFixture, currentness, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionInputBoundary, sessionReadiness, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { ConnectedServiceBindingsV2IngressSchema, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1, type WorkflowStep } from '@happier-dev/protocol';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { observeForRunStart } from './missingAgentInstall';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

it.each([
  heldRoleCase,
  ...(['connected account', 'Team credential', 'Preset secret'] as const).flatMap(signIn =>
    [false, true].map(sameSignIn => ({ ...heldRoleCase, signIn, sameSignIn }))),
  ...(['Role', 'model'] as const).flatMap(engineKind =>
    [false, true].map(sameSignIn => ({
      ...heldRoleCase, engineKind, donorHasModel: true, signIn: 'Provider connection' as const, sameSignIn,
    }))),
  { engineKind: 'model' as const, clearModel: false, donorHasModel: true, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: true, donorHasModel: true, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: true, donorHasModel: false, startedWithoutModel: false },
  { engineKind: 'model' as const, clearModel: false, donorHasModel: true, startedWithoutModel: true },
])('lets another Run editor select a whole $engineKind held by a different step (clear model: $clearModel, donor model: $donorHasModel, started without model: $startedWithoutModel, sign-in: $signIn, same: $sameSignIn)', async scenario => {
  const { engineKind, clearModel, donorHasModel, startedWithoutModel } = scenario;
  const signIn = 'signIn' in scenario ? scenario.signIn : undefined;
  const sameSignIn = 'sameSignIn' in scenario && scenario.sameSignIn;
  const runId = randomUUID();
  const directory = await projectDirectory();
  const starterAccountId = 'starting-member';
  const editorAccountId = 'editing-member';
  const { encryption, prepare } = await createDirectRunKeyFixture('e2ee', 1, starterAccountId);
  const { runCrypto, keyCensus } = await prepare(runId, 11);
  if (runCrypto.mode !== 'e2ee') throw new Error('Expected the encrypted Run key');
  const roleId = 'run-reviewer';
  const roleInstruction = 'Check the held review criteria.';
  const providerConnectionId = signIn === 'Provider connection' ? 'review-provider' : null;
  const modelSelection = { v: 1 as const, updatedAt: 1, ref: {
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId, modelId: 'held-model',
  } };
  const useRole = engineKind === 'Role';
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-review',
    name: 'Release review', createdAt: 1, updatedAt: 1,
    envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] });
  const signInSelection = {
    ...(signIn === 'connected account' ? { connectedServices: ConnectedServiceBindingsV2IngressSchema.parse({
      v: 2, bindingsByServiceId: {
        'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'review-account' },
      },
    }) } : {}),
    ...(signIn === 'Team credential' ? { teamCredentialBindings: [{
      v: 1 as const, slot: { kind: 'connected_service_purpose' as const, purpose: {
        consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'repository_api',
      } }, resourceId: 'review-resource', expectedResourceRevision: 3, deliveryMode: 'direct' as const,
    }] } : {}),
    ...(signIn === 'Preset secret' ? { profileId: profile.id } : {}),
  };
  const donorEngine = useRole ? { roleId, ...signInSelection } : donorHasModel ? { modelSelection } : {};
  const startedEngine = (useRole && !providerConnectionId) || startedWithoutModel ? undefined
    : { modelSelection: { ...modelSelection, ref: { ...modelSelection.ref,
      providerConnectionId: sameSignIn ? providerConnectionId : null, modelId: 'model-to-remove' } } };
  const editorEngine = useRole ? { roleId } : clearModel || startedWithoutModel ? undefined
    : { modelSelection: { ...modelSelection, updatedAt: 2 } };
  const waitEngine = !useRole && donorHasModel && !providerConnectionId ? { execution: { modelSelection } } : undefined;
  // These cases exercise save without starting a Session or contacting a model Provider.
  const saveOnlyStep: Partial<WorkflowStep> = signIn === 'Preset secret' || providerConnectionId ? {
    onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 2 } },
  } : {};
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: retainedConversationDefaults(),
    roles: [{ roleId, name: 'Run reviewer', runsAs: { kind: 'session' },
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget),
        ...(providerConnectionId ? { modelId: modelSelection.ref.modelId, providerConnectionId } : {}) },
      instructions: roleInstructionsFromTextV1(roleInstruction) }],
    blocks: [
      step('wait', waitEngine),
      step('next', { ...saveOnlyStep, ...(signIn === 'Preset secret'
        ? { execution: { ...(sameSignIn ? signInSelection : {}), conversation: { kind: 'fresh' } } }
        : startedEngine ? { execution: startedEngine } : sameSignIn ? { execution: signInSelection } : {}) }),
      step('review', { ...saveOnlyStep, execution: signIn === 'Preset secret'
        ? { ...donorEngine, conversation: { kind: 'fresh' } } : donorEngine }),
    ],
  };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, runCrypto, accountId: starterAccountId,
    readLaunchProfile: async id => id === profile.id ? { ...profile, secretBindings: { TOKEN: 'review-secret' } } : null,
    authenticatedStarterV1: { requestRef: 'original-start', requester: { serverId: 'server-1', accountId: starterAccountId } } });
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...runCrypto,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: starterAccountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  if (accepted.kind !== 'available') throw new Error('Missing accepted snapshot');
  const review = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'review');
  if (!review) throw new Error('Missing the donor step’s admitted choices');
  if (useRole) expect(review.role?.roleId).toBe(roleId);
  if (signIn) expect(review.selection).toMatchObject(signInSelection);
  if (providerConnectionId) {
    expect(review.selection.modelSelection?.ref).toMatchObject({ providerConnectionId });
    const next = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'next');
    expect(next?.selection.modelSelection?.ref).toMatchObject({
      providerConnectionId: sameSignIn ? providerConnectionId : null,
    });
  }
  if (signIn === 'Preset secret') expect(review.admittedPresetSecretBindingsV1?.bindings)
    .toMatchObject({ TOKEN: { ref: 'review-secret' } });
  if (!useRole) {
    if (donorHasModel) expect(review.selection.modelSelection?.ref).toMatchObject({ modelId: 'held-model' });
    else expect(review.selection.modelSelection).toBeUndefined();
  }
  const choice = { ...readWorkflowRunEditedLeafV1(review), blockId: 'next' };
  const revised = { ...definition, blocks: [definition.blocks[0]!, { ...step('next', { ...saveOnlyStep, ...(signIn === 'Preset secret'
      ? { execution: { ...editorEngine, conversation: { kind: 'fresh' } } }
      : editorEngine ? { execution: editorEngine } : {}) }),
    ...(startedWithoutModel ? { document: { text: 'Changed instructions only', references: [], attachments: [] } } : {}) }, definition.blocks[2]!] };
  const settings = readWorkflowRunStepSettingsV1(revised.blocks[1]!);
  if (!settings) throw new Error('Missing step settings');
  const storage = createWorkflowRunStorageTestkit({
    runId, machineId, accountId: starterAccountId, origin: { kind: 'direct' }, state: 'claimed', keyCensus, acceptedEnvelope,
  });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'wait') {
      entered.resolve();
      await resume.promise;
    }
  } });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, encryption, accountId: starterAccountId, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; },
  });
  void running.catch(entered.reject);
  const submit = (requestId: string, leaf?: WorkflowRunEditedLeafV1) => {
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      ...runCrypto, randomBytes,
      binding: { v: 1, purpose: 'run_revision', accountId: starterAccountId, runId, recordId, revision: 1 },
      revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
        settings: [settings], materializedLeaves: leaf ? [leaf] : [] },
    }));
    return submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision: 1, contentEnvelope } });
  };
  try {
    await entered.promise;
    await expect(submit('engine-with-new-profile', { ...choice, selection: { ...choice.selection, profileId: 'foreign-profile' } }))
      .resolves.toEqual({ kind: 'needs_new_start' });
    if (signIn && !sameSignIn) {
      const checkpoint = storage.checkpointEnvelope();
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'needs_new_start' });
      expect(storage.checkpointEnvelope()).toBe(checkpoint);
    } else if (clearModel && donorHasModel) {
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'needs_new_start' });
      const refused = await storage.execute({ operation: 'run-revisions.read', runId, selector: {
        recordId: workflowRunRevisionRecordIdV1(runId, editorAccountId, 'held-engine'),
      } });
      expect((refused as { revisionRecord?: unknown }).revisionRecord).toBeNull();
    } else {
      await expect(submit('held-engine')).resolves.toEqual({ kind: 'accepted', revision: 1 });
      if (clearModel || providerConnectionId) {
        const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, 'held-engine');
        const record = await storage.execute({ operation: 'run-revisions.read', runId, selector: { recordId } });
        const stored = openWorkflowRunRevisionRecordV1({ ...runCrypto, accountId: starterAccountId, runId,
          selector: { recordId }, revisionRecord: (record as { revisionRecord?: unknown }).revisionRecord });
        expect(stored.kind === 'available' ? stored.content.materializedLeaves : undefined).toEqual([choice]);
      }
    }
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  const enqueuedTexts = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
  if (signIn === 'Preset secret' || providerConnectionId) {
    expect(enqueuedTexts).toEqual([expect.stringContaining('wait')]);
    return;
  }
  expect(enqueuedTexts).toHaveLength(3);
  expect(enqueuedTexts[0]).toContain('wait');
  expect(enqueuedTexts[2]).toContain('review');
  if (!startedWithoutModel) expect(enqueuedTexts[1]).toContain('next');
  if (useRole) {
    expect(sessionInput.enqueue.mock.calls[0]?.[0].text).not.toContain(roleInstruction);
    if (signIn && !sameSignIn) expect(sessionInput.enqueue.mock.calls[1]?.[0].text).not.toContain(roleInstruction);
    else expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain(roleInstruction);
    expect(sessionInput.enqueue.mock.calls[2]?.[0].text).toContain(roleInstruction);
  }
  if (startedWithoutModel) expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain('Changed instructions only');
});

it('refuses another Run editor’s save after the Run source authority is withdrawn', async () => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const editorAccountId = 'editing-member';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('wait'), step('next')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
    authorization: { ...authorization, principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'original-credential' } },
  });
  const checkAuthority = createWorkflowAcceptedAuthorizationCurrentness({ accountId,
    listAccountApiTokens: async () => ({ tokens: [] }),
    resolveCurrentPluginOccurrenceId: async () => null,
    isMediatedSourceCurrent: async () => false,
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    if (id === 'wait') {
      entered.resolve();
      await resume.promise;
    }
  } });
  let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
  const running = workflowDaemonProcess({ directory, storage, sessionInput, isAcceptedAuthorizationCurrent: checkAuthority })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
    acceptedEnvelope, registerRunRevisionSubmission: submit => { submitRevision = submit; },
  });
  void running.catch(entered.reject);
  try {
    await entered.promise;
    if (!submitRevision) throw new Error('Missing coordinator endpoint');
    const revised = { ...definition, blocks: [definition.blocks[0]!,
      step('next', { document: { text: 'Replacement instruction', references: [], attachments: [] } })] };
    const settings = readWorkflowRunStepSettingsV1(revised.blocks[1]!);
    if (!settings) throw new Error('Missing changed settings');
    const requestId = 'edit-after-withdrawal';
    const recordId = workflowRunRevisionRecordIdV1(runId, editorAccountId, requestId);
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      mode: 'plain', randomBytes,
      binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision: 1 },
      revision: { requestDigest: workflowRunUpdateRequestDigestV1({ expectedRevision: 0, definition: revised }),
        settings: [settings], materializedLeaves: [] },
    }));
    await expect(submitRevision({ runId, editedAtMs: 42, editorAccountId, requestId, revisionRecord: { id: recordId, revision: 1, contentEnvelope } }))
      .resolves.toEqual({ kind: 'run_access_denied', reason: 'credential_not_current' });
  } finally {
    resume.resolve();
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  }
  expect(sessionInput.enqueue.mock.calls[1]?.[0].text).toContain('next');
});

it.each(['an uninstalled Agent', 'a new Provider sign-in', 'a new saved secret'] as const)(
  'refuses a Workflow step save that needs %s', async requirement => {
    const runId = randomUUID();
    const directory = await projectDirectory();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' } });
    const newAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const installedAgent = buildBackendTargetKeyV2(agentTarget);
    const queued = step('next', { execution: { conversation: { kind: 'fresh' }, profileId: 'work' } });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('wait'), queued] };
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let editing = false;
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: async (operation, options) => {
        if (operation.operation !== 'run-revisions.submit') return await storage.execute(operation, options);
        if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
        return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
          runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
        }), editedAtMs: 42, editorAccountId: accountId });
      } },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => observeForRunStart({
        machineId, admitted: false, owner: async () => 'home_delegated',
        transport: { machineId, invoke: async () => { throw new Error('A refused save must finish without installing'); } },
        observe: async () => ({ readUnpreparedAgent: () => undefined, effects: {
          resolveTargetAvailability: async leaf => requirement === 'an uninstalled Agent' && leaf.selection.agentTarget
            && buildBackendTargetKeyV2(leaf.selection.agentTarget) === buildBackendTargetKeyV2(newAgent)
            ? { code: 'target_unavailable', reason: 'agent_not_installed', agentId: newAgent.identity.localId }
            : true,
          readLaunchProfile: async () => {
            const addsSecret = editing && requirement === 'a new saved secret';
            const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
              id: 'work', name: 'Work', createdAt: 1, updatedAt: 1,
              ...(addsSecret ? { envVarRequirements: [{ name: 'OPENAI_API_KEY', kind: 'secret', required: true }] } : {}),
            });
            return addsSecret ? { ...profile, secretBindings: { OPENAI_API_KEY: 'happier:shared-secret:v1:shared-1' } } : profile;
          },
        } }),
      }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    await owner.execute({ actionId: 'workflow.run.start', context,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition } }) });
    sessionReadiness.start = () => ({ type: 'success', sessionId: 'unchanged-next', sessionCreationOutcome: {
      disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
    } });
    const sessionInput = sessionInputBoundary({}, { onObserve: async label => {
      if (label === 'wait') {
        entered.resolve();
        await resume.promise;
      }
    } });
    const running = workflowDaemonProcess({ directory, storage, sessionInput })({
      runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: storage.acceptedEnvelope()!, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
    void running.catch(entered.reject);
    try {
      await entered.promise;
      editing = true;
      const engine = requirement === 'a new Provider sign-in'
        ? { modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: installedAgent,
          providerConnectionId: 'new-provider-connection', modelId: 'work-model' } } }
        : { agentTarget: newAgent };
      await expect(owner.execute({ actionId: 'workflow.run.update', context, input: { runId,
        requestId: 'change-engine', expectedRevision: 0, definition: { ...definition,
          blocks: [definition.blocks[0]!, { ...queued, execution: { ...queued.execution, ...engine } }],
        },
      } })).resolves.toEqual({ kind: 'needs_new_start' });
    } finally {
      resume.resolve();
      await running;
    }
  },
);

it.each(['plain', 'e2ee'] as const)('stores an unedited Workflow without revision fields (%s)', async mode => {
  const runId = randomUUID();
  const directory = await projectDirectory();
  const { encryption, prepare } = await createDirectRunKeyFixture(mode);
  const { runCrypto, keyCensus } = await prepare(runId, 17);
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
    blocks: [step('work')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, runCrypto });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const sessionInput = sessionInputBoundary({ work: { kind: 'final_text', text: 'Finished' } });
  await expect(workflowDaemonProcess({ directory, storage, encryption, sessionInput })({
    runId, attempt: 0, expectedRevision: storage.run().revision, accountCurrentness: encryption.witness, acceptedEnvelope,
  })).resolves.toMatchObject({ state: 'succeeded' });
  const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ ...runCrypto,
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(storage.checkpointEnvelope()!),
  });
  if (checkpoint.kind !== 'available') throw new Error('Missing Run checkpoint');
  expect.soft(checkpoint.content).not.toHaveProperty('definitionRevision');
  const work = rowFor(storage, 'work', runCrypto);
  if (!work) throw new Error('Missing completed step');
  expect(openRowProgress(storage, work, runCrypto)).not.toHaveProperty('definitionRevision');
});
