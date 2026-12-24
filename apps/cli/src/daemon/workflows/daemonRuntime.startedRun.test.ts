import { tmpdir } from 'node:os';
import fastify from 'fastify';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { freezeActionCompletionContractV1, getActionSpec, FeaturesResponseSchema, openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';

import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createProductionDaemonWorkflowRuntime } from './daemonRuntime';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit,
  type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';

afterAll(async () => { await pluginReloadController.shutdown(); });

const accountId = 'started-run-owner', machineId = 'started-run-computer', serverId = 'srv_started_run', home = 'http://started-run.test';
const parentId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c', childId = '289bb9f0-a117-48cb-a8d9-c07c67c6fffa';
const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c', reviewId = '33333333-3333-4333-8333-333333333333';
const project = { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() };
const secret = new Uint8Array(32).fill(7);
const randomBytes = (length: number) => new Uint8Array(length).fill(5);

/** Home stores opaque bytes and knows the Account's public key; each content and key codec stays real. */
async function startedRunFixture(started: 'by this Account' | 'replaced by Home' | "by a guest's plain Account") {
  const plain = started === "by a guest's plain Account";
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint);
  const encryption = plain ? { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }
    : { kind: 'available' as const, witness: { mode: 'e2ee' as const, version: 1, contentKeyFingerprint }, material };
  const createKey = async (runId: string, madeByHome: boolean) => {
    const census = encryption.witness.mode === 'plain' ? createPlainWorkflowRunKeyCensusFixture({ runId, accountId })
      : await createEncryptedWorkflowRunKeyCensusFixture({ runId, accountId, witness: encryption.witness, recoverySecret: secret, randomBytes });
    const recipient = census.ownerWriteRecipient?.kind === 'other' ? census.ownerWriteRecipient : undefined;
    const key = await prepareWorkflowRunDataKeyV1(madeByHome && recipient ? { accountId, randomBytes, targetAccountRecipient: {
      recipientAccountId: accountId, publicKey: new Uint8Array(Buffer.from(recipient.publicKey, 'base64')), bindingFingerprint: recipient.bindingFingerprint,
    } } : { accountId, encryption, census, randomBytes });
    const envelope = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    return { mode: key.runCrypto.mode === 'plain' ? key.runCrypto : { ...key.runCrypto, randomBytes },
      census: { ...census, dataEncryptionKey: envelope, callerDataEncryptionKey: envelope } };
  };
  const createRun = async (runId: string, madeByHome: boolean, definition: WorkflowDefinitionV1, leaves: readonly unknown[]) => {
    const key = await createKey(runId, madeByHome);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.mode,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: leaves,
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project }, origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }) }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ ...key.mode,
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus: key.census });
    return { ...key, storage, acceptedEnvelope, checkpointEnvelope };
  };
  const wait = { kind: 'wait' as const, id: 'next', document: { text: 'Continue', references: [], attachments: [] } };
  const child = await createRun(childId, started === 'replaced by Home', { version: 1, inputs: [], defaults: {}, blocks: [wait] }, []);
  await child.storage.execute({ operation: 'transition', runId: childId, expectedRevision: child.storage.run().revision, state: 'succeeded',
    checkpointEnvelope: child.checkpointEnvelope, custodyState: 'settled', resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      ...child.mode, binding: { v: 1, purpose: 'final_result', accountId, runId: childId },
      finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'json', value: { fix: 'this finding' } },
        producerInvocation: { recordId: 'finding' } } })) });

  const declaration = getActionSpec('review.start').completion!;
  const completion = freezeActionCompletionContractV1(declaration);
  const parent = await createRun(parentId, false, { version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'action', id: 'review', actionId: 'review.start', input: {} }, wait] }, [
    { sourceKey: '$root', blockId: 'review', kind: 'action', actionId: 'review.start', selection: {}, executionTarget: { kind: 'session' },
      authoredWorkspace: { kind: 'inherit' }, actionInput: {}, actionContract: { inputSchema: {}, outputSchema: completion.terminalOutputSchema, completion } },
    { sourceKey: '$root', blockId: 'next', kind: 'wait', selection: {}, executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' } }]);
  const launched = prepareActionCompletionV1(declaration, { ok: true, result: { run: { ...child.storage.run(), state: 'running' }, admission: 'created' } });
  if (launched.kind !== 'awaiting') throw new Error('Review did not keep the Run it started');
  const { checkpointEnvelope } = parent;
  const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...parent.mode,
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId: parentId, recordId: root ? rootId : reviewId,
      sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action', attempt: '0',
      invocationPath: { blockId: root ? '$root' : 'review', scope: [] }, logicalInvocationRecordId: root ? rootId : reviewId,
      ...(root ? {} : { workspace: { descriptor: project }, execution: { kind: 'action' as const, actionId: 'review.start', actionRequestId: `${parentId}/${reviewId}/0`,
        localInputId: 'review-input', input: {}, ...launched.state } }) } }));
  await parent.storage.execute({ operation: 'initialize', runId: parentId, expectedRevision: 0, checkpointEnvelope, rootLifecycle: 'running',
    rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
  await parent.storage.execute({ operation: 'invocations.admit', runId: parentId, expectedRevision: parent.storage.run().revision, checkpointEnvelope,
    invocations: [{ id: reviewId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'running', contentEnvelope: seal(false) }] });

  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId, serverId, encryptionMode: encryption.witness.mode,
    ...(plain ? {} : { contentKeyFingerprint, settingsContent: { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material: { type: 'legacy', secret }, payload: {}, randomBytes }) } }) });
  app.post('/v3/automations/runs/workflow-storage', async request => {
    const operation = request.body as WorkflowRunStorageTestkitOperation;
    if (operation.operation === 'recovery.list') return { candidates: [{ run: parent.storage.run(), parentAttempt: 0 }] };
    return await (operation.runId === childId ? child : parent).storage.execute(operation);
  });
  await app.ready();
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
  const releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({ ...features,
    features: { ...features.features, automations: { enabled: true }, workflows: { enabled: true } } })));
  onTestFinished(async () => {
    fetch.mockRestore(); restoreHttp(); releaseHome(); await app.close();
    resetInMemoryAccountSettingsContextForTests(); resetActiveAccountSettingsSnapshotForTests();
  });
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: plain ? null : { type: 'legacy' as const, secret }, credentialProvenance: 'stored_session' as const };
  const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId });
  const unavailable = async (): Promise<never> => { throw new Error('Observing a started Run dispatches nothing'); };
  const transport = { machineAdmissionTransport: unavailable, machineActionDirectTargetTransport: { machineId, invoke: unavailable } };
  const outcome = () => {
    const review = parent.storage.rowById(reviewId)!;
    const opened = openWorkflowProgressStoredEnvelopeV1({ ...parent.mode, binding: { v: 1, purpose: 'invocation_progress', accountId, runId: parentId,
      recordId: reviewId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
      envelope: parseWorkflowStoredContentEnvelopeV1(review.contentEnvelope) });
    if (opened.kind !== 'available') throw new Error('Missing Review progress');
    return { review: review.index.lifecycle, result: opened.content.result,
      nextStep: parent.storage.rows().some(row => row.index.memberOrdinal === '1') };
  };
  return { outcome,
    wait: async () => await runWithServerHttpBaseUrl(home, async () => {
      const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home,
        isCurrent: async () => true, ...(plain ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner', machineId,
          installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const } } : {}) });
      return await runtime.createCoordinatorForMachine({ machineId, serverIdentityId: serverId, savedSecretOperationContext, ...transport })({
        runId: parentId, attempt: 0, expectedRevision: parent.storage.run().revision, acceptedEnvelope: parent.acceptedEnvelope,
        accountCurrentness: encryption.witness, signal: new AbortController().signal });
    }),
    recover: async () => await runWithServerHttpBaseUrl(home, async () => {
      const controller = new AbortController();
      try { await runtime.createRecoveryForMachine({ machineId, serverIdentityId: serverId, ...transport })('startup', controller.signal); }
      finally { controller.abort(); }
    }),
  };
}

it.each(['by this Account', "by a guest's plain Account"] as const)('continues a Workflow with the result of a Run started %s', async started => {
  const waited = await startedRunFixture(started);
  const settled = await waited.wait();
  expect({ settled, ...waited.outcome() }).toMatchObject({ settled: { state: 'waiting_for_review' },
    review: 'completed', result: { fix: 'this finding' }, nextStep: true });
  const recovered = await startedRunFixture(started);
  await recovered.recover();
  expect(recovered.outcome()).toMatchObject({ review: 'completed', result: { fix: 'this finding' } });
});

it.each([
  ['the running step', 'wait', 'outcome_uncertain'],
  ['recovery', 'recover', 'running'],
] as const)('%s takes no result from a started Run that Home replaced', async (_reader, read, review) => {
  const fixture = await startedRunFixture('replaced by Home');
  await fixture[read]();
  expect(fixture.outcome()).toEqual({ review, result: undefined, nextStep: false });
});
