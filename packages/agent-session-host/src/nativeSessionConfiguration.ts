import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { parsePermissionIntentAlias } from '@happier-dev/agents';
import type {
    AgentSessionConfigurationSnapshot,
    AgentSessionConfigurationUpdate,
    AgentSessionModelsSnapshot,
    AgentSessionOpenRequest,
    AgentSessionRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';

import {
  LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY,
  SESSION_CONFIG_OPTION_OVERRIDES_KEY,
} from '@happier-dev/agents/session/state/bindings/metadataKeys';
import { readAcpConfigOptionIntentFromMetadata, readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { readSessionModelSelectionIntentSourceV1, type ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import { isSessionModelRefSourceBound, readSessionModelRefProviderConnectionId, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { findReasoningEffortOption, isCarriedReasoningEffortUnavailable, PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortOption, RUN_PROVIDER_MODEL_CHOSEN_AT } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import {
  readMetadataAliasValue,
  readSessionModelsMetadata,
  SESSION_CONFIG_OPTIONS_STATE_KEY,
  LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY,
} from '@happier-dev/agents/session/controls/metadataKeys';
import { applySessionConfigOptionOverridesToMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol';
import type { SessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { RuntimeConfigUpdateOutcomeV1, RuntimeTurnConfigUpdate } from './runtimeTurnOperations.js';

export function projectNativeAgentProviderBindingConfiguration(
    configuration: AgentSessionConfigurationSnapshot,
    providerBinding: AgentSessionOpenRequest['providerBinding'],
): AgentSessionConfigurationSnapshot {
    return resolveNativeAgentProviderBindingConfiguration(configuration, providerBinding, 'start').configuration;
}

export type DiscardedProviderReasoningEffort = Readonly<{ value: string | number | boolean; updatedAt: number }>;

export function resolveNativeAgentProviderBindingConfiguration(
    intent: AgentSessionConfigurationSnapshot,
    providerBinding: AgentSessionOpenRequest['providerBinding'],
    phase: 'start' | 'existing' | 'current',
): Readonly<{
    intent: AgentSessionConfigurationSnapshot;
    configuration: AgentSessionConfigurationSnapshot;
    discardedReasoningEffort?: DiscardedProviderReasoningEffort;
}> {
    // The host refuses unlisted tools when the Agent asks. Where no tool is listed, no mode may act without asking.
    const allowsNoTool = intent.unlistedTools === 'deny' && !intent.allowedTools?.length;
    const source = providerBinding?.source?.kind === 'team_resource' ? providerBinding.source : undefined;
    const choice = intent.options[PROVIDER_REASONING_EFFORT_OPTION_ID];
    let options = intent.options;
    let discardedReasoningEffort: DiscardedProviderReasoningEffort | undefined;
    // Only a choice from an earlier model needs to carry across a model change.
    if (phase === 'existing' && providerBinding && choice?.value != null
        && isCarriedReasoningEffortUnavailable(
            { value: choice.value, updatedAt: choice.updatedAtMs },
            intent.model.updatedAtMs,
            providerBinding.model.modelOptions,
        )) {
        const { [PROVIDER_REASONING_EFFORT_OPTION_ID]: _unavailable, ...remaining } = options;
        options = remaining;
        discardedReasoningEffort = { value: choice.value, updatedAt: choice.updatedAtMs };
    }
    const effortOption = providerBinding && readProviderReasoningEffortOption(providerBinding.model);
    const defaultEffort = source?.reasoningEffortAtAdmission ?? source?.reasoningEffortDefault
        ?? ((discardedReasoningEffort || choice?.value === null) && effortOption ? effortOption.currentValue : undefined);
    // The first open uses the Home's exact admission. After that, a surviving member choice takes precedence.
    const effort = (phase === 'start' ? source?.reasoningEffortAtAdmission : undefined)
        ?? (defaultEffort !== undefined
            && options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value == null
            && effortOption && effortOption.options?.some(option => option.value === defaultEffort)
            ? defaultEffort : undefined);
    const snapshot = {
        ...intent, options,
        ...(allowsNoTool ? { permissionIntent: { ...intent.permissionIntent, value: 'read-only' as const } } : {}),
        ...(providerBinding ? { model: { ...intent.model, value: providerBinding.model.id } } : {}),
    };
    return {
        intent: snapshot,
        ...(discardedReasoningEffort ? { discardedReasoningEffort } : {}),
        configuration: effort === undefined ? snapshot : { ...snapshot, options: { ...options,
            [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: effort, updatedAtMs: intent.model.updatedAtMs },
        } },
    };
}

export function applyNativeAgentConfigurationUpdate(
    current: AgentSessionConfigurationSnapshot,
    update: RuntimeTurnConfigUpdate,
    getWorkspaceWrites?: () => RoleWorkspaceWritesV1 | undefined,
    currentProviderBinding?: AgentSessionOpenRequest['providerBinding'],
): Readonly<{
    snapshot: AgentSessionConfigurationSnapshot;
    request: AgentSessionConfigurationUpdate;
    discardedReasoningEffort?: DiscardedProviderReasoningEffort;
}> {
    const updatedAtMs = Date.now();
    const configOption = update.configOption;
    const configOptionId = configOption && typeof configOption.id === 'string'
        ? configOption.id.trim()
        : '';
    const configOptionValue = configOption?.value;
    const hasConfigOptionValue = configOptionId.length > 0 && (
        configOptionValue === null
        || typeof configOptionValue === 'string'
        || typeof configOptionValue === 'number'
        || typeof configOptionValue === 'boolean'
    );
    const workspaceWrites = update.workspaceWrites ?? (getWorkspaceWrites ? getWorkspaceWrites() : current.workspaceWrites);
    const intent = AgentSessionConfigurationSnapshotV1Schema.parse({
        ...(current.allowedTools === undefined ? {} : { allowedTools: current.allowedTools }),
        ...(current.unlistedTools === undefined ? {} : { unlistedTools: current.unlistedTools }),
        ...(current.nativeSandbox === undefined ? {} : { nativeSandbox: current.nativeSandbox }),
        ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
        mode: update.sessionSelection?.mode ?? (update.modeId !== undefined
            ? { value: update.modeId, updatedAtMs }
            : current.mode),
        model: update.sessionSelection?.model ?? (typeof update.modelId === 'string'
            ? { value: update.modelId, updatedAtMs, selectionSource: update.modelSelectionSource ?? 'inherited' }
            : current.model),
        permissionIntent: typeof update.permissionMode === 'string'
            ? { value: parsePermissionIntentAlias(update.permissionMode), updatedAtMs }
            : current.permissionIntent,
        options: update.sessionSelection?.options ?? (hasConfigOptionValue
            ? {
                ...current.options,
                [configOptionId]: { value: configOptionValue, updatedAtMs },
            }
            : current.options),
    });
    const applied = resolveNativeAgentProviderBindingConfiguration(
        intent, update.providerBinding ?? currentProviderBinding, update.providerBinding ? 'existing' : 'current',
    );
    return {
        snapshot: applied.intent,
        ...(applied.discardedReasoningEffort ? { discardedReasoningEffort: applied.discardedReasoningEffort } : {}),
        request: {
            ...applied.configuration,
            ...(update.providerBinding ? { providerBinding: update.providerBinding } : {}),
        },
    };
}

export function toHostConfigurationOutcome(
    result: Awaited<ReturnType<NonNullable<AgentSessionRuntime['updateConfiguration']>>>,
): RuntimeConfigUpdateOutcomeV1 {
    if ('diagnostic' in result && result.diagnostic.details
        && isJsonObject(result.diagnostic.details)
        && result.diagnostic.details.status === 'requires_restart') {
        return { status: 'requires_restart', diagnostic: result.diagnostic };
    }
    if ('diagnostic' in result && result.diagnostic.code === 'role_policy_restart_required') {
        return { status: 'requires_restart', reason: result.diagnostic.code, diagnostic: result.diagnostic };
    }
    if ('diagnostic' in result && result.diagnostic.code === 'role_policy_unenforceable') {
        return { status: 'failed', reason: result.diagnostic.code, diagnostic: result.diagnostic };
    }
    if (result.status === 'applied') {
        return { status: 'applied', timing: 'current_window' };
    }
    if (result.status === 'deferred') {
        return { status: 'applied', timing: 'before_next_prompt' };
    }
    return {
        status: result.status === 'unsupported' ? 'unsupported' : 'failed',
        ...('diagnostic' in result ? { diagnostic: result.diagnostic } : {}),
        reason: diagnosticMessage('diagnostic' in result ? result.diagnostic : {
            code: 'agent_session_configuration_failed',
        }),
    };
}

export function diagnosticMessage(diagnostic: Readonly<{ code: string; message?: string }>): string {
    return diagnostic.message ?? diagnostic.code;
}

type ConfigOptionValueId = string | number | boolean | null;
export type ConfigOptionOverrideCandidate = { configId: string; valueId: ConfigOptionValueId; updatedAt: number };
type ConfigurationModelSelection = SessionModelRef | Pick<ProviderBoundModelRef, 'modelId' | 'providerConnectionId'>;

type ProviderModelOptions = readonly Readonly<{ id: string; options?: readonly Readonly<{ value: string }>[] }>[];

/**
 * An effort chosen before the Session's Provider model belongs to the model before. It goes along only where
 * the new model offers it. Without that model's descriptor nothing is known, and the choice stays.
 */
function isEffortOfEarlierProviderModel(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
  candidate: ConfigOptionOverrideCandidate,
  providerModelOptions: ProviderModelOptions | null | undefined,
  runModelChosenAt?: number,
): boolean {
  if (candidate.configId !== PROVIDER_REASONING_EFFORT_OPTION_ID || candidate.valueId === null) return false;
  const effort = { value: candidate.valueId, updatedAt: candidate.updatedAt };
  if (runModelChosenAt !== undefined) {
    return providerModelOptions !== undefined && isCarriedReasoningEffortUnavailable(effort, runModelChosenAt, providerModelOptions);
  }
  const selected = readSessionModelSelectionV2FromMetadata(metadata);
  const source = readSessionModelSelectionIntentSourceV1({ canonical: metadata?.modelSelectionIntentV1, legacy: undefined });
  const earlier = source.status === 'canonical' ? source.intent : null;
  const chosenAt = selected?.updatedAt ?? earlier?.updatedAt;
  const ref = selected?.ref ?? earlier?.selection;
  if (!ref || chosenAt === undefined) return false;
  if (providerModelOptions !== undefined) return isCarriedReasoningEffortUnavailable(effort, chosenAt, providerModelOptions);
  const binding = metadata?.providerBindingV1 as SessionOwnerCompatibilityViewV1['providerBindingV1'] | undefined;
  const connectionId = 'source' in ref ? readSessionModelRefProviderConnectionId(ref) : ref.providerConnectionId;
  return binding?.model?.id === ref.modelId && binding.connectionId === connectionId
    && isCarriedReasoningEffortUnavailable(effort, chosenAt, binding.model.modelOptions);
}

function normalizeValueId(raw: unknown): ConfigOptionValueId | undefined {
  if (raw === null) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return undefined;
}

function collectConfigOptionIdsFromAliasRoot(metadata: Readonly<Record<string, unknown>> | null | undefined, key: string, out: Set<string>): void {
  const root = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>)[key] : null;
  const rootRecord = root && typeof root === 'object' && !Array.isArray(root) ? root as Record<string, unknown> : null;
  const overridesRaw = rootRecord?.overrides;
  if (!overridesRaw || typeof overridesRaw !== 'object' || Array.isArray(overridesRaw)) return;

  for (const configIdRaw of Object.keys(overridesRaw as Record<string, unknown>)) {
    if (configIdRaw.trim()) out.add(configIdRaw);
  }
}

function collectConfigOptionIdsFromMetadata(metadata: Readonly<Record<string, unknown>> | null | undefined): string[] {
  const configIds = new Set<string>();
  collectConfigOptionIdsFromAliasRoot(metadata, SESSION_CONFIG_OPTION_OVERRIDES_KEY, configIds);
  collectConfigOptionIdsFromAliasRoot(metadata, LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY, configIds);
  return Array.from(configIds);
}

function resolveUnavailableModelOptionIds(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
  modelSelection?: ConfigurationModelSelection | null,
  models?: AgentSessionModelsSnapshot,
  providerModelOptions?: readonly Readonly<{ id: string }>[],
): ReadonlySet<string> {
  const unavailable = new Set<string>();
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const catalog = readSessionModelsMetadata<SessionOwnerCompatibilityViewV1['sessionModelsV1']>(metadata);
  const availableModels = models?.models ?? (
    agentId && typeof catalog?.agentId === 'string' && areSameAgentRoutingIdentity(catalog.agentId, agentId)
      ? catalog.availableModels
      : undefined
  );
  if (!availableModels || (!models?.models && !Array.isArray(availableModels))) return unavailable;
  const source = readSessionModelSelectionIntentSourceV1({
    canonical: metadata?.modelSelectionIntentV1, legacy: metadata?.modelOverrideV1,
  });
  const v2Intent = readSessionModelSelectionV2FromMetadata(metadata);
  const hasResolvedModelSelection = modelSelection !== undefined;
  const providerBound = modelSelection
    ? 'source' in modelSelection
      ? isSessionModelRefSourceBound(modelSelection)
      : modelSelection.providerConnectionId !== null
    : hasResolvedModelSelection
      ? false
    : v2Intent ? v2Intent.ref.source !== 'native'
      : source.status === 'canonical' && source.intent.selection?.providerConnectionId != null;
  // Provider descriptors have their own exact option authority; a native row
  // with the same id cannot decide their controls (or a retained Provider row's).
  // An absent descriptor is deliberately unknown: preserve every durable intent.
  const providerOwnsOptions = providerModelOptions !== undefined
    || providerBound
    || (!hasResolvedModelSelection && catalog?.activeSelectionV1?.selection.providerConnectionId != null);
  if (providerOwnsOptions && providerModelOptions === undefined) return unavailable;
  const selectedModelId = modelSelection?.modelId ?? (hasResolvedModelSelection ? undefined
    : v2Intent?.ref.modelId
      ?? (source.status === 'canonical' ? source.intent.selection?.modelId
        : source.status === 'legacy' ? source.intent.modelId : undefined)
      ?? models?.currentModelId ?? catalog?.currentModelId);
  const selected = providerModelOptions === undefined
    ? availableModels.find(model => model.id === selectedModelId
      || model.extendedContextModelId === selectedModelId)
    : undefined;
  if (providerModelOptions === undefined && !selected) return unavailable;

  // The catalog declares which controls are model-scoped. An absent control on
  // the selected model is inapplicable; an unknown catalog supplies no decision.
  for (const model of availableModels) {
    for (const option of model.modelOptions ?? []) unavailable.add(option.id);
  }
  for (const option of providerModelOptions ?? selected?.modelOptions ?? []) unavailable.delete(option.id);
  const sessionOptions = readMetadataAliasValue<SessionOwnerCompatibilityViewV1['sessionConfigOptionsV1']>(metadata,
    SESSION_CONFIG_OPTIONS_STATE_KEY, LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY);
  if (agentId && typeof sessionOptions?.agentId === 'string' && areSameAgentRoutingIdentity(sessionOptions.agentId, agentId)) {
    for (const option of sessionOptions.configOptions) unavailable.delete(option.id);
  }
  return unavailable;
}

export function resolveSessionConfigOptionOverridesFromMetadataSnapshot(opts: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null | undefined;
}>): ConfigOptionOverrideCandidate[] {
  const out: ConfigOptionOverrideCandidate[] = [];
  const configIds = collectConfigOptionIdsFromMetadata(opts.metadata);
  for (const configId of configIds) {
    const intent = readAcpConfigOptionIntentFromMetadata(opts.metadata ?? {}, configId);
    if (!intent) continue;
    const valueId = normalizeValueId(intent.value);
    if (valueId === undefined) continue;
    out.push({ configId: intent.configId, valueId, updatedAt: intent.updatedAt });
  }

  out.sort((a, b) => (a.updatedAt - b.updatedAt) || a.configId.localeCompare(b.configId));
  return out;
}

/** Runtime projection only: retained intent remains available when models change. */
function resolveConfigOptionOverridesFromAdmittedRun(
  configurationOptions: AcpConfigOptionOverridesV1 | undefined,
): ConfigOptionOverrideCandidate[] {
  const candidates: ConfigOptionOverrideCandidate[] = [];
  for (const [configId, candidate] of Object.entries(configurationOptions?.overrides ?? {})) {
    const valueId = normalizeValueId(candidate.value);
    if (valueId !== undefined) candidates.push({ configId, valueId, updatedAt: candidate.updatedAt });
  }
  candidates.sort((a, b) => (a.updatedAt - b.updatedAt) || a.configId.localeCompare(b.configId));
  return candidates;
}

function resolveApplicableSessionConfigOptionOverrides(
  opts: Readonly<{
    metadata: Readonly<Record<string, unknown>> | null | undefined;
    modelSelection?: ConfigurationModelSelection | null;
    models?: AgentSessionModelsSnapshot;
    providerModelOptions?: ProviderModelOptions | null;
    runModelChosenAt?: number;
    deferProviderReasoningEffort?: boolean;
  }>,
  candidates: readonly ConfigOptionOverrideCandidate[],
): ConfigOptionOverrideCandidate[] {
  if (candidates.length === 0) return [...candidates];
  const unavailable = resolveUnavailableModelOptionIds(
    opts.metadata,
    opts.modelSelection,
    opts.models,
    opts.providerModelOptions ?? undefined,
  );
  return candidates.filter(candidate => (opts.deferProviderReasoningEffort && candidate.configId === PROVIDER_REASONING_EFFORT_OPTION_ID)
    || (!unavailable.has(candidate.configId)
      && !isEffortOfEarlierProviderModel(opts.metadata, candidate, opts.providerModelOptions, opts.runModelChosenAt)));
}

export function resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot(opts: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null | undefined;
  modelSelection?: ConfigurationModelSelection | null;
  models?: AgentSessionModelsSnapshot;
  /** Exact admitted Provider descriptor options, null when it lists none; absent remains intentionally unknown. */
  providerModelOptions?: ProviderModelOptions | null;
}>): ConfigOptionOverrideCandidate[] {
  const candidates = resolveSessionConfigOptionOverridesFromMetadataSnapshot(opts);
  return resolveApplicableSessionConfigOptionOverrides(opts, candidates);
}

export type SessionReasoningEffortChoice = Readonly<{ optionId: string; value: string }>;

/** The effort this Session was given, under its Agent's own option name; none when its model does not offer it. */
export function readSessionReasoningEffortChoice(opts: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null | undefined;
  modelSelection?: ConfigurationModelSelection;
}>): SessionReasoningEffortChoice | undefined {
  const catalog = readSessionModelsMetadata<SessionOwnerCompatibilityViewV1['sessionModelsV1']>(opts.metadata);
  const modelId = opts.modelSelection?.modelId ?? catalog?.currentModelId;
  const model = [...(catalog?.currentModel ? [catalog.currentModel] : []), ...(catalog?.availableModels ?? [])]
    .find(candidate => candidate.id === modelId || candidate.extendedContextModelId === modelId);
  const sessionOptions = readMetadataAliasValue<SessionOwnerCompatibilityViewV1['sessionConfigOptionsV1']>(opts.metadata,
    SESSION_CONFIG_OPTIONS_STATE_KEY, LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY);
  const option = findReasoningEffortOption([...(model?.modelOptions ?? []), ...(sessionOptions?.configOptions ?? [])]);
  const optionId = option?.id ?? PROVIDER_REASONING_EFFORT_OPTION_ID;
  const value = resolveApplicableSessionConfigOptionOverridesFromMetadataSnapshot(opts)
    .find(candidate => candidate.configId === optionId)?.valueId;
  if (typeof value !== 'string' || !value) return undefined;
  const offered = [...(option?.options ?? []), ...(option?.groups ?? []).flatMap(group => group.options)];
  return offered.length === 0 || offered.some(candidate => candidate.value === value) ? { optionId, value } : undefined;
}

/**
 * Canonical native-open projection for both a Session and an Agent-backed Run.
 * The caller translates its own lifecycle scope into these already-admitted facts.
 */
export function projectAgentSessionConfigurationFromMetadataSnapshot(opts: Readonly<{
  metadata?: Readonly<Record<string, unknown>> | null;
  modelSelection?: ConfigurationModelSelection | null;
  models?: AgentSessionModelsSnapshot;
  /** Exact admitted Provider descriptor options, null when it lists none; absent remains intentionally unknown. */
  providerModelOptions?: ProviderModelOptions | null;
  /** An existing Session's binding resolver decides whether its exact effort intent carries. */
  deferProviderReasoningEffort?: boolean;
  /** Runs use only their admitted overrides; Session projection keeps metadata intent. */
  includeMetadataConfigurationOptions?: boolean;
  configurationOptions?: AcpConfigOptionOverridesV1;
  mode: AgentSessionConfigurationSnapshot['mode'];
  model: AgentSessionConfigurationSnapshot['model'];
  permissionIntent: AgentSessionConfigurationSnapshot['permissionIntent'];
  // Session metadata reaches the configuration schema as untrusted input.
  allowedTools?: unknown;
  unlistedTools?: unknown;
  workspaceWrites?: AgentSessionConfigurationSnapshot['workspaceWrites'];
  nativeSandbox?: unknown;
}>): AgentSessionConfigurationSnapshot {
  const includeMetadataConfigurationOptions = opts.includeMetadataConfigurationOptions !== false;
  const metadata = includeMetadataConfigurationOptions
    ? applySessionConfigOptionOverridesToMetadata(opts.metadata ?? {}, opts.configurationOptions ?? null)
    : opts.metadata ?? {};
  const candidates = includeMetadataConfigurationOptions
    ? resolveSessionConfigOptionOverridesFromMetadataSnapshot({ metadata })
    : resolveConfigOptionOverridesFromAdmittedRun(opts.configurationOptions);
  const options = Object.fromEntries(
    resolveApplicableSessionConfigOptionOverrides({
      metadata,
      ...(opts.deferProviderReasoningEffort ? { deferProviderReasoningEffort: true } : {}),
      ...(opts.modelSelection !== undefined ? { modelSelection: opts.modelSelection } : {}),
      ...(opts.models ? { models: opts.models } : {}),
      ...(opts.providerModelOptions !== undefined ? { providerModelOptions: opts.providerModelOptions } : {}),
      ...(includeMetadataConfigurationOptions ? {} : { runModelChosenAt: RUN_PROVIDER_MODEL_CHOSEN_AT }),
    }, candidates).map(({ configId, valueId, updatedAt }) => [
      configId,
      { value: valueId, updatedAtMs: !includeMetadataConfigurationOptions && configId === PROVIDER_REASONING_EFFORT_OPTION_ID
        ? Math.max(0, updatedAt) : updatedAt },
    ]),
  );
  return AgentSessionConfigurationSnapshotV1Schema.parse({
    ...(opts.allowedTools !== undefined ? { allowedTools: opts.allowedTools } : {}),
    ...(opts.unlistedTools !== undefined ? { unlistedTools: opts.unlistedTools } : {}),
    ...(opts.workspaceWrites !== undefined ? { workspaceWrites: opts.workspaceWrites } : {}),
    ...(opts.nativeSandbox !== undefined ? { nativeSandbox: opts.nativeSandbox } : {}),
    mode: opts.mode,
    model: opts.model,
    permissionIntent: opts.permissionIntent,
    options,
  });
}
