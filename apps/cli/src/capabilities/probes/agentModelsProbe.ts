import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { PreflightSessionControlsProbeParams } from './preflightSessionControlsProbeAdapterTypes';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { AgentModelsProbeObservationSchema, type AgentProbeModel, type AgentModelsProbeObservation } from '@happier-dev/protocol/capabilities';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { AcpCatalogUnavailableError } from '@/agent/acp/catalog/configured/resolveBackend';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { AcpProbeBackend } from '@/agent/acp/runtime/acpRuntimeBackendContract';
import { readSessionModelStateFromConfigOptions } from '@/agent/acp/sessionSettings/sessionSettingsState';
import { readJsonRpcApplicationRejection } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { projectNativeStartupFailureMessage, readNativeInternalErrorReason } from '@/agent/runtime/session/errors/nativeStartupFailureDetail';
import type { CatalogAgentLookupId } from '@/agent/catalog/ids';
import { resolveAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import {
  getAgentModelConfig,
  getAgentStaticModels,
  legacyCustomAcpCompat,
} from '@happier-dev/agents';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import { AgentModelSearchRankSchema, ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { projectNativeModelStructuredOutputCapabilities } from './nativeCatalogModels';
import type { ProviderModelDescriptorV1, BackendTargetRefV1 } from '@happier-dev/protocol';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readAgentStructuredOutputCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { StoredCredentials } from '@/persistence';
import { buildAgentProbeCacheKey } from './buildAgentProbeCacheKey';
import { createPreflightCatalogCleanupScope, type PreflightCatalogCleanupScope } from './preflightCatalogCleanupScope';
import { AgentPreflightDeadlineError, isAgentPreflightDeadlineAbort } from './preflightDeadline';
import type { CapabilitiesInvokeResponse } from '@/capabilities/types';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { ProviderProbeCancelledError } from '@/providers/probe/client';
import { logger } from '@/ui/logger';
import {
  normalizeProbedCatalogOption,
  type ProbedCatalogOption,
  type ProbedCatalogOptionValue,
} from './probedCatalogOption';
import { resolveAgentProbeVariant } from './resolveAgentProbeVariant';
import { probeConfiguredAcpBackend } from './probeConfiguredAcpBackend';
import { probeAcpSessionControlsFromBackend } from './probeAcpCatalogs';
import { resolvePreflightSessionControlsProbeAdapter } from './resolvePreflightSessionControlsProbeAdapter';
import { runPreflightSessionControlsProbe } from './runPreflightSessionControlsProbe';
import { withPreflightSessionControlsProbeEnvironment } from './preflightSessionControlsProbeEnvironment';
import { isDynamicModelProbeEnabled } from '@/providers/probe/nativeCatalogCredential';
import { SpawnFailureError, type SpawnFailure } from '@/processes/spawnFailure/classifySpawnFailure';
import { SpawnFailureV1Schema } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import { NonBlankOpaqueIdentifierSchema } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { projectSessionRuntimeFailureCause, readSessionRuntimeFailureCause, SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { z } from 'zod/mini';

type ProbedAgentModelOptionValue = ProbedCatalogOptionValue;

type ProbedAgentModelOption = ProbedCatalogOption;

export type ProbedAgentModel = Readonly<AgentProbeModel>;

export type ProbedAgentModelsResult = Readonly<AgentModelsProbeObservation & {
  agentId: CatalogAgentLookupId;
  source: 'dynamic' | 'static' | 'unavailable';
}>;

/**
 * Carries a typed preflight preparation refusal or confidence response past
 * `probeAgentModels`'s last-good fallback so preparation refusals never
 * degrade into stale cached models.
 */
export class PreflightPreparationResponseError extends Error {
  constructor(public readonly response: CapabilitiesInvokeResponse) {
    super('preflight_preparation_response');
    this.name = 'PreflightPreparationResponseError';
  }
}

export type PreparedColdModelsProbe = Readonly<{
  env: NodeJS.ProcessEnv;
  materializedEnv: Readonly<Record<string, string>>;
  modelContextWindows?: Readonly<Record<string, number>>;
  acquireEnvironment: PreflightSessionControlsProbeParams['acquireEnvironment'];
  commandArgsSuffix?: readonly string[];
}>;

type SharedProbeCleanupHandle = {
  readonly signal: AbortSignal;
  readonly settle: () => Promise<void>;
};

const sharedProbeCleanups = new Map<string, SharedProbeCleanupHandle>();

function readPluginReloadGeneration(): number {
  try {
    return pluginReloadController.getState().generation;
  } catch {
    return 0;
  }
}

const DEFAULT_PROBE_MODELS_TIMEOUT_MS = 15_000;
const PROBE_MODELS_SUCCESS_TTL_MS = 24 * 60 * 60_000;
const PROBE_MODELS_FAILURE_TTL_MS = 60_000;
const agentModelsProbeCache = new AsyncTtlCache<ProbedAgentModelsResult>({
  successTtlMs: PROBE_MODELS_SUCCESS_TTL_MS,
  errorTtlMs: PROBE_MODELS_FAILURE_TTL_MS,
});

const ProbeModelsObservationSchema = lazyZodSchema(() => z.object({
  availableModels: z.array(z.unknown()),
  configuredDefaultModel: AgentModelsProbeObservationSchema.shape.configuredDefaultModel,
  observedAt: z.optional(z.number().check(z.nonnegative())),
  refreshError: z.optional(z.boolean()),
  refreshErrorMessage: z.optional(z.string()),
  failureCause: z.optional(SessionRuntimeFailureCauseV1Schema),
  spawnFailure: z.optional(SpawnFailureV1Schema),
  source: z.optional(z.enum(['dynamic', 'static', 'unavailable'])),
  // A native inventory was read, but some eligibility could not be established.
  // Consume this raw producer fact here; it is not a published observation field.
  catalogObserved: z.optional(z.literal(true)),
}));
const ProbeDescriptionSchema = lazyZodSchema(() => z.string());
const ProbeDynamicModelInputSchema = lazyZodSchema(() => z.object({
  id: z.optional(NonBlankOpaqueIdentifierSchema),
  modelId: z.optional(NonBlankOpaqueIdentifierSchema),
  name: NonBlankOpaqueIdentifierSchema,
  description: z.optional(ProbeDescriptionSchema),
  searchRank: AgentModelSearchRankSchema,
  contextWindowTokens: z.optional(z.number().check(z.int(), z.positive(), z.maximum(100_000_000))),
  extendedContextModelId: z.optional(NonBlankOpaqueIdentifierSchema),
  modelOptions: z.optional(z.array(z.unknown())),
  preflightOnly: z.optional(z.literal(true)),
  capabilities: ProviderModelDescriptorV1Schema.shape.capabilities,
  costTier: ProviderModelDescriptorV1Schema.shape.costTier,
  upstreamRef: ProviderModelDescriptorV1Schema.shape.upstreamRef,
}));

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function resetAgentModelsProbeCacheForTests(): void {
  agentModelsProbeCache.clear();
}

/**
 * The bundled model facts an Agent contributes, or `null` when it contributes
 * none. An externally contributed Agent has no bundled model table, so it has
 * no static fallback rather than another Agent's models.
 */
function resolveAgentModelConfigForLookupId(agentId: CatalogAgentLookupId) {
  return getAgentModelConfig(agentId)
    ?? (legacyCustomAcpCompat.isLegacyCustomAcpAgentId(agentId)
      ? legacyCustomAcpCompat.getLegacyCustomAcpAgentModelConfig()
      : null);
}

function buildDefaultModelPlaceholder(): ProbedAgentModel {
  // This selects the native default without claiming a concrete model identity.
  // The native projection applies its Agent's declared JSON contract; configured
  // ACP defaults keep their separately negotiated evidence below.
  return { id: 'default', name: 'Default' };
}

function buildStatic(
  agentId: CatalogAgentLookupId,
  cfg: NonNullable<ReturnType<typeof resolveAgentModelConfigForLookupId>>,
): ProbedAgentModelsResult {
  const supportsFreeform = cfg.supportsSelection === true && cfg.supportsFreeform === true;
  const seen = new Set<string>();
  const staticModels: ProbedAgentModel[] = cfg.supportsSelection === true
    ? getAgentStaticModels(agentId, { catalogOnly: true })
      .map((model) => ({
        id: model.id,
        name: model.name,
        ...(typeof model.description === 'string' ? { description: model.description } : {}),
        ...(typeof model.contextWindowTokens === 'number' ? { contextWindowTokens: model.contextWindowTokens } : {}),
        ...(typeof model.extendedContextModelId === 'string'
          ? { extendedContextModelId: model.extendedContextModelId }
          : {}),
        ...(Array.isArray(model.modelOptions) && model.modelOptions.length > 0 ? { modelOptions: model.modelOptions } : {}),
        ...(model.capabilities ? { capabilities: model.capabilities } : {}),
        ...(model.costTier ? { costTier: model.costTier } : {}),
        ...(model.upstreamRef ? { upstreamRef: model.upstreamRef } : {}),
      })) : [];
  const availableModels = [
    staticModels.find(model => model.id === 'default') ?? buildDefaultModelPlaceholder(),
    ...staticModels.filter(model => model.id !== 'default'),
  ].filter((model) => {
    const id = typeof model.id === 'string' ? model.id.trim() : '';
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return {
    agentId,
    availableModels,
    supportsFreeform,
    source: 'static',
  };
}

function buildUnavailable(agentId: CatalogAgentLookupId): ProbedAgentModelsResult {
  const config = resolveAgentModelConfigForLookupId(agentId);
  return {
    agentId,
    availableModels: [],
    // Discovery availability and the Agent's explicit-selection capability are
    // separate facts. Keep the declared recovery path when a catalog fails.
    supportsFreeform: config?.supportsSelection === true && config.supportsFreeform === true,
    source: 'unavailable',
  };
}

export function resolveStaticFallback(agentId: CatalogAgentLookupId): ProbedAgentModelsResult {
  const cfg = resolveAgentModelConfigForLookupId(agentId);
  return cfg ? buildStatic(agentId, cfg) : buildUnavailable(agentId);
}

function resolveDynamicProbeFailureFallback(agentId: CatalogAgentLookupId): ProbedAgentModelsResult {
  const cfg = resolveAgentModelConfigForLookupId(agentId);
  if (!cfg || getAgentStaticModels(agentId, { catalogOnly: true }).length === 0) {
    return buildUnavailable(agentId);
  }
  return buildStatic(agentId, cfg);
}

function normalizeProbeModel(modelRaw: unknown): ProbedAgentModel | null {
  const parsed = ProbeDynamicModelInputSchema.safeParse(modelRaw);
  if (!parsed.success) return null;

  const id = parsed.data.id ?? parsed.data.modelId;
  if (!id) return null;

  const normalizedOptions = parsed.data.modelOptions
    ?.map((option) => normalizeProbedCatalogOption(option))
    .filter((option): option is NonNullable<typeof option> => option !== null);

  return {
    id,
    name: parsed.data.name,
    ...(parsed.data.description ? { description: parsed.data.description } : {}),
    ...(parsed.data.searchRank === undefined ? {} : { searchRank: parsed.data.searchRank }),
    ...(parsed.data.contextWindowTokens === undefined
      ? {}
      : { contextWindowTokens: parsed.data.contextWindowTokens }),
    ...(parsed.data.extendedContextModelId === undefined
      ? {}
      : { extendedContextModelId: parsed.data.extendedContextModelId }),
    ...(normalizedOptions && normalizedOptions.length > 0 ? { modelOptions: normalizedOptions } : {}),
    ...(parsed.data.preflightOnly ? { preflightOnly: true } : {}),
    ...(parsed.data.capabilities ? { capabilities: parsed.data.capabilities } : {}),
    ...(parsed.data.costTier ? { costTier: parsed.data.costTier } : {}),
    ...(parsed.data.upstreamRef ? { upstreamRef: parsed.data.upstreamRef } : {}),
  };
}

function normalizeDynamicModels(modelsRaw: unknown): ProbedAgentModel[] | null {
  if (!Array.isArray(modelsRaw)) return null;
  const parsed = modelsRaw
    .map((model) => normalizeProbeModel(model))
    .filter((model): model is ProbedAgentModel => model !== null);

  if (parsed.length === 0) return null;

  const withDefault: ProbedAgentModel[] = [
    parsed.find((model) => model.id === 'default') ?? buildDefaultModelPlaceholder(),
    ...parsed.filter((m) => m.id !== 'default'),
  ];

  const seen = new Set<string>();
  return withDefault.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

function normalizePreflightDynamicModels(modelsRaw: unknown): ProbedAgentModel[] | null {
  if (typeof modelsRaw === 'string') {
    const parsed = parseCliModelsOutput(modelsRaw);
    return parsed.length > 0 ? normalizeDynamicModels(parsed) : null;
  }
  const models = normalizeDynamicModels(modelsRaw);
  if (models) return models;
  return Array.isArray(modelsRaw) && modelsRaw.length === 0 ? [] : null;
}

function isSimpleCliModelIdLine(line: string): boolean {
  return !line.startsWith('-') && !line.endsWith(':') && /^[a-z0-9._/:+-]+$/i.test(line);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readJsonObjectBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
): Readonly<{ value: unknown; endIndex: number }> | null {
  const firstLine = lines[startIndex];
  if (!firstLine?.startsWith('{')) return null;

  let raw = '';
  for (let index = startIndex; index < lines.length; index += 1) {
    raw = raw.length > 0 ? `${raw}\n${lines[index]}` : lines[index] ?? '';
    try {
      return { value: JSON.parse(raw) as unknown, endIndex: index };
    } catch {
      // Keep accumulating until the pretty-printed JSON object is complete.
    }
  }
  return null;
}

function formatProbeOptionChoiceName(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function normalizeReasoningEffortOption(variantsRaw: unknown): ProbedAgentModelOption | null {
  if (!isRecord(variantsRaw)) return null;

  const options = Object.entries(variantsRaw)
    .map(([variantId, variantRaw]) => {
      const variant = isRecord(variantRaw) ? variantRaw : {};
      const effort = readNonEmptyString(variant.reasoningEffort) ?? readNonEmptyString(variantId);
      if (!effort) return null;
      return {
        value: effort,
        name: formatProbeOptionChoiceName(effort),
      };
    })
    .filter((option): option is Readonly<{ value: string; name: string }> => option !== null);

  if (options.length === 0) return null;

  const medium = options.find((option) => option.value === 'medium')?.value;
  return {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    type: 'enum',
    currentValue: medium ?? options[0]?.value ?? null,
    options,
  };
}

function normalizeVerboseCliModel(modelRaw: unknown, displayedId?: string): ProbedAgentModel | null {
  if (!isRecord(modelRaw)) return null;

  const modelId = readNonEmptyString(modelRaw.id);
  const providerId =
    readNonEmptyString(modelRaw.providerID)
    ?? readNonEmptyString(modelRaw.providerId)
    ?? readNonEmptyString(modelRaw.provider);
  const id = readNonEmptyString(displayedId) ?? (providerId && modelId ? `${providerId}/${modelId}` : modelId);
  if (!id) return null;

  const name = readNonEmptyString(modelRaw.name) ?? id;
  const description = readNonEmptyString(modelRaw.description);
  const reasoningEffortOption = normalizeReasoningEffortOption(modelRaw.variants);
  const capabilities = ProviderModelDescriptorV1Schema.shape.capabilities.safeParse(modelRaw.capabilities);

  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(reasoningEffortOption ? { modelOptions: [reasoningEffortOption] } : {}),
    ...(capabilities.success && capabilities.data ? { capabilities: capabilities.data } : {}),
  };
}

function parseCliModelsOutput(stdout: string): ProbedAgentModel[] {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed: ProbedAgentModel[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const lowerLine = line.toLowerCase();
    if (lowerLine === 'available models:' || lowerLine === 'available models') {
      continue;
    }

    if (isSimpleCliModelIdLine(line)) {
      const jsonBlock = readJsonObjectBlock(lines, index + 1);
      if (jsonBlock) {
        const model = normalizeVerboseCliModel(jsonBlock.value, line);
        if (model) parsed.push(model);
        index = jsonBlock.endIndex;
        continue;
      }
    }

    const jsonBlock = readJsonObjectBlock(lines, index);
    if (jsonBlock) {
      const model = normalizeVerboseCliModel(jsonBlock.value);
      if (model) parsed.push(model);
      index = jsonBlock.endIndex;
      continue;
    }

    const bracket = line.match(/^[-*]?\s*(.*?)\s*\[([^\]]+)\]\s*$/);
    if (bracket) {
      const name = String(bracket[1] ?? '').trim();
      const id = String(bracket[2] ?? '').trim();
      if (id && name) {
        parsed.push({ id, name });
      }
      continue;
    }

    if (isSimpleCliModelIdLine(line)) {
      parsed.push({ id: line, name: line });
    }
  }

  return parsed;
}

export function normalizeAcpModelsSnapshot(modelsRaw: unknown, configOptionsRaw: unknown, modelConfigOptionId?: string): ProbedAgentModel[] | null {
  let models = normalizeDynamicModels(modelsRaw);
  if (!models) {
    const configModels = readSessionModelStateFromConfigOptions({ configOptions: configOptionsRaw }, modelConfigOptionId)?.availableModels;
    models = normalizeDynamicModels(configModels)
      ?? (Array.isArray(modelsRaw) && modelsRaw.length === 0 || configModels?.length === 0 ? [] : null);
  }
  return models?.map(model => model.id === 'default' && model.capabilities?.structuredOutput === undefined
    ? { ...model, capabilities: { ...model.capabilities, structuredOutput: 'unknown' as const } }
    : model) ?? null;
}

export async function probeModelsFromAcpBackend(params: {
  backend: AcpProbeBackend;
  timeoutMs: number;
  configOptionOverrides?: Readonly<Record<string, ProbedCatalogOptionValue>>;
}): Promise<ReadonlyArray<ProbedAgentModel> | null> {
  const controls = await probeAcpSessionControlsFromBackend(params);

  // The backend already resolved its declared selector. Reinterpreting raw config
  // here would turn its refused/missing declared selector into an inferred one.
  return normalizeAcpModelsSnapshot(
    controls.models,
    null,
  );
}

function projectModelProbeRefreshFailure(
  observation: ProbedAgentModelsResult,
  failure: Pick<ProbedAgentModelsResult, 'refreshErrorMessage' | 'failureCause' | 'spawnFailure'>,
): ProbedAgentModelsResult {
  const { spawnFailure: _spawnFailure, refreshErrorMessage: _message, failureCause: _cause, ...models } = observation;
  return { ...models, refreshError: true, cacheable: false,
    ...(failure.refreshErrorMessage === undefined ? {} : { refreshErrorMessage: failure.refreshErrorMessage }),
    ...(failure.failureCause ? { failureCause: failure.failureCause } : {}),
    ...(failure.spawnFailure ? { spawnFailure: failure.spawnFailure } : {}) };
}

async function probeAgentModels(params: {
  bypassCache?: boolean;
  includeConfiguredDefaultModel?: boolean;
  /** Admission reads the existing observation without starting native work. */
  currentOnly?: boolean;
  agentId: CatalogAgentLookupId;
  catalogEntry?: AgentCatalogEntry | null;
  registrySnapshot?: ResolvedContributionRegistry;
  runtimeCacheKey?: string;
  signal?: AbortSignal;
  deadlineSignal?: AbortSignal;
  cleanupScope?: PreflightCatalogCleanupScope;
  backendTarget?: BackendTargetRefV1;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  runtimeKindOverride?: string;
  homeServerIds?: PreflightSessionControlsProbeParams['homeServerIds'];
  cwd: string;
  timeoutMs?: number;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  acpCatalogSnapshot?: AcpCatalogSnapshotV1;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  secretSources?: Parameters<typeof probeConfiguredAcpBackend>[0]['secretSources'];
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  withholdAccount?: boolean;
  credentials?: StoredCredentials | null;
  env?: NodeJS.ProcessEnv;
  materializedEnv?: Readonly<Record<string, string>>;
  modelContextWindows?: PreparedColdModelsProbe['modelContextWindows'];
  acquireEnvironment?: PreflightSessionControlsProbeParams['acquireEnvironment'];
  commandArgsSuffix?: readonly string[];
  modelId?: string;
  connectedServiceSelectionCacheKey?: string | null;
  profileCacheKey?: string | null;
  configOptionOverrides?: Readonly<Record<string, ProbedCatalogOptionValue>>;
  expectedRuntimeOccurrenceId?: string;
  isCacheWriteCurrent?: () => boolean;
  prepareColdProbe?: (context: Readonly<{
    signal: AbortSignal;
    deadlineSignal: AbortSignal;
    cleanupScope: PreflightCatalogCleanupScope;
    isRegistryCurrent: () => boolean;
  }>) => Promise<PreparedColdModelsProbe>;
}): Promise<ProbedAgentModelsResult> {
  const env = params.env ?? sessionProcessEnvironment();
  const cwd = typeof params.cwd === 'string' && params.cwd.trim().length > 0 ? params.cwd.trim() : sessionWorkingDirectory();
  const modelConfig = resolveAgentModelConfigForLookupId(params.agentId);
  const configuredAcp = params.backendTarget?.kind === 'configuredAcpBackend';
  if (!configuredAcp && !isDynamicModelProbeEnabled({
    modelConfig,
    accountSettings: params.accountSettings ?? null,
    environment: env,
  })) {
    return { ...resolveStaticFallback(params.agentId), refreshError: false };
  }
  const nowMs = Date.now();
  const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : DEFAULT_PROBE_MODELS_TIMEOUT_MS;
  const deadlineAtMs = nowMs + timeoutMs;
  const probeVariant = await resolveAgentProbeVariant({
    agentId: params.agentId,
    catalogEntry: params.catalogEntry,
    runtimeCacheKey: params.runtimeCacheKey,
    runtimeDescriptorV1: params.runtimeDescriptorV1,
    runtimeKindOverride: params.runtimeKindOverride,
    homeServerIds: params.homeServerIds,
    configOptionOverrides: params.configOptionOverrides,
    probeKind: 'models',
    backendTarget: params.backendTarget,
    accountSettings: params.accountSettings,
    acpCatalogSnapshot: params.acpCatalogSnapshot,
    pluginSettings: params.pluginSettings,
    env,
  });
  const cacheKey = buildAgentProbeCacheKey({
    agentId: params.agentId,
    cwd,
    backendTarget: params.backendTarget,
    variant: probeVariant,
    connectedServiceSelection: params.connectedServiceSelectionCacheKey,
    profile: params.profileCacheKey,
    modelId: params.modelId,
    configOptionOverrides: params.configOptionOverrides,
  });

  const configuredDefaultModelAdapter = params.includeConfiguredDefaultModel && !params.currentOnly
    ? await resolvePreflightSessionControlsProbeAdapter(params.agentId, params.catalogEntry) : null;
  const includeConfiguredDefaultModel = configuredDefaultModelAdapter?.observesConfiguredDefaultModel === true;
  const needsNativeRead = params.bypassCache || includeConfiguredDefaultModel;
  const cached = agentModelsProbeCache.get(cacheKey);
  if (!needsNativeRead && cached?.kind === 'success' && agentModelsProbeCache.isFresh(cached, nowMs)) return cached.value;
  if (params.currentOnly) return cached?.kind === 'success'
    ? { ...cached.value, refreshError: true, cacheable: false }
    : buildUnavailable(params.agentId);

  // The catalog can share storage, but an opt-in observation needs a different native read.
  const inFlightKey = includeConfiguredDefaultModel ? `configured-default:${cacheKey}` : cacheKey;
  const buildFailureFallback = () => configuredAcp
    ? buildUnavailable(params.agentId)
    : resolveDynamicProbeFailureFallback(params.agentId);
  const runCoreProbe = async (runtimeContext: Readonly<{
    signal?: AbortSignal;
    deadlineSignal?: AbortSignal;
    cleanupScope?: PreflightCatalogCleanupScope;
    canWriteCache: () => boolean;
    isRetired: () => boolean;
    isRegistryCurrent?: () => boolean;
    prepareColdProbe?: typeof params.prepareColdProbe;
  }>): Promise<ProbedAgentModelsResult> => {
    const cached2 = agentModelsProbeCache.get(cacheKey);
    const nowMs2 = Date.now();
    if (!needsNativeRead && cached2?.kind === 'success' && agentModelsProbeCache.isFresh(cached2, nowMs2)) return cached2.value;

    const fallback = buildFailureFallback();
    const lastGood = cached2?.kind === 'success' && cached2.value.source !== 'unavailable' ? cached2.value : null;
    let spawnFailure: SpawnFailure | undefined;
    let failureCause: ProbedAgentModelsResult['failureCause'];
    let refreshErrorMessage: string | undefined;
    const observeFailure = (error: unknown) => {
      if (error instanceof SpawnFailureError) spawnFailure = error.spawnFailure;
      failureCause = projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.models');
      if (error instanceof Error && readJsonRpcApplicationRejection(error)?.method === 'session/new') {
        refreshErrorMessage = readNativeInternalErrorReason(error)
          ?? (error.message === 'Internal error' ? undefined : projectNativeStartupFailureMessage(error.message));
      }
      if (failureCause?.actionCause?.errorCode === 'plugin_exec_system_tool_unavailable' && failureCause.providerErrorMessage) {
        logger.warnLocalFile('[agent-preflight] Model list launch refused', { reason: failureCause.providerErrorMessage });
      }
      return null;
    };
    const failedResult = (cold: ProbedAgentModelsResult, ttlMs = PROBE_MODELS_FAILURE_TTL_MS, catalogObserved = false): ProbedAgentModelsResult => {
      // A successful setter can replace this scope's catalog before a later
      // setter fails. Its actual accepted observation outranks the older cache;
      // an ordinary failed refresh still retains the last good observation.
      // A native inventory refusal also replaces rows from an older auth route.
      const acceptedScopeObservation = params.configOptionOverrides
        && Object.keys(params.configOptionOverrides).length > 0 && cold.source === 'dynamic' && cold.observedAt !== undefined;
      const result = projectModelProbeRefreshFailure(catalogObserved || acceptedScopeObservation ? cold : lastGood ?? cold, {
        refreshErrorMessage: cold.refreshErrorMessage ?? refreshErrorMessage,
        failureCause: cold.failureCause ?? failureCause,
        spawnFailure,
      });
      if (runtimeContext.canWriteCache()) {
        agentModelsProbeCache.setSuccess(cacheKey, result, { nowMs: Date.now(), ttlMs });
      }
      return result;
    };

    let preparedCold: PreparedColdModelsProbe | null = null;
    if (runtimeContext.prepareColdProbe) {
      runtimeContext.signal?.throwIfAborted();
      try {
        preparedCold = await runtimeContext.prepareColdProbe({
          signal: runtimeContext.signal!,
          deadlineSignal: runtimeContext.deadlineSignal!,
          cleanupScope: runtimeContext.cleanupScope!,
          isRegistryCurrent: runtimeContext.isRegistryCurrent!,
        });
      } catch (error) {
        if (
          !(error instanceof PreflightPreparationResponseError)
          && !runtimeContext.isRetired()
          && (error instanceof AgentPreflightDeadlineError || isAgentPreflightDeadlineAbort(runtimeContext.deadlineSignal))
        ) {
          observeFailure(error);
          return failedResult(fallback);
        }
        throw error;
      }
      runtimeContext.signal?.throwIfAborted();
    }
    const effectiveEnv = preparedCold?.env ?? env;
    const effectiveMaterializedEnv = preparedCold?.materializedEnv ?? params.materializedEnv;
    const effectiveAcquireEnvironment = preparedCold?.acquireEnvironment ?? params.acquireEnvironment;
    const effectiveCommandArgsSuffix = preparedCold?.commandArgsSuffix ?? params.commandArgsSuffix;
    const modelContextWindows = preparedCold?.modelContextWindows ?? params.modelContextWindows;

    const configuredAcpSignal = runtimeContext.signal && runtimeContext.deadlineSignal
      ? AbortSignal.any([runtimeContext.signal, runtimeContext.deadlineSignal])
      : runtimeContext.signal ?? runtimeContext.deadlineSignal;

    try {
      const configuredAcpProbe = await probeConfiguredAcpBackend({
        agentId: params.agentId,
        backendTarget: params.backendTarget,
        cwd,
        accountSettings: params.accountSettings,
        credentials: params.credentials,
        acpCatalogSnapshot: params.acpCatalogSnapshot,
        savedSecretOperationContext: params.savedSecretOperationContext,
        machineAdmission: params.machineAdmission,
        secretSources: params.secretSources,
        processEnv: effectiveEnv, acquireEnvironment: effectiveAcquireEnvironment,
        signal: configuredAcpSignal,
        cleanupScope: runtimeContext.cleanupScope,
        onBackend: async (backend) => {
          const controls = await probeAcpSessionControlsFromBackend({ backend, timeoutMs, signal: configuredAcpSignal,
            configOptionOverrides: params.configOptionOverrides });
          return { models: normalizeAcpModelsSnapshot(controls.models, null), refreshError: controls.refreshError,
            refreshErrorMessage: controls.refreshErrorMessage, failureCause: controls.failureCause, observedAt: controls.observedAt };
        },
      });
      if (configuredAcpProbe.kind === 'present') {
        const { models, refreshError, refreshErrorMessage, failureCause, observedAt } = configuredAcpProbe.result;
        if (models) {
          const res: ProbedAgentModelsResult = { ...fallback, availableModels: models, source: 'dynamic',
            ...(observedAt === undefined ? refreshError ? {} : { observedAt: Date.now() } : { observedAt }) };
          if (refreshError) return failedResult({ ...res, ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
            ...(failureCause ? { failureCause } : {}) });
          if (runtimeContext.canWriteCache()) {
            agentModelsProbeCache.setSuccess(cacheKey, res, { nowMs: nowMs2, ttlMs: PROBE_MODELS_SUCCESS_TTL_MS });
          }
          return res;
        }
        if (refreshError || failureCause) {
          return failedResult({ ...fallback, ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
            ...(failureCause ? { failureCause } : {}) });
        }
        // A successful ACP Session may omit its model catalog.
        if (runtimeContext.canWriteCache()) {
          agentModelsProbeCache.setSuccess(cacheKey, fallback, { nowMs: nowMs2, ttlMs: PROBE_MODELS_SUCCESS_TTL_MS });
        }
        return fallback;
      }

      const preflightModelsAdapter = configuredDefaultModelAdapter
        ?? await resolvePreflightSessionControlsProbeAdapter(params.agentId, params.catalogEntry);
      const probeModelsRaw = preflightModelsAdapter?.probeModelsRaw;
      if (probeModelsRaw) {
        let catalogObserved = false;
        let configuredDefaultModel: ProbedAgentModelsResult['configuredDefaultModel'];
        let provenance: Partial<Pick<ProbedAgentModelsResult, 'observedAt' | 'refreshError' | 'refreshErrorMessage' | 'failureCause' | 'source' | 'spawnFailure'>> = {};
        const probePreflightModelsOnce = async (): Promise<ProbedAgentModel[] | null> => {
          provenance = {};
          catalogObserved = false;
          configuredDefaultModel = undefined;
          const modelsRaw = await withPreflightSessionControlsProbeEnvironment({
            modelConfig,
            registrySnapshot: params.registrySnapshot ?? readCurrentContributionRegistry(),
            catalogEntry: params.catalogEntry,
            agentId: params.agentId,
            processEnv: effectiveEnv,
            materializedEnv: effectiveMaterializedEnv, acquireEnvironment: effectiveAcquireEnvironment,
          }, async ({ env, acquireEnvironment }) => await probeModelsRaw({
            backendTarget: params.backendTarget,
            ...(runtimeContext.signal ? { signal: runtimeContext.signal } : {}),
            ...(runtimeContext.deadlineSignal ? { deadlineSignal: runtimeContext.deadlineSignal } : {}),
            ...(runtimeContext.cleanupScope ? { cleanupScope: runtimeContext.cleanupScope } : {}),
            runtimeDescriptorV1: params.runtimeDescriptorV1,
            runtimeKindOverride: params.runtimeKindOverride,
            homeServerIds: params.homeServerIds,
            probeKind: 'models',
            withholdAccount: params.withholdAccount,
            bypassCache: params.bypassCache,
            includeConfiguredDefaultModel,
            cwd,
            timeoutMs,
            accountSettings: params.accountSettings ?? null,
            pluginSettings: params.pluginSettings,
            configOptionOverrides: params.configOptionOverrides,
            commandArgsSuffix: effectiveCommandArgsSuffix,
            env,
            acquireEnvironment,
          })).catch((error: unknown) => {
            if (error instanceof PreflightPreparationResponseError) throw error;
            if (runtimeContext.isRetired()) throw error;
            return observeFailure(error);
          });
          const declaredCause = readSessionRuntimeFailureCause(modelsRaw, 'client_start');
          const envelope = ProbeModelsObservationSchema.safeParse(declaredCause
            ? Object.assign({}, modelsRaw, { failureCause: declaredCause }) : modelsRaw);
          if (envelope.success) {
            catalogObserved = envelope.data.catalogObserved === true;
            configuredDefaultModel = envelope.data.configuredDefaultModel;
            spawnFailure = envelope.data.spawnFailure;
            failureCause = envelope.data.failureCause;
            provenance = {
              ...(envelope.data.observedAt !== undefined ? { observedAt: envelope.data.observedAt } : {}),
              ...(envelope.data.refreshError !== undefined ? { refreshError: envelope.data.refreshError } : {}),
              ...(envelope.data.refreshErrorMessage === undefined ? {} : { refreshErrorMessage: envelope.data.refreshErrorMessage }),
              ...(envelope.data.failureCause ? { failureCause: envelope.data.failureCause } : {}),
              ...(envelope.data.spawnFailure ? { spawnFailure: envelope.data.spawnFailure } : {}),
              ...(envelope.data.source ? { source: envelope.data.source } : {}),
            };
            return normalizePreflightDynamicModels(envelope.data.availableModels);
          }
          return normalizePreflightDynamicModels(modelsRaw);
        };

        const probeResult = await runPreflightSessionControlsProbe({
          adapter: preflightModelsAdapter,
          probeOnce: probePreflightModelsOnce,
        });
        if (runtimeContext.isRetired()) {
          runtimeContext.signal?.throwIfAborted();
        }
        if (probeResult.kind === 'success') {
          const models = modelContextWindows ? probeResult.value.map(model => {
            const contextWindowTokens = Object.hasOwn(modelContextWindows, model.id) ? modelContextWindows[model.id] : undefined;
            return model.contextWindowTokens === undefined && contextWindowTokens !== undefined
              ? { ...model, contextWindowTokens } : model;
          }) : probeResult.value;
          if (provenance.refreshError || provenance.spawnFailure) {
            return failedResult({ ...fallback, availableModels: models, source: 'dynamic', ...provenance }, PROBE_MODELS_FAILURE_TTL_MS, catalogObserved);
          }
          const res: ProbedAgentModelsResult = {
            ...fallback, availableModels: models, source: 'dynamic',
            // A static list came from the Agent all the same; only the account behind it is unchecked.
            ...(provenance.source !== 'static' ? { observedAt: Date.now() } : { refreshError: false }),
            ...provenance,
          };
          if (runtimeContext.canWriteCache()) {
            agentModelsProbeCache.setSuccess(cacheKey, res, {
              nowMs: nowMs2, ttlMs: PROBE_MODELS_SUCCESS_TTL_MS,
            });
          }
          return includeConfiguredDefaultModel && res.source === 'dynamic' && configuredDefaultModel?.cwd === cwd
            ? { ...res, configuredDefaultModel } : res;
        }
        const res = buildUnavailable(params.agentId);
        return failedResult(res, preflightModelsAdapter.failureCacheStrategy === 'retry' ? 0 : PROBE_MODELS_FAILURE_TTL_MS);
      }

      // A declared model probe owns its selected tool and reports its own launch failures.
      if (!configuredAcp && modelConfig) {
        try {
          if (!resolveAgentCliLaunchSpec(params.agentId, { processEnv: effectiveEnv })) {
            return failedResult({
              ...buildUnavailable(params.agentId),
              failureCause: { phase: 'client_start', failureReason: 'unknown', code: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING },
            });
          }
        } catch (error) {
          observeFailure(error);
          return failedResult(buildUnavailable(params.agentId));
        }
      }

      // No contributed discovery hook is an unsupported catalog, not a failed read.
      return { ...fallback, refreshError: false };
    } catch (error) {
      if (error instanceof AcpCatalogUnavailableError || error instanceof PreflightPreparationResponseError) {
        throw error;
      }
      if (runtimeContext.isRetired()) throw error;
      observeFailure(error);
      if (configuredAcp && !lastGood?.availableModels.length) {
        const cause = readSessionRuntimeFailureCause(error, 'client_start');
        // The Agent's own redacted sentence says more than the general cause.
        const providerErrorMessage = readNativeInternalErrorReason(error);
        if (providerErrorMessage) {
          return failedResult({ ...fallback, failureCause: {
            phase: 'client_start',
            failureReason: 'unknown',
            code: 'agent_startup_rpc_rejected',
            ...cause,
            providerErrorMessage,
          } });
        }
      }
      return failedResult(fallback);
    }
  };

  if (!params.prepareColdProbe) {
    // Preserve existing eager path's cancellation and cleanup semantics when
    // resources are owned by the caller rather than the shared operation.
    return agentModelsProbeCache.runDedupe(inFlightKey, async () => runCoreProbe({
      signal: params.signal,
      deadlineSignal: params.deadlineSignal,
      cleanupScope: params.cleanupScope,
      canWriteCache: () => params.isCacheWriteCurrent?.() !== false,
      isRetired: () => false,
    }));
  }

  let observedHandle: SharedProbeCleanupHandle | undefined;
  let releaseCallerCleanup: (() => void) | undefined;
  try {
    const resultPromise = agentModelsProbeCache.runDedupe(inFlightKey, async (dedupeContext) => {
      // The shared run owns its own registry lease, currentness, cleanup scope,
      // and deadline controller so Caller 1 cancelling never retires Caller 2.
      const sharedLease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
      const initialReloadGeneration = readPluginReloadGeneration();
      const sharedPluginId = sharedLease?.registry.contributes.agentDefinitionsById.get(params.agentId)?.identity?.pluginId;
      const sharedOccurrenceId = sharedPluginId
        ? sharedLease?.registry.readPluginOccurrenceId?.(sharedPluginId) ?? undefined
        : undefined;
      const isSharedRegistryCurrent = (): boolean => {
        if (dedupeContext.signal.aborted) return false;
        if (sharedLease) {
          if (!pluginReloadController.isRuntimeRegistryCurrent(sharedLease.registry)) return false;
          if (params.expectedRuntimeOccurrenceId !== undefined
            && sharedOccurrenceId !== undefined
            && sharedOccurrenceId !== params.expectedRuntimeOccurrenceId) {
            return false;
          }
          return true;
        }
        return readPluginReloadGeneration() === initialReloadGeneration;
      };
      const sharedCleanupScope = createPreflightCatalogCleanupScope();
      const sharedDeadline = new AbortController();
      // Only the RPC that starts the work sets its deadline. Its call can
      // return on cancellation while the shared probe still has observers.
      const expire = () => sharedDeadline.abort(new AgentPreflightDeadlineError());
      const remainingMs = deadlineAtMs - Date.now();
      if (params.deadlineSignal?.aborted || remainingMs <= 0) expire();
      const deadlineTimer = sharedDeadline.signal.aborted ? undefined : setTimeout(expire, remainingMs);
      const handle: SharedProbeCleanupHandle = {
        signal: dedupeContext.signal,
        settle: () => sharedCleanupScope.dispose(),
      };
      sharedProbeCleanups.set(inFlightKey, handle);
      const onSharedAbort = () => { void handle.settle(); };
      dedupeContext.signal.addEventListener('abort', onSharedAbort, { once: true });
      try {
        if (!isSharedRegistryCurrent()) throw new ProviderProbeCancelledError();
        return await runCoreProbe({
          signal: dedupeContext.signal,
          deadlineSignal: sharedDeadline.signal,
          cleanupScope: sharedCleanupScope,
          canWriteCache: () => dedupeContext.isCurrent()
            && !dedupeContext.signal.aborted
            && isSharedRegistryCurrent(),
          isRetired: () => !dedupeContext.isCurrent() || dedupeContext.signal.aborted,
          isRegistryCurrent: isSharedRegistryCurrent,
          prepareColdProbe: params.prepareColdProbe,
        });
      } finally {
        clearTimeout(deadlineTimer);
        dedupeContext.signal.removeEventListener('abort', onSharedAbort);
        await handle.settle();
        // Cleanup can start when the last observer leaves. Release the registry
        // only after the callback (including late launch disposal) has settled.
        try {
          await sharedLease?.release();
        } catch (cleanupError) {
          logger.warnLocalFile('[agent-preflight] Shared model probe registry release failed', {
            agentId: params.agentId,
            error: cleanupError,
          });
        }
        if (sharedProbeCleanups.get(inFlightKey) === handle) {
          sharedProbeCleanups.delete(inFlightKey);
        }
      }
    }, { signal: params.signal, joinSignal: params.deadlineSignal });

    observedHandle = sharedProbeCleanups.get(inFlightKey);
    if (params.cleanupScope && observedHandle) {
      void resultPromise.catch(() => undefined);
      const handleForCallerCleanup = observedHandle;
      releaseCallerCleanup = await params.cleanupScope.retain(async () => {
        if (handleForCallerCleanup.signal.aborted) {
          await handleForCallerCleanup.settle();
        }
      });
    }
    return await resultPromise;
  } catch (error) {
    if (observedHandle?.signal.aborted) {
      // All observers have left (or cache retired): settle shared cleanup before
      // the last caller rejects so cleanup never outlives the last caller.
      await observedHandle.settle();
    }
    if (error === params.deadlineSignal?.reason && isAgentPreflightDeadlineAbort(params.deadlineSignal)) {
      const lastGood = cached?.kind === 'success' && cached.value.source !== 'unavailable' ? cached.value : null;
      return projectModelProbeRefreshFailure(lastGood ?? buildFailureFallback(), {
        failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'capabilities.preflight.models'),
      });
    }
    throw error;
  } finally {
    releaseCallerCleanup?.();
  }
}

export async function probeAgentModelsBestEffort(
  params: Parameters<typeof probeAgentModels>[0],
): Promise<ProbedAgentModelsResult> {
  const observation = await probeAgentModels(params);
  const detail = observation.refreshErrorMessage?.trim();
  const result = detail
    ? { ...observation, refreshErrorMessage: projectPluginFailureMessage(detail) }
    : observation;
  // Configured ACP targets have their own negotiated model evidence. They never
  // inherit the native Agent's prompted-JSON publication contract.
  if (params.backendTarget?.kind === 'configuredAcpBackend' || result.source === 'unavailable') return result;
  const formats = readAgentStructuredOutputCapabilities(
    (params.registrySnapshot ?? readAgentCatalogSnapshot()).agentDefinitionsById.get(params.agentId)?.richDefinition?.definition,
  )?.formats;
  return {
    ...result,
    availableModels: projectNativeModelStructuredOutputCapabilities(result.availableModels, formats),
  };
}
