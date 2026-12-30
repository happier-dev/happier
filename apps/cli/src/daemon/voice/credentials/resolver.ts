import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import type { RecipientOperationV1, VoiceCredentialBindingIdentityV1, VoiceCredentialSourceSelection } from '@happier-dev/protocol';
import { resolveSavedSecretCatalogVoiceCredentialSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { warmActiveAccountSettingsSnapshotBestEffort } from '@/settings/accountSettings/warmActiveAccountSettingsSnapshot';
import { readActiveConnectedAccountCatalog } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

import {
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  type ActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
  createSavedSecretMaterializerFromSnapshotV1,
  type SavedSecretResolutionV1,
} from '@/settings/secrets/savedSecretCatalog';
import { acquireSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { savedSecretOperationAdmissionStatus, refreshSavedSecretCatalogForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { admitMediatedSavedSecretCredential, type MediatedCredentialAdmission, type MediatedCredentialGrantContext } from '@/plugins/runtime/credentials/mediatedCredentialAdmission';

export type VoiceCredentialResolutionSource = 'account' | 'machine_override';

type VoiceCredentialReference = Readonly<{
  secretId: string;
  source: VoiceCredentialResolutionSource;
  materialFingerprint: string;
  relationship: 'owner' | 'recipient';
}>;

export type VoiceCredentialMaterialStatus = SavedSecretResolutionV1['status'];

type VoiceCredentialReferenceInspection =
  | Readonly<{ status: 'ready'; reference: VoiceCredentialReference }>
  | Readonly<{ status: Exclude<VoiceCredentialMaterialStatus, 'ready'> }>;

export type VoiceCredentialResolver = Readonly<{
  prepareForOperation(signal?: AbortSignal): Promise<void>;
  resolveSelectedAuthority(identity: VoiceCredentialBindingIdentityV1, snapshot?: ActiveAccountSettingsSnapshot): ReturnType<typeof resolveSavedSecretCatalogVoiceCredentialSourceV1> | null;
  /** Current Account-settings source selection before any secret materialization. */
  resolveSelectedSource(identity: VoiceCredentialBindingIdentityV1): VoiceCredentialSourceSelection | null;
  status(identity: VoiceCredentialBindingIdentityV1): Readonly<{
    available: boolean;
    source: VoiceCredentialResolutionSource | null;
    materialStatus: VoiceCredentialMaterialStatus;
  }>;
  withSecret<T>(params: Readonly<{
    identity: VoiceCredentialBindingIdentityV1;
    operationPurpose?: RecipientOperationV1['purpose'];
    admission?: MediatedCredentialAdmission;
    use: (secret: string) => Promise<T>;
  }>): Promise<T>;
}>;

function unavailable(materialStatus: Exclude<VoiceCredentialMaterialStatus, 'ready'> = 'missing'):
  Error & {
    code: 'credential_unavailable';
    materialStatus: Exclude<VoiceCredentialMaterialStatus, 'ready'>;
    admissionReason?: SavedSecretOperationAdmissionError['reason'];
  } {
  return Object.assign(new Error('credential_unavailable'), {
    code: 'credential_unavailable' as const,
    materialStatus,
  });
}

/**
 * Resolve the SavedSecret this Voice target may use right now.
 *
 * Voice preferences select the source kind; the opened purpose catalog owns
 * Connected Account targets. A target whose
 * source is `none` or `connectedAccount` deliberately keeps its dormant
 * SavedSecret bindings, so only the canonical resolution may decide that the
 * saved-secret arm is the effective one. Any invalid or ambiguous stored shape
 * fails closed rather than falling back to a raw binding read.
 */
function inspectReference(params: Readonly<{
  snapshot: ActiveAccountSettingsSnapshot | null;
  machineId: string | null;
  identity: VoiceCredentialBindingIdentityV1;
}>): VoiceCredentialReferenceInspection {
  if (!params.snapshot) return { status: 'missing' };
  const purposes = params.snapshot.connectedPurposeCatalog;
  if (purposes?.status !== 'ready' || purposes.record.key !== 'purposes') return { status: 'missing' };
  let resolved: ReturnType<typeof resolveSavedSecretCatalogVoiceCredentialSourceV1>;
  try {
    resolved = resolveSavedSecretCatalogVoiceCredentialSourceV1(
      params.snapshot.settings as unknown as Readonly<Record<string, unknown>>,
      {
        contribution: params.identity.contribution,
        credentialSlotId: params.identity.credentialSlotId,
        purpose: params.identity.purpose,
        machineId: params.machineId,
      },
      { connectedPurposes: purposes.record.value },
    );
  } catch {
    return { status: 'missing' };
  }
  if (resolved.selection.kind !== 'savedSecret' || !resolved.savedSecret) return { status: 'missing' };
  const secretId = resolved.savedSecret.secretId;
  const inspected = createSavedSecretMaterializerFromSnapshotV1(params.snapshot).inspect(secretId);
  if (inspected.status !== 'ready') return inspected;
  return {
    status: 'ready',
    reference: Object.freeze({
      secretId,
      source: resolved.savedSecret.source,
      materialFingerprint: inspected.fingerprint,
      relationship: inspected.relationship,
    }),
  };
}

function readSelectedSource(params: Readonly<{
  snapshot: ActiveAccountSettingsSnapshot | null;
  machineId: string | null;
  identity: VoiceCredentialBindingIdentityV1;
}>): ReturnType<typeof resolveSavedSecretCatalogVoiceCredentialSourceV1> | null {
  if (!params.snapshot) return null;
  const purposes = params.snapshot.connectedPurposeCatalog;
  if (purposes?.status !== 'ready' || purposes.record.key !== 'purposes') return null;
  try {
    return resolveSavedSecretCatalogVoiceCredentialSourceV1(
      params.snapshot.settings as unknown as Readonly<Record<string, unknown>>,
      {
        contribution: params.identity.contribution,
        credentialSlotId: params.identity.credentialSlotId,
        purpose: params.identity.purpose,
        machineId: params.machineId,
      },
      { connectedPurposes: purposes.record.value },
    );
  } catch {
    return null;
  }
}

/**
 * The Voice vocabulary for a refused operation admission.
 *
 * The admission owner speaks in reference reasons and this resolver speaks in
 * material statuses; only the translation lives here, never a second decision
 * about whether the reference is current.
 */
export function createVoiceCredentialResolver(params: Readonly<{
  /** Null selects the account-only client realm and deliberately ignores machine overrides. */
  machineId: string | null;
  getSnapshot?: () => ActiveAccountSettingsSnapshot | null;
  getLifetimeToken?: () => number;
  /** The canonical operation-admission refresh; injectable for tests only. */
  refreshForOperation?: typeof refreshSavedSecretCatalogForOperation;
  credentials?: StoredCredentials;
  readCredentials?: () => Promise<StoredCredentials | null>;
  operationContext?: SavedSecretOperationContextV1;
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  secretSources?: TargetSecretSourcesV1;
  ensureSnapshot?: () => Promise<void>;
  credentialGrantContext?: MediatedCredentialGrantContext;
}>): VoiceCredentialResolver {
  const getSnapshot = params.getSnapshot ?? params.operationContext?.readSnapshot ?? getActiveAccountSettingsSnapshot;
  const getLifetimeToken = params.getLifetimeToken ?? getActiveAccountSettingsSnapshotLifetimeToken;
  const refreshForOperation = params.refreshForOperation ?? refreshSavedSecretCatalogForOperation;

  async function prepareForOperation(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const before = getSnapshot();
    if (before?.connectedPurposeCatalog?.status === 'ready') return;
    // Private invocation snapshots publish only through their captured owner.
    if (params.getSnapshot && !params.operationContext && before !== getActiveAccountSettingsSnapshot()) throw unavailable();
    const home = params.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
    const lifetime = getLifetimeToken();
    const assertCurrent = () => {
      signal?.throwIfAborted();
      const current = getSnapshot();
      if (!params.operationContext && resolveServerHttpBaseUrl() !== home
        || before && (getLifetimeToken() !== lifetime || current?.scopeKey !== before.scopeKey)) {
        throw unavailable('repair_required');
      }
    };
    const credentials = params.credentials ?? await (params.readCredentials ?? readStoredCredentials)();
    assertCurrent();
    if (!credentials || before?.scopeKey !== undefined && resolveAccountSettingsScopeKey(credentials) !== before.scopeKey) {
      throw unavailable();
    }
    await runWithServerHttpBaseUrl(home, async () => {
      if (!getSnapshot()) {
        if (params.ensureSnapshot) await params.ensureSnapshot();
        else await warmActiveAccountSettingsSnapshotBestEffort({ credentials, notificationChannels: 'skip' });
        assertCurrent();
      }
      const catalog = await readActiveConnectedAccountCatalog({ credentials, key: 'purposes', signal,
        ...(params.operationContext ? { operationContext: params.operationContext } : {}) });
      assertCurrent();
      if (catalog.status !== 'ready' || getSnapshot()?.connectedPurposeCatalog?.status !== 'ready') throw unavailable();
    });
  }

  /**
   * Admit this Voice operation against Home-current shared material.
   *
   * A hydrated catalog row is not authorization for a *new* operation:
   * `AccountChange` is only a wake-up hint, so a revocation whose hint was
   * never delivered would otherwise let this operation use the old plaintext.
   * The batch refresh in `hydrateSavedSecretCatalog` is the single owner of
   * that decision, and it returns the cached snapshot untouched when the
   * operation's references are personal-only, so a personal-secret Voice
   * session still never touches the network.
   */
  async function admitOperation(
    snapshot: ActiveAccountSettingsSnapshot,
    ref: string,
    signal?: AbortSignal,
  ): Promise<ActiveAccountSettingsSnapshot> {
    const expectedScopeKey = snapshot.scopeKey;
    if (expectedScopeKey === undefined) return snapshot;
    try {
      const refresh = () => refreshForOperation({ expectedScopeKey, references: [{ ref }], operationContext: params.operationContext, signal });
      return params.operationContext ? await runWithServerHttpBaseUrl(params.operationContext.serverHttpBaseUrl, refresh) : await refresh();
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SavedSecretOperationAdmissionError) {
        throw Object.assign(
          unavailable(savedSecretOperationAdmissionStatus(error.reason)),
          { admissionReason: error.reason },
        );
      }
      throw unavailable('temporarily_unavailable');
    }
  }

  return Object.freeze({
    prepareForOperation,
    resolveSelectedAuthority(identity, snapshot) {
      return identity ? readSelectedSource({ snapshot: snapshot ?? getSnapshot(), machineId: params.machineId, identity }) : null;
    },
    resolveSelectedSource(identity) {
      return identity
        ? readSelectedSource({
            snapshot: getSnapshot(),
            machineId: params.machineId,
            identity,
          })?.selection ?? null
        : null;
    },
    status(identity) {
      const inspected = identity
        ? inspectReference({ snapshot: getSnapshot(), machineId: params.machineId, identity })
        : { status: 'missing' as const };
      return inspected.status === 'ready'
        ? { available: true, source: inspected.reference.source, materialStatus: 'ready' }
        : { available: false, source: null, materialStatus: inspected.status };
    },
    async withSecret<T>(input: Readonly<{
      identity: VoiceCredentialBindingIdentityV1;
      operationPurpose?: RecipientOperationV1['purpose'];
      admission?: MediatedCredentialAdmission;
      use: (secret: string) => Promise<T>;
    }>): Promise<T> {
      const signal = input.admission?.signal;
      signal?.throwIfAborted();
      if (!input.identity) throw unavailable();
      const snapshot = getSnapshot();
      const lifetimeToken = getLifetimeToken();
      const selected = readSelectedSource({
        snapshot,
        machineId: params.machineId,
        identity: input.identity,
      });
      if (!snapshot) throw unavailable();
      if (selected?.selection.kind !== 'savedSecret' || !selected.savedSecret) throw unavailable();
      // Admission owns acquiring shared material, including a cold daemon's
      // first read. Inspect only the catalog returned by that owner.
      const admittedSnapshot = await admitOperation(snapshot, selected.savedSecret.secretId, signal);
      const isAdmittedAccountCurrent = () => {
        const currentSnapshot = getSnapshot();
        return getLifetimeToken() === lifetimeToken
          && currentSnapshot !== null
          && (admittedSnapshot.scopeKey === undefined || currentSnapshot.scopeKey === undefined
            ? currentSnapshot === admittedSnapshot
            : currentSnapshot.scopeKey === admittedSnapshot.scopeKey);
      };
      const admittedInspection = inspectReference({
        snapshot: admittedSnapshot,
        machineId: params.machineId,
        identity: input.identity,
      });
      if (admittedInspection.status !== 'ready') throw unavailable(admittedInspection.status);
      const resolved = admittedInspection.reference;
      await admitMediatedSavedSecretCredential({ identity: input.identity,
        relationship: resolved.relationship,
        snapshot: admittedSnapshot, machineId: params.machineId,
        readCredentials: async () => params.operationContext?.credentials ?? params.credentials
          ?? await (params.readCredentials ?? readStoredCredentials)(),
        admission: input.admission, grantContext: params.credentialGrantContext });
      // The SavedSecret catalog is the only owner of "the material behind this
      // fingerprint moved"; ask it rather than re-deciding drift locally.
      const materializer = await acquireSavedSecretMaterializerForOperation({ snapshot: admittedSnapshot,
        references: [{ ref: resolved.secretId }], operationContext: params.operationContext, secretSources: params.secretSources,
        machineAdmission: params.machineAdmission, signal, isCurrent: isAdmittedAccountCurrent });
      const material = materializer
        .recheck(resolved.secretId, resolved.materialFingerprint);
      if (material.status !== 'ready') throw unavailable(material.status);
      const result = await input.use(material.value);
      // Finite admitted work finishes after same-Account selection or rotation.
      // Its result still belongs to the Account lifetime that acquired it.
      if (!isAdmittedAccountCurrent()) throw unavailable('repair_required');
      return result;
    },
  });
}
