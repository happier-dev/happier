import type { MachineAccessRecipientCensusResponseV1, MachineKeyPreparationResultV1, MachineKeyPreparationUnavailableCodeV1, MachineRecipientKeyEnvelopeCommitInputV1, MachineRecipientKeyEnvelopeCommitResponseV1, MachineRecipientKeyEnvelopeInputV1 } from './machineAccessV1.js';
import { MACHINE_OWNER_SHARE_REQUIRED } from './machineAccessV1.js';
import { isMachinePublishedContentSafeV1 } from './machinePublishedContentV1.js';
import { isMachineReplaced } from './identity/canonicalMachineId.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { runSessionDataKeyPreparationPass } from '../sessions/encryption/sessionDataKeyPreparationPass.js';
import { AccountRecipientKeyUnavailableError, sealResourceRecipientKeyEnvelopesV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { MachinePublishedRowV1Schema } from './machineContentKeyTransitionV1.js';
import { machineOwnerShareAdmitsV1, openMachineOwnerShareStatementV1, type MachineOwnerShareMaterialV1 } from './machineOwnerShareStatementV1.js';

export class MachineDataKeyPreparationErrorV1 extends Error {
  constructor(readonly code: MachineKeyPreparationUnavailableCodeV1) { super(code); this.name = 'MachineDataKeyPreparationErrorV1'; }
}

export type MachineDataKeyEnvelopeTransportV1 = Readonly<{
  fetchPage: (cursor: string | null) => Promise<MachineAccessRecipientCensusResponseV1>;
  patchPage: (request: MachineRecipientKeyEnvelopeCommitInputV1) => Promise<MachineRecipientKeyEnvelopeCommitResponseV1>;
}>;

type Recipient = MachineAccessRecipientCensusResponseV1['recipients'][number];

/** Captured authenticated host transport; never a public grant or Action input. */
export type MachineDataKeyOwnerPreparationV1 = Readonly<{
  accountId: string;
  observeMachine: () => Promise<unknown>;
  prepareContentKey: () => Promise<void>;
}>;

/** Terminal published rows remain readable, but cannot prepare or deliver new keys. */
export function isMachineRetiredForKeyPreparationV1(machine: Readonly<{
  revokedAt?: number | null;
  replacedByMachineId?: string | null;
}>): boolean {
  return machine.revokedAt != null || isMachineReplaced(machine);
}

/** The owner’s record admits recipients. Home owns current grant and membership facts and conditional tuple writes. */
export async function prepareMachineDataKeyEnvelopesV1(params: Readonly<{
  machineId: string;
  homeId?: string;
  transport: MachineDataKeyEnvelopeTransportV1;
  ownerPreparation?: MachineDataKeyOwnerPreparationV1;
  shareOwner?: MachineOwnerShareMaterialV1;
  /** Automatic delivery receives another Account wake when an empty worklist gains recipients. */
  settleOnEmptyFirstPage?: true;
  resolveTransferableDataKey: (page: MachineAccessRecipientCensusResponseV1) => Promise<Uint8Array | null>;
  decodeStoredContent: (key: Uint8Array, content: string) => Promise<unknown>;
  isScopeCurrent: () => boolean;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineKeyPreparationResultV1> {
  try {
    if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
    if (params.ownerPreparation) {
      const owner = params.ownerPreparation;
      const machine = MachinePublishedRowV1Schema.parse(await owner.observeMachine());
      if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
      if (machine.id !== params.machineId || isMachineRetiredForKeyPreparationV1(machine)) {
        return { kind: 'unavailable', code: 'machine_unavailable' };
      }
      // The custodian lifecycle owns both legacy keys and Account-mode conversion.
      // A plain Account's locked historical projection still needs that owner
      // before the mode-aware recipient census can admit it.
      if (machine.access?.custodian.accountId === owner.accountId) {
        await owner.prepareContentKey();
        if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
      }
    }
    let previous: MachineAccessRecipientCensusResponseV1 | null = null;
    for (;;) {
      const basis = await params.transport.fetchPage(null);
      if (!params.isScopeCurrent() || (previous && (!isSameMachineKey(previous, basis) || isSameRecord(previous, basis)))) {
        return { kind: 'unavailable', code: 'machine_key_changed' };
      }
      previous = basis;
      try {
        return await prepareForRecord(params, basis);
      } catch (error) {
        // A computer publishes its own state at any time. The next record decides: a later one with the same key goes on, anything else ends here.
        if (!(error instanceof MachineDataKeyPreparationErrorV1) || error.code !== 'machine_key_changed' || !params.isScopeCurrent()) throw error;
      }
    }
  } catch (error) {
    if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
    return { kind: 'unavailable', code: error instanceof MachineDataKeyPreparationErrorV1 ? error.code : 'machine_unavailable' };
  }
}

const isSameMachineKey = (left: MachineAccessRecipientCensusResponseV1, right: MachineAccessRecipientCensusResponseV1) =>
  left.machineId === right.machineId && left.encryptionMode === right.encryptionMode
  && left.custodianAccountId === right.custodianAccountId && left.installationId === right.installationId
  && left.machineOwnerEnvelopeFingerprint === right.machineOwnerEnvelopeFingerprint
  && left.callerDataEncryptionKey === right.callerDataEncryptionKey;
const isSameRecord = (left: MachineAccessRecipientCensusResponseV1, right: MachineAccessRecipientCensusResponseV1) =>
  isSameMachineKey(left, right) && left.content.metadataVersion === right.content.metadataVersion
  && left.content.daemonStateVersion === right.content.daemonStateVersion;

/** One pass over exactly this record: its share statement decides who receives the key. */
async function prepareForRecord(params: Parameters<typeof prepareMachineDataKeyEnvelopesV1>[0],
  basis: MachineAccessRecipientCensusResponseV1): Promise<MachineKeyPreparationResultV1> {
  if (basis.machineId !== params.machineId) return { kind: 'unavailable', code: 'machine_unavailable' };
  if (basis.encryptionMode === 'plain') return { kind: 'prepared' };
  const { shareOwner, homeId } = params;
  if (!shareOwner || shareOwner.accountId !== basis.custodianAccountId || !homeId || !basis.installationId) {
    return { kind: 'pending_holder' };
  }
  const identity = { homeId, accountId: shareOwner.accountId, machineId: basis.machineId, installationId: basis.installationId };
  if (!basis.machineOwnerEnvelopeFingerprint || !basis.callerDataEncryptionKey) return { kind: 'pending_holder' };
  const key = await params.resolveTransferableDataKey(basis);
  if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
  if (!key || key.byteLength !== ENCRYPTED_DATA_KEY_V1_BYTES) return { kind: 'pending_holder' };

  // Open both whole blobs, without tolerant hydration or caches. Unknown/private bytes are a
  // disclosure failure even when a display reader would silently strip them.
  let metadata: unknown;
  let daemonState: unknown = null;
  try {
    metadata = await params.decodeStoredContent(key, basis.content.metadata);
    if (basis.content.daemonState !== null) daemonState = await params.decodeStoredContent(key, basis.content.daemonState);
  } catch { return { kind: 'pending_holder' }; }
  if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
  if (!isMachinePublishedContentSafeV1({ metadata, daemonState }) || !metadata || typeof metadata !== 'object') {
    return { kind: 'pending_holder' };
  }
  const statement = await openMachineOwnerShareStatementV1(Reflect.get(metadata, 'ownerShareStatement'), identity,
    shareOwner.contentRoot, shareOwner.readHistory);
  if (!params.isScopeCurrent()) return { kind: 'unavailable', code: 'machine_key_changed' };
  // This caller is the owner and holds the key: waiting changes nothing, only sharing again writes the record.
  if (!statement) return { kind: 'unavailable', code: MACHINE_OWNER_SHARE_REQUIRED };

  const admits = (item: Recipient) => machineOwnerShareAdmitsV1(statement, item.recipientAccountId, item.teamIds ?? [], 'use');
  let initial = true;
  let incompatible = false;
  let invalidBinding = false;
  const result = await runSessionDataKeyPreparationPass<Recipient, MachineRecipientKeyEnvelopeInputV1>({
    settleOnEmptyFirstPage: params.settleOnEmptyFirstPage,
    fetchPage: async cursor => {
      const page = initial ? basis : await params.transport.fetchPage(cursor);
      initial = false;
      if (!isSameRecord(page, basis)) {
        throw new MachineDataKeyPreparationErrorV1('machine_key_changed');
      }
      return { items: page.recipients.filter(admits), nextCursor: page.nextCursor };
    },
    itemKey: item => item.recipientAccountId,
    prepareEntries: async items => {
      const entries: MachineRecipientKeyEnvelopeInputV1[] = [];
      const failedItemKeys: string[] = [];
      // Sequentially await each protected seal so cancellation bounds unfinished crypto.
      for (const item of items) {
        if (!params.isScopeCurrent()) break;
        if (!item.signedXWingRecipient && (item.contentKey.status === 'available' || item.contentKey.reason === 'plain_account')) {
          incompatible = true;
          failedItemKeys.push(item.recipientAccountId);
          continue;
        }
        try {
          const [entry] = await sealResourceRecipientKeyEnvelopesV1({
            purpose: 'machine', dataKey: key, recipients: [item], admits: () => admits(item), homeId: params.homeId, randomBytes: params.randomBytes,
            actor: { accountId: shareOwner.accountId, readXWingPublicKey: () => deriveAccountXWingDraft11PublicKey(shareOwner.contentRoot) },
          });
          if (entry) entries.push(entry);
          else failedItemKeys.push(item.recipientAccountId);
        } catch (error) {
          if (!(error instanceof AccountRecipientKeyUnavailableError)) throw error;
          failedItemKeys.push(item.recipientAccountId);
          invalidBinding = true;
        }
      }
      return { entries, failedItemKeys };
    },
    commitEntries: async entries => {
      const response = await params.transport.patchPage({
        machineId: basis.machineId,
        expectedMachineOwnerEnvelopeFingerprint: basis.machineOwnerEnvelopeFingerprint!,
        expectedCallerDataEncryptionKey: basis.callerDataEncryptionKey!,
        expectedMetadataVersion: basis.content.metadataVersion,
        expectedDaemonStateVersion: basis.content.daemonStateVersion,
        recipientKeyEnvelopes: [...entries],
      });
      return response.appliedRecipientAccountIds.length;
    },
    isScopeCurrent: params.isScopeCurrent,
  });
  if (result.status === 'scope_changed') return { kind: 'unavailable', code: 'machine_key_changed' };
  if (incompatible) return { kind: 'recipient_incompatible' };
  if (invalidBinding) return { kind: 'unavailable', code: 'invalid_recipient_envelope' };
  return result.status === 'complete' ? { kind: 'prepared' } : { kind: 'pending_holder' };
}
