import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { findCurrentSessionModel } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { findReasoningEffortOption, PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { areSameAgentRoutingIdentity } from '../../agentRoutingIdentity.js';
import { readAcpConfigOptionIntentFromMetadata } from '../state/metadataReaders.js';
import { LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY, SESSION_CONFIG_OPTION_OVERRIDES_KEY } from '../state/bindings/metadataKeys.js';
import {
    LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY,
    LEGACY_ACP_SESSION_MODES_STATE_KEY,
    readMetadataAliasValue,
    readSessionModelsMetadata,
    SESSION_CONFIG_OPTIONS_STATE_KEY,
    SESSION_MODES_STATE_KEY,
} from './metadataKeys.js';

import {
    SessionOptionOverrideRuleSchema,
    VENDOR_PERMISSION_MODE_CONFIG_CATEGORY,
    parseSessionConfigOptionsState,
    parseSessionConfigOptionOverridesState,
    parseSessionModelsState,
    parseSessionModesState,
} from './configOptionSchema.js';

export type SessionConfigOptionValueId = string;

function normalizeValueId(raw: unknown): SessionConfigOptionValueId | null {
    if (typeof raw === 'string') {
        return raw;
    }
    if (typeof raw === 'boolean') return raw ? 'true' : 'false';
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
    return null;
}

export type SessionConfigOptionSelectOption = Readonly<{
    value: SessionConfigOptionValueId;
    name: string;
    description?: string;
}>;

function hasDuplicateConfigOptionValues(options: readonly SessionConfigOptionSelectOption[]): boolean {
    const values = new Set<string>();
    return options.some((option) => {
        if (values.has(option.value)) return true;
        values.add(option.value);
        return false;
    });
}

export type SessionConfigOptionSelectGroup = Readonly<{
    id: string;
    name: string;
    options: readonly SessionConfigOptionSelectOption[];
}>;

/**
 * Producer-declared rule carried on a boolean option: while that option is effectively on,
 * `optionIds` are not user-controllable and — when `forcedValue` is present — the agent
 * actually runs them at that value. The agent owns this fact (Claude's `ultracode` runs
 * `reasoning_effort` at `xhigh`); the UI only renders it.
 */
export type SessionConfigOptionOverrideRule = Readonly<{
    optionIds: readonly string[];
    forcedValue?: SessionConfigOptionValueId;
}>;

export type SessionConfigOption = Readonly<{
    id: string;
    name: string;
    description?: string;
    category?: string;
    type: string;
    currentValue: SessionConfigOptionValueId | null;
    options?: readonly SessionConfigOptionSelectOption[];
    groups?: readonly SessionConfigOptionSelectGroup[];
    overridesWhenOn?: SessionConfigOptionOverrideRule;
}>;

export type SessionConfigOptionControl = Readonly<{
    option: SessionConfigOption;
    requestedValue?: SessionConfigOptionValueId;
    /** The user's stored intent. Never coerced by an override — it is what resumes when the override lifts. */
    effectiveValue: SessionConfigOptionValueId | null;
    isPending: boolean;
    /** Set when another effectively-on boolean option overrides this one (e.g. ultracode). */
    disabled?: boolean;
    disabledByOptionName?: string;
    /**
     * The value the agent is ACTUALLY running while `disabled` — a separate display channel so
     * the control can show the truth without overwriting `effectiveValue`. Only set when the
     * forced value is one of this option's own choices; otherwise the control dims with nothing
     * highlighted rather than pointing at a segment that does not exist.
     */
    overriddenEffectiveValue?: SessionConfigOptionValueId;
    /**
     * Set on a `category: model` control while its native model selector is replaced by a model surface:
     * which side of that selector the producer's array puts it on (a provider before it, a fast toggle after).
     * The array order is the producer's priority; the surface places the control beside the model accordingly.
     */
    modelPlacement?: 'before' | 'after';
}>;

/**
 * The single validator for config option override rules.
 *
 * The metadata path already parses the rule through `SessionOptionOverrideRuleSchema`, but the
 * free-form paths — `normalizeAcpConfigOptionsArray` and the provider control builder — have no
 * other validator, so a hand-rolled restatement of the contract here meant the same rule could be
 * accepted on one path and rejected on the other. Delegating keeps the UI from ever holding a rule
 * the strict owner-metadata envelope would refuse to persist.
 */
function normalizeOverrideRule(raw: unknown): SessionConfigOptionOverrideRule | undefined {
    const parsed = SessionOptionOverrideRuleSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
}

export function resolveSessionConfigOptionChoices(option: SessionConfigOption): readonly SessionConfigOptionSelectOption[] {
    if (isBooleanConfigOptionType(option.type)) {
        const { offValue, onValue } = resolveBooleanConfigOptionToggleValues(option);
        return [
            option.options?.find(choice => choice.value === offValue) ?? { value: offValue, name: 'Off' },
            option.options?.find(choice => choice.value === onValue) ?? { value: onValue, name: 'On' },
        ];
    }
    return option.options ?? option.groups?.flatMap((group) => group.options) ?? [];
}

export function findModelOptionForEffectiveModelId<T extends Readonly<{ extendedContextModelId?: string }>>(
    options: readonly T[],
    effectiveModelId: string | null | undefined,
    readId: (option: T) => string,
): T | null {
    if (!effectiveModelId?.trim()) return null;
    const exact = options.find(option => readId(option) === effectiveModelId);
    if (exact) return exact;
    const extendedContext = options.find(option => option.extendedContextModelId === effectiveModelId);
    if (extendedContext) return extendedContext;

    // Pi accepts unqualified ids when the advertised catalog has one matching suffix.
    if (effectiveModelId.includes('/')) return null;
    let match: T | null = null;
    for (const option of options) {
        const id = readId(option);
        const separator = id.indexOf('/');
        if (separator <= 0 || id.slice(separator + 1) !== effectiveModelId) continue;
        if (match) return null;
        match = option;
    }
    return match;
}

/**
 * While an overriding boolean option is effectively on, its declared targets become
 * non-interactive and — when the producer declared a forced value — advertise the value the
 * agent is really running. Keyed by a `Map` because option ids are agent-supplied: a plain
 * object literal would resolve `toString`/`constructor` off `Object.prototype` and disable
 * (or crash on) an option that declared no rule at all.
 */
export function applySessionConfigOptionOverrideRules(
    controls: SessionConfigOptionControl[],
    ruleControls: readonly SessionConfigOptionControl[] = controls,
): SessionConfigOptionControl[] {
    const overriddenBy = new Map<string, Readonly<{
        name: string;
        forcedValue?: SessionConfigOptionValueId;
    }>>();
    for (const control of ruleControls) {
        const rule = control.option.overridesWhenOn;
        if (!rule || !isBooleanConfigOptionType(control.option.type)) continue;
        if (!resolveBooleanConfigOptionValue(control.option, control.effectiveValue)) continue;
        for (const target of rule.optionIds) {
            overriddenBy.set(target, {
                name: control.option.name,
                ...(rule.forcedValue ? { forcedValue: rule.forcedValue } : {}),
            });
        }
    }
    if (overriddenBy.size === 0) return controls;
    return controls.map((control) => {
        const applied = overriddenBy.get(control.option.id);
        if (!applied) return control;
        const forcedValue = applied.forcedValue;
        const forcedIsRenderable = forcedValue !== undefined
            && resolveSessionConfigOptionChoices(control.option).some((choice) => choice.value === forcedValue);
        return {
            ...control,
            disabled: true,
            disabledByOptionName: applied.name,
            ...(forcedIsRenderable ? { overriddenEffectiveValue: forcedValue } : {}),
        };
    });
}

function resolveRequestedValue(
    option: SessionConfigOption,
    rawValue: unknown,
): SessionConfigOptionValueId | undefined {
    const requestedValue = normalizeValueId(rawValue);
    if (requestedValue === null) return undefined;
    const choices = option.options ?? option.groups?.flatMap((group) => group.options);
    if (choices?.length) {
        return choices.some((entry) => entry.value === requestedValue)
            ? requestedValue
            : undefined;
    }
    return requestedValue;
}

export function normalizeAcpConfigOptionsArray(raw: unknown): SessionConfigOption[] | null {
    if (!Array.isArray(raw)) return null;
    if (raw.length === 0) return [];

    const parsed: SessionConfigOption[] = [];
    type RawConfigOptionChoice = Record<string, unknown>;
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id : '';
        const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name : '';
        const type = typeof rec.type === 'string' ? rec.type.trim() : '';
        if (!id || !name || !type) continue;

        const currentValue = normalizeValueId(rec.currentValue);
        if (currentValue === null && (rec.currentValue !== null || (type !== 'select' && type !== 'enum'))) continue;

        const options = Array.isArray(rec.options)
            ? rec.options
                .filter((option: unknown): option is RawConfigOptionChoice =>
                    Boolean(option && typeof option === 'object' && !Array.isArray(option))
                )
                .map((option: RawConfigOptionChoice) => {
                    const value = normalizeValueId(option.value);
                    const optionName = typeof option.name === 'string' && option.name.trim() ? option.name : '';
                    if (value === null || !optionName) return null;
                    const description = typeof option.description === 'string' ? option.description : undefined;
                    return { value, name: optionName, ...(description === undefined ? {} : { description }) };
                })
                .filter(
                    (option: NonNullable<SessionConfigOption['options']>[number] | null): option is NonNullable<SessionConfigOption['options']>[number] =>
                        option !== null
                )
            : undefined;

        const groups: SessionConfigOptionSelectGroup[] | undefined = Array.isArray(rec.groups)
            ? rec.groups.map((group: unknown): SessionConfigOptionSelectGroup | null => {
                if (!group || typeof group !== 'object' || Array.isArray(group)) return null;
                const groupRecord = group as Record<string, unknown>;
                const groupId = typeof groupRecord.id === 'string' && groupRecord.id.trim().length > 0 ? groupRecord.id : '';
                const groupName = typeof groupRecord.name === 'string' && groupRecord.name.trim() ? groupRecord.name : '';
                if (!groupId || !groupName || !Array.isArray(groupRecord.options)) return null;
                const groupOptions: SessionConfigOptionSelectOption[] = groupRecord.options.map((choice: unknown): SessionConfigOptionSelectOption | null => {
                    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return null;
                    const choiceRecord = choice as RawConfigOptionChoice;
                    const value = normalizeValueId(choiceRecord.value);
                    const choiceName = typeof choiceRecord.name === 'string' && choiceRecord.name.trim() ? choiceRecord.name : '';
                    if (value === null || !choiceName) return null;
                    const choiceDescription = typeof choiceRecord.description === 'string' ? choiceRecord.description : undefined;
                    return { value, name: choiceName, ...(choiceDescription === undefined ? {} : { description: choiceDescription }) };
                }).filter((choice: SessionConfigOptionSelectOption | null): choice is SessionConfigOptionSelectOption => choice !== null);
                return groupOptions.length > 0 ? { id: groupId, name: groupName, options: groupOptions } : null;
            }).filter((group): group is SessionConfigOptionSelectGroup => group !== null)
            : undefined;

        if (currentValue === null && !options?.length && !groups?.length) continue;

        const description = typeof rec.description === 'string' ? rec.description : undefined;
        const category = typeof rec.category === 'string' ? rec.category : undefined;
        const overridesWhenOn = normalizeOverrideRule(rec.overridesWhenOn);
        parsed.push({
            id,
            name,
            type,
            currentValue,
            ...(description === undefined ? {} : { description }),
            ...(category === undefined ? {} : { category }),
            ...(options && options.length > 0 ? { options } : {}),
            ...(groups && groups.length > 0 ? { groups } : {}),
            ...(overridesWhenOn ? { overridesWhenOn } : {}),
        } satisfies SessionConfigOption);
    }

    return parsed.length > 0 ? parsed : null;
}

export function isBooleanConfigOptionType(type: string): boolean {
    return type === 'boolean' || type === 'bool' || type === 'toggle';
}

export function resolveBooleanConfigOptionToggleValues(option: SessionConfigOption): Readonly<{
    offValue: SessionConfigOptionValueId;
    onValue: SessionConfigOptionValueId;
}> {
    const optionValues = Array.isArray(option.options)
        ? option.options
            .map((entry) => normalizeValueId(entry.value))
            .filter((value): value is SessionConfigOptionValueId => value !== null)
        : [];

    if (optionValues.length >= 2) {
        return {
            offValue: optionValues[0],
            onValue: optionValues[1],
        };
    }

    return {
        offValue: 'false',
        onValue: 'true',
    };
}

export function resolveBooleanConfigOptionValue(option: SessionConfigOption, value: SessionConfigOptionValueId | null): boolean {
    const { onValue } = resolveBooleanConfigOptionToggleValues(option);
    return value === onValue;
}

export function resolveBooleanConfigOptionNextValue(option: SessionConfigOption, enabled: boolean): SessionConfigOptionValueId {
    const { offValue, onValue } = resolveBooleanConfigOptionToggleValues(option);
    return enabled ? onValue : offValue;
}

/**
 * Un-normalized input accepted by the control builder: a `SessionConfigOption` already
 * satisfies it, and so does a freshly schema-parsed published shape whose values are still
 * `string | number | boolean | null`. The builder is the single normalizer for both.
 */
export type SessionConfigOptionInput = Readonly<{
    id: string;
    name: string;
    description?: string;
    category?: string;
    type: string;
    currentValue: unknown;
    options?: ReadonlyArray<{
        value: unknown;
        name: string;
        description?: string;
    }>;
    groups?: ReadonlyArray<{
        id: string;
        name: string;
        options: ReadonlyArray<{
            value: unknown;
            name: string;
            description?: string;
        }>;
    }>;
    /** Producer-declared; normalized here so a zod-parsed shape and a typed one both work. */
    overridesWhenOn?: unknown;
}>;

type ModelDescriptorWithConfigOptions = Readonly<{
    modelOptions?: ReadonlyArray<SessionConfigOptionInput>;
}>;

/** An Agent without its own mode list publishes its Session mode as this option. */
export function isSessionModeConfigOptionId(id: string): boolean {
    return id === 'mode';
}

function buildSessionConfigOptionControls(params: Readonly<{
    configOptions: ReadonlyArray<SessionConfigOptionInput>;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
    hideModeOption: boolean;
    hideModelOption: boolean;
    modelConfigOptionId?: string | null;
    modelReasoningEffort?: Readonly<{ currentValue: SessionConfigOptionValueId | null; active: boolean }>;
    modelDescriptors?: ReadonlyArray<ModelDescriptorWithConfigOptions> | null;
}>): SessionConfigOptionControl[] | null {
    // Scope is a producer fact, not a category/name heuristic or the draft selection.
    const modelScopedIds = new Set(params.modelDescriptors?.flatMap((model) => model.modelOptions?.map((option) => option.id) ?? []) ?? []);
    if (modelScopedIds.has(PROVIDER_REASONING_EFFORT_OPTION_ID)) {
        const nativeEffortId = findReasoningEffortOption(params.configOptions)?.id;
        if (typeof nativeEffortId === 'string') modelScopedIds.add(nativeEffortId);
    }

    const controls: SessionConfigOptionControl[] = [];
    const idCounts = new Map<string, number>();
    for (const entry of params.configOptions) {
        if (typeof entry.id === 'string' && entry.id.trim().length > 0) {
            idCounts.set(entry.id, (idCounts.get(entry.id) ?? 0) + 1);
        }
    }

    const replacedSelectorId = params.hideModelOption && params.modelConfigOptionId
        && params.configOptions.some((entry) => entry.id === params.modelConfigOptionId)
        ? params.modelConfigOptionId
        : null;
    let selectorPassed = false;

    for (const entry of normalizeAcpConfigOptionsArray(params.configOptions) ?? []) {
        const id = entry.id;
        const name = entry.name;
        const type = entry.type.trim();
        if (!id || !name || !type || idCounts.get(id) !== 1) continue;

        if (entry.category === VENDOR_PERMISSION_MODE_CONFIG_CATEGORY) continue;
        if (params.hideModeOption && isSessionModeConfigOptionId(id)) continue;
        if (params.hideModelOption && id === params.modelConfigOptionId) {
            selectorPassed = true;
            continue;
        }
        if (modelScopedIds.has(id)) continue;

        const modelEffort = id === PROVIDER_REASONING_EFFORT_OPTION_ID ? params.modelReasoningEffort : undefined;
        const currentValue = modelEffort ? modelEffort.currentValue : entry.currentValue;

        const options = entry.options ?? [];
        const groups = entry.groups ?? [];
        const groupedChoices = groups.flatMap((group) => group.options);
        // The canonical ACP projection retains display groups alongside their flat selection index.
        if (options.length > 0 && groups.length > 0 && (
            options.length !== groupedChoices.length
            || options.some((choice, index) => choice.value !== groupedChoices[index]?.value)
        )) continue;
        if (new Set(groups.map((group) => group.id)).size !== groups.length) continue;
        const choices = options.length > 0 ? options : groups.flatMap((group) => group.options);
        if (hasDuplicateConfigOptionValues(choices)) continue;

        const description = entry.description;
        const overridesWhenOn = normalizeOverrideRule(entry.overridesWhenOn);
        const option: SessionConfigOption = {
            id,
            name,
            type,
            currentValue,
            ...(description === undefined ? {} : { description }),
            ...(entry.category === undefined ? {} : { category: entry.category }),
            ...(options.length > 0 ? { options } : {}),
            ...(groups.length > 0 ? { groups } : {}),
            ...(overridesWhenOn ? { overridesWhenOn } : {}),
        };

        const requestedValue = resolveRequestedValue(option, params.overrides?.[id]?.value);
        // The picker keeps the intended value separately from the active model's observation.
        const displayedCurrent = modelEffort && requestedValue === undefined ? null : currentValue;
        const effectiveValue = requestedValue ?? displayedCurrent;
        const isPending = requestedValue !== undefined && requestedValue !== currentValue && (modelEffort?.active ?? true);

        controls.push({
            option: displayedCurrent === currentValue ? option : { ...option, currentValue: displayedCurrent },
            ...(replacedSelectorId !== null && entry.category === 'model'
                ? { modelPlacement: selectorPassed ? 'after' as const : 'before' as const }
                : {}),
            ...(requestedValue !== undefined ? { requestedValue } : {}),
            effectiveValue,
            isPending,
        });
    }

    return controls.length > 0 ? applySessionConfigOptionOverrideRules(controls) : null;
}

/**
 * Sole reader of a session's published config-option override state.
 *
 * Both the agent-wide config-option controls and the model-scoped controls rendered in-session
 * (Thinking / Ultracode) resolve their effective value from this one map — a second reader would
 * let the same session disagree with itself about whether an option is on.
 */
export function resolveSessionConfigOptionOverridesFromMetadata(params: Readonly<{
    metadata: ComposerOptionsInputV1 | null | undefined;
    configOptions: ReadonlyArray<Readonly<{ id?: unknown }>> | null | undefined;
}>): Record<string, Readonly<{ value: unknown }>> {
    const metadataRecord = params.metadata ?? {};
    const parsedOverrides = parseSessionConfigOptionOverridesState(
        readMetadataAliasValue(metadataRecord, SESSION_CONFIG_OPTION_OVERRIDES_KEY, LEGACY_ACP_CONFIG_OPTION_OVERRIDES_KEY),
    );
    const overrides: Record<string, Readonly<{ value: unknown }>> = { ...(parsedOverrides?.overrides ?? {}) };
    for (const option of params.configOptions ?? []) {
        const optionId = typeof option.id === 'string' && option.id.trim().length > 0 ? option.id : '';
        if (!optionId) continue;
        const intent = readAcpConfigOptionIntentFromMetadata(metadataRecord, optionId);
        if (intent) {
            overrides[optionId] = { value: intent.value };
        }
    }
    return overrides;
}

function readAgentSessionConfigOptions(agentId: string, metadata: ComposerOptionsInputV1 | null | undefined) {
    const state = parseSessionConfigOptionsState(
        readMetadataAliasValue(metadata ?? {}, SESSION_CONFIG_OPTIONS_STATE_KEY, LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY),
    );
    return state && areSameAgentRoutingIdentity(state.agentId, agentId) ? state : null;
}

export function readSessionReasoningEffortConfigOptionId(
    agentId: string,
    metadata: ComposerOptionsInputV1 | null | undefined,
): string | undefined {
    return findReasoningEffortOption(readAgentSessionConfigOptions(agentId, metadata)?.configOptions ?? [])?.id;
}

export function computeSessionConfigOptionControls(params: {
    agentId: string;
    metadata: ComposerOptionsInputV1 | null | undefined;
    modelDescriptors?: ReadonlyArray<ModelDescriptorWithConfigOptions> | null;
}): SessionConfigOptionControl[] | null {
    const state = readAgentSessionConfigOptions(params.agentId, params.metadata);
    if (!state?.configOptions.length) return null;

    const sessionModes = parseSessionModesState(
        readMetadataAliasValue(params.metadata ?? {}, SESSION_MODES_STATE_KEY, LEGACY_ACP_SESSION_MODES_STATE_KEY),
    );
    const hasDedicatedModeControl = !!sessionModes?.availableModes.length && areSameAgentRoutingIdentity(sessionModes.agentId, params.agentId);

    const sessionModels = parseSessionModelsState(
        readSessionModelsMetadata(params.metadata),
    );
    const modelDescriptors = sessionModels && areSameAgentRoutingIdentity(sessionModels.agentId, params.agentId)
        ? sessionModels.availableModels : null;

    const overrides = resolveSessionConfigOptionOverridesFromMetadata({
        metadata: params.metadata,
        configOptions: state.configOptions,
    });
    return buildSessionConfigOptionControls({
        configOptions: state.configOptions,
        overrides,
        hideModeOption: hasDedicatedModeControl,
        hideModelOption: !!modelDescriptors?.length,
        modelConfigOptionId: state.modelConfigOptionId,
        modelDescriptors: params.modelDescriptors ?? modelDescriptors,
    });
}

type SessionModelConfigScope = Readonly<{
    modelId: string;
    /** Only supply metadata when these are the controls of a running Session. */
    activeMetadata?: ComposerOptionsInputV1 | null;
}>;

function readSessionModelReasoningEffort(agentId: string, scope: SessionModelConfigScope): SessionConfigOptionValueId | null {
    const state = parseSessionModelsState(readSessionModelsMetadata(scope.activeMetadata));
    if (!state || !areSameAgentRoutingIdentity(state.agentId, agentId) || state.currentModelId !== scope.modelId) return null;
    const model = findCurrentSessionModel(state)
        ?? findModelOptionForEffectiveModelId(state.availableModels, state.currentModelId, option => option.id);
    const effort = model?.modelOptions.find(option => option.id === PROVIDER_REASONING_EFFORT_OPTION_ID);
    return typeof effort?.currentValue === 'string' ? effort.currentValue : null;
}

export function computeSessionConfigOptionControlsForProvider(params: Readonly<{
    providerId: string;
    configOptions: ReadonlyArray<SessionConfigOptionInput> | null | undefined;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
    hideModeOption?: boolean;
    hideModelOption?: boolean;
    modelConfigOptionId?: string | null;
    modelScope?: SessionModelConfigScope;
    modelDescriptors?: ReadonlyArray<ModelDescriptorWithConfigOptions> | null;
}>): SessionConfigOptionControl[] | null {
    if (!Array.isArray(params.configOptions) || params.configOptions.length === 0) return null;
    return buildSessionConfigOptionControls({
        configOptions: params.configOptions,
        overrides: params.overrides ?? null,
        hideModeOption: params.hideModeOption ?? false,
        hideModelOption: params.hideModelOption ?? false,
        modelConfigOptionId: params.modelConfigOptionId,
        ...(params.modelScope ? { modelReasoningEffort: {
            currentValue: readSessionModelReasoningEffort(params.providerId, params.modelScope),
            active: params.modelScope.activeMetadata !== undefined,
        } } : {}),
        modelDescriptors: params.modelDescriptors,
    });
}

export function computeSessionConfigOptionControlsFromOverride(params: Readonly<{
    agentId: string;
    configOptions: ReadonlyArray<SessionConfigOptionInput> | null | undefined;
    overrides?: Readonly<Record<string, Readonly<{ value: unknown }>>> | null;
    hideModelOption?: boolean;
    modelConfigOptionId?: string | null;
    modelScope?: SessionModelConfigScope;
    modelDescriptors?: ReadonlyArray<ModelDescriptorWithConfigOptions> | null;
}>): SessionConfigOptionControl[] | null {
    return computeSessionConfigOptionControlsForProvider({
        providerId: params.agentId,
        configOptions: params.configOptions,
        overrides: params.overrides ?? null,
        hideModelOption: params.hideModelOption,
        modelConfigOptionId: params.modelConfigOptionId,
        modelScope: params.modelScope,
        modelDescriptors: params.modelDescriptors,
    });
}

export type AcpConfigOptionValueId = SessionConfigOptionValueId;
export type AcpConfigOptionSelectOption = SessionConfigOptionSelectOption;
export type AcpConfigOption = SessionConfigOption;
export type AcpConfigOptionControl = SessionConfigOptionControl;

export const computeAcpConfigOptionControls = computeSessionConfigOptionControls;
export const computeAcpConfigOptionControlsForProvider = computeSessionConfigOptionControlsForProvider;
export const computeAcpConfigOptionControlsFromOverride = computeSessionConfigOptionControlsFromOverride;
export const normalizeSessionConfigOptionValueId = normalizeValueId;
