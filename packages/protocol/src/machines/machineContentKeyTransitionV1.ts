import { z } from '../zodRuntimePolicy.js';
import { ResourceCurrentAccountRecipientV1Schema, ResourceTeamShareScopeV1Schema, type ResourceCurrentAccountRecipientV1 } from '../teams/resourceGrantAccessV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { answerReader, createStoredReadSchema, defineStoredReadProjection, exactAnswerPart } from '../json/storedReadSchema.js';
import { AccessibleMachineAccessV1Schema, MachineAccessClassV1Schema } from './machineAccessV1.js';
import { MachineKindFromLegacyProjectionSchema } from './machineKind.js';
import { RunnerMachineContentKeyBindingV1Schema } from '../ephemeralRunner/machineContentKeyBindingSchema.js';
import { MachineOperationProtocolCapabilitiesV1StoredReadSchema } from './operationProtocolCapabilitiesV1.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import type { AccountScopedContentCryptoMaterial } from '../crypto/accountScopedCipher.js';
import { deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey } from '../teams/resourceRecipientKeyPreparationV1.js';
import { ContentPublicKeyFingerprintSchema } from './identity/contentPublicKeyFingerprint.js';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationXWingPublicKeySchema } from './identity/installationKeySchemas.js';
import { MachineInstallationKeySelfBindingV1Schema, MachineInstallationStoredBindingSchema } from './identity/machineInstallationBindingV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { type createMachineDataEncryptionKeyV1, isMachineDataEncryptionKeyTransferableV1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from './machineStoredContent.js';
import { DevcontainerChildProjectionV1Schema } from './managed/devcontainerV1.js';
import { DeploymentAppMachineAssociationV1Schema } from './enrollmentV1.js';
import { ManagedMachineRefV1Schema, ManagedMachineRefReadV1Schema, ManagedMachineInputRuntimeV1Schema } from './managed/managedMachineV1.js';
import { MachinePresenceTransitionsV1Schema } from './machinePresenceTransitionsV1.js';

/** The persisted owner envelope and both revisions form one content identity. */
export const MachineKeyBasisV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  dataEncryptionKey: z.nullable(z.string().check(z.minLength(1))),
  metadataVersion: z.number().check(z.int(), z.nonnegative()),
  daemonStateVersion: z.number().check(z.int(), z.nonnegative()),
})));
export const MachineKeyBasisStoredReadV1Schema = createStoredReadSchema(MachineKeyBasisV1Schema);
export type MachineKeyBasisV1 = z.infer<typeof MachineKeyBasisV1Schema>;

export const MachineEncodedWriteBasisV1Schema = lazyZodSchema(() => z.strictObject({
  expectedDataEncryptionKey: z.nullable(z.string().check(z.minLength(1))),
  expectedVersion: z.number().check(z.int(), z.nonnegative()),
}));
export type MachineEncodedWriteBasisV1 = z.infer<typeof MachineEncodedWriteBasisV1Schema>;

export const MachineContentKeyTransitionInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  expected: MachineKeyBasisV1Schema,
  next: z.strictObject({
    dataEncryptionKey: z.union([SessionDataKeyEnvelopeBytesV1Schema, z.literal(MACHINE_PLAIN_DATA_KEY_MARKER)]),
    metadata: z.string(),
    daemonState: z.nullable(z.string()),
  }),
  /** A current-format owner wrap names the Account X-Wing key of the root that sealed it. */
  accountXWingPk: z.optional(z.string().check(z.minLength(1))),
  recipientContentPublicKeyFingerprint: z.optional(ContentPublicKeyFingerprintSchema),
}));
export type MachineContentKeyTransitionInputV1 = z.infer<typeof MachineContentKeyTransitionInputV1Schema>;

export const MachineContentKeyTransitionRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('refused'),
  code: z.enum(['forbidden', 'machine_unavailable', 'machine_storage_mode_mismatch', 'encryption_material_unavailable']),
}));

/** Reuse the consuming API's validated published row rather than a second row model. */
export function createMachineContentKeyTransitionResultV1Schema<T extends z.ZodMiniType>(machineSchema: T) {
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('committed'), machine: machineSchema }),
    z.strictObject({ kind: z.literal('conflict'), current: MachineKeyBasisV1Schema }),
    MachineContentKeyTransitionRefusalV1Schema,
  ]);
}

export type MachineContentKeyTransitionResultV1<PublishedMachineRow> =
  | Readonly<{ kind: 'committed'; machine: PublishedMachineRow }>
  | Readonly<{ kind: 'conflict'; current: MachineKeyBasisV1 }>
  | z.infer<typeof MachineContentKeyTransitionRefusalV1Schema>;

/** Opt-in keeps older clients' closed Machine read schemas compatible. */
export const MACHINE_PAIRING_STATUS_QUERY_V1 = 'pairingStatus';
export const MACHINE_RENTAL_WAKE_OWNER_QUERY_V1 = 'includeRentalWakeOwner';

/** Known fields of the incumbent Machine row; stored reads drop additive fields. */
const MachinePublishedRowCanonicalV1Schema = lazyZodSchema(() => z.strictObject({
  accessClass: z.optional(MachineAccessClassV1Schema),
  pairingRequired: z.optional(z.literal(true)),
  id: z.string().check(z.minLength(1)),
  managedMachineRef: defineStoredReadProjection(z.nullable(ManagedMachineRefV1Schema), () => ManagedMachineRefReadV1Schema),
  managedInputRuntime: z.optional(z.nullable(ManagedMachineInputRuntimeV1Schema)),
  rentalWakeOwnerAccountId: z.optional(z.nullable(z.string())),
  devcontainerChild: z.optional(z.nullable(DevcontainerChildProjectionV1Schema)),
  deploymentApp: z.optional(z.nullable(DeploymentAppMachineAssociationV1Schema)),
  metadata: z.nullable(z.string()),
  metadataVersion: z.number().check(z.int(), z.nonnegative()),
  daemonState: z.nullable(z.string()),
  daemonStateVersion: z.number().check(z.int(), z.nonnegative()),
  dataEncryptionKey: z.optional(z.nullable(z.string())),
  keyBasis: z.optional(MachineKeyBasisV1Schema),
  storageMode: z.optional(z.enum(['plain', 'e2ee'])),
  access: z.optional(AccessibleMachineAccessV1Schema),
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  recipientWorkPending: z.optional(z.boolean()),
  recipientWorkCursor: z.optional(z.number().check(z.int(), z.nonnegative())),
  kind: z.optional(MachineKindFromLegacyProjectionSchema),
  installationId: z.optional(z.nullable(z.string())),
  installationPublicKey: z.optional(z.nullable(z.string())),
  /** Absent until the updated computer has registered it. */
  installationMlDsa65PublicKey: z.optional(MachineInstallationMlDsa65PublicKeySchema),
  installationXWingPublicKey: z.optional(MachineInstallationXWingPublicKeySchema),
  /** Account-signed binding of the installation keys; sealers verify it against their trusted Account key. */
  installationBinding: z.optional(MachineInstallationStoredBindingSchema),
  installationKeySelfBindingV1: z.catch(z.optional(MachineInstallationKeySelfBindingV1Schema), undefined),
  contentPublicKeyFingerprint: z.optional(z.nullable(z.string())),
  runnerContentKeyBinding: z.optional(z.nullable(RunnerMachineContentKeyBindingV1Schema)),
  operationProtocolCapabilities: z.catch(z.optional(z.nullable(MachineOperationProtocolCapabilitiesV1StoredReadSchema)), null),
  operationProtocolCapabilitiesRevision: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  replacedByMachineId: z.optional(z.nullable(z.string())),
  replacedAt: z.optional(z.nullable(z.number())),
  replacementReason: z.optional(z.nullable(z.string())),
  replacementSource: z.optional(z.nullable(z.string())),
  replacementActorUserId: z.optional(z.nullable(z.string())),
  seq: z.optional(z.number().check(z.int(), z.nonnegative())),
  active: z.optional(z.boolean()),
  activeAt: z.optional(z.number()),
  presenceProtocolVersion: z.optional(z.literal(1)),
  presenceTransitions: z.optional(z.nullable(MachinePresenceTransitionsV1Schema)),
  revokedAt: z.optional(z.nullable(z.number())),
  createdAt: z.optional(z.number()),
  updatedAt: z.optional(z.number()),
}));
export const MachinePublishedRowV1Schema = createStoredReadSchema(MachinePublishedRowCanonicalV1Schema);
export type MachinePublishedRowV1 = z.infer<typeof MachinePublishedRowV1Schema>;
/** The same row parser with a closed wire envelope and a bounded public declaration. */
export const MachinePublishedRowWireV1Schema: z.ZodMiniType<MachinePublishedRowV1> = MachinePublishedRowCanonicalV1Schema;
export const MachinePublishedRowV1Reader: ReturnType<typeof answerReader<typeof MachinePublishedRowWireV1Schema>> =
  answerReader(MachinePublishedRowWireV1Schema);
export const MachineContentKeyTransitionSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  machine: MachinePublishedRowV1Schema,
  accountRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema),
}));
export type MachineContentKeyTransitionSnapshotV1 = z.infer<typeof MachineContentKeyTransitionSnapshotV1Schema>;

export const MachineContentKeyTransitionResultV1Schema = lazyZodSchema(() =>
  createMachineContentKeyTransitionResultV1Schema(MachinePublishedRowV1Schema));

export class MachineContentKeyPreparationErrorV1 extends Error {
  constructor(readonly code: 'machine_unavailable' | 'machine_content_key_outcome_unknown' | z.infer<typeof MachineContentKeyTransitionRefusalV1Schema>['code'], readonly refusal = false) {
    super(code);
    this.name = 'MachineContentKeyPreparationErrorV1';
  }
}

/** C40 owner conversion. Raw content is preserved; this is never a sharing sanitizer. */
export async function prepareMachineContentKeyV1<T extends Readonly<{
  /** `historical`: opened only through the recovery history, so the key is not transferable as is. */
  encryptionMode: 'plain' | 'e2ee'; encryptionKey?: Uint8Array; historical?: true;
}>>(params: Readonly<{
  machineId: string;
  custodianAccountId: string;
  /** Persisted Account mode, captured by the authenticated caller. */
  targetMode?: 'plain' | 'e2ee';
  accountRecipient?: Readonly<{ homeId: string; read: (signal?: AbortSignal) => Promise<ResourceCurrentAccountRecipientV1 | null> }>;
  /** Content-root custody corroborates the recipient when the PQ writers are on. */
  material: AccountScopedContentCryptoMaterial | null;
  /** Always move the content to a new key, also when the current key could be shared as it is. */
  replaceKey?: true;
  /** The installed daemon records its own replacement before publishing it. */
  onKeyProposed?: (key: Uint8Array) => Promise<void>;
  randomBytes: (length: number) => Uint8Array;
  observe: (signal?: AbortSignal) => Promise<MachinePublishedRowV1>;
  transition: (input: MachineContentKeyTransitionInputV1, signal?: AbortSignal) => Promise<MachineContentKeyTransitionResultV1<MachinePublishedRowV1>>;
  open: (row: MachinePublishedRowV1) => T | Promise<T>;
  decodeStored: (opened: T, ciphertext: string) => unknown | Promise<unknown>;
  encodeStored: (key: Uint8Array, value: unknown) => string | Promise<string>;
  isCurrent?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<T> {
  const unavailable = () => new MachineContentKeyPreparationErrorV1('machine_unavailable');
  const assertCurrent = async () => { if (await params.isCurrent?.() === false) throw unavailable(); };
  const open = async (row: MachinePublishedRowV1) => {
    await assertCurrent();
    if (row.id !== params.machineId || (row.access && (row.access.custodian.accountId !== params.custodianAccountId || row.access.accessState !== 'ready'))
      || (row.keyBasis && (row.keyBasis.dataEncryptionKey !== (row.dataEncryptionKey ?? null)
        || row.keyBasis.metadataVersion !== row.metadataVersion || row.keyBasis.daemonStateVersion !== row.daemonStateVersion))) throw unavailable();
    const opened = await params.open(row);
    await assertCurrent();
    return opened;
  };
  const observe = async (signal?: AbortSignal) => {
    await assertCurrent();
    const row = MachinePublishedRowV1Schema.parse(await params.observe(signal));
    await assertCurrent();
    return row;
  };
  params.signal?.throwIfAborted();
  const raw = await observe(params.signal);
  const machine = await open(raw);
  if (machine.encryptionMode === 'plain') return machine;
  if (raw.metadata === null) throw unavailable();
  const material = params.material;
  if (!material) throw new MachineContentKeyPreparationErrorV1('encryption_material_unavailable');
  const transferable = (row: MachinePublishedRowV1, opened: T) => isMachineDataEncryptionKeyTransferableV1({
    publishedDataEncryptionKey: row.dataEncryptionKey, openedDataEncryptionKey: opened.encryptionKey ?? null, accountScopedMaterial: material });
  const toPlain = params.targetMode === 'plain';
  if (!toPlain && !params.replaceKey && !machine.historical && transferable(raw, machine)) return machine;
  let proposed: ReturnType<typeof createMachineDataEncryptionKeyV1> | null = null;
  let recipientContentPublicKeyFingerprint: string | undefined;
  if (!toPlain) {
    const refusal = () => new MachineContentKeyPreparationErrorV1('encryption_material_unavailable');
    {
      const { contentRoot } = material;
      const input = params.accountRecipient;
      if (!contentRoot || !input) throw refusal();
      const projected = await input.read(params.signal);
      await assertCurrent();
      const recipient = projected ? await requireOwnAccountSealRecipientV1({
        signedXWingRecipient: projected.signedXWingRecipient, homeId: input.homeId,
        own: { accountId: params.custodianAccountId, xWingPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot) },
      }).catch(error => { if (error instanceof AccountRecipientKeyUnavailableError) return null; throw error; }) : null;
      if (!recipient) throw refusal();
      const encryptionKey = params.randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
      if (encryptionKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES) throw refusal();
      const envelope = await sealAccountRecipientDataKey({
        recipient, purpose: 'machine', dataKey: encryptionKey, randomBytes: params.randomBytes,
      });
      recipientContentPublicKeyFingerprint = envelope.recipientContentPublicKeyFingerprint;
      proposed = { encryptionVariant: 'dataKey', encryptionKey, dataEncryptionKey: decodeBase64(envelope.encryptedDataKey) };
    }
  }
  const metadata = await params.decodeStored(machine, raw.metadata);
  const daemonState = raw.daemonState === null ? null : await params.decodeStored(machine, raw.daemonState);
  if (metadata === null || (raw.daemonState !== null && daemonState === null)) {
    throw new MachineContentKeyPreparationErrorV1('encryption_material_unavailable');
  }
  const encodeNext = (value: unknown) => proposed
    ? params.encodeStored(proposed.encryptionKey, value) : encodePlainMachineStoredContent(value);
  const input = MachineContentKeyTransitionInputV1Schema.parse({ machineId: params.machineId,
    expected: raw.keyBasis ?? { dataEncryptionKey: raw.dataEncryptionKey ?? null, metadataVersion: raw.metadataVersion, daemonStateVersion: raw.daemonStateVersion },
    next: { dataEncryptionKey: proposed ? encodeBase64(proposed.dataEncryptionKey) : MACHINE_PLAIN_DATA_KEY_MARKER, metadata: await encodeNext(metadata),
      daemonState: daemonState === null ? null : await encodeNext(daemonState) },
    ...(recipientContentPublicKeyFingerprint ? { recipientContentPublicKeyFingerprint } : {}) });
  const corresponds = (row: MachinePublishedRowV1) => row.id === params.machineId && row.dataEncryptionKey === input.next.dataEncryptionKey
    && row.metadata === input.next.metadata && row.daemonState === input.next.daemonState
    && row.metadataVersion === input.expected.metadataVersion + 1 && row.daemonStateVersion === input.expected.daemonStateVersion + 1;
  let result: MachineContentKeyTransitionResultV1<MachinePublishedRowV1>;
  params.signal?.throwIfAborted();
  await assertCurrent();
  if (proposed && params.onKeyProposed) await params.onKeyProposed(proposed.encryptionKey);
  try {
    result = MachineContentKeyTransitionResultV1Schema.parse(await params.transition(input, params.signal));
    await assertCurrent();
  } catch (error) {
    if (error instanceof MachineContentKeyPreparationErrorV1 && error.code !== 'machine_content_key_outcome_unknown') throw error;
    // Cancellation after transmission does not prove the transition failed. Observe, never replay.
    try { const current = await observe(); if (corresponds(current)) return await open(current); } catch { /* exact outcome still unproven */ }
    throw new MachineContentKeyPreparationErrorV1('machine_content_key_outcome_unknown');
  }
  if (result.kind === 'committed') {
    if (!corresponds(result.machine)) throw new MachineContentKeyPreparationErrorV1('machine_content_key_outcome_unknown');
    return await open(result.machine);
  }
  if (result.kind === 'conflict') {
    if (params.replaceKey) throw unavailable();
    const current = await observe(params.signal);
    const winner = await open(current);
    if (winner.encryptionMode !== 'plain' && (toPlain || winner.historical || !transferable(current, winner))) throw unavailable();
    return winner;
  }
  throw new MachineContentKeyPreparationErrorV1(result.code, true);
}
