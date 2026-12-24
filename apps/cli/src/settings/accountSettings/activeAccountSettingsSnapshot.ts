import { projectSavedSecretCatalogCollisionStateV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { AccountSettings, SavedSecretCatalogCollisionStateV1 } from '@happier-dev/protocol';
import type { ProfileCatalogRecordV1, ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { preserveProviderConnectionsCatalogAuthority } from './providerCatalogReconciliation';
import type { AccountSettingsProfilesSnapshot } from '@/settings/profiles/readProfilesFromAccountSettings';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import type { ConnectedAccountCatalogKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { RemoteHostCatalogSnapshotV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { isDeepStrictEqual } from 'node:util';
import type { AccountSettingsSecretReadCustody } from '@/settings/secrets/settingsSecretsKey';
import { readHostedSessionScope, type HostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { normalizeActionsSettingsV1, readScopedActionApprovalPreference, type ActionApprovalScopeV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createHash } from 'node:crypto';
import { configuredExternalSessionSourceSettingsKeys, materializeExternalSessionSourceInstances, type ExternalSessionSourceDeclarationInput } from '@happier-dev/protocol/plugins/backendExternalSessionSourceInstances';
import { readBuiltInLegacyConnectedServiceIdForQualifiedService } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import type { ConnectedPresentationCatalogSnapshotV1, ConnectedAcknowledgementsCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { readPromptLibraryCatalogRecordV1, readRetainedPromptLibraryInventoryV1,
  type PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type {
  SavedSecretCatalogResourceInputV1,
  SavedSecretCatalogState,
  SavedSecretLegacyImportResultV1,
} from '@/settings/secrets/savedSecretCatalog';

export type ActiveAccountSettingsSnapshot = Readonly<{
  source: 'network' | 'cache' | 'none';
  settings: AccountSettings;
  rawSettings?: Readonly<Record<string, unknown>>;
  settingsVersion: number;
  loadedAtMs: number;
  /** A process-local identity for current Settings material, never key bytes. */
  settingsCurrentContentFingerprint?: string;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: SavedSecretCatalogState;
  /** Value-free operation diagnostics; not persisted Account preferences or material readiness. */
  savedSecretLegacyImport?: SavedSecretLegacyImportResultV1;
  profileCatalog?: ProfileCatalogSnapshotV1;
  approvalProfileCatalog?: readonly import('@happier-dev/protocol/actions/approvalProfiles').ReadableApprovalProfileV1[];
  providerConnectionsCatalog?: ProviderConnectionsCatalogSnapshotV1;
  /** Read for another person's Machine, where each Provider needs that Machine's own grant. */
  requiresMachineGrant?: true;
  promptLibraryCatalog?: PromptLibraryCatalogSnapshotV1;
  acpCatalog?: AcpCatalogSnapshotV1;
  mcpServerCatalog?: McpServerCatalogSnapshotV1;
  connectedConfigurationCatalog?: ConnectedAccountCatalogSnapshotV1;
  connectedPurposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  remoteHostCatalog?: RemoteHostCatalogSnapshotV1;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  connectedPresentationCatalog?: ConnectedPresentationCatalogSnapshotV1;
  connectedAcknowledgementsCatalog?: ConnectedAcknowledgementsCatalogSnapshotV1;
  scopeKey?: string;
}> & AccountSettingsSecretReadCustody;

export type AccountSettingsReadCustody = Pick<ActiveAccountSettingsSnapshot, 'settingsSecretsReadKeys' | 'settingsCurrentContentFingerprint'>;

export function sameAccountSettingsReadCustody(left: AccountSettingsReadCustody, right: AccountSettingsReadCustody): boolean {
  return left.settingsCurrentContentFingerprint === right.settingsCurrentContentFingerprint
    && isDeepStrictEqual(left.settingsSecretsReadKeys, right.settingsSecretsReadKeys);
}

export type ActiveAccountSettingsSnapshotListener = (
  previous: ActiveAccountSettingsSnapshot | null,
  next: ActiveAccountSettingsSnapshot | null,
) => void;

/** Host-private captured reader; current invocation producers expose their owning holder. */
export type AccountSettingsSnapshotResolver = ((input?: Readonly<{
  secretReferenceOverlay?: import('@happier-dev/protocol').SecretReferenceOverlayV1;
  mcpServerCatalog?: boolean;
  savedSecretReferences?: readonly import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationReferenceV1[];
  /** `false` refuses when Home must be read and does not answer; defaults or an outdated copy never stand in. */
  allowCacheFallback?: boolean;
  signal?: AbortSignal;
}>) => Promise<ActiveAccountSettingsSnapshot | null>) & Readonly<{
  /** Machine-owned Run composition binds its admitted invocation's original
   * private Account holder. Session readers already capture that owner. */
  forInvocation?: (ingress?: import('@/api/rpc/types').RpcHandlerContext) => AccountSettingsSnapshotResolver;
  /** Transfer an admitted Machine Action's private Account custody into a detached Run. */
  captureForDetachedRun?: (signal?: AbortSignal) => Promise<Readonly<{
    read: AccountSettingsSnapshotResolver;
    authorization?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1;
    release(): Promise<void>;
  }>>;
  readOperationContext?: () => import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationContextV1 | null;
  /** Protected Session launch facts admitted by the daemon. Child Runs consume
   * the held result; they never reopen Account settings to derive it again. */
  readAdmittedFacts?: NonNullable<import('@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge').DaemonAgentRuntimeTurnContributionsBridge['readAdmittedFacts']>;
  /** Retires an attached Run's daemon-owned selected-MCP preparation. */
  releaseAdmittedFacts?: NonNullable<import('@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge').DaemonAgentRuntimeTurnContributionsBridge['releaseAdmittedFacts']>;
  /** Original Session-owned execution custody, never persisted Settings or
   * person authority. Child Runs inherit this same reader and its lifetime. */
  readAgentExecutionContext?: (signal?: AbortSignal) => Promise<Readonly<{
    requesterIdentity: Exclude<import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostRequesterExecutionIdentity, { kind: 'owner_person' }>;
    isolationEnabled: boolean | undefined;
  }> | null>;
}>;

export type ActiveAccountSettingsSnapshotCommit = Readonly<{
  snapshot: ActiveAccountSettingsSnapshot;
  didCommit: boolean;
}>;

/**
 * One Account Settings incumbent. A process has one, except the session host: its
 * Sessions can belong to different Accounts (an owner's and a guest's, Team
 * members'), so it keeps one per Account and each hosted Session reads the
 * incumbent of its own Account; another Account's commit neither replaces nor wakes it.
 */
type AccountSettingsSlot = {
  /** Set once a hosted Session's Account commit names it; the process slot has none. */
  scopeKey?: string;
  active: ActiveAccountSettingsSnapshot | null;
  // Settled listener facts. `active` can independently withdraw several catalog
  // facets during refresh; settling one facet must not publish the others.
  published: ActiveAccountSettingsSnapshot | null;
  // This token is intentionally owner-local: Account scope or key-material
  // retirement advances it; a newer preference revision alone does not.
  lifetimeToken: number;
  // Slot-local count of lifetime transitions so cross-slot sequence jumps do not
  // disguise a first Account entry into an empty slot as retirement.
  lifetimeEpoch: number;
  // Observed ACP row evidence survives temporary withdrawal of runtime authority.
  acpCatalogRevision: number | undefined;
  // Connected Services projections can change the configured External Session
  // source set without changing Account Settings themselves.
  connectedServicesProjectionRevision: number;
  readonly connectedServiceProjectionRevisions: Map<string, number>;
  readonly connectedServiceProjectionListeners: Set<(serviceIds?: ReadonlySet<string>) => void>;
  readonly listeners: Set<ActiveAccountSettingsSnapshotListener>;
  // Saved Secret rows an unsettled refresh of this Account lifetime withdrew.
  // Overlapping batch refreshes publish each other's rows at their settled value.
  savedSecretRefreshing: Readonly<{ lifetimeToken: number; ids: Set<string> }> | undefined;
};

function createAccountSettingsSlot(): AccountSettingsSlot {
  return { active: null, published: null, lifetimeToken: 0, lifetimeEpoch: 0, acpCatalogRevision: undefined,
    connectedServicesProjectionRevision: 0, connectedServiceProjectionRevisions: new Map(),
    connectedServiceProjectionListeners: new Set(), listeners: new Set(), savedSecretRefreshing: undefined };
}

// One sequence for every slot: a lifetime token captured in one Account's slot never matches another's.
let lifetimeTokenSequence = 0;
const processSlot = createAccountSettingsSlot();
const hostedAccountSlots = new Map<string, AccountSettingsSlot>();
let hostedSessionSlots = new WeakMap<HostedSessionScope, AccountSettingsSlot>();

/** A Session added to a session host; a one-Session runner's scope is the whole process. */
function readSharedHostSession(): HostedSessionScope | undefined {
  const scope = readHostedSessionScope();
  return scope?.end ? scope : undefined;
}

/** The calling Session's incumbent: its own Account's in a session host. */
function currentSlot(): AccountSettingsSlot {
  const session = readSharedHostSession();
  if (!session) return processSlot;
  let slot = hostedSessionSlots.get(session);
  if (!slot) hostedSessionSlots.set(session, slot = createAccountSettingsSlot());
  return slot;
}

/** An operation that names its Account reaches that Account's incumbent. */
function slotFor(scopeKey: string): AccountSettingsSlot {
  return (readSharedHostSession() && hostedAccountSlots.get(scopeKey)) || currentSlot();
}

/** Bootstrap can inspect a warm Account before its first commit binds the Session. */
export function captureAccountSettingsBootstrapIncumbent(scopeKey?: string) {
  const own = currentSlot();
  const incumbent = scopeKey && readSharedHostSession() && own.scopeKey === undefined
    ? hostedAccountSlots.get(scopeKey)
    : undefined;
  return () => {
    const current = currentSlot();
    const dynamicIncumbent = scopeKey && readSharedHostSession() && current === own && current.scopeKey === undefined
      ? incumbent ?? hostedAccountSlots.get(scopeKey)
      : undefined;
    const slot = dynamicIncumbent ?? current;
    return { snapshot: slot.active, lifetimeToken: slot.lifetimeToken, lifetimeEpoch: slot.lifetimeEpoch };
  };
}

/**
 * One entry from an empty incumbent is not retirement. A clear, different
 * Account entry or key retirement advances the existing token further.
 */
export function isFirstActiveAccountSettingsSnapshotPublication(params: Readonly<{
  activeAtStart: ActiveAccountSettingsSnapshot | null;
  active: ActiveAccountSettingsSnapshot | null;
  activeLifetimeTokenAtStart: number;
  activeLifetimeToken: number;
  activeLifetimeEpochAtStart?: number;
  activeLifetimeEpoch?: number;
  scopeKey: string;
}> & AccountSettingsReadCustody): boolean {
  const firstTransition = params.activeLifetimeEpochAtStart !== undefined && params.activeLifetimeEpoch !== undefined
    ? params.activeLifetimeEpoch === params.activeLifetimeEpochAtStart + 1
    : params.activeLifetimeToken === params.activeLifetimeTokenAtStart + 1;
  return params.activeAtStart === null
    && firstTransition
    && params.active?.scopeKey === params.scopeKey
    && sameAccountSettingsReadCustody(params.active, params);
}

/**
 * A hosted Session's first Account commit binds it to that Account's incumbent.
 * A bound Session never moves: a commit for another Account reaches that Account only.
 */
function slotForCommit(next: ActiveAccountSettingsSnapshot): AccountSettingsSlot {
  const session = readSharedHostSession();
  const own = currentSlot();
  if (!session || !next.scopeKey || own.scopeKey === next.scopeKey) return own;
  const unbound = own.scopeKey === undefined;
  let slot = hostedAccountSlots.get(next.scopeKey);
  if (!slot) {
    slot = unbound ? own : createAccountSettingsSlot();
    slot.scopeKey = next.scopeKey;
    hostedAccountSlots.set(next.scopeKey, slot);
  } else if (unbound) {
    // Listeners this Session registered before its Account was known follow it.
    for (const listener of own.listeners) slot.listeners.add(listener);
    for (const listener of own.connectedServiceProjectionListeners) slot.connectedServiceProjectionListeners.add(listener);
  }
  if (unbound) hostedSessionSlots.set(session, slot);
  return slot;
}

function subscribeInCurrentSlot<T>(select: (slot: AccountSettingsSlot) => Set<T>, listener: T): () => void {
  const session = readSharedHostSession();
  const subscribed = currentSlot();
  select(subscribed).add(listener);
  return () => {
    select(subscribed).delete(listener);
    const bound = session && hostedSessionSlots.get(session);
    if (bound) select(bound).delete(listener);
  };
}

// Opened domains belong to the Account lifetime, not the preference revision.
const accountCatalogFields = [
  'profileCatalog', 'approvalProfileCatalog', 'providerConnectionsCatalog', 'promptLibraryCatalog', 'acpCatalog', 'mcpServerCatalog',
  'connectedConfigurationCatalog', 'connectedPurposeCatalog',
  'remoteHostCatalog', 'notificationChannelCatalog', 'connectedPresentationCatalog', 'connectedAcknowledgementsCatalog',
] as const satisfies readonly (keyof ActiveAccountSettingsSnapshot)[];
const independentAccountFields = [
  ...accountCatalogFields, 'savedSecretResources', 'savedSecretCatalogState',
] as const satisfies readonly (keyof ActiveAccountSettingsSnapshot)[];

function zeroRetiredSavedSecretResourceDataKeys(
  previous: readonly SavedSecretCatalogResourceInputV1[] | undefined,
  next: readonly SavedSecretCatalogResourceInputV1[] | undefined,
): void {
  if (!previous) return;
  const retainedKeys = new Set(
    (next ?? []).flatMap((resource) => resource.resourceDataKey ? [resource.resourceDataKey] : []),
  );
  for (const resource of previous) {
    if (resource.resourceDataKey && !retainedKeys.has(resource.resourceDataKey)) {
      resource.resourceDataKey.fill(0);
    }
  }
}

function belongsToSameAccount(
  previous: ActiveAccountSettingsSnapshot,
  next: ActiveAccountSettingsSnapshot,
): boolean {
  if (previous.scopeKey && next.scopeKey) {
    return previous.scopeKey === next.scopeKey;
  }
  // An unscoped replacement cannot prove that it belongs to the same Account.
  return previous === next;
}

function emitActiveAccountSettingsSnapshot(
  slot: AccountSettingsSlot,
  next: ActiveAccountSettingsSnapshot | null,
): void {
  const previous = slot.published;
  slot.published = next;
  if (previous && next && belongsToSameAccount(previous, next)
    && (previous.source === 'none') === (next.source === 'none')) {
    // Revision and timing advance synchronous admission without replacing
    // consumed facts. Source transitions still change read authority.
    const { settingsVersion: _previousVersion, loadedAtMs: _previousLoadedAt, ...previousFacts } = previous;
    const { settingsVersion: _nextVersion, loadedAtMs: _nextLoadedAt, ...nextFacts } = next;
    if (isDeepStrictEqual(previousFacts, nextFacts)) return;
  }
  for (const listener of slot.listeners) {
    try {
      listener(previous, next);
    } catch {
      // The accepted local winner must not roll back because a consumer wake failed.
    }
  }
}

/** Settle only the observed facets; synchronous admission still reads `active`. */
function publishSettledAccountCatalog(
  slot: AccountSettingsSlot,
  next: ActiveAccountSettingsSnapshot,
  facets: readonly typeof independentAccountFields[number][],
  unchanged: boolean,
): void {
  const { published } = slot;
  const publication = published && belongsToSameAccount(published, next)
    ? { ...published, ...Object.fromEntries(facets.map(facet => [facet, next[facet]])) }
    : next;
  if (unchanged) slot.published = publication;
  else emitActiveAccountSettingsSnapshot(slot, publication);
}

/** An unrelated preference write does not replace unchanged admitted values. */
function preserveEqualPreferenceValues<T extends object>(previous: T, next: T): T {
  if (previous === next) return next;
  const keys = Object.keys(next) as (keyof T)[];
  let shared = next;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(previous, key) || Object.is(previous[key], next[key])) continue;
    if (isDeepStrictEqual(previous[key], next[key])) {
      if (shared === next) shared = { ...next };
      shared[key] = previous[key];
    }
  }
  return Object.keys(previous).length === keys.length
    && keys.every(key => Object.prototype.hasOwnProperty.call(previous, key) && Object.is(previous[key], shared[key]))
    ? previous : shared;
}

/** One inheritance policy for daemon and issued-invocation preference refreshes. */
export function preserveAccountCatalogsInSnapshot(
  previous: ActiveAccountSettingsSnapshot | null,
  next: ActiveAccountSettingsSnapshot,
  previousSource?: ActiveAccountSettingsSnapshot | null,
): ActiveAccountSettingsSnapshot {
  // A captured reader can hydrate domains privately. Refreshing its source's
  // preferences or another domain must retain those reads when the source did
  // not change that domain; an actual source change still wins.
  const sourceUnchangedAccount = previousSource && belongsToSameAccount(previousSource, next);
  const inherited = previous && belongsToSameAccount(previous, next)
    ? independentAccountFields.filter(field => (next[field] === undefined
      || sourceUnchangedAccount && next[field] === previousSource[field]) && previous[field] !== undefined)
    : [];
  let accepted: ActiveAccountSettingsSnapshot = inherited.length > 0 && previous
    ? { ...next, ...Object.fromEntries(inherited.map(field => [field, previous[field]])) }
    : next;
  if (previous && belongsToSameAccount(previous, accepted)) {
    // A private source read can be newer than the ambient Settings underneath
    // an independent catalog publication. Keep that accepted Settings read,
    // while catalogs and current key material still reconcile from the source.
    if (accepted.settingsVersion < previous.settingsVersion) {
      accepted = { ...accepted, source: previous.source, settings: previous.settings,
        rawSettings: previous.rawSettings, settingsVersion: previous.settingsVersion, loadedAtMs: previous.loadedAtMs };
    }
    // A newer observation can advance revision/timing without changing the
    // preferences or material consumed by an admitted operation.
    const actionsSettingsV1 = accepted.settings.actionsSettingsV1 === previous.settings.actionsSettingsV1
      ? previous.settings.actionsSettingsV1
      : normalizeActionsSettingsV1(accepted.settings.actionsSettingsV1, previous.settings.actionsSettingsV1);
    const settings = preserveEqualPreferenceValues(previous.settings,
      actionsSettingsV1 === accepted.settings.actionsSettingsV1 ? accepted.settings : { ...accepted.settings, actionsSettingsV1 });
    const rawSettings = previous.rawSettings && accepted.rawSettings
      ? preserveEqualPreferenceValues(previous.rawSettings, accepted.rawSettings) : accepted.rawSettings;
    const settingsSecretsReadKeys = isDeepStrictEqual(previous.settingsSecretsReadKeys, accepted.settingsSecretsReadKeys)
      ? previous.settingsSecretsReadKeys : accepted.settingsSecretsReadKeys;
    if (settings !== accepted.settings || rawSettings !== accepted.rawSettings
      || settingsSecretsReadKeys !== accepted.settingsSecretsReadKeys) {
      accepted = { ...accepted, settings, settingsSecretsReadKeys,
        ...(rawSettings !== accepted.rawSettings ? { rawSettings } : {}) };
    }
    for (const field of ['connectedConfigurationCatalog', 'connectedPurposeCatalog'] as const) {
      const catalog = accepted[field];
      if (catalog?.status === 'ready') accepted = { ...accepted,
        [field]: preserveConnectedAccountCatalogCleanup(previous[field], catalog) };
    }
    if (accepted.providerConnectionsCatalog && accepted.providerConnectionsCatalog !== previous.providerConnectionsCatalog) accepted = { ...accepted,
      providerConnectionsCatalog: preserveProviderConnectionsCatalogAuthority(
        previous.providerConnectionsCatalog, accepted.providerConnectionsCatalog),
    };
  }
  if (previous && belongsToSameAccount(previous, accepted)
    && !sameAccountSettingsReadCustody(previous, accepted)) {
    accepted = {
      ...accepted,
      ...(previous.mcpServerCatalog !== undefined ? { mcpServerCatalog: { status: 'loading' as const } } : {}),
      ...(previous.providerConnectionsCatalog !== undefined ? { providerConnectionsCatalog: { status: 'loading' as const } } : {}),
      ...(previous.connectedConfigurationCatalog !== undefined ? { connectedConfigurationCatalog: { status: 'loading' as const } } : {}),
      ...(previous.connectedPurposeCatalog !== undefined ? { connectedPurposeCatalog: { status: 'loading' as const } } : {}),
      ...(previous.remoteHostCatalog !== undefined ? { remoteHostCatalog: { status: 'loading' as const } } : {}),
      ...(previous.notificationChannelCatalog !== undefined ? { notificationChannelCatalog: { status: 'loading' as const } } : {}),
      ...(previous.connectedPresentationCatalog !== undefined ? { connectedPresentationCatalog: { status: 'loading' as const } } : {}),
      ...(previous.connectedAcknowledgementsCatalog !== undefined ? { connectedAcknowledgementsCatalog: { status: 'loading' as const } } : {}),
    };
  }
  if (previous && belongsToSameAccount(previous, accepted) && previous.acpCatalog !== undefined
    && (!sameAccountSettingsReadCustody(previous, accepted)
      || accepted.acpCatalog?.status === 'ready' && accepted.acpCatalog.revision === 'absent'
        && accepted.acpCatalog.sourceSettingsVersion !== accepted.settingsVersion
        && (Object.hasOwn(accepted.rawSettings ?? {}, 'acpCatalogSettingsV1')
          || Object.hasOwn(previous.rawSettings ?? {}, 'acpCatalogSettingsV1')))) {
    accepted = { ...accepted, acpCatalog: { status: 'loading' } };
  }
  return accepted;
}

/** The sole publication cut for account settings (per Account in a session host). */
export function commitActiveAccountSettingsSnapshot(
  next: ActiveAccountSettingsSnapshot,
  openedEncryptedNetworkContent = false,
): ActiveAccountSettingsSnapshotCommit {
  const slot = slotForCommit(next);
  const previous = slot.active;
  const keyMaterialChanged = previous !== null
    && !sameAccountSettingsReadCustody(previous, next);
  if (
    previous?.scopeKey
    && next.scopeKey === previous.scopeKey
    && next.settingsVersion <= previous.settingsVersion
    // A first network read can confirm the cached revision (including empty
    // version zero). Opening an encrypted network revision also admits a
    // changed read-key set for that revision. Home advances the current
    // Settings revision when it changes Account mode.
    && !(next.settingsVersion === previous.settingsVersion
      && next.source === 'network' && next.rawSettings !== undefined
      && (previous.source !== 'network' || (openedEncryptedNetworkContent && keyMaterialChanged)))
  ) {
    return { snapshot: previous, didCommit: false };
  }
  let accepted = preserveAccountCatalogsInSnapshot(previous, next);
  // The first Settings read key is the canonical write key. Recovery-secret
  // credentials additionally carry a legacy fallback; changing that fallback
  // availability does not retire the Account admitted with the same canonical key.
  const lifetimeChanged = !previous || !belongsToSameAccount(previous, accepted)
    || previous.settingsCurrentContentFingerprint !== accepted.settingsCurrentContentFingerprint
    || !isDeepStrictEqual(previous.settingsSecretsReadKeys[0], accepted.settingsSecretsReadKeys[0]);
  if (lifetimeChanged) {
    slot.lifetimeToken = ++lifetimeTokenSequence;
    slot.lifetimeEpoch += 1;
    slot.acpCatalogRevision = undefined;
    slot.connectedServiceProjectionRevisions.clear();
    slot.connectedServicesProjectionRevision = 0;
  }
  if (accepted.acpCatalog) {
    const admission = resolveAcpCatalogRevisionAdmission({ catalog: accepted.acpCatalog,
      retainedRevision: slot.acpCatalogRevision, settingsVersion: accepted.settingsVersion });
    if (admission.status === 'stale') accepted = { ...accepted, acpCatalog: previous?.acpCatalog };
    else slot.acpCatalogRevision = admission.revision;
  }
  zeroRetiredSavedSecretResourceDataKeys(previous?.savedSecretResources, accepted.savedSecretResources);
  slot.active = accepted;
  // Settings cannot settle another owner's in-flight catalog observation.
  // Key retirement and Account replacement still publish their withdrawal.
  const settled = slot.published;
  const retained = !lifetimeChanged && settled
    ? independentAccountFields.filter(field => accepted[field] !== settled[field]) : [];
  const publication = retained.length > 0 && settled
    ? { ...accepted, ...Object.fromEntries(retained.map(field => [field, settled[field]])) }
    : accepted;
  emitActiveAccountSettingsSnapshot(slot, publication);
  return { snapshot: accepted, didCommit: true };
}

export function setActiveAccountSettingsSnapshot(next: ActiveAccountSettingsSnapshot): void {
  commitActiveAccountSettingsSnapshot(next);
}

export function getActiveAccountSettingsSnapshot(): ActiveAccountSettingsSnapshot | null {
  return currentSlot().active;
}

/** One admission rule for daemon and invocation projections of the same ACP row. */
export function resolveAcpCatalogRevisionAdmission(input: Readonly<{
  catalog: AcpCatalogSnapshotV1; retainedRevision?: number; settingsVersion: number;
}>): Readonly<{ status: 'stale' }> | Readonly<{ status: 'admitted'; revision: number | undefined }> {
  const { catalog, retainedRevision } = input;
  if (catalog.status === 'ready' || catalog.status === 'partial' || catalog.status === 'unavailable') {
    if (typeof catalog.revision === 'number') {
      return retainedRevision !== undefined && catalog.revision < retainedRevision
        ? { status: 'stale' } : { status: 'admitted', revision: catalog.revision };
    }
    if (catalog.status !== 'unavailable' && (retainedRevision !== undefined || catalog.status === 'ready'
      && catalog.sourceSettingsVersion !== input.settingsVersion)) return { status: 'stale' };
  }
  return { status: 'admitted', revision: retainedRevision };
}

/** The existing Account publication owner carries ACP row revisions independently of preferences. */
export function commitActiveAcpCatalog(input: Readonly<{
  scopeKey: string; lifetimeToken: number; catalog: AcpCatalogSnapshotV1;
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const { active: previous, published } = slot;
  if (!previous || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) return false;
  const admission = resolveAcpCatalogRevisionAdmission({ catalog: input.catalog,
    retainedRevision: slot.acpCatalogRevision, settingsVersion: previous.settingsVersion });
  if (admission.status === 'stale') return false;
  slot.acpCatalogRevision = admission.revision;
  const unchanged = published?.scopeKey === input.scopeKey && isDeepStrictEqual(published.acpCatalog, input.catalog);
  const catalog = unchanged ? published!.acpCatalog! : input.catalog;
  if (unchanged && previous.acpCatalog === catalog && published?.settings === previous.settings) return true;
  const next = { ...previous, acpCatalog: catalog };
  slot.active = next;
  publishSettledAccountCatalog(slot, next, ['acpCatalog'], unchanged);
  return true;
}

export function beginActiveAcpCatalogRefresh(input: Readonly<{ scopeKey: string; lifetimeToken: number }>): boolean {
  const slot = slotFor(input.scopeKey);
  if (!slot.active || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) return false;
  slot.active = { ...slot.active, acpCatalog: { status: 'loading' } };
  return true;
}

export function readActiveAcpCatalog(): AcpCatalogSnapshotV1 {
  return currentSlot().active?.acpCatalog ?? { status: 'unavailable', reason: 'catalog-unobserved' };
}

/** Pure Account-catalog projection; Settings remains the sole persisted owner. */
export function resolveActiveSavedSecretCatalogCollisionState(
  snapshot: ActiveAccountSettingsSnapshot,
): SavedSecretCatalogCollisionStateV1 {
  return projectSavedSecretCatalogCollisionStateV1(snapshot.settings.secrets);
}

/**
 * Identifies the caller's Account incumbent lifetime.  Consumers that bind
 * authority across async work must capture this token, rather than treating a
 * matching scope key as proof that a retired Account lifetime is current again.
 */
export function getActiveAccountSettingsSnapshotLifetimeToken(): number {
  return currentSlot().lifetimeToken;
}

/** Admission to the original Account lifetime, independent of catalog availability. */
export function isActiveAccountSettingsSnapshotLifetimeCurrent(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): boolean {
  const { active, lifetimeToken } = slotFor(input.scopeKey);
  return active !== null && active.scopeKey === input.scopeKey && lifetimeToken === input.lifetimeToken;
}

/** Retained Settings source until the catalog transfer; the Account lifetime owns admission. */
export function readActiveAccountRoleOverrides(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): AccountRoleOverridesReadV1 {
  const { active } = slotFor(input.scopeKey);
  if (!active || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) {
    return { status: 'unavailable', reason: 'scope-retired' };
  }
  return readAccountRoleOverridesFromSnapshot(active);
}

/** Reads the same canonical retained/catalog representation for a finite requester snapshot. */
export function readAccountRoleOverridesFromSnapshot(active: ActiveAccountSettingsSnapshot): AccountRoleOverridesReadV1 {
  if (!active.promptLibraryCatalog) return { status: 'unavailable', reason: 'catalog-unobserved' };
  const read = readPromptLibraryCatalogRecordV1({ catalog: active.promptLibraryCatalog, key: 'role-overrides',
    rawSettings: active.source === 'none' ? undefined : active.rawSettings });
  if (read.status !== 'ready') return read;
  return read.record.key === 'role-overrides' ? { status: 'ready', overrides: read.record.value.overrides }
    : { status: 'unavailable', reason: 'invalid-stored-content' };
}

export type ActiveAccountPromptStackSources =
  | Readonly<{ status: 'ready'; accountEntries: readonly PromptStackEntryV1[]; profileEntries: readonly PromptStackEntryV1[] }>
  | Readonly<{ status: 'unavailable'; reason: string }>;

/** Current process-local source port for the canonical four-layer resolver. */
type AccountPromptStackSourceSelection = Readonly<{
  surface: 'coding' | 'voice';
  profileId?: string | null;
  /** Retained Session exclusions need row identity even when that Profile is now disabled. */
  profilePurpose?: 'active_context' | 'retained_exclusions';
  /** The canonical opened selection read, captured within this same Account lifetime. */
  profilesSnapshot?: AccountSettingsProfilesSnapshot;
  /** The Profile store's admitted addressed row for a cold catalog. */
  profileRecord?: ProfileCatalogRecordV1;
}>;

export function readActiveAccountPromptStackSources(input: AccountPromptStackSourceSelection & Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): ActiveAccountPromptStackSources {
  const { active } = slotFor(input.scopeKey);
  if (!active || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) {
    return { status: 'unavailable', reason: 'scope-retired' };
  }
  return readAccountPromptStackSources(active, input);
}

/** The same row custody reader serves active and privately captured Accounts. */
export function readAccountPromptStackSources(snapshot: ActiveAccountSettingsSnapshot,
  input: AccountPromptStackSourceSelection): ActiveAccountPromptStackSources {
  if (!snapshot.promptLibraryCatalog) return { status: 'unavailable', reason: 'catalog-unobserved' };
  const read = readPromptLibraryCatalogRecordV1({ catalog: snapshot.promptLibraryCatalog, key: input.surface,
    rawSettings: snapshot.source === 'none' ? undefined : snapshot.rawSettings });
  if (read.status !== 'ready') return read;
  if (read.record.key !== 'coding' && read.record.key !== 'voice') return { status: 'unavailable', reason: 'invalid-stored-content' };
  const accountEntries = read.record.value.entries;
  const profile = readAccountProfilePromptStackSources(snapshot, input);
  return profile.status === 'ready' ? { ...profile, accountEntries } : profile;
}

/** Selected Profile custody does not depend on an optional Account surface row. */
export function readAccountProfilePromptStackSources(snapshot: ActiveAccountSettingsSnapshot,
  input: Pick<AccountPromptStackSourceSelection, 'profileId' | 'profilePurpose' | 'profilesSnapshot' | 'profileRecord'>):
  Readonly<{ status: 'ready'; profileEntries: readonly PromptStackEntryV1[] }> | Readonly<{ status: 'unavailable'; reason: string }> {
  const { profileId } = input;
  if (!profileId) return { status: 'ready', profileEntries: [] };
  const catalog = snapshot.profileCatalog;
  const destination = catalog?.status === 'ready' && (catalog.authority === 'active' || catalog.source === 'destination')
    ? catalog : undefined;
  const selected = !catalog || catalog.status === 'loading' ? input.profileRecord
    : destination?.records.find(({ record }) => record.id === profileId);
  if (selected) {
    if (!selected.record.enabled && input.profilePurpose !== 'retained_exclusions') {
      return { status: 'unavailable', reason: 'profile-target-unavailable' };
    }
    return { status: 'ready', profileEntries: selected.record.promptStack };
  }
  if (catalog && catalog.status !== 'ready') {
    return { status: 'unavailable', reason: catalog.status === 'unavailable' ? catalog.reason : 'profile-catalog-incomplete' };
  }
  if (destination) {
    const visible = input.profilesSnapshot?.visibleProfiles.filter(profile => profile.id === profileId);
    const profile = visible?.length === 1 ? visible[0] : undefined;
    if (!profile || profile.profileRecordRevision !== undefined || profile.enabled === false
      || input.profilesSnapshot?.enabledByProfileId[profileId] === false) {
      return { status: 'unavailable', reason: 'profile-target-unavailable' };
    }
    // Grants and builtin presets can be real selections without a private
    // membership row. Their opened public Profile supplies the layer; row
    // absence alone and retained Settings roots never authorize it.
    return { status: 'ready', profileEntries: profile.promptStack ?? [] };
  }
  if (snapshot.source === 'none' || !snapshot.rawSettings) return { status: 'unavailable', reason: 'source-unavailable' };
  const retained = readRetainedPromptLibraryInventoryV1(snapshot.rawSettings);
  if (retained.diagnostics.some(({ key }) => key === 'coding' || key === 'voice')) return { status: 'unavailable', reason: 'invalid-stored-content' };
  return { status: 'ready', profileEntries: retained.profileStacksById[profileId] ?? [] };
}

type AccountCatalogFacet = typeof accountCatalogFields[number];
type AccountCatalogIncumbent = Readonly<{ scopeKey: string; lifetimeToken: number }>;

/** One publication policy for opened domain catalogs within the same Account lifetime. */
function commitActiveAccountCatalog<Key extends AccountCatalogFacet>(input: AccountCatalogIncumbent & Readonly<{
  facet: Key; catalog: NonNullable<ActiveAccountSettingsSnapshot[Key]>;
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const { active: previous, published } = slot;
  if (!previous || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) return false;
  const incumbent = published?.scopeKey === input.scopeKey ? published[input.facet] : undefined;
  const unchanged = incumbent !== undefined && JSON.stringify(incumbent) === JSON.stringify(input.catalog);
  // Finishing a readable catalog phase must not withdraw consumers of that same snapshot.
  if (unchanged && previous[input.facet] === incumbent && published?.settings === previous.settings) return true;
  const next: ActiveAccountSettingsSnapshot = { ...previous, [input.facet]: unchanged ? incumbent : input.catalog };
  slot.active = next;
  publishSettledAccountCatalog(slot, next, [input.facet], unchanged);
  return true;
}

function beginActiveAccountCatalogRefresh(input: AccountCatalogIncumbent, facet: AccountCatalogFacet): boolean {
  const slot = slotFor(input.scopeKey);
  if (!slot.active || !isActiveAccountSettingsSnapshotLifetimeCurrent(input)) return false;
  slot.active = { ...slot.active, [facet]: { status: 'loading' } };
  return true;
}

/** Catalog refresh shares the Account publication owner, not the Settings version. */
export function commitActivePromptLibraryCatalog(input: Readonly<{
  scopeKey: string; lifetimeToken: number; catalog: PromptLibraryCatalogSnapshotV1;
}>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'promptLibraryCatalog' });
}

export function beginActivePromptLibraryCatalogRefresh(input: Readonly<{ scopeKey: string; lifetimeToken: number }>): boolean {
  return beginActiveAccountCatalogRefresh(input, 'promptLibraryCatalog');
}

export function readActivePromptLibraryCatalog(): PromptLibraryCatalogSnapshotV1 {
  return currentSlot().active?.promptLibraryCatalog ?? { status: 'loading' };
}

export function commitActiveMcpServerCatalog(input: AccountCatalogIncumbent & Readonly<{
  catalog: McpServerCatalogSnapshotV1;
}>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'mcpServerCatalog' });
}

export function beginActiveMcpServerCatalogRefresh(input: AccountCatalogIncumbent): boolean {
  return beginActiveAccountCatalogRefresh(input, 'mcpServerCatalog');
}

export function readActiveMcpServerCatalog(): McpServerCatalogSnapshotV1 {
  return currentSlot().active?.mcpServerCatalog ?? { status: 'loading' };
}

/** Change only the typed Profile facet; Account preferences and their revision stay untouched. */
export function replaceProfileCatalogInSnapshot(snapshot: ActiveAccountSettingsSnapshot,
  catalog: ProfileCatalogSnapshotV1): ActiveAccountSettingsSnapshot {
  return { ...snapshot, profileCatalog: catalog };
}

/** Same Account publication cut, independent of the preference-document revision. */
export function commitActiveProfileCatalog(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
  catalog: ProfileCatalogSnapshotV1;
}>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'profileCatalog' });
}

export function commitActiveApprovalProfileCatalog(input: AccountCatalogIncumbent & Readonly<{
  catalog: NonNullable<ActiveAccountSettingsSnapshot['approvalProfileCatalog']>;
}>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'approvalProfileCatalog' });
}

/** Withdraw runtime admission synchronously while the existing loader reobserves its Home. */
export function beginActiveProfileCatalogRefresh(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): boolean {
  return beginActiveAccountCatalogRefresh(input, 'profileCatalog');
}

export function readActiveProfileCatalog(): ProfileCatalogSnapshotV1 {
  return currentSlot().active?.profileCatalog ?? { status: 'loading' };
}

export function readConnectedAccountCatalogFromSnapshot(snapshot: ActiveAccountSettingsSnapshot | null,
  key: ConnectedAccountCatalogKeyV1): ConnectedAccountCatalogSnapshotV1 {
  return (key === 'configurations' ? snapshot?.connectedConfigurationCatalog : snapshot?.connectedPurposeCatalog)
    ?? { status: 'loading' };
}

/** Admitted readers consume the settled publication while its owner reobserves a row. */
export function readPublishedConnectedAccountCatalog(input: Readonly<{
  key: ConnectedAccountCatalogKeyV1; scopeKey: string;
}>): ConnectedAccountCatalogSnapshotV1 {
  const { active, published } = slotFor(input.scopeKey);
  if (!active || active.scopeKey !== input.scopeKey) return { status: 'unavailable', reason: 'scope-retired' };
  return readConnectedAccountCatalogFromSnapshot(published, input.key);
}

/** A row reobservation precedes cleanup; omitted phase metadata cannot erase the same row's observed outcome. */
export function preserveConnectedAccountCatalogCleanup(
  previous: ConnectedAccountCatalogSnapshotV1 | undefined,
  next: ConnectedAccountCatalogSnapshotV1,
): ConnectedAccountCatalogSnapshotV1 {
  if (previous === next) return next;
  if (previous?.status !== 'ready' || next.status !== 'ready'
    || !isDeepStrictEqual(previous.record, next.record)) return next;
  return { ...next, record: previous.record,
    ...(previous.cleanup !== undefined && next.cleanup === undefined && previous.revision === next.revision
      ? { cleanup: previous.cleanup } : {}) };
}

/** The row revision is independent of Account preferences; the existing Account lifetime owns publication. */
export function commitActiveConnectedAccountCatalog(input: Readonly<{
  scopeKey: string; lifetimeToken: number; key: ConnectedAccountCatalogKeyV1; catalog: ConnectedAccountCatalogSnapshotV1;
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const { active, published } = slot;
  if (!active || active.scopeKey !== input.scopeKey || slot.lifetimeToken !== input.lifetimeToken
    || input.catalog.status === 'ready' && input.catalog.record.key !== input.key) return false;
  const incumbent = published?.scopeKey === input.scopeKey
    ? readConnectedAccountCatalogFromSnapshot(published, input.key) : undefined;
  const observed = preserveConnectedAccountCatalogCleanup(incumbent, input.catalog);
  const unchanged = incumbent !== undefined && isDeepStrictEqual(incumbent, observed);
  const catalog = unchanged ? incumbent : observed;
  const next = input.key === 'configurations' ? { ...active, connectedConfigurationCatalog: catalog }
    : { ...active, connectedPurposeCatalog: catalog };
  slot.active = next;
  publishSettledAccountCatalog(slot, next,
    [input.key === 'configurations' ? 'connectedConfigurationCatalog' : 'connectedPurposeCatalog'], unchanged);
  return true;
}

/** Withdraw admission while a row hint is reobserved, without emitting a transient empty choice. */
export function beginActiveConnectedAccountCatalogRefresh(input: Readonly<{
  scopeKey: string; lifetimeToken: number; key: ConnectedAccountCatalogKeyV1;
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const { active } = slot;
  if (!active || active.scopeKey !== input.scopeKey || slot.lifetimeToken !== input.lifetimeToken) return false;
  slot.active = input.key === 'configurations' ? { ...active, connectedConfigurationCatalog: { status: 'loading' } }
    : { ...active, connectedPurposeCatalog: { status: 'loading' } };
  return true;
}

/** Change the Provider facet without serializing a domain mirror in preferences. */
export function replaceProviderConnectionsCatalogInSnapshot(snapshot: ActiveAccountSettingsSnapshot,
  catalog: ProviderConnectionsCatalogSnapshotV1): ActiveAccountSettingsSnapshot {
  return { ...snapshot, providerConnectionsCatalog: preserveProviderConnectionsCatalogAuthority(snapshot.providerConnectionsCatalog, catalog) };
}

export function commitActiveProviderConnectionsCatalog(input: Readonly<{
  scopeKey: string; lifetimeToken: number; catalog: ProviderConnectionsCatalogSnapshotV1;
}>): boolean {
  const { published } = slotFor(input.scopeKey);
  const incumbent = published?.scopeKey === input.scopeKey ? published.providerConnectionsCatalog : undefined;
  const catalog = preserveProviderConnectionsCatalogAuthority(incumbent, input.catalog);
  return commitActiveAccountCatalog({ ...input, catalog, facet: 'providerConnectionsCatalog' });
}

export function beginActiveProviderConnectionsCatalogRefresh(input: Readonly<{ scopeKey: string; lifetimeToken: number }>): boolean {
  return beginActiveAccountCatalogRefresh(input, 'providerConnectionsCatalog');
}

export function readActiveProviderConnectionsCatalog(): ProviderConnectionsCatalogSnapshotV1 {
  return currentSlot().active?.providerConnectionsCatalog ?? { status: 'loading' };
}

export function commitActiveRemoteHostCatalog(input: AccountCatalogIncumbent & Readonly<{ catalog: RemoteHostCatalogSnapshotV1 }>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'remoteHostCatalog' });
}

export function beginActiveRemoteHostCatalogRefresh(input: AccountCatalogIncumbent): boolean {
  return beginActiveAccountCatalogRefresh(input, 'remoteHostCatalog');
}

export function readActiveRemoteHostCatalog(): RemoteHostCatalogSnapshotV1 {
  return currentSlot().active?.remoteHostCatalog ?? { status: 'loading' };
}

export function commitActiveNotificationChannelCatalog(input: AccountCatalogIncumbent & Readonly<{ catalog: NotificationChannelCatalogSnapshotV1 }>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'notificationChannelCatalog' });
}

/** Finite requester publication never mutates the daemon Account incumbent. */
export function replaceNotificationChannelCatalogInSnapshot(snapshot: ActiveAccountSettingsSnapshot,
  catalog: NotificationChannelCatalogSnapshotV1): ActiveAccountSettingsSnapshot {
  return { ...snapshot, notificationChannelCatalog: catalog };
}

export function beginActiveNotificationChannelCatalogRefresh(input: AccountCatalogIncumbent): boolean {
  return beginActiveAccountCatalogRefresh(input, 'notificationChannelCatalog');
}

/** A read that failed, for example while the Home restarted, is not a result: the next send or list reads again. */
export function notificationChannelCatalogNeedsRead(catalog: NotificationChannelCatalogSnapshotV1 | undefined): boolean {
  return !catalog || catalog.status === 'loading' || catalog.status === 'unavailable';
}

export function readActiveNotificationChannelCatalog(): NotificationChannelCatalogSnapshotV1 {
  return currentSlot().active?.notificationChannelCatalog ?? { status: 'loading' };
}

export function commitActiveConnectedPresentationCatalog(input: AccountCatalogIncumbent & Readonly<{ catalog: ConnectedPresentationCatalogSnapshotV1 }>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'connectedPresentationCatalog' });
}

export function beginActiveConnectedPresentationCatalogRefresh(input: AccountCatalogIncumbent): boolean {
  return beginActiveAccountCatalogRefresh(input, 'connectedPresentationCatalog');
}

export function readActiveConnectedPresentationCatalog(): ConnectedPresentationCatalogSnapshotV1 {
  return currentSlot().active?.connectedPresentationCatalog ?? { status: 'loading' };
}

export function commitActiveConnectedAcknowledgementsCatalog(input: AccountCatalogIncumbent & Readonly<{ catalog: ConnectedAcknowledgementsCatalogSnapshotV1 }>): boolean {
  return commitActiveAccountCatalog({ ...input, facet: 'connectedAcknowledgementsCatalog' });
}

export function beginActiveConnectedAcknowledgementsCatalogRefresh(input: AccountCatalogIncumbent): boolean {
  return beginActiveAccountCatalogRefresh(input, 'connectedAcknowledgementsCatalog');
}

export function readActiveConnectedAcknowledgementsCatalog(): ConnectedAcknowledgementsCatalogSnapshotV1 {
  return currentSlot().active?.connectedAcknowledgementsCatalog ?? { status: 'loading' };
}

/** Only the transient import outcome changes; raw preferences, version and keys retain identity. */
export function replaceSavedSecretLegacyImportInSnapshot(snapshot: ActiveAccountSettingsSnapshot,
  result: SavedSecretLegacyImportResultV1): ActiveAccountSettingsSnapshot {
  if (JSON.stringify(snapshot.savedSecretLegacyImport) === JSON.stringify(result)) return snapshot;
  return { ...snapshot, savedSecretLegacyImport: result };
}

export function commitActiveSavedSecretLegacyImport(input: Readonly<{
  scopeKey: string; lifetimeToken: number; expectedSettingsVersion: number; result: SavedSecretLegacyImportResultV1;
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const { active } = slot;
  if (!active || active.scopeKey !== input.scopeKey || slot.lifetimeToken !== input.lifetimeToken
    || active.settingsVersion !== input.expectedSettingsVersion) return false;
  const previous = active;
  const next = replaceSavedSecretLegacyImportInSnapshot(active, input.result);
  slot.active = next;
  // Operation callers read the diagnostic from the returned/current snapshot.
  // A cleanup result is not a material change and must not restart Sessions.
  if (slot.published === previous) slot.published = next;
  return true;
}

/** Publishes a resource-catalog refresh without pretending Settings advanced. */
export function commitActiveSavedSecretCatalog(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
  resources: readonly SavedSecretCatalogResourceInputV1[];
  state: SavedSecretCatalogState;
  /** A batch refresh settles only the rows it read; omitted, the commit settles every row. */
  settledResourceIds?: readonly string[];
}>): boolean {
  const slot = slotFor(input.scopeKey);
  const previous = slot.active;
  if (!previous || previous.scopeKey !== input.scopeKey || slot.lifetimeToken !== input.lifetimeToken) return false;
  const next = replaceSavedSecretCatalogInSnapshot(previous, input);
  slot.active = next;
  settleSavedSecretRefresh(slot, input.settledResourceIds);
  publishSavedSecretCatalogIfChanged(slot, next);
  return true;
}

function refreshingSavedSecretIds(slot: AccountSettingsSlot): Set<string> | undefined {
  const refreshing = slot.savedSecretRefreshing;
  return refreshing?.lifetimeToken === slot.lifetimeToken ? refreshing.ids : undefined;
}

function settleSavedSecretRefresh(slot: AccountSettingsSlot, resourceIds?: readonly string[]): void {
  const refreshing = refreshingSavedSecretIds(slot);
  if (!refreshing) return;
  if (!resourceIds) refreshing.clear();
  else for (const id of resourceIds) refreshing.delete(id);
}

/** Same material retirement for active Account and invocation-local custody. */
export function replaceSavedSecretCatalogInSnapshot(
  snapshot: ActiveAccountSettingsSnapshot,
  input: Readonly<{ resources: readonly SavedSecretCatalogResourceInputV1[]; state: SavedSecretCatalogState }>,
): ActiveAccountSettingsSnapshot {
  zeroRetiredSavedSecretResourceDataKeys(snapshot.savedSecretResources, input.resources);
  return { ...snapshot, savedSecretResources: input.resources, savedSecretCatalogState: input.state };
}

/** Withdraws all material, or only a finite operation's selected batch while it is re-read. */
export function withdrawSavedSecretCatalogInSnapshot(snapshot: ActiveAccountSettingsSnapshot,
  resourceIds?: readonly string[]): ActiveAccountSettingsSnapshot {
  const resources = (snapshot.savedSecretResources ?? []).map((resource) => {
    if (resourceIds && !resourceIds.includes(resource.resourceId)) return resource;
    const { resourceDataKey, resourceKeyFailureCause: _priorOpenFailure, ...retired } = resource;
    resourceDataKey?.fill(0);
    return { ...retired, storedContent: null };
  });
  return replaceSavedSecretCatalogInSnapshot(snapshot, { resources, state: 'temporarily_unavailable' });
}

function withdrawSavedSecretCatalogMaterial(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
  resourceIds?: readonly string[];
}>): ActiveAccountSettingsSnapshot | null {
  const slot = slotFor(input.scopeKey);
  const previous = slot.active;
  if (!previous || previous.scopeKey !== input.scopeKey || slot.lifetimeToken !== input.lifetimeToken) return null;
  const next = withdrawSavedSecretCatalogInSnapshot(previous, input.resourceIds);
  slot.active = next;
  return next;
}

/**
 * The listener-visible content of a catalog publication. Opened resource DEKs
 * are derived from the row's envelope and change only with its stored content,
 * so only their presence is part of the logical catalog.
 */
function savedSecretCatalogPublicationKey(snapshot: ActiveAccountSettingsSnapshot): string {
  return JSON.stringify([
    snapshot.savedSecretCatalogState ?? null,
    (snapshot.savedSecretResources ?? []).map(({ resourceDataKey, ...resource }) => [
      resource,
      resourceDataKey !== undefined,
    ]),
  ]);
}

/**
 * A catalog refresh re-observes the Home on every AccountChange wake and every
 * operation admission. Listeners restart Sessions and prepare direct material,
 * so they are woken only when the authorized catalog actually changed
 * (teams-lane-10 08 §5.8; 06 L10D-R13).
 */
function publishSavedSecretCatalogIfChanged(slot: AccountSettingsSlot, active: ActiveAccountSettingsSnapshot): void {
  const { published } = slot;
  // A row another refresh withdrew stays at its settled value for listeners
  // until that refresh settles it; `active` keeps it withdrawn meanwhile.
  const refreshing = refreshingSavedSecretIds(slot);
  const publishedRows = refreshing?.size && published && published.scopeKey === active.scopeKey
    ? new Map((published.savedSecretResources ?? []).map(row => [row.resourceId, row])) : undefined;
  const next = publishedRows && active.savedSecretResources ? { ...active, savedSecretResources: active.savedSecretResources
    .map(row => refreshing!.has(row.resourceId) ? publishedRows.get(row.resourceId) ?? row : row) } : active;
  const unchanged = Boolean(
    published
    && published.scopeKey === next.scopeKey
    && published.settings === next.settings
    && savedSecretCatalogPublicationKey(published) === savedSecretCatalogPublicationKey(next)
  );
  publishSettledAccountCatalog(slot, next, ['savedSecretResources', 'savedSecretCatalogState'], unchanged);
}

/**
 * Starts a catalog refresh: a refresh is an authorization observation boundary,
 * so opened material is retired before waiting on the Home and synchronous
 * readers fail closed meanwhile. Nothing is published here; the refresh
 * publishes its outcome once, through `commitActiveSavedSecretCatalog` or
 * `withdrawActiveSavedSecretCatalog`, and only if it differs from what
 * listeners last observed.
 */
export function beginActiveSavedSecretCatalogRefresh(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
  /** A finite operation re-reads only its selected batch; other rows keep their material. */
  resourceIds?: readonly string[];
}>): boolean {
  const next = withdrawSavedSecretCatalogMaterial(input);
  if (!next) return false;
  const slot = slotFor(input.scopeKey);
  if (!refreshingSavedSecretIds(slot)) slot.savedSecretRefreshing = { lifetimeToken: slot.lifetimeToken, ids: new Set() };
  const refreshing = refreshingSavedSecretIds(slot)!;
  for (const id of input.resourceIds ?? (next.savedSecretResources ?? []).map(row => row.resourceId)) refreshing.add(id);
  return true;
}

/**
 * Fails shared material closed when the Home can no longer be observed while
 * retaining only repairable metadata for retry UX.
 */
export function withdrawActiveSavedSecretCatalog(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): boolean {
  const next = withdrawSavedSecretCatalogMaterial(input);
  if (!next) return false;
  const slot = slotFor(input.scopeKey);
  settleSavedSecretRefresh(slot);
  publishSavedSecretCatalogIfChanged(slot, next);
  return true;
}

/** Retires all shared material and metadata when the Teams master feature is disabled. */
export function disableActiveSavedSecretCatalog(input: Readonly<{
  scopeKey: string;
  lifetimeToken: number;
}>): boolean {
  return commitActiveSavedSecretCatalog({
    ...input,
    resources: Object.freeze([]),
    state: 'disabled',
  });
}

/**
 * Revokes the caller's Account Settings incumbent at logout.
 * Subscribers observe this transition so custody bound to the prior Account
 * cannot become current again if that Account is later selected anew.
 */
export function clearActiveAccountSettingsSnapshot(): void {
  const slot = currentSlot();
  const previous = slot.active;
  if (!previous) return;
  zeroRetiredSavedSecretResourceDataKeys(previous.savedSecretResources, undefined);
  slot.active = null;
  slot.acpCatalogRevision = undefined;
  slot.lifetimeToken = ++lifetimeTokenSequence;
  slot.lifetimeEpoch += 1;
  slot.connectedServiceProjectionRevisions.clear();
  slot.connectedServicesProjectionRevision = 0;
  emitActiveAccountSettingsSnapshot(slot, null);
}

export function resolveActiveAccountSettingsSnapshotRevision(
  snapshot: ActiveAccountSettingsSnapshot | null,
): string {
  if (!snapshot) return 'account-profile:bootstrap';
  return [
    snapshot.scopeKey ?? 'active',
    snapshot.settingsVersion,
    snapshot.loadedAtMs,
    snapshot.profileCatalog?.status ?? 'profiles-unobserved',
    snapshot.profileCatalog?.status === 'ready' || snapshot.profileCatalog?.status === 'partial'
      ? snapshot.profileCatalog.referenceGuardRevision : '',
    snapshot.profileCatalog?.status === 'ready' || snapshot.profileCatalog?.status === 'partial'
      ? `${snapshot.profileCatalog.authority}:${snapshot.profileCatalog.controlRevision}:${snapshot.profileCatalog.source ?? ''}` : '',
    snapshot.promptLibraryCatalog?.status ?? 'prompts-unobserved',
    snapshot.promptLibraryCatalog?.status === 'ready' || snapshot.promptLibraryCatalog?.status === 'partial'
      ? JSON.stringify([snapshot.promptLibraryCatalog.rows.map(({ record, revision }) => [record.key, revision]),
        snapshot.promptLibraryCatalog.tombstones, snapshot.promptLibraryCatalog.diagnostics]) : '',
    snapshot.providerConnectionsCatalog?.status ?? 'providers-unobserved',
    snapshot.providerConnectionsCatalog?.status === 'ready' || snapshot.providerConnectionsCatalog?.status === 'partial'
      ? snapshot.providerConnectionsCatalog.revision : '',
    snapshot.mcpServerCatalog?.status ?? 'mcp-unobserved',
    snapshot.mcpServerCatalog?.status === 'ready' || snapshot.mcpServerCatalog?.status === 'partial'
      ? `${snapshot.mcpServerCatalog.authority}:${snapshot.mcpServerCatalog.revision}` : '',
  ].join(':');
}

/**
 * Configured sources consume declared source settings and Connected Services, not
 * the independently hydrated Profile, Prompt, Provider or MCP catalogs. A
 * catalog publication or a newer read timestamp must not retire a live native
 * transcript follower. Keep actual source/availability changes and Account
 * lifetime or Connected Services revocation in the existing source lifecycle.
 */
export function resolveActiveAccountConfiguredExternalSessionSourceRevision(
  snapshot: ActiveAccountSettingsSnapshot | null,
  sources: readonly ExternalSessionSourceDeclarationInput[] = [],
  activeServerId: string | null = null,
  settingsFromPluginRecords = false,
  serverIdentityId: string | null = null,
): string {
  const slot = snapshot?.scopeKey ? slotFor(snapshot.scopeKey) : currentSlot();
  const sourceSettings = settingsFromPluginRecords ? [] : sources.filter(source => source.instances?.some(instance =>
    instance.kind === 'agentSetting' || instance.kind === 'agentSettingOverride')).map(declaration =>
    materializeExternalSessionSourceInstances({ declaration, agentSettings: snapshot?.settings, activeServerId, serverIdentityId }));
  // Key withdrawal must still fence retained source reads. Private source
  // settings and key material must not appear in revision diagnostics.
  const facts = createHash('sha256').update(JSON.stringify(sourceSettings));
  if (snapshot?.settingsCurrentContentFingerprint) facts.update(snapshot.settingsCurrentContentFingerprint);
  for (const key of snapshot?.settingsSecretsReadKeys ?? []) facts.update(`${key.length}:`).update(key);
  const services = configuredExternalSessionSourceServiceIds(sources);
  return [
    snapshot
      ? `${snapshot.scopeKey ?? 'active'}:${snapshot.source === 'none' ? 'unavailable' : 'available'}`
      : 'account-profile:bootstrap',
    facts.digest('hex'),
    'connected-services',
    slot.lifetimeToken,
    services.size > 0 ? slot.connectedServicesProjectionRevision : 0,
    ...Array.from(services).sort().map(serviceId => `${serviceId}:${slot.connectedServiceProjectionRevisions.get(serviceId) ?? 0}`),
  ].join(':');
}

function configuredExternalSessionSourceServiceIds(sources: readonly ExternalSessionSourceDeclarationInput[]): ReadonlySet<string> {
  return new Set(sources.flatMap(source => (source.instances ?? []).flatMap(instance =>
    instance.kind === 'connectedServiceProfiles' && typeof instance.serviceId === 'string' ? [instance.serviceId] : [])));
}

/**
 * Projection changes retire only the configured sources consuming that service.
 * They do not change Settings or settle independently refreshing catalogs.
 */
export function notifyActiveAccountConnectedServicesProjection(scopeKey: string,
  connectedServiceRefs?: readonly QualifiedConnectedAccountRef['service'][]): void {
  const slot = slotFor(scopeKey);
  const snapshot = slot.active;
  if (snapshot?.scopeKey && snapshot.scopeKey !== scopeKey) return;
  // Configured source declarations currently consume the scalar projection.
  // Use its canonical identity translator; novel services cannot affect it.
  const serviceIds = connectedServiceRefs === undefined ? undefined : new Set(connectedServiceRefs.flatMap(service => {
    const serviceId = readBuiltInLegacyConnectedServiceIdForQualifiedService(service);
    return serviceId ? [serviceId] : [];
  }));
  if (serviceIds?.size === 0) return;
  if (serviceIds) {
    for (const serviceId of serviceIds) {
      slot.connectedServiceProjectionRevisions.set(serviceId, (slot.connectedServiceProjectionRevisions.get(serviceId) ?? 0) + 1);
    }
  } else slot.connectedServicesProjectionRevision += 1;
  for (const listener of slot.connectedServiceProjectionListeners) {
    try { listener(serviceIds); } catch { /* One consumer cannot prevent projection invalidation. */ }
  }
}

/** Configured-source currentness includes its own projection, separate from Settings. */
export function subscribeActiveAccountConfiguredExternalSessionSourceRevision(
  listener: (revision: string) => void,
  sources: readonly ExternalSessionSourceDeclarationInput[] = [],
  activeServerId: string | null = null,
  settingsFromPluginRecords = false,
  serverIdentityId: string | null = null,
): () => void {
  const services = configuredExternalSessionSourceServiceIds(sources);
  const notify = () => listener(resolveActiveAccountConfiguredExternalSessionSourceRevision(currentSlot().active, sources, activeServerId, settingsFromPluginRecords, serverIdentityId));
  const onProjection = (serviceIds?: ReadonlySet<string>) => {
    if (services.size > 0 && (serviceIds === undefined || Array.from(serviceIds).some(serviceId => services.has(serviceId)))) notify();
  };
  const unsubscribe = subscribeActiveAccountSettingsKeys({ settings: settingsFromPluginRecords ? [] : configuredExternalSessionSourceSettingsKeys(sources) }, (previous, next) => {
    if (previous === next) return;
    if (!previous || !next || !belongsToSameAccount(previous, next)
      || resolveActiveAccountConfiguredExternalSessionSourceRevision(previous, sources, activeServerId, settingsFromPluginRecords, serverIdentityId)
        !== resolveActiveAccountConfiguredExternalSessionSourceRevision(next, sources, activeServerId, settingsFromPluginRecords, serverIdentityId)) notify();
  });
  const unsubscribeProjection = subscribeInCurrentSlot(slot => slot.connectedServiceProjectionListeners, onProjection);
  return () => { unsubscribe(); unsubscribeProjection(); };
}

export function resetActiveAccountSettingsSnapshotForTests(): void {
  for (const slot of hostedAccountSlots.values()) zeroRetiredSavedSecretResourceDataKeys(slot.active?.savedSecretResources, undefined);
  hostedAccountSlots.clear();
  hostedSessionSlots = new WeakMap();
  const previous = processSlot.active;
  zeroRetiredSavedSecretResourceDataKeys(previous?.savedSecretResources, undefined);
  processSlot.active = null;
  processSlot.published = null;
  processSlot.acpCatalogRevision = undefined;
  if (previous) {
    processSlot.lifetimeToken = ++lifetimeTokenSequence;
    processSlot.lifetimeEpoch += 1;
  }
  processSlot.connectedServicesProjectionRevision = 0;
  processSlot.connectedServiceProjectionRevisions.clear();
}

export function subscribeActiveAccountSettingsSnapshot(listener: ActiveAccountSettingsSnapshotListener): () => void {
  return subscribeInCurrentSlot(slot => slot.listeners, listener);
}

/**
 * Subscribes to publications that change the snapshot itself: Settings, the
 * Saved Secret catalog, or the Account lifetime. Connected Services projection
 * notices use the configured-source revision subscription independently.
 */
export function subscribeActiveAccountSettingsSnapshotChanges(
  listener: ActiveAccountSettingsSnapshotListener,
): () => void {
  return subscribeActiveAccountSettingsSnapshot((previous, next) => {
    if (previous === next) return;
    listener(previous, next);
  });
}

/** Observe Account binding and retirement independently of preferences and catalogs. */
export function subscribeActiveAccountLifetimeChanges(listener: () => void): () => void {
  let lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  return subscribeActiveAccountSettingsSnapshot(() => {
    const currentLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
    if (currentLifetime === lifetime) return;
    lifetime = currentLifetime;
    listener();
  });
}

export type ActiveAccountSettingsKeys = Readonly<{
  settings?: readonly string[];
  rawSettings?: readonly string[];
  actionApprovalPreferences?: readonly Readonly<{ actionId: string; scope: ActionApprovalScopeV1 }>[];
  facets?: readonly typeof independentAccountFields[number][];
}>;

/** Same consumed-fact comparison for ambient and captured Account publications. */
export function accountSettingsKeysChanged(
  previous: ActiveAccountSettingsSnapshot | null,
  next: ActiveAccountSettingsSnapshot | null,
  selected: ActiveAccountSettingsKeys,
): boolean {
  return previous?.scopeKey !== next?.scopeKey
      || previous?.source !== next?.source
      || previous?.settingsCurrentContentFingerprint !== next?.settingsCurrentContentFingerprint
      || previous?.settingsSecretsReadKeys !== next?.settingsSecretsReadKeys
      || (selected.settings ?? []).some(key => !Object.is(previous?.settings[key], next?.settings[key]))
      || (selected.rawSettings ?? []).some(key => !Object.is(previous?.rawSettings?.[key], next?.rawSettings?.[key]))
      || (selected.actionApprovalPreferences ?? []).some(({ actionId, scope }) => (
        (previous ? readScopedActionApprovalPreference(previous.settings.actionsSettingsV1, actionId, scope) : undefined)
          !== (next ? readScopedActionApprovalPreference(next.settings.actionsSettingsV1, actionId, scope) : undefined)
      ))
      || (selected.facets ?? []).some(facet => previous?.[facet] !== next?.[facet]);
}

/** Observe consumed preferences and catalog facets at the Account publication cut. */
export function subscribeActiveAccountSettingsKeys(
  keys: ActiveAccountSettingsKeys | (() => ActiveAccountSettingsKeys),
  listener: ActiveAccountSettingsSnapshotListener,
): () => void {
  let lifetime = currentSlot().lifetimeToken;
  return subscribeActiveAccountSettingsSnapshot((previous, next) => {
    const current = currentSlot().lifetimeToken;
    const lifetimeChanged = lifetime !== current;
    lifetime = current;
    const selected = typeof keys === 'function' ? keys() : keys;
    if (lifetimeChanged || accountSettingsKeysChanged(previous, next, selected)) {
      listener(previous, next);
    }
  });
}
