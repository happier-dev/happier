import tweetnacl from 'tweetnacl';
import { sealResourceRecipientKeyEnvelopesV1, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { isAvailableE2eeAutomationAccountEncryptionV1, type AvailableAutomationAccountEncryptionV1,
  type AutomationAccountCurrentnessWitnessV1 } from '../automations/automationAccountCurrentnessV1.js';
import { assertAccountScopedLegacyWriteMaterial, resolveAccountContentSecretKey } from '../crypto/accountScopedCipher.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey, loadXWingDraft11, readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';
import type { WorkflowRunRecipientCensusResponseV1, WorkflowRunRecipientKeyEnvelopeV1,
  WorkflowRunRecipientKeyEnvelopeCommitInputV1, WorkflowRunRecipientKeyEnvelopeCommitResponseV1 } from './workflowRunKeyV1.js';
import type { AccountScopedCryptoMaterialSnapshotV1 } from '../crypto/accountScopedCipher.js';

/** Reader material has no Account cursor and cannot authorize execution or sealing. */
export type WorkflowRunReadEncryptionV1 =
  | Readonly<{ witness: Readonly<{ mode: 'plain' }> }>
  | Readonly<{ witness: Readonly<{ mode: 'e2ee' }>; material: AccountScopedCryptoMaterialSnapshotV1 }>;

export type WorkflowRunDataKeyV1 = Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array }>;
export type WorkflowRunEncryptionV1 = Readonly<{
  witness: AutomationAccountCurrentnessWitnessV1;
  runCrypto: WorkflowRunDataKeyV1;
}>;

async function openWorkflowRunOwnerKey(envelope: Uint8Array, snapshot: AccountScopedCryptoMaterialSnapshotV1): Promise<Uint8Array | null> {
  const parsed = parseEncryptedDataKeyEnvelopeV1(envelope);
  if (parsed?.tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    if (snapshot.material.type === 'contentRoot') return null;
    const secret = resolveAccountContentSecretKey(snapshot.material);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: secret });
    } finally {
      secret.fill(0);
    }
  }
  if (parsed?.tag !== ENCRYPTED_DATA_KEY_OTHER_TAG || !snapshot.material.contentRoot) return null;
  const seed = deriveAccountXWingSeedV1(snapshot.material.contentRoot);
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient, purpose: 'workflow-run', kem: await loadXWingDraft11() });
    } finally {
      recipient.secretKey.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}

async function sealWorkflowRunOwnerKey(input: Readonly<{
  accountId: string;
  snapshot: AccountScopedCryptoMaterialSnapshotV1;
  ownerRecipient: WorkflowRunRecipientCensusResponseV1['ownerWriteRecipient'];
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<WorkflowRunRecipientKeyEnvelopeV1> {
  const { accountId, snapshot, ownerRecipient, dataKey, randomBytes } = input;
  if (ownerRecipient?.kind === 'unavailable') throw new Error('workflow_run_key_unavailable');
  if (ownerRecipient?.kind === 'other') {
    const root = snapshot.material.contentRoot;
    const publicKey = readXWingDraft11PublicKeyBase64(ownerRecipient.publicKey);
    // The local root corroborates the exact recipient the Home admitted from the signed Account binding.
    if (!root || !publicKey || !tweetnacl.verify(publicKey, await deriveAccountXWingDraft11PublicKey(root))) {
      throw new Error('workflow_run_key_unavailable');
    }
    return sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey, randomBytes,
      recipient: { kind: 'other', recipient: { recipientAccountId: accountId, publicKey, bindingFingerprint: ownerRecipient.bindingFingerprint } } });
  }
  if (snapshot.contentPublicKeyFingerprint === null) throw new Error('workflow_run_key_unavailable');
  assertAccountScopedLegacyWriteMaterial(snapshot.material);
  const secret = resolveAccountContentSecretKey(snapshot.material);
  try {
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(secret).publicKey;
    return await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey, randomBytes,
      recipient: { kind: 'legacy', recipientAccountId: accountId, contentPublicKey,
        contentPublicKeyFingerprint: snapshot.contentPublicKeyFingerprint } });
  } finally {
    secret.fill(0);
  }
}

/** Admission and Account transition both allocate one independent key per Run. */
export async function prepareWorkflowRunDataKeyV1(params: Readonly<{
  accountId: string;
  census?: WorkflowRunRecipientCensusResponseV1;
  existingRunCrypto?: Extract<WorkflowRunDataKeyV1, { mode: 'e2ee' }>;
  homeId?: string;
  randomBytes: (length: number) => Uint8Array;
}> & (
  | Readonly<{ encryption: AvailableAutomationAccountEncryptionV1; targetAccountRecipient?: never }>
  | Readonly<{ encryption?: never; targetAccountRecipient: VerifiedOtherResourceRecipientV1 }>
)): Promise<Readonly<{ runCrypto: WorkflowRunDataKeyV1; recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopeV1[] }>> {
  if (!params.targetAccountRecipient && !isAvailableE2eeAutomationAccountEncryptionV1(params.encryption)) {
    return { runCrypto: { mode: 'plain' }, recipientKeyEnvelopes: [] };
  }
  if (params.census && params.census.ownerAccountId !== params.accountId) throw new Error('workflow_run_key_owner_mismatch');
  const runDataKey = params.existingRunCrypto?.runDataKey ?? new Uint8Array(params.randomBytes(32));
  if (runDataKey.length !== 32) throw new Error('workflow_run_key_unavailable');
  if (params.targetAccountRecipient && params.targetAccountRecipient.recipientAccountId !== params.accountId) {
    throw new Error('workflow_run_key_owner_mismatch');
  }
  const owner = params.targetAccountRecipient
    ? await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey, randomBytes: params.randomBytes,
        recipient: { kind: 'other', recipient: params.targetAccountRecipient } })
    : await sealWorkflowRunOwnerKey({ accountId: params.accountId, snapshot: params.encryption.material!,
        ownerRecipient: params.census?.ownerWriteRecipient, dataKey: runDataKey, randomBytes: params.randomBytes });
  const recipients = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'workflow-run', dataKey: runDataKey,
    homeId: params.homeId, randomBytes: params.randomBytes, replaceExisting: true,
    recipients: (params.census?.recipients ?? []).filter(item => item.recipientAccountId !== params.accountId) });
  return { runCrypto: { mode: 'e2ee', runDataKey }, recipientKeyEnvelopes: [owner, ...recipients] };
}

/** Caller Account material opens only its envelope; content always binds the Run owner. */
export async function resolveWorkflowRunDataKeyV1(params: Readonly<{
  encryption: WorkflowRunReadEncryptionV1;
  census: WorkflowRunRecipientCensusResponseV1;
}>): Promise<Readonly<{ kind: 'available'; encryption: WorkflowRunEncryptionV1 }>
  | Readonly<{ kind: 'unavailable'; reason: 'history_not_readable' | 'encryption_setup_required' | 'waiting_for_keys' }>> {
  const { census } = params;
  if (census.encryptionMode !== census.ownerAccountCurrentness.mode) {
    return { kind: 'unavailable', reason: 'waiting_for_keys' };
  }
  if (census.encryptionMode === 'plain') {
    return { kind: 'available', encryption: { witness: census.ownerAccountCurrentness, runCrypto: { mode: 'plain' } } };
  }
  if (!census.dataEncryptionKey) return { kind: 'unavailable', reason: 'history_not_readable' };
  if (params.encryption.witness.mode !== 'e2ee' || !('material' in params.encryption)) return { kind: 'unavailable', reason: 'encryption_setup_required' };
  if (!census.callerDataEncryptionKey) return { kind: 'unavailable', reason: 'waiting_for_keys' };
  try {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(census.callerDataEncryptionKey);
    const runDataKey = envelope && await openWorkflowRunOwnerKey(envelope, params.encryption.material);
    if (runDataKey) return { kind: 'available', encryption: { witness: census.ownerAccountCurrentness,
      runCrypto: { mode: 'e2ee', runDataKey } } };
  } catch { /* Malformed or unavailable recipient material stays locked. */ }
  return { kind: 'unavailable', reason: 'waiting_for_keys' };
}

/** Current key holders opportunistically fill the authorized audience through fenced commit. */
export async function runWorkflowRecipientKeyPreparationV1(params: Readonly<{
  runId: string;
  runCrypto: WorkflowRunDataKeyV1;
  openedDataEncryptionKey: string | null;
  randomBytes: (length: number) => Uint8Array;
  homeId?: string;
  readCensus: () => Promise<WorkflowRunRecipientCensusResponseV1>;
  commit: (input: WorkflowRunRecipientKeyEnvelopeCommitInputV1) => Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
}>): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
  const empty = { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] };
  if (params.runCrypto.mode === 'plain') return empty;
  params.signal?.throwIfAborted();
  const census = await params.readCensus();
  params.signal?.throwIfAborted();
  if (census.runId !== params.runId || census.encryptionMode !== 'e2ee' || !census.dataEncryptionKey
    || !census.callerDataEncryptionKey || census.callerDataEncryptionKey !== params.openedDataEncryptionKey) {
    throw Object.assign(new Error('workflow_run_key_changed'), { code: 'currentness_conflict' });
  }
  const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'workflow-run', dataKey: params.runCrypto.runDataKey,
    recipients: census.recipients.filter(item => item.recipientAccountId !== census.ownerAccountId),
    homeId: params.homeId, randomBytes: params.randomBytes });
  if (!recipientKeyEnvelopes.length) return empty;
  params.signal?.throwIfAborted();
  return params.commit({ runId: params.runId, expectedDataEncryptionKey: census.dataEncryptionKey, recipientKeyEnvelopes });
}
