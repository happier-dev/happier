import { PROVIDER_DECLARATION_CONTEXT_SECTIONS, providerDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { loadHomeTeamCredentialModelCatalog } from '@/hooks/teams/homeTeamCredentialModelCatalog';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { getAgentCore, isBundledAgentId, type AgentId } from '@/agents/catalog/catalog';
import { canKeepBackgroundRunFromWritingV1 } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { t } from '@/text';
import { listExecutableAgentUniverseIds } from '@/agents/catalog/agentUniverse';
import { AgentsBackendsListOutputSchema, type AgentsBackendsListOutput } from '@happier-dev/protocol/actions/agentBackendInventory';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { resolveActionBackendTargetSelection } from '@happier-dev/protocol/actions/resolveActionBackendTargetSelection';
import { projectUnexpectedActionFailureV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectAgentModelInventoryLimit } from '@happier-dev/protocol/actions/actionSpecs';
import { providerCatalogPermitsUnlistedModelIdV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { composeProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { BackendTargetRefV1 } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import {
    getAgentStaticModels,
} from '@happier-dev/agents';
import {
    isLegacyCompatAgentType,
    LEGACY_COMPAT_PRIMARY_AGENT_ID,
} from '@/agents/backendCatalog/legacyCompatAgents';
import {
  getResolvedBackendCatalogEntries,
} from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type {
  MergedBackendProjectionEntry,
  MergedProviderProjectionEntry,
} from '@/agents/backendCatalog/mergedProjectionTypes';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { discoverMachineModelsForActions } from '@/sync/ops/modelDiscovery';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { createUnavailablePreflightModelList, type PreflightModelList } from '@/sync/domains/models/modelOptions';
import { describeProviderModels } from '@/providers/actions/client';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { refreshProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import {
  buildSessionModelPickerSections,
  hiddenModelVisibilityKeys,
} from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { isVoiceProvidersFeatureEnabledForSpawn } from './spawnSessionModelSelection';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { PersistedBackendTargetRefV2Schema, buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readMachineAgentsForScope, refreshMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { CapabilityInvokeFailure } from '@happier-dev/protocol/capabilities/invokeFailure';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

const CONFIGURED_ACP_CLI_CAPABILITY_ID = 'configuredAcp';

/**
 * The Agent id a catalog backend's model probe runs under.
 *
 * A backend that declares a bundled carrier keeps that carrier's CLI capability
 * (`cli.claude`). An externally installed Agent has no bundled carrier and
 * probes under its own projected id: `isBundledAgentId` answers only whether a
 * bundled fact exists and must never reject the Agent.
 */
function resolveBackendModelProbeAgentId(entry: Readonly<{
  catalogAgentId: string | null | undefined;
  agentId: string | null | undefined;
}>): AgentId | null {
  const carrierAgentId = normalizeId(entry.catalogAgentId);
  if (carrierAgentId && isBundledAgentId(carrierAgentId)) return carrierAgentId;
  const projectedAgentId = normalizeId(entry.agentId);
  return projectedAgentId ? (projectedAgentId as AgentId) : null;
}

function resolveConfiguredAcpCompatProbeAgentId(params: Readonly<{
  backendTarget: BackendTargetRefV1 | null;
  providedAgentId: string;
}>): AgentId | null {
  if (params.backendTarget?.kind !== 'configuredAcpBackend') {
    return null;
  }
  if (params.providedAgentId) {
    const configuredCompatBackendId = readLegacyConfiguredAcpBackendId(params.providedAgentId);
    if (configuredCompatBackendId && configuredCompatBackendId === params.backendTarget.backendId) {
      return LEGACY_COMPAT_PRIMARY_AGENT_ID as AgentId;
    }
    return isLegacyCompatAgentType(params.providedAgentId) ? (LEGACY_COMPAT_PRIMARY_AGENT_ID as AgentId) : null;
  }
  return LEGACY_COMPAT_PRIMARY_AGENT_ID as AgentId;
}

function getAgentLookupStaticModels(agentId: AgentId): ReadonlyArray<Readonly<{
  id: string;
  name: string;
  description?: string;
}>> {
  return getAgentStaticModels(agentId);
}

function buildVoiceToolPreflightModelResult(params: Readonly<{
  shouldExposeAgentId: boolean;
  agentId: AgentId;
  machineId: string;
  list: PreflightModelList;
}>): Readonly<{
  agentId?: AgentId;
  machineId: string;
  items: ReadonlyArray<Readonly<{
    modelId: string;
    label: string;
    description?: string;
    searchRank?: number;
  }>>;
  supportsFreeform: boolean;
  source: 'preflight' | 'unavailable';
  unavailable?: true;
}> {
  if (params.list.unavailable === true) {
    return {
      ...(params.shouldExposeAgentId ? { agentId: params.agentId } : {}),
      machineId: params.machineId,
      items: [],
      supportsFreeform: false,
      source: 'unavailable',
      unavailable: true,
    };
  }

  const dynamic = params.list.availableModels.map((m) => ({
    modelId: String(m.id),
    label: String(m.name),
    ...(typeof m.description === 'string' ? { description: m.description } : {}),
    ...(m.searchRank !== undefined ? { searchRank: m.searchRank } : {}),
  }));

  const withDefault = [{ modelId: 'default', label: 'Default' }, ...dynamic.filter((m) => m.modelId !== 'default')];
  const seen = new Set<string>();
  const items = withDefault.filter((m) => {
    const id = String(m.modelId ?? '').trim();
    if (!id) return false;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  return {
    ...(params.shouldExposeAgentId ? { agentId: params.agentId } : {}),
    machineId: params.machineId,
    items,
    supportsFreeform: params.list.supportsFreeform === true,
    source: 'preflight',
  };
}

type VoiceToolModelListResult = Readonly<{
  agentId?: AgentId;
  machineId?: string;
  items: ReadonlyArray<Readonly<{
    modelId: string;
    label: string;
    description?: string;
    searchRank?: number;
    providerConnectionId?: string | null;
    providerName?: string;
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  }>>;
  hasMore?: true;
  totalCount?: number;
  supportsFreeform: boolean;
  source: 'preflight' | 'static' | 'unavailable';
  unavailable?: true;
  refreshError?: true;
  failureCause?: CapabilityInvokeFailure['failureCause'];
}>;

async function projectVoiceToolProviderModels(params: Readonly<{
  base: VoiceToolModelListResult;
  agentTargetKey: string;
  machineId: string;
  serverId: string | null;
}>): Promise<VoiceToolModelListResult> {
  const providersEnabled = await isVoiceProvidersFeatureEnabledForSpawn({ serverId: params.serverId });
  if (!params.serverId) {
    if (!providersEnabled) return params.base;
    throw Object.assign(new Error('provider_catalog_unavailable'), { code: 'provider_catalog_unavailable' });
  }
  const context = await captureLazyActionAccountContext(params.serverId);
  try {
    const scope = { serverId: context.serverId, accountId: context.accountId };
    context.assertCurrent();
    const declarations = await loadDaemonMergedProjectionInputs({ machineId: params.machineId, serverId: params.serverId,
      accountLifetime: context.accountLifetime, sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS });
    context.assertCurrent();
    const declarationContext = providerDeclarationContext(params.machineId, declarations?.pluginProjectionV2);
    const teamCatalog = await loadHomeTeamCredentialModelCatalog({ scope, agentTargetKey: params.agentTargetKey,
      machineId: params.machineId, declarationContext, assertCurrent: context.assertCurrent });
    const refreshError = params.base.refreshError === true || !teamCatalog.current;
    if (!providersEnabled && teamCatalog.resources.length === 0) {
      return refreshError ? { ...params.base, refreshError: true } : params.base;
    }
    const projection = await describeProviderModels({
      machineId: params.machineId,
      serverId: params.serverId,
      agentTargetKey: params.agentTargetKey,
      mode: 'picker',
      ...(teamCatalog.resources.length > 0 ? { teamCredentialResources: [...teamCatalog.resources] } : {}),
    });
    context.assertCurrent();
    let hiddenNativeModelKeys: ReadonlySet<string> = new Set();
    if (providersEnabled) {
      await refreshProviderCatalog(scope);
      context.assertCurrent();
      const catalog = getProviderCatalogSnapshot(scope);
      if (catalog?.status !== 'ready' || catalog.stale || !catalog.data) {
        throw Object.assign(new Error('provider_catalog_unavailable'), { code: 'provider_catalog_unavailable' });
      }
      hiddenNativeModelKeys = hiddenModelVisibilityKeys(composeProviderSettingsV1(catalog.data, {}), { providersFeatureEnabled: true });
    }
    if (projection.status !== 'success') {
      throw Object.assign(new Error('provider_projection_unavailable'), { code: 'provider_projection_unavailable' });
    }
    const sections = buildSessionModelPickerSections({
      agentTargetKey: params.agentTargetKey,
      declarationContext,
      nativeModels: params.base.items.map((item) => ({
        value: item.modelId,
        label: item.label,
        ...(item.description ? { description: item.description } : {}),
        ...(item.searchRank !== undefined ? { searchRank: item.searchRank } : {}),
      })),
      providerGroups: providersEnabled ? projection.groups : [],
      teamCredentialResources: projection.teamCredentialResources,
      teamCredentialResourceStatusByKey: teamCatalog.resourceStatusByKey,
      teamNameById: teamCatalog.teamNameById,
      providerProjectionAuthoritative: true,
      hiddenNativeModelKeys,
    });
    const connectionNameBySectionId = new Map(
      sections
        .filter((section) => section.id.startsWith('connection:'))
        .map((section) => [section.id, section.title ?? ''] as const),
    );
    const items = sections.flatMap((section) => section.options.flatMap((option) => {
      if (option.disabled === true) return [];
      const ref = option.value;
      const modelId = ref?.modelId ?? 'default';
      const providerConnectionId = ref && 'providerConnectionId' in ref
        ? ref.providerConnectionId
        : null;
      return [{
        modelId,
        label: option.label,
        ...(option.standaloneDescription ?? option.description ? { description: option.standaloneDescription ?? option.description } : {}),
        ...(option.searchRank !== undefined ? { searchRank: option.searchRank } : {}),
        providerConnectionId,
        ...(ref && 'kind' in ref && ref.kind === 'team_credential_provider_model' ? { teamCredentialModel: ref } : {}),
        ...(providerConnectionId
          ? { providerName: connectionNameBySectionId.get(section.id) ?? '' }
          : {}),
      }];
    }));
    const hasProviderModels = items.some((item) => item.providerConnectionId !== null || item.teamCredentialModel !== undefined);
    const supportsProviderFreeform = providersEnabled && projection.groups.some((group) => (
      group.authorization.authorized
      && providerCatalogPermitsUnlistedModelIdV1({
        manualModelPolicy: group.manualModelPolicy,
        agentSupportsFreeformModelIds: group.supportsFreeformModelIds,
      })
    ));

    return {
      ...(params.base.agentId ? { agentId: params.base.agentId } : {}),
      machineId: params.machineId,
      items,
      supportsFreeform: params.base.supportsFreeform || supportsProviderFreeform,
      source: params.base.source,
      ...(refreshError ? { refreshError: true as const } : {}),
      ...(params.base.failureCause ? { failureCause: params.base.failureCause } : {}),
      ...(!hasProviderModels && params.base.unavailable === true ? { unavailable: true as const } : {}),
    };
  } finally {
    context.dispose();
  }
}

type VoiceToolBackendCatalogItem = AgentsBackendsListOutput['items'][number];

function resolveBackendCatalogItemsForVoiceTool(params: Readonly<{
  includeDisabled: boolean;
  sessionCreateOnly?: boolean;
  backgroundRunWorkspaceWrites?: 'deny';
  acpCatalogSnapshot: AcpCatalogSnapshotV1;
  backendEnabledByTargetKey?: Readonly<Record<string, boolean>> | null;
  daemonMergedProjectionInputs: null | Readonly<{
    mergedProviderProjectionById: Readonly<Record<string, MergedProviderProjectionEntry>>;
    mergedBackendProjectionById: Readonly<Record<string, MergedBackendProjectionEntry>>;
    discoveredBackendIds: readonly string[];
  }>;
}>): VoiceToolBackendCatalogItem[] {
  const state = storage.getState();
  const backendEnabledByTargetKey = params.backendEnabledByTargetKey === undefined ? state.settings?.backendEnabledByTargetKey ?? null : params.backendEnabledByTargetKey;
  const enabledBuiltInAgentIds = listExecutableAgentUniverseIds();

  const items: VoiceToolBackendCatalogItem[] = [];
  for (const entry of getResolvedBackendCatalogEntries({
    enabledAgentIds: enabledBuiltInAgentIds,
    acpCatalogSnapshot: params.acpCatalogSnapshot,
    backendEnabledByTargetKey,
    includeDisabled: params.includeDisabled,
    mergedProviderProjectionById: params.daemonMergedProjectionInputs?.mergedProviderProjectionById ?? null,
    mergedBackendProjectionById: params.daemonMergedProjectionInputs?.mergedBackendProjectionById ?? null,
    discoveredBackendIds: params.daemonMergedProjectionInputs?.discoveredBackendIds ?? undefined,
  })) {
    if (params.sessionCreateOnly && entry.agentCatalogEntry.capabilities?.sessions?.open.includes('create') !== true) continue;
    const effectiveTargetKey = entry.backendTargetKey;
    const { capabilities, projectionGeneration } = entry.agentCatalogEntry;
    // The target Machine's declaration is authoritative. A bundled fallback describes this App.
    const rolePolicyUnenforceable = params.backgroundRunWorkspaceWrites === 'deny' && projectionGeneration !== null
      && !canKeepBackgroundRunFromWritingV1(capabilities);
    const availability = rolePolicyUnenforceable
      ? { enabled: false, description: t('errors.rolePolicyUnenforceable') }
      : { enabled: entry.enabled };

    const executionTarget = entry.backendTarget.kind === 'agent'
      ? entry.backendTarget
      : resolveAgentExecutionTargetForBackendTarget({
        backendTarget: entry.backendTarget,
        daemonMergedProjectionInputs: params.daemonMergedProjectionInputs,
      });

    if (entry.kind === 'builtInAgent' && entry.builtInAgentId) {
      items.push({
        targetKey: effectiveTargetKey,
        label: entry.title,
        ...availability,
        agentId: entry.builtInAgentId,
        ...(executionTarget ? { identity: executionTarget.identity } : {}),
        ...(executionTarget ? { agentTarget: executionTarget } : {}),
      });
      continue;
    }

    if (entry.kind === 'pluginBackend') {
      const probeAgentId = resolveBackendModelProbeAgentId(entry);
      items.push({
        targetKey: effectiveTargetKey,
        label: entry.title,
        ...availability,
        ...(probeAgentId ? { agentId: probeAgentId } : {}),
        ...(executionTarget ? { identity: executionTarget.identity } : {}),
        ...(executionTarget ? { agentTarget: executionTarget } : {}),
      });
      continue;
    }

    items.push({
      targetKey: effectiveTargetKey,
      label: entry.title,
      backendId: entry.backendId,
      ...(executionTarget ? { agentTarget: executionTarget } : {}),
      ...(entry.subtitle ? { description: entry.subtitle } : {}),
      ...availability,
    });
  }

  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      if (left.item.enabled !== right.item.enabled) {
        return left.item.enabled ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map(({ item }) => item);
}

export async function listAgentBackendsForVoiceTool(params: Readonly<{ includeDisabled?: boolean; limit?: number; machineId?: string; sessionCreateOnly?: boolean; backgroundRunWorkspaceWrites?: 'deny'; cloudTargetKey?: string; serverId?: string; accountLifetime?: ServerAccountScopeLifetime; acpCatalogSnapshot?: AcpCatalogSnapshotV1; backendEnabledByTargetKey?: Readonly<Record<string, boolean>> | null; catalogOnly?: true }>): Promise<AgentsBackendsListOutput> {
  const includeDisabled = params.includeDisabled === true;
  const limitRaw = Number(params.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.max(1, Math.floor(limitRaw)) : null;
  const machineId = normalizeId(params.machineId);
  const serverId = params.accountLifetime?.scope.serverId ?? (normalizeId(params.serverId ?? getActiveServerSnapshot()?.serverId) || null);
  const lifetime = params.accountLifetime ?? await (async () => {
    const resolution = serverId ? await resolveServerCredentialAccountScope(serverId) : null;
    return resolution?.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(resolution) : null;
  })();
  const settingsScope = lifetime?.scope ?? null;
  const snapshot = settingsScope ? getAcpCatalogSnapshot(settingsScope)?.catalog : null;
  const acpCatalogSnapshot = params.acpCatalogSnapshot ?? snapshot;
  if (!acpCatalogSnapshot || acpCatalogSnapshot.status !== 'ready') {
    throw Object.assign(new Error('acp_catalog_unavailable'), { code: 'acp_catalog_unavailable' });
  }
  const daemonMergedProjectionInputs = machineId
    ? await (async () => {
      const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId, accountLifetime: lifetime, sections: DAEMON_AGENT_CATALOG_SECTIONS });
      if (!inputs) return null;
      return {
        mergedProviderProjectionById: inputs.mergedProviderProjectionById,
        mergedBackendProjectionById: inputs.mergedBackendProjectionById,
        discoveredBackendIds: inputs.discoveredBackendIds,
      };
    })()
    : null;
  const items = resolveBackendCatalogItemsForVoiceTool({ includeDisabled, sessionCreateOnly: params.sessionCreateOnly, daemonMergedProjectionInputs, acpCatalogSnapshot,
    backgroundRunWorkspaceWrites: params.backgroundRunWorkspaceWrites, backendEnabledByTargetKey: params.backendEnabledByTargetKey });

  if (params.cloudTargetKey) {
    return AgentsBackendsListOutputSchema.parse({
      items: limit ? items.slice(0, limit) : items,
      ...(machineId && serverId ? { executionTarget: { serverId, machineId } } : {}),
    });
  }

  // Reuse the ordinary New Session default owner; the inventory publishes its
  // exact key so plugins never reconstruct Account agent preferences.
  const availableBackendTargets = items.filter(item => item.enabled).flatMap(item => {
    const target = PersistedBackendTargetRefV2Schema.safeParse(item.agentTarget);
    return target.success ? [target.data] : [];
  });
  // Inventory suggestions wait for ready Agents. Session start resolves the
  // Account choice, or the Agent named aloud, against the Machine catalog alone;
  // launch admission checks that Agent, so it never waits for the Machine's readiness probes.
  const usesReadiness = params.catalogOnly !== true;
  if (usesReadiness && machineId && lifetime) await refreshMachineAgents({ serverId: lifetime.scope.serverId, machineId, accountLifetime: lifetime, skipLatestVersion: true });
  const machineAgents = machineId && lifetime ? readMachineAgentsForScope(lifetime, machineId).agents : [];
  const preferred = resolvePreferredBackendTarget({ ...readLastUsedBackendSelection(settingsScope), availableBackendTargets,
    ...(machineId && usesReadiness ? { machineAgents } : {}) });
  const defaultTargetKey = preferred ? buildBackendTargetKeyV2(preferred) : undefined;
  const scopedItems = machineId ? items.map(item => {
    const agent = findMachineAgentForBackendTargetKey(machineAgents, item.targetKey);
    return { ...item, readiness: resolveMachineAgentExecutionStateV1({ inventoryState: agent?.state ?? 'unknown',
      known: Boolean(agent && !agent.stale) }) };
  }) : items;

  const preferredItem = scopedItems.find(item => item.enabled && item.targetKey === defaultTargetKey);
  const listed = limit ? scopedItems.slice(0, limit) : scopedItems;
  if (limit && preferredItem && !listed.includes(preferredItem)) listed[listed.length - 1] = preferredItem;

  return AgentsBackendsListOutputSchema.parse({
    items: listed,
    ...(machineId && serverId ? { executionTarget: { serverId, machineId } } : {}),
    ...(preferredItem ? { defaultTargetKey: preferredItem.targetKey } : {}),
  });
}

export async function listAgentModelsForVoiceTool(params: Readonly<{
  agentId?: string;
  machineId?: string;
  serverId?: string;
  limit?: number;
  backendTargetKey?: string;
  signal?: AbortSignal;
}>): Promise<unknown> {
  const backendTargetKey = normalizeId(params.backendTargetKey);
  const selection = resolveActionBackendTargetSelection({
    agentId: normalizeId(params.agentId) || undefined,
    backendTargetKey: backendTargetKey || undefined,
  });
  if (!selection.ok) {
    return { ok: false, errorCode: 'invalid_parameters', errorMessage: 'invalid_parameters' };
  }
  const backendTarget = selection.selection.backendTarget;
  const providedAgentId = selection.selection.agentId ?? '';
  const compatConfiguredAcpProbeAgentId = resolveConfiguredAcpCompatProbeAgentId({
    backendTarget,
    providedAgentId,
  });
  // An Agent id is open: an externally installed Agent names itself and the
  // machine capability probe owns whether that Agent can list models. Only an
  // absent id is unknown here.
  const agentIdRaw = compatConfiguredAcpProbeAgentId
    || providedAgentId
    || (backendTarget?.kind === 'builtInAgent' ? normalizeId(backendTarget.agentId) : '');
  if (!agentIdRaw) {
    return { ok: false, errorCode: 'unknown_agent', errorMessage: 'unknown_agent', agentId: agentIdRaw };
  }
  if (backendTarget && backendTarget.kind === 'builtInAgent' && isBundledAgentId(backendTarget.agentId) && agentIdRaw !== backendTarget.agentId) {
    return { ok: false, errorCode: 'invalid_parameters', errorMessage: 'invalid_parameters', agentId: agentIdRaw };
  }
  if (backendTarget && backendTarget.kind === 'configuredAcpBackend' && !isLegacyCompatAgentType(agentIdRaw)) {
    return { ok: false, errorCode: 'invalid_parameters', errorMessage: 'invalid_parameters', agentId: agentIdRaw };
  }
  if (isLegacyCompatAgentType(agentIdRaw) && !backendTarget) {
    return { ok: false, errorCode: 'invalid_parameters', errorMessage: 'invalid_parameters', agentId: agentIdRaw };
  }
  const agentId = agentIdRaw as AgentId;
  const shouldExposeAgentId = !compatConfiguredAcpProbeAgentId;
  const limitRaw = Number(params.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.max(1, Math.floor(limitRaw)) : null;
  const isLegacyCompatProbe = isLegacyCompatAgentType(agentIdRaw);
  // Only a bundled Agent carries a build-time model fact. Without one the
  // machine capability probe answers whether this Agent supports selection, so
  // a missing bundled core must not be read as "no model selection".
  const bundledCore = isLegacyCompatProbe ? null : getAgentCore(agentId);
  const supportsSelection = bundledCore?.model?.supportsSelection !== false;
  const supportsFreeformFallback = bundledCore?.model?.supportsFreeform === true;

  if (supportsSelection !== true) {
    return {
      ...(shouldExposeAgentId ? { agentId } : {}),
      items: [{ modelId: 'default', label: 'Default' }],
      supportsFreeform: false,
      source: 'static' as const,
    };
  }

  const machineId = normalizeId(params.machineId);
  const serverId = normalizeId(params.serverId) || normalizeId(getActiveServerSnapshot()?.serverId) || null;
  const canonicalTargetKey = resolveBackendTargetKeyV2(
    selection.selection.backendTargetKey
      ?? backendTarget
      ?? { kind: 'backend', backendId: agentId },
  );
  const finish = async (base: VoiceToolModelListResult): Promise<VoiceToolModelListResult> => {
    const inventory = machineId
      ? await projectVoiceToolProviderModels({ base, agentTargetKey: canonicalTargetKey, machineId, serverId })
      : base;
    return projectAgentModelInventoryLimit(inventory, limit);
  };
  if (machineId) {
    const cacheKey = buildDynamicModelProbeCacheKey({
      machineId,
      targetKey: canonicalTargetKey,
      providerConnectionId: null,
      serverId,
      cwd: null,
    });

    if (cacheKey && bundledCore?.model?.dynamicProbe !== 'static-only') {
      const entry = await discoverMachineModelsForActions({
        cacheKey,
        agentType: backendTarget?.kind === 'configuredAcpBackend' ? CONFIGURED_ACP_CLI_CAPABILITY_ID : agentId,
        machineId,
        serverId,
        backendTarget,
        capabilityParams: { timeoutMs: 15_000 },
        signal: params.signal,
      });
      if (entry?.reason === 'outcomeUnknown') return {
        ...projectUnexpectedActionFailureV1(true),
        details: { reason: entry.reason, requestDisposition: entry.requestDisposition },
      };
      const failed = entry?.kind === 'error' || (entry?.kind === 'success' && entry.errorUpdatedAt !== undefined);
      const list = entry?.kind === 'success' ? entry.value : createUnavailablePreflightModelList();
      return await finish({
        ...buildVoiceToolPreflightModelResult({ shouldExposeAgentId, agentId, machineId, list }),
        ...(failed ? { refreshError: true as const } : {}),
        ...(entry?.failureCause ? { failureCause: entry.failureCause } : {}),
      });
    }
  }

  if (isLegacyCompatProbe) {
    return await finish({
      ...(shouldExposeAgentId ? { agentId } : {}),
      items: [{ modelId: 'default', label: 'Default' }],
      supportsFreeform: supportsFreeformFallback,
      source: 'static' as const,
    });
  }

  const seen = new Set<string>();
  const items = [
    { modelId: 'default', label: 'Default' },
    ...getAgentLookupStaticModels(agentId).map((model) => ({
      modelId: String(model.id),
      label: String(model.name),
      ...(typeof model.description === 'string' ? { description: model.description } : {}),
    })),
  ].filter((item) => {
    const id = String(item.modelId ?? '').trim();
    if (!id) return false;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  return await finish({
    ...(shouldExposeAgentId ? { agentId } : {}),
    items,
    supportsFreeform: supportsFreeformFallback,
    source: 'static' as const,
  });
}
