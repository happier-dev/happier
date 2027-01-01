import { resolveConnectedServiceSessionSelection } from '@happier-dev/agents/connectedServices/sessionOptions';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedAccountCatalogSnapshotV1, ConnectedAccountCatalogUnavailableReasonV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import type { ConnectedServicesDefaultUnavailableDetailsV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveTeamResourceConnectedServiceSelectionV1, type TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings, resolveAgentConnectedAccountPurposeDefaults } from '@happier-dev/protocol/account/settings/connected-services';
import type { ActionExecutorDeps, AgentConnectedAccountPurposeDefault, QualifiedConnectedAccountPurposeV1, ConnectedServiceBindingSelectionV1, ConnectedServiceBindingSelectionV2, ConnectedServiceBindingsV2, ProviderBrokerApplicationBindingV1, TeamCredentialResourceCatalogEntryV1, TeamResourceConnectedServiceSelectionV2 } from '@happier-dev/protocol';
import { readTeamCredentialProviderModelSelection, SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionTeamCredentialBindingIntentListV1, SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { exchangeAfterHomeReconnect, isHomeReconnectInterruption, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { runWithAccountEncryptionCurrentnessAttempt } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { readActiveConnectedAccountCatalogForStart, readConnectedAccountCatalogUnavailableReason, refreshConnectedAccountCatalogForAdmission } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { readAccountIdFromToken, sameAccountSignIn } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readDeclaredCatalogConnectedAccountServiceIds, resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { readCurrentContributionRegistry, readCurrentLaunchPurposeContributions } from '@/agent/catalog/snapshot';
import type { AgentSpawnPurposeContributions } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { withoutNamedConnectedAccountAlternatives } from '@happier-dev/protocol/connect/connected-account-purposes';
import { resolveAgentSpawnPurposeDeclarations, resolveLaunchPurposeDeclarations, resolveSystemToolLaunchPurposeDeclarations } from '@/daemon/connectedServices/requestAuth/agentPurposeDeclarations';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';
import { isAccountSettingsContentInvalidError } from '@/settings/accountSettings/accountSettingsRefreshError';
import { projectTeamCredentialLaunchReadinessRefusal, type readTeamCredentialLaunchReadinessRefusal } from './sessionTeamCredentialReadiness';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readSpawnConnectedServicesTeamResources } from './sessionTeamCredentialCatalog';
import { createTeamCredentialLaunchFailureCause, readTeamCredentialLaunchFailureCode, type TeamCredentialLaunchFailureCode,
  type TeamCredentialLaunchFailurePhase, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';

export { readSpawnConnectedServicesTeamResources } from './sessionTeamCredentialCatalog';
export { readTeamCredentialLaunchReadinessRefusal } from './sessionTeamCredentialReadiness';

/** Standalone CLI reads and Session launch defaulting share declared purposes. */
function readDefaultPurposeDeclarations(agentId: string, contributions: AgentSpawnPurposeContributions,
  catalogEntry?: AgentCatalogEntry | null, purposeDemand?: 'agent', bindings?: ConnectedServiceBindingsV2, sessionSource?: 'local' | 'cloud') {
  return contributions.agentDefinitionsById.has(agentId)
    ? resolveLaunchPurposeDeclarations({ agentId, contributions, catalogEntry, purposeDemand, bindings, sessionSource })
    : resolveSystemToolLaunchPurposeDeclarations(contributions).filter(({ consumer }) =>
        buildQualifiedPluginContributionKey(consumer) === agentId);
}

export function readSpawnConnectedAccountServiceIds(agentId: string, catalogEntry: AgentCatalogEntry | null | undefined,
  contributions: AgentSpawnPurposeContributions = readCurrentContributionRegistry(), bindings?: ConnectedServiceBindingsV2) {
  const agentServices = catalogEntry === undefined
    ? resolveCatalogAgentConnectedAccountServiceIds(agentId)
    : readDeclaredCatalogConnectedAccountServiceIds(catalogEntry);
  const launchServices = readDefaultPurposeDeclarations(agentId, contributions, catalogEntry, undefined, bindings)
    .flatMap(declaration => declaration.snapshot.authorizedPurposes.flatMap(scope => scope.serviceRefs.map(buildQualifiedPluginContributionKey)));
  return [...new Set([...agentServices, ...launchServices])];
}

export function agentSupportsSpawnConnectedServicesDefaults(agentId: string, catalogEntry?: AgentCatalogEntry | null,
  contributions?: AgentSpawnPurposeContributions): boolean {
  return readSpawnConnectedAccountServiceIds(agentId, catalogEntry, contributions).length > 0;
}

/** A selected model settles optional authentication alongside a separate Cloud launch credential. */
export function readOptionalAgentSpawnPurposeKeys(params: Readonly<{
  agentId: string;
  catalogEntry?: AgentCatalogEntry | null;
  contributions?: AgentSpawnPurposeContributions;
  sessionSource?: 'local' | 'cloud';
}>): ReadonlySet<string> {
  const agent = resolveAgentSpawnPurposeDeclarations({
    ...params, contributions: params.contributions ?? readCurrentContributionRegistry(),
  });
  return new Set(agent?.declarations.filter(declaration =>
    !declaration.required && (params.sessionSource !== 'cloud' || declaration.sessionSource !== 'cloud')).map(declaration =>
    qualifiedPurposeKey({ consumer: agent.consumer, purpose: declaration.purpose })));
}

/** A Team model has its own admission. A failed additive catalog read cannot replace it. */
export function readTeamModelPurposeCatalogWarning(
  error: unknown,
  teamCredentialModel: TeamCredentialProviderModelSelectionV1 | null | undefined,
  signal?: AbortSignal,
): ConnectedServicesDefaultUnavailableDetailsV1 | undefined {
  signal?.throwIfAborted();
  const unavailable = isAccountModeDowngradeUnverifiedError(error)
    ? new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', 'account-mode-mismatch')
    : error;
  return teamCredentialModel && unavailable instanceof ConnectedServicesDefaultUnavailableError
    && unavailable.details.source === 'account_default'
    && unavailable.details.reason === 'connected_account_purpose_catalog_unavailable'
    && unavailable.details.catalogReason !== 'scope-retired'
    ? unavailable.details
    : undefined;
}


export type SpawnConnectedServicesDefaultDisposition =
  | Readonly<{ kind: 'connected'; bindings: ConnectedServiceBindingsV2 }>
  | Readonly<{ kind: 'native' }>
  | Readonly<{
      kind: 'unavailable';
      catalogReason?: ConnectedAccountCatalogUnavailableReasonV1;
      failureCause?: ReturnType<typeof createTeamCredentialLaunchFailureCause>;
      reason:
        | 'connected_services_default_settings_invalid'
        | 'connected_account_purpose_catalog_unavailable'
        | 'connected_services_team_default_requires_current_resource'
        | NonNullable<ReturnType<typeof readTeamCredentialLaunchReadinessRefusal>>;
    }>;

export type SpawnConnectedServicesTeamResourceCatalog = Readonly<{
  serverId: string;
  accountId: string;
  resources: readonly TeamCredentialResourceCatalogEntryV1[];
}>;

export type ResolveSpawnConnectedServicesTeamResourceCatalog = (params: Readonly<{
  teamIds: readonly string[];
  resourceId?: string;
  application?: ProviderBrokerApplicationBindingV1;
  signal?: AbortSignal;
}>) => Promise<SpawnConnectedServicesTeamResourceCatalog | null>;

export function createSpawnConnectedServicesTeamResourceCatalogResolver(params: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  serverId: string;
  accountId: string;
  executionMachineId?: string;
}>): ResolveSpawnConnectedServicesTeamResourceCatalog {
  return async (request) => {
    const resources = await readSpawnConnectedServicesTeamResources({ ...params, ...request });
    return resources ? { serverId: params.serverId, accountId: params.accountId, resources } : null;
  };
}

/**
 * The Team catalog read for a daemon/runner component that holds only the
 * active Home's stored credentials: that Home's recipient catalog through the
 * canonical Action transport. Absent when the credentials carry no Account.
 */
export function createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(
  credentials: StoredCredentials,
): ResolveSpawnConnectedServicesTeamResourceCatalog | undefined {
  const accountId = readAccountIdFromToken(credentials.token);
  const homeDomainAction = createAccountServerActionDeps({
    token: credentials.token,
    credentials,
  }).homeDomainAction;
  return accountId && homeDomainAction
    ? createSpawnConnectedServicesTeamResourceCatalogResolver({
        homeDomainAction,
        serverId: configuration.activeServerId,
        accountId,
      })
    : undefined;
}

export class ConnectedServicesDefaultUnavailableError extends Error {
  readonly code: 'connected_services_default_unavailable' | TeamCredentialLaunchFailureCode;
  readonly details: Readonly<{ v: 1; source: 'team_credential' }> | ConnectedServicesDefaultUnavailableDetailsV1;
  readonly failureCause: NonNullable<SessionRuntimeIssueV1['failureCause']> & Readonly<{ code: string }>;

  constructor(readonly reason: Extract<SpawnConnectedServicesDefaultDisposition, { kind: 'unavailable' }>['reason'] | TeamCredentialLaunchFailureCode,
    readonly phase: TeamCredentialLaunchFailurePhase = 'purpose_binding',
    readonly catalogReason?: ConnectedAccountCatalogUnavailableReasonV1,
    failureCause?: ReturnType<typeof createTeamCredentialLaunchFailureCause>,
    cause?: unknown) {
    super(reason, { cause });
    this.code = reason === 'connected_services_team_default_requires_current_resource'
      ? 'resource_unavailable'
      : reason === 'connected_services_default_settings_invalid' || reason === 'connected_account_purpose_catalog_unavailable'
        ? 'connected_services_default_unavailable'
        : readTeamCredentialLaunchFailureCode(reason) ?? 'connected_services_default_unavailable';
    this.details = reason === 'connected_services_default_settings_invalid' || reason === 'connected_account_purpose_catalog_unavailable'
      ? { v: 1, source: 'account_default', reason, phase: 'purpose_binding', ...(catalogReason ? { catalogReason } : {}) }
      : { v: 1, source: 'team_credential' };
    const transport = classifyServerEndpointError(cause, { allowMessageHeuristics: false });
    const actionCause = transport.statusCode !== undefined || transport.transportCode !== undefined
      ? { phase: 'session.home.read' as const, errorClass: 'Error' as const,
          httpStatus: transport.statusCode ?? null, errorCode: transport.transportCode ?? null }
      : undefined;
    this.failureCause = failureCause ?? (this.code === 'connected_services_default_unavailable'
      ? { code: reason, phase: 'authentication', failureReason: 'unknown',
          ...(actionCause ? { actionCause } : {}),
          ...(this.details.source === 'account_default' ? { connectedServicesDefault: this.details } : {}) }
      : createTeamCredentialLaunchFailureCause(this.code, phase));
  }
}

function requireReadyPurposeCatalog(catalog: ConnectedAccountCatalogSnapshotV1, cause?: unknown) {
  if (catalog.status !== 'ready' || catalog.record.key !== 'purposes') {
    throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding',
      catalog.status === 'unavailable' ? catalog.reason : undefined, undefined, cause);
  }
  return catalog;
}

/** Admit the authoritative purpose row for any Session or Run launch. */
export async function requireSessionSpawnConnectedServicesPurposeCatalog(params: Readonly<{
  credentials: StoredCredentials;
  operationContext: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  /** The Home connection this read waits on. Nothing is started yet, so it can be asked again. */
  homeReadConnection?: HomeReadConnection;
}>) {
  const { homeReadConnection, ...read } = params;
  const observed: { last?: Awaited<ReturnType<typeof refreshConnectedAccountCatalogForAdmission>> } = {};
  try {
    await exchangeAfterHomeReconnect(homeReadConnection, params.signal, async () => {
      observed.last = await refreshConnectedAccountCatalogForAdmission({ ...read, key: 'purposes' });
      if (homeReadConnection && isHomeReconnectInterruption(observed.last.failure)) throw observed.last.failure;
    });
  } catch (error) {
    // A Home that cannot be waited for keeps its last answer as the refusal; a stop stays a stop.
    if (!observed.last || params.signal?.aborted) throw error;
  }
  return requireReadyPurposeCatalog(observed.last!.catalog, observed.last!.failure);
}

type SessionSpawnConnectedServicesDefaultAccount = Readonly<{
  credentials: StoredCredentials;
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  homeReadConnection?: HomeReadConnection;
  /** The sender's own check, for a Home that isn't the active one on this computer. */
  isCurrent?: () => Promise<boolean>;
}>;

type SessionSpawnConnectedServicesDefaultContext = Readonly<{
  settings: NonNullable<ReturnType<SavedSecretOperationContextV1['readSnapshot']>>['settings'];
  purposeCatalog: Extract<ConnectedAccountCatalogSnapshotV1, { status: 'ready' }>;
  operationContext: SavedSecretOperationContextV1;
}>;

/** Open the acting Account's current purpose row before applying launch defaults. */
export async function withSessionSpawnConnectedServicesDefaultContext<T>(
  params: SessionSpawnConnectedServicesDefaultAccount,
  use: (context: SessionSpawnConnectedServicesDefaultContext) => T | Promise<T>,
  onUnavailable?: (error: unknown) => T | Promise<T>,
): Promise<T> {
  const scope = params.credentials.requesterSessionCredentialScope;
  const requesterHome = scope?.requesterSession ? scope.serverHttpBaseUrl : undefined;
  const admittedHome = params.operationContext?.serverHttpBaseUrl ?? requesterHome;
  const resolve = async () => {
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    let context: SessionSpawnConnectedServicesDefaultContext;
    try {
      const accountSettingsContext = await bootstrapAccountSettingsContext({
        credentials: params.credentials,
        ...(params.signal ? { signal: params.signal } : {}),
        mode: 'blocking',
        publication: 'invocation',
        homeConnection: params.homeReadConnection,
        deps: { applySideEffects: () => undefined },
      });
      const operationContext = params.operationContext ?? createInvocationSavedSecretOperationContextV1({
        credentials: params.credentials, snapshot: accountSettingsContext, serverHttpBaseUrl,
        // Private Session custody carries the admitted requester and Home into
        // detached work. The catalog read authenticates that requester at Home.
        isCurrent: params.isCurrent ?? (async () => resolveServerHttpBaseUrl() === serverHttpBaseUrl
          && (requesterHome !== undefined || sameAccountSignIn((await readStoredCredentials())?.token ?? '', params.credentials.token))),
      });
      if (params.operationContext && !await operationContext.replaceAccountSettings(accountSettingsContext, params.signal)) {
        throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', 'scope-retired');
      }
      const purposeCatalog = await requireSessionSpawnConnectedServicesPurposeCatalog({
        credentials: params.credentials, operationContext, signal: params.signal, homeReadConnection: params.homeReadConnection,
      });
      const admittedSnapshot = operationContext.readSnapshot();
      if (!admittedSnapshot || !await operationContext.isCurrent(params.signal)) {
        throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', 'scope-retired');
      }
      context = { settings: admittedSnapshot.settings, purposeCatalog, operationContext };
    } catch (error) {
      if (params.homeReadConnection) params.signal?.throwIfAborted();
      // An unconfirmed encryption change keeps its own sentence: it names the command that resolves it.
      const unavailable = error instanceof ConnectedServicesDefaultUnavailableError || isAccountModeDowngradeUnverifiedError(error)
        ? error
        : isAccountSettingsContentInvalidError(error)
          ? new ConnectedServicesDefaultUnavailableError('connected_services_default_settings_invalid')
          : new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding',
              readConnectedAccountCatalogUnavailableReason(error, params.signal), undefined, error);
      if (!onUnavailable) throw unavailable;
      return await onUnavailable(unavailable);
    }
    return await use(context);
  };
  return runWithAccountEncryptionCurrentnessAttempt(() => (admittedHome ? runWithServerHttpBaseUrl(admittedHome, resolve) : resolve()));
}

type SessionSpawnConnectedServicesDefaultTarget = Readonly<{
  agentId: string;
  sessionSource?: 'local' | 'cloud';
  contributions?: AgentSpawnPurposeContributions;
  catalogEntry?: AgentCatalogEntry | null;
  explicitBindings?: ConnectedServiceBindingsV2;
  defaultServiceIds?: ReadonlySet<string>;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
  onConnectedServicesDefaultWarning?: (warning: ConnectedServicesDefaultUnavailableDetailsV1) => void;
  resolveTeamCredentialResourceCatalog?: ResolveSpawnConnectedServicesTeamResourceCatalog;
}>;

function prepareDefaultingTarget(params: SessionSpawnConnectedServicesDefaultTarget) {
  const agentId = params.agentId.trim();
  const explicitEntries = Object.entries(params.explicitBindings?.bindingsByServiceId ?? {});
  if (!explicitEntries.length && !agentSupportsSpawnConnectedServicesDefaults(agentId, params.catalogEntry, params.contributions)) return null;
  const optionalAgentPurposeKeys = params.teamCredentialModel
    ? readOptionalAgentSpawnPurposeKeys({ ...params, agentId })
    : undefined;
  if (optionalAgentPurposeKeys && !explicitEntries.length && !readAgentPurposeDefaults({ ...params, agentId })
    .some(entry => !optionalAgentPurposeKeys.has(qualifiedPurposeKey(entry.purpose)))) return null;
  return { ...params, agentId, explicitEntries, optionalAgentPurposeKeys };
}

async function applyAdmittedSpawnConnectedServicesDefaults(
  target: NonNullable<ReturnType<typeof prepareDefaultingTarget>>,
  purposeCatalog: SessionSpawnConnectedServicesDefaultContext['purposeCatalog'] | undefined,
  signal?: AbortSignal,
) {
  const purposeDefaults = readAgentPurposeDefaults({ agentId: target.agentId, sessionSource: target.sessionSource, purposeCatalog,
    contributions: target.contributions, catalogEntry: target.catalogEntry });
  const declaredServices = new Set(purposeDefaults.map(entry => buildQualifiedPluginContributionKey(entry.service)));
  for (const [serviceId, binding] of target.explicitEntries) {
    if (binding.source === 'team_resource' || !declaredServices.has(serviceId)) {
      throw new ConnectedServicesDefaultUnavailableError('connected_services_default_settings_invalid');
    }
  }
  return await materializeSessionSpawnConnectedServicesDefaults({
    agentId: target.agentId,
    contributions: target.contributions,
    catalogEntry: target.catalogEntry,
    purposeDefaults: withoutNamedConnectedAccountAlternatives(purposeDefaults, entry => {
      const named = target.explicitBindings?.bindingsByServiceId[buildQualifiedPluginContributionKey(entry.service)];
      return named !== undefined && named.source !== 'native';
    }).filter(entry =>
      !target.optionalAgentPurposeKeys?.has(qualifiedPurposeKey(entry.purpose))
      && (target.defaultServiceIds?.has(buildQualifiedPluginContributionKey(entry.service)) ?? true)
      && !Object.hasOwn(target.explicitBindings?.bindingsByServiceId ?? {}, buildQualifiedPluginContributionKey(entry.service))),
    explicitBindings: target.explicitBindings,
    ...(target.resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog: target.resolveTeamCredentialResourceCatalog } : {}),
    ...(signal ? { signal } : {}),
  });
}

/**
 * THE session spawn-defaulting owner (one defaulting owner, one settings path — QA2-F02).
 *
 * Resolves the account-default connected-services selection for a catalog Agent from a FRESH,
 * bounded blocking account-settings bootstrap (`bootstrapAccountSettingsContext` mode 'blocking';
 * its network reads carry internal 15s timeouts, so the wait is bounded). Callers must NEVER
 * substitute an in-process settings snapshot for this resolution: a second settings surface is
 * exactly the stale-snapshot split-brain that silently killed run defaulting live (QA2-F02).
 * Consumed by session spawn (createCliActionDeps) AND execution-run start (connectedServicesEnv).
 * Network/bootstrap failures refuse defaulting rather than silently selecting
 * native authentication. Invalid settings content does the same. A
 * persisted Team-resource default is different: it is an explicit selection,
 * so missing or stale current-resource evidence throws the typed unavailable
 * error instead of silently falling back to native authentication.
 */
export async function resolveSessionSpawnConnectedServicesDefaultsPayload(
  params: SessionSpawnConnectedServicesDefaultTarget & SessionSpawnConnectedServicesDefaultAccount,
): Promise<Readonly<{
  connectedServices: ConnectedServiceBindingsV2;
  connectedServicesUpdatedAt: number;
  /**
   * The Session Team slot bindings the defaulted Team targets need: the Home
   * admits a Team target only through the Session's own binding, written when
   * the Session is created (lane 10 child 01). Resolved against the same
   * catalog read as the defaults, so both carry one current revision.
   */
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
}> | null> {
  const target = prepareDefaultingTarget(params);
  if (!target) return null;
  return await withSessionSpawnConnectedServicesDefaultContext(params, async ({ purposeCatalog, operationContext }) => {
    const payload = await applyAdmittedSpawnConnectedServicesDefaults(target, purposeCatalog, params.signal);
    if (payload && !await operationContext.isCurrent(params.signal)) {
      throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', 'scope-retired');
    }
    return payload;
  }, async error => {
    const warning = readTeamModelPurposeCatalogWarning(error, params.teamCredentialModel, params.signal);
    if (!warning) throw error;
    params.onConnectedServicesDefaultWarning?.(warning);
    return await applyAdmittedSpawnConnectedServicesDefaults(target, undefined, params.signal);
  });
}

/** Apply saved defaults to a launch from the active CLI Account. */
export async function resolveActiveSessionSpawnConnectedServicesDefaultsPayload(params: Readonly<{
  agentId: string;
  credentials: StoredCredentials;
  modelSelection?: SessionModelSelection;
  signal?: AbortSignal;
}>) {
  const agentId = params.agentId.trim();
  const contributions = readCurrentLaunchPurposeContributions(agentId);
  const target = prepareDefaultingTarget({
    agentId,
    contributions,
    catalogEntry: contributions.catalogEntriesById[agentId] ?? null,
    teamCredentialModel: readTeamCredentialProviderModelSelection({ modelSelection: params.modelSelection }),
  });
  if (!target) return null;
  const purposeCatalog = requireReadyPurposeCatalog(await readActiveConnectedAccountCatalogForStart({
    credentials: params.credentials, key: 'purposes', signal: params.signal,
  }));
  return await applyAdmittedSpawnConnectedServicesDefaults({
    ...target,
    resolveTeamCredentialResourceCatalog: createCredentialsSpawnConnectedServicesTeamResourceCatalogResolver(params.credentials),
  }, purposeCatalog, params.signal);
}

/** Compare alternate launch targets against one current Account Settings and purpose read. */
export async function readSessionSpawnConnectedServicesDefaultOptions(
  params: SessionSpawnConnectedServicesDefaultAccount,
  targets: readonly SessionSpawnConnectedServicesDefaultTarget[],
) {
  const prepared = targets.map(prepareDefaultingTarget);
  if (!prepared.some(Boolean)) return targets.map(() => null);
  return await withSessionSpawnConnectedServicesDefaultContext(params, async ({ purposeCatalog, operationContext }) => {
    const results = await Promise.allSettled(prepared.map(target => target
      ? applyAdmittedSpawnConnectedServicesDefaults(target, purposeCatalog, params.signal)
      : null));
    if (!await operationContext.isCurrent(params.signal)) {
      throw new ConnectedServicesDefaultUnavailableError('connected_account_purpose_catalog_unavailable', 'purpose_binding', 'scope-retired');
    }
    return results.map(result => result.status === 'fulfilled' ? result.value : null);
  });
}

/**
 * The Agent's default authentication, read through the one owner
 * (the opened purpose catalog). The Agent's purposes come from its current
 * contribution projection — or its retained launch projection when supplied —
 * the same declarations its Session materializes.
 */
export function readAgentPurposeDefaults(params: Readonly<{
  onlySavedDefaults?: boolean;
  purposeDemand?: 'agent';
  sessionSource?: 'local' | 'cloud';
  agentId: string;
  contributions?: AgentSpawnPurposeContributions;
  catalogEntry?: AgentCatalogEntry | null;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
}>): readonly AgentConnectedAccountPurposeDefault[] {
  const declarations = readDefaultPurposeDeclarations(params.agentId,
    params.contributions ?? readCurrentContributionRegistry(), params.catalogEntry, params.purposeDemand, undefined, params.sessionSource);
  return declarations.flatMap(({ consumer, snapshot }) => resolveAgentConnectedAccountPurposeDefaults({
    ...(params.onlySavedDefaults ? { onlySavedDefaults: true } : {}),
    ...(params.purposeCatalog?.status === 'ready' && params.purposeCatalog.record.key === 'purposes'
      ? { purposeBindings: params.purposeCatalog.record.value } : {}),
    consumer,
    declarations: snapshot.authorizedPurposes.flatMap((scope) => (
      scope.serviceRefs[0] ? [{ purpose: scope.purpose.purpose, service: scope.serviceRefs[0],
        ...(scope.exclusiveGroup ? { exclusiveGroup: scope.exclusiveGroup } : {}) }] : []
    )),
  }));
}

/** Materialize already resolved purposes through the same Team readiness and slot owners. */
export async function materializeSessionSpawnConnectedServicesDefaults(params: Readonly<{
  agentId: string;
  contributions?: AgentSpawnPurposeContributions;
  catalogEntry?: AgentCatalogEntry | null;
  purposeDefaults: readonly AgentConnectedAccountPurposeDefault[];
  explicitBindings?: ConnectedServiceBindingsV2;
  resolveTeamCredentialResourceCatalog?: ResolveSpawnConnectedServicesTeamResourceCatalog;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  connectedServices: ConnectedServiceBindingsV2;
  connectedServicesUpdatedAt: number;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
}> | null> {
  const teamIds = [...new Set(params.purposeDefaults.flatMap(entry => entry.teamResource ? [entry.teamResource.teamId] : []))];
  let teamCredentialResourceCatalog: SpawnConnectedServicesTeamResourceCatalog | undefined;
  if (teamIds.length > 0) {
    try {
      teamCredentialResourceCatalog = await params.resolveTeamCredentialResourceCatalog?.({ teamIds, signal: params.signal }) ?? undefined;
    } catch (error) {
      params.signal?.throwIfAborted();
      throw new ConnectedServicesDefaultUnavailableError(readTeamCredentialLaunchFailureCode(error) ?? 'provider_catalog_unavailable',
        error instanceof SessionTeamCredentialLaunchUnavailableError ? error.phase : 'resource_catalog');
    }
    if (!teamCredentialResourceCatalog) throw new ConnectedServicesDefaultUnavailableError('connected_services_team_default_requires_current_resource');
  }
  const disposition = resolveSpawnConnectedServicesDefaultDisposition({
    agentId: params.agentId, accountSettings: {}, purposeDefaults: params.purposeDefaults,
    contributions: params.contributions, catalogEntry: params.catalogEntry,
    explicitBindings: params.explicitBindings,
    ...(teamCredentialResourceCatalog ? { teamCredentialResourceCatalog } : {}),
  });
  if (disposition.kind === 'unavailable') {
    throw new ConnectedServicesDefaultUnavailableError(disposition.reason, 'purpose_binding', disposition.catalogReason, disposition.failureCause);
  }
  if (disposition.kind === 'native') return null;
  const teamCredentialBindings = resolvePurposeTeamCredentialBindingIntents({
    teamResourceSelections: params.purposeDefaults.flatMap(entry => entry.teamResource
      ? [{ purpose: entry.purpose, services: [entry.service], ...entry.teamResource }] : []),
    teamCredentialResourceCatalog,
  });
  return { connectedServices: disposition.bindings, connectedServicesUpdatedAt: Date.now(),
    ...(teamCredentialBindings.length > 0 ? { teamCredentialBindings } : {}) };
}

function normalizeBindingForSpawn(
  serviceId: string,
  binding: ConnectedServiceBindingSelectionV1 | undefined,
): ConnectedServiceBindingSelectionV1 {
  const resolution = resolveConnectedServiceSessionSelection({
    serviceId,
    binding,
    availability: { kind: 'deferred' },
  });
  return resolution.status === 'no_selection'
    ? { source: 'native' }
    : { source: 'connected', ...resolution.selection };
}

/**
 * Match the durable default in its own Home catalog. A Home readiness
 * refusal may explain why the exact selection is temporarily omitted.
 */
function resolveCurrentTeamResourceDefault(params: Readonly<{
  serviceId: string | readonly string[];
  teamId: string | null;
  selection: TeamResourceConnectedServiceSelectionV2;
  catalog: Pick<SpawnConnectedServicesTeamResourceCatalog, 'resources'> | undefined;
}>): Readonly<{
  resource: TeamCredentialResourceCatalogEntryV1;
  selection: TeamResourceConnectedServiceSelectionV2;
  refusal: ReturnType<typeof projectTeamCredentialLaunchReadinessRefusal>;
}> | null {
  const { selection, catalog } = params;
  if (!catalog) return null;
  const serviceIds = typeof params.serviceId === 'string' ? [params.serviceId] : params.serviceId;

  const services = serviceIds.map(parseQualifiedPluginContributionKey).filter(service => service !== null);
  for (const resource of catalog.resources) {
    if (resource.id !== selection.resourceId) continue;
    const refusal = projectTeamCredentialLaunchReadinessRefusal(resource, selection.deliveryMode, 'purpose_binding');
    const offeredSelection = resolveTeamResourceConnectedServiceSelectionV1({
      resource, teamId: params.teamId, selection, services,
      retainMissingDirectSelectionForRefusal: refusal?.code === DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.preparing,
    });
    if (offeredSelection) return { resource, selection: offeredSelection, refusal };
  }
  return null;
}

/**
 * One durable Team resource default of a purpose, as the Session it launches
 * must bind it: the canonical Team selection, the Team that offers it, and the
 * purpose's declared services the resource must serve.
 */
export type PurposeTeamResourceSelectionForSession = Readonly<{
  purpose: QualifiedConnectedAccountPurposeV1;
  teamId: string | null;
  selection: TeamResourceConnectedServiceSelectionV2;
  services: readonly Readonly<{ pluginId: string; localId: string }>[];
}>;

/**
 * The Session Team slot bindings a new Session must be created with so the
 * Home admits the durable Team resource defaults it will materialize (lane 10
 * child 01: a Session uses a Team resource only through its own admitted
 * binding). One intent per durable Team selection, carrying the resource
 * revision the settings' own Home currently offers. A Team default that no
 * longer resolves fails typed — never a silent personal/native fallback.
 */
export function resolvePurposeTeamCredentialBindingIntents(params: Readonly<{
  teamResourceSelections: readonly PurposeTeamResourceSelectionForSession[];
  teamCredentialResourceCatalog: Pick<SpawnConnectedServicesTeamResourceCatalog, 'resources'> | undefined;
}>): SessionTeamCredentialBindingIntentListV1 {
  const intents: SessionTeamCredentialBindingIntentV1[] = [];
  for (const entry of params.teamResourceSelections) {
    const resolved = resolveCurrentTeamResourceDefault({
      serviceId: entry.services.map((service) => buildQualifiedPluginContributionKey(service)),
      teamId: entry.teamId,
      selection: entry.selection,
      catalog: params.teamCredentialResourceCatalog,
    });
    if (!resolved) {
      throw new ConnectedServicesDefaultUnavailableError(
        'connected_services_team_default_requires_current_resource',
      );
    }
    const { refusal } = resolved;
    if (refusal) throw new ConnectedServicesDefaultUnavailableError(refusal.code, 'purpose_binding', undefined, refusal.failureCause);
    intents.push({
      v: 1,
      slot: { kind: 'connected_service_purpose', purpose: entry.purpose },
      resourceId: resolved.resource.id,
      expectedResourceRevision: resolved.resource.resourceRevision,
      deliveryMode: resolved.selection.deliveryMode,
      teamId: resolved.resource.teamId,
    });
  }
  return SessionTeamCredentialBindingIntentsV1Schema.parse(intents);
}

/** Resolve the exact borrowed group member through ordinary Team purpose admission. */
export async function resolveTeamConnectedAccountGroupMemberForSession(input: Readonly<{
  teamId: string;
  resourceId: string;
  service: Readonly<{ pluginId: string; localId: string }>;
  purposes: readonly QualifiedConnectedAccountPurposeV1[];
  resolveTeamCredentialResourceCatalog: ResolveSpawnConnectedServicesTeamResourceCatalog | undefined;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  selection: TeamResourceConnectedServiceSelectionV2;
  intents: SessionTeamCredentialBindingIntentListV1;
}>> {
  let catalog: SpawnConnectedServicesTeamResourceCatalog | null = null;
  try {
    catalog = await input.resolveTeamCredentialResourceCatalog?.({
      teamIds: [input.teamId], resourceId: input.resourceId, signal: input.signal,
    }) ?? null;
  } catch (error) {
    input.signal?.throwIfAborted();
    throw new ConnectedServicesDefaultUnavailableError(readTeamCredentialLaunchFailureCode(error) ?? 'provider_catalog_unavailable',
      error instanceof SessionTeamCredentialLaunchUnavailableError ? error.phase : 'resource_catalog');
  }
  const resource = catalog?.resources.find(resource => resource.id === input.resourceId && resource.teamId === input.teamId);
  const selection = resource?.connectedServiceSelections.map(selection => resolveTeamResourceConnectedServiceSelectionV1({
    resource, teamId: input.teamId, selection, services: [input.service],
  })).find(selection => selection !== null);
  if (!selection || input.purposes.length === 0) {
    throw new ConnectedServicesDefaultUnavailableError('connected_services_team_default_requires_current_resource');
  }
  const intents = resolvePurposeTeamCredentialBindingIntents({
    teamResourceSelections: input.purposes.map(purpose => ({ purpose, services: [input.service], teamId: input.teamId, selection })),
    teamCredentialResourceCatalog: catalog ?? undefined,
  });
  return { selection, intents };
}

export async function resolvePurposeTeamCredentialBindingIntentsFromHome(params: Readonly<{
  teamResourceSelections: readonly (PurposeTeamResourceSelectionForSession & { teamId: string })[];
  resolveTeamCredentialResourceCatalog: ResolveSpawnConnectedServicesTeamResourceCatalog | undefined;
  signal?: AbortSignal;
}>): Promise<SessionTeamCredentialBindingIntentListV1> {
  const teamIds = Array.from(new Set(params.teamResourceSelections.map((entry) => entry.teamId)));
  if (teamIds.length === 0) {
    return resolvePurposeTeamCredentialBindingIntents({
      teamResourceSelections: params.teamResourceSelections,
      teamCredentialResourceCatalog: undefined,
    });
  }
  let catalog: SpawnConnectedServicesTeamResourceCatalog | null = null;
  try {
    catalog = await params.resolveTeamCredentialResourceCatalog?.({ teamIds, signal: params.signal }) ?? null;
  } catch (error) {
    params.signal?.throwIfAborted();
    throw new ConnectedServicesDefaultUnavailableError(
      readTeamCredentialLaunchFailureCode(error) ?? 'provider_catalog_unavailable',
      error instanceof SessionTeamCredentialLaunchUnavailableError ? error.phase : 'resource_catalog',
    );
  }
  return resolvePurposeTeamCredentialBindingIntents({
    teamResourceSelections: params.teamResourceSelections,
    teamCredentialResourceCatalog: catalog ?? undefined,
  });
}

export function resolveSpawnConnectedServicesDefaultDisposition(params: Readonly<{
  accountSettings: unknown;
  agentId: string;
  contributions?: AgentSpawnPurposeContributions;
  catalogEntry?: AgentCatalogEntry | null;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  teamCredentialResourceCatalog?: SpawnConnectedServicesTeamResourceCatalog;
  purposeDefaults?: readonly AgentConnectedAccountPurposeDefault[];
  explicitBindings?: ConnectedServiceBindingsV2;
}>): SpawnConnectedServicesDefaultDisposition {
  const declaredServiceIds = [...new Set([
    ...readSpawnConnectedAccountServiceIds(params.agentId, params.catalogEntry, params.contributions),
    ...(params.purposeDefaults ?? []).map(entry => buildQualifiedPluginContributionKey(entry.service)),
  ])];
  if (declaredServiceIds.length === 0) return { kind: 'native' };

  if (params.purposeCatalog && (params.purposeCatalog.status !== 'ready' || params.purposeCatalog.record.key !== 'purposes')) {
    return {
      kind: 'unavailable',
      reason: 'connected_account_purpose_catalog_unavailable',
      ...(params.purposeCatalog.status === 'unavailable' ? { catalogReason: params.purposeCatalog.reason } : {}),
    };
  }

  const defaults = params.purposeDefaults ?? readAgentPurposeDefaults(params);
  const configuredBindings = {
    ...projectAgentConnectedAccountPurposeDefaultsToSessionBindings(defaults)?.bindingsByServiceId,
    ...params.explicitBindings?.bindingsByServiceId,
  };
  const selectedBindings = { v: 2 as const, bindingsByServiceId: configuredBindings };
  // Optional process tools participate only when explicitly selected; required
  // Agent purposes retain their native entries through the declaration owner.
  const supportedServiceIds = [...new Set([
    ...readSpawnConnectedAccountServiceIds(params.agentId, params.catalogEntry, params.contributions, selectedBindings),
    ...Object.keys(configuredBindings).filter(serviceId => configuredBindings[serviceId]?.source !== 'native'),
  ])];
  const teamIdByServiceId = new Map(defaults.flatMap((entry) => (
    entry.teamResource
      ? [[buildQualifiedPluginContributionKey(entry.service), entry.teamResource.teamId] as const]
      : []
  )));
  const bindingsByServiceId: Record<string, ConnectedServiceBindingSelectionV2> = {};
  let hasNonNativeBinding = false;

  for (const serviceId of supportedServiceIds) {
    const configuredBinding = configuredBindings[serviceId];
    if (configuredBinding?.source === 'team_resource') {
      const teamId = teamIdByServiceId.get(serviceId);
      const resolved = teamId
        ? resolveCurrentTeamResourceDefault({
            serviceId,
            teamId,
            selection: configuredBinding,
            catalog: params.teamCredentialResourceCatalog,
          })
        : null;
      if (!resolved) {
        return {
          kind: 'unavailable',
          reason: 'connected_services_team_default_requires_current_resource',
        };
      }
      const { refusal } = resolved;
      if (refusal) return { kind: 'unavailable', reason: refusal.code,
        ...(refusal.failureCause ? { failureCause: refusal.failureCause } : {}) };
      bindingsByServiceId[serviceId] = resolved.selection;
      hasNonNativeBinding = true;
      continue;
    }
    const binding = normalizeBindingForSpawn(
      serviceId,
      configuredBinding?.source === 'connected' ? configuredBinding : undefined,
    );
    bindingsByServiceId[serviceId] = binding;
    if (binding.source === 'connected') {
      hasNonNativeBinding = true;
    }
  }

  if (!hasNonNativeBinding) return { kind: 'native' };
  return {
    kind: 'connected',
    bindings: ConnectedServiceBindingsV2Schema.parse({
      v: 2,
      bindingsByServiceId,
    }),
  };
}

export function resolveSpawnConnectedServicesDefaults(params: Readonly<{
  accountSettings: unknown;
  agentId: string;
  contributions?: AgentSpawnPurposeContributions;
  catalogEntry?: AgentCatalogEntry | null;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  teamCredentialResourceCatalog?: SpawnConnectedServicesTeamResourceCatalog;
}>): ConnectedServiceBindingsV2 | null {
  const disposition = resolveSpawnConnectedServicesDefaultDisposition(params);
  return disposition.kind === 'connected' ? disposition.bindings : null;
}
