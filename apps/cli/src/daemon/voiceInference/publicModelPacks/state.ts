import { chmod, lstat, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod/mini';

import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { VoiceModelPackArtifactBindingV1Schema } from '@happier-dev/protocol/voice/modelPacks/artifactBindingV1';
import { VoiceModelPackIdentityV1Schema } from '@happier-dev/protocol/voice/modelPacks/identityV1';
import type {
  InstalledVoiceModelPackMetadataV1,
  VoiceModelPackArtifactBindingV1,
  VoiceModelPackIdentityV1,
  VoiceModelPackLicenseAcceptanceV1,
} from '@happier-dev/model-packs';
import {
  deriveVoiceModelPackDirectoryKeyV1,
  normalizeVoiceModelPackSha256DigestV1,
  parseVoiceModelPackArtifactBindingV1,
} from '@happier-dev/model-packs';

import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

const STATE_MAX_ENCODED_BYTES = 1024 * 1024;
const STATE_MAX_RECORDS = 1024;
const SHA256_DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/i;

type AcceptedLicenseRecordV1 = VoiceModelPackLicenseAcceptanceV1 & Readonly<{ acceptedAtMs: number }>;
type UnboundInstalledRecordV1 = Readonly<{
  identity: VoiceModelPackIdentityV1;
  directoryKey: string;
}>;

export type DaemonPublicVoiceModelPackStateV1 = Readonly<{
  schemaVersion: 1;
  accountId: string;
  machineId: string;
  installed: readonly InstalledVoiceModelPackMetadataV1[];
  licenseAcceptances: readonly AcceptedLicenseRecordV1[];
  /** Legacy metadata is cleanup-only; it never participates in admission or load. */
  unboundInstalled: readonly UnboundInstalledRecordV1[];
  unboundLicenseAcceptances: readonly unknown[];
}>;

function assertBoundedId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256 || value.trim() !== value) {
    throw new Error('voice_model_pack_state_invalid');
  }
  return value;
}

function assertDigest(value: unknown): string {
  if (typeof value !== 'string' || !SHA256_DIGEST.test(value)) {
    throw new Error('voice_model_pack_state_invalid');
  }
  return value.toLowerCase();
}

function assertHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 2048 || value.trim() !== value) {
    throw new Error('voice_model_pack_state_invalid');
  }
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('voice_model_pack_state_invalid');
  }
  return value;
}

function assertNonNegativeSafeInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('voice_model_pack_state_invalid');
  }
  return value;
}

const CleanupOnlyInstalledSchema = z.strictObject({
  identity: VoiceModelPackIdentityV1Schema,
  directoryKey: z.unknown(),
});

const InstalledVoiceModelPackMetadataObjectSchema = z.strictObject({
  schemaVersion: z.unknown(),
  identity: VoiceModelPackIdentityV1Schema,
  directoryKey: z.unknown(),
  pluginVersion: z.unknown(),
  artifactBinding: VoiceModelPackArtifactBindingV1Schema,
  packVersion: z.unknown(),
  manifestDigest: z.unknown(),
  verifiedAtMs: z.unknown(),
  lastUsedAt: z.optional(z.unknown()),
});
const metadataFields = Object.entries(InstalledVoiceModelPackMetadataObjectSchema.shape);

const InstalledVoiceModelPackMetadataV1Schema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value, context) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (metadataFields.some(([key, schema]) => {
    const own = Object.hasOwn(value, key);
    return (!own && !(schema instanceof z.ZodMiniOptional))
      || (own && !Object.prototype.propertyIsEnumerable.call(value, key));
  })) {
    context.issues.push({ code: 'custom', message: 'Installed metadata requires its own known fields', input: context.value });
  }
  // Preserve the original own-field admission, including absent optional usage.
  return { ...value };
}), z.pipe(InstalledVoiceModelPackMetadataObjectSchema, z.transform((raw): InstalledVoiceModelPackMetadataV1 => {
  const directoryKey = assertBoundedId(raw.directoryKey);
  if (deriveVoiceModelPackDirectoryKeyV1(raw.identity) !== directoryKey) {
    throw new Error('voice_model_pack_directory_key_mismatch');
  }
  if (raw.schemaVersion !== 1) throw new Error('voice_model_pack_state_invalid');
  return Object.freeze({
    schemaVersion: 1,
    identity: Object.freeze(raw.identity),
    directoryKey,
    pluginVersion: assertBoundedId(raw.pluginVersion),
    artifactBinding: parseVoiceModelPackArtifactBindingV1(raw.artifactBinding),
    packVersion: assertBoundedId(raw.packVersion),
    manifestDigest: assertDigest(raw.manifestDigest),
    verifiedAtMs: assertNonNegativeSafeInteger(raw.verifiedAtMs),
    ...(Object.hasOwn(raw, 'lastUsedAt') ? { lastUsedAt: assertNonNegativeSafeInteger(raw.lastUsedAt) } : {}),
  });
})));

const AcceptedLicenseSchema = z.strictObject({
  accountId: z.unknown(),
  executionHost: z.literal('daemon'),
  hostId: z.unknown(),
  pluginId: VoiceModelPackIdentityV1Schema.shape.pluginId,
  packId: VoiceModelPackIdentityV1Schema.shape.packId,
  packVersion: z.unknown(),
  licenseId: z.unknown(),
  licenseSourceUrl: z.unknown(),
  licenseTextDigest: z.unknown(),
  artifactBinding: VoiceModelPackArtifactBindingV1Schema,
  acceptedAtMs: z.unknown(),
});

const StateEnvelopeSchema = z.strictObject({
  schemaVersion: z.unknown(),
  accountId: z.unknown(),
  machineId: z.unknown(),
  // Records are admitted by their owners below, including cleanup-only legacy records.
  installed: z.unknown(),
  licenseAcceptances: z.unknown(),
  unboundInstalled: z.optional(z.unknown()),
  unboundLicenseAcceptances: z.optional(z.unknown()),
});

const StoredInstalledVoiceModelPackMetadataV1Schema = createStoredReadSchema(InstalledVoiceModelPackMetadataV1Schema);
const StoredCleanupOnlyInstalledSchema = createStoredReadSchema(CleanupOnlyInstalledSchema);
const StoredAcceptedLicenseSchema = createStoredReadSchema(AcceptedLicenseSchema);
const StoredStateEnvelopeSchema = createStoredReadSchema(StateEnvelopeSchema);

function parseCleanupOnlyInstalled(value: unknown): UnboundInstalledRecordV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const raw = StoredCleanupOnlyInstalledSchema.parse(value);
    const identity = raw.identity;
    const directoryKey = assertBoundedId(raw.directoryKey);
    if (deriveVoiceModelPackDirectoryKeyV1(identity) !== directoryKey) return null;
    return Object.freeze({ identity: Object.freeze(identity), directoryKey });
  } catch {
    return null;
  }
}

function parseLegacyCleanupOnlyInstalled(value: unknown): UnboundInstalledRecordV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  // This is deliberately a cleanup locator, not an old metadata reader: old
  // digest-bound state never becomes loadable or license-authoritative again.
  const obsoleteMaterialization = raw.artifactBinding;
  const hasObsoleteGenerationBinding = Boolean(
    obsoleteMaterialization
    && typeof obsoleteMaterialization === 'object'
    && !Array.isArray(obsoleteMaterialization)
    && (obsoleteMaterialization as Record<string, unknown>).kind === 'materialization'
    && typeof (obsoleteMaterialization as Record<string, unknown>).immutableGenerationId === 'string',
  );
  if (
    raw.schemaVersion !== 1
    || (!Object.hasOwn(raw, 'pluginSourceDigest') && !hasObsoleteGenerationBinding)
  ) return null;
  return parseCleanupOnlyInstalled({ identity: raw.identity, directoryKey: raw.directoryKey });
}

export function parseInstalledVoiceModelPackMetadataV1(value: unknown): InstalledVoiceModelPackMetadataV1 {
  // Input admission retains the binding owner's own-data checks before Zod projects it.
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'artifactBinding')) {
    parseVoiceModelPackArtifactBindingV1((value as Record<string, unknown>).artifactBinding);
  }
  try {
    return InstalledVoiceModelPackMetadataV1Schema.parse(value);
  } catch (error) {
    if (error instanceof z.core.$ZodError) throw new Error('voice_model_pack_state_invalid');
    throw error;
  }
}

export function parseStoredInstalledVoiceModelPackMetadataV1(value: unknown): InstalledVoiceModelPackMetadataV1 {
  return StoredInstalledVoiceModelPackMetadataV1Schema.parse(value);
}

function parseAcceptedLicense(value: unknown): AcceptedLicenseRecordV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const raw = StoredAcceptedLicenseSchema.parse(value);
    return Object.freeze({
      accountId: assertBoundedId(raw.accountId),
      executionHost: 'daemon',
      hostId: assertBoundedId(raw.hostId),
      pluginId: raw.pluginId,
      packId: raw.packId,
      packVersion: assertBoundedId(raw.packVersion),
      licenseId: assertBoundedId(raw.licenseId),
      licenseSourceUrl: assertHttpsUrl(raw.licenseSourceUrl),
      licenseTextDigest: assertDigest(raw.licenseTextDigest),
      artifactBinding: parseVoiceModelPackArtifactBindingV1(raw.artifactBinding),
      acceptedAtMs: assertNonNegativeSafeInteger(raw.acceptedAtMs),
    });
  } catch {
    return null;
  }
}

async function readBoundedJson(path: string): Promise<unknown | null> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (info.size > STATE_MAX_ENCODED_BYTES) throw new Error('voice_model_pack_state_invalid');
    const bytes = Buffer.alloc(STATE_MAX_ENCODED_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const result = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead > STATE_MAX_ENCODED_BYTES) throw new Error('voice_model_pack_state_invalid');
    try {
      return JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')) as unknown;
    } catch {
      throw new Error('voice_model_pack_state_invalid');
    }
  } finally {
    await handle.close();
  }
}

function parseState(params: Readonly<{
  raw: unknown;
  accountId: string;
  machineId: string;
}>): DaemonPublicVoiceModelPackStateV1 {
  if (!params.raw || typeof params.raw !== 'object' || Array.isArray(params.raw)) {
    throw new Error('voice_model_pack_state_invalid');
  }
  const raw = StoredStateEnvelopeSchema.parse(params.raw);
  if (raw.schemaVersion !== 1) throw new Error('voice_model_pack_state_invalid');
  if (raw.accountId !== params.accountId || raw.machineId !== params.machineId) {
    throw new Error('voice_model_pack_state_scope_mismatch');
  }
  if (!Array.isArray(raw.installed) || !Array.isArray(raw.licenseAcceptances)) {
    throw new Error('voice_model_pack_state_invalid');
  }
  if (raw.installed.length > STATE_MAX_RECORDS || raw.licenseAcceptances.length > STATE_MAX_RECORDS) {
    throw new Error('voice_model_pack_state_invalid');
  }
  const installed: InstalledVoiceModelPackMetadataV1[] = [];
  const unboundInstalled: UnboundInstalledRecordV1[] = [];
  for (const candidate of raw.installed) {
    try {
      installed.push(parseStoredInstalledVoiceModelPackMetadataV1(candidate));
    } catch {
      const cleanupOnly = parseLegacyCleanupOnlyInstalled(candidate);
      if (!cleanupOnly) throw new Error('voice_model_pack_state_invalid');
      unboundInstalled.push(cleanupOnly);
    }
  }
  if (raw.unboundInstalled !== undefined) {
    if (!Array.isArray(raw.unboundInstalled) || raw.unboundInstalled.length > STATE_MAX_RECORDS) {
      throw new Error('voice_model_pack_state_invalid');
    }
    for (const candidate of raw.unboundInstalled) {
      const cleanupOnly = parseCleanupOnlyInstalled(candidate);
      if (!cleanupOnly) throw new Error('voice_model_pack_state_invalid');
      unboundInstalled.push(cleanupOnly);
    }
  }
  const installedIdentities = new Set<string>();
  for (const record of [...installed, ...unboundInstalled]) {
    const key = JSON.stringify([record.identity.pluginId, record.identity.packId]);
    if (installedIdentities.has(key)) throw new Error('voice_model_pack_state_duplicate_identity');
    installedIdentities.add(key);
  }
  const accepted: AcceptedLicenseRecordV1[] = [];
  const unbound: unknown[] = Array.isArray(raw.unboundLicenseAcceptances)
    ? raw.unboundLicenseAcceptances.slice(0, STATE_MAX_RECORDS)
    : [];
  for (const candidate of raw.licenseAcceptances) {
    const parsed = parseAcceptedLicense(candidate);
    if (parsed && parsed.accountId === params.accountId && parsed.hostId === params.machineId) accepted.push(parsed);
    else if (unbound.length < STATE_MAX_RECORDS) unbound.push(structuredClone(candidate));
  }
  return Object.freeze({
    schemaVersion: 1,
    accountId: params.accountId,
    machineId: params.machineId,
    installed: Object.freeze(installed),
    licenseAcceptances: Object.freeze(accepted),
    unboundInstalled: Object.freeze(unboundInstalled),
    unboundLicenseAcceptances: Object.freeze(unbound),
  });
}

function emptyState(accountId: string, machineId: string): DaemonPublicVoiceModelPackStateV1 {
  return Object.freeze({
    schemaVersion: 1,
    accountId,
    machineId,
    installed: Object.freeze([]),
    licenseAcceptances: Object.freeze([]),
    unboundInstalled: Object.freeze([]),
    unboundLicenseAcceptances: Object.freeze([]),
  });
}

async function ensurePrivateParent(path: string): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const info = await lstat(parent);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('voice_model_pack_state_parent_invalid');
  if (process.platform !== 'win32') await chmod(parent, 0o700);
}

export function createDaemonPublicVoiceModelPackStateStore(params: Readonly<{
  stateFilePath: string;
  accountId: string;
  machineId: string;
}>): Readonly<{
  read(): Promise<DaemonPublicVoiceModelPackStateV1>;
  recordInstalled(metadata: InstalledVoiceModelPackMetadataV1, options?: Readonly<{ beforeEffect?: () => Promise<void> }>): Promise<void>;
  recordLoaded(identity: VoiceModelPackIdentityV1, lastUsedAt: number): Promise<boolean>;
  removeInstalled(identity: VoiceModelPackIdentityV1, options?: Readonly<{ beforeEffect?: () => Promise<void> }>): Promise<boolean>;
  acceptLicense(input: Readonly<{
    identity: VoiceModelPackIdentityV1;
    packVersion: string;
    licenseId: string;
    licenseSourceUrl: string;
    licenseTextDigest: string;
    artifactBinding: VoiceModelPackArtifactBindingV1;
    acceptedAtMs: number;
  }>): Promise<void>;
  findAcceptedLicense(input: Readonly<{
    identity: VoiceModelPackIdentityV1;
    packVersion: string;
    licenseId: string;
    licenseSourceUrl: string;
    licenseTextDigest: string;
    artifactBinding: VoiceModelPackArtifactBindingV1;
  }>): Promise<AcceptedLicenseRecordV1 | undefined>;
}> {
  const accountId = assertBoundedId(params.accountId);
  const machineId = assertBoundedId(params.machineId);
  let memory: DaemonPublicVoiceModelPackStateV1 | undefined;
  let tail: Promise<void> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation, operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function loadUnlocked(): Promise<DaemonPublicVoiceModelPackStateV1> {
    if (memory) return memory;
    const raw = await readBoundedJson(params.stateFilePath);
    memory = raw === null ? emptyState(accountId, machineId) : parseState({ raw, accountId, machineId });
    return memory;
  }

  async function commitUnlocked(next: DaemonPublicVoiceModelPackStateV1, beforeEffect?: () => Promise<void>): Promise<void> {
    await ensurePrivateParent(params.stateFilePath);
    await beforeEffect?.();
    await writeJsonAtomic(params.stateFilePath, next);
    memory = next;
  }

  const licenseKey = (record: Readonly<{
    pluginId: string;
    packId: string;
    packVersion: string;
    licenseId: string;
    licenseSourceUrl: string;
    licenseTextDigest: string;
    artifactBinding: VoiceModelPackArtifactBindingV1;
  }>) => JSON.stringify([
    record.pluginId,
    record.packId,
    record.packVersion,
    record.licenseId,
    record.licenseSourceUrl,
    normalizeVoiceModelPackSha256DigestV1(record.licenseTextDigest),
    parseVoiceModelPackArtifactBindingV1(record.artifactBinding),
  ]);

  return {
    read: () => enqueue(async () => structuredClone(await loadUnlocked())),
    recordInstalled: (metadata, options) => enqueue(async () => {
      const parsed = parseInstalledVoiceModelPackMetadataV1(metadata);
      const current = await loadUnlocked();
      const installed = current.installed.filter((candidate) => (
        candidate.identity.pluginId !== parsed.identity.pluginId
        || candidate.identity.packId !== parsed.identity.packId
      ));
      installed.push(parsed);
      if (installed.length > STATE_MAX_RECORDS) throw new Error('voice_model_pack_state_record_limit_exceeded');
      const unboundInstalled = current.unboundInstalled.filter((candidate) => (
        candidate.identity.pluginId !== parsed.identity.pluginId
        || candidate.identity.packId !== parsed.identity.packId
      ));
      await commitUnlocked(Object.freeze({
        ...current,
        installed: Object.freeze(installed),
        unboundInstalled: Object.freeze(unboundInstalled),
      }), options?.beforeEffect);
    }),
    recordLoaded: (input, lastUsedAt) => enqueue(async () => {
      const identity = VoiceModelPackIdentityV1Schema.parse(input);
      const at = assertNonNegativeSafeInteger(lastUsedAt);
      const current = await loadUnlocked();
      const index = current.installed.findIndex((candidate) => (
        candidate.identity.pluginId === identity.pluginId
        && candidate.identity.packId === identity.packId
      ));
      // A usage observation cannot recreate an install removed through its owner.
      if (index === -1 || current.installed[index]!.lastUsedAt === at) return false;
      const installed = [...current.installed];
      installed[index] = Object.freeze({ ...installed[index]!, lastUsedAt: at });
      await commitUnlocked(Object.freeze({ ...current, installed: Object.freeze(installed) }));
      return true;
    }),
    removeInstalled: (input, options) => enqueue(async () => {
      const identity = VoiceModelPackIdentityV1Schema.parse(input);
      const current = await loadUnlocked();
      const installed = current.installed.filter((candidate) => (
        candidate.identity.pluginId !== identity.pluginId
        || candidate.identity.packId !== identity.packId
      ));
      const unboundInstalled = current.unboundInstalled.filter((candidate) => (
        candidate.identity.pluginId !== identity.pluginId
        || candidate.identity.packId !== identity.packId
      ));
      if (
        installed.length === current.installed.length
        && unboundInstalled.length === current.unboundInstalled.length
      ) return false;
      await commitUnlocked(Object.freeze({
        ...current,
        installed: Object.freeze(installed),
        unboundInstalled: Object.freeze(unboundInstalled),
      }), options?.beforeEffect);
      return true;
    }),
    acceptLicense: (input) => enqueue(async () => {
      const identity = VoiceModelPackIdentityV1Schema.parse(input.identity);
      const record: AcceptedLicenseRecordV1 = Object.freeze({
        accountId,
        executionHost: 'daemon',
        hostId: machineId,
        pluginId: identity.pluginId,
        packId: identity.packId,
        packVersion: assertBoundedId(input.packVersion),
        licenseId: assertBoundedId(input.licenseId),
        licenseSourceUrl: assertHttpsUrl(input.licenseSourceUrl),
        licenseTextDigest: assertDigest(input.licenseTextDigest),
        artifactBinding: parseVoiceModelPackArtifactBindingV1(input.artifactBinding),
        acceptedAtMs: assertNonNegativeSafeInteger(input.acceptedAtMs),
      });
      const current = await loadUnlocked();
      const key = licenseKey(record);
      const accepted = current.licenseAcceptances.filter((candidate) => licenseKey(candidate) !== key);
      accepted.push(record);
      if (accepted.length > STATE_MAX_RECORDS) throw new Error('voice_model_pack_state_record_limit_exceeded');
      await commitUnlocked(Object.freeze({ ...current, licenseAcceptances: Object.freeze(accepted) }));
    }),
    findAcceptedLicense: (input) => enqueue(async () => {
      const identity = VoiceModelPackIdentityV1Schema.parse(input.identity);
      const key = licenseKey({
        pluginId: identity.pluginId,
        packId: identity.packId,
        packVersion: assertBoundedId(input.packVersion),
        licenseId: assertBoundedId(input.licenseId),
        licenseSourceUrl: assertHttpsUrl(input.licenseSourceUrl),
        licenseTextDigest: assertDigest(input.licenseTextDigest),
        artifactBinding: parseVoiceModelPackArtifactBindingV1(input.artifactBinding),
      });
      const current = await loadUnlocked();
      return structuredClone(current.licenseAcceptances.find((candidate) => licenseKey(candidate) === key));
    }),
  };
}
