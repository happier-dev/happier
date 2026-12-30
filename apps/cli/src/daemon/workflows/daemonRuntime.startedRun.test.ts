import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';

import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createNotificationAccountSnapshotFixture } from '@/testkit/notificationAccountSnapshot';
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
async function startedRunFixture(started: 'by this Account' | 'replaced by Home' | "by a guest's plain Account",
  ends: 'at a wait' | 'when the review is done' | 'at a review of the result' = 'at a wait',
  childProject: typeof project = project) {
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
  const createRun = async (runId: string, madeByHome: boolean, definition: WorkflowDefinitionV1, leaves: readonly unknown[],
    place: typeof childProject = project) => {
    const key = await createKey(runId, madeByHome);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.mode,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: leaves,
        source: { kind: 'inline' }, inputs: {}, machineId: place.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: place }, origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }) }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ ...key.mode,
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId: place.machineId, origin: { kind: 'direct' }, acceptedEnvelope, keyCensus: key.census });
    return { ...key, storage, acceptedEnvelope, checkpointEnvelope };
  };
  const wait = { kind: 'wait' as const, id: 'next', document: { text: 'Continue', references: [], attachments: [] } };
  const child = await createRun(childId, started === 'replaced by Home', { version: 1, inputs: [], defaults: {}, blocks: [wait] }, [], childProject);
  await child.storage.execute({ operation: 'transition', runId: childId, expectedRevision: child.storage.run().revision, state: 'succeeded',
    checkpointEnvelope: child.checkpointEnvelope, custodyState: 'settled', resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      ...child.mode, binding: { v: 1, purpose: 'final_result', accountId, runId: childId },
      finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'json', value: { fix: 'this finding' } },
        producerInvocation: { recordId: 'finding' } } })) });

  const declaration = getActionSpec('review.start').completion!;
  const completion = freezeActionCompletionContractV1(declaration);
  const parent = await createRun(parentId, false, { version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'action', id: 'review', actionId: 'review.start', input: {}, ...(ends === 'at a review of the result' ? { pauseForReview: true } : {}) },
    ...(ends === 'at a wait' ? [wait] : [])] }, [
    { sourceKey: '$root', blockId: 'review', kind: 'action', actionId: 'review.start', selection: {}, executionTarget: { kind: 'session' },
      authoredWorkspace: { kind: 'inherit' }, actionInput: {}, actionContract: { inputSchema: {}, outputSchema: completion.terminalOutputSchema, completion } },
    ...(ends === 'at a wait' ? [{ sourceKey: '$root', blockId: 'next', kind: 'wait', selection: {}, executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' } }] : [])]);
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
  app.get(resolveSessionFollowActionRequest('follow.get', { receiver: { kind: 'account' }, source: { kind: 'workflow_run', runId: parentId } }).path.split('?')[0]!,
    async () => ({ follow: null }));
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
  const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId,
    ...(started === 'by this Account' ? { machineOwnRuntime: true } : {}) });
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
  type Guest = Readonly<{ channels: readonly unknown[]; settingsWithheld?: true; released?: true }>;
  const createContext = async (guest?: Guest) => {
      const snapshot = guest ? createNotificationAccountSnapshotFixture({ scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), channels: guest.channels })
        : await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
      return createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home,
        ...(guest?.released ? { loadSettingsSnapshot: async () => snapshot } : {}),
        ...(guest?.settingsWithheld ? { settingsWithheld: true } : {}), isCurrent: async () => true, ...(plain ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: 'computer-owner',
          role: 'use' as const } } : {}) });
  };
  return { outcome,
    wait: async (guest?: Guest) => await runWithServerHttpBaseUrl(home, async () => {
      const savedSecretOperationContext = await createContext(guest);
      return await runtime.createCoordinatorForMachine({ machineId, serverIdentityId: serverId, savedSecretOperationContext, ...transport })({
        runId: parentId, attempt: 0, expectedRevision: parent.storage.run().revision, acceptedEnvelope: parent.acceptedEnvelope,
        accountCurrentness: encryption.witness, signal: new AbortController().signal });
    }),
    recover: async (guest?: Guest) => await runWithServerHttpBaseUrl(home, async () => {
      const controller = new AbortController();
      try {
        const context = guest && await createContext(guest);
        let settingsSnapshotsRead = 0;
        const recover = runtime.createRecoveryForMachine({ machineId, serverIdentityId: serverId, ...transport,
          ...(context ? { savedSecretOperationContext: { ...context, readSnapshot: () => {
            settingsSnapshotsRead++;
            return context.readSnapshot();
          } } } : {}) });
        const settingsSnapshotsReadAtCreation = settingsSnapshotsRead;
        if (guest?.released) context?.withdrawCatalog();
        await recover('startup', controller.signal);
        return settingsSnapshotsReadAtCreation;
      }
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

it('recovers the Machine Account’s started Run without taking an unused requester settings snapshot', async () => {
  const recovered = await startedRunFixture('by this Account');
  expect(await recovered.recover({ channels: [] })).toBe(0);
  expect(recovered.outcome()).toMatchObject({ review: 'completed', result: { fix: 'this finding' } });
});

// A Review of a named Session works in that Session's folder, on its computer.
it.each([['in another folder', { machineId, directory: '/another/folder', checkoutRootPath: '/another/folder' }], ['on another computer', { machineId: 'another-computer', directory: '/another/folder', checkoutRootPath: '/another/folder' }]] as const)(
  'continues a Workflow with the result of a Run it started %s', async (_place, childProject) => {
    const waited = await startedRunFixture('by this Account', 'at a wait', childProject);
    const settled = await waited.wait();
    expect({ settled, ...waited.outcome() }).toMatchObject({ settled: { state: 'waiting_for_review' },
      review: 'completed', result: { fix: 'this finding' }, nextStep: true });
  });

it.each([
  ['the running step', 'wait', 'outcome_uncertain'],
  ['recovery', 'recover', 'running'],
] as const)('%s takes no result from a started Run that Home replaced', async (_reader, read, review) => {
  const fixture = await startedRunFixture('replaced by Home');
  await fixture[read]();
  expect(fixture.outcome()).toEqual({ review, result: undefined, nextStep: false });
});

it.each([
  ['Workflow completed', 'wait', 'when the review is done', 'completed'],
  ['Review needed', 'wait', 'at a review of the result', 'review_required'],
  ['Review needed after a restart', 'recover', 'at a review of the result', 'review_required'],
] as const)("sends a guest's %s to the guest, never to the computer's owner", async (_notice, read, ends, updateKind) => {
  const received: { to: string | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += String(chunk); }).on('end', () => { received.push({ to: request.url, body }); response.end(); });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  const channel = (id: string) => ({ v: 1, id, kind: 'webhook', enabled: true, topics: {}, signingSecretRef: null,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${id}` });
  const run = async (guest?: Readonly<{ channels: readonly unknown[]; settingsWithheld?: true }>,
    started: 'by this Account' | "by a guest's plain Account" = "by a guest's plain Account") => {
    received.length = 0;
    const fixture = await startedRunFixture(started, ends);
    setActiveAccountSettingsSnapshot(createNotificationAccountSnapshotFixture({ channels: [channel('owner')] }));
    await fixture[read](guest);
    expect(fixture.outcome().review).toBe(ends === 'when the review is done' ? 'completed' : 'waiting_for_review');
    return received;
  };
  const sent = await run({ channels: [channel('guest')] });
  expect(sent.map(({ to }) => to)).toEqual(['/guest']);
  expect(sent[0]!.body).toContain(updateKind);
  if (updateKind === 'review_required') {
    expect(JSON.parse(sent[0]!.body)).toMatchObject({
      workflowRun: { runId: parentId, review: { invocationId: reviewId, attempt: '0' } },
    });
  }
  // This computer can't read an encrypted guest's Settings: nobody else gets the notice instead.
  expect(await run({ channels: [channel('guest')], settingsWithheld: true })).toEqual([]);
  if (read === 'recover') expect(await run()).toEqual([]);
  // The computer's own Runs keep following its own current Settings.
  if (read === 'wait') expect((await run({ channels: [] }, 'by this Account')).map(({ to }) => to)).toEqual(['/owner']);
});

it.each([
  ['with their Settings', { channels: [] }],
  ['without their Settings', undefined],
  // What it started can end after the computer gave the guest's access for this recovery back.
  ['after their access was given back', { channels: [], released: true as const }],
])("recovers a guest's Run %s and leaves the computer's own active Settings alone", async (_name, guest) => {
  const fixture = await startedRunFixture("by a guest's plain Account");
  const own = createNotificationAccountSnapshotFixture();
  setActiveAccountSettingsSnapshot(own);
  await fixture.recover(guest);
  expect(fixture.outcome()).toMatchObject({ review: 'completed', result: { fix: 'this finding' } });
  expect(getActiveAccountSettingsSnapshot()?.scopeKey).toBe(own.scopeKey);
});
