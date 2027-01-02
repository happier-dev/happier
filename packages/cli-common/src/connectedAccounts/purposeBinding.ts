import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { isConnectedServiceCredentialHealthStatusReconnectRequired } from '@happier-dev/protocol/connect/connected-service-schemas';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1, QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID, SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { readInputOptionValue } from '@happier-dev/protocol/inputs/inputFields';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { readConnectedAccountPurposeBindingSelectors } from '@happier-dev/protocol/plugins/actions/connectedAccountPurposeBindingV2';
import { isQualifiedConnectedAccountProfileUsableV4, readQualifiedConnectedAccountPurposeModeRefusal, resolveQualifiedConnectedAccountGroupActiveAccountV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { ConnectedAccountActionFormSharedSelectionV1Schema, type ConnectedAccountActionFormSharedSelectionV1, type ConnectedAccountActionFormOwnOrTeamSelectionV1, QualifiedConnectedAccountPurposeBindingsV1Schema, qualifiedPurposeKey, type QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { QualifiedConnectedAccountPurposeV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import type { ConnectedAccountMaterializationRequest, QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connected-account-purposes';
import type { ConnectedAccountInvocationPurposeBinding, PluginActionConnectedAccountPurposeBindingV2 } from '@happier-dev/protocol';
export type { ConnectedAccountInvocationPurposeBinding } from '@happier-dev/protocol';
import { PluginError } from '../plugins/errors.js';
import { listConnectedAccountActionFormOptions, projectConnectedAccountPurposeInventory, readConnectedAccountPurposeProfileLabel,
  type ConnectedAccountPurposeTargetSource } from './purposeInventory.js';
export type { ConnectedAccountPurposeTargetSource } from './purposeInventory.js';
import { createConnectedAccountPurposeTargetAccountListing, projectConnectedAccountPurposeTargetInventory, projectUniqueConfiguredAccountBases,
  type ConnectedAccountPurposeMetadataList } from './purposeAccountListing.js';
import type { ConnectedAccountConfiguredEndpoint } from './configuredOrigins.js';
import type { ConnectedAccountPurposeMaterializationInput } from './purposeMaterialization.js';
export { readConnectedAccountPurposeProfileLabel } from './purposeInventory.js';
import type { ConnectedServiceCredentialRevisionV1, PluginConnectedAccountAuthenticationV2, QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4,
  QualifiedConnectedAccountPurposeBindingTargetV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import type { ConnectedServiceCredentialKind } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';

export type ConnectedAccountPurposeTargetObservation = Readonly<{
  authentication: PluginConnectedAccountAuthenticationV2;
  profiles: readonly QualifiedConnectedAccountProfileV4[];
  group?: QualifiedConnectedAccountGroupV4;
}>;

export type ConnectedAccountPurposeResolvedTarget = Readonly<{
  modelId?: string;
  displayName: string;
  account: QualifiedConnectedAccountRef;
  group?: Readonly<{ groupId: string; generation: number }>;
  observation?: ConnectedAccountPurposeTargetObservation;
  /** Metadata admitted for one explicitly named Action account without opening Settings. */
  explicitAccountState?: import('./purposeInventory.js').ConnectedAccountPurposeInventoryEntry['state'];
  /** The Account's kind as its owner's device sent it, where no inventory of theirs can be read. */
  credentialKind?: ConnectedServiceCredentialKind;
}>;

export function assertConnectedAccountPurposeMode(
  binding: ConnectedAccountPurposeResolvedTarget,
  purpose: QualifiedConnectedAccountPurposeV1,
): void {
  const observation = binding.observation;
  if (!observation) return;
  const profile = observation.profiles.find(candidate => sameQualifiedConnectedAccountRef(candidate.ref, binding.account));
  if (!profile) return;
  const refusal = readQualifiedConnectedAccountPurposeModeRefusal({ profile, authentication: observation.authentication, purpose });
  if (refusal) {
    throw new PluginError({
      code: refusal.code,
      message: typeof refusal.message === 'string' ? refusal.message : refusal.message.fallback,
      remediation: { kind: 'selectAccount', service: binding.account.service },
    });
  }
}

/** A confirmed health fact, distinct from absent selection or unreadable inventory. */
export class ConnectedAccountSourceReconnectRequiredError extends Error {
  readonly code = CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
  readonly retryable = false;
  constructor(readonly account?: QualifiedConnectedAccountRef, readonly credentialRevision?: ConnectedServiceCredentialRevisionV1 | null,
    /** The name the person knows the account by, so a refusal can say which one to sign in to. */
    readonly displayName?: string) {
    super(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired);
    this.name = 'ConnectedAccountSourceReconnectRequiredError';
  }
}

export type ConnectedAccountPurposePortSelection = Readonly<{
  /** Exact Account chosen by the admitted Action operand, never a fallback. */
  expectedAccount?: QualifiedConnectedAccountRef;
  purpose: QualifiedConnectedAccountPurposeV1;
  serviceRefs: readonly QualifiedConnectedAccountRef['service'][];
  purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
  signal: AbortSignal;
}>;

function readsCurrent(check: () => boolean): boolean {
  try {
    return check() === true;
  } catch {
    return false;
  }
}

/** Capture one host-admitted operation before either physical host consumes its purposes. */
export function captureConnectedAccountInvocationPurposeBinding(
  input: ConnectedAccountInvocationPurposeBinding,
  expectedIdentity?: ConnectedAccountInvocationPurposeBinding['identity'],
): ConnectedAccountInvocationPurposeBinding {
  const managedOperation = input.managedOperation;
  const isCurrent = () => readsCurrent(input.isCurrent)
    && (managedOperation === undefined || readsCurrent(() => (
      managedOperation.isCurrent(managedOperation.role)
    )));
  const identity = Object.freeze({
    pluginId: input.identity.pluginId.trim(),
    localId: input.identity.localId.trim(),
  });
  const operationId = input.operationId.trim();
  if (!identity.pluginId || !identity.localId || !operationId) {
    throw new Error('managed_provider_operation_authority_identity_invalid');
  }
  if (expectedIdentity && (identity.pluginId !== expectedIdentity.pluginId || identity.localId !== expectedIdentity.localId)) {
    throw new Error('managed_provider_operation_authority_consumer_mismatch');
  }
  const purposes = Object.freeze(input.purposes.map((purposeLike) => {
    const purpose = QualifiedConnectedAccountPurposeV1Schema.parse(purposeLike);
    if (purpose.consumer.pluginId !== identity.pluginId || purpose.consumer.localId !== identity.localId) {
      throw new Error('managed_provider_operation_authority_consumer_mismatch');
    }
    return Object.freeze({ consumer: Object.freeze({ ...purpose.consumer }), purpose: purpose.purpose });
  }));
  const purposeKeys = new Set(purposes.map(qualifiedPurposeKey));
  if (purposeKeys.size !== purposes.length) {
    throw new Error('managed_provider_operation_authority_duplicate_purpose');
  }
  const purposeBindings = QualifiedConnectedAccountPurposeBindingsV1Schema.parse(input.purposeBindings);
  const bindingKeys = new Set<string>();
  for (const binding of [...purposeBindings.bindings, ...(purposeBindings.teamResourceSelections ?? [])]) {
    const key = qualifiedPurposeKey(binding.purpose);
    if (!purposeKeys.has(key) || bindingKeys.has(key)) {
      throw new Error('managed_provider_operation_authority_binding_invalid');
    }
    bindingKeys.add(key);
  }
  Object.freeze(purposeBindings.bindings);
  return Object.freeze({ identity, operationId, purposes, purposeBindings: Object.freeze(purposeBindings), isCurrent,
    ...(input.actionOperation ? { actionOperation: Object.freeze({ ...input.actionOperation }) } : {}),
    ...(managedOperation === undefined ? {} : { managedOperation }),
  });
}

function sameService(left: QualifiedConnectedAccountRef['service'], right: QualifiedConnectedAccountRef['service']): boolean {
  return left.pluginId === right.pluginId && left.localId === right.localId;
}

/** Both physical Action hosts read the same declared Account/native operand. */
export function readDeclaredConnectedAccountActionSelection(
  value: unknown,
  mapping: PluginActionConnectedAccountPurposeBindingV2,
  serviceRefs: readonly QualifiedConnectedAccountRef['service'][],
  expectedAccount?: QualifiedConnectedAccountRef,
): Readonly<{ kind: 'invalid' }> | Readonly<{ kind: 'inherit' }> | Readonly<{ kind: 'native' }>
  | Readonly<{ kind: 'account'; account: QualifiedConnectedAccountRef }>
  | Readonly<{ kind: 'team_resource' } & ConnectedAccountActionFormSharedSelectionV1> {
  const { accountPaths, nativeServicePath, manyPath } = readConnectedAccountPurposeBindingSelectors(mapping);
  const accounts = accountPaths.map(path => readInputPath(value, path))
    .filter(account => account !== undefined && account !== null);
  if (accounts.length > 1) return { kind: 'invalid' };
  const hasAccount = accounts.length === 1;
  if (nativeServicePath) {
    const rawNative = readInputPath(value, nativeServicePath);
    const hasNative = rawNative !== undefined && rawNative !== null;
    if (hasAccount === hasNative) return { kind: 'invalid' };
    if (hasNative) {
      const native = PluginContributionIdentityV1Schema.safeParse(readInputOptionValue(rawNative));
      return native.success && serviceRefs.some(ref => sameService(ref, native.data)) ? { kind: 'native' } : { kind: 'invalid' };
    }
  }
  if (!hasAccount && manyPath && expectedAccount) {
    const [listPath, itemPath] = manyPath.split('.[].');
    const items = listPath && itemPath ? readInputPath(value, listPath) : undefined;
    if (Array.isArray(items)) {
      return items.some(item => {
        const account = QualifiedConnectedAccountRefSchema.safeParse(readInputOptionValue(readInputPath(item, itemPath!)));
        return account.success && sameQualifiedConnectedAccountRef(account.data, expectedAccount);
      }) ? { kind: 'account', account: expectedAccount } : { kind: 'invalid' };
    }
  }
  if (!hasAccount) return { kind: accountPaths.length > 1 ? 'invalid' : 'inherit' };
  const selected = readInputOptionValue(accounts[0]);
  const shared = ConnectedAccountActionFormSharedSelectionV1Schema.safeParse(selected);
  if (shared.success) return { kind: 'team_resource', ...shared.data };
  const account = QualifiedConnectedAccountRefSchema.safeParse(selected);
  return account.success ? { kind: 'account', account: account.data } : { kind: 'invalid' };
}

export function readConnectedAccountPurposeBindingTarget(
  collection: QualifiedConnectedAccountPurposeBindingsV1,
  purpose: QualifiedConnectedAccountPurposeV1,
): QualifiedConnectedAccountPurposeBindingTargetV1 | null {
  return findConnectedAccountPurposeChoice(collection.bindings, purpose)?.target ?? null;
}

/**
 * The stored choice a purpose reads: its own. Only an Action that asks for its hosting provider's account
 * otherwise reads the one chosen for its own plugin's provider; two providers leave it unselected.
 */
export function findConnectedAccountPurposeChoice<T extends Readonly<{ purpose: QualifiedConnectedAccountPurposeV1 }>>(
  choices: readonly T[],
  purpose: QualifiedConnectedAccountPurposeV1,
): T | null {
  const key = qualifiedPurposeKey(purpose);
  const own = choices.find(choice => qualifiedPurposeKey(choice.purpose) === key);
  if (own || purpose.purpose !== SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID) return own ?? null;
  const hosting = choices.filter(choice => choice.purpose.purpose === SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID
    && choice.purpose.consumer.pluginId === purpose.consumer.pluginId);
  return hosting.length === 1 ? hosting[0]! : null;
}

/** Shared service-scope admission; the MCP host exception remains host-issued. */
export function assertConnectedAccountPurposeTargetAuthorized(
  target: QualifiedConnectedAccountPurposeBindingTargetV1,
  serviceRefs: readonly QualifiedConnectedAccountRef['service'][],
  hostMcpRequestAuth = false,
): void {
  const service = target.kind === 'account' ? target.account.service : target.service;
  if ((!hostMcpRequestAuth && sameService(service, HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1))
    || !serviceRefs.some(candidate => sameService(candidate, service))) {
    throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope',
      message: 'Connected Accounts selection is outside the authorized service scope' });
  }
}

export function assertConnectedAccountPurposeResolvedTargetMatchesIntent(
  target: QualifiedConnectedAccountPurposeBindingTargetV1,
  resolved: ConnectedAccountPurposeResolvedTarget,
): void {
  const intendedService = target.kind === 'account' ? target.account.service : target.service;
  if (!sameService(resolved.account.service, intendedService)) throw new Error('connected_account_purpose_resolution_service_mismatch');
  if (target.kind === 'account' && !sameQualifiedConnectedAccountRef(resolved.account, target.account)) {
    throw new Error('connected_account_purpose_resolution_account_mismatch');
  }
}

/** Account and daemon adapters supply the same admitted selection and materializer. */
export function createConnectedAccountPurposePort<TMaterial>(source: ConnectedAccountPurposeTargetSource & Readonly<{
  resolveConnectedAccountEndpoints?(input: Readonly<{ account: QualifiedConnectedAccountRef; signal: AbortSignal }>): Promise<readonly ConnectedAccountConfiguredEndpoint[]>;
  materializeAccount(input: ConnectedAccountPurposeMaterializationInput): Promise<TMaterial>;
}>) {
  const resolveTarget = createPurposeTargetResolver(source);
  return Object.freeze({
    /** One finite operation; bind again at the next credential acquisition. */
    async bind(input: ConnectedAccountPurposePortSelection): Promise<Readonly<{
      binding: ConnectedAccountPurposeResolvedTarget & Readonly<{ observation: ConnectedAccountPurposeTargetObservation }>;
      materialize(request: ConnectedAccountMaterializationRequest): Promise<TMaterial>;
      listAccounts(input?: Readonly<{ limit?: number }>): Promise<ConnectedAccountPurposeMetadataList>;
      materializeListedAccount(account: QualifiedConnectedAccountRef, request: ConnectedAccountMaterializationRequest): Promise<TMaterial>;
    }>> {
      input.signal.throwIfAborted();
      const target = readConnectedAccountPurposeBindingTarget(input.purposeBindings, input.purpose);
      if (!target) throw new PluginError({ code: 'plugin_connected_account_binding_unavailable',
        // A Team's shared account chosen for this purpose needs a Session; it is not "nothing chosen".
        details: { reasonCode: findConnectedAccountPurposeChoice(input.purposeBindings.teamResourceSelections ?? [], input.purpose)
          ? 'target_unavailable' : 'unselected' } });
      assertConnectedAccountPurposeTargetAuthorized(target, input.serviceRefs);
      const binding = await resolveTarget(target, input.signal);
      input.signal.throwIfAborted();
      if (!binding) throw new PluginError({ code: 'plugin_connected_account_binding_unavailable',
        details: { reasonCode: 'target_unavailable' } });
      assertConnectedAccountPurposeResolvedTargetMatchesIntent(target, binding);
      if (input.expectedAccount && !sameQualifiedConnectedAccountRef(input.expectedAccount, binding.account)) {
        throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' });
      }
      assertConnectedAccountPurposeMode(binding, input.purpose);
      const listing = createConnectedAccountPurposeTargetAccountListing({
        readTargetAccountInventory: async request => projectConnectedAccountPurposeTargetInventory({
          target: request.target, observation: binding.observation }),
        resolveConnectedAccountEndpoints: source.resolveConnectedAccountEndpoints,
      });
      return Object.freeze({
        binding,
        listAccounts: (options: Readonly<{ limit?: number }> = {}) => listing.projectTargetAccounts({ target, signal: input.signal, ...options }),
        async materializeListedAccount(account: QualifiedConnectedAccountRef, request: ConnectedAccountMaterializationRequest) {
          const selection = { target, account, request, signal: input.signal };
          const assertConfiguredOrigin = await listing.assertTargetAccountMaterializable(selection);
          const result = await source.materializeAccount({ account, request, signal: input.signal,
            ...(assertConfiguredOrigin ? { assertConfiguredOrigin } : {}),
          });
          input.signal.throwIfAborted();
          return result;
        },
        async materialize(request) {
          input.signal.throwIfAborted();
          const result = await source.materializeAccount({ account: binding.account, request, signal: input.signal });
          input.signal.throwIfAborted();
          return result;
        },
      });
    },
    async listUnselectedConfiguredAccounts(input: ConnectedAccountPurposePortSelection & Readonly<{
      limit?: number;
    }>): Promise<ConnectedAccountPurposeMetadataList | null> {
      if (input.expectedAccount || readConnectedAccountPurposeBindingTarget(input.purposeBindings, input.purpose)
        || findConnectedAccountPurposeChoice(input.purposeBindings.teamResourceSelections ?? [], input.purpose)) return null;
      const [serviceRef, ...others] = input.serviceRefs;
      if (!serviceRef || others.length) return null;
      const service = await source.resolveService(serviceRef, input.signal);
      if (!service) return null;
      const profiles = await source.listAccounts(service.service, input.signal, true);
      input.signal.throwIfAborted();
      const inventory = projectConnectedAccountPurposeInventory({ ...service, profiles, purpose: input.purpose });
      const listing = createConnectedAccountPurposeTargetAccountListing({
        readTargetAccountInventory: async () => inventory,
        resolveConnectedAccountEndpoints: source.resolveConnectedAccountEndpoints,
      });
      const accounts = await listing.projectAccounts(inventory.entries, input.signal);
      const byBase = projectUniqueConfiguredAccountBases(accounts
        .filter(account => account.state === 'connected')
        .map(account => ({ account, bases: account.connectedAccountBases })));
      const selected = accounts.flatMap(account => {
        if (account.state !== 'connected') return [account];
        const bases = account.connectedAccountBases.filter(base => byBase.get(base) === account);
        return bases.length === 0 ? [] : [{ ...account, connectedAccountBases: bases,
          connectedAccountOrigins: [...new Set(bases.map(base => new URL(base).origin))] }];
      });
      const page = selected.slice(0, input.limit);
      return { status: page.length < selected.length ? 'truncated' : 'complete', accounts: page };
    },
    async listActionFormConnectedAccountOptions(input: Readonly<{ serviceRefs: readonly QualifiedConnectedAccountRef['service'][];
      signal: AbortSignal }>): Promise<readonly Readonly<{ value: ConnectedAccountActionFormOwnOrTeamSelectionV1; label: string }>[]> {
      return listConnectedAccountActionFormOptions(source, input);
    },
  });
}

/** Picks for one read-only pool use. Accounts include the signed-out active account for a typed refusal. */
export type PickPoolAccount = ((
  pool: Readonly<{ group: QualifiedConnectedAccountGroupV4; accounts: readonly QualifiedConnectedAccountProfileV4[]; signal: AbortSignal }>,
  accepts?: (profile: QualifiedConnectedAccountProfileV4) => Promise<boolean>,
) => QualifiedConnectedAccountRef | null | Promise<QualifiedConnectedAccountRef | null>) & Readonly<{
  ownedOnly?: boolean;
  modelId?: string;
}>;

/** Read committed Pool membership; confirmed health rotation belongs to the switch coordinator. */
export function createPurposeTargetResolver(input: ConnectedAccountPurposeTargetSource) {
  type Target = QualifiedConnectedAccountPurposeBindingTargetV1;
  type ResolvedAccount = ConnectedAccountPurposeResolvedTarget & Readonly<{ observation: ConnectedAccountPurposeTargetObservation }>;
  type Selection = ResolvedAccount | Readonly<{ borrowedMemberKey: string }> | null;
  const readSelection = async (target: Target, signal: AbortSignal, observationOnly?: true, accountInUse?: QualifiedConnectedAccountRef,
    pickPoolAccount?: PickPoolAccount): Promise<Selection> => {
    try {
      return await readCommittedSelection(target, signal, observationOnly, accountInUse, pickPoolAccount);
    } catch (error) {
      // The pool moves when an account is found signed out. Without a healthy member then, or with
      // that account picked by hand since, the next one who needs the pool asks for the move once.
      if (observationOnly || pickPoolAccount || target.kind !== 'group' || !input.leaveSignedOutAccount
        || !(error instanceof ConnectedAccountSourceReconnectRequiredError) || !error.account || !error.credentialRevision) throw error;
      await input.leaveSignedOutAccount({ account: error.account, credentialRevision: error.credentialRevision });
      signal.throwIfAborted();
      return await readCommittedSelection(target, signal, observationOnly, accountInUse, pickPoolAccount);
    }
  };
  const readCommittedSelection = async (target: Target, signal: AbortSignal, observationOnly?: true, accountInUse?: QualifiedConnectedAccountRef,
    pickPoolAccount?: PickPoolAccount): Promise<Selection> => {
    const service = await input.resolveService(target.kind === 'account' ? target.account.service : target.service, signal);
    if (!service || !input.available) return null;
    const group = target.kind === 'group' && input.readGroup
      ? await input.readGroup({ service: service.service, groupId: target.groupId }, signal) : null;
    signal.throwIfAborted();
    if (target.kind === 'group' && !group) return null;
    // A borrowed member runs only through its Team's broker, which a consumer enters when it starts.
    // One already running keeps its own Account while that is still an enabled member.
    const runningAccount = group?.activeTeamCredentialMemberKey && accountInUse && group.members.some(member =>
      isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.enabled !== false
        && sameQualifiedConnectedAccountRef({ service: group.ref.service, accountId: member.connectedAccountId }, accountInUse))
      ? accountInUse : null;
    if (group?.activeTeamCredentialMemberKey && !pickPoolAccount?.ownedOnly && !runningAccount) {
      return { borrowedMemberKey: group.activeTeamCredentialMemberKey };
    }
    const accounts = await input.listAccounts(service.service, signal, observationOnly);
    signal.throwIfAborted();
    const activeRef = group?.activeConnectedAccountId && group.members.some(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
      && member.enabled !== false && member.connectedAccountId === group.activeConnectedAccountId)
      ? { service: group.ref.service, accountId: group.activeConnectedAccountId } : null;
    const activeProfile = activeRef ? accounts.find(profile => sameQualifiedConnectedAccountRef(profile.ref, activeRef)) : undefined;
    const keptAccount = group && pickPoolAccount && !runningAccount ? await pickPoolAccount({
      group, signal,
      accounts: accounts.filter(profile => isQualifiedConnectedAccountProfileUsableV4({ profile, authentication: service.authentication, now: Date.now() })
        || (profile === activeProfile && isConnectedServiceCredentialHealthStatusReconnectRequired(profile.status))),
    }) : runningAccount;
    signal.throwIfAborted();
    if (group && pickPoolAccount && !keptAccount) return null;
    const selectedRef = target.kind === 'account' ? target.account : keptAccount;
    const selected = selectedRef ? accounts.find(profile => sameQualifiedConnectedAccountRef(profile.ref, selectedRef)) : activeProfile;
    if (selected && isConnectedServiceCredentialHealthStatusReconnectRequired(selected.status)) {
      throw new ConnectedAccountSourceReconnectRequiredError(selected.ref, selected.credentialRevision,
        readConnectedAccountPurposeProfileLabel(selected) ?? undefined);
    }
    const profile = group && !keptAccount ? resolveQualifiedConnectedAccountGroupActiveAccountV4({ group, accounts,
      authentication: service.authentication, now: Date.now() })
      : selected && isQualifiedConnectedAccountProfileUsableV4({ profile: selected,
          authentication: service.authentication, now: Date.now() }) ? selected : null;
    if (!profile) return null;
    const memberIds = group ? new Set(group.members.filter(isOwnedQualifiedConnectedAccountGroupMemberV4).map(member => member.connectedAccountId)) : null;
    return Object.freeze({
      displayName: group ? group.displayName ?? group.ref.groupId
        : readConnectedAccountPurposeProfileLabel(profile) ?? profile.ref.accountId,
      account: Object.freeze({ service: Object.freeze({ ...profile.ref.service }), accountId: profile.ref.accountId }),
      ...(group ? { group: Object.freeze({ groupId: group.ref.groupId, generation: group.generation }) } : {}),
      ...(pickPoolAccount?.modelId ? { modelId: pickPoolAccount.modelId } : {}),
      observation: Object.freeze({ authentication: service.authentication, ...(group ? { group } : {}), profiles: Object.freeze(group
        ? accounts.filter(candidate => memberIds!.has(candidate.ref.accountId)
          && candidate.ref.service.pluginId === service.service.pluginId && candidate.ref.service.localId === service.service.localId)
        : [profile]) }),
    });
  };
  return Object.assign(
    async (target: Target, signal: AbortSignal, observationOnly?: true, accountInUse?: QualifiedConnectedAccountRef,
      pickPoolAccount?: PickPoolAccount): Promise<ResolvedAccount | null> => {
      const selection = await readSelection(target, signal, observationOnly, accountInUse, pickPoolAccount);
      return selection && 'borrowedMemberKey' in selection ? null : selection;
    },
    { readBrokerSelection: (target: Target, signal: AbortSignal, observationOnly?: true, pickPoolAccount?: PickPoolAccount) =>
      readSelection(target, signal, observationOnly, undefined, pickPoolAccount) },
  );
}
