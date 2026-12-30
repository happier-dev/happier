import type { ModelMode } from '../permissions/permissionTypes';
import { findCurrentSessionModel } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { resolveModelDisplayName, type ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import { CLOUD_MODEL_CATALOG_NOT_PUBLISHED, type AgentModelsProbeObservation } from '@happier-dev/protocol/capabilities';
import { getConnectedAccountModelObservationConfidence, isProviderSourceModelCatalogConfidenceUsable } from '@happier-dev/protocol/rpc/providers';
import { t } from '@/text';
import { AGENT_IDS, isBundledAgentId } from '@/agents/catalog/catalog';
import { readAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { applySessionConfigOptionOverrideRules, computeAcpConfigOptionControlsForProvider, computeSessionConfigOptionControls, computeSessionConfigOptionControlsFromOverride, normalizeAcpConfigOptionsArray, resolveSessionConfigOptionOverridesFromMetadata, type AcpConfigOption, type SessionConfigOptionControl } from '@/sync/domains/sessionControl/configOptionsControl';
import { isSessionModelCatalogForAgent, readSessionModelsState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import {
    getAgentStaticModels,
    getAgentModelConfig,
    isFreeformModelIdAllowed,
    findModelOptionForEffectiveModelId as findCatalogModelOption,
} from '@happier-dev/agents';
import { readSessionModelSelectionFromMetadata } from '@/sync/domains/models/readSessionModelSelectionIntent';

/** A session's Agent identity remains open; generated catalog policy narrows explicitly. */
export type AgentType = string;

export type ModelOption = Readonly<{
    value: ModelMode;
    label: string;
    upstreamRef?: ProviderModelDescriptorV1['upstreamRef'];
    description: string;
    searchRank?: number;
    extendedContextModelId?: string;
    modelOptions?: readonly AcpConfigOption[];
}>;

export type PreflightModelList = Readonly<{
    source?: AgentModelsProbeObservation['source'];
    failureCause?: AgentModelsProbeObservation['failureCause'];
    availableModels: ReadonlyArray<Readonly<{
        id: string;
        name: string;
        description?: string;
        searchRank?: number;
        extendedContextModelId?: string;
        modelOptions?: readonly AcpConfigOption[];
        preflightOnly?: true;
        capabilities?: ProviderModelDescriptorV1['capabilities'];
        costTier?: ProviderModelDescriptorV1['costTier'];
        upstreamRef?: ProviderModelDescriptorV1['upstreamRef'];
    }>>;
    supportsFreeform: boolean;
    unavailable?: boolean;
}>;

export function createUnavailablePreflightModelList(): PreflightModelList {
    return {
        availableModels: [],
        supportsFreeform: false,
        unavailable: true,
    };
}

export type SessionModelOptionsContext = Readonly<{
    hostedCatalog?: boolean;
    connectedAccountSelected?: boolean;
    preflight?: PreflightModelList | null;
    preflightUpdatedAt?: number | null;
    /** The Agent's own model selected now; null when the selection runs through another source, absent to read it from the metadata. */
    selectedModelId?: string | null;
    preflightTargetKey?: string | null;
    currentTargetKey?: string | null;
}>;

function dedupeModelOptionsByValue(options: readonly ModelOption[]): readonly ModelOption[] {
    const seen = new Set<string>();
    return options.filter((option) => {
        if (seen.has(option.value)) return false;
        seen.add(option.value);
        return true;
    });
}

export function readExtendedContextModelId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return value.trim().length > 0 ? value : undefined;
}

function mergeDynamicModelOptionWithCatalog(
    option: ModelOption,
    catalogByValue: ReadonlyMap<string, ModelOption>,
): ModelOption {
    const catalog = catalogByValue.get(option.value) ?? null;
    if (!catalog) return option;
    const hasDescription = typeof option.description === 'string' && option.description.trim().length > 0;
    // Observed catalogs own membership and capabilities. An exact native catalog id can supply presentation facts.
    const description = hasDescription ? option.description : catalog.description || option.description;
    const upstreamRef = option.upstreamRef ?? catalog.upstreamRef;
    return description === option.description && upstreamRef === option.upstreamRef
        ? option
        : { ...option, description, ...(upstreamRef ? { upstreamRef } : {}) };
}

/**
 * Two rows that read identically are not a choice.
 *
 * A dynamic catalog advertises pinned snapshot ids (`claude-opus-4-5-20251101`) under the same
 * curated name as their floating alias (`claude-opus-4-5`), and the source can advertise both.
 * The result is rows with the same label and the same blurb selecting different models,
 * so the user cannot tell which one they picked.
 *
 * Where a label is contested, the blurb the rows share distinguishes nothing, so it gives way to
 * the one fact that does: the model id being selected. Uncontested rows keep their curated copy.
 */
function nameCollidingModelOptionsByModelId(options: readonly ModelOption[]): readonly ModelOption[] {
    const countByLabel = new Map<string, number>();
    for (const option of options) {
        const label = option.label.trim();
        if (!label) continue;
        countByLabel.set(label, (countByLabel.get(label) ?? 0) + 1);
    }

    let contested = false;
    for (const count of countByLabel.values()) {
        if (count > 1) {
            contested = true;
            break;
        }
    }
    if (!contested) return options;

    return options.map((option) => {
        if ((countByLabel.get(option.label.trim()) ?? 0) < 2) return option;
        if (option.description === option.value) return option;
        return { ...option, description: option.value };
    });
}

function mergeModelOptionsWithCatalog(params: Readonly<{
    options: readonly ModelOption[];
    catalogOptions: readonly ModelOption[];
}>): readonly ModelOption[] {
    const catalogByValue = new Map(params.catalogOptions.map((option) => [option.value, option] as const));
    return nameCollidingModelOptionsByModelId(dedupeModelOptionsByValue(
        params.options.map((option) => mergeDynamicModelOptionWithCatalog(option, catalogByValue)),
    ));
}

function appendRequestedModelOption(options: readonly ModelOption[], selectedModelId: string): readonly ModelOption[] {
    if (!selectedModelId || findModelOptionForEffectiveModelId(options, selectedModelId)) return options;
    const label = resolveModelDisplayName({ id: selectedModelId }, options.map(option => ({ id: option.value, name: option.label,
        aliases: option.extendedContextModelId ? [option.extendedContextModelId] : undefined })));
    return [...options, { value: selectedModelId, label, description: '' }];
}

function readSelectedModelOverrideId(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined): string {
    const targetKey = readAgentUniverseBackendTargetKey(agentType);
    if (targetKey === null) return '';
    const selection = readSessionModelSelectionFromMetadata(
        metadata,
        targetKey,
    );
    return selection?.ref.modelId ?? '';
}

function supportsDynamicSessionModelList(agentType: AgentType): boolean {
    return getAgentModelConfig(agentType)?.dynamicProbe !== 'static-only';
}

function normalizeTargetKey(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function isPreflightListCurrentForTarget(params: Readonly<{
    preflightTargetKey?: string | null;
    currentTargetKey?: string | null;
}>): boolean {
    const preflightTargetKey = normalizeTargetKey(params.preflightTargetKey);
    const currentTargetKey = normalizeTargetKey(params.currentTargetKey);
    if (!currentTargetKey) return true;
    return Boolean(preflightTargetKey) && preflightTargetKey === currentTargetKey;
}

function projectModelOption(model: PreflightModelList['availableModels'][number]): ModelOption | null {
    const value = typeof model?.id === 'string' ? model.id : '';
    const label = typeof model?.name === 'string' ? model.name : '';
    if (!value.trim() || !label.trim()) return null;
    const extendedContextModelId = readExtendedContextModelId(model.extendedContextModelId);
    return {
        value,
        label,
        description: typeof model.description === 'string' ? model.description : '',
        ...(model.searchRank === undefined ? {} : { searchRank: model.searchRank }),
        ...(model.upstreamRef ? { upstreamRef: model.upstreamRef } : {}),
        ...(extendedContextModelId ? { extendedContextModelId } : {}),
        ...(Array.isArray(model.modelOptions) && model.modelOptions.length > 0 ? { modelOptions: model.modelOptions } : {}),
    };
}

/** The Agent's current model is available for display even without an offered catalog. */
export function readObservedSessionModelOption(
    agentType: AgentType,
    metadata: ComposerOptionsInputV1 | null | undefined,
    modelId: string | null | undefined,
): ModelOption | null {
    const state = readSessionModelsState(metadata);
    if (!isSessionModelCatalogForAgent(state, agentType) || state.currentModelId !== modelId) return null;
    const model = findCurrentSessionModel(state);
    return model ? projectModelOption(readSessionCatalogModel(model)) : null;
}

/** A Session's saved catalog keeps the vendor's own option values; the controls compare them as normalized ids. */
function readSessionCatalogModel(
    model: NonNullable<ReturnType<typeof readSessionModelsState>>['availableModels'][number],
): PreflightModelList['availableModels'][number] {
    return { ...model, modelOptions: normalizeAcpConfigOptionsArray(model.modelOptions) ?? undefined };
}

export function getModelOptionsForPreflightModelList(list: PreflightModelList): readonly ModelOption[] {
    const dynamic = (list.availableModels ?? []).flatMap(model => {
        const option = projectModelOption(model);
        return option ? [option] : [];
    });

    const withDefault: ModelOption[] = [
        { value: 'default', label: getModelLabel('default'), description: '' },
        ...dynamic.filter((m) => m.value !== 'default'),
    ];

    return dedupeModelOptionsByValue(withDefault);
}

function readDynamicSessionModelList(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined) {
    if (!supportsDynamicSessionModelList(agentType)) return null;
    const state = readSessionModelsState(metadata);
    return isSessionModelCatalogForAgent(state, agentType) && state.updatedAt > 0 && Array.isArray(state.availableModels)
        ? state
        : null;
}

export function hasDynamicModelListForSession(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined): boolean {
    return readDynamicSessionModelList(agentType, metadata) !== null;
}

function resolveSessionModelList(
    agentType: AgentType,
    metadata: ComposerOptionsInputV1 | null | undefined,
    context?: SessionModelOptionsContext,
): PreflightModelList | null {
    if (context?.hostedCatalog) {
        const list = context.preflight;
        return isPreflightListCurrentForTarget(context) && list && !list.unavailable ? list : null;
    }
    const sessionList = readDynamicSessionModelList(agentType, metadata);
    const preflight = supportsDynamicSessionModelList(agentType)
        && isPreflightListCurrentForTarget(context ?? {})
        && context?.preflight?.unavailable !== true ? context?.preflight : null;
    const preflightUpdatedAt = context?.preflightUpdatedAt;
    const sessionListIsNewer = sessionList && (
        typeof preflightUpdatedAt !== 'number'
        || !Number.isFinite(preflightUpdatedAt)
        || sessionList.updatedAt > preflightUpdatedAt
    );
    if (preflight && !sessionListIsNewer) return preflight;
    if (!sessionList) return null;
    const availableModels = sessionList.availableModels.map(readSessionCatalogModel);
    // Launch choices can be discovered only by preflight. The live catalog owns the rest.
    const preflightOnly = preflight?.availableModels.filter(model => model.preflightOnly);
    if (preflightOnly?.length) availableModels.push(...preflightOnly);
    return {
        availableModels,
        supportsFreeform: getAgentModelConfig(agentType)?.supportsFreeform === true,
    };
}

export function supportsFreeformModelSelectionForSession(
    agentType: AgentType,
    metadata: ComposerOptionsInputV1 | null | undefined,
    context?: SessionModelOptionsContext,
): boolean {
    if (context?.hostedCatalog) {
        const list = resolveSessionModelList(agentType, metadata, context);
        return list?.failureCause?.code !== CLOUD_MODEL_CATALOG_NOT_PUBLISHED && list?.supportsFreeform === true;
    }
    const modelConfig = getAgentModelConfig(agentType);
    if (modelConfig?.supportsSelection === false) return false;
    return resolveSessionModelList(agentType, metadata, context)?.supportsFreeform
        ?? modelConfig?.supportsFreeform === true;
}

function getModelLabel(mode: ModelMode): string {
    switch (mode) {
        case 'default':
            return t('agentInput.model.useCliSettings');
        case 'gemini-2.5-pro':
            return t('agentInput.geminiModel.gemini25Pro.label');
        case 'gemini-2.5-flash':
            return t('agentInput.geminiModel.gemini25Flash.label');
        case 'gemini-2.5-flash-lite':
            return t('agentInput.geminiModel.gemini25FlashLite.label');
        default:
            return mode;
    }
}

function getModelDescription(mode: ModelMode): string {
    switch (mode) {
        case 'gemini-2.5-pro':
            return t('agentInput.geminiModel.gemini25Pro.description');
        case 'gemini-2.5-flash':
            return t('agentInput.geminiModel.gemini25Flash.description');
        case 'gemini-2.5-flash-lite':
            return t('agentInput.geminiModel.gemini25FlashLite.description');
        default:
            return '';
    }
}

export function getModelOptionsForModes(modes: readonly ModelMode[]): readonly ModelOption[] {
    return modes.map((mode) => ({
        value: mode,
        label: getModelLabel(mode),
        description: getModelDescription(mode),
    }));
}

type BundledModelNames = Parameters<typeof resolveModelDisplayName>[1];
let bundledAgentModelNames: BundledModelNames | undefined;
let bundledProviderModelNames: BundledModelNames | undefined;

/**
 * The App's own name for a model id without the Agent that declared it, as a Usage record or a saved choice can hold
 * it: the bundled Agents' word for it, then the bundled Providers'. Null when neither lists it.
 */
export function findBundledModelName(modelId: string): string | null {
    const unnamed = resolveModelDisplayName({ id: modelId }, []);
    const read = (catalog: BundledModelNames) => {
        const name = resolveModelDisplayName({ id: modelId }, catalog);
        return name !== unnamed && name !== modelId ? name : null;
    };
    bundledAgentModelNames ??= AGENT_IDS.flatMap(agentId => getAgentStaticModels(agentId, { catalogOnly: true }).map(model => ({
        id: model.id, name: model.name, aliases: model.extendedContextModelId ? [model.extendedContextModelId] : undefined,
    })));
    const byAgent = read(bundledAgentModelNames);
    if (byAgent) return byAgent;
    bundledProviderModelNames ??= Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).flatMap(({ definition: { catalog } }) =>
        'staticModels' in catalog ? catalog.staticModels ?? [] : []);
    return read(bundledProviderModelNames);
}

/** What the caller already has as its name, else the App's own, else the id without its Provider path. */
export function resolveBundledStaticModelDisplayName(modelId: string, name?: string | null): string {
    return resolveModelDisplayName({ id: modelId, name: name && name !== modelId ? name : findBundledModelName(modelId) ?? undefined }, []);
}

function getStaticModelOptionsForAgentType(
    agentType: AgentType,
    options: Readonly<{ catalogOnly?: boolean; includeDefault?: boolean }> = {},
): readonly ModelOption[] {
    if (!isBundledAgentId(agentType)) return [];
    const includeDefault = options.includeDefault !== false;
    const seen = new Set<string>(includeDefault ? ['default'] : []);
    const out: ModelOption[] = includeDefault
        ? [{ value: 'default', label: getModelLabel('default'), description: '' }]
        : [];

    for (const model of getAgentStaticModels(agentType, options.catalogOnly ? { catalogOnly: true } : undefined)) {
        const value = typeof model.id === 'string' ? model.id.trim() : '';
        if (!value || seen.has(value)) continue;
        seen.add(value);
        out.push({
            value,
            label: model.name,
            description: typeof model.description === 'string' ? model.description : '',
            ...(model.searchRank === undefined ? {} : { searchRank: model.searchRank }),
            ...(model.upstreamRef ? { upstreamRef: model.upstreamRef } : {}),
            ...(readExtendedContextModelId(model.extendedContextModelId)
                ? { extendedContextModelId: readExtendedContextModelId(model.extendedContextModelId) }
                : {}),
            ...(Array.isArray(model.modelOptions) && model.modelOptions.length > 0 ? { modelOptions: model.modelOptions } : {}),
        });
    }

    return out;
}

export function getModelOptionsForAgentType(agentType: AgentType): readonly ModelOption[] {
    if (!isBundledAgentId(agentType)) return [];
    if (getAgentModelConfig(agentType)?.supportsSelection === false) return [];
    return getStaticModelOptionsForAgentType(agentType);
}

export function getModelOptionsForAgentTypeOrPreflight(params: {
    agentType: AgentType;
    connectedAccountSelected?: boolean;
    preflight: PreflightModelList | null | undefined;
    preflightTargetKey?: string | null;
    currentTargetKey?: string | null;
}): readonly ModelOption[] {
    const current = isPreflightListCurrentForTarget(params);
    if (current && params.preflight?.failureCause?.code === CLOUD_MODEL_CATALOG_NOT_PUBLISHED) {
        return [{ value: 'default', label: t('common.default'), description: '' }];
    }
    if (params.connectedAccountSelected && (!current || params.preflight?.unavailable
        || !isProviderSourceModelCatalogConfidenceUsable(getConnectedAccountModelObservationConfidence(params.preflight?.source)))) {
        return [];
    }
    if (!current) {
        return getModelOptionsForAgentType(params.agentType);
    }
    if (params.preflight?.unavailable === true) {
        // Preserve only concrete catalog facts. The compatibility Default placeholder
        // is not evidence that dynamic discovery found a selectable model.
        return getStaticModelOptionsForAgentType(params.agentType, {
            catalogOnly: true,
            includeDefault: false,
        });
    }
    if (params.preflight && Array.isArray(params.preflight.availableModels)) {
        const preflightOptions = getModelOptionsForPreflightModelList(params.preflight);
        const catalogOptions = getModelOptionsForAgentType(params.agentType);
        return mergeModelOptionsWithCatalog({
            options: preflightOptions,
            catalogOptions,
        });
    }
    return getModelOptionsForAgentType(params.agentType);
}

function resolveModelOptionsForSession(
    agentType: AgentType,
    metadata: ComposerOptionsInputV1 | null | undefined,
    context?: SessionModelOptionsContext,
): readonly ModelOption[] {
    const list = resolveSessionModelList(agentType, metadata, context);
    if (context?.hostedCatalog) {
        return list && list.failureCause?.code !== CLOUD_MODEL_CATALOG_NOT_PUBLISHED
            ? getModelOptionsForPreflightModelList(list)
            : [{ value: 'default', label: t('common.default'), description: '' }];
    }
    const options = getModelOptionsForAgentTypeOrPreflight({ agentType, preflight: list,
        // Session metadata already contains the host's runnable publication;
        // Raw or unavailable preflight observations still need account-aware membership.
        ...(!list || list === context?.preflight ? { connectedAccountSelected: context?.connectedAccountSelected } : {}),
    });
    if (options.length === 0) return options;
    const selectedModelId = context?.selectedModelId === null ? ''
        : context?.selectedModelId || readSelectedModelOverrideId(agentType, metadata);
    const state = readSessionModelsState(metadata);
    if (isSessionModelCatalogForAgent(state, agentType)
        && state.currentModelId === selectedModelId && state.currentModel?.id === selectedModelId) {
        return options;
    }
    return appendRequestedModelOption(options, selectedModelId);
}

export function getSelectableModelIdsForSession(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined, context?: SessionModelOptionsContext): readonly string[] {
    return resolveModelOptionsForSession(agentType, metadata, context).map((option) => option.value);
}

export function isModelSelectableForSession(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined, modelId: string, context?: SessionModelOptionsContext): boolean {
    const normalized = typeof modelId === 'string' ? modelId : '';
    if (!normalized.trim()) return false;
    const options = resolveModelOptionsForSession(agentType, metadata, context);
    if (findModelOptionForEffectiveModelId(options, normalized)) return true;
    if (!supportsFreeformModelSelectionForSession(agentType, metadata, context)) return false;
    if (context?.hostedCatalog) return true;
    const modelConfig = getAgentModelConfig(agentType);
    return modelConfig ? isFreeformModelIdAllowed(modelConfig, normalized) : true;
}

export function getModelOptionsForSession(agentType: AgentType, metadata: ComposerOptionsInputV1 | null | undefined, context?: SessionModelOptionsContext): readonly ModelOption[] {
    return resolveModelOptionsForSession(agentType, metadata, context);
}

/** The controls of a model someone is about to start with, before any Session reports its state. */
export function computeOfferedModelOptionControls(params: Readonly<{
    providerId: string;
    modelOptions: readonly ModelOption[];
    modelId: string;
    optionValues: Readonly<Record<string, string>>;
}>): readonly SessionConfigOptionControl[] | null {
    const model = findModelOptionForEffectiveModelId(params.modelOptions, params.modelId);
    if (!model?.modelOptions?.length) return null;
    return computeAcpConfigOptionControlsForProvider({
        providerId: params.providerId,
        configOptions: model.modelOptions,
        modelScope: { modelId: params.modelId },
        overrides: Object.fromEntries(Object.entries(params.optionValues).map(([optionId, value]) => [optionId, { value }])),
    }) ?? null;
}

/** The option values someone gave a Session, by option id. */
export function readSessionOptionValues(metadata: ComposerOptionsInputV1 | null | undefined): Readonly<Record<string, string>> {
    return Object.fromEntries(Object.entries(resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions: null }))
        .flatMap(([optionId, override]) => typeof override.value === 'string' ? [[optionId, override.value]] : []));
}

/** The selected native model's controls, shared by its picker and Action admission. */
export function computeSessionModelConfigOptionControls(params: Readonly<{
    agentId: string;
    metadata: ComposerOptionsInputV1 | null | undefined;
    modelId: string;
    modelOptions?: readonly ModelOption[];
}>): SessionConfigOptionControl[] | null {
    const model = findModelOptionForEffectiveModelId(
        params.modelOptions ?? getModelOptionsForSession(params.agentId, params.metadata),
        params.modelId,
    );
    const configOptions = model?.modelOptions ?? null;
    const controls = computeSessionConfigOptionControlsFromOverride({
        agentId: params.agentId,
        configOptions,
        overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata: params.metadata, configOptions }),
    });
    if (!controls) return null;
    const sessionControls = computeSessionConfigOptionControls({ agentId: params.agentId, metadata: params.metadata });
    return sessionControls
        ? applySessionConfigOptionOverrideRules(controls, [...sessionControls, ...controls])
        : controls;
}

/**
 * Finds the option matching either its base id or the exact extended-context id
 * declared by that descriptor. Undeclared bracket suffixes are intentionally not
 * treated as model aliases.
 */
export function findModelOptionForEffectiveModelId<T extends Readonly<{
    value: string;
    extendedContextModelId?: string;
}>>(
    options: readonly T[],
    effectiveModelId: string | null | undefined,
): T | null {
    return findCatalogModelOption(options, effectiveModelId, option => option.value);
}

/**
 * The catalog title a Session's Agent gives a model id ("Haiku 4.5" for `claude-haiku-4-5`), or null
 * when the catalog does not know the id. Every surface that names a Session model to a person reads
 * this one lookup instead of printing the id.
 */
/** What a catalog read can say about a model it does not hold in its current rows. */
export type ModelCatalogNames = Readonly<{
    namesPending?: boolean;
    retainedModelName?: (modelId: string) => string | null;
}>;

export function resolveSessionModelLabel(
    agentType: AgentType,
    metadata: ComposerOptionsInputV1 | null | undefined,
    modelId: string | null | undefined,
): string | null {
    const option = findModelOptionForEffectiveModelId(getModelOptionsForSession(agentType, metadata), modelId);
    if (option?.label.trim() && option.label !== option.value) return option.label;
    return readObservedSessionModelOption(agentType, metadata, modelId)?.label ?? option?.label.trim() ?? null;
}

export function resolveCanonicalModelOptionId<T extends Readonly<{
    value: string;
    extendedContextModelId?: string;
}>>(
    options: readonly T[],
    effectiveModelId: string | null | undefined,
    preflight?: PreflightModelList | null,
): string {
    const raw = typeof effectiveModelId === 'string' ? effectiveModelId : '';
    if (!raw.trim()) return raw;
    const matched = findModelOptionForEffectiveModelId(options, raw);
    if (!matched && raw !== 'default' && preflight && preflight.unavailable !== true && !preflight.supportsFreeform) return 'default';
    if (!matched || matched.value === raw || matched.extendedContextModelId === raw) return raw;
    return matched.value;
}

type NativeModelSelectionRefLike = Readonly<{
    modelId: string;
}>;

export function resolveCanonicalNativeModelSelectionRef<Ref extends NativeModelSelectionRefLike>(
    options: readonly Readonly<{ value: string; extendedContextModelId?: string }>[],
    ref: Ref,
): Ref;
export function resolveCanonicalNativeModelSelectionRef(
    options: readonly Readonly<{ value: string; extendedContextModelId?: string }>[],
    ref: null,
): null;
export function resolveCanonicalNativeModelSelectionRef<Ref extends NativeModelSelectionRefLike>(
    options: readonly Readonly<{ value: string; extendedContextModelId?: string }>[],
    ref: Ref | null,
): Ref | null;
export function resolveCanonicalNativeModelSelectionRef<Ref extends NativeModelSelectionRefLike>(
    options: readonly Readonly<{ value: string; extendedContextModelId?: string }>[],
    ref: Ref | null,
): Ref | null {
    if (!ref || !('providerConnectionId' in ref) || ref.providerConnectionId !== null) return ref;
    const modelId = resolveCanonicalModelOptionId(options, ref.modelId);
    return modelId === ref.modelId ? ref : { ...ref, modelId };
}
