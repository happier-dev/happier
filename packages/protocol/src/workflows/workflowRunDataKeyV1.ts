import tweetnacl from 'tweetnacl';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { AccountRecipientKeyUnavailableError, sealResourceRecipientKeyEnvelopesV1, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { isAvailableE2eeAutomationAccountEncryptionV1, type AvailableAutomationAccountEncryptionV1,
  type AutomationAccountCurrentnessWitnessV1 } from '../automations/automationAccountCurrentnessV1.js';
import { resolveAccountContentSecretKey } from '../crypto/accountScopedCipher.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { encodeBase64 } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey, loadXWingDraft11, readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';
import type { WorkflowRunRecipientCensusResponseV1, WorkflowRunRecipientKeyEnvelopeV1,
  WorkflowRunRecipientKeyEnvelopeCommitInputV1, WorkflowRunRecipientKeyEnvelopeCommitResponseV1 } from './workflowRunKeyV1.js';
import type { AccountScopedCryptoMaterialSnapshotV1, ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';

/** Reader material has no Account cursor and cannot authorize execution or sealing. */
export type WorkflowRunReadEncryptionV1 =
  | Readonly<{ witness: Readonly<{ mode: 'plain' }> }>
  | Readonly<{ witness: Readonly<{ mode: 'e2ee' }>; material: AccountScopedCryptoMaterialSnapshotV1;
    /** Opens a Run whose key copy was sealed before a recovery-key replacement; read only when the current key can't. */
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory }>;

export type WorkflowRunDataKeyV1 = Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array }>;
export type WorkflowRunEncryptionV1 = Readonly<{
  witness: AutomationAccountCurrentnessWitnessV1;
  runCrypto: WorkflowRunDataKeyV1;
}>;

export type WorkflowRunOwnerKeyOpenerV1 = (
  envelope: Uint8Array,
  snapshot: AccountScopedCryptoMaterialSnapshotV1,
) => Promise<Uint8Array | null>;

/** Reuse one derived X-Wing recipient/KEM and legacy key across a single page decode, zeroing all secrets in finally. */
export async function withWorkflowRunOwnerKeyOpenerV1<T>(
  encryption: WorkflowRunReadEncryptionV1 | null | undefined,
  run: (openOwnerKey: WorkflowRunOwnerKeyOpenerV1) => Promise<T>,
): Promise<T> {
  const snapshot = encryption && encryption.witness.mode === 'e2ee' && 'material' in encryption
    ? encryption.material
    : null;
  const openerState: {
    legacySecret: Uint8Array | null;
    xwingRecipient: Awaited<ReturnType<typeof createXWingDraft11Recipient>> | null;
    xwingStatePromise: Promise<Readonly<{
      recipient: Awaited<ReturnType<typeof createXWingDraft11Recipient>>;
      kem: Awaited<ReturnType<typeof loadXWingDraft11>>;
    }> | null> | undefined;
    disposed: boolean;
  } = {
    legacySecret: null,
    xwingRecipient: null,
    xwingStatePromise: undefined,
    disposed: false,
  };

  // One history read serves every older Run on the page.
  const history = createRecoverySelectedResealHistoryReader(readPredecessorHistoryOf(encryption));
  const openOwnerKey: WorkflowRunOwnerKeyOpenerV1 = async (envelope, currentSnapshot) =>
    await openCurrentOwnerKey(envelope, currentSnapshot) ?? await openPredecessorRunOwnerKey(envelope, await history.read());
  const openCurrentOwnerKey: WorkflowRunOwnerKeyOpenerV1 = async (envelope, currentSnapshot) => {
    if (openerState.disposed || currentSnapshot !== snapshot || !snapshot) {
      return openWorkflowRunOwnerKey(envelope, currentSnapshot);
    }
    const parsed = parseEncryptedDataKeyEnvelopeV1(envelope);
    if (parsed?.tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
      if (snapshot.material.type === 'contentRoot') return null;
      openerState.legacySecret ??= resolveAccountContentSecretKey(snapshot.material);
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: openerState.legacySecret });
    }
    if (parsed?.tag === ENCRYPTED_DATA_KEY_SELF_TAG) return openWorkflowRunOwnerKey(envelope, snapshot);
    if (parsed?.tag !== ENCRYPTED_DATA_KEY_OTHER_TAG || !snapshot.material.contentRoot) return null;
    if (!openerState.xwingStatePromise) {
      const contentRoot = snapshot.material.contentRoot;
      openerState.xwingStatePromise = (async () => {
        const kem = await loadXWingDraft11();
        if (openerState.disposed) return null;
        const seed = deriveAccountXWingSeedV1(contentRoot);
        try {
          const recipient = await createXWingDraft11Recipient(seed);
          openerState.xwingRecipient = recipient;
          if (openerState.disposed) {
            recipient.secretKey.fill(0);
            return null;
          }
          return { recipient, kem };
        } finally {
          seed.fill(0);
        }
      })();
    }
    const state = await openerState.xwingStatePromise;
    if (!state || openerState.disposed) return null;
    return openEncryptedDataKeyEnvelopeV1({
      envelope,
      recipient: state.recipient,
      purpose: 'workflow-run',
      kem: state.kem,
    });
  };

  try {
    return await run(openOwnerKey);
  } finally {
    history.dispose();
    openerState.disposed = true;
    await openerState.xwingStatePromise?.catch(() => undefined);
    openerState.xwingRecipient?.secretKey.fill(0);
    openerState.legacySecret?.fill(0);
  }
}

function readPredecessorHistoryOf(encryption: WorkflowRunReadEncryptionV1 | null | undefined) {
  return encryption && 'readPredecessorHistory' in encryption ? encryption.readPredecessorHistory : undefined;
}

/** A Run key sealed before a recovery-key replacement: the original content key for BOX, each earlier root otherwise. */
async function openPredecessorRunOwnerKey(envelope: Uint8Array, history: RecoverySelectedResealHistory | null): Promise<Uint8Array | null> {
  if (!history) return null;
  if (parseEncryptedDataKeyEnvelopeV1(envelope)?.tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: history.legacyContentKey });
  }
  for (const contentRoot of history.predecessorContentRoots) {
    const opened = await openWorkflowRunOwnerKey(envelope, { material: { type: 'contentRoot', contentRoot } });
    if (opened) return opened;
  }
  return null;
}

async function openWorkflowRunOwnerKey(envelope: Uint8Array, snapshot: Pick<AccountScopedCryptoMaterialSnapshotV1, 'material'>): Promise<Uint8Array | null> {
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
  if (parsed?.tag === ENCRYPTED_DATA_KEY_SELF_TAG && snapshot.material.contentRoot) {
    return openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'workflow-run', contentRoot: snapshot.material.contentRoot });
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
  census: WorkflowRunRecipientCensusResponseV1 | undefined;
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<WorkflowRunRecipientKeyEnvelopeV1> {
  const { accountId, snapshot, census, dataKey, randomBytes } = input;
  const ownerRecipient = census?.ownerWriteRecipient;
  if (ownerRecipient?.kind !== 'other') {
    // The prospective census already carries the Home's typed cause on the owner row.
    const readiness = census?.recipients.find(entry => entry.recipientAccountId === accountId)?.contentKey;
    throw new AccountRecipientKeyUnavailableError(readiness?.status === 'unavailable'
      ? readiness.reason : 'encryption_inconsistent');
  }
  const root = snapshot.material.contentRoot;
  if (!root) {
    throw createActionExecuteFailureError({
      ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable',
    });
  }
  return sealWorkflowRunKeyWithContentRoot({ accountId, contentRoot: root, dataKey, randomBytes,
    publicKey: readXWingDraft11PublicKeyBase64(ownerRecipient.publicKey), bindingFingerprint: ownerRecipient.bindingFingerprint });
}

/** The owner's copy needs the Account's own secret, so a computer can later tell its Account's Run from any other. */
async function sealWorkflowRunKeyWithContentRoot(input: Readonly<{
  accountId: string;
  contentRoot: Uint8Array;
  publicKey: Uint8Array | null;
  bindingFingerprint: string;
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<WorkflowRunRecipientKeyEnvelopeV1> {
  const { contentRoot, publicKey, dataKey, randomBytes } = input;
  if (!publicKey || !tweetnacl.verify(publicKey, await deriveAccountXWingDraft11PublicKey(contentRoot))) {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  return { recipientAccountId: input.accountId, recipientContentPublicKeyFingerprint: input.bindingFingerprint,
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot, dataKey, randomBytes })) };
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
  /** The owner's device passes its content root. Without it the Run stays readable, but no computer continues it. */
  | Readonly<{ encryption?: never; targetAccountRecipient: VerifiedOtherResourceRecipientV1; targetContentRoot?: Uint8Array }>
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
    ? params.targetContentRoot ? await sealWorkflowRunKeyWithContentRoot({ accountId: params.accountId,
        contentRoot: params.targetContentRoot, publicKey: params.targetAccountRecipient.publicKey,
        bindingFingerprint: params.targetAccountRecipient.bindingFingerprint, dataKey: runDataKey, randomBytes: params.randomBytes })
    : await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey, randomBytes: params.randomBytes,
        recipient: { kind: 'other', recipient: params.targetAccountRecipient } })
    : await sealWorkflowRunOwnerKey({ accountId: params.accountId, snapshot: params.encryption.material!,
        census: params.census, dataKey: runDataKey, randomBytes: params.randomBytes });
  const recipients = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'workflow-run', dataKey: runDataKey,
    homeId: params.homeId, randomBytes: params.randomBytes, replaceExisting: true,
    recipients: (params.census?.recipients ?? []).filter(item => item.recipientAccountId !== params.accountId) });
  return { runCrypto: { mode: 'e2ee', runDataKey }, recipientKeyEnvelopes: [owner, ...recipients] };
}

/** Caller Account material opens only its envelope; content always binds the Run owner. */
export async function resolveWorkflowRunDataKeyV1(params: Readonly<{
  encryption: WorkflowRunReadEncryptionV1;
  census: WorkflowRunRecipientCensusResponseV1;
  openOwnerKey?: WorkflowRunOwnerKeyOpenerV1;
  /** For work that starts without a person: only a key made with the Account's own secret opens the Run. */
  accountMadeOnly?: true;
}>): Promise<Readonly<{ kind: 'available'; encryption: WorkflowRunEncryptionV1 }>
  | Readonly<{ kind: 'unavailable'; reason: 'history_not_readable' | 'encryption_setup_required' | 'waiting_for_keys' }>> {
  const { census } = params;
  if (census.encryptionMode !== census.ownerAccountCurrentness.mode) {
    return { kind: 'unavailable', reason: 'waiting_for_keys' };
  }
  if (census.encryptionMode === 'plain') {
    if (params.accountMadeOnly && params.encryption.witness.mode !== 'plain') return { kind: 'unavailable', reason: 'waiting_for_keys' };
    return { kind: 'available', encryption: { witness: census.ownerAccountCurrentness, runCrypto: { mode: 'plain' } } };
  }
  // An erased owner's receipt has no owner envelope. A member who already holds one still opens it.
  if (!census.dataEncryptionKey && !census.callerDataEncryptionKey) return { kind: 'unavailable', reason: 'history_not_readable' };
  if (params.encryption.witness.mode !== 'e2ee' || !('material' in params.encryption)) return { kind: 'unavailable', reason: 'encryption_setup_required' };
  if (!census.callerDataEncryptionKey) return { kind: 'unavailable', reason: 'waiting_for_keys' };
  const { material } = params.encryption;
  try {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(census.callerDataEncryptionKey);
    if (params.accountMadeOnly && envelope?.[0] !== ENCRYPTED_DATA_KEY_SELF_TAG) return { kind: 'unavailable', reason: 'waiting_for_keys' };
    const runDataKey = envelope && (params.openOwnerKey ? await params.openOwnerKey(envelope, material)
      : await withWorkflowRunOwnerKeyOpenerV1(params.encryption, open => open(envelope, material)));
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
  // Without its owner's envelope the Run accepts no new recipient.
  if (census.runId === params.runId && census.dataEncryptionKey === null
    && census.callerDataEncryptionKey === params.openedDataEncryptionKey) return empty;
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
