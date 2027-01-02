import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';

import axios from '@/api/client/credentialAxios';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, isHomeRefusalBody, readServerRefusalCode } from '@/api/client/httpStatusError';

import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { openResourceDataKey, ResourceDataKeyUnavailableError, withSavedSecretOwnerKeys } from '@/api/encryption/resourceDataKey';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKeyRead';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { PairingContentRelinkRequiredError } from "@happier-dev/protocol/crypto/pairingProvisioning";

import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1, type SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { buildSavedSecretResourceMaterialReadPartsV1, SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1,
  SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import type { SavedSecretResourceContentV1, SavedSecretResourceMaterialV1, SecretReferenceOverlayV1 } from '@happier-dev/protocol';
import { SAVED_SECRET_VAULT_READ_PHASE_V1 } from '@happier-dev/protocol/plugins/contributions/secretSources';
import type { RestrictedStartSecretRevisionsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { openSavedSecretResourceStoredContentV1, recognizesOwnedSavedSecretIdV1, type SavedSecretExternalSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { isMachineCliSignIn, readStoredCredentials, type StoredCredentials } from '@/persistence';

import { commitActiveSavedSecretCatalog, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, resolveActiveSavedSecretCatalogCollisionState, withdrawActiveSavedSecretCatalog, type ActiveAccountSettingsSnapshot } from "@/settings/accountSettings/activeAccountSettingsSnapshot";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createSavedSecretMaterializerFromSnapshotV1, savedSecretOperationAdmissionReason, type SavedSecretOperationAdmissionFailureReason, type SavedSecretCatalogResourceInputV1, type SavedSecretCatalogState } from "./savedSecretCatalog";
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { SavedSecretSourceReaderV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import { MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import type { SavedSecretExternalAcquisitionV1, SavedSecretMaterializerV1 } from './savedSecretCatalog';

const savedSecretMaterialsAnswer = answerReader(SavedSecretResourceMaterialsResponseV1Schema);

export type HydratedSavedSecretCatalog = Readonly<{
  resources: readonly SavedSecretCatalogResourceInputV1[];
  state: Exclude<SavedSecretCatalogState, 'temporarily_unavailable'>;
}>;

export type SavedSecretOperationReferenceV1 = Readonly<{
  ref: string;
  revision?: number;
  /** Optional Profile defaults may be omitted after the same fresh authorization read. */
  required?: boolean;
}>;

export class SavedSecretOperationAdmissionError extends Error {
  readonly reason: SavedSecretOperationAdmissionFailureReason;
  readonly reference: string;
  readonly failureCause?: ActionFailureCauseV1;

  constructor(input: Readonly<{
    reason: SavedSecretOperationAdmissionFailureReason;
    reference: string;
    failureCause?: ActionFailureCauseV1;
  }>) {
    super(`Saved Secret operation reference is ${input.reason}`);
    this.name = 'SavedSecretOperationAdmissionError';
    this.reason = input.reason;
    this.reference = input.reference;
    this.failureCause = input.failureCause;
  }
}

/** Somebody else's computer: its Account must not lend this person a sign-in. */
function isAnotherPersonsMachine(machine: SavedSecretOperationContextV1['machineAdmission']): boolean {
  return Boolean(machine && machine.actorAccountId !== machine.custodianAccountId);
}

/** Native reads and writes share the Machine ingress' existing Manage authority. */
export function assertSavedSecretNativeSourceAccessForOperation(
  machine: SavedSecretOperationContextV1['machineAdmission'], reference = '',
): void {
  if (isAnotherPersonsMachine(machine)
    && machine?.role !== MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1.sharedMachineAccess) {
    throw new SavedSecretOperationAdmissionError({ reason: 'reference_forbidden', reference });
  }
}

type HealthySavedSecretResourceMaterialV1 = Extract<
  SavedSecretResourceMaterialV1,
  Readonly<{ resourceId: string }>
>;

function isHealthySavedSecretResourceMaterialV1(
  row: SavedSecretResourceMaterialV1,
): row is HealthySavedSecretResourceMaterialV1 {
  return 'resourceId' in row;
}

/** The catalog of the Account signed in here, held to the lifetime it is read in. */
function readActiveSavedSecretCatalogOwner(
  credentials: Parameters<typeof resolveAccountSettingsScopeKey>[0],
): Pick<SavedSecretOperationContextV1, 'readSnapshot' | 'commitCatalog' | 'withdrawCatalog'> {
  const scopeKey = getActiveAccountSettingsSnapshot()?.scopeKey;
  if (!scopeKey || scopeKey !== resolveAccountSettingsScopeKey(credentials)) {
    throw new Error('saved_secret_account_snapshot_unavailable');
  }
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  return {
    readSnapshot: getActiveAccountSettingsSnapshot,
    commitCatalog: catalog => commitActiveSavedSecretCatalog({ scopeKey, lifetimeToken, ...catalog }),
    withdrawCatalog: () => withdrawActiveSavedSecretCatalog({ scopeKey, lifetimeToken }),
  };
}

/** Hydrates through the admitted Account publication owner, active or invocation-local. */
export async function hydrateSavedSecretCatalog(input: Readonly<{
  token: string;
  credentials?: StoredCredentials;
  /** Mutations that reuse a resource key must open it with current custody. */
  predecessor?: 'read' | 'exclude';
  ownerRepair?: Readonly<{ revisions: ReadonlyMap<string, number>; assertCurrent(): Promise<void> }>;
  includeReferenceCensus?: boolean;
  /** A finite operation's selected batch: only these rows are read, opened and replaced. */
  resourceIds?: readonly string[];
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
}>): Promise<HydratedSavedSecretCatalog> {
  input.signal?.throwIfAborted();
  const context = input.operationContext;
  if (context && (context.credentials.token !== input.token || !await context.isCurrent(input.signal))) {
    throw new Error('saved_secret_account_lifetime_changed');
  }
  const catalogOwner = context ?? readActiveSavedSecretCatalogOwner(
    input.credentials?.token === input.token ? input.credentials : { token: input.token },
  );
  if (!catalogOwner.readSnapshot()) throw new Error('saved_secret_account_snapshot_unavailable');
  const selected = input.resourceIds;
  const ownerRepair = input.ownerRepair;
  // Keep retained rows in place so an unchanged exact read does not wake catalog consumers.
  const withUnselectedRows = (resources: readonly SavedSecretCatalogResourceInputV1[]) => {
    if (!selected) return resources;
    const previous = catalogOwner.readSnapshot()?.savedSecretResources ?? [];
    const merged = new Map(previous.map(resource => [resource.resourceId, resource]));
    const retiredIds = new Set(selected);
    for (const resource of resources) {
      merged.set(resource.resourceId, resource);
      retiredIds.delete(resource.resourceId);
    }
    for (const id of retiredIds) merged.delete(id);
    return [...merged.values()];
  };
  // Rows merge at the commit itself, so a sibling read that settled meanwhile keeps its rows.
  const commitResources = async (resources: readonly SavedSecretCatalogResourceInputV1[]) => {
    if (input.signal?.aborted || (context && !await context.isCurrent(input.signal))) return false;
    return catalogOwner.commitCatalog({ resources: withUnselectedRows(resources), state: 'ready' });
  };
  // The Home's resource owner authorizes personal and granted material.
  // Teams availability controls Team audiences, not private resource access.
  // The Home's answer decides, not the question: rows other operations were admitted
  // with stay usable until the Home answers that they changed, are gone or are no longer allowed.
  const serverBaseUrl = context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const resources: SavedSecretCatalogResourceInputV1[] = [];
  let settled = false;
  let refusedByHome = false;
  try {
    const parts = buildSavedSecretResourceMaterialReadPartsV1({
      ...(input.includeReferenceCensus ? { includeReferenceCensus: true } : {}),
      ...(selected ? { resourceIds: selected } : {}),
    });
    const selectedIds = selected ? new Set(selected) : null;
    const materialRows: HealthySavedSecretResourceMaterialV1[] = [];
    for (const { query, resourceIds } of parts) {
      const response = await axios.get(`${serverBaseUrl}${SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1}`, {
        headers: {
          Authorization: `Bearer ${input.token}`,
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        },
        signal: input.signal,
        ...(input.includeReferenceCensus || resourceIds ? { params: {
          ...(input.includeReferenceCensus ? { includeReferenceCensus: true } : {}),
          ...(resourceIds ? { resourceIds } : {}),
        }, paramsSerializer: { serialize: () => query } } : {}),
        timeout: 15_000,
        validateStatus: () => true,
      });
      // A proxy's own error page, sent while the Home behind it restarts, says nothing about the keys.
      const homeRefusal = isHomeRefusalBody(response.data);
      if (homeRefusal && response.status === 404 && parts.length === 1) break;
      if (response.status < 200 || response.status >= 300) {
        refusedByHome = homeRefusal && isAuthenticationStatus(response.status);
        const message = `saved_secret_catalog_http_${response.status}`;
        throw isAuthenticationStatus(response.status)
          ? createAuthenticationHttpStatusError(response.status, message, response.data)
          : createHttpStatusError(response.status, message, undefined, readServerRefusalCode(response.data));
      }
      const parsed = savedSecretMaterialsAnswer.parse(response.data);
      // Corrupt rows have repair metadata but no canonical reference or material envelope.
      for (const row of parsed.resources) {
        if (isHealthySavedSecretResourceMaterialV1(row) && (!selectedIds || selectedIds.has(row.resourceId))) {
          materialRows.push(row);
        }
      }
    }
    const credentials = context?.credentials ?? input.credentials ?? (materialRows.length > 0
      ? await readStoredCredentials().catch(() => null) : null);
    const ownerAccountId = credentials && readAccountIdFromToken(credentials.token);
    const openRows = async (
      readOwnerKeys: (resourceId: string) => Promise<readonly Uint8Array[]> = async () => [],
      history?: ResourceDataKeyHistory,
    ) => {
      let accountMode: Promise<'e2ee' | 'plain' | null> | undefined;
      for (const row of materialRows) {
        let resourceDataKey: Uint8Array | null = null;
        let resourceKeyFailureCause: ActionFailureCauseV1 | undefined;
        let materialStatus = row.entry.materialStatus;
        let storedContent = row.storedContent;
        const deferHistoryFailure = (error: unknown) => {
          input.signal?.throwIfAborted();
          resourceKeyFailureCause = projectActionFailureCauseV1(error, 'saved_secret.resource_key_open', { allowUnknownErrorCode: true });
          materialStatus = 'temporarily_unavailable';
          storedContent = null;
        };
        const ownerKeys = storedContent ? await readOwnerKeys(row.resourceId).catch(error => {
          deferHistoryFailure(error);
          return [];
        }) : [];
        input.signal?.throwIfAborted();
        const needProof = ownerKeys.some(key => recognizesOwnedSavedSecretIdV1(key, row.resourceId));
        const openContent = (dataKey?: Uint8Array) => {
          const common = { resourceId: row.resourceId, storedContent, ownerKeys };
          return row.encryptionMode === 'plain' ? openSavedSecretResourceStoredContentV1({ ...common, mode: 'plain' })
            : dataKey ? openSavedSecretResourceStoredContentV1({ ...common, mode: 'e2ee', resourceDataKey: dataKey }) : null;
        };
        if (credentials && needProof && row.encryptionMode === 'plain' && !openContent()) {
          const mode = await (accountMode ??= readAccountEncryptionCurrentnessForRead({
            token: input.token, credentials, serverBaseUrl, signal: input.signal,
          }).then(currentness => currentness.mode, () => null));
          input.signal?.throwIfAborted();
          if (mode !== 'plain') {
            materialStatus = 'temporarily_unavailable';
            storedContent = null;
          }
        }
        if (!resourceKeyFailureCause && row.encryptionMode === 'e2ee' && row.recipientEnvelope && credentials?.token === input.token
          && (!ownerRepair || row.entry.relationship === 'owner' && row.entry.ownerAccountId === ownerAccountId
            && ownerRepair.revisions.get(row.resourceId) === row.entry.revision)) {
          const opened = await openResourceDataKey({
            mode: 'e2ee', dataEncryptionKey: row.recipientEnvelope.encryptedDataKey, credentials, purpose: 'saved-secret',
            history: input.predecessor !== 'exclude' ? history : undefined,
          }).catch(error => {
            if (error instanceof PairingContentRelinkRequiredError || error instanceof ResourceDataKeyUnavailableError) {
              resourceKeyFailureCause = projectActionFailureCauseV1(error, 'saved_secret.resource_key_open', { allowUnknownErrorCode: true });
            } else deferHistoryFailure(error);
            return null;
          });
          if (opened?.mode === 'e2ee') {
            if (needProof && !openContent(opened.dataKey)) {
              opened.dataKey.fill(0);
              materialStatus = 'temporarily_unavailable';
              storedContent = null;
            } else if (ownerRepair && opened.historical) {
              try {
                const { repairRetainedSavedSecretOwnerEnvelope } = await import('./repairSavedSecretResourceEnvelopes');
                const result = await repairRetainedSavedSecretOwnerEnvelope({
                  credentials, resourceId: row.resourceId, expectedRevision: row.entry.revision!,
                  resourceDataKey: opened.dataKey, storedContent: row.storedContent, signal: input.signal,
                  operationContext: context, assertCurrent: ownerRepair.assertCurrent,
                });
                if (!result.preparation) {
                  resourceDataKey = opened.dataKey;
                  materialStatus = 'ready';
                }
              } finally {
                if (!resourceDataKey) opened.dataKey.fill(0);
              }
            } else resourceDataKey = opened.dataKey;
          }
        }
        resources.push({
          resourceId: row.resourceId,
          ownerAccountId: row.entry.ownerAccountId ?? '',
          relationship: row.entry.relationship,
          capabilities: { use: (materialStatus === 'ready' && materialStatus !== row.entry.materialStatus) || row.entry.capabilities.use },
          audience: row.entry.audience,
          accessSources: row.entry.accessSources,
          displayName: row.entry.name,
          kind: row.entry.kind ?? 'other',
          encryptionMode: row.encryptionMode,
          revision: row.entry.revision ?? 1,
          storedContent,
          materialStatus,
          ...(row.entry.deploymentReferenceState ? { deploymentReferenceState: row.entry.deploymentReferenceState } : {}),
          ...(resourceDataKey ? { resourceDataKey } : {}),
          ...(resourceKeyFailureCause ? { resourceKeyFailureCause } : {}),
        });
      }
    };
    if (credentials?.token === input.token) {
      await runWithServerHttpBaseUrl(serverBaseUrl, () => withStoredCredentialRecoveryHistory(credentials, history =>
        credentials.encryptionUnavailable ? openRows(undefined, history)
          : withSavedSecretOwnerKeys(credentials, (_keys, readOwnerKeysForId) => openRows(readOwnerKeysForId, history))));
    } else {
      await openRows();
    }
    if (!await commitResources(resources)) {
      throw new Error('saved_secret_account_lifetime_changed');
    }
    settled = true;
    const committed = catalogOwner.readSnapshot()?.savedSecretResources ?? [];
    return Object.freeze({ resources: Object.freeze([...committed]), state: 'ready' });
  } catch (error) {
    // Only the Home's own refusal says this Account may no longer read its keys. A read that got no
    // usable answer (network, timeout, restarting Home, cancelled) fails here and changes nothing.
    if (refusedByHome) catalogOwner.withdrawCatalog();
    throw error;
  } finally {
    if (!settled) for (const resource of resources) resource.resourceDataKey?.fill(0);
  }
}

/** Prepare selected, already-observed owner revisions for a write using the ordinary installed sign-in. */
export async function repairRetainedOwnedSavedSecretsForOperation(input: Readonly<{
  credentials: StoredCredentials;
  revisions: ReadonlyMap<string, number>;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  assertCurrent(): Promise<void>;
}>): Promise<ReadonlyMap<string, SavedSecretCatalogResourceInputV1>> {
  if (!input.revisions.size || !isMachineCliSignIn(input.credentials)
    || isAnotherPersonsMachine(input.operationContext?.machineAdmission)
    || input.operationContext && input.operationContext.credentials !== input.credentials) return new Map();
  await input.assertCurrent();
  const catalog = await hydrateSavedSecretCatalog({
    token: input.credentials.token, credentials: input.credentials, resourceIds: [...input.revisions.keys()],
    ownerRepair: { revisions: input.revisions, assertCurrent: input.assertCurrent },
    signal: input.signal, operationContext: input.operationContext,
  });
  return new Map(catalog.resources.flatMap(resource => resource.resourceDataKey && resource.materialStatus === 'ready'
    && resource.revision === input.revisions.get(resource.resourceId) ? [[resource.resourceId, resource]] : []));
}

/**
 * Refreshes the canonical shared-material snapshot at a Session/Execution Run
 * operation boundary. AccountChange is only a wake-up hint, so a launch must
 * not treat a previously hydrated row as current authorization after a missed
 * hint. Callers pass their canonical effective reference batch (or the
 * Execution Run's value-free overlay); personal-only batches stay entirely
 * within Account Settings and do not require a Home catalog request.
 */
export type SavedSecretCatalogRefreshInputV1 = Readonly<{
  expectedScopeKey: string;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  references?: readonly SavedSecretOperationReferenceV1[];
  signal?: AbortSignal;
  /** Resource imports need an authoritative absence/tombstone observation before create. */
  refreshCatalog?: boolean;
  predecessor?: 'read' | 'exclude';
  includeReferenceCensus?: boolean;
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: SavedSecretSourceReaderV1;
  /** Existing host-private ingress proof when the caller already owns Account custody. */
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  /** Native source bootstrap credentials must themselves be inline. */
  sourceKind?: 'inline';
  /** Explicit editors pin their original source; unpinned demand loaders may rebase. */
  sourceExpectation?: Readonly<{ mode: 'plain' | 'e2ee'; raw: Readonly<Record<string, unknown>>; version: number }>;
}>;

export function readRequestedSavedSecretOperationReferences(
  input: Pick<SavedSecretCatalogRefreshInputV1, 'references' | 'secretReferenceOverlay'>,
): readonly SavedSecretOperationReferenceV1[] {
  const secretReferenceOverlay = input.secretReferenceOverlay;
  return Object.freeze([
    ...(input.references ?? []),
    ...(secretReferenceOverlay
      ? listSecretReferenceOverlayV1BindingNames(secretReferenceOverlay)
        .map((name) => readSecretReferenceOverlayV1Reference(
          secretReferenceOverlay,
          name,
        ))
        .filter((reference): reference is SavedSecretOperationReferenceV1 => reference !== null)
      : []),
  ]);
}

/** Host-only read outcome; no read is inferred from a shared-looking reference. */
export type SavedSecretCatalogOperationAdmissionV1 = Readonly<{
  snapshot: ActiveAccountSettingsSnapshot;
  catalogRead: boolean;
}>;

function sharedOperationReferences(snapshot: ActiveAccountSettingsSnapshot, references: readonly SavedSecretOperationReferenceV1[]) {
  const collisionRefs = new Set(
    resolveActiveSavedSecretCatalogCollisionState(snapshot).collisions.map((collision) => collision.ref),
  );
  for (const reference of references) {
    if (reference.revision !== undefined && collisionRefs.has(reference.ref)) {
      throw new SavedSecretOperationAdmissionError({
        reason: 'reference_collision_migration_required',
        reference: reference.ref,
      });
    }
  }
  return references.filter(
    (reference) => !collisionRefs.has(reference.ref)
      && parseSavedSecretRefV1(reference.ref).kind === 'shared_resource',
  );
}

function assertSharedOperationReferencesReady(snapshot: ActiveAccountSettingsSnapshot,
  references: readonly SavedSecretOperationReferenceV1[], operationContext?: SavedSecretOperationContextV1,
  openedInstallationContents?: Map<string, SavedSecretResourceContentV1>): void {
  const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext, openedInstallationContents });
  for (const reference of references) {
    if (resolveActiveSavedSecretCatalogCollisionState(snapshot).collisions.some(
      (collision) => collision.ref === reference.ref,
    )) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_collision_migration_required', reference: reference.ref });
    }
    if (reference.revision !== undefined) {
      const refusal = materializer.readSharedResourceRevisionRefusal(reference.ref, reference.revision);
      if (refusal) throw new SavedSecretOperationAdmissionError({ reason: refusal, reference: reference.ref });
    }
    const resolved = materializer.resolveContent(reference.ref);
    if (resolved.status !== 'ready' && reference.required !== false) {
      throw new SavedSecretOperationAdmissionError({
        reason: savedSecretOperationAdmissionReason(resolved.status),
        reference: reference.ref,
        failureCause: resolved.failureCause,
      });
    }
    if (openedInstallationContents && resolved.status === 'ready') {
      const parsed = parseSavedSecretRefV1(reference.ref);
      if (parsed.kind === 'shared_resource') openedInstallationContents.set(parsed.resourceId, resolved.content);
    }
  }
}

/** Validate newly selected references against this operation's already read catalog. */
export function assertSavedSecretOperationReferencesReady(snapshot: ActiveAccountSettingsSnapshot,
  references: readonly SavedSecretOperationReferenceV1[]): void {
  assertSharedOperationReferencesReady(snapshot, sharedOperationReferences(snapshot, references));
}

/** Read/admit only: composite dispatch and importer share this cut without recursively importing. */
export function readSavedSecretCatalogAdmissionForOperation(input: SavedSecretCatalogRefreshInputV1): Promise<SavedSecretCatalogOperationAdmissionV1> {
  return readSavedSecretCatalogAdmission(input);
}

async function readSavedSecretCatalogAdmission(input: SavedSecretCatalogRefreshInputV1,
  openedInstallationContents?: Map<string, SavedSecretResourceContentV1>): Promise<SavedSecretCatalogOperationAdmissionV1> {
  input.signal?.throwIfAborted();
  const requestedReferences = readRequestedSavedSecretOperationReferences(input);
  const context = input.operationContext;
  if (context) {
    let admittedScopeKey: string | undefined;
    try {
      admittedScopeKey = context.readSnapshot()?.scopeKey;
    } catch {
      // Lazy Settings can throw before loading. Currentness and the read below settle admission.
    }
    if (admittedScopeKey !== undefined && admittedScopeKey !== input.expectedScopeKey) {
      throw new RpcError('saved_secret_account_snapshot_unavailable', 'saved_secret_account_snapshot_unavailable');
    }
    if (!await context.isCurrent(input.signal)) throw new RpcError('saved_secret_account_lifetime_changed', 'saved_secret_account_lifetime_changed');
  }
  const current = context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  if (!current || current.scopeKey !== input.expectedScopeKey) throw new RpcError('saved_secret_account_snapshot_unavailable', 'saved_secret_account_snapshot_unavailable');
  const sharedReferences = sharedOperationReferences(current, requestedReferences);
  if (sharedReferences.length === 0 && input.refreshCatalog !== true) return { snapshot: current, catalogRead: false };

  const credentials = context?.credentials ?? await readStoredCredentials().catch(() => null);
  input.signal?.throwIfAborted();
  const credentialScopeKey = context ? context.readSnapshot()?.scopeKey
    : credentials && resolveAccountSettingsScopeKey(credentials);
  if (!credentials || credentialScopeKey !== input.expectedScopeKey) {
    throw new RpcError('saved_secret_account_credentials_unavailable', 'saved_secret_account_credentials_unavailable');
  }
  // Only a full refresh needs the entire catalog. A reference census can
  // accompany either a full refresh or the selected resources of an operation.
  const selectedResourceIds = input.refreshCatalog === true ? null
    : [...new Set(sharedReferences.flatMap(reference => {
      const parsed = parseSavedSecretRefV1(reference.ref);
      return parsed.kind === 'shared_resource' ? [parsed.resourceId] : [];
    }))];
  await hydrateSavedSecretCatalog({
    ...(input.includeReferenceCensus ? { includeReferenceCensus: true } : {}),
    ...(selectedResourceIds && selectedResourceIds.length > 0 ? { resourceIds: selectedResourceIds } : {}),
    token: credentials.token,
    credentials,
    predecessor: input.predecessor,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(context ? { operationContext: context } : {}),
  });
  input.signal?.throwIfAborted();
  const refreshed = context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  if (
    !refreshed
    || refreshed.scopeKey !== input.expectedScopeKey
    || refreshed.savedSecretCatalogState !== 'ready'
  ) {
    throw new Error('saved_secret_catalog_refresh_unavailable');
  }
  assertSharedOperationReferencesReady(refreshed, sharedReferences, context, openedInstallationContents);
  return { snapshot: refreshed, catalogRead: true };
}

export async function readSavedSecretCatalogForOperation(input: SavedSecretCatalogRefreshInputV1): Promise<ActiveAccountSettingsSnapshot> {
  return (await readSavedSecretCatalogAdmissionForOperation(input)).snapshot;
}

type SavedSecretMaterializerAcquisitionV1 = Readonly<{
  snapshot: ActiveAccountSettingsSnapshot;
  references: readonly SavedSecretOperationReferenceV1[];
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: SavedSecretSourceReaderV1;
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  sourceKind?: 'inline';
  signal?: AbortSignal;
  /** Already admitted invocation owners supply their existing lifetime witness. */
  isCurrent?: () => boolean;
}>;

/** Consume catalog admission once, then hold only this operation's selected native material. */
export function acquireSavedSecretMaterializerForOperation(input: SavedSecretMaterializerAcquisitionV1): Promise<SavedSecretMaterializerV1> {
  return acquireSavedSecretMaterializer(input, new Map());
}

/** What the linked vault answered, carried unchanged to whoever started the work that needed the value. */
function vaultReadFailureCause(errorCode: string): ActionFailureCauseV1 {
  return { phase: SAVED_SECRET_VAULT_READ_PHASE_V1, errorClass: 'Error', errorCode, httpStatus: null };
}

async function acquireSavedSecretMaterializer(input: SavedSecretMaterializerAcquisitionV1,
  contents: Map<string, SavedSecretResourceContentV1>): Promise<SavedSecretMaterializerV1> {
  const context = input.operationContext;
  const snapshot = input.snapshot;
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  const isCurrent = input.isCurrent ?? (context ? () => context.readSnapshot()?.scopeKey === snapshot.scopeKey
    : () => getActiveAccountSettingsSnapshot()?.scopeKey === snapshot.scopeKey
      && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime);
  const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent, openedInstallationContents: contents });
  if (input.sourceKind === 'inline') return materializer;
  const acquisitions = new Map<string, SavedSecretExternalAcquisitionV1>();
  const externalReferences: { ref: string; source: SavedSecretExternalSourceV1 }[] = [];
  const machineAdmission = context?.machineAdmission ?? input.machineAdmission;
  const foreign = isAnotherPersonsMachine(machineAdmission);
  for (const ref of new Set(input.references.map(reference => reference.ref))) {
    input.signal?.throwIfAborted();
    const resolved = materializer.resolveContent(ref);
    if (resolved.status !== 'ready') continue;
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind === 'shared_resource') contents.set(parsed.resourceId, resolved.content);
    if (resolved.content.v !== 2 || resolved.content.source.kind !== 'external') continue;
    assertSavedSecretNativeSourceAccessForOperation(machineAdmission, ref);
    externalReferences.push({ ref, source: resolved.content.source });
  }
  // The daemon reads vaults with the plugins it already runs; a caller names a source only for another runtime.
  const sources = input.secretSources ?? context?.secretSources ?? (externalReferences.length > 0
    ? (await import('@/plugins/runtime/reload/authoritativeSecretSources')).readAuthoritativeSecretSources() : undefined);
  // Native bootstrap may refresh this same catalog and retire its old DEKs.
  // Keep all selected authenticated content in this operation's existing
  // opened-content projection before the first asynchronous native read.
  for (const { ref, source } of externalReferences) {
    input.signal?.throwIfAborted();
    if (!sources) {
      acquisitions.set(ref, { status: 'temporarily_unavailable' });
      continue;
    }
    if (foreign && !context) {
      acquisitions.set(ref, { status: 'temporarily_unavailable', sourceFailure: { code: 'source_unavailable', repair: 'configure' },
        failureCause: vaultReadFailureCause('source_unavailable') });
      continue;
    }
    // On their own computer its runtime already is this person's; an exact read's context carries no Settings to look in.
    const acquired = await sources.acquire(source, { signal: input.signal, ...(foreign ? { requester: context } : {}) });
    input.signal?.throwIfAborted();
    if (acquired.ok) acquisitions.set(ref, { status: 'ready', value: acquired.value });
    else if (acquired.code === 'cancelled') throw new DOMException('Saved Secret acquisition canceled', 'AbortError');
    else acquisitions.set(ref, { status: acquired.code === 'access_denied' ? 'forbidden'
      : acquired.code === 'not_found' ? 'missing'
        : acquired.code === 'authentication_required' || acquired.code === 'native_unavailable' ? 'repair_required'
          : 'temporarily_unavailable',
      sourceFailure: { code: acquired.code, ...(acquired.repair ? { repair: acquired.repair } : {}) },
      failureCause: vaultReadFailureCause(acquired.code) });
  }
  return createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent, externalAcquisitions: acquisitions,
    openedInstallationContents: contents });
}

export async function readSavedSecretMaterializerForOperation(input: SavedSecretCatalogRefreshInputV1): Promise<Readonly<{
  snapshot: ActiveAccountSettingsSnapshot;
  materializer: SavedSecretMaterializerV1;
}>> {
  const contents = new Map<string, SavedSecretResourceContentV1>();
  const { snapshot } = await readSavedSecretCatalogAdmission(input, contents);
  const materializer = await acquireSavedSecretMaterializer({ ...input, snapshot,
    references: readRequestedSavedSecretOperationReferences(input) }, contents);
  return { snapshot, materializer };
}

type ExactSavedSecretOperationV1 = Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  isCurrent(): boolean | Promise<boolean>;
}>;

/** A server-owned resource reference has no legacy Settings alias to resolve. */
function createExactSavedSecretOperation(input: ExactSavedSecretOperationV1) {
  const expectedScopeKey = resolveAccountSettingsScopeKey(input.credentials);
  const operationContext = createInvocationSavedSecretOperationContextV1({
    credentials: input.credentials, serverHttpBaseUrl: input.serverHttpBaseUrl, machineAdmission: input.machineAdmission,
    isCurrent: async () => input.isCurrent(),
    snapshot: { scopeKey: expectedScopeKey, source: 'none', settings: accountSettingsParse({}),
      settingsVersion: 0, loadedAtMs: 0, settingsSecretsReadKeys: [] },
  });
  return { expectedScopeKey, operationContext };
}

/** Pin selected scalar resources together, retaining no plaintext beyond this admission. */
export async function readExactSavedSecretResourceRevisionsForOperation(input: ExactSavedSecretOperationV1 & Readonly<{
  resourceIds: readonly string[];
}>): Promise<RestrictedStartSecretRevisionsV1> {
  const admission = createExactSavedSecretOperation(input);
  const references = input.resourceIds.map(resourceId => ({ ref: formatSharedSavedSecretRefV1(resourceId), required: false }));
  try {
    const snapshot = await readSavedSecretCatalogForOperation({ ...admission, references, signal: input.signal });
    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, { operationContext: admission.operationContext });
    const revisions = new Map<string, number | 'linked_to_vault'>();
    for (const resource of snapshot.savedSecretResources ?? []) {
      input.signal?.throwIfAborted();
      const material = materializer.resolveContent(formatSharedSavedSecretRefV1(resource.resourceId));
      if (material.status === 'ready' && material.source === 'shared_resource') {
        revisions.set(resource.resourceId, material.content.v === 1 ? resource.revision : 'linked_to_vault');
      }
    }
    if (!await input.isCurrent()) throw new Error('saved_secret_account_lifetime_changed');
    input.signal?.throwIfAborted();
    return revisions;
  } finally { admission.operationContext.withdrawCatalog(); }
}

type ExactSavedSecretSelection = Readonly<{
  resourceId: string;
  expectedRevision?: number;
}>;
type ExactSavedSecretMaterial = Readonly<{ value: string; revision: number }>;
type ExactSavedSecretMaterialOperation = Omit<ExactSavedSecretOperationV1, 'isCurrent'> & Readonly<{
  secretSources?: SavedSecretSourceReaderV1;
  isCurrent(): boolean;
}>;

export function withExactSavedSecretResourceForOperation<T>(
  input: ExactSavedSecretMaterialOperation & ExactSavedSecretSelection,
  use: (material: ExactSavedSecretMaterial) => T,
): Promise<T> {
  const { resourceId, expectedRevision, ...operation } = input;
  return withExactSavedSecretResourcesForOperation({ ...operation, resources: [{ resourceId, expectedRevision }] },
    materials => use(materials.get(resourceId)!));
}

export async function withExactSavedSecretResourcesForOperation<T>(
  input: ExactSavedSecretMaterialOperation & Readonly<{ resources: readonly ExactSavedSecretSelection[] }>,
  use: (materials: ReadonlyMap<string, ExactSavedSecretMaterial>) => T,
): Promise<T> {
  const { expectedScopeKey, operationContext } = createExactSavedSecretOperation(input);
  try {
    const references = input.resources.map(({ resourceId, expectedRevision }) => ({
      resourceId,
      ref: formatSharedSavedSecretRefV1(resourceId),
      ...(expectedRevision === undefined ? {} : { revision: expectedRevision }),
    }));
    const { snapshot, materializer } = await readSavedSecretMaterializerForOperation({
      expectedScopeKey, operationContext, signal: input.signal, secretSources: input.secretSources,
      references,
    });
    input.signal?.throwIfAborted();
    const revisions = new Map(snapshot.savedSecretResources?.map(resource => [resource.resourceId, resource.revision]));
    const materials = new Map<string, ExactSavedSecretMaterial>();
    const current = input.isCurrent();
    for (const { resourceId, ref } of references) {
      const material = materializer.resolve(ref);
      const revision = revisions.get(resourceId);
      if (!current || material.status !== 'ready' || material.source !== 'shared_resource' || revision === undefined) {
        throw new SavedSecretOperationAdmissionError({ reason: material.status === 'ready'
          ? 'reference_unavailable' : savedSecretOperationAdmissionReason(material.status), reference: ref });
      }
      materials.set(resourceId, { value: material.value, revision });
    }
    return use(materials);
  } catch (error) {
    input.signal?.throwIfAborted();
    throw error;
  } finally { operationContext.withdrawCatalog(); }
}

/** Canonical row-write proof capture; it neither imports nor activates a domain. */
export async function captureSavedSecretReferencesForOperation(input: Readonly<{
  expectedScopeKey: string;
  references: readonly string[];
  selectedSecrets?: readonly SharedSavedSecretReferenceSelectionV1[];
  /** New authoring operands may name an owned resource by the ID returned by secrets.create/list. */
  canResolveResourceId?: (id: string) => boolean;
  ownerEnvelopeRepair?: Readonly<{ credentials: StoredCredentials; assertCurrent(): Promise<void> }>;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  referencedSavedSecretIds: string[];
  savedSecretRevisions: { resourceId: string; expectedRevision: number }[];
  referenceRemapping?: Readonly<Record<string, string>>;
}>> {
  input.signal?.throwIfAborted();
  const context = input.operationContext;
  if (context && !await context.isCurrent(input.signal)) throw new Error('saved_secret_account_lifetime_changed');
  const snapshot = context ? context.readSnapshot() : getActiveAccountSettingsSnapshot();
  if (!snapshot || snapshot.scopeKey !== input.expectedScopeKey) throw new Error('saved_secret_account_snapshot_unavailable');
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  const remapping = new Map<string, string>();
  const resourceIds = new Map<string, string>();
  for (const ref of new Set(input.references)) {
    let parsed: ReturnType<typeof parseSavedSecretRefV1>;
    try { parsed = parseSavedSecretRefV1(ref); }
    catch { throw new SavedSecretOperationAdmissionError({ reason: 'reference_missing', reference: ref }); }
    if (parsed.kind === 'shared_resource') {
      resourceIds.set(ref, parsed.resourceId);
      continue;
    }
    if (!input.canResolveResourceId?.(ref)) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_missing', reference: ref });
    }
    if (snapshot.settings.secrets.some(secret => secret.id === ref)) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_collision_migration_required', reference: ref });
    }
    let qualified: string;
    try { qualified = formatSharedSavedSecretRefV1(parsed.personalId); }
    catch { throw new SavedSecretOperationAdmissionError({ reason: 'reference_unavailable', reference: ref }); }
    remapping.set(ref, qualified);
    resourceIds.set(qualified, parsed.personalId);
  }
  const references = [...resourceIds.keys()];
  for (const collision of resolveActiveSavedSecretCatalogCollisionState(snapshot).collisions) {
    if (resourceIds.has(collision.ref)) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_collision_migration_required', reference: collision.ref });
    }
  }
  const selections = new Map<string, number>();
  for (const selection of input.selectedSecrets ?? []) {
    if (!references.includes(selection.ref) || selections.has(selection.ref) && selections.get(selection.ref) !== selection.resourceRevision) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_stale', reference: selection.ref });
    }
    selections.set(selection.ref, selection.resourceRevision);
  }
  if (!references.length) return { referencedSavedSecretIds: [], savedSecretRevisions: [] };
  const credentials = context?.credentials ?? input.ownerEnvelopeRepair?.credentials ?? await readStoredCredentials().catch(() => null);
  if (!credentials || resolveAccountSettingsScopeKey(credentials) !== input.expectedScopeKey) {
    throw new RpcError('saved_secret_account_credentials_unavailable', 'saved_secret_account_credentials_unavailable');
  }
  const response = await axios.get(`${context?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}/v1/account/saved-secrets/resources`, {
    headers: { Authorization: `Bearer ${credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
    signal: input.signal,
  });
  input.signal?.throwIfAborted();
  if (context ? !await context.isCurrent(input.signal) : getActiveAccountSettingsSnapshotLifetimeToken() !== lifetime
    || getActiveAccountSettingsSnapshot()?.scopeKey !== input.expectedScopeKey) throw new Error('saved_secret_account_lifetime_changed');
  const catalog = SharedSavedSecretListOutputV1Schema.parse(response.data);
  const entries = new Map(catalog.resources.flatMap(entry => 'ref' in entry ? [[entry.ref, entry] as const] : []));
  const refsFromResourceIds = new Set(remapping.values());
  const retainedOwnerRevisions = new Map<string, number>();
  const savedSecretRevisions = [...resourceIds].map(([ref, resourceId]) => {
    const entry = entries.get(ref);
    if (!entry || entry.revision === null || (refsFromResourceIds.has(ref) && entry.relationship !== 'owner')) {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_unavailable', reference: ref });
    }
    const expectedRevision = selections.get(ref) ?? entry.revision;
    if (input.ownerEnvelopeRepair && entry.relationship === 'owner' && entry.materialStatus === 'preparing_encrypted_access'
      && expectedRevision === entry.revision) {
      retainedOwnerRevisions.set(resourceId, entry.revision);
    } else if (!entry.capabilities.use || entry.materialStatus !== 'ready') {
      throw new SavedSecretOperationAdmissionError({ reason: 'reference_unavailable', reference: ref });
    }
    return { resourceId, expectedRevision };
  });
  if (input.ownerEnvelopeRepair && retainedOwnerRevisions.size) {
    const repaired = await repairRetainedOwnedSavedSecretsForOperation({ ...input.ownerEnvelopeRepair,
      revisions: retainedOwnerRevisions, operationContext: context, signal: input.signal });
    for (const [ref, id] of resourceIds) {
      if (retainedOwnerRevisions.has(id) && !repaired.has(id)) {
        throw new SavedSecretOperationAdmissionError({ reason: 'reference_unavailable', reference: ref });
      }
    }
  }
  return { referencedSavedSecretIds: references, savedSecretRevisions,
    ...(remapping.size ? { referenceRemapping: Object.fromEntries(remapping) } : {}) };
}
