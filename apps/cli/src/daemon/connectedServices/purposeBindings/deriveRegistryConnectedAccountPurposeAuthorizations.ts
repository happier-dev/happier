import type {
  ConnectedAccountPurposeDeclarationV1,
  PluginEventAutomationHistoryGapResetActionInputV1,
  PluginContributionIdentityV1,
  QualifiedConnectedAccountPurposeBindingV1,
  QualifiedConnectedAccountPurposeBindingTargetV1,
  QualifiedConnectedAccountPurposeV1,
} from '@happier-dev/protocol';
import type { QualifiedConnectedAccountActionFormSharedSelectionV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginEventAutomationHistoryGapResetActionInputV1Schema } from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { QualifiedConnectedAccountPurposeV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { readInputPath as readActionInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { ConnectedAccountSourceReconnectRequiredError, readDeclaredConnectedAccountActionSelection } from '@happier-dev/cli-common/connectedAccounts';
import { PluginError, isPluginError } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import type { PluginAccessSelection } from '@/plugins/store/install/accessScopeRegistry';
import {
  isPluginHostAccessRequestAuthorizedBySelection,
} from '@/plugins/runtime/hostAccess/resourceSelection';
import { resolveManifestHostAccessRequests } from '@/plugins/runtime/hostAccess/manifestRequests';
import type { PluginActionConnectedAccountUseRequestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { projectTeamResourceSelectionToSessionPurposeBinding } from './ConnectedAccountPurposeBindingOwner';
import type { PluginSystemToolContributionV1 } from '@happier-dev/protocol/plugins/contributions/system-tools';
import type { ResolvedProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveSystemToolLaunchPurposeDeclarations } from '../requestAuth/agentPurposeDeclarations';
import type {
  ConnectedAccountTeamDirectMaterialOrigin,
  ConnectedAccountPurposeAuthorizationScope,
  ConnectedAccountPurposeBindingOwner,
} from './ConnectedAccountPurposeBindingOwner';

type RegistryAuthorizationAgent = Readonly<{
  id: string;
  pluginId?: string;
  identity?: PluginContributionIdentityV1;
  richDefinition?: Readonly<{
    definition: Readonly<{
      connectedAccounts?: readonly ConnectedAccountPurposeDeclarationV1[];
    }>;
  }>;
}>;

type RegistryAuthorizationProvider = Readonly<{
  provenance: 'first_party' | 'external';
  identity: PluginContributionIdentityV1;
  definition: Readonly<{ managedRuntime?: Readonly<{ kind: 'managed' }> }>;
  connectedAccountDeclarations?: ResolvedProviderConnectedAccountDeclarationsV1;
  managedRuntime?: Readonly<{ runtime: unknown }>;
}>;

export type RegistryAuthorizationScmHostingProvider = Readonly<{
  identity?: PluginContributionIdentityV1;
  pluginId?: string;
  definition: Readonly<{
    id: string;
    authService?: string | PluginContributionIdentityV1;
  }>;
}>;

type RegistryAuthorizationActivationTarget = Readonly<{
  pluginId: string;
  manifest: CanonicalPluginManifest;
}>;

type RegistryServiceReference = string | PluginContributionIdentityV1;

export type RegistryConnectedAccountPurposeAuthorizationProjection = Readonly<{
  agents: readonly RegistryAuthorizationAgent[];
  systemTools?: readonly Readonly<{ pluginId?: string; definition: PluginSystemToolContributionV1 }>[];
  providers?: readonly RegistryAuthorizationProvider[];
  scmHostingProviders?: readonly RegistryAuthorizationScmHostingProvider[];
  activationTargets: readonly RegistryAuthorizationActivationTarget[];
}>;

export type RegistryConnectedAccountActionAuthorizationProjection = Pick<ResolvedContributionRegistry, 'actionsById'>;

export type ResolveRegistryConnectedAccountOptionalAccess = (
  pluginId: string,
) => readonly PluginAccessSelection[];

export type RegistryConnectedAccountPurposeConsumerScope = Readonly<{
  consumer: PluginContributionIdentityV1;
  authorizedPurposes: readonly ConnectedAccountPurposeAuthorizationScope[];
}>;

type ActionFormConnectedAccountBindings = Pick<
  ConnectedAccountPurposeBindingOwner,
  'resolveBindingIntent'
> & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'resolveBindingIntentSelection'>>;

type RegistryConnectedAccountPurposeReconciliationOptions = Readonly<{
  /**
   * A declared activation target has no live Connected Account consumer until
   * its runtime activation is current. The caller supplies the registry's
   * canonical activation result; this projection does not infer availability.
   */
  candidateActivePluginIds?: ReadonlySet<string>;
}>;

/**
 * The sole declaration-to-purpose bridge for the Connected Account Action
 * form source. Its caller supplies only current target identity and field
 * path; purpose and services are derived from the target Action's own
 * HostAccess declaration.
 */
export type RegistryConnectedAccountActionFormPurposeAuthorization = Readonly<{
    action: PluginContributionIdentityV1;
    purpose: QualifiedConnectedAccountPurposeV1;
    serviceRefs: readonly PluginContributionIdentityV1[];
    nativeServicePath?: string;
    explicitAccount?: true;
}>;

export type RegistryConnectedAccountActionPurposeBindingSnapshot = Readonly<{
  purposes: readonly QualifiedConnectedAccountPurposeV1[];
  bindings: readonly QualifiedConnectedAccountPurposeBindingV1[];
  directMaterialOrigins?: readonly ConnectedAccountTeamDirectMaterialOrigin[];
  teamResourceSelections?: readonly QualifiedConnectedAccountActionFormSharedSelectionV1[];
  bindingSelections?: readonly Awaited<ReturnType<ConnectedAccountPurposeBindingOwner['resolveBindingIntentSelection']>>[];
  accountSelections?: readonly Awaited<ReturnType<ConnectedAccountPurposeBindingOwner['resolveBindingIntentSelection']>>[];
}>;

/**
 * Host-only bridge from an admitted history-gap reset to its revalidated,
 * canonical persisted Event source. It is injected by the runtime owner, not
 * supplied by a plugin or derived from an arbitrary listed account.
 */
export type ResolveRegistryCurrentAutomationEventHistoryGapSource = (
  input: Readonly<{
    pluginId: string;
    eventLocalIds: readonly string[];
    reset: PluginEventAutomationHistoryGapResetActionInputV1;
    signal: AbortSignal;
    isCurrent(): boolean;
  }>,
) => Promise<Readonly<{
  eventLocalId: string;
  sourceConfig: unknown;
}> | null>;

export type RegistryConnectedAccountActionFormRevalidationResult = Readonly<{
  status: 'unavailable';
  code: string;
  message: string;
}>;

function identityKey(identity: PluginContributionIdentityV1): string {
  return JSON.stringify([identity.pluginId, identity.localId]);
}

function qualifyServiceReference(
  pluginId: string,
  reference: RegistryServiceReference,
): PluginContributionIdentityV1 {
  return Object.freeze(PluginContributionIdentityV1Schema.parse(
    typeof reference === 'string'
      ? { pluginId, localId: reference }
      : reference,
  ));
}

function resolveRegistryConnectedAccountAction(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
}>) {
  const identity = parseQualifiedPluginContributionKey(input.qualifiedActionId);
  if (!identity) return null;
  const admittedTarget = readResolvedActionContribution(input.registry, identity)?.admittedTarget;
  return admittedTarget ? { action: admittedTarget.declaration, identity, admittedTarget } : null;
}

type RegistryConnectedAccountActionMatch = NonNullable<
  ReturnType<typeof resolveRegistryConnectedAccountAction>
>;

function resolveRegistryConnectedAccountActionPurposeRequests(match: RegistryConnectedAccountActionMatch) {
  return match.admittedTarget.hostAccessRequests.filter((entry): entry is PluginActionConnectedAccountUseRequestV2 => (
    entry.request.capability === 'connectedAccounts' && entry.request.scope.operations.includes('use')
  ));
}

function resolveRegistryConnectedAccountActionPurposeAuthorizationFromMatch(input: Readonly<{
  match: RegistryConnectedAccountActionMatch;
  purposeId: string;
  requireSelect: boolean;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
}>): RegistryConnectedAccountActionFormPurposeAuthorization | null {
  const { identity } = input.match;
  const requests = resolveRegistryConnectedAccountActionPurposeRequests(input.match);
  const connectedAccountRequests = requests.filter((entry) => (
    entry.request.id === input.purposeId
    && entry.request.capability === 'connectedAccounts'
    && (!input.requireSelect || entry.request.scope.operations.includes('select'))
  ));
  if (connectedAccountRequests.length !== 1) return null;
  const resolved = connectedAccountRequests[0]!;
  if (resolved.request.capability !== 'connectedAccounts') return null;
  if (!isPluginHostAccessRequestAuthorizedBySelection({
    pluginId: identity.pluginId,
    request: resolved.request,
    required: resolved.required,
    optionalAccess: input.resolveOptionalAccess?.(identity.pluginId) ?? Object.freeze([]),
  })) return null;

  return Object.freeze({
    action: identity,
    purpose: Object.freeze(QualifiedConnectedAccountPurposeV1Schema.parse({
      consumer: identity,
      purpose: input.purposeId,
    })),
    serviceRefs: Object.freeze(resolved.request.scope.serviceRefs.map((service) => (
      qualifyServiceReference(identity.pluginId, service)
    ))),
  });
}

/** Host-only retained-account admission from the actual role Action declaration. */
export function resolveRegistryConnectedAccountActionPurposeAuthorization(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  purposeId: string;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
}>): RegistryConnectedAccountActionFormPurposeAuthorization | null {
  const match = resolveRegistryConnectedAccountAction(input);
  return match ? resolveRegistryConnectedAccountActionPurposeAuthorizationFromMatch({
    match,
    purposeId: input.purposeId,
    requireSelect: false,
    ...(input.resolveOptionalAccess ? { resolveOptionalAccess: input.resolveOptionalAccess } : {}),
  }) : null;
}

/** Complete authorized credential-use declarations; null is not an empty scope. */
export function resolveRegistryConnectedAccountActionPurposeAuthorizations(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
}>): readonly RegistryConnectedAccountActionFormPurposeAuthorization[] | null {
  const match = resolveRegistryConnectedAccountAction(input);
  if (!match) return null;
  const requests = resolveRegistryConnectedAccountActionPurposeRequests(match);
  const authorizations: RegistryConnectedAccountActionFormPurposeAuthorization[] = [];
  for (const entry of requests) {
    const authorization = resolveRegistryConnectedAccountActionPurposeAuthorizationFromMatch({
      match, purposeId: entry.request.id, requireSelect: false,
      ...(input.resolveOptionalAccess ? { resolveOptionalAccess: input.resolveOptionalAccess } : {}),
    });
    if (!authorization) return null;
    authorizations.push(authorization);
  }
  return Object.freeze(authorizations);
}

export function resolveRegistryConnectedAccountActionCredentialPurposeAuthorization(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  fieldPath: string;
  requireSelect: boolean;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
}>): RegistryConnectedAccountActionFormPurposeAuthorization | null {
  const match = resolveRegistryConnectedAccountAction(input);
  if (!match) return null;
  const { action } = match;
  const purposeMappings = action.connectedAccountPurposeBindings?.filter((binding) => (
    binding.path === input.fieldPath
  )) ?? [];
  if (purposeMappings.length !== 1) return null;
  const mapping = purposeMappings[0]!;
  const authorization = resolveRegistryConnectedAccountActionPurposeAuthorizationFromMatch({
    match,
    purposeId: mapping.purpose,
    requireSelect: input.requireSelect,
    ...(input.resolveOptionalAccess
      ? { resolveOptionalAccess: input.resolveOptionalAccess }
      : {}),
  });
  return authorization && mapping.referenceAndStateOnly
    ? Object.freeze({ ...authorization, explicitAccount: true as const })
    : authorization;
}

export function resolveRegistryConnectedAccountActionFormPurposeAuthorization(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  fieldPath: string;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
}>): RegistryConnectedAccountActionFormPurposeAuthorization | null {
  const match = resolveRegistryConnectedAccountAction(input);
  if (!match) return null;
  const connectedAccountFields = match.action.inputHints?.fields.filter((field) => (
    field.path === input.fieldPath && field.connectedAccountOptions === true
  )) ?? [];
  if (connectedAccountFields.length !== 1) return null;
  const authorization = resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({
    ...input,
    requireSelect: true,
  });
  const mapping = match.action.connectedAccountPurposeBindings?.find(binding => binding.path === input.fieldPath);
  return authorization && mapping?.nativeServicePath
    ? Object.freeze({ ...authorization, nativeServicePath: mapping.nativeServicePath })
    : authorization;
}

function readAuthorizedActionSelection(
  input: Readonly<{
    value: unknown;
    admittedPurposeTarget?: QualifiedConnectedAccountPurposeBindingTargetV1;
    admittedTeamPrincipal?: unknown;
  }>,
  mapping: Parameters<typeof readDeclaredConnectedAccountActionSelection>[1],
  authorization: RegistryConnectedAccountActionFormPurposeAuthorization | null,
) {
  const selected = readDeclaredConnectedAccountActionSelection(input.value, mapping, authorization?.serviceRefs ?? []);
  if (!authorization?.explicitAccount) return selected;
  const [listPath] = mapping.manyPath?.split('.[].') ?? [];
  if (selected.kind !== 'account' || input.admittedPurposeTarget?.kind === 'group' || input.admittedTeamPrincipal
    || (listPath && readActionInputPath(input.value, listPath) !== undefined)) {
    return { kind: 'invalid' } as const;
  }
  return selected;
}

function actionFormUnavailable(): RegistryConnectedAccountActionFormRevalidationResult {
  return Object.freeze({
    status: 'unavailable',
    code: 'plugin_action_form_connected_account_options_unavailable',
    message: 'The selected Connected Account is no longer available for this Action form',
  });
}

function preserveActionFormFailure(error: unknown): void {
  if (error && typeof error === 'object' && 'code' in error
    && (error.code === 'secret_use_client_required' || error.code === 'secret_save_client_required' || error.code === 'authorityChanged')) throw error;
  if (error instanceof ConnectedAccountSourceReconnectRequiredError) {
    throw new PluginError({ code: error.code, retryable: error.retryable,
      message: 'The selected Connected Account requires reconnection' }, { cause: error });
  }
  if (isPluginError(error)) {
    // Only an absent selection is an options refusal. The Account owner already
    // classified other failures, including whether retrying can recover them.
    if (error.code === 'plugin_host_access_resource_not_selected') return;
    throw error;
  }
  throw new PluginError({
    code: 'plugin_action_pre_dispatch_unavailable',
    message: 'The Connected Account could not be resolved for this Action',
    failureCause: projectActionFailureCauseV1(error),
  }, { cause: error });
}

function historyGapSourceUnavailable(): RegistryConnectedAccountActionFormRevalidationResult {
  return Object.freeze({
    status: 'unavailable',
    code: 'plugin_action_history_gap_source_unavailable',
    message: 'The current Automation Event source is unavailable for this history-gap recovery Action',
  });
}

function actionGenerationRetired(): RegistryConnectedAccountActionFormRevalidationResult {
  return Object.freeze({
    status: 'unavailable',
    code: 'plugin_action_generation_retired',
    message: 'The target Action is no longer current',
  });
}

export type AdmittedRegistryConnectedAccountActionBinding = Readonly<{
  binding: QualifiedConnectedAccountPurposeBindingV1;
  selection?: Awaited<ReturnType<ConnectedAccountPurposeBindingOwner['resolveBindingIntentSelection']>>;
}>;

function qualifiedActionPurposeKey(purpose: QualifiedConnectedAccountPurposeV1): string {
  return JSON.stringify([
    purpose.consumer.pluginId,
    purpose.consumer.localId,
    purpose.purpose,
  ]);
}

/**
 * Revalidates only a submitted dynamic Action-form ref. Declaration scope is
 * resolved here, while Account truth remains with the purpose-binding owner.
 */
export async function revalidateRegistryConnectedAccountActionFormInput(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  value: unknown;
  requesterAccountId?: string;
  /** Present only after the deployment owner opened and admitted the stored principal. */
  admittedPurposeTarget?: QualifiedConnectedAccountPurposeBindingTargetV1;
  admittedTeamPrincipal?: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }>;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
  actionFormConnectedAccounts?: ActionFormConnectedAccountBindings;
  admittedBindings?: Map<string, AdmittedRegistryConnectedAccountActionBinding>;
  signal: AbortSignal;
  isCurrent(): boolean;
}>): Promise<RegistryConnectedAccountActionFormRevalidationResult | null> {
  input.signal.throwIfAborted();
  if (!input.isCurrent()) return actionGenerationRetired();
  const match = resolveRegistryConnectedAccountAction(input);
  if (!match) return null;
  const fields = match.action.inputHints?.fields.filter((field) => (
    field.connectedAccountOptions === true
  )) ?? [];
  const intentContext = {
    ...(input.requesterAccountId !== undefined ? { requesterAccountId: input.requesterAccountId } : {}),
    signal: input.signal,
  };
  for (const field of fields) {
    const rawValue = readActionInputPath(input.value, field.path);
    const mapping = match.action.connectedAccountPurposeBindings?.find(binding => binding.path === field.path);
    // The canonical Action input schema has already admitted this object. An
    // omitted optional dynamic field has no Account capability to revalidate.
    if (rawValue === undefined && !mapping?.nativeServicePath) continue;
    const authorization = resolveRegistryConnectedAccountActionFormPurposeAuthorization({
      registry: input.registry,
      qualifiedActionId: input.qualifiedActionId,
      fieldPath: field.path,
      ...(input.resolveOptionalAccess
        ? { resolveOptionalAccess: input.resolveOptionalAccess }
        : {}),
    });
    if (!authorization || !mapping) return actionFormUnavailable();
    const selected = readAuthorizedActionSelection(input, mapping, authorization);
    if (selected.kind === 'invalid') return actionFormUnavailable();
    if (selected.kind === 'inherit') return actionFormUnavailable();
    // An admitted Broker selection does not use this Machine's Account bindings.
    if (selected.kind === 'team_resource' && mapping.path === 'credentialRef'
      && input.admittedTeamPrincipal?.selection.deliveryMode === 'brokered') continue;
    if (!input.actionFormConnectedAccounts) return actionFormUnavailable();
    if (selected.kind === 'native' || selected.kind === 'team_resource') continue;
    try {
      if (mapping.path === 'credentialRef' && input.admittedTeamPrincipal) continue;
      const purposeKey = qualifiedActionPurposeKey(authorization.purpose);
      if (mapping.path === 'credentialRef' && input.admittedPurposeTarget?.kind === 'group') {
        const resolve = input.actionFormConnectedAccounts.resolveBindingIntentSelection;
        if (!resolve) return actionFormUnavailable();
        const selection = await resolve({ purpose: authorization.purpose, target: input.admittedPurposeTarget,
          serviceRefs: authorization.serviceRefs, ...intentContext });
        if (!sameQualifiedConnectedAccountRef(selection.resolved.account, selected.account)
          || !await selection.isCurrent(input.signal)) return actionFormUnavailable();
        input.admittedBindings?.set(purposeKey, Object.freeze({ binding: selection.binding, selection }));
        continue;
      }
      const target = Object.freeze({
        kind: 'account' as const,
        account: selected.account,
      });
      const resolve = input.actionFormConnectedAccounts.resolveBindingIntentSelection;
      if (authorization.explicitAccount && !resolve) return actionFormUnavailable();
      if (resolve && (input.admittedBindings || authorization.explicitAccount)) {
        const selection = await resolve({
          purpose: authorization.purpose,
          target,
          ...(authorization.explicitAccount ? { explicitAccount: authorization.explicitAccount } : {}),
          serviceRefs: authorization.serviceRefs,
          ...intentContext,
        });
        input.admittedBindings?.set(purposeKey, Object.freeze({ binding: selection.binding, selection }));
      } else {
        const binding = await input.actionFormConnectedAccounts.resolveBindingIntent({
          purpose: authorization.purpose,
          target,
          serviceRefs: authorization.serviceRefs,
          ...intentContext,
        });
        input.admittedBindings?.set(purposeKey, Object.freeze({ binding }));
      }
    } catch (error) {
      if (input.signal.aborted) throw error;
      preserveActionFormFailure(error);
      return input.isCurrent() ? actionFormUnavailable() : actionGenerationRetired();
    }
    input.signal.throwIfAborted();
    if (!input.isCurrent()) return actionGenerationRetired();
  }
  return null;
}

/**
 * Resolves one Action's explicitly declared credential-ref mappings into the
 * immutable operation snapshot consumed by the host target-Action lifetime.
 * An omitted optional ref inherits the incumbent binding without opening a new lease.
 */
export async function resolveRegistryConnectedAccountActionPurposeBindingSnapshot(input: Readonly<{
  registry: RegistryConnectedAccountActionAuthorizationProjection;
  qualifiedActionId: string;
  value: unknown;
  requesterAccountId?: string;
  /** Host-local validated target, never read from authored input. */
  admittedPurposeTarget?: QualifiedConnectedAccountPurposeBindingTargetV1;
  admittedTeamPrincipal?: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }>;
  resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
  actionFormConnectedAccounts?: ActionFormConnectedAccountBindings;
  admittedBindings?: ReadonlyMap<string, AdmittedRegistryConnectedAccountActionBinding>;
  resolveAutomationEventHistoryGapSource?: ResolveRegistryCurrentAutomationEventHistoryGapSource;
  /** Fixed-read review and its execution expose the owner's selected-credential refusal directly. */
  preserveSelectedAccountRefusal?: true;
  signal: AbortSignal;
  isCurrent(): boolean;
}>): Promise<
  | RegistryConnectedAccountActionPurposeBindingSnapshot
  | RegistryConnectedAccountActionFormRevalidationResult
> {
  input.signal.throwIfAborted();
  if (!input.isCurrent()) return actionGenerationRetired();
  const match = resolveRegistryConnectedAccountAction(input);
  if (!match) return Object.freeze({ purposes: [], bindings: [] });
  const mappings = match.action.connectedAccountPurposeBindings ?? [];
  const historyGapSourceCandidates = match.admittedTarget.historyGapSources;
  const requiresHistoryGapSourceBinding = historyGapSourceCandidates.some((candidate) => (
    candidate.purposeBindings.length > 0
  ));
  const mappedPaths = new Set(mappings.map((mapping) => mapping.path));
  const dynamicFields = match.action.inputHints?.fields.filter((field) => (
    field.connectedAccountOptions === true
  )) ?? [];
  if (dynamicFields.some((field) => !mappedPaths.has(field.path))) {
    return actionFormUnavailable();
  }
  if (mappings.length === 0 && !requiresHistoryGapSourceBinding) {
    return Object.freeze({ purposes: [], bindings: [] });
  }
  const actionFormConnectedAccounts = input.actionFormConnectedAccounts;

  const purposes: QualifiedConnectedAccountPurposeV1[] = [];
  const bindings: QualifiedConnectedAccountPurposeBindingV1[] = [];
  const directMaterialOrigins: ConnectedAccountTeamDirectMaterialOrigin[] = [];
  const teamResourceSelections: QualifiedConnectedAccountActionFormSharedSelectionV1[] = [];
  const bindingSelections: Awaited<ReturnType<ConnectedAccountPurposeBindingOwner['resolveBindingIntentSelection']>>[] = [];
  const accountSelections: typeof bindingSelections = [];
  const purposeKeys = new Set<string>();
  const intentContext = {
    ...(input.requesterAccountId !== undefined ? { requesterAccountId: input.requesterAccountId } : {}),
    signal: input.signal,
  };
  for (const mapping of mappings) {
    const authorization = resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({
      registry: input.registry,
      qualifiedActionId: input.qualifiedActionId,
      fieldPath: mapping.path,
      requireSelect: false,
      ...(input.resolveOptionalAccess
        ? { resolveOptionalAccess: input.resolveOptionalAccess }
        : {}),
    });
    const [listPath, itemPath] = mapping.manyPath?.split('.[].') ?? [];
    const list = listPath ? readActionInputPath(input.value, listPath) : undefined;
    if (list !== undefined && !authorization?.explicitAccount) {
      if (!itemPath || !Array.isArray(list) || readActionInputPath(input.value, mapping.path) !== undefined) {
        return actionFormUnavailable();
      }
      const selections = list.map(item => readActionInputPath(item, itemPath)).filter(value => value !== undefined);
      if (selections.length === 0) continue;
      const resolve = actionFormConnectedAccounts?.resolveBindingIntentSelection;
      if (!authorization || !resolve) return actionFormUnavailable();
      purposes.push(authorization.purpose);
      try {
        for (const value of selections) {
          const account = QualifiedConnectedAccountRefSchema.safeParse(value);
          if (!account.success) return actionFormUnavailable();
          accountSelections.push(await resolve({ purpose: authorization.purpose,
            target: { kind: 'account', account: account.data }, serviceRefs: authorization.serviceRefs, ...intentContext }));
        }
      } catch (error) {
        if (input.signal.aborted) throw error;
        preserveActionFormFailure(error);
        return input.isCurrent() ? actionFormUnavailable() : actionGenerationRetired();
      }
      input.signal.throwIfAborted();
      if (!input.isCurrent()) return actionGenerationRetired();
      continue;
    }
    const selected = readAuthorizedActionSelection(input, mapping, authorization);
    // Optional Account operands inherit the incumbent purpose unless the
    // caller explicitly chose a native service. An empty operation lease
    // would hide a valid Session/global binding instead.
    if (selected.kind === 'inherit') continue;
    if (selected.kind === 'invalid' || !authorization) return actionFormUnavailable();
    const purposeKey = JSON.stringify([
      authorization.purpose.consumer.pluginId,
      authorization.purpose.consumer.localId,
      authorization.purpose.purpose,
    ]);
    if (purposeKeys.has(purposeKey)) return actionFormUnavailable();
    purposeKeys.add(purposeKey);
    purposes.push(authorization.purpose);

    if (selected.kind === 'team_resource' && mapping.path === 'credentialRef'
      && input.admittedTeamPrincipal?.selection.deliveryMode === 'brokered') {
      teamResourceSelections.push({ purpose: authorization.purpose, teamId: selected.teamId, selection: selected.selection });
      continue;
    }
    if (!actionFormConnectedAccounts) return actionFormUnavailable();
    if (selected.kind === 'native') continue;
    if (selected.kind === 'team_resource') {
      teamResourceSelections.push({ purpose: authorization.purpose, teamId: selected.teamId, selection: selected.selection });
      continue;
    }
    try {
      if (mapping.path === 'credentialRef' && input.admittedTeamPrincipal) {
        if (input.admittedTeamPrincipal.selection.deliveryMode === 'brokered') {
          teamResourceSelections.push({ purpose: authorization.purpose, teamId: input.admittedTeamPrincipal.teamId,
            selection: input.admittedTeamPrincipal.selection });
          continue;
        }
        const projected = projectTeamResourceSelectionToSessionPurposeBinding({ purpose: authorization.purpose,
          teamId: input.admittedTeamPrincipal.teamId, service: selected.account.service,
          selection: input.admittedTeamPrincipal.selection });
        if (!projected) return actionFormUnavailable();
        bindings.push(projected.binding);
        directMaterialOrigins.push(projected.origin);
        continue;
      }
      const admitted = input.admittedBindings?.get(purposeKey);
      if (mapping.path === 'credentialRef' && input.admittedPurposeTarget?.kind === 'group') {
        if (admitted?.binding.target.kind === 'group'
          && admitted.binding.target.groupId === input.admittedPurposeTarget.groupId
          && admitted.selection
          && sameQualifiedConnectedAccountRef(admitted.selection.resolved.account, selected.account)) {
          bindings.push(admitted.binding);
          bindingSelections.push(admitted.selection);
          continue;
        }
        const resolve = actionFormConnectedAccounts.resolveBindingIntentSelection;
        if (!resolve) return actionFormUnavailable();
        const selection = await resolve({ purpose: authorization.purpose, target: input.admittedPurposeTarget,
          serviceRefs: authorization.serviceRefs, ...intentContext });
        if (!sameQualifiedConnectedAccountRef(selection.resolved.account, selected.account)
          || !await selection.isCurrent(input.signal)) return actionFormUnavailable();
        bindings.push(selection.binding);
        bindingSelections.push(selection);
        continue;
      }
      if (admitted?.binding.target.kind === 'account'
        && sameQualifiedConnectedAccountRef(admitted.binding.target.account, selected.account)) {
        bindings.push(admitted.binding);
        if (admitted.selection) bindingSelections.push(admitted.selection);
        continue;
      }
      const target = Object.freeze({
        kind: 'account' as const,
        account: selected.account,
      });
      const resolve = actionFormConnectedAccounts.resolveBindingIntentSelection;
      if (authorization.explicitAccount && !resolve) return actionFormUnavailable();
      if (resolve) {
        const selection = await resolve({
          purpose: authorization.purpose,
          target,
          ...(authorization.explicitAccount ? { explicitAccount: authorization.explicitAccount } : {}),
          serviceRefs: authorization.serviceRefs,
          ...intentContext,
        });
        bindings.push(selection.binding);
        bindingSelections.push(selection);
      } else {
        bindings.push(await actionFormConnectedAccounts.resolveBindingIntent({
          purpose: authorization.purpose,
          target,
          serviceRefs: authorization.serviceRefs,
          ...intentContext,
        }));
      }
    } catch (error) {
      if (input.signal.aborted || (input.preserveSelectedAccountRefusal && isPluginError(error)
        && error.code === 'plugin_host_access_resource_not_selected')) throw error;
      preserveActionFormFailure(error);
      return input.isCurrent() ? actionFormUnavailable() : actionGenerationRetired();
    }
    input.signal.throwIfAborted();
    if (!input.isCurrent()) return actionGenerationRetired();
  }

  if (requiresHistoryGapSourceBinding) {
    const reset = PluginEventAutomationHistoryGapResetActionInputV1Schema.safeParse(input.value);
    if (!reset.success || !input.resolveAutomationEventHistoryGapSource || !actionFormConnectedAccounts) {
      return historyGapSourceUnavailable();
    }
    let currentSource: Awaited<ReturnType<ResolveRegistryCurrentAutomationEventHistoryGapSource>>;
    try {
      currentSource = await input.resolveAutomationEventHistoryGapSource({
        pluginId: match.identity.pluginId,
        eventLocalIds: Object.freeze(historyGapSourceCandidates.map((candidate) => candidate.eventLocalId)),
        reset: reset.data,
        signal: input.signal,
        isCurrent: input.isCurrent,
      });
    } catch (error) {
      if (input.signal.aborted) throw error;
      preserveActionFormFailure(error);
      return input.isCurrent() ? historyGapSourceUnavailable() : actionGenerationRetired();
    }
    input.signal.throwIfAborted();
    if (!input.isCurrent()) return actionGenerationRetired();
    if (currentSource === null) return historyGapSourceUnavailable();
    const sourceCandidates = historyGapSourceCandidates.filter((candidate) => (
      candidate.eventLocalId === currentSource.eventLocalId
    ));
    if (sourceCandidates.length !== 1) return historyGapSourceUnavailable();
    const sourceCandidate = sourceCandidates[0]!;
    for (const mapping of sourceCandidate.purposeBindings) {
      const authorization = resolveRegistryConnectedAccountActionPurposeAuthorizationFromMatch({
        match,
        purposeId: mapping.purpose,
        requireSelect: false,
        ...(input.resolveOptionalAccess
          ? { resolveOptionalAccess: input.resolveOptionalAccess }
          : {}),
      });
      if (!authorization) return historyGapSourceUnavailable();
      const purposeKey = JSON.stringify([
        authorization.purpose.consumer.pluginId,
        authorization.purpose.consumer.localId,
        authorization.purpose.purpose,
      ]);
      if (purposeKeys.has(purposeKey)) return historyGapSourceUnavailable();
      purposeKeys.add(purposeKey);
      purposes.push(authorization.purpose);

      const selected = readDeclaredConnectedAccountActionSelection(currentSource.sourceConfig, mapping, authorization.serviceRefs);
      if (selected.kind === 'invalid') return historyGapSourceUnavailable();
      if (selected.kind === 'team_resource') {
        teamResourceSelections.push({ purpose: authorization.purpose, teamId: selected.teamId, selection: selected.selection });
        continue;
      }
      if (selected.kind !== 'account') continue;
      try {
        bindings.push(await actionFormConnectedAccounts.resolveBindingIntent({
          purpose: authorization.purpose,
          target: Object.freeze({
            kind: 'account' as const,
            account: selected.account,
          }),
          serviceRefs: authorization.serviceRefs,
          signal: input.signal,
        }));
      } catch (error) {
        if (input.signal.aborted) throw error;
        preserveActionFormFailure(error);
        return input.isCurrent() ? historyGapSourceUnavailable() : actionGenerationRetired();
      }
      input.signal.throwIfAborted();
      if (!input.isCurrent()) return actionGenerationRetired();
    }
  }
  return Object.freeze({
    purposes: Object.freeze(purposes),
    bindings: Object.freeze(bindings),
    ...(directMaterialOrigins.length ? { directMaterialOrigins: Object.freeze(directMaterialOrigins) } : {}),
    ...(teamResourceSelections.length ? { teamResourceSelections: Object.freeze(teamResourceSelections) } : {}),
    ...(bindingSelections.length ? { bindingSelections: Object.freeze(bindingSelections) } : {}),
    ...(accountSelections.length ? { accountSelections: Object.freeze(accountSelections) } : {}),
  });
}

/**
 * SCM hosting already declares exactly one authentication service. Its qualified
 * contribution identity is therefore the consumer and the family supplies one
 * stable authentication purpose; the exact auth service remains authorization
 * scope rather than becoming a second manifest selector or default.
 */
export function deriveScmHostingProviderConnectedAccountPurposeAuthorization(
  provider: RegistryAuthorizationScmHostingProvider,
): ConnectedAccountPurposeAuthorizationScope | null {
  const authService = provider.definition.authService;
  if (!authService) return null;
  const consumer = Object.freeze(PluginContributionIdentityV1Schema.parse(
    provider.identity ?? (
      provider.pluginId
        ? { pluginId: provider.pluginId, localId: provider.definition.id }
        : null
    ),
  ));
  if (
    consumer.localId !== provider.definition.id
    || (provider.pluginId !== undefined && consumer.pluginId !== provider.pluginId)
  ) {
    throw new Error('connected_account_scm_hosting_purpose_consumer_identity_mismatch');
  }
  return resolveScmHostingConnectedAccountPurposeV1(consumer, authService);
}

function serviceRefsKey(serviceRefs: readonly PluginContributionIdentityV1[]): string {
  return JSON.stringify(serviceRefs.map(identityKey).sort());
}

export function deriveRegistryConnectedAccountPurposeAuthorizations(
  registry: RegistryConnectedAccountPurposeAuthorizationProjection,
  resolveOptionalAccess: ResolveRegistryConnectedAccountOptionalAccess = () => Object.freeze([]),
): readonly RegistryConnectedAccountPurposeConsumerScope[] {
  const purposesByConsumer = new Map<string, {
    consumer: PluginContributionIdentityV1;
    purposesById: Map<string, ConnectedAccountPurposeAuthorizationScope>;
  }>();
  const addPurpose = (
    consumerLike: PluginContributionIdentityV1,
    purposeId: string,
    serviceRefsLike: readonly RegistryServiceReference[],
  ): void => {
    const consumer = Object.freeze(PluginContributionIdentityV1Schema.parse(consumerLike));
    const consumerKey = identityKey(consumer);
    const owner = purposesByConsumer.get(consumerKey) ?? {
      consumer,
      purposesById: new Map<string, ConnectedAccountPurposeAuthorizationScope>(),
    };
    purposesByConsumer.set(consumerKey, owner);
    const purpose = Object.freeze(QualifiedConnectedAccountPurposeV1Schema.parse({
      consumer,
      purpose: purposeId,
    }));
    const serviceRefs = Object.freeze(
      [...serviceRefsLike]
        .map((service) => Object.freeze(PluginContributionIdentityV1Schema.parse(service)))
        .sort((left, right) => identityKey(left).localeCompare(identityKey(right))),
    );
    const existing = owner.purposesById.get(purpose.purpose);
    if (existing) {
      if (serviceRefsKey(existing.serviceRefs) !== serviceRefsKey(serviceRefs)) {
        throw new Error('connected_account_purpose_projection_conflicting_scope');
      }
      return;
    }
    owner.purposesById.set(purpose.purpose, Object.freeze({ purpose, serviceRefs }));
  };
  const ensureConsumer = (consumerLike: PluginContributionIdentityV1): void => {
    const consumer = Object.freeze(PluginContributionIdentityV1Schema.parse(consumerLike));
    const consumerKey = identityKey(consumer);
    if (purposesByConsumer.has(consumerKey)) return;
    purposesByConsumer.set(consumerKey, {
      consumer,
      purposesById: new Map<string, ConnectedAccountPurposeAuthorizationScope>(),
    });
  };
  const addDeclarations = (
    consumer: PluginContributionIdentityV1,
    ownerPluginId: string,
    declarations: readonly ConnectedAccountPurposeDeclarationV1[],
  ): void => {
    for (const declaration of declarations) {
      addPurpose(
        consumer,
        declaration.purpose,
        [qualifyServiceReference(ownerPluginId, declaration.service)],
      );
    }
  };

  for (const agent of registry.agents) {
    const declarations = agent.richDefinition?.definition.connectedAccounts ?? [];
    if (declarations.length === 0) continue;
    const consumer = agent.identity ?? (
      agent.pluginId
        ? PluginContributionIdentityV1Schema.parse({
            pluginId: agent.pluginId,
            localId: agent.id,
          })
        : null
    );
    if (!consumer) {
      throw new Error('connected_account_agent_purpose_consumer_identity_missing');
    }
    addDeclarations(consumer, consumer.pluginId, declarations);
  }

  for (const provider of registry.providers ?? []) {
    if (provider.definition.managedRuntime && !provider.managedRuntime) continue;
    for (const declaration of provider.connectedAccountDeclarations?.connectedAccounts ?? []) {
      addPurpose(provider.identity, declaration.purpose, [declaration.service]);
    }
  }

  for (const declaration of resolveSystemToolLaunchPurposeDeclarations(registry)) {
    for (const scope of declaration.snapshot.authorizedPurposes) {
      addPurpose(declaration.consumer, scope.purpose.purpose, scope.serviceRefs);
    }
  }

  for (const provider of registry.scmHostingProviders ?? []) {
    const authorization =
      deriveScmHostingProviderConnectedAccountPurposeAuthorization(provider);
    if (!authorization) continue;
    addPurpose(
      authorization.purpose.consumer,
      authorization.purpose.purpose,
      authorization.serviceRefs,
    );
  }

  for (const target of registry.activationTargets) {
    const addReferencedRequests = (
      family: 'actions' | 'hooks' | 'backgroundServices' | 'resources',
      localId: string,
      requestIds: readonly string[] | undefined,
    ): void => {
      const requests = resolveManifestHostAccessRequests({
        manifest: target.manifest,
        pluginId: target.pluginId,
        contribution: { family, localId },
        ...(requestIds ? { requestIds } : {}),
      });
      const consumer = { pluginId: target.pluginId, localId };
      for (const { request, required } of requests) {
        if (request.capability !== 'connectedAccounts') continue;
        ensureConsumer(consumer);
        if (!isPluginHostAccessRequestAuthorizedBySelection({
          pluginId: target.pluginId,
          request,
          required,
          optionalAccess: resolveOptionalAccess(target.pluginId),
        })) {
          continue;
        }
        addPurpose(
          consumer,
          request.id,
          request.scope.serviceRefs.map((reference) =>
            qualifyServiceReference(target.pluginId, reference)),
        );
      }
    };
    for (const action of target.manifest.contributes.actions) {
      addReferencedRequests('actions', action.id, action.hostAccess);
    }
    for (const hook of target.manifest.contributes.hooks) {
      addReferencedRequests('hooks', hook.id, hook.hostAccess);
    }
    for (const resource of target.manifest.contributes.resources) {
      addReferencedRequests('resources', resource.id, 'hostAccess' in resource ? resource.hostAccess : undefined);
    }
    for (const backgroundService of target.manifest.contributes.backgroundServices) {
      addReferencedRequests('backgroundServices', backgroundService.id, undefined);
    }
  }

  return Object.freeze(
    [...purposesByConsumer.values()]
      .sort((left, right) => identityKey(left.consumer).localeCompare(identityKey(right.consumer)))
      .map(({ consumer, purposesById }) => Object.freeze({
        consumer,
        authorizedPurposes: Object.freeze(
          [...purposesById.values()].sort((left, right) =>
            left.purpose.purpose.localeCompare(right.purpose.purpose)),
        ),
      })),
  );
}

/**
 * Projects only an authoritative local registry transition. Empty scopes mean
 * a consumer was declared in the prior active registry and was then removed
 * from its candidate; persisted Account bindings cannot make that claim,
 * because another machine may still own their consumer.
 */
export function deriveRegistryConnectedAccountPurposeReconciliationScopes(
  previous: RegistryConnectedAccountPurposeAuthorizationProjection | null,
  candidate: RegistryConnectedAccountPurposeAuthorizationProjection,
  resolveCandidateOptionalAccess: ResolveRegistryConnectedAccountOptionalAccess =
    () => Object.freeze([]),
  options: RegistryConnectedAccountPurposeReconciliationOptions = Object.freeze({}),
): readonly RegistryConnectedAccountPurposeConsumerScope[] {
  const previousScopes = previous
    ? deriveRegistryConnectedAccountPurposeAuthorizations(previous)
    : Object.freeze([]);
  const candidateActivePluginIds = options.candidateActivePluginIds;
  const unavailableCandidatePluginIds = new Set(
    candidateActivePluginIds
      ? candidate.activationTargets
        .filter((target) => !candidateActivePluginIds.has(target.pluginId))
        .map((target) => target.pluginId)
      : [],
  );
  const candidateScopes = deriveRegistryConnectedAccountPurposeAuthorizations(
    candidate,
    resolveCandidateOptionalAccess,
  ).filter((scope) => !unavailableCandidatePluginIds.has(scope.consumer.pluginId));
  const scopesByConsumerKey = new Map(
    candidateScopes.map((scope) => [identityKey(scope.consumer), scope]),
  );
  for (const previousScope of previousScopes) {
    const key = identityKey(previousScope.consumer);
    if (scopesByConsumerKey.has(key)) continue;
    if (unavailableCandidatePluginIds.has(previousScope.consumer.pluginId)) continue;
    scopesByConsumerKey.set(key, Object.freeze({
      consumer: previousScope.consumer,
      authorizedPurposes: Object.freeze([]),
    }));
  }
  return Object.freeze(
    [...scopesByConsumerKey.values()].sort((left, right) =>
      identityKey(left.consumer).localeCompare(identityKey(right.consumer))),
  );
}
