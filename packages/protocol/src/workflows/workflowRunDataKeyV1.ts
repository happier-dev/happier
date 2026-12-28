import tweetnacl from 'tweetnacl';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { AccountRecipientKeyUnavailableError, listOwedResourceRecipientsV1, sealResourceRecipientKeyEnvelopesV1, sealAccountRecipientDataKey, type OwnAccountSealActorV1, type VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import type { ItemRecipientAdmissionV1 } from '../teams/itemShareRecordV1.js';
import { isAvailableE2eeAutomationAccountEncryptionV1, type AvailableAutomationAccountEncryptionV1,
  type AvailableE2eeAutomationAccountEncryptionV1, type AutomationAccountCurrentnessWitnessV1, type ValidatedAutomationAccountEncryptionV1 } from '../automations/automationAccountCurrentnessV1.js';
import { resolveAccountContentSecretKey } from '../crypto/accountScopedCipher.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey, loadXWingDraft11, readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';
import type { WorkflowRunRecipientCensusResponseV1, WorkflowRunRecipientKeyEnvelopeV1,
  WorkflowRunRecipientKeyEnvelopeCommitInputV1, WorkflowRunRecipientKeyEnvelopeCommitResponseV1 } from './workflowRunKeyV1.js';
import type { WorkflowReplaySourceKeyV1, WorkflowRunBirthV1 } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';
import type { AccountScopedCryptoMaterialSnapshotV1, ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';

/** Reader material has no Account cursor and cannot authorize execution or sealing. */
export type WorkflowRunReadEncryptionV1 =
  | Readonly<{ witness: Readonly<{ mode: 'plain' }> }>
  | Readonly<{ witness: Readonly<{ mode: 'e2ee' }>; heldRun: HeldWorkflowRunV1 }>
  | Readonly<{ witness: Readonly<{ mode: 'e2ee' }>; material: AccountScopedCryptoMaterialSnapshotV1;
    /** Opens a Run whose key copy was sealed before a recovery-key replacement; read only when the current key can't. */
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory }>;

/** One Run an encrypted guest's device started on another person's computer, with the key it chose for that Run. */
export type HeldWorkflowRunV1 = Readonly<{ runId: string; birth: WorkflowRunBirthV1;
  stepApprovalAccountMlDsa65Pk?: string;
  /** Present only while its start runs; private custody never keeps them. */
  savedSources?: readonly WorkflowRunSavedSourceV1[];
  /** A full rerun opens its source during admission; the new Run's custody never keeps this key. */
  replaySourceKey?: WorkflowReplaySourceKeyV1 }>;

/** This computer holds one Run's key for its owner and no Account key. */
export type HeldWorkflowRunEncryptionV1 = Readonly<{
  kind: 'available';
  witness: AvailableE2eeAutomationAccountEncryptionV1['witness'];
  heldRun: HeldWorkflowRunV1;
  material?: never;
  readPredecessorHistory?: never;
  rotatedContentKeyFingerprint?: never;
}>;
export type WorkflowRunAccountEncryptionV1 = AvailableAutomationAccountEncryptionV1 | HeldWorkflowRunEncryptionV1;

/**
 * Without the Account's own keys, the sealed Run key is all this computer may use, and only for that Run.
 * It also proves that the Account is encrypted: a Home that says otherwise gets nothing in clear.
 */
export function admitHeldWorkflowRunEncryptionV1<T extends ValidatedAutomationAccountEncryptionV1>(
  resolved: T, heldRun: HeldWorkflowRunV1 | undefined): T | HeldWorkflowRunEncryptionV1 | Readonly<{ kind: 'unavailable'; cause?: unknown }> {
  if (!heldRun || resolved.kind === 'unavailable') return resolved;
  if (resolved.kind !== 'retry' || resolved.witness.mode !== 'e2ee' || resolved.witness.contentKeyFingerprint === null) return { kind: 'unavailable' };
  return { kind: 'available', heldRun,
    witness: { mode: 'e2ee', version: resolved.witness.version, contentKeyFingerprint: resolved.witness.contentKeyFingerprint } };
}

function openHeldWorkflowRunKey(heldRun: HeldWorkflowRunV1, runId: string | undefined): Uint8Array | null {
  return runId === heldRun.runId ? decodeBase64(heldRun.birth.runDataKey) : null;
}

export type WorkflowRunDataKeyV1 = Readonly<{ mode: 'plain' }>
  /** `ownerOnly`: a computer that merely holds the key for its owner never passes it on; the owner's own device does. */
  | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array; ownerOnly?: true }>;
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

function requireWorkflowRunOwnerRecipient(accountId: string, census: WorkflowRunRecipientCensusResponseV1 | undefined) {
  const ownerRecipient = census?.ownerWriteRecipient;
  if (ownerRecipient?.kind === 'other') return ownerRecipient;
  // The prospective census already carries the Home's typed cause on the owner row.
  const readiness = census?.recipients.find(entry => entry.recipientAccountId === accountId)?.contentKey;
  throw new AccountRecipientKeyUnavailableError(readiness?.status === 'unavailable'
    ? readiness.reason : 'encryption_inconsistent');
}

async function sealWorkflowRunOwnerKey(input: Readonly<{
  accountId: string;
  snapshot: AccountScopedCryptoMaterialSnapshotV1;
  census: WorkflowRunRecipientCensusResponseV1 | undefined;
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<WorkflowRunRecipientKeyEnvelopeV1> {
  const { accountId, snapshot, census, dataKey, randomBytes } = input;
  const ownerRecipient = requireWorkflowRunOwnerRecipient(accountId, census);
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

/** The owner reads their own Run. Everybody else needs the Team this Run was started for; the Home owns that Team's roster. */
const admitWorkflowRunRecipientsV1 = (census: WorkflowRunRecipientCensusResponseV1, visibleTeamId: string | undefined): ItemRecipientAdmissionV1 =>
  accountId => accountId === census.ownerAccountId || !!visibleTeamId && visibleTeamId === census.visibleTeamId;

/**
 * The Team a new Run is for, as this device knows it: the start names it, or this device can tell that its Workflow
 * is shared with the Team the Home reports. Otherwise the Run still starts and opens for its owner alone.
 */
export async function confirmWorkflowRunTeamV1(params: Readonly<{
  census: WorkflowRunRecipientCensusResponseV1 | undefined;
  /** Null when the start asks for a private Run. */
  named: string | null | undefined;
  workflowId: string | null | undefined;
  isSharedWithTeam?: (workflowId: string, teamId: string, signal?: AbortSignal) => Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<string | undefined> {
  const teamId = params.census?.visibleTeamId;
  if (!teamId || params.named === null) return undefined;
  if (params.named !== undefined) return params.named === teamId ? teamId : undefined;
  if (!params.workflowId || !params.isSharedWithTeam) return undefined;
  try {
    return await params.isSharedWithTeam(params.workflowId, teamId, params.signal) ? teamId : undefined;
  } catch {
    params.signal?.throwIfAborted();
    return undefined;
  }
}

/** Admission and Account transition both allocate one independent key per Run. */
export async function prepareWorkflowRunDataKeyV1(params: Readonly<{
  accountId: string;
  census?: WorkflowRunRecipientCensusResponseV1;
  /** The Team this Run was started for, sealed in its content. Without it only the owner gets the key. */
  visibleTeamId?: string;
  existingRunCrypto?: Extract<WorkflowRunDataKeyV1, { mode: 'e2ee' }>;
  homeId?: string;
  randomBytes: (length: number) => Uint8Array;
}> & (
  | Readonly<{ encryption: WorkflowRunAccountEncryptionV1; targetAccountRecipient?: never }>
  /** The owner's device passes its content root. Without it the Run stays readable, but no computer continues it. */
  | Readonly<{ encryption?: never; targetAccountRecipient: VerifiedOtherResourceRecipientV1; targetContentRoot?: Uint8Array }>
)): Promise<Readonly<{ runCrypto: WorkflowRunDataKeyV1; recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopeV1[] }>> {
  const heldRun = params.encryption && 'heldRun' in params.encryption ? params.encryption.heldRun : undefined;
  const accountEncryption = params.encryption && !('heldRun' in params.encryption)
    && isAvailableE2eeAutomationAccountEncryptionV1(params.encryption) ? params.encryption : undefined;
  if (!params.targetAccountRecipient && !heldRun && !accountEncryption) {
    return { runCrypto: { mode: 'plain' }, recipientKeyEnvelopes: [] };
  }
  if (params.census && params.census.ownerAccountId !== params.accountId) throw new Error('workflow_run_key_owner_mismatch');
  const runDataKey = heldRun ? openHeldWorkflowRunKey(heldRun, params.census?.runId)
    : params.existingRunCrypto?.runDataKey ?? new Uint8Array(params.randomBytes(32));
  if (runDataKey?.length !== 32) throw new Error('workflow_run_key_unavailable');
  if (params.targetAccountRecipient && params.targetAccountRecipient.recipientAccountId !== params.accountId) {
    throw new Error('workflow_run_key_owner_mismatch');
  }
  const owner = params.targetAccountRecipient
    ? params.targetContentRoot ? await sealWorkflowRunKeyWithContentRoot({ accountId: params.accountId,
        contentRoot: params.targetContentRoot, publicKey: params.targetAccountRecipient.publicKey,
        bindingFingerprint: params.targetAccountRecipient.bindingFingerprint, dataKey: runDataKey, randomBytes: params.randomBytes })
    : await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey, randomBytes: params.randomBytes,
        recipient: { kind: 'other', recipient: params.targetAccountRecipient } })
    : heldRun ? { recipientAccountId: params.accountId, encryptedDataKey: heldRun.birth.dataEncryptionKey,
        recipientContentPublicKeyFingerprint: requireWorkflowRunOwnerRecipient(params.accountId, params.census).bindingFingerprint }
    : await sealWorkflowRunOwnerKey({ accountId: params.accountId, snapshot: accountEncryption!.material,
        census: params.census, dataKey: runDataKey, randomBytes: params.randomBytes });
  if (heldRun) return { runCrypto: { mode: 'e2ee', runDataKey, ownerOnly: true }, recipientKeyEnvelopes: [owner] };
  const recipients = params.census ? await sealResourceRecipientKeyEnvelopesV1({ purpose: 'workflow-run', dataKey: runDataKey,
    admits: admitWorkflowRunRecipientsV1(params.census, params.visibleTeamId),
    actor: { accountId: params.accountId }, homeId: params.homeId, randomBytes: params.randomBytes, replaceExisting: true,
    recipients: params.census.recipients.filter(item => item.recipientAccountId !== params.accountId) }) : [];
  return { runCrypto: { mode: 'e2ee', runDataKey }, recipientKeyEnvelopes: [owner, ...recipients] };
}

/** Caller Account material opens only its envelope; content always binds the Run owner. */
export async function resolveWorkflowRunDataKeyV1(params: Readonly<{
  encryption: WorkflowRunReadEncryptionV1;
  census: WorkflowRunRecipientCensusResponseV1;
  openOwnerKey?: WorkflowRunOwnerKeyOpenerV1;
  /** Only the full rerun admission can use its invocation's source key. */
  readReplaySource?: true;
  /** For work that starts without a person: only a key made with the Account's own secret opens the Run. */
  accountMadeOnly?: true;
  /** The authenticated writer of this Run's content, when resolving a write. */
  writeAsAccountId?: string;
}>): Promise<Readonly<{ kind: 'available'; encryption: WorkflowRunEncryptionV1 }>
  | Readonly<{ kind: 'unavailable'; reason: 'history_not_readable' | 'encryption_setup_required' | 'waiting_for_keys' }>> {
  const { census } = params;
  if (census.encryptionMode !== census.ownerAccountCurrentness.mode) {
    return { kind: 'unavailable', reason: 'waiting_for_keys' };
  }
  if (census.encryptionMode === 'plain') {
    if ('heldRun' in params.encryption) return { kind: 'unavailable', reason: 'waiting_for_keys' };
    if (params.encryption.witness.mode === 'e2ee' && (params.accountMadeOnly || params.writeAsAccountId === census.ownerAccountId)) {
      return { kind: 'unavailable', reason: 'waiting_for_keys' };
    }
    return { kind: 'available', encryption: { witness: census.ownerAccountCurrentness, runCrypto: { mode: 'plain' } } };
  }
  // An erased owner's receipt has no owner envelope. A member who already holds one still opens it.
  if (!census.dataEncryptionKey && !census.callerDataEncryptionKey) return { kind: 'unavailable', reason: 'history_not_readable' };
  if ('heldRun' in params.encryption) {
    const { heldRun } = params.encryption;
    // The source is addressed to this start. Its authorized read must project the requester's own envelope.
    const source = params.readReplaySource && census.callerDataEncryptionKey ? heldRun.replaySourceKey : undefined;
    const runDataKey = source?.runId === census.runId ? decodeBase64(source.runDataKey)
      : openHeldWorkflowRunKey(heldRun, census.runId);
    return runDataKey?.length === 32 ? { kind: 'available', encryption: { witness: census.ownerAccountCurrentness, runCrypto: { mode: 'e2ee', runDataKey, ownerOnly: true } } }
      : { kind: 'unavailable', reason: 'waiting_for_keys' };
  }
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
  /** Read only when somebody is owed the key. */
  readActor: () => OwnAccountSealActorV1 | Promise<OwnAccountSealActorV1>;
  /** The Team sealed in this Run's content, opened with the key that would go out. Also read only when somebody is owed it. */
  readSealedTeamId: () => string | undefined | Promise<string | undefined>;
  runCrypto: WorkflowRunDataKeyV1;
  openedDataEncryptionKey: string | null;
  randomBytes: (length: number) => Uint8Array;
  homeId?: string;
  readCensus: () => Promise<WorkflowRunRecipientCensusResponseV1>;
  commit: (input: WorkflowRunRecipientKeyEnvelopeCommitInputV1) => Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
}>): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
  const empty = { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] };
  if (params.runCrypto.mode === 'plain' || params.runCrypto.ownerOnly) return empty;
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
  const recipients = listOwedResourceRecipientsV1(census);
  if (!recipients.length) return empty;
  const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({ purpose: 'workflow-run', dataKey: params.runCrypto.runDataKey,
    admits: admitWorkflowRunRecipientsV1(census, await params.readSealedTeamId()),
    recipients, actor: await params.readActor(), homeId: params.homeId, randomBytes: params.randomBytes });
  if (!recipientKeyEnvelopes.length) return empty;
  params.signal?.throwIfAborted();
  return params.commit({ runId: params.runId, expectedDataEncryptionKey: census.dataEncryptionKey, recipientKeyEnvelopes });
}
