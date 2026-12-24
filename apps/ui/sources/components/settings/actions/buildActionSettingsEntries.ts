import { ActionSurfaceSchema, type ActionSurfaces } from '@happier-dev/protocol/actions/metadata';
import { ActionUiPlacementSchema, type ActionUiPlacement } from '@happier-dev/protocol/actions/actionUiPlacements';
import { pluginActionIsInternalStep } from '@happier-dev/protocol/plugins/actions/internalStep';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { findActionSpec, listActionSpecs, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginResourcePolicyId, isActionGloballyEnabledByActionsSettingsV1, parseQualifiedPluginResourcePolicyId,
    type QualifiedPluginResourcePolicyId, type ActionSettingsActionId, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import {
    getActionSettingsTargetContext,
    getActionSettingsTargetSelected,
    isRunScopedPlacement,
    isVoiceTargetId,
    listActionSettingsTargetDefinitions,
    resolveActionSettingsTargetDefinition,
    type ActionSettingsTargetCategory,
    type ActionSettingsTargetDefinition,
    type ActionSettingsTargetId,
    type ActionSettingsTargetSource,
} from './actionSettingsTargets';
import { readActionSettingsEnablementDefinition } from './actionSettingsTargetSelection';
import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { TranslationKey } from '@/text';
import { memoizeForLanguage } from '@/text/memoizeForLanguage';
import { resolveActionDescription, resolveActionTitle } from '@/text/actionTitles';
import { resolvePluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { isExecutionRunsFeatureAction } from '@/sync/domains/actions/isExecutionRunsFeatureAction';
import { isInventoryPrivacyAction } from '@/sync/domains/settings/actionSettingsPolicy';
import { isActionSettingsTargetSupportedInUiApp } from './actionSettingsTargetSupport';

export type ActionSettingsAvailability = Readonly<{
    executionRunsEnabled: boolean;
    memorySearchEnabled: boolean;
    voiceEnabled: boolean;
    sessionHandoffEnabled: boolean;
    voiceShareDeviceInventory: boolean;
}>;

/**
 * The selected daemon's presentation projection, reduced to the action facts this screen owns.
 * This stays deliberately projection-shaped: the UI never re-parses plugin manifests or unions
 * contribution lists from machines outside its selected administration target.
 */
export type ActionSettingsContributedAction = Readonly<{
    pluginId: string;
    localId: string;
    title: string;
    description: string | null;
    icon: string | null;
    surfaces: readonly string[];
    placementBindings?: readonly string[];
    slash?: unknown;
    contributedAction?: ActionSettingsTargetSource['contributedAction'];
    resource?: true;
}>;

export type ActionSettingsTargetState = 'on' | 'off' | 'unavailable';

export type ActionSettingsTargetEntry = Readonly<{
    id: ActionSettingsTargetId;
    definition: ActionSettingsTargetDefinition;
    titleKey: ActionSettingsTargetDefinition['titleKey'];
    subtitleKey: ActionSettingsTargetDefinition['subtitleKey'];
    icon: string;
    category: ActionSettingsTargetCategory;
    state: ActionSettingsTargetState;
    selected: boolean;
    reasonKey?: Extract<TranslationKey, `settingsActions.reasons.${string}`>;
}>;

type ActionSettingsEntryBase<TKind extends 'host' | 'contributed' | 'retained', TActionId extends ActionSettingsActionId> = Readonly<{
    kind: TKind;
    actionId: TActionId;
    title: string;
    description: string | null;
    enabled: boolean;
    targets: readonly ActionSettingsTargetEntry[];
}>;

/** Host catalog entries are the only rows eligible for host-specific controls. */
export type ActionSettingsEntry =
    | ActionSettingsEntryBase<'host', ActionId>
    | ActionSettingsEntryBase<'contributed' | 'retained', QualifiedPluginActionId | QualifiedPluginResourcePolicyId>;

type BuildActionSettingsEntryParams = Readonly<{
    actionId: ActionSettingsActionId;
    settings: ActionsSettingsV1;
    availability: ActionSettingsAvailability;
    /** Present only for the explicitly selected machine's daemon projection. */
    contributedActions?: readonly ActionSettingsContributedAction[];
    translate?: ((key: TranslationKey) => string) | undefined;
}>;

type ActionSettingsDescriptor = Readonly<{
    kind: ActionSettingsEntry['kind'];
    actionId: ActionSettingsActionId;
    title: string;
    description: string | null;
    source: ActionSettingsTargetSource | null;
}>;

type ActionSettingsReasonKey = Extract<TranslationKey, `settingsActions.reasons.${string}`>;

function normalizeQuery(query: string): string {
    return query.trim().toLowerCase();
}

function splitNormalizedQueryTokens(normalizedQuery: string): readonly string[] {
    if (normalizedQuery.length === 0) return [];
    return normalizedQuery.split(/\s+/).filter((token) => token.length > 0);
}

/** Settings → Actions' match: the whole query, or each of its words anywhere in the Action's search text. */
export function matchesActionSettingsSearchText(searchText: string, query: string): boolean {
    return matchesSearchText(searchText, normalizeQuery(query));
}

function matchesSearchText(
    searchText: string,
    normalizedQuery: string,
    queryTokens?: readonly string[],
): boolean {
    if (normalizedQuery.length === 0) return true;
    if (searchText.includes(normalizedQuery)) return true;

    const tokens = queryTokens ?? splitNormalizedQueryTokens(normalizedQuery);
    for (let index = 0; index < tokens.length; index += 1) {
        if (!searchText.includes(tokens[index]!)) return false;
    }
    return true;
}

/** What Settings → Actions searches an Action by: its id, name, description and every caller's name, lower-cased. */
export function buildActionSettingsSearchText(params: Readonly<{
    actionId: ActionSettingsActionId;
    title: string;
    description: string | null;
    targetDefinitions: readonly ActionSettingsTargetDefinition[];
    translate?: ((key: TranslationKey) => string) | undefined;
}>): string {
    const translate = params.translate ?? ((key: TranslationKey) => key);
    return [
        params.actionId,
        params.title,
        params.description ?? '',
        ...params.targetDefinitions.map((target) => `${target.id} ${translate(target.titleKey)} ${translate(target.subtitleKey)}`),
    ].join(' ').trim().toLowerCase();
}

function getActionAvailabilityReasonKey(
    actionId: ActionId,
    availability: ActionSettingsAvailability,
): ActionSettingsReasonKey | null {
    if (!availability.executionRunsEnabled && isExecutionRunsFeatureAction(actionId)) {
        return 'settingsActions.reasons.executionRunsFeature';
    }
    if (!availability.memorySearchEnabled && actionId === 'memory.search') {
        return 'settingsActions.reasons.memorySearchFeature';
    }
    if (!availability.sessionHandoffEnabled && actionId === 'session.handoff') {
        return 'settingsActions.reasons.sessionHandoffFeature';
    }
    return null;
}

function getUiClientTargetAvailabilityReasonKey(targetId: ActionSettingsTargetId): ActionSettingsReasonKey | null {
    return isActionSettingsTargetSupportedInUiApp(targetId)
        ? null
        : 'settingsActions.reasons.notAvailableInThisApp';
}

function getAutomationAuthorityReasonKey(
    source: ActionSettingsTargetSource,
    targetId: ActionSettingsTargetId,
): ActionSettingsReasonKey | null {
    return (targetId === 'api' ? source.surfaces.api !== true
        : targetId === 'plugin' && source.requiredAuthority === 'present_user')
        ? 'settingsActions.reasons.presentUserRequired'
        : null;
}

function getTargetAvailabilityReasonKey(params: Readonly<{
    actionId: ActionId;
    targetId: ActionSettingsTargetId;
    availability: ActionSettingsAvailability;
}>): ActionSettingsReasonKey | null {
    if (isVoiceTargetId(params.targetId)) {
        if (!params.availability.voiceEnabled) return 'settingsActions.reasons.voiceFeature';
        if (!params.availability.voiceShareDeviceInventory && isInventoryPrivacyAction(params.actionId)) {
            return 'settingsActions.reasons.voiceInventoryPrivacy';
        }
    }
    if (isRunScopedPlacement(params.targetId) && !params.availability.executionRunsEnabled) {
        return 'settingsActions.reasons.executionRunsFeature';
    }
    return null;
}

function buildTargetEntries(params: Readonly<{
    descriptor: ActionSettingsDescriptor;
    settings: ActionsSettingsV1;
    actionEnabled: boolean;
    availability: ActionSettingsAvailability;
    targetDefinitions: readonly ActionSettingsTargetDefinition[];
}>): readonly ActionSettingsTargetEntry[] {
    const hostActionId = params.descriptor.kind === 'host' ? params.descriptor.actionId as ActionId : null;
    const actionLevelReasonKey = hostActionId
        ? getActionAvailabilityReasonKey(hostActionId, params.availability)
        : null;

    return params.targetDefinitions.map((definition) => {
        const selected = getActionSettingsTargetSelected({
            settings: params.settings,
            actionEnabled: params.actionEnabled,
            actionId: params.descriptor.actionId,
            targetId: definition.id,
            target: definition,
        });
        const targetLevelReasonKey = hostActionId
            ? getTargetAvailabilityReasonKey({
                actionId: hostActionId,
                targetId: definition.id,
                availability: params.availability,
            })
            : null;
        const reasonKey = actionLevelReasonKey
            ?? (params.descriptor.source
                ? getAutomationAuthorityReasonKey(params.descriptor.source, definition.id)
                : null)
            ?? getUiClientTargetAvailabilityReasonKey(definition.id)
            ?? targetLevelReasonKey
            ?? undefined;

        return {
            id: definition.id,
            definition,
            titleKey: definition.titleKey,
            subtitleKey: definition.subtitleKey,
            icon: definition.icon,
            category: definition.category,
            state: reasonKey ? 'unavailable' : (selected ? 'on' : 'off'),
            selected,
            reasonKey,
        } satisfies ActionSettingsTargetEntry;
    });
}

const SUPPORTED_SURFACES: ReadonlySet<keyof ActionSurfaces> = new Set(
    Object.keys(ActionSurfaceSchema.shape) as Array<keyof ActionSurfaces>,
);
const SUPPORTED_UI_PLACEMENTS: ReadonlySet<string> = new Set(ActionUiPlacementSchema.options);

export function contributionTargetSource(action: ActionSettingsContributedAction): ActionSettingsTargetSource {
    if (action.resource) return { surfaces: {}, placements: [], resource: true };
    // Nothing to set, so no row. It stays known here, or a setting saved for it would list it as a removed Action.
    if (pluginActionIsInternalStep(action.surfaces)) return { surfaces: {}, placements: [] };
    // API and trusted-plugin invocation are host-owned broad surfaces. A contribution's declared
    // presentation surfaces add UI-specific targets but must not withdraw either control.
    const surfaces: Partial<ActionSurfaces> = { api: true, plugin: true };
    for (const surface of action.surfaces) {
        if (SUPPORTED_SURFACES.has(surface as keyof ActionSurfaces)) {
            surfaces[surface as keyof ActionSurfaces] = true;
        }
    }

    const placements: ActionUiPlacement[] = [];
    for (const placement of action.placementBindings ?? []) {
        if (SUPPORTED_UI_PLACEMENTS.has(placement)) placements.push(placement as ActionUiPlacement);
    }

    return { surfaces, placements, slash: action.slash, contributedAction: action.contributedAction };
}

/** Declaration sections used for the selected Machine’s Action and Resource rows. */
export const ACTION_SETTINGS_PROJECTION_SECTIONS = ['actionsById', 'resourcesById', 'familiesById.pluginUi'] as const;

/** The selected Machine's legacy and current declarations use the same Settings path. */
export function buildActionSettingsContributedActions(
    pluginProjectionById: Readonly<Record<string, PluginProjectionEntry>>,
    localize?: PluginLocalizedTextResolver,
): readonly ActionSettingsContributedAction[] {
    return Object.values(pluginProjectionById).flatMap((plugin) => [...plugin.actions.map((action) => {
        const presentation = localize && action.localizedPresentation ? resolvePluginProjectedActionPresentation({
            pluginId: plugin.pluginId,
            presentation: { title: action.localizedPresentation.title, description: action.localizedPresentation.description },
            projection: null,
            localize,
        }) : action;
        return {
            pluginId: plugin.pluginId,
            localId: action.id,
            title: presentation.title,
            description: presentation.description,
            icon: action.icon,
            surfaces: action.surfaces,
            placementBindings: action.placementBindings,
            slash: action.slash,
            contributedAction: {
                dangerLevel: action.dangerLevel,
                ...(action.readOnly === undefined ? {} : { readOnly: action.readOnly }),
                ...(action.returnsContent === undefined ? {} : { returnsContent: action.returnsContent }),
                ...(action.confirmation ? { confirmation: action.confirmation } : {}),
                ...(action.confirmationWhen ? { confirmationWhen: action.confirmationWhen } : {}),
            },
        };
    }), ...plugin.resources.map(resource => ({
        pluginId: plugin.pluginId, localId: resource.id, title: resource.id,
        description: null, icon: null, surfaces: [], resource: true as const,
    }))]);
}

type BuildActionSettingsEntriesParams = Omit<BuildActionSettingsEntryParams, 'actionId'> & Readonly<{
    query: string;
}>;

function hostDescriptorFromSpec(spec: ActionSpec): ActionSettingsDescriptor {
    return {
        kind: 'host' as const,
        actionId: spec.id,
        title: resolveActionTitle(spec.id, spec),
        description: resolveActionDescription(spec),
        source: spec,
    };
}

function contributedDescriptorFromAction(
    action: ActionSettingsContributedAction,
    actionId?: QualifiedPluginActionId | QualifiedPluginResourcePolicyId,
): ActionSettingsDescriptor {
    const resolvedId = actionId ?? (action.resource
        ? formatQualifiedPluginResourcePolicyId({ pluginId: action.pluginId, localId: action.localId })
        : formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }));
    return {
        kind: 'contributed',
        actionId: resolvedId,
        title: action.title,
        description: action.description,
        source: contributionTargetSource(action),
    };
}

function isQualifiedRetainedActionId(actionId: string): actionId is QualifiedPluginActionId | QualifiedPluginResourcePolicyId {
    return parseQualifiedPluginActionId(actionId) !== null || parseQualifiedPluginResourcePolicyId(actionId) !== null;
}

function retainedDescriptorFromId(
    actionId: QualifiedPluginActionId | QualifiedPluginResourcePolicyId,
    translate?: ((key: TranslationKey) => string) | undefined,
): ActionSettingsDescriptor {
    return {
        kind: 'retained' as const,
        actionId,
        title: actionId,
        description: (translate ?? ((key: TranslationKey) => key))('settingsActions.contributed.removedDescription'),
        source: null,
    };
}

type HostActionSettingsDescriptor = ActionSettingsDescriptor & Readonly<{
    kind: 'host';
    targetDefinitions: readonly ActionSettingsTargetDefinition[];
}>;

const readHostDescriptors = memoizeForLanguage((): readonly HostActionSettingsDescriptor[] => {
    const descriptors: HostActionSettingsDescriptor[] = [];
    for (const spec of listActionSpecs()) {
        const targetDefinitions = listActionSettingsTargetDefinitions(spec);
        if (targetDefinitions.length === 0) continue;
        descriptors.push({
            ...hostDescriptorFromSpec(spec),
            kind: 'host',
            targetDefinitions,
        });
    }
    descriptors.sort((left, right) => left.title.localeCompare(right.title));
    return Object.freeze(descriptors);
});

const DEFAULT_TRANSLATE = (key: TranslationKey): string => key;
const hostSearchTextsByTranslator = new WeakMap<
    (key: TranslationKey) => string,
    Readonly<{ hostRef: readonly HostActionSettingsDescriptor[]; searchTexts: readonly string[] }>
>();

function readHostSearchTexts(
    hostDescriptors: readonly HostActionSettingsDescriptor[],
    translate: ((key: TranslationKey) => string) | undefined,
): readonly string[] {
    const translator = translate ?? DEFAULT_TRANSLATE;
    const cached = hostSearchTextsByTranslator.get(translator);
    if (cached && cached.hostRef === hostDescriptors) {
        return cached.searchTexts;
    }
    const searchTexts = Object.freeze(hostDescriptors.map((descriptor) => buildActionSettingsSearchText({
        actionId: descriptor.actionId,
        title: descriptor.title,
        description: descriptor.description,
        targetDefinitions: descriptor.targetDefinitions,
        translate: translator,
    })));
    hostSearchTextsByTranslator.set(translator, { hostRef: hostDescriptors, searchTexts });
    return searchTexts;
}

function buildHostDescriptors(): readonly HostActionSettingsDescriptor[] {
    return readHostDescriptors();
}

function buildContributedDescriptors(
    contributedActions: readonly ActionSettingsContributedAction[],
): readonly ActionSettingsDescriptor[] {
    const descriptors = new Map<ActionSettingsActionId, ActionSettingsDescriptor>();
    for (const action of contributedActions) {
        const descriptor = contributedDescriptorFromAction(action);
        descriptors.set(descriptor.actionId, descriptor);
    }
    return [...descriptors.values()];
}

/** Every Action Settings lists today: the catalog's and the chosen Machine's plugin Actions and resource permissions. */
export function listCurrentActionSettingsIds(contributedActions: readonly ActionSettingsContributedAction[] | undefined): ReadonlySet<string> {
    const descriptors = [...buildHostDescriptors(), ...(contributedActions?.length ? buildContributedDescriptors(contributedActions) : [])];
    return new Set(descriptors.map((descriptor) => descriptor.actionId));
}

/**
 * The plugin Actions Settings still lists only because the Account keeps a setting for them (a row, or a foreign-session
 * HTML policy), though no Machine offers them now. One rule for the entries below and for any list keyed by them.
 */
export function listRetainedActionSettingsIds(
    settings: ActionsSettingsV1,
    currentIds: ReadonlySet<string>,
): readonly (QualifiedPluginActionId | QualifiedPluginResourcePolicyId)[] {
    return [...new Set([...Object.keys(settings.actions),
        ...Object.keys(settings.callerSurfacePolicies?.foreign_session_html ?? {})])]
        .filter(isQualifiedRetainedActionId)
        .filter((actionId) => !currentIds.has(actionId));
}

function buildRetainedDescriptors(params: Readonly<{
    settings: ActionsSettingsV1;
    currentDescriptors: readonly ActionSettingsDescriptor[];
    translate?: ((key: TranslationKey) => string) | undefined;
}>): readonly ActionSettingsDescriptor[] {
    const currentActionIds = new Set<string>(params.currentDescriptors.map((descriptor) => descriptor.actionId));
    return listRetainedActionSettingsIds(params.settings, currentActionIds)
        .map((actionId) => retainedDescriptorFromId(actionId, params.translate));
}

function buildActionSettingsEntryFromDescriptor(params: Readonly<{
    descriptor: ActionSettingsDescriptor;
    settings: ActionsSettingsV1;
    availability: ActionSettingsAvailability;
    normalizedQuery?: string;
    queryTokens?: readonly string[];
    precomputedTargetDefinitions?: readonly ActionSettingsTargetDefinition[];
    precomputedSearchText?: string;
    translate?: ((key: TranslationKey) => string) | undefined;
}>): ActionSettingsEntry | null {
    const { descriptor, settings } = params;
    const targetDefinitions = params.precomputedTargetDefinitions ?? (descriptor.source
        ? listActionSettingsTargetDefinitions(descriptor.source)
        : settings.callerSurfacePolicies?.foreign_session_html?.[descriptor.actionId] !== undefined
            ? [resolveActionSettingsTargetDefinition({ actionId: descriptor.actionId, targetId: 'foreign_session_html' })] : []);
    if (descriptor.kind !== 'retained' && targetDefinitions.length === 0) return null;

    if (params.normalizedQuery) {
        const searchText = params.precomputedSearchText ?? buildActionSettingsSearchText({
            actionId: descriptor.actionId,
            title: descriptor.title,
            description: descriptor.description,
            targetDefinitions,
            translate: params.translate,
        });
        if (!matchesSearchText(searchText, params.normalizedQuery, params.queryTokens)) return null;
    }

    const enabled = isActionGloballyEnabledByActionsSettingsV1(descriptor.actionId, settings,
        settings.profileActionDefaults
            ? readActionSettingsEnablementDefinition(descriptor.actionId, descriptor.source?.contributedAction)
            : undefined);
    return {
        kind: descriptor.kind,
        actionId: descriptor.actionId,
        title: descriptor.title,
        description: descriptor.description,
        enabled,
        targets: buildTargetEntries({
            descriptor,
            settings,
            actionEnabled: enabled,
            availability: params.availability,
            targetDefinitions,
        }),
    } as ActionSettingsEntry;
}

/** Resolve a single Action's settings entry without scanning or sorting the full catalog. */
export function buildActionSettingsEntry(params: BuildActionSettingsEntryParams): ActionSettingsEntry | null {
    let descriptor: ActionSettingsDescriptor | null = null;
    const hostSpec = findActionSpec(params.actionId);
    if (hostSpec) {
        descriptor = hostDescriptorFromSpec(hostSpec);
    } else if (isQualifiedRetainedActionId(params.actionId)) {
        const contributed = params.contributedActions ?? [];
        for (let index = contributed.length - 1; index >= 0; index -= 1) {
            const candidate = contributed[index]!;
            const candidateId = candidate.resource
                ? formatQualifiedPluginResourcePolicyId({ pluginId: candidate.pluginId, localId: candidate.localId })
                : formatQualifiedPluginActionId({ pluginId: candidate.pluginId, localId: candidate.localId });
            if (candidateId === params.actionId) {
                descriptor = contributedDescriptorFromAction(candidate, candidateId);
                break;
            }
        }
        if (descriptor === null && (Object.hasOwn(params.settings.actions, params.actionId)
            || params.settings.callerSurfacePolicies?.foreign_session_html?.[params.actionId] !== undefined)) {
            descriptor = retainedDescriptorFromId(params.actionId, params.translate);
        }
    }
    return descriptor === null ? null : buildActionSettingsEntryFromDescriptor({
        descriptor,
        settings: params.settings,
        availability: params.availability,
        translate: params.translate,
    });
}

export function buildActionSettingsEntries(params: BuildActionSettingsEntriesParams): readonly ActionSettingsEntry[] {
    const normalizedQuery = normalizeQuery(params.query);
    const queryTokens = splitNormalizedQueryTokens(normalizedQuery);
    const hostDescriptors = buildHostDescriptors();
    const contributedDescriptors = params.contributedActions?.length
        ? buildContributedDescriptors(params.contributedActions)
        : [];
    const currentDescriptors = contributedDescriptors.length > 0
        ? [...hostDescriptors, ...contributedDescriptors]
        : hostDescriptors;
    const retainedDescriptors = buildRetainedDescriptors({
        settings: params.settings,
        currentDescriptors,
        translate: params.translate,
    });
    const hostSearchTexts = normalizedQuery.length > 0
        ? readHostSearchTexts(hostDescriptors, params.translate)
        : null;

    const entries: ActionSettingsEntry[] = [];
    for (let index = 0; index < hostDescriptors.length; index += 1) {
        const descriptor = hostDescriptors[index]!;
        const entry = buildActionSettingsEntryFromDescriptor({
            descriptor,
            settings: params.settings,
            availability: params.availability,
            normalizedQuery,
            queryTokens,
            precomputedTargetDefinitions: descriptor.targetDefinitions,
            precomputedSearchText: hostSearchTexts ? hostSearchTexts[index] : undefined,
            translate: params.translate,
        });
        if (entry !== null) entries.push(entry);
    }

    if (contributedDescriptors.length === 0 && retainedDescriptors.length === 0) {
        // Host descriptors are already ordered by title.localeCompare once per ActionSpec snapshot.
        return entries;
    }

    for (const descriptor of contributedDescriptors) {
        const entry = buildActionSettingsEntryFromDescriptor({
            descriptor,
            settings: params.settings,
            availability: params.availability,
            normalizedQuery,
            queryTokens,
            translate: params.translate,
        });
        if (entry !== null) entries.push(entry);
    }
    for (const descriptor of retainedDescriptors) {
        const entry = buildActionSettingsEntryFromDescriptor({
            descriptor,
            settings: params.settings,
            availability: params.availability,
            normalizedQuery,
            queryTokens,
            translate: params.translate,
        });
        if (entry !== null) entries.push(entry);
    }

    return entries.sort((left, right) => left.title.localeCompare(right.title));
}

export function resolveActionSettingsTargetSelections(targets: readonly ActionSettingsTargetEntry[]): Record<ActionSettingsTargetCategory, ActionSettingsTargetId[]> {
    return targets.reduce<Record<ActionSettingsTargetCategory, ActionSettingsTargetId[]>>(
        (accumulator, target) => {
            if (target.selected) accumulator[target.category].push(target.id);
            return accumulator;
        },
        { app: [], voice: [], integrations: [] },
    );
}

/** Legacy host-only helper retained for its existing public call sites. */
export function resolveActionSettingsTargetContext(actionId: ActionId, targetId: ActionSettingsTargetId) {
    const spec = findActionSpec(actionId);
    const target = spec
        ? listActionSettingsTargetDefinitions(spec).find((entry) => entry.id === targetId)
        : undefined;
    if (!target) throw new Error(`Unsupported action settings target context: ${actionId}:${targetId}`);
    return getActionSettingsTargetContext(target);
}
