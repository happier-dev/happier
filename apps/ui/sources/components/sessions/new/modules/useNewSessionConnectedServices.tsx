import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { useDirectDeliveryDisclosure } from '@/components/sessions/teamCredentials/directDeliveryDisclosure';
import type { TeamCredentialResourceStatusByKey } from '@/sync/domains/teams/teamCredentialResourceStatus';
import React from 'react';
import { Modal } from '@/modal';
import { presentSessionSpawnNewConnectedAccountFailure } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import type { SessionSetupConnectedAccountsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readConnectedAccountRouteBindings } from '@/providers/session/readSessionConnectedAccountRouteBindings';
import { useProjectedQualifiedConnectedAccountTargetPresentations, type ProjectedQualifiedConnectedAccountTarget } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { connectedAccountRouteLabel, presentNativeRouteSourceLabel, presentSessionRouteChip, presentSessionRouteSource, resolveSessionRoutePresentation, readProjectedConnectedAccountRoute, readProviderRouteConnectionId, projectProviderRouteSignInPurposes, readProviderConnectionDisclosureSource, providerConnectionSourceLabel, type RouteSelection, type ProviderRouteSource, type SessionRoutePresentationInput } from '@/providers/session/resolveSessionRoutePresentation';

import { t } from '@/text';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputContentPopoverRenderArgs } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { createConnectedServicesAuthActionChip } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import {
  resolveConnectedServiceProfileActionRoute,
} from '@/sync/domains/connectedServices/resolveConnectedServiceProfileActionRoute';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { FeatureDecisionScopeParams } from '@/hooks/server/useFeatureDecision';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { AgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { refreshConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { ConnectedAccountCatalogOperationError } from '@/sync/api/account/apiConnectedAccountCatalog';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { AgentCore } from '@happier-dev/agents';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveAgentConnectedServicesDefaultBindings } from '@/sync/domains/connectedServices/resolveAgentConnectedServicesDefaultBindings';
import { ConnectedServiceBindingSelectionV2Schema, type ConnectedAccountServiceKey, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { PluginProjectedAgentConnectedAccountPurposeV2, PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { ProviderSettingsV1 } from '@happier-dev/protocol/providers/settings/v1';
import type { ManagedSessionDefaultsContext, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';

import { readConnectedServiceSignInShortcut } from '@/components/sessions/new/components/buildNewSessionConnectedServicesSelectionListModel';
import { NewSessionConnectedServicesSelectionContent } from '@/components/sessions/new/components/NewSessionConnectedServicesSelectionContent';
import { useNewSessionConnectedServiceOptions } from './useNewSessionConnectedServiceOptions';
import type { SessionRouteSources } from '@/components/sessions/new/components/useSessionRouteSourceSections';
import { admitTeamCredentialSelection } from '@/components/sessions/teamCredentials/teamCredentialSelection';
import { credentialShareRecoveryPath } from '@/components/settings/teams/credentials/credentialShareRecoveryPath';
import {
  resolveQualifiedConnectedServiceRegistryDisplayName,
} from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import {
  resolveConnectedServicesAuthLabel,
  resolveConnectedServicesAuthWarningTranslationKey,
  type ConnectedServicesAuthWarningCode,
} from '@/components/settings/connectedServices/model/resolveConnectedServicesAuthLabel';
import {
  CONNECTED_SERVICES_BINDINGS_KEY,
  hasConnectedServicesBindingsInAgentOptionState,
  teamResourceConnectedServiceSelectionKey,
  type ConnectedServicesServiceBinding,
} from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { getQualifiedConnectedServiceRegistryEntry, projectConnectedServiceRegistryEntries, resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import {
  resolveProjectedConnectedAccountServiceKeys,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountServiceOptions';
import {
  buildConnectedServicesBindingsPayload,
  projectSessionCredentialSignInPurposes,
} from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { parseConnectedServicesBindingsByServiceIdFromAgentOptionState } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { projectMachineAgentForCredential } from '@/agents/machineAgents/machineAgentModel';
import type { MachineAgentSetupSessionCredential } from '@/components/machines/agents/MachineAgentSetupPane';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { SessionInstrumentStripLineAction } from '@/components/sessions/agentInput/instrumentStrip';
import { resolveSelectedProviderRoute } from '@/providers/session/resolveSelectedProviderRoute';
import { providerDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { readStartTeamKey } from '@/components/sessions/new/resolveSessionStartPreview';
import { readSessionStartAccount, type SessionStartAccount } from '@/components/sessions/new/startAs/sessionStartAccount';
import type { SourceSessionAccountsRead } from '@/components/sessions/new/sourceContext/useSourceSessionAccounts';

export type NewSessionConnectedServicesResult = Readonly<{
  routePresentation: ReturnType<typeof resolveSessionRoutePresentation>;
  /** What the model of this start runs through and who chose it, for the details of the start. */
  startAccount: SessionStartAccount | null;
  /** The account or pool the selected Agent's own models would run through; null for its own sign-in. */
  nativeSourceLabel: string | null;
  requesterSignInPurposes: readonly string[];
  readProviderIdentity: (ref: QualifiedConnectedAccountRef) =>
    ReturnType<typeof useNewSessionConnectedServiceOptions>['accountProfile']['connectedAccountsV4'][number]['providerIdentity'];
  connectedAccountDefaultsStatus: 'loading' | 'ready' | 'unavailable';
  connectedAccountDefaultsBlockLine: AgentSessionStartBlockLine | null;
  requireConnectedAccountDefaultsReady: () => void;
  presentConnectedAccountPoolFailure: (
    failure: Exclude<SessionSpawnNewResultV1, { type: 'success' }>,
    recoverRetiredSelection?: (serviceId: string, binding: ConnectedServicesServiceBinding) => boolean,
  ) => boolean;
  connectedServicesBindingsPayload: ConnectedServiceBindingsV2 | null;
  nativeCatalogConnectedServices: ConnectedServiceBindingsV2 | null;
  hasExplicitBindings: boolean;
  authoredConnectedServices: ConnectedServiceBindingsV2 | null;
  connectedServicesModelProbeCacheIdentity: string | null;
  connectedServicesAuthChip: AgentInputExtraActionChip | null;
  selectedCredentialMachineAgent: MachineAgent | null;
  sessionCredential: MachineAgentSetupSessionCredential;
  connectedServicesRecoveryAction: SessionInstrumentStripLineAction | null;
}>;

const NO_BINDINGS_BY_SERVICE_ID: Readonly<Record<string, never>> = {};
const NO_ROUTE_TARGETS: readonly ProjectedQualifiedConnectedAccountTarget[] = [];
const NO_CONNECTED_SERVICES: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {} };

function resolveDefaultAuthWarningLabel(warningCode: ConnectedServicesAuthWarningCode | undefined): string | undefined {
  const key = resolveConnectedServicesAuthWarningTranslationKey(warningCode);
  return key ? t(key) : undefined;
}


/** The catalog read owns whether a retry can help; the strip consumes its short cause and detail. */
export function buildConnectedAccountDefaultsBlockLine(reason: string | null | undefined, retry?: () => void): AgentSessionStartBlockLine {
  const code = reason ?? 'connected_account_purpose_catalog_unavailable';
  const message = t(retry ? 'session.startFailure.defaultAccountsUnavailable' : 'session.startFailure.agentSignInUnavailable');
  return { text: message, detail: t('errors.errorWithCode', { message: retry ? t('common.retry') : '', code }).trim(),
    action: retry ? { label: t('common.retry'), testID: 'new-session-catalog.retry', onPress: retry } : undefined };
}

export function useNewSessionConnectedServices(params: Readonly<{
  placementId?: string;
  placementPending?: boolean;
  requestAccountPicker?: (chipKey: string) => void;
  /**
   * A Composer aimed at several Sessions whose routes differ: the chip says this instead of the route label, and the
   * popover chooses no row (Mixed means nothing is chosen). A pick still authors through the same writer.
   */
  mixedLabel?: string;
  /** Record a reusable account choice for the future requester. */
  onSelectSetupAccount?: (serviceId: string, binding: ConnectedServicesServiceBinding) => void;
  unavailableNativeSignInServiceIds?: readonly string[];
  /** `false` where the Agent runs without the computer's own sign-in. */
  includeNativeAuthOption?: boolean;
  modelSelection?: RouteSelection;
  switchProviderModelForConnectedAccount?: () => void;
  providerSources?: readonly ProviderRouteSource[];
  /** The selected source is still being read, so its absence from `providerSources` says nothing yet. */
  providerSourcesPending?: boolean;
  /** The selected Agent's Gateways and Providers for the "Runs through" popover; omitted, it names none. */
  routeSources?: SessionRouteSources;
  nativeAgentTargetKey?: string;
  agentTarget?: AgentExecutionTargetV1 | null;
  managedSessionDefaults?: ManagedSessionDefaultsContext;
  /** The accounts of the Session this start continues aren't read yet, so the saved default doesn't stand in for them. */
  sourceSessionAccounts?: SourceSessionAccountsRead | null;
  setupConnectedAccounts?: SessionSetupConnectedAccountsV1;
  rowConnectedAccounts?: SessionSetupConnectedAccountsV1;
  teamCredentialResourcesCurrent?: boolean;
  modelRouteTeamSources?: SessionRoutePresentationInput['teamSources'];
  providerSettings?: Pick<ProviderSettingsV1, 'connections' | 'secretBindingsByConnectionId'>;
  providerProjection?: PluginProjectionV2 | null;
  /** Bundled Agent core when the selection targets a bundled Agent; null for installed external Agents. */
  agentCore: Pick<AgentCore, 'id' | 'connectedServices'> | null;
  /**
   * Canonical routing identity of the selected Agent. Installed Agent routing
   * ids are qualified; bundled ids retain their released scalar spelling.
   */
  defaultAuthAgentId?: string | null;
  /**
   * The Agent's contribution identity: the consumer of its declared purposes,
   * which keys its Agent default authentication (the purpose-binding store the
   * Agent page writes). Without it the Agent has no readable default.
   */
  defaultAuthConsumer?: PluginContributionIdentityV1 | null;
  /**
   * Exact Connected Account declarations from the authoritative machine Agent
   * catalog projection. Supported services are the canonical qualified keys of
   * these declarations — never a bundled scalar enum.
   */
  connectedAccounts: readonly PluginProjectedAgentConnectedAccountPurposeV2[];
  agentOptionState: Record<string, unknown> | null;
  machineAgent?: MachineAgent | null;
  settings: {
    connectedServicesDefaultProfileByServiceId: Record<string, string | undefined>;
  };
  targetServerId: string | null;
  /** Explicit selected Machine used only to qualify retained purpose defaults before row activation. */
  sourceMachineId?: string | null;
  /**
   * Publish a payload even when every service resolves to native.
   *
   * New Session omits it: no payload means "nothing authored here". A surface
   * that authors an explicit override needs the opposite — choosing native for
   * every service is a real authored choice to use no connected account, and
   * collapsing it to omission would silently restore inheritance.
   */
  emitWhenAllNative?: boolean;
  useExactModelProbeBindings?: boolean;
  teamCredentialResources?: readonly TeamCredentialResourceCatalogEntryV1[];
  teamCredentialDisplayNames?: Readonly<Record<string, string | null>>;
  teamCredentialResourceStatusByKey?: TeamCredentialResourceStatusByKey;
  teamNameById?: Readonly<Record<string, string>>;
  router: { push: (path: any) => void };
  setAgentOptionStateForCurrentAgent: (key: string, value: unknown) => void;
  /** Gives the draft the Team context or visibility the chosen account requires. */
  applyTeamCredentialPolicy?: (resource: TeamCredentialResourceCatalogEntryV1) => void;
}>): NewSessionConnectedServicesResult {
  const { agentCore, connectedAccounts, agentOptionState, settings, targetServerId, router, setAgentOptionStateForCurrentAgent } = params;
  const activeScope = useActiveServerAccountScope();
  const { binding, resolution } = useServerCredentialAccountScopeBinding(connectedAccounts.length > 0 ? targetServerId : null);
  const focusedPurposeScope = selectActiveServerAccountScopeForServer(activeScope, targetServerId);
  const purposeScope = binding?.isCurrent()
    && (!focusedPurposeScope || areServerAccountScopesEqual(focusedPurposeScope, binding.scope))
    ? binding.scope : null;
  const defaultAuthAgentId = params.defaultAuthAgentId?.trim() ?? agentCore?.id.trim() ?? '';
  const defaultAuthConsumer = params.defaultAuthConsumer ?? null;
  const authoredContextKey = JSON.stringify([activeScope, targetServerId, defaultAuthAgentId, defaultAuthConsumer]);
  const [optimisticAuthored, setOptimisticAuthored] = React.useState<Readonly<{
    contextKey: string; options: Record<string, unknown> | null;
  }> | null>(null);
  const hasControlledBindings = hasConnectedServicesBindingsInAgentOptionState(agentOptionState);
  const hasOptimisticBindings = optimisticAuthored?.contextKey === authoredContextKey && optimisticAuthored.options === agentOptionState;
  const hasExplicitBindings = hasControlledBindings || hasOptimisticBindings;
  const [optimisticBindings, setOptimisticBindings] = React.useState<Readonly<{
    contextKey: string; bindings: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>;
  }>>(() => ({ contextKey: authoredContextKey, bindings: {} }));
  const explicitBindings = React.useMemo(() => (
    hasOptimisticBindings && optimisticBindings.contextKey === authoredContextKey
      ? optimisticBindings.bindings
      : hasExplicitBindings ? parseConnectedServicesBindingsByServiceIdFromAgentOptionState({ agentOptionState }) : undefined
  ), [agentOptionState, authoredContextKey, hasExplicitBindings, hasOptimisticBindings, optimisticBindings]);
  const authoredConnectedServices = React.useMemo(() => {
    const selections = Object.entries(explicitBindings ?? {}).flatMap(([service, binding]) => {
      const parsed = ConnectedServiceBindingSelectionV2Schema.safeParse(binding);
      return parsed.success ? [[service, parsed.data] as const] : [];
    });
    return selections.length ? { v: 2 as const, bindingsByServiceId: Object.fromEntries(selections) } : null;
  }, [explicitBindings]);
  const supportedConnectedServiceIds = React.useMemo<ReadonlyArray<ConnectedAccountServiceKey>>(() => (
    resolveProjectedConnectedAccountServiceKeys(connectedAccounts)
  ), [connectedAccounts]);
  const selectedProviderConnectionId = readProviderRouteConnectionId(params.modelSelection ?? null);
  const connectedAccountModel = params.modelSelection && 'source' in params.modelSelection && params.modelSelection.source === 'connected_account';
  const selectedProviderSource = React.useMemo(() => {
    const selection = params.modelSelection;
    if (selection && 'source' in selection && selection.source === 'connected_account') {
      return readProjectedConnectedAccountRoute(selection, params.providerSources)?.source ?? null;
    }
    return selectedProviderConnectionId
      ? params.providerSources?.find(source => source.connectionId === selectedProviderConnectionId) ?? null : null;
  }, [params.modelSelection, params.providerSources, selectedProviderConnectionId]);
  const selectedProviderRoute = React.useMemo(() => resolveSelectedProviderRoute({
    selection: params.modelSelection ?? null,
    agentTargetKey: params.nativeAgentTargetKey,
    declarationContext: providerDeclarationContext(params.sourceMachineId, params.providerProjection),
    providerSources: params.providerSources,
    teamCredentialResources: params.teamCredentialResources,
    teamCredentialResourceStatusByKey: params.teamCredentialResourceStatusByKey,
    acceptedConnectedServiceIds: supportedConnectedServiceIds,
  }), [params.modelSelection, params.nativeAgentTargetKey, params.teamCredentialResources,
    params.teamCredentialResourceStatusByKey, params.providerProjection, params.sourceMachineId,
    params.providerSources, supportedConnectedServiceIds]);
  const previewsSetup = params.setupConnectedAccounts !== undefined || params.rowConnectedAccounts !== undefined;
  const hasExplicitNativeBindings = hasExplicitBindings && (
    !Object.keys(explicitBindings ?? {}).length
    || supportedConnectedServiceIds.some(serviceId => Object.hasOwn(explicitBindings ?? {}, serviceId))
  );
  const inheritsPurposeDefaults = React.useMemo(() => {
    if (previewsSetup) return supportedConnectedServiceIds.length > 0;
    if (hasExplicitNativeBindings) return false;
    const suppressed = new Set((selectedProviderRoute?.ready ? selectedProviderRoute.suppressedConnectedServiceIds : [])
      .map(resolveQualifiedConnectedAccountServiceKey));
    return supportedConnectedServiceIds.some(serviceId => !suppressed.has(serviceId));
  }, [hasExplicitNativeBindings, previewsSetup, selectedProviderRoute, supportedConnectedServiceIds]);
  const purposeCatalog = useConnectedAccountCatalog('purposes', !previewsSetup && hasExplicitNativeBindings ? null : purposeScope,
    { enabled: inheritsPurposeDefaults });
  const connectedAccountDefaultsStatus: NewSessionConnectedServicesResult['connectedAccountDefaultsStatus'] = !inheritsPurposeDefaults
    ? 'ready'
    : params.sourceSessionAccounts ? params.sourceSessionAccounts.status
    : !defaultAuthAgentId || !defaultAuthConsumer
      ? 'unavailable'
      : !purposeScope
        ? resolution.kind === 'resolving' ? 'loading' : 'unavailable'
        : purposeCatalog.status === 'ready' && !purposeCatalog.stale && purposeCatalog.value
          ? 'ready'
          : purposeCatalog.status === 'loading' ? 'loading' : 'unavailable';
  const connectedAccountDefaultsBlockLine = React.useMemo<AgentSessionStartBlockLine | null>(() => {
    if (connectedAccountDefaultsStatus !== 'unavailable') return null;
    if (params.sourceSessionAccounts) return { ...buildConnectedAccountDefaultsBlockLine('source_session_unavailable'),
      action: { label: t('common.retry'), testID: 'new-session-source-accounts.retry', onPress: params.sourceSessionAccounts.retry } };
    const canRetry = Boolean(purposeScope && defaultAuthAgentId && defaultAuthConsumer
      && (purposeCatalog.status === 'unavailable' || purposeCatalog.status === 'partial'));
    return buildConnectedAccountDefaultsBlockLine(purposeCatalog.reason, canRetry ? () => {
      if (purposeScope) void refreshConnectedAccountCatalog(purposeScope, 'purposes');
    } : undefined);
  }, [connectedAccountDefaultsStatus, params.sourceSessionAccounts, purposeCatalog.reason, purposeCatalog.status, purposeScope, defaultAuthAgentId, defaultAuthConsumer]);
  const requireConnectedAccountDefaultsReady = React.useCallback(() => {
    if (hasOptimisticBindings && !areServerAccountScopesEqual(getActiveServerAccountScope(), activeScope)) {
      throw new ConnectedAccountCatalogOperationError('connected_account_purpose_catalog_unavailable');
    }
    if (!inheritsPurposeDefaults) return;
    const currentFocusedScope = selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), targetServerId);
    const current = getConnectedAccountCatalogValue(purposeScope, 'purposes');
    if (connectedAccountDefaultsStatus !== 'ready'
      || !binding || !readServerAccountScopeOwnerLifetime(binding).isCurrent()
      || (currentFocusedScope && !areServerAccountScopesEqual(currentFocusedScope, purposeScope))
      || current.status !== 'ready' || current.stale || !current.value
      || current.revision !== purposeCatalog.revision || current.value !== purposeCatalog.value) {
      throw new ConnectedAccountCatalogOperationError('connected_account_purpose_catalog_unavailable');
    }
  }, [activeScope, binding, hasOptimisticBindings, inheritsPurposeDefaults, purposeScope, purposeCatalog.revision,
    purposeCatalog.value, connectedAccountDefaultsStatus, targetServerId]);
  const connectedServicesRegistry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  /** Public applied-descriptor title; neutral fallback for an unknown service. */
  const resolveServiceTitle = React.useCallback((serviceId: string) => {
    const service = parseQualifiedPluginContributionKey(serviceId);
    return service
      ? resolveQualifiedConnectedServiceRegistryDisplayName(connectedServicesRegistry, service, t, localizePluginText)
      : serviceId;
  }, [connectedServicesRegistry, localizePluginText]);

  const connectedServicesFeatureScope = React.useMemo<FeatureDecisionScopeParams | undefined>(() => {
    const trimmedTargetServerId = targetServerId?.trim() ?? '';
    if (!trimmedTargetServerId) return undefined;
    return { scopeKind: 'spawn', serverId: trimmedTargetServerId };
  }, [targetServerId]);
  const accountGroupsFeatureEnabled = useFeatureEnabled('connectedServices.accountGroups', connectedServicesFeatureScope);
  const teamCredentialContextRef = React.useRef({
    serverId: targetServerId,
    resources: params.teamCredentialResources ?? [],
    resourceStatusByKey: params.teamCredentialResourceStatusByKey,
  });
  teamCredentialContextRef.current = {
    serverId: targetServerId,
    resources: params.teamCredentialResources ?? [],
    resourceStatusByKey: params.teamCredentialResourceStatusByKey,
  };

  const bindingsPreview = React.useMemo(() => {
    if ((!previewsSetup && hasExplicitNativeBindings && !params.managedSessionDefaults) || !defaultAuthAgentId || !defaultAuthConsumer
      || (!previewsSetup && !purposeCatalog.value && !params.managedSessionDefaults)) return null;

    return resolveAgentConnectedServicesDefaultBindings({
      purposeBindings: purposeCatalog.value ?? { v: 1, bindings: [] },
      consumer: defaultAuthConsumer,
      declarations: connectedAccounts,
      managedSessionDefaults: params.managedSessionDefaults,
      agentTargetKey: params.nativeAgentTargetKey,
      agentTarget: params.agentTarget ?? undefined,
      explicitBindings,
      ...(previewsSetup ? { setup: { preset: params.setupConnectedAccounts, row: params.rowConnectedAccounts,
        resources: params.teamCredentialResources, authoredConnectedServices } } : {}),
    });
  }, [
    authoredConnectedServices,
    connectedAccounts,
    defaultAuthAgentId,
    defaultAuthConsumer,
    explicitBindings,
    hasExplicitNativeBindings,
    params.managedSessionDefaults,
    params.nativeAgentTargetKey,
    params.agentTarget,
    params.setupConnectedAccounts,
    params.rowConnectedAccounts,
    params.teamCredentialResources,
    previewsSetup,
    purposeCatalog.value,
  ]);
  const connectedServicesBindingsByServiceId = React.useMemo(() => {
    if (!bindingsPreview) return explicitBindings ?? NO_BINDINGS_BY_SERVICE_ID;
    return previewsSetup || params.managedSessionDefaults ? bindingsPreview.bindingsByServiceId
      : { ...bindingsPreview.bindingsByServiceId, ...explicitBindings };
  }, [bindingsPreview, explicitBindings, params.managedSessionDefaults, previewsSetup]);
  const activeServiceIds = React.useMemo(() => bindingsPreview?.activeServiceIds
    ? supportedConnectedServiceIds.filter(service => bindingsPreview.activeServiceIds?.has(service))
    : supportedConnectedServiceIds, [bindingsPreview?.activeServiceIds, supportedConnectedServiceIds]);
  const setupRefusal = bindingsPreview?.setupRefusal;
  const setupAccountLabel = setupRefusal
    ? t(setupRefusal.code === 'resource_unavailable' && params.teamCredentialResourcesCurrent === false ? 'common.loading' : 'common.unavailable')
    : null;

  const { onSelectSetupAccount } = params;
  const authorsSetupAccounts = onSelectSetupAccount !== undefined;
  const connectedServiceOptionsInput = React.useMemo(() => authorsSetupAccounts ? null : ({
    connectedAccounts,
    supportedServiceIds: supportedConnectedServiceIds,
    scope: connectedAccounts.length === 0 ? null : targetServerId ? binding?.scope ?? null : undefined,
    resolveServiceTitle,
  }), [authorsSetupAccounts, connectedAccounts, supportedConnectedServiceIds, targetServerId, binding?.scope, resolveServiceTitle]);
  const selectedBindings = React.useMemo(() => [connectedServicesBindingsByServiceId], [connectedServicesBindingsByServiceId]);
  const needsSignInOptions = connectedAccountDefaultsStatus === 'ready'
    && params.machineAgent?.installed === true
    && params.machineAgent.signIn.native?.status === 'signedOut'
    && !selectedProviderRoute?.ready;
  const { accountProfile, profileOptionsByServiceId: connectedServiceProfileOptionsByServiceId,
    groupOptionsByServiceId: connectedServiceAccountGroupOptionsByServiceId } = useNewSessionConnectedServiceOptions(
    connectedServiceOptionsInput, selectedBindings, needsSignInOptions,
  );

  // One model choice can author native auth for several services before React commits a render.
  const bindingsForSelectionRef = React.useRef(explicitBindings ?? {});
  bindingsForSelectionRef.current = explicitBindings ?? {};
  React.useEffect(() => {
    if (optimisticAuthored && (optimisticAuthored.contextKey !== authoredContextKey || optimisticAuthored.options !== agentOptionState)) {
      setOptimisticAuthored(null);
    }
  }, [agentOptionState, authoredContextKey, optimisticAuthored]);

  const connectedServicesBindingsPayload = React.useMemo(() => {
    if (connectedAccountDefaultsStatus !== 'ready' || setupRefusal) return null;
    return buildConnectedServicesBindingsPayload({
      supportedConnectedServiceIds: activeServiceIds,
      connectedServiceProfileOptionsByServiceId,
      connectedServiceAccountGroupOptionsByServiceId,
      connectedServicesBindingsByServiceId,
      defaultProfileByServiceId: settings.connectedServicesDefaultProfileByServiceId,
      accountGroupsFeatureEnabled,
      ...(params.emitWhenAllNative === undefined ? {} : { emitWhenAllNative: params.emitWhenAllNative }),
    });
  }, [
    accountGroupsFeatureEnabled,
    connectedAccountDefaultsStatus,
    connectedServiceAccountGroupOptionsByServiceId,
    connectedServiceProfileOptionsByServiceId,
    connectedServicesBindingsByServiceId,
    params.emitWhenAllNative,
    settings.connectedServicesDefaultProfileByServiceId,
    activeServiceIds,
    setupRefusal,
  ]);

  const nativeCatalogConnectedServices = React.useMemo(() => {
    if (!connectedServicesBindingsPayload) return null;
    const bindingsByServiceId = Object.fromEntries(activeServiceIds.flatMap(serviceId => {
      const binding = connectedServicesBindingsPayload.bindingsByServiceId[serviceId];
      return binding ? [[serviceId, binding] as const] : [];
    }));
    if (Object.keys(bindingsByServiceId).length === Object.keys(connectedServicesBindingsPayload.bindingsByServiceId).length) {
      return connectedServicesBindingsPayload;
    }
    return Object.keys(bindingsByServiceId).length ? { v: 2 as const, bindingsByServiceId } : null;
  }, [activeServiceIds, connectedServicesBindingsPayload]);

  // A launch binding for a Provider model cannot change the Agent's native probe.
  const modelProbeBindings = params.useExactModelProbeBindings ? connectedServicesBindingsPayload : nativeCatalogConnectedServices;
  const connectedServicesModelProbeCacheIdentity = React.useMemo(() => {
    if (!modelProbeBindings || !accountProfile) return null;
    const accountsV4 = accountProfile.connectedAccountsV4 ?? [];
    const groupsV4 = accountProfile.connectedAccountGroupsV4 ?? [];
    const legacyRevisions = accountProfile.connectedServiceCredentialRevisionsV1 ?? [];
    return JSON.stringify(Object.entries(modelProbeBindings.bindingsByServiceId)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([serviceId, binding]) => {
        if (binding.source === 'team_resource') {
          return [
            serviceId,
            binding.source,
            binding.resourceId,
            teamResourceConnectedServiceSelectionKey(binding),
          ];
        }
        if (binding.source !== 'connected') return [serviceId, 'native'];
        const serviceAccounts = accountsV4.filter((account) => (
          buildQualifiedPluginContributionKey(account.ref.service) === serviceId
        ));
        const group = binding.selection === 'group'
          ? groupsV4.find((candidate) => (
            buildQualifiedPluginContributionKey(candidate.ref.service) === serviceId
            && candidate.ref.groupId === binding.groupId
          ))
          : undefined;
        const activeProfileId = binding.selection === 'profile'
          ? binding.profileId
          : group?.activeConnectedAccountId ?? null;
        const profile = activeProfileId
          ? serviceAccounts.find((candidate) => candidate.ref.accountId === activeProfileId)
          : undefined;
        // Credential revisions remain a released scalar-keyed projection;
        // resolve bundled services through the generated built-in mapping.
        // External plugin services contribute their V4 revision facts instead.
        const payloadIdentity = parseQualifiedPluginContributionKey(serviceId);
        const legacyServiceId = payloadIdentity
          ? getQualifiedConnectedServiceRegistryEntry(payloadIdentity)?.legacyServiceId ?? null
          : null;
        const revision = activeProfileId && legacyServiceId
          ? legacyRevisions.find((candidate) => (
            candidate.serviceId === legacyServiceId
            && candidate.profileId === activeProfileId
          ))?.credentialRevision ?? null
          : profile?.credentialRevision ?? null;
        return [
          serviceId,
          binding.selection,
          binding.selection === 'group' ? binding.groupId : binding.profileId,
          activeProfileId,
          profile?.providerIdentity?.accountId ?? null,
          revision,
          group?.generation ?? null,
          group?.activeTeamCredentialMemberKey ?? null,
        ];
      }));
  }, [accountProfile, modelProbeBindings]);

  const setBindingForService = React.useCallback(async (serviceId: string, binding: ConnectedServicesServiceBinding) => {
    if (onSelectSetupAccount) {
      onSelectSetupAccount(serviceId, binding);
      return;
    }
    if (binding.source === 'team_resource') {
      const requestedTeamBinding = binding;
      const startedServerId = teamCredentialContextRef.current.serverId;
      const selectedResource = teamCredentialContextRef.current.resources.find((resource) => (
        resource.id === requestedTeamBinding.resourceId
        && resource.connectedServiceSelections.some((selection) => (
          selection.resourceId === requestedTeamBinding.resourceId
          && teamResourceConnectedServiceSelectionKey(selection) === teamResourceConnectedServiceSelectionKey(requestedTeamBinding)
        ))
      ));
      const admitted = admitTeamCredentialSelection({
        resource: selectedResource,
        deliveryMode: requestedTeamBinding.deliveryMode,
        selection: requestedTeamBinding,
        isCurrent: () => teamCredentialContextRef.current.serverId === startedServerId
          && (teamCredentialContextRef.current.resourceStatusByKey === undefined
            || (teamCredentialContextRef.current.resourceStatusByKey.get(`${selectedResource?.teamId}:${requestedTeamBinding.resourceId}`)?.kind === 'current'))
          && teamCredentialContextRef.current.resources.some((resource) => (
            resource.id === requestedTeamBinding.resourceId
            && readTeamCredentialDeliveryReadinessV1(resource.readiness, requestedTeamBinding.deliveryMode).kind === 'available'
            && resource.connectedServiceSelections.some((selection) => (
              selection.resourceId === requestedTeamBinding.resourceId
              && teamResourceConnectedServiceSelectionKey(selection) === teamResourceConnectedServiceSelectionKey(requestedTeamBinding)
            ))
          )),
      });
      if (!admitted) return;
      params.applyTeamCredentialPolicy?.(admitted.resource);
    }
    // An account the Provider's model doesn't replace is used beside that model.
    const replacesProviderModel = !selectedProviderRoute?.ready || selectedProviderRoute.suppressedConnectedServiceIds
      .some(suppressedId => resolveQualifiedConnectedAccountServiceKey(suppressedId) === serviceId);
    if (selectedProviderConnectionId && binding.source === 'connected' && replacesProviderModel) {
      params.switchProviderModelForConnectedAccount?.();
    }
    const next = { ...bindingsForSelectionRef.current, [serviceId]: binding };
    bindingsForSelectionRef.current = next;
    setOptimisticAuthored({ contextKey: authoredContextKey, options: agentOptionState });
    setAgentOptionStateForCurrentAgent(CONNECTED_SERVICES_BINDINGS_KEY, next);
    setOptimisticBindings({ contextKey: authoredContextKey, bindings: next });
  }, [agentOptionState, authoredContextKey, onSelectSetupAccount, params.applyTeamCredentialPolicy,
    params.switchProviderModelForConnectedAccount, selectedProviderConnectionId, selectedProviderRoute, setAgentOptionStateForCurrentAgent]);

  const presentConnectedAccountPoolFailure = React.useCallback((
    failure: Exclude<SessionSpawnNewResultV1, { type: 'success' }>,
    recoverRetiredSelection?: (serviceId: string, binding: ConnectedServicesServiceBinding) => boolean,
  ) => (
    presentSessionSpawnNewConnectedAccountFailure(failure, resolveServiceTitle, action => {
      const service = parseQualifiedPluginContributionKey(action.serviceId);
      if (!service) return;
      fireAndForget((async () => {
        const { presentConnectSheet } = await import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal');
        const result = await presentConnectSheet({ scope: purposeScope, service, intent: 'link',
          ...(action.kind === 'reconnect' ? { intent: 'reconnect' as const,
            account: { service, accountId: action.profileId } } : {}),
        });
        if (result.kind !== 'dismissed') {
          const binding = { source: 'connected' as const, selection: 'profile' as const, profileId: result.account.accountId };
          if (!recoverRetiredSelection?.(action.serviceId, binding)) {
            await setBindingForService(action.serviceId, binding);
          }
        }
      })(), { tag: 'newSession.connectedAccountRecovery' });
    }, Modal.alert, (serviceId, profileId) => connectedServiceProfileOptionsByServiceId[serviceId]
      ?.find(option => option.profileId === profileId)?.label ?? null)
  ), [connectedServiceProfileOptionsByServiceId, purposeScope, resolveServiceTitle, setBindingForService]);

  const authLabel = React.useMemo(() => resolveConnectedServicesAuthLabel({
    supportedServiceIds: activeServiceIds,
    bindingsByServiceId: connectedServicesBindingsByServiceId,
    profileOptionsByServiceId: connectedServiceProfileOptionsByServiceId,
    accountGroupOptionsByServiceId: connectedServiceAccountGroupOptionsByServiceId,
    accountGroupsEnabled: accountGroupsFeatureEnabled,
    defaultProfileIdByServiceId: settings.connectedServicesDefaultProfileByServiceId,
    resolveServiceTitle,
    nativeLabel: t(authorsSetupAccounts ? 'connectedServices.authModal.requesterAccountTitle' : 'connectedServices.authChip.nativeLabel'),
    formatConnectedCountLabel: (count) => t('connectedServices.authChip.connectedCountLabel', { count }),
    teamCredentialResources: params.teamCredentialResources,
    teamCredentialDisplayNames: params.teamCredentialDisplayNames,
    teamNameById: params.teamNameById,
  }), [
    accountGroupsFeatureEnabled,
    authorsSetupAccounts,
    connectedServiceAccountGroupOptionsByServiceId,
    connectedServiceProfileOptionsByServiceId,
    connectedServicesBindingsByServiceId,
    resolveServiceTitle,
    settings.connectedServicesDefaultProfileByServiceId,
    activeServiceIds,
    params.teamCredentialResources,
    params.teamCredentialDisplayNames,
    params.teamNameById,
  ]);

  // Hoisted out of the render callback below: the selection content INVOKES this
  // during its list build and bakes the result into every option, so it stays a
  // dependency of that build. Recreated inline it changed identity on every
  // `renderContent(...)` pass and rebuilt the whole step tree; as a memoised
  // callback it changes only when the availability data actually does.
  const resolveOptionAvailability = React.useCallback(({ serviceId, optionId }: Readonly<{
    serviceId: string;
    optionId: string;
  }>) => {
    const state = authLabel.serviceStatesById[serviceId];
    if (
      state?.warningCode
      && optionId === `connected-service:${encodeURIComponent(serviceId)}:native`
    ) {
      return {
        subtitle: resolveDefaultAuthWarningLabel(state.warningCode),
      };
    }
    return {};
  }, [authLabel]);

  const nativeRoute = React.useMemo(() => {
    const unavailable = authLabel.warningCodes.length > 0;
    const waiting = connectedAccountDefaultsStatus !== 'ready';
    const authSource = unavailable || waiting ? 'unknown' as const
      : authLabel.connectedCount === 0 ? 'native' as const
      : authLabel.connectedCount === supportedConnectedServiceIds.length ? 'connected' as const : 'mixed' as const;
    const label = unavailable ? t('common.unavailable')
      : waiting && authLabel.connectedCount === 0
        ? t(connectedAccountDefaultsStatus === 'loading' ? 'common.loading' : 'common.unavailable')
        : authLabel.label;
    return { label, authSource, connectedCount: authLabel.connectedCount, unavailable };
  }, [authLabel, connectedAccountDefaultsStatus, supportedConnectedServiceIds.length]);
  // The account this start would use names its route, exactly as the Session it starts will.
  const routeBinding = React.useMemo(() => readConnectedAccountRouteBindings({
    selection: params.modelSelection, bindings: connectedServicesBindingsPayload ?? authoredConnectedServices,
    projection: params.providerProjection ?? null,
  })[0], [params.modelSelection, connectedServicesBindingsPayload, authoredConnectedServices, params.providerProjection]);
  const routeTargets = React.useMemo(() => routeBinding ? [{ key: 'route', target: routeBinding.target }] : NO_ROUTE_TARGETS, [routeBinding]);
  const routeNames = useProjectedQualifiedConnectedAccountTargetPresentations(targetServerId, routeTargets);
  const routeName = routeNames.presentationsByKey.route;
  const routePresentation = React.useMemo(() => resolveSessionRoutePresentation({
    phase: 'draft', selection: params.modelSelection ?? null, sources: params.providerSources,
    selectedConnectedAccountBinding: routeBinding,
    connectedAccountTargetLabels: routeBinding && routeName
      ? [{ target: routeBinding.target, label: connectedAccountRouteLabel(routeName) }] : undefined,
    answerPending: routeBinding ? routeNames.loading : params.providerSourcesPending,
    native: nativeRoute,
    teamSources: params.modelRouteTeamSources,
  }), [params.modelSelection, params.providerSources, params.providerSourcesPending, params.modelRouteTeamSources, nativeRoute,
    routeBinding, routeName, routeNames.loading]);

  const startAccount = React.useMemo(() => {
    const model = params.modelSelection;
    const teamKey = model && 'source' in model && model.source === 'team_resource' ? readStartTeamKey({
      resources: params.teamCredentialResources, teamName: id => params.teamNameById?.[id] ?? null, keyName: id => params.teamCredentialDisplayNames?.[id] ?? null,
    }, model) : null;
    // A composer that continues another Session fills in that Session's accounts: nobody chose them here.
    const decided = bindingsPreview?.sourcesByServiceId;
    const sourcesByServiceId = params.sourceSessionAccounts ? undefined : previewsSetup || params.managedSessionDefaults ? decided
      : { ...decided, ...Object.fromEntries(Object.keys(explicitBindings ?? {}).map(service => [service, 'explicit' as const])) };
    return readSessionStartAccount({ route: routePresentation, modelId: model?.modelId, native: nativeRoute, bindings: connectedServicesBindingsPayload, sourcesByServiceId, teamKey });
  }, [params.modelSelection, params.teamCredentialResources, params.teamNameById, params.teamCredentialDisplayNames, params.sourceSessionAccounts,
    params.managedSessionDefaults, previewsSetup, explicitBindings, bindingsPreview?.sourcesByServiceId, routePresentation, nativeRoute, connectedServicesBindingsPayload]);

  // Direct delivery says where agents run on the selected Machine now (MI-2), from facts its record holds.
  const directDelivery = useDirectDeliveryDisclosure(params.sourceMachineId, targetServerId);
  // The model picker reads with these accounts too, so "Runs through" names the same sources.
  const routeSources = React.useMemo(() => params.routeSources?.pickerRead ? {
    ...params.routeSources,
    pickerRead: { ...params.routeSources.pickerRead, connectedServices: modelProbeBindings ?? NO_CONNECTED_SERVICES },
  } : params.routeSources, [modelProbeBindings, params.routeSources]);
  const connectedServicesAuthPopoverContent = React.useCallback(({ maxHeight }: AgentInputContentPopoverRenderArgs) => (
    <NewSessionConnectedServicesSelectionContent
      inventoryInput={connectedServiceOptionsInput ?? undefined}
      accountChoice={authorsSetupAccounts ? 'session_setup' : undefined}
      supportedServiceIds={supportedConnectedServiceIds}
      profileOptionsByServiceId={connectedServiceProfileOptionsByServiceId}
      groupOptionsByServiceId={connectedServiceAccountGroupOptionsByServiceId}
      bindingsByServiceId={params.mixedLabel === undefined ? connectedServicesBindingsByServiceId : NO_BINDINGS_BY_SERVICE_ID}
      bindingsKnown={connectedAccountDefaultsStatus === 'ready' && params.mixedLabel === undefined}
      declarationContext={providerDeclarationContext(params.sourceMachineId, params.providerProjection)}
      teamCredentialResources={params.teamCredentialResources}
      teamCredentialDisplayNames={params.teamCredentialDisplayNames}
      teamCredentialResourceStatusByKey={params.teamCredentialResourceStatusByKey}
      teamNameById={params.teamNameById}
      directDelivery={directDelivery}
      onRecoverTeamCredentialResource={(resource) => {
        if (!targetServerId) return;
        router.push(credentialShareRecoveryPath({ serverId: targetServerId, teamId: resource.teamId }, resource.id));
      }}
      setBindingForService={setBindingForService}
      routeSources={routeSources}
      nativeAgentTargetKey={params.nativeAgentTargetKey}
      appliedRoute={routePresentation.applied}
      defaultProfileIdByServiceId={settings.connectedServicesDefaultProfileByServiceId}
      resolveOptionAvailability={resolveOptionAvailability}
      unavailableNativeSignInServiceIds={params.unavailableNativeSignInServiceIds}
      includeNativeAuthOption={params.includeNativeAuthOption}
      onOpenSettings={(serviceId) => {
        router.push(resolveConnectedServiceProfileActionRoute(
          { serviceId },
          connectedServicesRegistry.entries,
        ));
      }}
      onReconnectProfile={(serviceId, profileId) => {
        router.push(resolveConnectedServiceProfileActionRoute(
          { serviceId, profileId },
          connectedServicesRegistry.entries,
        ));
      }}
      maxHeight={maxHeight}
    />
  ), [
    authorsSetupAccounts,
    connectedServiceOptionsInput,
    connectedServicesRegistry.entries,
    connectedServiceProfileOptionsByServiceId,
    connectedServiceAccountGroupOptionsByServiceId,
    connectedAccountDefaultsStatus,
    connectedServicesBindingsByServiceId,
    params.mixedLabel,
    params.includeNativeAuthOption,
    params.unavailableNativeSignInServiceIds,
    resolveOptionAvailability,
    router,
    setBindingForService,
    settings.connectedServicesDefaultProfileByServiceId,
    supportedConnectedServiceIds,
    params.teamCredentialResources,
    params.teamCredentialDisplayNames,
    params.teamCredentialResourceStatusByKey,
    params.teamNameById,
    directDelivery,
    routeSources,
    params.nativeAgentTargetKey,
    params.sourceMachineId,
    params.providerProjection,
    routePresentation.applied,
    targetServerId,
  ]);

  const requesterSignInPurposes = React.useMemo(() => {
    if (connectedAccountDefaultsStatus !== 'ready') return [];
    const targetRegistry = { entries: projectConnectedServiceRegistryEntries({ scopeKey: targetServerId ?? '', status: 'ready',
      descriptors: Object.values(params.providerProjection?.familiesById.connectedAccounts?.entriesById ?? {}),
      conflicts: [], errorReason: null }) };
    const resolveTitle = (service: PluginContributionIdentityV1) => resolveQualifiedConnectedServiceRegistryDisplayName(targetRegistry, service, t);
    const route = routePresentation.applied;
    if (route.kind === 'team') return route.deliveryMode === 'direct' && route.sourceLabel ? [route.sourceLabel] : [];
    const connection = route.kind === 'provider'
      ? params.providerSettings?.connections.find(connection => connection.id === route.connectionId) : null;
    const source = connection ? readProviderConnectionDisclosureSource({ connection, projection: params.providerProjection,
      machineId: params.sourceMachineId ?? '', resolveServiceTitle: resolveTitle }) : null;
    const providerPurposes = connectedAccountModel && route.kind === 'provider' && route.sourceLabel
      ? [route.sourceLabel] : source && route.kind === 'provider' ? projectProviderRouteSignInPurposes({
      route: { ...route, sourceLabel: route.sourceLabel ?? providerConnectionSourceLabel(source.source) },
      machineId: params.sourceMachineId ?? '', secretBindings: connection ? params.providerSettings?.secretBindingsByConnectionId[connection.id] : undefined,
      credentialSlotId: source.credentialSlotId, managedSignInPurposes: source.managedSignInPurposes,
    }) : [];
    const nativePurposes = route.kind === 'provider' && !selectedProviderSource ? [] : projectSessionCredentialSignInPurposes({ declarations: connectedAccounts,
      bindings: connectedServicesBindingsPayload, resolveServiceTitle: resolveTitle,
      formatNativeTitle: service => t('machineRequester.nativeSignInPurpose', { service }),
      // A Provider replaces native authentication only through its Agent adapter's actual suppression projection.
      suppressedServiceIds: selectedProviderSource?.suppressedConnectedServiceIds,
    });
    return [...new Set([...providerPurposes, ...nativePurposes])];
  }, [connectedAccountDefaultsStatus, connectedAccounts, connectedAccountModel, connectedServicesBindingsPayload,
    params.providerProjection, params.providerSettings, selectedProviderSource, params.sourceMachineId, routePresentation, targetServerId]);

  const connectedServicesAuthChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (supportedConnectedServiceIds.length === 0 && !(connectedAccountModel && routePresentation.applied.kind === 'provider')) return null;
        // "Runs through …" names the route the draft would start with; while account defaults load,
        // the incumbent loading/unavailable label stays rather than a guessed route.
        const routeChip = presentSessionRouteChip(routePresentation, nativeRoute);
        // A field select names "Runs through" itself, so it shows the source alone (WF-ACCEPT-1118B item 5).
        const routeSource = presentSessionRouteSource(routePresentation, nativeRoute);
        return createConnectedServicesAuthActionChip({
            placementId: params.placementId,
            // A Setup names whose account each starter uses, never the route this person's own Session would take.
            ...(params.mixedLabel !== undefined ? {} : authorsSetupAccounts ? { fieldValue: authLabel.label }
                : routeSource && routeSource.kind !== 'armed' ? { fieldValue: routeSource.source } : {}),
            pending: params.placementPending === true || setupAccountLabel !== null || authLabel.warningCodes.length > 0 || connectedAccountDefaultsStatus === 'unavailable',
            label: params.mixedLabel ?? setupAccountLabel ?? (authorsSetupAccounts ? authLabel.label : routeChip?.label) ?? nativeRoute.label,
            connectedCount: authLabel.connectedCount,
            authSource: nativeRoute.authSource,
            popoverContent: connectedServicesAuthPopoverContent,
            agentId: defaultAuthAgentId,
        });
    }, [authLabel, authorsSetupAccounts, connectedAccountDefaultsStatus, connectedAccountModel, connectedServicesAuthPopoverContent, defaultAuthAgentId, nativeRoute, routePresentation, supportedConnectedServiceIds, params.placementId, params.placementPending, params.mixedLabel, setupAccountLabel]);

  const credentialSelection = React.useMemo<MachineAgentSetupSessionCredential['selection']>(() => ({
    credentialBindings: connectedServicesBindingsPayload,
    credentialBindingsReady: connectedAccountDefaultsStatus === 'ready',
    modelRef: params.modelSelection,
    providerRoute: selectedProviderRoute,
    groupOptionsByServiceId: connectedServiceAccountGroupOptionsByServiceId,
    teamCredentialResources: params.teamCredentialResources,
  }), [params.modelSelection, connectedServicesBindingsPayload, connectedAccountDefaultsStatus, selectedProviderRoute, connectedServiceAccountGroupOptionsByServiceId, params.teamCredentialResources]);
  const sessionCredential = React.useMemo(() => ({
    selection: credentialSelection, onSelectAccount: setBindingForService,
  }), [credentialSelection, setBindingForService]);
  const selectedCredentialMachineAgent = React.useMemo(() =>
    projectMachineAgentForCredential(params.machineAgent, credentialSelection), [params.machineAgent, credentialSelection]);
  const connectedServicesRecoveryAction = React.useMemo<SessionInstrumentStripLineAction | null>(() => {
    const failure = selectedCredentialMachineAgent?.signIn.connectedAccountFailure;
    if (connectedAccountDefaultsStatus === 'ready' && failure) return {
      label: t('connectedServices.detail.actions.reconnect'),
      testID: 'new-session-agent-blocker.reconnect',
      onPress: () => router.push(resolveConnectedServiceProfileActionRoute(failure, connectedServicesRegistry.entries)),
    };
    if (!needsSignInOptions || selectedCredentialMachineAgent?.state !== 'needsSignIn' || authorsSetupAccounts) return null;
    const shortcut = readConnectedServiceSignInShortcut({
      supportedServiceIds: activeServiceIds,
      profileOptionsByServiceId: connectedServiceProfileOptionsByServiceId,
      groupOptionsByServiceId: accountGroupsFeatureEnabled ? connectedServiceAccountGroupOptionsByServiceId : NO_BINDINGS_BY_SERVICE_ID,
      declarationContext: providerDeclarationContext(params.sourceMachineId, params.providerProjection),
      agentTargetKey: params.nativeAgentTargetKey,
      teamCredentialResources: params.teamCredentialResources,
      teamCredentialDisplayNames: params.teamCredentialDisplayNames,
      teamCredentialResourceStatusByKey: params.teamCredentialResourceStatusByKey,
      resolveServiceTitle,
      translate: t,
    });
    if (shortcut === 'choose') {
      const chipKey = connectedServicesAuthChip?.key;
      const requestAccountPicker = params.requestAccountPicker;
      return chipKey && requestAccountPicker ? {
        label: t('projects.sources.chooseAccount'),
        testID: 'new-session-agent-blocker.connected',
        truncates: true,
        onPress: () => requestAccountPicker(chipKey),
      } : null;
    }
    return shortcut && {
      label: t('machineAgents.useConnectedAccount', { account: shortcut.label }),
      testID: 'new-session-agent-blocker.connected',
      truncates: true,
      onPress: () => { void setBindingForService(shortcut.serviceId, shortcut.binding); },
    };
  }, [connectedAccountDefaultsStatus, selectedCredentialMachineAgent, needsSignInOptions, authorsSetupAccounts, activeServiceIds,
    connectedServiceProfileOptionsByServiceId, connectedServiceAccountGroupOptionsByServiceId, accountGroupsFeatureEnabled,
    params.sourceMachineId, params.providerProjection, params.nativeAgentTargetKey, params.teamCredentialResources,
    params.teamCredentialDisplayNames, params.teamCredentialResourceStatusByKey, params.requestAccountPicker,
    connectedServicesAuthChip?.key, resolveServiceTitle, setBindingForService, router, connectedServicesRegistry.entries]);

  const nativeSourceLabel = supportedConnectedServiceIds.length > 0
    ? nativeRoute.unavailable ? nativeRoute.label : presentNativeRouteSourceLabel(nativeRoute) : null;

  const readProviderIdentity = React.useCallback((ref: QualifiedConnectedAccountRef) =>
    accountProfile.connectedAccountsV4.find(account => sameQualifiedConnectedAccountRef(account.ref, ref))?.providerIdentity,
  [accountProfile.connectedAccountsV4]);

  return { routePresentation, startAccount, nativeSourceLabel, requesterSignInPurposes, readProviderIdentity, connectedAccountDefaultsStatus, connectedAccountDefaultsBlockLine, requireConnectedAccountDefaultsReady, presentConnectedAccountPoolFailure, connectedServicesBindingsPayload, nativeCatalogConnectedServices, hasExplicitBindings, authoredConnectedServices, connectedServicesModelProbeCacheIdentity, connectedServicesAuthChip,
    selectedCredentialMachineAgent, sessionCredential, connectedServicesRecoveryAction };
}
