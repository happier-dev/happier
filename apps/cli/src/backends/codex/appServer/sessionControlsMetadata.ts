import {
    SESSION_CONFIG_OPTIONS_STATE_KEY,
    SESSION_MODELS_STATE_KEY,
    SESSION_MODES_STATE_KEY,
} from '@happier-dev/agents';
import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import {
    normalizeContextWindowTokens,
    readContextWindowTokensFromModelRecord,
} from '@/backends/modelCapabilities/contextWindowTokens';
import {
    isCodexAppServerFastServiceTier,
    isCodexAppServerSpeedEligible,
} from './speedEligibility';

type JsonRpcClient = Readonly<{
    request: (method: string, params?: unknown) => Promise<unknown>;
}>;

type MetadataSession = Readonly<{
    updateMetadata: (updater: (metadata: Metadata) => Metadata) => Promise<void> | void;
}>;

type SessionControlOption = {
    id: string;
    name: string;
    description?: string;
};

type SessionConfigOptionValue = string | number | boolean | null;

type SessionConfigOption = {
    id: string;
    name: string;
    description?: string;
    type: string;
    currentValue: SessionConfigOptionValue;
    options?: Array<{ value: SessionConfigOptionValue; name: string; description?: string }>;
};

type SessionModelOption = SessionControlOption & Readonly<{
    contextWindowTokens?: number;
    modelOptions?: SessionConfigOption[];
}>;

export type CodexAppServerSessionControlsSnapshot = Readonly<{
    availableModes: SessionControlOption[];
    currentModeId: string | null;
    availableModels: SessionModelOption[];
    modelsObserved: boolean;
    configuredModelId?: string;
    currentModelId: string | null;
    configOptions: SessionConfigOption[];
}>;

type CollaborationModeSelection = Readonly<{
    modeId: string;
    payload: Readonly<{
        mode: string;
        settings: Readonly<{
            model: string;
            reasoning_effort: string | null;
            developer_instructions: null;
        }>;
    }>;
}>;

type CollaborationModeMask = SessionControlOption & Readonly<{
    mode: string;
    model: string | null;
    reasoningEffort: string | null;
}>;

type ModelMask = SessionModelOption & Readonly<{
    isDefault: boolean;
}>;

function normalizeString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeCodexModelDisplayName(value: string): string {
    const normalizedSeparators = value.replace(/[_-]+/g, ' ').trim();
    if (!normalizedSeparators) return value;

    return normalizedSeparators
        .split(/\s+/)
        .map((token) => {
            if (/^gpt$/i.test(token)) return 'GPT';
            if (/^[a-z]+$/.test(token)) {
                return token.charAt(0).toUpperCase() + token.slice(1);
            }
            return token;
        })
        .join(' ');
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readList(value: unknown): { entries: unknown[]; nextCursor: unknown } | null {
    // Codex app-server responses are usually list-like objects with `data`/`items`, but some
    // call sites may pass the JSON-RPC envelope (result wrapper).
    let current: unknown = value;
    for (let depth = 0; depth < 3; depth += 1) {
        if (Array.isArray(current)) return { entries: current, nextCursor: null };
        const record = asRecord(current);
        if (!record) return null;
        const entries = Array.isArray(record.items) ? record.items : record.data;
        if (Array.isArray(entries)) return { entries, nextCursor: record.nextCursor };
        if (record.result === undefined) return null;
        current = record.result;
    }
    return null;
}

function readListEntries(value: unknown): unknown[] | null {
    return readList(value)?.entries ?? null;
}

function normalizeReasoningEffortLabel(value: string): string {
    switch (value) {
        case 'low':
            return 'Low';
        case 'medium':
            return 'Medium';
        case 'high':
            return 'High';
        case 'xhigh':
            return 'XHigh';
        case 'max':
            return 'Max';
        default:
            return value;
    }
}

type ReasoningEffortChoice = Readonly<{
    value: string;
    description?: string;
}>;

function normalizeReasoningEffortChoices(value: unknown): ReasoningEffortChoice[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((entry) => {
            const stringValue = normalizeString(entry);
            if (stringValue) {
                return { value: stringValue } satisfies ReasoningEffortChoice;
            }
            const record = asRecord(entry);
            if (!record) return null;
            const reasoningEffort = normalizeString(record.reasoningEffort)
                ?? normalizeString(record.reasoning_effort)
                ?? normalizeString(record.value)
                ?? normalizeString(record.id);
            if (!reasoningEffort) return null;
            const description = normalizeString(record.description);
            return {
                value: reasoningEffort,
                ...(description ? { description } : {}),
            } satisfies ReasoningEffortChoice;
        })
        .filter((entry): entry is ReasoningEffortChoice => entry !== null);
}

function buildReasoningEffortModelOption(params: Readonly<{
    modelId: string;
    record: Record<string, unknown>;
    currentModelId: string | null;
    currentReasoningEffort?: string | null;
}>): SessionConfigOption | null {
    const supportedReasoningEffortsRaw =
        params.record['supportedReasoningEfforts']
        ?? params.record['supported_reasoning_efforts']
        ?? params.record['supported_reasoning_effort'];
    const values = normalizeReasoningEffortChoices(supportedReasoningEffortsRaw);
    const [firstChoice] = values;
    if (!firstChoice) return null;
    const defaultReasoningEffortRaw =
        params.record['defaultReasoningEffort']
        ?? params.record['default_reasoning_effort'];
    const defaultReasoningEffort = normalizeString(defaultReasoningEffortRaw);
    const currentReasoningEffort = params.modelId === params.currentModelId ? params.currentReasoningEffort : null;
    const currentValue = values.find(({ value }) => value === currentReasoningEffort)?.value
        ?? values.find(({ value }) => value === defaultReasoningEffort)?.value
        ?? firstChoice.value;
    return {
        id: 'reasoning_effort',
        name: 'Thinking',
        type: 'select',
        currentValue,
        options: values.map((value) => ({
            value: value.value,
            name: normalizeReasoningEffortLabel(value.value),
            ...(value.description ? { description: value.description } : {}),
        })),
    };
}

function buildSpeedModelOption(params: Readonly<{
    authMethod?: string | null;
    modelId: string;
    modelRecord: Record<string, unknown>;
    currentModelId: string | null;
    currentServiceTier?: string | null;
}>): SessionConfigOption | null {
    if (!isCodexAppServerSpeedEligible({
        authMethod: params.authMethod,
        modelRecord: params.modelRecord,
    })) return null;
    return {
        id: 'service_tier',
        name: 'Speed',
        type: 'select',
        currentValue: params.modelId === params.currentModelId
            ? (isCodexAppServerFastServiceTier(params.currentServiceTier) ? 'fast' : 'standard')
            : 'standard',
        options: [
            { value: 'standard', name: 'Standard' },
            { value: 'fast', name: 'Fast' },
        ],
    };
}

function normalizeSessionModelMasks(params: Readonly<{
    value: unknown;
    authMethod?: string | null;
    currentModelId: string | null;
    currentReasoningEffort?: string | null;
    currentServiceTier?: string | null;
}>): ModelMask[] {
    const out: ModelMask[] = [];
    for (const entry of readListEntries(params.value) ?? []) {
        const record = asRecord(entry);
        if (!record) continue;
        const id = normalizeString(record.id) ?? normalizeString(record.slug);
        const rawName = normalizeString(record.displayName) ?? normalizeString(record.name) ?? normalizeString(record.label) ?? id;
        const name = rawName ? normalizeCodexModelDisplayName(rawName) : null;
        if (!id || !name) continue;
        const description = normalizeString(record.description)
            ?? (() => {
                const reasoningEffort = normalizeString(record.reasoning_effort);
                return reasoningEffort ? `Reasoning effort: ${reasoningEffort}` : null;
            })();
        const contextWindowTokens = readContextWindowTokensFromModelRecord(record);
        const reasoningOption = buildReasoningEffortModelOption({
            modelId: id,
            record,
            currentModelId: params.currentModelId,
            currentReasoningEffort: params.currentReasoningEffort,
        });
        const speedOption = buildSpeedModelOption({
            authMethod: params.authMethod,
            modelId: id,
            modelRecord: record,
            currentModelId: params.currentModelId,
            currentServiceTier: params.currentServiceTier,
        });
        const modelOptions = [reasoningOption, speedOption]
            .filter((option): option is SessionConfigOption => option !== null);
        out.push({
            id,
            name,
            ...(description ? { description } : {}),
            ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
            ...(modelOptions.length > 0 ? { modelOptions } : {}),
            isDefault: record.default === true || record.isDefault === true || record.selected === true || record.current === true,
        });
    }
    return out;
}

function normalizeCollaborationModeMasks(value: unknown): CollaborationModeMask[] {
    const out: CollaborationModeMask[] = [];
    for (const entry of readListEntries(value) ?? []) {
        const record = asRecord(entry);
        if (!record) continue;
        const id = normalizeString(record.id) ?? normalizeString(record.slug) ?? normalizeString(record.mode);
        const mode = normalizeString(record.mode) ?? id;
        const name = normalizeString(record.displayName) ?? normalizeString(record.name) ?? normalizeString(record.label) ?? id;
        if (!id || !mode || !name) continue;
        const description = normalizeString(record.description)
            ?? (mode === 'plan' || id === 'plan' ? 'Think first' : null);
        out.push({
            id,
            mode,
            name,
            model: normalizeString(record.model),
            reasoningEffort: normalizeString(record.reasoning_effort),
            ...(description ? { description } : {}),
        });
    }
    return out;
}

function resolveCurrentId(
    value: unknown,
    options: readonly SessionControlOption[],
    params?: Readonly<{ fallbackToFirst?: boolean }>,
): string | null {
    for (const entry of readListEntries(value) ?? []) {
        const record = asRecord(entry);
        if (!record) continue;
        const id = normalizeString(record.id) ?? normalizeString(record.slug);
        if (!id) continue;
        if (record.default === true || record.isDefault === true || record.selected === true || record.current === true) {
            return id;
        }
    }
    return params?.fallbackToFirst === true ? options[0]?.id ?? null : null;
}

function resolveCodexCurrentCollaborationModeId(
    modesResponse: unknown,
    availableModes: readonly SessionControlOption[],
): string | null {
    if (availableModes.length === 0) return null;
    const explicit = resolveCurrentId(modesResponse, availableModes);
    if (explicit) return explicit;
    const defaultEntry = availableModes.find((entry) => entry.id === 'default');
    if (defaultEntry) return defaultEntry.id;
    return availableModes[0]?.id ?? null;
}

function hasGenericSessionModesState(value: unknown, provider: string): value is {
    v: 1;
    provider: string;
    updatedAt: number;
    currentModeId: string;
    availableModes: SessionControlOption[];
} {
    const record = asRecord(value);
    if (!record) return false;
    if (record.v !== 1) return false;
    if (record.provider !== provider) return false;
    if (!(typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt))) return false;
    if (typeof record.currentModeId !== 'string') return false;
    if (!Array.isArray(record.availableModes)) return false;
    return true;
}

function hasGenericSessionModelsState(value: unknown, provider: string): value is {
    v: 1;
    provider: string;
    updatedAt: number;
    currentModelId: string;
    availableModels: SessionModelOption[];
} {
    const record = asRecord(value);
    if (!record) return false;
    if (record.v !== 1) return false;
    if (record.provider !== provider) return false;
    if (!(typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt))) return false;
    if (typeof record.currentModelId !== 'string') return false;
    if (!Array.isArray(record.availableModels)) return false;
    return true;
}

function hasGenericSessionConfigOptionsState(value: unknown, provider: string): value is {
    v: 1;
    provider: string;
    updatedAt: number;
    configOptions: SessionConfigOption[];
} {
    const record = asRecord(value);
    if (!record) return false;
    if (record.v !== 1) return false;
    if (record.provider !== provider) return false;
    if (!(typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt))) return false;
    if (!Array.isArray(record.configOptions)) return false;
    return true;
}

export function resolveCodexAppServerCollaborationModeSelection(params: Readonly<{
    modesResponse: unknown;
    modelsResponse?: unknown;
    modeId: string;
    currentModelId: string | null;
}>): CollaborationModeSelection | null {
    const requestedModeId = normalizeString(params.modeId);
    if (!requestedModeId) return null;
    const match = normalizeCollaborationModeMasks(params.modesResponse).find((entry) => entry.id === requestedModeId);
    if (!match) return null;
    const modelMasks = normalizeSessionModelMasks({
        value: params.modelsResponse,
        currentModelId: params.currentModelId,
    });
    const fallbackModelId = modelMasks.find((entry) => entry.isDefault)?.id
        ?? resolveCurrentId(params.modelsResponse, modelMasks, { fallbackToFirst: true });
    const model = match.model ?? params.currentModelId ?? fallbackModelId;
    if (!model) return null;
    return {
        modeId: match.id,
        payload: {
            mode: match.mode,
            settings: {
                model,
                reasoning_effort: match.reasoningEffort,
                developer_instructions: null,
            },
        },
    };
}

export async function readCodexAppServerSessionControls(params: Readonly<{
    client: JsonRpcClient;
    authMethod?: string | null;
    configuredModelCwd?: string;
    currentModeId?: string | null;
    currentModelId?: string | null;
    currentReasoningEffort?: string | null;
    currentServiceTier?: string | null;
}>): Promise<CodexAppServerSessionControlsSnapshot> {
    // Best-effort: Codex app-server endpoints can be feature-gated or versioned. If one endpoint is
    // unavailable, still return whatever we can (most importantly the model list + options).
    const [modesSettled, modelsSettled, configSettled] = await Promise.allSettled([
        params.client.request('collaborationMode/list', {}),
        params.client.request('model/list', {}),
        params.configuredModelCwd !== undefined
            ? params.client.request('config/read', { cwd: params.configuredModelCwd, includeLayers: false })
            : undefined,
    ]);
    const modesResponse = modesSettled.status === 'fulfilled' ? modesSettled.value : null;
    const modelsResponse = modelsSettled.status === 'fulfilled' ? modelsSettled.value : null;
    const configResponse = configSettled.status === 'fulfilled' ? asRecord(configSettled.value) : null;
    const config = asRecord(configResponse?.config);
    const configuredModelId = normalizeString(config?.model);
    const configuredEffort = normalizeString(config?.model_reasoning_effort);
    const configuredEffortModelId = configuredModelId ?? (configuredEffort ? resolveCurrentId(modelsResponse, []) : null);
    const modelIdForOptions = params.currentModelId ?? configuredEffortModelId;

    const availableModesWithMasks = normalizeCollaborationModeMasks(modesResponse);
    const availableModes = availableModesWithMasks.map(({ id, name, description }) => ({
        id,
        name,
        ...(description ? { description } : {}),
    }));
    const currentModeId = availableModes.some((entry) => entry.id === params.currentModeId)
        ? params.currentModeId ?? null
        : resolveCodexCurrentCollaborationModeId(modesResponse, availableModes);
    const availableModels = normalizeSessionModelMasks({
        value: modelsResponse,
        authMethod: params.authMethod,
        currentModelId: modelIdForOptions,
        currentReasoningEffort: params.currentReasoningEffort
            ?? (modelIdForOptions === configuredEffortModelId ? configuredEffort : null),
        currentServiceTier: params.currentServiceTier,
    }).map(({ isDefault, ...entry }) => entry);
    const currentModelId = availableModels.some((entry) => entry.id === params.currentModelId)
        ? params.currentModelId ?? null
        : resolveCurrentId(modelsResponse, availableModels, { fallbackToFirst: true });
    const modelList = readList(modelsResponse);
    const modelsObserved = modelList !== null && (modelList.entries.length === 0 || availableModels.length > 0);
    // The picker can show a partial list, but absence from the first page cannot justify a warning.
    const catalogComplete = modelsObserved && modelList?.nextCursor == null;

    return {
        availableModes,
        currentModeId,
        availableModels,
        modelsObserved,
        ...(configuredModelId && catalogComplete ? { configuredModelId } : {}),
        currentModelId,
        configOptions: [],
    };
}

export async function publishCodexAppServerSessionControlsMetadata(params: Readonly<{
    client: JsonRpcClient;
    session: MetadataSession;
    provider?: string;
    updatedAt?: number;
    authMethod?: string | null;
    currentModeId?: string | null;
    currentModelId?: string | null;
    currentReasoningEffort?: string | null;
    currentServiceTier?: string | null;
    shouldPublish?: () => boolean;
}>): Promise<void> {
    const provider = normalizeString(params.provider) ?? 'codex';
    const updatedAt = typeof params.updatedAt === 'number' && Number.isFinite(params.updatedAt)
        ? Math.trunc(params.updatedAt)
        : Date.now();

    const {
        availableModes,
        currentModeId,
        availableModels,
        modelsObserved,
        currentModelId,
        configOptions,
    } = await readCodexAppServerSessionControls({
        client: params.client,
        authMethod: params.authMethod,
        currentModeId: params.currentModeId,
        currentModelId: params.currentModelId,
        currentReasoningEffort: params.currentReasoningEffort,
        currentServiceTier: params.currentServiceTier,
    });

    if (params.shouldPublish?.() === false) return;
    if (!modelsObserved) {
        logger.infoFile('[CodexAppServer] Model discovery failed; retaining the previous model catalog');
    }

    await Promise.resolve(params.session.updateMetadata((metadata) => ({
        ...metadata,
        [SESSION_MODES_STATE_KEY]: (() => {
            const existing = (metadata as Record<string, unknown>)[SESSION_MODES_STATE_KEY];
            if (!(availableModes.length > 0)) {
                // If the probe produced no usable items, keep the last known-good state if present;
                // otherwise publish an empty placeholder so the UI can show a loading state.
                if (hasGenericSessionModesState(existing, provider)) return existing;
                return {
                    v: 1,
                    provider,
                    updatedAt,
                    currentModeId: normalizeString(params.currentModeId) ?? 'default',
                    availableModes: [],
                };
            }
            return {
                v: 1,
                provider,
                updatedAt,
                currentModeId: currentModeId ?? normalizeString(params.currentModeId) ?? 'default',
                availableModes,
            };
        })(),
        [SESSION_MODELS_STATE_KEY]: (() => {
            const existing = (metadata as Record<string, unknown>)[SESSION_MODELS_STATE_KEY];
            if (!modelsObserved) {
                if (hasGenericSessionModelsState(existing, provider)) return existing;
                return undefined;
            }
            return {
                v: 1,
                provider,
                updatedAt,
                currentModelId: currentModelId ?? normalizeString(params.currentModelId) ?? 'default',
                availableModels,
            };
        })(),
        [SESSION_CONFIG_OPTIONS_STATE_KEY]: (() => {
            const existing = (metadata as Record<string, unknown>)[SESSION_CONFIG_OPTIONS_STATE_KEY];
            if (!modelsObserved) {
                if (hasGenericSessionConfigOptionsState(existing, provider)) return existing;
                return {
                    v: 1,
                    provider,
                    updatedAt,
                    configOptions: [],
                };
            }
            return {
                v: 1,
                provider,
                updatedAt,
                configOptions,
            };
        })(),
    })));
}

export async function publishCodexAppServerRuntimeModelContextWindowMetadata(params: Readonly<{
    session: MetadataSession;
    provider?: string;
    updatedAt?: number;
    currentModelId?: string | null;
    contextWindowTokens: number;
}>): Promise<void> {
    const provider = normalizeString(params.provider) ?? 'codex';
    const currentModelId = normalizeString(params.currentModelId);
    const contextWindowTokens = normalizeContextWindowTokens(params.contextWindowTokens);
    if (!currentModelId || contextWindowTokens === undefined) {
        return;
    }

    await Promise.resolve(params.session.updateMetadata((metadata) => {
        const existing = (metadata as Record<string, unknown>)[SESSION_MODELS_STATE_KEY];
        const existingState = hasGenericSessionModelsState(existing, provider) ? existing : null;
        const existingModels = existingState?.availableModels ?? [];
        const nextCurrentModelId = currentModelId;
        let didChange = existingState?.currentModelId !== nextCurrentModelId;
        let sawCurrentModel = false;

        const nextAvailableModels = existingModels.map((model) => {
            if (!model || typeof model !== 'object') return model;
            if (model.id !== currentModelId) return model;
            sawCurrentModel = true;
            if (model.contextWindowTokens === contextWindowTokens) {
                return model;
            }
            didChange = true;
            return {
                ...model,
                contextWindowTokens,
            };
        });

        if (!sawCurrentModel) {
            didChange = true;
            nextAvailableModels.push({
                id: currentModelId,
                name: normalizeCodexModelDisplayName(currentModelId),
                contextWindowTokens,
            });
        }

        if (!didChange) {
            return metadata;
        }

        return {
            ...metadata,
            [SESSION_MODELS_STATE_KEY]: {
                v: 1,
                provider,
                // Current-model telemetry is not a new model-list observation.
                updatedAt: existingState?.updatedAt ?? 0,
                currentModelId: nextCurrentModelId,
                availableModels: nextAvailableModels,
            },
        };
    }));
}
