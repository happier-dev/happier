import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { PreflightSessionControlsProbeParams } from './preflightSessionControlsProbeAdapterTypes';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';
import type { AgentProbeMode, AgentSessionModesProbeObservation } from '@happier-dev/protocol/capabilities';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { AcpCatalogUnavailableError } from '@/agent/acp/catalog/configured/resolveBackend';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { AcpProbeBackend } from '@/agent/acp/runtime/acpRuntimeBackendContract';
import type { CatalogAgentLookupId } from '@/agent/catalog/ids';
import { getAgentSessionModesKind } from '@happier-dev/agents/sessionModes';
import { isLegacyCustomAcpAgentId } from '@happier-dev/agents/compat/customAcp';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import type { BackendTargetRefV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { buildAgentProbeCacheKey } from './buildAgentProbeCacheKey';
import type { PreflightCatalogCleanupScope } from './preflightCatalogCleanupScope';
import { resolveAgentProbeVariant } from './resolveAgentProbeVariant';
import { probeConfiguredAcpBackend } from './probeConfiguredAcpBackend';
import { startAcpProbeSession } from './startAcpProbeSession';
import { resolveProviderOwnedPreflightControlsProbeDecision } from './providerOwnedPreflightControlsProbePolicy';
import { resolvePreflightSessionControlsProbeAdapter } from './resolvePreflightSessionControlsProbeAdapter';
import { runPreflightSessionControlsProbe } from './runPreflightSessionControlsProbe';
import { withPreflightSessionControlsProbeEnvironment } from './preflightSessionControlsProbeEnvironment';
import { resolveAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { z } from 'zod/mini';

export type ProbedAgentMode = Readonly<AgentProbeMode>;

export type ProbedAgentModesResult = Readonly<AgentSessionModesProbeObservation & {
  agentId: CatalogAgentLookupId;
  source: 'dynamic' | 'static' | 'unavailable';
}>;

const DEFAULT_PROBE_MODES_TIMEOUT_MS = 15_000;
const PROBE_MODES_SUCCESS_TTL_MS = 24 * 60 * 60_000;
const PROBE_MODES_FAILURE_TTL_MS = 60_000;

const agentModesProbeCache = new AsyncTtlCache<ProbedAgentModesResult>({
  successTtlMs: PROBE_MODES_SUCCESS_TTL_MS,
  errorTtlMs: PROBE_MODES_FAILURE_TTL_MS,
});
const ProbeNonEmptyStringSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const ProbeDescriptionSchema = lazyZodSchema(() => z.string());
const ProbeModeInputSchema = lazyZodSchema(() => z.object({
  id: ProbeNonEmptyStringSchema,
  name: ProbeNonEmptyStringSchema,
  description: z.optional(ProbeDescriptionSchema),
}));
const ProbeModeConfigCandidateSchema = lazyZodSchema(() => z.object({
  id: z.optional(z.string()),
  name: z.optional(z.string()),
  options: z.optional(z.array(z.unknown())),
}));
const ProbeModeChoiceInputSchema = lazyZodSchema(() => z.object({
  value: ProbeNonEmptyStringSchema,
  name: ProbeNonEmptyStringSchema,
  description: z.optional(ProbeDescriptionSchema),
}));

function buildStatic(agentId: CatalogAgentLookupId): ProbedAgentModesResult {
  return { agentId, availableModes: [], source: 'static' };
}

function buildUnavailable(agentId: CatalogAgentLookupId): ProbedAgentModesResult {
  return { agentId, availableModes: [], source: 'unavailable' };
}

function shouldFailClosedForMissingCli(params: {
  agentId: CatalogAgentLookupId;
  backendTarget?: BackendTargetRefV1;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  env: NodeJS.ProcessEnv;
}): boolean {
  if (params.backendTarget?.kind === 'configuredAcpBackend') return false;
  return resolveAgentCliLaunchSpec(params.agentId, { processEnv: params.env ?? sessionProcessEnvironment() }) === null;
}

function resolveAgentSessionModesKindForLookupId(agentId: CatalogAgentLookupId) {
  return getAgentSessionModesKind(agentId)
    ?? (isLegacyCustomAcpAgentId(agentId)
      ? 'acpAgentModes' as const
      : null);
}

function normalizeDynamicModes(modesRaw: unknown): ProbedAgentMode[] | null {
  if (!Array.isArray(modesRaw)) return null;
  const parsed = modesRaw
    .map((modeRaw) => {
      const parsedMode = ProbeModeInputSchema.safeParse(modeRaw);
      if (!parsedMode.success) return null;

      return {
        id: parsedMode.data.id,
        name: parsedMode.data.name,
        ...(parsedMode.data.description ? { description: parsedMode.data.description } : {}),
      } satisfies ProbedAgentMode;
    })
    .filter((mode): mode is ProbedAgentMode => mode !== null);

  if (parsed.length === 0) return null;

  const seen = new Set<string>();
  return parsed.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

function normalizeModesFromConfigOptions(configOptionsRaw: unknown): ProbedAgentMode[] | null {
  if (!Array.isArray(configOptionsRaw)) return null;

  const configOptions = configOptionsRaw
    .map((optionRaw) => ProbeModeConfigCandidateSchema.safeParse(optionRaw))
    .filter((parsed): parsed is Extract<typeof parsed, { success: true }> => parsed.success)
    .map((parsed) => parsed.data);
  if (configOptions.length === 0) return null;

  const candidate =
    configOptions.find((option) => option.id?.trim().toLowerCase() === 'mode') ??
    configOptions.find((option) => option.name?.trim().toLowerCase() === 'mode') ??
    null;
  if (!candidate) return null;

  const optionsRaw = candidate.options ?? null;
  if (!optionsRaw) return null;

  const parsed = optionsRaw
    .map((optionRaw) => {
      const parsedOption = ProbeModeChoiceInputSchema.safeParse(optionRaw);
      if (!parsedOption.success) return null;

      return {
        id: parsedOption.data.value,
        name: parsedOption.data.name,
        ...(parsedOption.data.description ? { description: parsedOption.data.description } : {}),
      } satisfies ProbedAgentMode;
    })
    .filter((mode): mode is ProbedAgentMode => mode !== null);

  if (parsed.length === 0) return null;

  const seen = new Set<string>();
  return parsed.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

export function normalizeAcpModesSnapshot(modesRaw: unknown, configOptionsRaw: unknown): ProbedAgentMode[] | null {
  return normalizeDynamicModes(modesRaw) ?? normalizeModesFromConfigOptions(configOptionsRaw);
}

export async function probeModesFromAcpBackend(params: {
  backend: AcpProbeBackend;
  timeoutMs: number;
}): Promise<ReadonlyArray<ProbedAgentMode> | null> {
  const backend = params.backend;

  await startAcpProbeSession(params);

  const advertised = backend.getSessionModeState?.()?.availableModes;
  const offered = normalizeDynamicModes(backend.getSessionWorkflowModeState?.()?.availableModes ?? advertised);
  // The option that mirrors the modes stands in only for an Agent that advertises none.
  return offered ?? (normalizeDynamicModes(advertised) ? null : normalizeModesFromConfigOptions(backend.getSessionConfigOptionsState?.()));
}

export async function probeAgentModesBestEffort(params: {
  agentId: CatalogAgentLookupId;
  registrySnapshot?: Parameters<typeof withPreflightSessionControlsProbeEnvironment>[0]['registrySnapshot'];
  catalogEntry?: AgentCatalogEntry | null;
  runtimeCacheKey?: string;
  signal?: AbortSignal;
  deadlineSignal?: AbortSignal;
  cleanupScope?: PreflightCatalogCleanupScope;
  bypassCache?: boolean;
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
  acquireEnvironment?: PreflightSessionControlsProbeParams['acquireEnvironment'];
  commandArgsSuffix?: readonly string[];
  modelId?: string;
  configOptionOverrides?: PreflightSessionControlsProbeParams['configOptionOverrides'];
  connectedServiceSelectionCacheKey?: string | null;
  profileCacheKey?: string | null;
}): Promise<ProbedAgentModesResult> {
  const nowMs = Date.now();
  const env = params.env ?? sessionProcessEnvironment();
  const cwd = typeof params.cwd === 'string' && params.cwd.trim().length > 0 ? params.cwd.trim() : sessionWorkingDirectory();
  const probeVariant = await resolveAgentProbeVariant({
    agentId: params.agentId,
    catalogEntry: params.catalogEntry,
    runtimeCacheKey: params.runtimeCacheKey,
    runtimeDescriptorV1: params.runtimeDescriptorV1,
    runtimeKindOverride: params.runtimeKindOverride,
    homeServerIds: params.homeServerIds,
    configOptionOverrides: params.configOptionOverrides,
    probeKind: 'modes',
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
  });

  const cached = agentModesProbeCache.get(cacheKey);
  if (!params.bypassCache && cached?.kind === 'success' && agentModesProbeCache.isFresh(cached, nowMs)) return cached.value;

  return await agentModesProbeCache.runDedupe(cacheKey, async () => {
    const cached2 = agentModesProbeCache.get(cacheKey);
    const nowMs2 = Date.now();
    if (!params.bypassCache && cached2?.kind === 'success' && agentModesProbeCache.isFresh(cached2, nowMs2)) return cached2.value;

    const fallback = buildStatic(params.agentId);
    const preflightAdapter = await resolvePreflightSessionControlsProbeAdapter(params.agentId, params.catalogEntry).catch(() => null);
    // A declared preflight hook resolves and checks its own executable; its
    // transport may differ from the Agent's interactive CLI.
    if (!preflightAdapter?.probeModesRaw && shouldFailClosedForMissingCli({ ...params, env })) {
      const unavailable = buildUnavailable(params.agentId);
      agentModesProbeCache.setError(cacheKey, { nowMs: nowMs2, ttlMs: PROBE_MODES_FAILURE_TTL_MS });
      return unavailable;
    }

    const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : DEFAULT_PROBE_MODES_TIMEOUT_MS;

    if (preflightAdapter?.probeModesRaw) {
      const probePreflightModesOnce = async (): Promise<ProbedAgentMode[] | null> => {
        const modesRaw = await withPreflightSessionControlsProbeEnvironment({
          registrySnapshot: params.registrySnapshot ?? readCurrentContributionRegistry(),
          catalogEntry: params.catalogEntry,
          agentId: params.agentId,
          processEnv: env,
          materializedEnv: params.materializedEnv, acquireEnvironment: params.acquireEnvironment,
        }, async ({ env, acquireEnvironment }) => await preflightAdapter.probeModesRaw!({
          backendTarget: params.backendTarget,
          ...(params.signal ? { signal: params.signal } : {}),
          ...(params.deadlineSignal ? { deadlineSignal: params.deadlineSignal } : {}),
          ...(params.cleanupScope ? { cleanupScope: params.cleanupScope } : {}),
          commandArgsSuffix: params.commandArgsSuffix,
          runtimeDescriptorV1: params.runtimeDescriptorV1,
          runtimeKindOverride: params.runtimeKindOverride,
          homeServerIds: params.homeServerIds,
          configOptionOverrides: params.configOptionOverrides,
          probeKind: 'modes',
          withholdAccount: params.withholdAccount,
          bypassCache: params.bypassCache,
          cwd,
          timeoutMs,
          accountSettings: params.accountSettings ?? null,
          pluginSettings: params.pluginSettings,
          env,
          acquireEnvironment,
        })).catch(() => null);
        return normalizeDynamicModes(modesRaw);
      };

      const probeResult = await runPreflightSessionControlsProbe({
        adapter: preflightAdapter,
        probeOnce: probePreflightModesOnce,
      });
      const decision = resolveProviderOwnedPreflightControlsProbeDecision({
        probeResult,
        emptySuccess: 'unavailable',
      });
      if (decision.kind === 'success') {
        const res: ProbedAgentModesResult = { ...fallback, availableModes: decision.value, source: 'dynamic' };
        agentModesProbeCache.setSuccess(cacheKey, res, { nowMs: nowMs2, ttlMs: PROBE_MODES_SUCCESS_TTL_MS });
        return res;
      }
      const res = buildUnavailable(params.agentId);
      agentModesProbeCache.setError(cacheKey, { nowMs: nowMs2, ttlMs: PROBE_MODES_FAILURE_TTL_MS });
      return res;
    }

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
        processEnv: env, acquireEnvironment: params.acquireEnvironment,
        signal: params.signal,
        cleanupScope: params.cleanupScope,
        onBackend: async (backend) => await probeModesFromAcpBackend({ backend, timeoutMs }).catch(() => null),
      });
      if (configuredAcpProbe.kind === 'present') {
        const modes = configuredAcpProbe.result;
        if (modes) {
          const res: ProbedAgentModesResult = { ...fallback, availableModes: modes, source: 'dynamic' };
          agentModesProbeCache.setSuccess(cacheKey, res, { nowMs: nowMs2, ttlMs: PROBE_MODES_SUCCESS_TTL_MS });
          return res;
        }
        agentModesProbeCache.setSuccess(cacheKey, fallback, { nowMs: nowMs2, ttlMs: PROBE_MODES_FAILURE_TTL_MS });
        return fallback;
      }

      if (resolveAgentSessionModesKindForLookupId(params.agentId) !== 'acpAgentModes') {
        agentModesProbeCache.setSuccess(cacheKey, fallback, { nowMs: nowMs2, ttlMs: PROBE_MODES_SUCCESS_TTL_MS });
        return fallback;
      }
      agentModesProbeCache.setSuccess(cacheKey, fallback, { nowMs: nowMs2, ttlMs: PROBE_MODES_FAILURE_TTL_MS });
      return fallback;
    } catch (error) {
      if (error instanceof AcpCatalogUnavailableError) throw error;
      agentModesProbeCache.setSuccess(cacheKey, fallback, { nowMs: nowMs2, ttlMs: PROBE_MODES_FAILURE_TTL_MS });
      return fallback;
    }
  });
}
