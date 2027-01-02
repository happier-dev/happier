import { describe, expect, it } from 'vitest';
import { AccountEncryptionMigrateAutomationsDirectiveSchema } from './encryptionMigrate.js';
import { randomBytes } from 'node:crypto';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from '../automations/automationStoredContentEnvelopeV1.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2 } from '../crypto/keyDerivation.js';
import { projectVerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../crypto/accountScopedCipher.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from './encryptionKeyFingerprintV1.js';
import { convertWorkflowRunAccountEncryptionV1 } from '../workflows/workflowRunAccountEncryptionV1.js';
import { resolveWorkflowRunDataKeyV1 } from '../workflows/workflowRunDataKeyV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1,
  openWorkflowRunDisplaySummaryStoredEnvelopeV1, projectWorkflowRunDisplaySummaryV1,
  openWorkflowProgressStoredEnvelopeV1, openWorkflowFinalResultStoredEnvelopeV1,
  openWorkflowRunRevisionStoredEnvelopeV1, sealWorkflowRunRevisionStoredEnvelopeV1,
  sealWorkflowResultRecipientStoredEnvelopeV1, openWorkflowResultRecipientStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../workflows/workflowStoredContentV1.js';
import type { AccountEncryptionMigrateAutomationsInventoryResponse } from './encryptionMigrate.js';

describe('active Account transition Workflow participant', () => {
  it('carries one current-run key transition with exact invocation currentness', () => {
    const workflow = {
      sourceAcceptedSnapshotEnvelope: 'source-snapshot', acceptedSnapshotEnvelope: 'target-snapshot', displaySummaryEnvelope: 'target-display',
      sourceCheckpointEnvelope: null, checkpointEnvelope: null, expectedDataEncryptionKey: null,
      recipientKeyEnvelopes: [], invocations: [{ id: '22222222-2222-4222-8222-222222222222',
        expectedContentRevision: '3', sourceContentEnvelope: 'source-row', contentEnvelope: 'target-row' }],
    };
    const request = { action: 'migrate', templates: [], runs: [{ runId: '11111111-1111-4111-8111-111111111111',
      expectedRunRevision: 4, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
      executionInputEnvelope: null, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
      workflow }] };
    expect(AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse(request).success).toBe(true);
    const { displaySummaryEnvelope: _display, ...withoutDisplay } = workflow;
    const rejected = AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({
      ...request, runs: [{ ...request.runs[0], workflow: withoutDisplay }],
    });
    expect(rejected.error?.issues).toMatchObject([{ path: ['runs', 0, 'workflow', 'displaySummaryEnvelope'] }]);
    expect(AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({ ...request, runs: [{ ...request.runs[0],
      workflow: { ...workflow, runDataKey: new Uint8Array(32) } }] }).success).toBe(false);
    expect(AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({ ...request, runs: [{ ...request.runs[0],
      workflow: { ...workflow, invocations: [{ ...workflow.invocations[0], expectedContentRevision: undefined }] } }] }).success).toBe(false);
  });

  it('limits an ordinary Automation result but not a stored Workflow result', () => {
    const large = 'x'.repeat(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES + 1);
    const run = { runId: 'run', expectedRunRevision: 1, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
      executionInputEnvelope: null, resultEnvelope: large, replyContextEnvelope: null, failureDetailEnvelope: null };
    const workflow = { sourceAcceptedSnapshotEnvelope: large, acceptedSnapshotEnvelope: large, displaySummaryEnvelope: large, sourceCheckpointEnvelope: large,
      checkpointEnvelope: large, expectedDataEncryptionKey: null, recipientKeyEnvelopes: [], invocations: [] };
    const parse = (row: object) => AccountEncryptionMigrateAutomationsDirectiveSchema.safeParse({ action: 'migrate', templates: [], runs: [row] });
    expect(parse({ ...run, workflow }).success).toBe(true);
    expect(parse(run).error?.issues).toMatchObject([{ code: 'too_big', path: ['runs', 0, 'resultEnvelope'] }]);
  });

  it.each(['inline', 'saved Suite'] as const)('reseals %s content and the result recipient with one transferable Run key', async kind => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const id = '22222222-2222-4222-8222-222222222222';
    const accountId = 'owner';
    const binding = { v: 1 as const, accountId, runId };
    const recipientBinding = { ...binding, purpose: 'result_recipient' as const };
    const recipientSessionId = 'successor';
    const resultRecipientEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
      mode: 'plain', binding: recipientBinding, recipientSessionId,
    }));
    const work = { version: 1, defaults: { agentTarget: { kind: 'agent',
      identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: ['Work'] };
    const ref = 'repo:.happier/workflows/probe.yaml';
    const location = { branch: 'private-member-branch', checkout: { projectKey: 'project',
      workspace: { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/private/member-folder' } } };
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition: kind === 'inline' ? work : { version: 1, purpose: 'suite',
        blocks: [{ kind: 'workflow', id: 'probe', workflowRef: ref, input: {} }] },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async () => ({ definition: { ...work, purpose: 'test' }, sourceKey: ref, acceptedSource: location }) },
      context: { source: kind === 'inline' ? { kind: 'inline' } : { kind: 'saved',
        definitionId: '44444444-4444-4444-8444-444444444444', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
        inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' } } },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    if (kind === 'saved Suite') {
      expect(materialized.snapshot).toMatchObject({ frozenRepositoryTestSources: { [ref]: location } });
    }
    const plain = { kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } };
    const index = { id, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '3',
      lifecycle: 'completed' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const rowBinding = { ...binding, purpose: 'invocation_progress' as const, recordId: id,
      sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
    // A step was edited while the Run worked. Its record stands before the steps that follow it.
    const editId = '33333333-3333-4333-8333-333333333333';
    const editIndex = { ...index, id: editId, memberOrdinal: '2', attempt: '1' };
    const editBinding = { ...binding, purpose: 'run_revision' as const, recordId: editId, revision: 1 };
    const edit = { requestDigest: 'a'.repeat(43), materializedLeaves: [],
      settings: [{ kind: 'step' as const, blockId: 'step', instructions: 'Edited', engine: {} }] };
    const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId: id,
      nextSequence: '1', frontier: { nextBlockOrdinal: 1, paused: false } };
    const run: AccountEncryptionMigrateAutomationsInventoryResponse['runs'][number] = {
      runId, expectedRunRevision: 4, automationId: null, occurrenceKey: null, triggerId: null, summaryCiphertext: null,
      triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null,
      replyContextEnvelope: null, failureDetailEnvelope: null,
      resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({ mode: 'plain',
        binding: { ...binding, purpose: 'final_result' }, finalResult: { kind: 'happier.workflow-final-result.v1',
          result: { kind: 'text', value: 'Kept answer' }, producerInvocation: { recordId: id } } })),
      workflow: { acceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' }, acceptedSnapshot: materialized.snapshot })),
        checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
          binding: { ...binding, purpose: 'checkpoint' }, checkpoint })),
        resultRecipientEnvelope,
        keyCensus: { runId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: 'team-a',
          ownerAccountCurrentness: plain.witness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
        invocations: [{ index: editIndex, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
          mode: 'plain', binding: editBinding, revision: edit })) },
        { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: rowBinding, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root',
            invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: id, result: 'Kept answer' } })) }] },
    };
    await expect(convertWorkflowRunAccountEncryptionV1({
      accountId, sourceEncryption: plain, targetEncryption: plain, randomBytes,
      run: { ...run, workflow: { ...run.workflow!, acceptedSnapshotEnvelope: 'unreadable' } },
    })).rejects.toMatchObject({ code: 'content_unavailable' });
    const recoverySecret = randomBytes(32);
    const homeId = 'srv_00000000-0000-4000-8000-000000000001';
    const { binding: targetBinding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId, recoverySecret, randomBytes,
    });
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) } });
    const target = { kind: 'available' as const, witness: { mode: 'e2ee' as const, version: 2,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
    const encrypted = await convertWorkflowRunAccountEncryptionV1({ accountId, run, sourceEncryption: plain, homeId,
      targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(targetBinding), targetContentRoot: material.material.contentRoot, randomBytes });
    if (kind === 'saved Suite') {
      expect(encrypted.workflow.sourceAcceptedSnapshotEnvelope).toBe(run.workflow!.acceptedSnapshotEnvelope);
      const target = JSON.stringify([encrypted.workflow.acceptedSnapshotEnvelope, encrypted.workflow.displaySummaryEnvelope]);
      expect(target).not.toContain(location.branch);
      expect(target).not.toContain(location.checkout.workspace.rootPath);
      expect(JSON.stringify(projectWorkflowRunDisplaySummaryV1(materialized.snapshot))).not.toContain(location.branch);
    }
    const envelope = encrypted.workflow.recipientKeyEnvelopes[0].encryptedDataKey;
    const census = { ...run.workflow!.keyCensus, encryptionMode: 'e2ee' as const, ownerAccountCurrentness: target.witness,
      dataEncryptionKey: envelope, callerDataEncryptionKey: envelope };
    // The computer can go on with a Run that was waiting when the Account was encrypted.
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption: target, census, accountMadeOnly: true });
    if (resolved.kind !== 'available') throw new Error('target_key_unavailable');
    const crypto = resolved.encryption.runCrypto;
    const display = projectWorkflowRunDisplaySummaryV1({ ...materialized.snapshot, visibleTeamId: 'team-a' });
    const displayBinding = { ...binding, purpose: 'display_summary' as const };
    expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({ ...crypto, binding: displayBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.displaySummaryEnvelope) }))
      .toEqual({ kind: 'available', content: display });
    expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({ ...crypto, binding: { ...displayBinding, runId: id },
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.displaySummaryEnvelope) }))
      .toEqual({ kind: 'bindingMismatch' });
    const encryptedRecipient = encrypted.workflow.resultRecipient?.envelope;
    expect(parseWorkflowStoredContentEnvelopeV1(encryptedRecipient)?.t).toBe('encrypted');
    expect(openWorkflowResultRecipientStoredEnvelopeV1({ ...crypto, binding: recipientBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(encryptedRecipient) })).toEqual({ kind: 'available', recipientSessionId });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto, binding: { ...binding, purpose: 'accepted_snapshot' },
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.acceptedSnapshotEnvelope) }))
      .toEqual({ kind: 'available', content: { ...materialized.snapshot, visibleTeamId: 'team-a' } });
    expect(openWorkflowCheckpointStoredEnvelopeV1({ ...crypto, binding: { ...binding, purpose: 'checkpoint' },
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.checkpointEnvelope) }))
      .toEqual({ kind: 'available', content: checkpoint });
    expect(encrypted.workflow.invocations.map(row => row.id)).toEqual([editId, id]);
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ ...crypto, binding: editBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.invocations[0].contentEnvelope) }))
      .toMatchObject({ kind: 'available', content: edit });
    const progress = openWorkflowProgressStoredEnvelopeV1({ ...crypto, binding: rowBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.workflow.invocations[1].contentEnvelope) });
    expect(progress.kind === 'available' && progress.content.result).toBe('Kept answer');
    const finalResult = openWorkflowFinalResultStoredEnvelopeV1({ ...crypto, binding: { ...binding, purpose: 'final_result' },
      envelope: parseWorkflowStoredContentEnvelopeV1(encrypted.resultEnvelope) });
    expect(finalResult.kind === 'available' && finalResult.content.result.value).toBe('Kept answer');
    // Encrypted, the Run names its own Team. Another one from the Home gets nothing at a key change and doesn't enter the Run.
    const member = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId: 'member', recoverySecret: randomBytes(32), randomBytes });
    const nextSecret = randomBytes(32);
    const { binding: nextBinding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId, recoverySecret: nextSecret, randomBytes });
    for (const [visibleTeamId, recipients] of [['team-a', [accountId, 'member']], ['team-b', [accountId]]] as const) {
      const rotated = await convertWorkflowRunAccountEncryptionV1({ accountId, homeId, sourceEncryption: target, randomBytes,
        targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(nextBinding), targetContentRoot: deriveAccountContentRootV2(nextSecret),
        run: { ...run, resultEnvelope: encrypted.resultEnvelope, workflow: { ...run.workflow!,
          acceptedSnapshotEnvelope: encrypted.workflow.acceptedSnapshotEnvelope, checkpointEnvelope: encrypted.workflow.checkpointEnvelope,
          resultRecipientEnvelope: encryptedRecipient,
          invocations: [{ index, contentEnvelope: encrypted.workflow.invocations[1].contentEnvelope }],
          keyCensus: { ...census, visibleTeamId, recipients: [{ recipientAccountId: 'member',
            contentKey: { status: 'unavailable', reason: 'encryption_setup_required' }, signedXWingRecipient: member,
            recipientEd25519Pk: member.binding.ed25519Pk, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
            contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(member.binding).bindingFingerprint }] } } } });
      expect(rotated.workflow.recipientKeyEnvelopes.map(row => row.recipientAccountId)).toEqual(recipients);
      const key = rotated.workflow.recipientKeyEnvelopes[0].encryptedDataKey;
      const nextMaterial = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: nextSecret, contentRoot: deriveAccountContentRootV2(nextSecret) } });
      const next = await resolveWorkflowRunDataKeyV1({ encryption: { witness: target.witness, material: nextMaterial },
        census: { ...census, dataEncryptionKey: key, callerDataEncryptionKey: key } });
      if (next.kind !== 'available') throw new Error('rotated_key_unavailable');
      expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({ ...next.encryption.runCrypto, binding: displayBinding,
        envelope: parseWorkflowStoredContentEnvelopeV1(rotated.workflow.displaySummaryEnvelope) }))
        .toEqual({ kind: 'available', content: display });
      expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...next.encryption.runCrypto, binding: { ...binding, purpose: 'accepted_snapshot' },
        envelope: parseWorkflowStoredContentEnvelopeV1(rotated.workflow.acceptedSnapshotEnvelope) }))
        .toMatchObject({ kind: 'available', content: { visibleTeamId: 'team-a' } });
    }
    const decrypted = await convertWorkflowRunAccountEncryptionV1({ accountId, sourceEncryption: target, targetEncryption: plain,
      run: { ...run, resultEnvelope: encrypted.resultEnvelope, workflow: { ...run.workflow!, keyCensus: census,
        acceptedSnapshotEnvelope: encrypted.workflow.acceptedSnapshotEnvelope, checkpointEnvelope: encrypted.workflow.checkpointEnvelope,
        resultRecipientEnvelope: encryptedRecipient,
        invocations: [{ index: editIndex, contentEnvelope: encrypted.workflow.invocations[0].contentEnvelope },
          { index, contentEnvelope: encrypted.workflow.invocations[1].contentEnvelope }] } },
      randomBytes: () => { throw new Error('Plain target must not generate keys'); },
    });
    expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({ mode: 'plain', binding: displayBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(decrypted.workflow.displaySummaryEnvelope) }))
      .toEqual({ kind: 'available', content: display });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' },
      envelope: parseWorkflowStoredContentEnvelopeV1(decrypted.workflow.acceptedSnapshotEnvelope) }))
      .toEqual({ kind: 'available', content: { ...materialized.snapshot, visibleTeamId: 'team-a' } });
    expect(decrypted.workflow.recipientKeyEnvelopes).toEqual([]);
    expect(decrypted.workflow.invocations.map(row => row.id)).toEqual([editId, id]);
    expect(decrypted.workflow.resultRecipient).toEqual({ sourceEnvelope: encryptedRecipient, envelope: resultRecipientEnvelope });
    expect(JSON.parse(decrypted.resultEnvelope!).t).toBe('plain');
    expect(JSON.parse(decrypted.resultEnvelope!).v.content.result.value).toBe('Kept answer');
  });
});
