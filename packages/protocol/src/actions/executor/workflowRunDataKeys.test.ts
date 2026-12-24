import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../../account/encryptionKeyFingerprintV1.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2 } from '../../crypto/keyDerivation.js';
import { projectVerifiedOtherResourceRecipientV1 } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { withWorkflowRunOwnerKeyOpenerV1 } from '../../workflows/workflowRunDataKeyV1.js';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';

const runId = '11111111-1111-4111-8111-111111111111';
const definition = { version: 1 as const, defaults: {
  agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } },
}, blocks: ['work'] };

const homeId = 'srv_00000000-0000-4000-8000-000000000001';

async function recipient(accountId: string) {
  const recoverySecret = randomBytes(32);
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) } });
  const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId, recoverySecret, randomBytes });
  const { publicKey, bindingFingerprint } = projectVerifiedOtherResourceRecipientV1(enrollment.binding);
  const witness = { mode: 'e2ee' as const, version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
  return { material, writeRecipient: { kind: 'other' as const, publicKey: encodeBase64(publicKey), bindingFingerprint },
    openRunKey: (envelope: string) => withWorkflowRunOwnerKeyOpenerV1({ kind: 'available', witness, material },
      open => open(decodeBase64(envelope), material)),
    census: { recipientAccountId: accountId, contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
      signedXWingRecipient: enrollment, recipientEd25519Pk: enrollment.binding.ed25519Pk, contentPublicKeyFingerprint: bindingFingerprint,
      encryptedDataKey: null, recipientContentPublicKeyFingerprint: null } };
}

describe('Workflow per-run key admission', () => {
  it('keeps plain admission keyless without a separate census request', async () => {
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const actionOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'owner',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async (operation) => {
        // Plain Start reads the ordinary exact-Run endpoint, whose absence is
        // a typed refusal rather than the E2EE admission-census response.
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation === 'admit') {
          admitted = operation;
          return { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'owner', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0,
            attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
            machineId: 'machine', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
            availability: { pause: true, resumeBoundary: false,
               restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } };
        }
        throw new Error('Plain admission must not discover encryption recipients');
      } },
      definitions: { get: async () => { throw new Error('inline source'); } }, normalizeAbsolutePath: (path) => path,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine',
        directory: '/repo', checkoutRootPath: '/repo' } } }),
      randomBytes: () => { throw new Error('Plain admission must not generate encryption keys'); },
    });
    await actionOwner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition } },
      context: { callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine',
        project: { machineId: 'machine', directory: '/repo' } } } });
    expect(admitted?.recipientKeyEnvelopes ?? []).toEqual([]);
    expect(JSON.parse(String(admitted?.acceptedEnvelope)).t).toBe('plain');
  });

  it('admits a sessionless UI Wait with one transferable key and exposes its held detail and public invocation page', async () => {
    const owner = await recipient('owner');
    const viewer = await recipient('viewer');
    const waitDefinition = { ...definition, blocks: [{ kind: 'wait' as const, id: 'wait-1',
      document: { text: 'Approve the value', references: [], attachments: [] }, result: { kind: 'text' as const } }] };
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const run = { sourceArtifactId: 'def-1', visibleTeamId: 'team-a', id: runId, ownerAccountId: 'owner',
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      origin: { kind: 'direct' }, state: 'queued', revision: 0, machineId: 'machine',
      workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false,
         restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const actionOwner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'owner',
      resolveSubjectServerId: async () => homeId,
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'e2ee', version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(owner.material.contentPublicKeyFingerprint) }, material: owner.material }),
      storage: { execute: async (operation) => {
        if (operation.operation === 'get') return { run: null, keyCensus: { runId, ownerAccountId: 'owner', access: 'owner',
          ownerAccountCurrentness: { mode: 'e2ee', version: 1,
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(owner.material.contentPublicKeyFingerprint) },
          encryptionMode: 'e2ee', visibleTeamId: 'team-a', dataEncryptionKey: null, callerDataEncryptionKey: null,
          ownerWriteRecipient: owner.writeRecipient,
          recipients: [owner.census, viewer.census] } };
        if (operation.operation === 'admit') { admitted = operation; return { kind: 'created', run }; }
        throw new Error(`Unexpected operation ${String(operation.operation)}`);
      } },
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
        definition: waitDefinition, metadata: { title: 'Work' } }) },
      normalizeAbsolutePath: (path) => path,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine',
        directory: '/repo', checkoutRootPath: '/repo' } } }), randomBytes,
    });
    await actionOwner.execute({ actionId: 'workflow.run.start', input: { runId,
      source: { kind: 'inline', definition: waitDefinition, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine',
        project: { machineId: 'machine', directory: '/repo' } } } });
    expect(admitted?.recipientKeyEnvelopes).toEqual(expect.arrayContaining([
      expect.objectContaining({ recipientAccountId: 'owner' }), expect.objectContaining({ recipientAccountId: 'viewer' }),
    ]));
    const envelopes = admitted?.recipientKeyEnvelopes as Array<{ recipientAccountId: string; encryptedDataKey: string }>;
    const envelopeFor = (accountId: string) => envelopes.find((entry) => entry.recipientAccountId === accountId)!.encryptedDataKey;
    const key = await owner.openRunKey(envelopeFor('owner'));
    expect(key).toHaveLength(32);
    expect(await viewer.openRunKey(envelopeFor('viewer'))).toEqual(key);
    if (!key) throw new Error('admitted_run_key_unavailable');
    const rootId = '22222222-2222-4222-8222-222222222222';
    const heldId = '33333333-3333-4333-8333-333333333333';
    const rootIndex = { id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0',
      attempt: '0', contentRevision: '8', lifecycle: 'running', createdAt: run.createdAt, updatedAt: run.updatedAt };
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'e2ee', runDataKey: key, randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: rootId, stepProgress: { completed: 0, total: 1 } },
    }));
    const index = { id: heldId, runId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
      attempt: '0', contentRevision: '4', lifecycle: 'waiting_for_review', createdAt: run.createdAt, updatedAt: run.updatedAt };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'e2ee', runDataKey: key, randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId, recordId: heldId,
        sequence: index.sequence, parentRecordId: rootId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', invocationPath: { blockId: 'wait-1', scope: [] },
        attempt: '0', logicalInvocationRecordId: heldId },
    }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'e2ee', runDataKey: key, randomBytes, binding: { v: 1, purpose: 'checkpoint', accountId: 'owner', runId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    const ownerEnvelope = envelopes.find(entry => entry.recipientAccountId === 'owner')!.encryptedDataKey;
    const viewerEnvelope = envelopes.find(entry => entry.recipientAccountId === 'viewer')!.encryptedDataKey;
    const census = { runId, ownerAccountId: 'owner', access: 'view', encryptionMode: 'e2ee', visibleTeamId: 'team-a',
      ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(owner.material.contentPublicKeyFingerprint) },
      dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: viewerEnvelope,
      recipients: [owner.census, viewer.census].map(item => ({ ...item,
        encryptedDataKey: item.recipientAccountId === 'owner' ? ownerEnvelope : viewerEnvelope,
        recipientContentPublicKeyFingerprint: item.contentPublicKeyFingerprint })) };
    const recoveryReads: unknown[] = [];
    const readAs = (plain: boolean, recoverable = false) => createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'viewer',
      resolveEncryption: async () => plain
        ? { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }
        : { kind: 'available', witness: { mode: 'e2ee', version: 1,
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(viewer.material.contentPublicKeyFingerprint) }, material: viewer.material },
      storage: { execute: async operation => {
        if (operation.operation === 'get') return { run: { ...run, state: recoverable ? 'interrupted' : 'waiting_for_review', revision: 6 }, acceptedEnvelope: admitted?.acceptedEnvelope,
          checkpointEnvelope, resultEnvelope: null, keyCensus: census, rootProgress: { index: rootIndex, contentEnvelope: rootEnvelope } };
        if (operation.operation === 'run-key.census') return census;
        if (recoverable) {
          const failed = { ...index, lifecycle: 'failed' };
          if (operation.operation === 'invocations.get' && operation.invocationId === heldId) {
            recoveryReads.push('exact');
            return { invocation: { index: failed, contentEnvelope, parentRevision: 6 }, keyCensus: census };
          }
          if (operation.operation === 'invocations.list' && operation.progressEnvelopes) {
            recoveryReads.push({ parentRecordId: operation.parentRecordId, memberOrdinal: operation.memberOrdinal });
            return { invocations: [rootIndex, failed], parentRevision: 6, keyCensus: census,
              progressEnvelopesByInvocationId: { [rootId]: rootEnvelope, [heldId]: contentEnvelope } };
          }
          throw new Error('Unexpected encrypted recovery history read');
        }
        // Mirror the server's opaque storage shape, including its private key census.
        if (operation.operation === 'invocations.list') return { invocations: operation.cursor ? [] : [index], parentRevision: 6, keyCensus: census,
          ...(operation.parentRecordId && !operation.cursor ? { nextCursor: 'next-page' } : {}),
          ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId: { [heldId]: contentEnvelope } } : {}) };
        if (operation.operation === 'invocations.get') return { invocation: { index, contentEnvelope, parentRevision: 6 }, keyCensus: census };
        throw new Error(`Unexpected reader operation ${String(operation.operation)}`);
      } },
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: false }),
      definitions: { get: async () => { throw new Error('reader does not rematerialize'); } },
      normalizeAbsolutePath: path => path, randomBytes,
    });
    const request = { actionId: 'workflow.run.get' as const, input: { runId }, context: { callerPermissionMode: 'default' as const } };
    const opened = await readAs(false).execute(request);
    expect(opened).toMatchObject({ definition: { blocks: [{ kind: 'wait' }] }, acceptedContext: { source: { kind: 'inline' },
      origin: { kind: 'direct' } }, checkpoint: { rootRecordId: rootId, nextSequence: '2' },
      run: { stepProgress: { completed: 0, total: 1 }, stepProgressCurrentness: { recordId: rootId, attempt: '0', contentRevision: '8' } } });
    expect(opened).not.toHaveProperty('acceptedContext.origin.originSessionId');
    expect(await readAs(false).execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: heldId }, context: {} }))
      .toMatchObject({ invocation: { index: { id: heldId, contentRevision: '4', lifecycle: 'waiting_for_review' },
        parentRevision: 6, progress: { blockKind: 'wait', invocationPath: { blockId: 'wait-1' } } } });
    expect(await readAs(false).execute({ actionId: 'workflow.run.invocations.list', input: { runId }, context: {} }))
      .toEqual({ invocations: [index], parentRevision: 6 });
    expect(await readAs(false).execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {} }))
      .toMatchObject({ invocations: [index], parentRevision: 6, invocationDetails: [{ index,
        parentRevision: 6, progress: { blockKind: 'wait', invocationPath: { blockId: 'wait-1' } } }] });
    await expect(readAs(true).execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {} }))
      .rejects.toMatchObject({ code: 'encryption_setup_required' });
    expect(await readAs(false).execute({ actionId: 'workflow.run.invocations.list', input: { runId, parentRecordId: rootId, limit: 1 }, context: {} }))
      .toEqual({ invocations: [index], parentRevision: 6, nextCursor: 'next-page' });
    expect(await readAs(false).execute({ actionId: 'workflow.run.invocations.list', input: { runId, parentRecordId: rootId, cursor: 'next-page' }, context: {} }))
      .toEqual({ invocations: [], parentRevision: 6 });
    await expect(readAs(true).execute(request)).rejects.toMatchObject({ code: 'encryption_setup_required' });

    const recovery = { actionId: 'workflow.run.invocations.get', input: { runId, invocationId: heldId }, context: {} } as const;
    await expect(readAs(false, true).execute(recovery)).resolves.toMatchObject({ invocation: {
      progress: { blockKind: 'wait' }, recoveryAvailability: { retry: { kind: 'available', causalInvocationIds: [heldId] } },
    } });
    // Each page names one place in the step's own line; an unfiltered read would open the whole Run's history.
    expect(recoveryReads).toEqual(['exact', { parentRecordId: null, memberOrdinal: '0' }, { parentRecordId: rootId, memberOrdinal: '0' }]);

    const neighborId = '44444444-4444-4444-8444-444444444444';
    const newRecipient = await recipient('new-recipient');
    for (const refusal of [
      { status: 503, error: 'database_transaction_timeout', reason: 'storage_unavailable' },
      { status: 403, error: 'run_access_denied', reason: 'run_access_denied' },
    ]) {
      let commitAttempted = false;
      const maintenanceReader = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => 'viewer',
        resolveSubjectServerId: async () => homeId,
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'e2ee', version: 1,
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(viewer.material.contentPublicKeyFingerprint) },
          material: viewer.material }),
        // Opaque Run storage is the remote transport boundary. Real recipient
        // encryption and the partial-row projection remain beneath this fixture.
        storage: { execute: async operation => {
          if (operation.operation === 'list') return { runs: [run, { ...run, id: neighborId }],
            acceptedEnvelopesByRunId: { [runId]: admitted?.acceptedEnvelope }, keyCensusByRunId: {
              [runId]: { ...census, recipients: [...census.recipients, newRecipient.census] },
              [neighborId]: { ...census, runId: neighborId },
            } };
          if (operation.operation === 'run-key.commit') {
            commitAttempted = true;
            throw Object.assign(new Error('maintenance refused'), { response: { status: refusal.status, data: { error: refusal.error } } });
          }
          throw new Error(`Unexpected maintenance operation ${operation.operation}`);
        } },
        definitions: { get: async () => { throw new Error('list does not rematerialize'); } },
        normalizeAbsolutePath: path => path, randomBytes,
      });
      const listed = await maintenanceReader.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
      expect(commitAttempted).toBe(true);
      expect(listed).toMatchObject({ runs: [{ id: runId }, { id: neighborId }], metadataByRunId: {
        [runId]: { kind: 'unavailable', reason: refusal.reason },
      } });
      // A pending neighbor with no private snapshot remains a useful public row;
      // one failed maintenance write must not turn the whole list into a refusal.
      expect(listed).not.toHaveProperty(`metadataByRunId.${neighborId}`);
    }
  });
});
