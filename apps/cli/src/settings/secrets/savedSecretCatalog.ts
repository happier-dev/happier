import { createHash } from 'node:crypto';
import type { PluginSecretSourceAcquisitionV1 } from '@happier-dev/plugin-sdk';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readAccountSettingsSecretValue, type AccountSettingsSecretReadCustody } from './settingsSecretsKey';
import { SecretStringV1Schema } from '@happier-dev/protocol/crypto/settingsSecretStringSchemasV1';
import type { SavedSecretImportSourceV1, SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSavedSecretCatalogFingerprintV1, parseSavedSecretCatalogReferenceV1, projectSavedSecretCatalogCollisionStateV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { SavedSecretOperationAdmissionFailureReasonV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { SavedSecretCatalogResourceV1, SavedSecretResourceContentV1, SavedSecretResourceStoredContentV1, SecretStringV1 } from '@happier-dev/protocol';
import {
  accountSettingsKeysChanged,
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  type ActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from './savedSecretOperationContext';

export type SavedSecretCatalogResourceInputV1 = Omit<SavedSecretCatalogResourceV1, 'storedContent' | 'displayName'> & Readonly<{
  relationship?: 'owner' | 'recipient';
  capabilities?: Readonly<{ use: boolean }>;
  audience?: SavedSecretCatalogEntryV1['audience'];
  /**
   * The Home's projected display name, which is genuinely absent for a retained
   * resource whose stored name is empty. Inventing one here would then disagree
   * with the authenticated payload and reject healthy material as corrupt.
   */
  displayName: string | null;
  storedContent: SavedSecretResourceStoredContentV1 | null;
  resourceDataKey?: Uint8Array;
  resourceKeyFailureCause?: ActionFailureCauseV1;
  deploymentReferenceState?: 'referenced' | 'unreferenced' | 'unavailable';
}>;

export type SavedSecretCatalogState = 'ready' | 'temporarily_unavailable' | 'disabled';

/** Transient migration outcome, independent of usable resource material. */
export type SavedSecretLegacyImportResultV1 =
  | Readonly<{ status: 'complete'; sourceSettingsVersion?: number;
      /** Older secrets this Account can't open. They hold up nothing else, and their old copy is untouched. */
      unreadable?: readonly SavedSecretUnreadableImportV1[];
      verifiedReferences?: readonly Readonly<{ source: SavedSecretImportSourceV1; resourceRef: string; revision: number }>[] }>
  | Readonly<{ status: 'pending'; reason: 'source-unavailable' | 'source-uncharacterized' | 'conflict' | 'outcome-unknown' | 'history-pending' }>;

export type SavedSecretDestinationRevisionsV1 =
  | Readonly<{
      status: 'ready';
      resourcesByRef: ReadonlyMap<string, Readonly<{ resourceId: string; revision: number }>>;
    }>
  | Readonly<{ status: 'partial' | 'unavailable' }>;

export type SavedSecretResolutionV1 =
  | Readonly<{
      status: 'ready';
      value: string;
      fingerprint: string;
      source: 'personal' | 'shared_resource';
    }>
  | Readonly<{
      status: 'missing'
        | 'temporarily_unavailable'
        | 'forbidden'
        | 'repair_required'
        | 'deleted'
        | 'mode_incompatible'
        | 'corrupt';
      sourceFailure?: Omit<Extract<PluginSecretSourceAcquisitionV1, { ok: false }>, 'ok'>;
      failureCause?: ActionFailureCauseV1;
    }>;

export type SavedSecretResolutionFailureStatusV1 = Exclude<
  SavedSecretResolutionV1,
  { status: 'ready' }
>['status'];

/** Material captured only for the selected references in one admitted operation. */
export type SavedSecretExternalAcquisitionV1 =
  | Readonly<{ status: 'ready'; value: string }>
  | Exclude<SavedSecretResolutionV1, { status: 'ready' }>;
export type SavedSecretExternalAcquisitionsV1 = ReadonlyMap<string, SavedSecretExternalAcquisitionV1>;

export type SavedSecretContentResolutionV1 =
  | Readonly<{ status: 'ready'; content: SavedSecretResourceContentV1; fingerprint: string; source: 'personal' | 'shared_resource' }>
  | Exclude<SavedSecretResolutionV1, { status: 'ready' }>;

/** The wire vocabulary is Protocol-owned so Provider refusals can carry it unchanged. */
export type SavedSecretOperationAdmissionFailureReason = SavedSecretOperationAdmissionFailureReasonV1;

/** One status/reason vocabulary for hydration and exact launch materialization. */
export function savedSecretOperationAdmissionReason(status: SavedSecretResolutionFailureStatusV1): SavedSecretOperationAdmissionFailureReason {
  switch (status) {
    case 'missing': return 'reference_missing';
    case 'temporarily_unavailable': return 'reference_unavailable';
    case 'forbidden': return 'reference_forbidden';
    case 'deleted': return 'reference_deleted';
    case 'mode_incompatible': return 'reference_mode_incompatible';
    case 'repair_required': return 'reference_repair_required';
    case 'corrupt': return 'reference_corrupt';
  }
}

export function savedSecretOperationAdmissionStatus(reason: SavedSecretOperationAdmissionFailureReason): SavedSecretResolutionFailureStatusV1 {
  switch (reason) {
    case 'reference_missing': return 'missing';
    case 'reference_unavailable': return 'temporarily_unavailable';
    case 'reference_forbidden': return 'forbidden';
    case 'reference_deleted': return 'deleted';
    case 'reference_mode_incompatible': return 'mode_incompatible';
    case 'reference_repair_required': case 'reference_stale': case 'reference_collision_migration_required': return 'repair_required';
    case 'reference_corrupt': return 'corrupt';
  }
}

/**
 * Typed launch/materialization refusal for an explicitly configured Saved
 * Secret reference. Adapters add only their usage location; the catalog's
 * status remains the canonical reason and is never translated to generic
 * "missing" text.
 */
export class SavedSecretResolutionError extends Error {
  readonly code = 'saved_secret_resolution_failed' as const;
  readonly status: SavedSecretResolutionFailureStatusV1;
  readonly reference: string;
  readonly consumer: string;
  readonly field: string;

  constructor(input: Readonly<{
    status: SavedSecretResolutionFailureStatusV1;
    reference: string;
    consumer: string;
    field: string;
  }>) {
    super(`Saved Secret ${input.status} while materializing ${input.consumer} ${input.field}`);
    this.name = 'SavedSecretResolutionError';
    this.status = input.status;
    this.reference = input.reference;
    this.consumer = input.consumer;
    this.field = input.field;
  }
}

export type SavedSecretInspectionV1 =
  | Readonly<{
      status: 'ready';
      fingerprint: string;
      /** Catalog revision only; the private fingerprint still owns material recheck. */
      catalogFingerprint: string | null;
      source: 'personal' | 'shared_resource';
      /** Whose secret this is. A resource row without the fact is not the reader's. */
      relationship: 'owner' | 'recipient';
      kind: 'apiKey' | 'token' | 'password' | 'other' | null;
      storage: 'settings_plain' | 'settings_encrypted' | 'resource_plain' | 'resource_e2ee';
    }>
  | Exclude<SavedSecretResolutionV1, { status: 'ready' }>;

/** Authenticated display facts, without secret material or private fingerprints. */
export type SavedSecretDescriptionV1 =
  | Readonly<{ status: 'ready'; source: 'personal' | 'shared_resource'; displayName: string | null }>
  | Exclude<SavedSecretResolutionV1, { status: 'ready' }>;

export type SavedSecretMaterializerV1 = Readonly<{
  inspect: (ref: string) => SavedSecretInspectionV1;
  describe: (ref: string) => SavedSecretDescriptionV1;
  resolve: (ref: string) => SavedSecretResolutionV1;
  resolveContent: (ref: string) => SavedSecretContentResolutionV1;
  recheck: (ref: string, fingerprint: string) => SavedSecretResolutionV1;
  matchesSharedResourceRevision: (ref: string, revision: number) => boolean;
  readSharedResourceRevisionRefusal: (ref: string, revision: number) => 'reference_forbidden' | 'reference_stale' | null;
}>;

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

type PersonalSavedSecretMaterial = Readonly<{
  secret: SecretStringV1;
  name: string | null;
  kind: 'apiKey' | 'token' | 'password' | 'other' | null;
  updatedAt: number | null;
}>;

function readPersonalSecrets(settingsLike: unknown): ReadonlyMap<string, PersonalSavedSecretMaterial> {
  const raw = isRecord(settingsLike) && Array.isArray(settingsLike.secrets)
    ? settingsLike.secrets
    : [];
  const out = new Map<string, PersonalSavedSecretMaterial>();
  for (const candidate of raw) {
    if (!isRecord(candidate) || typeof candidate.id !== 'string') continue;
    const parsed = SecretStringV1Schema.safeParse(candidate.encryptedValue);
    if (!parsed.success) continue;
    const kind = candidate.kind === 'apiKey'
      || candidate.kind === 'token'
      || candidate.kind === 'password'
      || candidate.kind === 'other'
      ? candidate.kind
      : null;
    out.set(candidate.id, {
      secret: parsed.data,
      name: typeof candidate.name === 'string' ? candidate.name : null,
      kind,
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : null,
    });
  }
  return out;
}

/**
 * Creates the one process-local Saved Secret resolver used by consumers. It
 * never fetches over HTTP or returns a server-side reveal; callers provide the
 * current Account-scoped catalog snapshot and existing settings read keys.
 */
export function createSavedSecretMaterializerV1(input: Readonly<{
  accountSettings: unknown;
  resources: readonly SavedSecretCatalogResourceInputV1[] | undefined;
  resourceCatalogState: SavedSecretCatalogState | undefined;
  /** Captured invocation publication; async grant checks happen at its effect owner. */
  isCurrent?: () => boolean;
  /** Host-private, already authenticated installation contents for this exact admitted catalog. */
  openedInstallationContents?: ReadonlyMap<string, SavedSecretResourceContentV1>;
  externalAcquisitions?: SavedSecretExternalAcquisitionsV1;
  /** Enable only for a materializer confined to one credential acquisition. */
  reuseOpenedContents?: boolean;
}> & AccountSettingsSecretReadCustody): SavedSecretMaterializerV1 {
  const personal = readPersonalSecrets(input.accountSettings);
  const resources = new Map(input.resources?.map((resource) => [resource.resourceId, resource]) ?? []);
  const resourceCatalogState = input.resourceCatalogState;
  const collisionState = projectSavedSecretCatalogCollisionStateV1(
    isRecord(input.accountSettings) && Array.isArray(input.accountSettings.secrets)
      ? input.accountSettings.secrets
      : [],
  );
  const collidingPersonalRefs = new Set(collisionState.collisions.map((collision) => collision.ref));

  const inspect = (ref: string): SavedSecretInspectionV1 => {
    // A process-local materializer cannot retain private material after its
    // admitted Account/catalog snapshot is withdrawn, replaced or retired.
    // The caller reopens the current snapshot through this same owner.
    if (input.isCurrent?.() === false) return { status: 'temporarily_unavailable' };
    const personalMaterial = personal.get(ref);
    if (personalMaterial) {
      return {
        status: 'ready',
        fingerprint: `saved-secret-record:v1:${digest({
          kind: 'personal',
          ref,
          encryptedValue: personalMaterial.secret,
          secretKind: personalMaterial.kind,
          updatedAt: personalMaterial.updatedAt,
        })}`,
        source: 'personal',
        relationship: 'owner',
        catalogFingerprint: formatSavedSecretCatalogFingerprintV1({ ref, source: 'personal', revision: personalMaterial.updatedAt }),
        kind: personalMaterial.kind,
        storage: personalMaterial.secret.encryptedValue ? 'settings_encrypted' : 'settings_plain',
      };
    }
    if (collidingPersonalRefs.has(ref)) return { status: 'corrupt' };
    const parsed = parseSavedSecretCatalogReferenceV1(ref);
    if (!parsed) return { status: 'missing' };
    if (parsed.kind === 'personal') return { status: 'missing' };
    if (resourceCatalogState === 'temporarily_unavailable' || resourceCatalogState === 'disabled') {
      return { status: 'temporarily_unavailable' };
    }
    const resource = resources.get(parsed.id);
    if (!resource) {
      return resourceCatalogState === 'ready'
        ? { status: 'forbidden' }
        : { status: 'temporarily_unavailable' };
    }
    if (resource.capabilities?.use === false) return { status: 'forbidden' };
    if (resource.materialStatus !== 'ready') {
      switch (resource.materialStatus) {
        case 'preparing_encrypted_access':
        case 'temporarily_unavailable':
          return { status: 'temporarily_unavailable' };
        case 'recipient_mode_unsupported':
          return { status: 'mode_incompatible' };
        case 'access_removed':
          return { status: 'forbidden' };
        case 'deleted':
          return { status: 'deleted' };
        case 'update_required':
          return { status: 'repair_required' };
      }
    }
    const installedContent = input.isCurrent ? input.openedInstallationContents?.get(resource.resourceId) : undefined;
    if (!installedContent && resource.encryptionMode === 'e2ee' && !resource.resourceDataKey) {
      return {
        status: 'temporarily_unavailable',
        ...(resource.resourceKeyFailureCause ? { failureCause: resource.resourceKeyFailureCause } : {}),
      };
    }
    if (!installedContent && !resource.storedContent) return { status: 'corrupt' };
    return {
      status: 'ready',
      fingerprint: `saved-secret-record:v1:${digest({
        kind: 'shared_resource',
        ref,
        revision: resource.revision,
        storedContent: resource.storedContent,
      })}`,
      source: 'shared_resource',
      relationship: resource.relationship === 'owner' ? 'owner' : 'recipient',
      catalogFingerprint: formatSavedSecretCatalogFingerprintV1({ ref, source: 'shared_resource', revision: resource.revision }),
      kind: resource.kind,
      storage: resource.encryptionMode === 'plain' ? 'resource_plain' : 'resource_e2ee',
    };
  };

  const openedContents = input.reuseOpenedContents
    ? new Map<string, Extract<SavedSecretContentResolutionV1, { status: 'ready' }>>()
    : undefined;
  const openContent = (ref: string, inspected: Extract<SavedSecretInspectionV1, { status: 'ready' }>): SavedSecretContentResolutionV1 => {
    if (inspected.source === 'personal') {
      const material = personal.get(ref)!;
      const value = readAccountSettingsSecretValue(material.secret, input);
      if (value === null) return { status: 'temporarily_unavailable' };
      return {
        status: 'ready',
        content: { v: 1, name: material.name ?? '', kind: material.kind ?? 'other', value },
        fingerprint: inspected.fingerprint,
        source: 'personal',
      };
    }

    const parsed = parseSavedSecretCatalogReferenceV1(ref)!;
    if (parsed.kind !== 'shared_resource') return { status: 'missing' };
    const resource = resources.get(parsed.id);
    if (!resource) return { status: 'missing' };
    const installedContent = input.isCurrent ? input.openedInstallationContents?.get(resource.resourceId) : undefined;
    if (!installedContent && !resource.storedContent) return { status: 'corrupt' };
    const content = installedContent ?? (resource.encryptionMode === 'plain'
      ? openSavedSecretResourceStoredContentV1({
        resourceId: resource.resourceId,
        mode: 'plain',
        storedContent: resource.storedContent!,
      })
      : resource.resourceDataKey
        ? openSavedSecretResourceStoredContentV1({
          resourceId: resource.resourceId,
          mode: 'e2ee',
          storedContent: resource.storedContent!,
          resourceDataKey: resource.resourceDataKey,
        })
        : null);
    if (!content) return { status: 'corrupt' };
    // The Home projects display metadata separately so an encrypted resource
    // remains identifiable while access is preparing. Once opened, the
    // authenticated payload must agree with that projection; otherwise a
    // stale or tampered snapshot must never be materialized. An absent
    // projected name states nothing to contradict, so it is not a mismatch.
    if ((resource.displayName !== null && content.name !== resource.displayName)
      || content.kind !== resource.kind) {
      return { status: 'corrupt' };
    }
    return {
      status: 'ready',
      content,
      fingerprint: inspected.fingerprint,
      source: 'shared_resource',
    };
  };

  const resolveContent = (ref: string): SavedSecretContentResolutionV1 => {
    const inspected = inspect(ref);
    if (inspected.status !== 'ready') return inspected;
    const opened = openedContents?.get(ref);
    if (opened) return opened;
    const resolved = openContent(ref, inspected);
    if (resolved.status === 'ready') openedContents?.set(ref, resolved);
    return resolved;
  };

  const resolve = (ref: string): SavedSecretResolutionV1 => {
    const resolved = resolveContent(ref);
    if (resolved.status !== 'ready') return resolved;
    if (resolved.content.v !== 1) {
      if (resolved.content.source.kind !== 'external') return { status: 'mode_incompatible' };
      const acquisition = input.externalAcquisitions?.get(ref);
      if (!acquisition) return { status: 'temporarily_unavailable' };
      return acquisition.status === 'ready'
        ? { status: 'ready', value: acquisition.value, source: resolved.source, fingerprint: resolved.fingerprint }
        : acquisition;
    }
    const { content, ...metadata } = resolved;
    return { ...metadata, value: content.value };
  };

  const matchesSharedResourceRevision = (ref: string, revision: number): boolean => {
    if (input.isCurrent?.() === false || collidingPersonalRefs.has(ref)) return false;
    const parsed = parseSavedSecretCatalogReferenceV1(ref);
    return parsed?.kind === 'shared_resource' && resources.get(parsed.id)?.revision === revision;
  };

  return {
    inspect,
    resolve,
    resolveContent,
    describe: (ref) => {
      // Resolve owns lifetime, mode and authenticated resource-metadata admission.
      // Only its safe display projection escapes this API; material stays transient.
      const resolved = resolveContent(ref);
      if (resolved.status !== 'ready') return resolved;
      const parsed = parseSavedSecretCatalogReferenceV1(ref);
      const displayName = resolved.source === 'personal'
        ? personal.get(ref)?.name ?? null
        : parsed?.kind === 'shared_resource' ? resources.get(parsed.id)?.displayName ?? null : null;
      return { status: 'ready', source: resolved.source, displayName };
    },
    matchesSharedResourceRevision,
    readSharedResourceRevisionRefusal: (ref, revision) => {
      if (matchesSharedResourceRevision(ref, revision)) return null;
      // The current Home catalog can omit a withdrawn resource entirely.
      return inspect(ref).status === 'forbidden' ? 'reference_forbidden' : 'reference_stale';
    },
    recheck: (ref, fingerprint) => {
      const resolved = resolve(ref);
      return resolved.status === 'ready' && resolved.fingerprint !== fingerprint
        ? { status: 'repair_required' }
        : resolved;
    },
  };
}

const savedSecretSettingsKeys = {
  settings: ['secrets'],
  facets: ['savedSecretResources', 'savedSecretCatalogState'],
} as const;

export function createSavedSecretMaterializerFromSnapshotV1(
  snapshot: ActiveAccountSettingsSnapshot,
  input?: Readonly<{ isCurrent?: () => boolean; operationContext?: SavedSecretOperationContextV1;
    externalAcquisitions?: SavedSecretExternalAcquisitionsV1;
    openedInstallationContents?: ReadonlyMap<string, SavedSecretResourceContentV1>;
    reuseOpenedContents?: boolean }>,
): SavedSecretMaterializerV1 {
  const capturedActiveSnapshot = getActiveAccountSettingsSnapshot() === snapshot ? snapshot : null;
  const activeLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const operationContext = input?.operationContext;
  const isCurrent = input?.isCurrent ?? (operationContext
    ? () => !accountSettingsKeysChanged(snapshot, operationContext.readSnapshot(), savedSecretSettingsKeys)
    : () => capturedActiveSnapshot === null
    || (!accountSettingsKeysChanged(capturedActiveSnapshot, getActiveAccountSettingsSnapshot(), savedSecretSettingsKeys)
      && getActiveAccountSettingsSnapshotLifetimeToken() === activeLifetimeToken));
  return createSavedSecretMaterializerV1({
    accountSettings: snapshot.settings,
    settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
    settingsCurrentSecretReader: snapshot.settingsCurrentSecretReader,
    resources: snapshot.savedSecretResources ?? [],
    resourceCatalogState: snapshot.savedSecretCatalogState,
    isCurrent,
    ...(input?.externalAcquisitions ? { externalAcquisitions: input.externalAcquisitions } : {}),
    ...(input?.reuseOpenedContents ? { reuseOpenedContents: true } : {}),
    ...(input?.openedInstallationContents ? { openedInstallationContents: input.openedInstallationContents } : {}),
  });
}

/**
 * Value-free destination facts for exact reference transfer admission. The
 * operation's existing catalog refresh owns authorization; this projection
 * never substitutes a personal Settings revision or opens credential bytes.
 */
export function readSavedSecretRevisionsFromSnapshotV1(
  snapshot: ActiveAccountSettingsSnapshot | null,
  refs: readonly string[],
  input?: Readonly<{ isCurrent?: () => boolean; operationContext?: SavedSecretOperationContextV1 }>,
): SavedSecretDestinationRevisionsV1 {
  const resourcesByRef = new Map<string, Readonly<{ resourceId: string; revision: number }>>();
  if (refs.length === 0) return { status: 'ready', resourcesByRef };
  if (!snapshot || !(input?.isCurrent ? input.isCurrent()
    : !accountSettingsKeysChanged(snapshot, input?.operationContext
      ? input.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot(), savedSecretSettingsKeys))
    || snapshot.savedSecretCatalogState !== 'ready' || !snapshot.savedSecretResources) {
    return { status: 'unavailable' };
  }
  const collisions = new Set(projectSavedSecretCatalogCollisionStateV1(snapshot.settings.secrets)
    .collisions.map((collision) => collision.ref));
  const resourcesById = new Map<string, SavedSecretCatalogResourceInputV1>();
  const duplicateIds = new Set<string>();
  for (const resource of snapshot.savedSecretResources) {
    if (resourcesById.has(resource.resourceId)) duplicateIds.add(resource.resourceId);
    resourcesById.set(resource.resourceId, resource);
  }
  for (const ref of refs) {
    const parsed = parseSavedSecretCatalogReferenceV1(ref);
    if (!parsed || parsed.kind !== 'shared_resource' || collisions.has(ref)) return { status: 'partial' };
    const resource = resourcesById.get(parsed.id);
    if (!resource || duplicateIds.has(parsed.id) || resource.materialStatus !== 'ready'
      || !Number.isSafeInteger(resource.revision) || resource.revision <= 0) {
      return { status: 'partial' };
    }
    resourcesByRef.set(ref, Object.freeze({ resourceId: parsed.id, revision: resource.revision }));
  }
  return { status: 'ready', resourcesByRef };
}
