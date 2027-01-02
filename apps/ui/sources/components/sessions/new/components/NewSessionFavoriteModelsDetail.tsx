import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { favoriteModelRefIdentityKey, type FavoriteModelPresentationV1 } from '@happier-dev/protocol/providers/modelFavoritesV1';
import { buildTeamCredentialModelPickerSections, retainedTeamModelUnavailableReason } from '@/components/sessions/modelPicker/buildTeamCredentialModelPickerSections';
import type { NewSessionEngineOptionDetailProps } from './NewSessionEngineOptionDetail';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { providerDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { formatBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { getAgentCore } from '@/agents/catalog/catalog';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import {
    OptionPickerOverlay,
    type OptionPickerFavoriteOptions,
    type OptionPickerProbeState,
} from '@/components/sessions/pickers/OptionPickerOverlay';
import { assignFavoriteModelSlots, favoriteModelPickerKey } from '@/components/sessions/modelPicker/favoriteModelEntries';
import { mergeOptionPickerProbes } from '@/components/sessions/pickers/mergeOptionPickerProbes';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, formatReasoningEffortTierLabel } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { FavoriteModelTogglePayload } from '@/components/sessions/new/hooks/screenModel/newSessionFavoriteModelsPickerOption';
import { sanitizeNewSessionConfigOverridesForModelSelection } from '@/components/sessions/new/modules/newSessionConfigOptionOverrideSanitization';
import {
    buildSessionModelPickerSections,
    findConnectedAccountModelPickerOption,
    hiddenModelVisibilityKeys,
    type SessionModelProjectionGroup,
    resolveSessionModelSourceDescriptor,
} from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import { presentDraftModelProbe } from '@/components/sessions/new/modules/presentDraftModelProbe';
import {
    resolveNewSessionCapabilityProbeContext,
    resolveNewSessionOperationalBackendTarget,
    resolveNewSessionOperationalProviderId,
} from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { computeAcpConfigOptionControlsForProvider } from '@/sync/domains/sessionControl/configOptionsControl';
import { useProviderSettingsForServer } from '@/providers/hooks/useProviderSettings';
import { serializeModelVisibilityRefV1, type SessionModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import { readSessionModelRefProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type {
    SessionConfigOptionControl,
    SessionConfigOptionValueId,
} from '@/sync/domains/sessionControl/configOptionsControl';
import {
    buildFavoriteModelAvailabilityById,
    favoriteModelSelectionMatchesBackend,
    getConnectedAccountFavoriteModels,
    getFavoriteModelRef,
    getV1FavoriteModelRefs,
    isFavoriteModelSelectableId,
    normalizeFavoriteModelId,
    resolveAvailableFavoriteModelsForBackend,
    type AvailableFavoriteModel,
    type FavoriteModelAvailability,
    type FavoriteModelSelectionV1,
} from '@/sync/domains/models/favoriteModelSelections';
import { findModelOptionForEffectiveModelId } from '@/sync/domains/models/modelOptions';
import {
    buildExtendedContextModelControl,
    EXTENDED_CONTEXT_MODEL_TOGGLE_OPTION_ID,
    resolveExtendedContextModelIdForToggle,
} from '@/sync/domains/models/extendedContextModelControl';
import { buildFavoriteBackendIdentity } from '@/sync/domains/models/favoriteModelBackendIdentity';
import { t } from '@/text';
import {
    isTeamCredentialProviderModelPickerValue,
    sessionModelSelectionKey,
    sessionModelPickerValueFromRef,
} from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { useProviderModelProjection } from '@/providers/hooks/useProviderModelProjection';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import type { DaemonProviderModelProjectionRefreshFailureV1 } from '@happier-dev/protocol/rpc';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { PROVIDER_DECLARATION_CONTEXT_SECTIONS } from '@/providers/catalog/accountProviderDeclarations';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useFavoriteModelPresentations } from '@/sync/domains/state/favoriteModelPresentationUiState';
import { connectedAccountModelTargetKey, useConnectedAccountModelSourceTitle } from '@/components/sessions/modelPicker/useGatewaySlotTitle';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

const EMPTY_PROVIDER_GROUPS: readonly SessionModelProjectionGroup[] = [];

type FavoriteModelOption = Readonly<{
    value: string;
    label: string;
    icon?: React.ReactNode;
    description: string;
    descriptionLines?: number;
    labelSuffix?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
}>;

type FavoriteModelChoice = FavoriteModelTogglePayload & {
    modelSelection: FavoriteModelSelectionV1['selection'];
    modelConfigOptions?: Parameters<typeof sanitizeNewSessionConfigOverridesForModelSelection>[0]['selectedModelConfigOptions'];
};

type FavoriteModelSnapshot = Readonly<{
    entry: ResolvedBackendCatalogEntry;
    modelOptions: ReturnType<typeof useNewSessionPreflightModelsState>['modelOptions'];
    options: readonly FavoriteModelOption[];
    favoriteValues: readonly string[];
    availableValues: readonly string[];
    staleFavoriteByValue: ReadonlyMap<string, FavoriteModelSelectionV1>;
    teamModelsByValue: ReadonlyMap<string, TeamCredentialProviderModelSelectionV1>;
    modelByValue: ReadonlyMap<string, FavoriteModelChoice>;
    selectedNativeModelOption: ReturnType<typeof useNewSessionPreflightModelsState>['modelOptions'][number] | null;
    selectedOptionControls: readonly SessionConfigOptionControl[] | null;
    selectedValue: string;
    selectedLabel?: string;
    probe: OptionPickerProbeState | null;
    projectionError: ProviderErrorV1 | null;
    refreshFailures: readonly DaemonProviderModelProjectionRefreshFailureV1[];
    retryProjection: () => Promise<void>;
}>;

export type NewSessionFavoriteModelsDetailProps = Readonly<{
    favoriteModelSelections: readonly FavoriteModelSelectionV1[];
    resolvedBackendEntries: readonly ResolvedBackendCatalogEntry[];
    unavailableBackendReasonByKey?: ReadonlyMap<string, string>;
    selectedBackendTargetKey: string;
    selectedModelId: string;
    selectedModelSelection?: SessionModelSelection | null;
    selectedConfigOverrides?: Readonly<Record<string, string>>;
    selectedMachineId: string | null;
    accountCatalog?: boolean;
    capabilityServerId: string;
    projectionCurrent: boolean;
    cwd?: string | null;
    settings: Readonly<Record<string, unknown>>;
    refreshProbe?: OptionPickerProbeState | null;
    teamModels?: NewSessionEngineOptionDetailProps['teamModels'];
    onSelectFavoriteModel: (
        entry: ResolvedBackendCatalogEntry,
        modelSelection: SessionModelSelection,
        configOverrides?: Readonly<Record<string, string>>,
        connectedAccountBinding?: FavoriteModelSelectionV1['connectedAccountBinding'],
    ) => boolean | void | Promise<boolean | void>;
    onSelectFavoriteModelOptionValue?: (
        entry: ResolvedBackendCatalogEntry,
        modelSelection: SessionModelSelectionV1,
        configId: string,
        valueId: SessionConfigOptionValueId,
    ) => void;
    onToggleFavoriteModel: (entry: ResolvedBackendCatalogEntry, model: FavoriteModelTogglePayload) => void;
    onUpdateFavoriteModelReasoningEffort?: (ref: SessionModelSelectionV1['ref'], reasoningEffort: string) => void;
    onRemoveFavoriteModelSelection?: (favorite: FavoriteModelSelectionV1) => void;
}>;

function buildFavoriteOptionValue(modelSelection: SessionModelSelection): string {
    return favoriteModelPickerKey(sessionModelPickerValueFromRef(modelSelection.ref));
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return false;
    }
    return true;
}

function areFavoriteModelMapsEqual(
    a: FavoriteModelSnapshot['modelByValue'],
    b: FavoriteModelSnapshot['modelByValue'],
): boolean {
    if (a.size !== b.size) return false;
    for (const [value, left] of a.entries()) {
        const right = b.get(value);
        if (!right) return false;
        if (left.modelId !== right.modelId || left.modelLabel !== right.modelLabel
            || left.reasoningEffort !== right.reasoningEffort || left.modelConfigOptions !== right.modelConfigOptions
            || !sameStrictJsonValue(left.connectedAccountBinding ?? null, right.connectedAccountBinding ?? null)) return false;
    }
    return true;
}

function areFavoriteModelSnapshotsEqual(a: FavoriteModelSnapshot, b: FavoriteModelSnapshot): boolean {
    if (a.entry.backendTargetKey !== b.entry.backendTargetKey) return false;
    if (a.entry.agentCatalogEntry !== b.entry.agentCatalogEntry) return false;
    if (a.selectedValue !== b.selectedValue) return false;
    if (a.selectedLabel !== b.selectedLabel) return false;
    if (!sameStrictJsonValue(a.selectedNativeModelOption, b.selectedNativeModelOption, { omitUndefinedObjectMembers: true })) return false;
    if (a.probe?.phase !== b.probe?.phase) return false;
    if (!sameStrictJsonValue(a.projectionError, b.projectionError, { omitUndefinedObjectMembers: true })) return false;
    if (!sameStrictJsonValue(a.refreshFailures, b.refreshFailures, { omitUndefinedObjectMembers: true })) return false;
    if (!areStringArraysEqual(a.favoriteValues, b.favoriteValues)) return false;
    if (!areStringArraysEqual(a.availableValues, b.availableValues)) return false;
    if (!areFavoriteModelMapsEqual(a.modelByValue, b.modelByValue)) return false;
    if (a.teamModelsByValue.size !== b.teamModelsByValue.size) return false;
    for (const [value, model] of a.teamModelsByValue) {
        const other = b.teamModelsByValue.get(value);
        if (!other || sessionModelSelectionKey(model) !== sessionModelSelectionKey(other)) return false;
    }
    if ((a.selectedOptionControls?.length ?? 0) !== (b.selectedOptionControls?.length ?? 0)) return false;
    for (let index = 0; index < (a.selectedOptionControls?.length ?? 0); index += 1) {
        const left = a.selectedOptionControls?.[index];
        const right = b.selectedOptionControls?.[index];
        if (
            left?.option.id !== right?.option.id
            || left?.effectiveValue !== right?.effectiveValue
            || left?.requestedValue !== right?.requestedValue
        ) {
            return false;
        }
    }
    if (a.options.length !== b.options.length) return false;
    for (let index = 0; index < a.options.length; index += 1) {
        const left = a.options[index]!;
        const right = b.options[index]!;
        if (
            left.value !== right.value
            || left.label !== right.label
            || left.description !== right.description
            || left.descriptionLines !== right.descriptionLines
            || left.disabled !== right.disabled
            || left.accessibilityLabel !== right.accessibilityLabel
        ) {
            return false;
        }
    }
    return true;
}

function renderFavoriteModelOptionIcon(params: Readonly<{
    entry: ResolvedBackendCatalogEntry;
    machineId: string | null;
    serverId: string;
    current: boolean;
}>): React.ReactNode {
    return (
        <AgentCatalogIdentityIcon
            entry={params.entry.agentCatalogEntry}
            machineId={params.machineId}
            serverId={params.serverId}
            current={params.current}
            size={20}
        />
    );
}

function FavoriteBackendModelsCollector(props: Readonly<{
    declarationProjection: PluginProjectionV2 | null;
    entry: ResolvedBackendCatalogEntry;
    favoriteModelSelections: readonly FavoriteModelSelectionV1[];
    favoritePresentations: Readonly<Record<string, FavoriteModelPresentationV1>>;
    selectedBackendTargetKey: string;
    selectedModelId: string;
    selectedModelSelection?: SessionModelSelection | null;
    teamModels?: NewSessionEngineOptionDetailProps['teamModels'];
    selectedConfigOverrides?: Readonly<Record<string, string>>;
    selectedMachineId: string | null;
    accountCatalog?: boolean;
    capabilityServerId: string;
    projectionCurrent: boolean;
    cwd?: string | null;
    settings: Readonly<Record<string, unknown>>;
}>) {
    const backendIdentity = React.useMemo(() => buildFavoriteBackendIdentity(props.entry), [props.entry]);
    const capabilityProbeContext = React.useMemo(() => resolveNewSessionCapabilityProbeContext({
        backendTarget: props.entry.backendTarget,
        settings: props.settings,
        runtimeCarrierAgentId: props.entry.agentId,
        machineId: props.selectedMachineId,
    }), [props.entry.agentId, props.entry.backendTarget, props.selectedMachineId, props.settings]);
    const operationalBackendTarget = React.useMemo(() => resolveNewSessionOperationalBackendTarget({
        backendTarget: props.entry.backendTarget,
        runtimeCarrierAgentId: props.entry.agentId,
    }), [props.entry.agentId, props.entry.backendTarget]);

    const { modelOptions, preflightModels, probe: modelProbe } = useNewSessionPreflightModelsState({
        backendTarget: operationalBackendTarget,
        runtimeCarrierAgentId: props.entry.agentId,
        selectedMachineId: props.selectedMachineId,
        capabilityServerId: props.capabilityServerId,
        cwd: props.cwd ?? null,
        probeContext: capabilityProbeContext,
    });

    const providerCore = React.useMemo(() => (
        props.entry.catalogAgentId ? getAgentCore(props.entry.catalogAgentId) : null
    ), [props.entry.catalogAgentId]);
    const rawAvailabilityById = React.useMemo(() => buildFavoriteModelAvailabilityById({
        mode: providerCore?.model?.dynamicProbe === 'static-only' ? 'static-only' : 'dynamic',
        modelOptions,
        preflightModels,
    }), [modelOptions, preflightModels, providerCore?.model?.dynamicProbe]);
    const providersFeatureEnabled = useFeatureEnabled('providers', {
        scopeKind: 'spawn',
        serverId: props.capabilityServerId,
    });
    const matchingFavorites = React.useMemo(() => props.favoriteModelSelections.filter((favorite) => (
        favoriteModelSelectionMatchesBackend(favorite, backendIdentity)
    )), [backendIdentity, props.favoriteModelSelections]);

    const providerFavoriteRefs = React.useMemo(() => getV1FavoriteModelRefs(matchingFavorites)
        .filter((ref) => ref.providerConnectionId !== null), [matchingFavorites]);
    const connectedFavoriteModels = React.useMemo(() => getConnectedAccountFavoriteModels(matchingFavorites, props.entry.backendTargetKey),
        [matchingFavorites, props.entry.backendTargetKey]);
    const favoriteTargets = React.useMemo(() => connectedFavoriteModels.map(({ binding }) => binding.target), [connectedFavoriteModels]);
    const providerProjection = useProviderModelProjection({
        enabled: providersFeatureEnabled && (
            ((props.selectedMachineId !== null || props.accountCatalog === true) && providerFavoriteRefs.length > 0)
            || (props.selectedMachineId !== null && connectedFavoriteModels.length > 0)
        ),
        machineId: props.selectedMachineId,
        serverId: props.capabilityServerId,
        agentTargetKey: props.entry.backendTargetKey,
        favoriteSelections: providerFavoriteRefs,
        favoriteConnectedAccountModels: connectedFavoriteModels,
    });
    const providerGroups = providersFeatureEnabled ? providerProjection.shownData?.groups ?? EMPTY_PROVIDER_GROUPS : EMPTY_PROVIDER_GROUPS;
    const { groupTitle: connectedAccountTitle, slotTitle: connectedAccountSlotTitle, unavailableReason: connectedAccountUnavailableReason } = useConnectedAccountModelSourceTitle(
        providerGroups, props.capabilityServerId, favoriteTargets,
    );
    const providerSettings = useProviderSettingsForServer(props.capabilityServerId);
    const hiddenNativeKeys = React.useMemo(() => hiddenModelVisibilityKeys(
        providerSettings,
        { providersFeatureEnabled },
    ), [providerSettings, providersFeatureEnabled]);
    const selectableModelAvailability = React.useMemo(() => {
        const baseNativeModelIds = new Set(modelOptions.map((option) => option.value));
        const sections = buildSessionModelPickerSections({
            agentTargetKey: props.entry.backendTargetKey,
            declarationContext: providerDeclarationContext(props.selectedMachineId, props.declarationProjection),
            nativeModels: Array.from(rawAvailabilityById.values())
                .filter((model) => baseNativeModelIds.has(model.modelId))
                .map((model) => ({
                    value: model.modelId,
                    label: model.modelLabel,
                    description: model.modelDescription,
                })),
            providerGroups,
            connectedAccountTitle,
            providerProjectionAuthoritative: providerProjection.status === 'success',
            hiddenNativeModelKeys: hiddenNativeKeys,
        });
        const native = new Map<string, FavoriteModelAvailability>();
        const provider = new Map<string, FavoriteModelAvailability>();
        const providerAccessibilityLabelByRefKey = new Map<string, string>();
        // A row the canonical projection refuses is not missing: it exists and
        // the projection already computed why it cannot be selected. Keeping
        // that presentation is what lets a favorite render as refused with its
        // reason instead of as an ordinary row whose press does nothing.
        const refusedPresentationByValue = new Map<string, FavoriteModelOption>();
        const projectedOptions = sections.flatMap(section => section.options);
        for (const option of projectedOptions) {
            if (option.value === null) continue;
            if (isTeamCredentialProviderModelPickerValue(option.value) || 'source' in option.value) continue;
            if (option.disabled === true) {
                refusedPresentationByValue.set(sessionModelSelectionKey(option.value), {
                    value: sessionModelSelectionKey(option.value),
                    label: option.label || option.value.modelId,
                    description: option.description ?? '',
                    ...(option.accessibilityLabel ? { accessibilityLabel: option.accessibilityLabel } : {}),
                    disabled: true,
                });
                continue;
            }
            const availability = {
                modelId: option.value.modelId,
                modelLabel: option.label || option.value.modelId,
                modelDescription: option.description ?? '',
            };
            if (option.value.providerConnectionId === null) {
                native.set(option.value.modelId, availability);
            } else {
                const refKey = sessionModelSelectionKey(option.value);
                provider.set(refKey, availability);
                if (option.accessibilityLabel) {
                    providerAccessibilityLabelByRefKey.set(refKey, option.accessibilityLabel);
                }
            }
        }
        for (const modelOption of modelOptions) {
            if (!modelOption.extendedContextModelId) continue;
            const baseAvailability = native.get(modelOption.value);
            if (!baseAvailability) continue;
            native.set(modelOption.extendedContextModelId, {
                ...baseAvailability,
                modelId: modelOption.extendedContextModelId,
            });
        }
        return { native, provider, providerAccessibilityLabelByRefKey, refusedPresentationByValue, projectedOptions };
    }, [
        connectedAccountTitle,
        hiddenNativeKeys,
        props.entry.backendTargetKey,
        props.declarationProjection,
        props.selectedMachineId,
        providerGroups,
        providerProjection.status,
        rawAvailabilityById,
        modelOptions,
    ]);
    const availabilityById = selectableModelAvailability.native;
    const providerAvailabilityByRefKey = selectableModelAvailability.provider;
    const providerAccessibilityLabelByRefKey = selectableModelAvailability.providerAccessibilityLabelByRefKey;
    const refusedPresentationByValue = selectableModelAvailability.refusedPresentationByValue;

    const availableFavorites = React.useMemo(() => resolveAvailableFavoriteModelsForBackend({
        favorites: props.favoriteModelSelections,
        backend: backendIdentity,
        availabilityById,
        providerAvailabilityByRefKey,
        backendLabel: props.entry.title,
        presentations: props.favoritePresentations,
    }), [
        availabilityById,
        providerAvailabilityByRefKey,
        backendIdentity,
        props.entry.title,
        props.favoritePresentations,
        props.favoriteModelSelections,
    ]);

    const provisionalFavorites = React.useMemo((): readonly AvailableFavoriteModel[] => {
        const hasResolvedDynamicModels = (preflightModels?.availableModels.length ?? 0) > 0;
        const canUseProvisionalFavorites = providerCore?.model?.dynamicProbe !== 'static-only'
            && !hasResolvedDynamicModels
            && modelProbe.phase !== 'idle';
        if (!canUseProvisionalFavorites) return [];

        const availableIds = new Set(availableFavorites.map((model) => model.modelId));
        const seen = new Set<string>(availableIds);
        const out: AvailableFavoriteModel[] = [];
        for (const favorite of matchingFavorites) {
            if (favorite.selection.v !== 1) continue;
            const modelRef = favorite.selection.ref;
            const presentation = props.favoritePresentations[favoriteModelRefIdentityKey(modelRef)];
            const modelId = normalizeFavoriteModelId(modelRef.modelId);
            const hidden = modelRef.providerConnectionId === null && hiddenNativeKeys.has(serializeModelVisibilityRefV1({
                scope: 'agent',
                agentTargetKey: modelRef.agentTargetKey,
                providerConnectionId: null,
                modelId,
            }));
            if (modelRef.providerConnectionId !== null || hidden || !isFavoriteModelSelectableId(modelId) || seen.has(modelId)) continue;
            seen.add(modelId);
            out.push({
                modelSelection: favorite.selection,
                reasoningEffort: favorite.reasoningEffort,
                modelId,
                modelLabel: presentation?.modelLabel && presentation.modelLabel !== modelId
                    ? presentation.modelLabel
                    : favorite.modelLabel && favorite.modelLabel !== modelId
                        ? favorite.modelLabel
                    : modelProbe.retainedModelName?.(modelId) ?? modelId,
                modelDescription: '',
                backendLabel: props.entry.title,
            });
        }
        return out;
    }, [availableFavorites, hiddenNativeKeys, matchingFavorites, modelProbe.phase, modelProbe.retainedModelName, preflightModels?.availableModels.length, props.entry.title, props.favoritePresentations, providerCore?.model?.dynamicProbe]);

    const selectableFavorites = React.useMemo(() => (
        provisionalFavorites.length > 0 ? [...availableFavorites, ...provisionalFavorites] : availableFavorites
    ), [availableFavorites, provisionalFavorites]);

    const teamFavorites = React.useMemo(() => {
        const options = new Map<string, FavoriteModelOption>();
        const choices = new Map<string, TeamCredentialProviderModelSelectionV1>();
        const teamInput = {
            ...props.teamModels,
            agentTargetKey: props.entry.backendTargetKey,
            declarationContext: providerDeclarationContext(props.selectedMachineId, props.declarationProjection),
        };
        const sections = props.teamModels?.onSelectTeamCredentialModel && props.selectedBackendTargetKey === props.entry.backendTargetKey
            ? buildTeamCredentialModelPickerSections(teamInput)
            : [];
        const rows = new Map(sections.flatMap(section => section.options.map(row => [favoriteModelPickerKey(row.value), row] as const)));
        for (const favorite of matchingFavorites) {
            const ref = favorite.selection.ref;
            const presentation = props.favoritePresentations[favoriteModelRefIdentityKey(ref)];
            if (!('source' in ref) || ref.source !== 'team_resource') continue;
            const value = buildFavoriteOptionValue(favorite.selection);
            const row = rows.get(value);
            const label = row?.label ?? presentation?.modelLabel ?? favorite.modelLabel ?? ref.modelId;
            const model = row?.value;
            if (model && isTeamCredentialProviderModelPickerValue(model) && row?.availability === 'available') {
                choices.set(value, model);
            }
            const reason = choices.has(value) ? undefined : row?.unavailableReason
                ?? (props.selectedBackendTargetKey === props.entry.backendTargetKey
                    ? retainedTeamModelUnavailableReason(ref, teamInput)
                    : t('newSession.chooseAgentFirst'));
            options.set(value, {
                value, label,
                description: row?.standaloneDescription ?? row?.description ?? reason ?? props.entry.title,
                descriptionLines: row?.descriptionLines,
                accessibilityLabel: row?.accessibilityLabel ?? [label, reason].filter(Boolean).join(', '),
                disabled: !choices.has(value),
            });
        }
        return { options, choices };
    }, [matchingFavorites, props.declarationProjection, props.entry, props.favoritePresentations, props.selectedBackendTargetKey, props.selectedMachineId, props.teamModels]);

    const staleFavorites = React.useMemo(() => {
        const availableIds = new Set(selectableFavorites.map((model) => buildFavoriteOptionValue(model.modelSelection)));
        const seen = new Set<string>();
        const out: FavoriteModelSelectionV1[] = [];
        for (const favorite of matchingFavorites) {
            const modelRef = getFavoriteModelRef(favorite);
            const modelId = normalizeFavoriteModelId(modelRef.modelId);
            const identityKey = buildFavoriteOptionValue(favorite.selection);
            if ((favorite.selection.v === 1 && favorite.selection.ref.providerConnectionId === null && !isFavoriteModelSelectableId(modelId))
                || availableIds.has(identityKey)
                || seen.has(identityKey)) continue;
            seen.add(identityKey);
            out.push(favorite);
        }
        return out;
    }, [matchingFavorites, selectableFavorites]);

    const connectedFavorites = React.useMemo(() => {
        const options = new Map<string, FavoriteModelOption>();
        const choices = new Map<string, FavoriteModelChoice>();
        for (const favorite of staleFavorites) {
            const { selection, connectedAccountBinding, reasoningEffort } = favorite;
            const ref = selection.ref;
            if (!('source' in ref) || ref.source !== 'connected_account' || !connectedAccountBinding) continue;
            const value = buildFavoriteOptionValue(selection);
            const row = findConnectedAccountModelPickerOption(
                selectableModelAvailability.projectedOptions, sessionModelPickerValueFromRef(ref), connectedAccountBinding,
            );
            const presentation = props.favoritePresentations[favoriteModelRefIdentityKey(ref)];
            const label = row?.label ?? presentation?.modelLabel ?? favorite.modelLabel ?? ref.modelId;
            const source = row?.source?.label ?? connectedAccountSlotTitle?.({ target: connectedAccountBinding.target });
            const available = row?.availability === 'available';
            const reason = available ? null : row?.unavailableReason ?? connectedAccountUnavailableReason(connectedAccountBinding.target);
            options.set(value, {
                value,
                label,
                ...(reasoningEffort ? { labelSuffix: formatReasoningEffortTierLabel(reasoningEffort) } : {}),
                description: joinHappierFacts(source, reason) || props.entry.title,
                accessibilityLabel: [source, label, reason].filter(Boolean).join(', '),
                disabled: !available,
            });
            if (available) choices.set(value, {
                modelSelection: selection,
                connectedAccountBinding,
                reasoningEffort,
                modelId: ref.modelId,
                modelLabel: label,
                modelConfigOptions: resolveSessionModelSourceDescriptor({ selected: ref, providerGroups, connectedAccountBinding })?.modelOptions,
            });
        }
        return { options, choices };
    }, [connectedAccountSlotTitle, connectedAccountUnavailableReason, props.entry.title, props.favoritePresentations, providerGroups, selectableModelAvailability.projectedOptions, staleFavorites]);

    const options = React.useMemo(() => [
        ...selectableFavorites.map((model) => ({
            value: buildFavoriteOptionValue(model.modelSelection),
            label: model.modelLabel,
            // The saved Thinking after the name, as the Agent pane titles a favourite ("Opus 5.5 High").
            ...(model.reasoningEffort ? { labelSuffix: formatReasoningEffortTierLabel(model.reasoningEffort) } : {}),
            icon: renderFavoriteModelOptionIcon({
                entry: props.entry,
                machineId: props.selectedMachineId,
                serverId: props.capabilityServerId,
                current: props.projectionCurrent,
            }),
            description: model.backendLabel ?? props.entry.title,
            accessibilityLabel: providerAccessibilityLabelByRefKey.get(
                buildFavoriteOptionValue(model.modelSelection),
            ),
        })),
        ...staleFavorites.map((favorite) => {
            const value = buildFavoriteOptionValue(favorite.selection);
            const source = teamFavorites.options.get(value) ?? connectedFavorites.options.get(value);
            if (source) return source;
            const modelId = normalizeFavoriteModelId(getFavoriteModelRef(favorite).modelId);
            const refused = refusedPresentationByValue.get(buildFavoriteOptionValue(favorite.selection));
            if (refused) {
                return { ...refused, icon: renderFavoriteModelOptionIcon({
                    entry: props.entry,
                    machineId: props.selectedMachineId,
                    serverId: props.capabilityServerId,
                    current: props.projectionCurrent,
                }) };
            }
            const presentation = props.favoritePresentations[favoriteModelRefIdentityKey(getFavoriteModelRef(favorite))];
            const snapshot = presentation?.providerDisplaySnapshot ?? favorite.providerDisplaySnapshot;
            const modelLabel = presentation?.modelLabel || favorite.modelLabel || modelId;
            return {
                value: buildFavoriteOptionValue(favorite.selection),
                label: modelLabel,
                ...(favorite.reasoningEffort ? { labelSuffix: formatReasoningEffortTierLabel(favorite.reasoningEffort) } : {}),
                icon: renderFavoriteModelOptionIcon({
                    entry: props.entry,
                    machineId: props.selectedMachineId,
                    serverId: props.capabilityServerId,
                    current: props.projectionCurrent,
                }),
                description: snapshot
                    ? snapshot.connectionRole === 'default' && snapshot.connectionDisplayNameMode === 'automatic'
                        ? snapshot.providerName
                        : `${snapshot.providerName} · ${snapshot.connectionName}`
                    : props.entry.title,
                accessibilityLabel: snapshot
                    ? `${snapshot.providerName}, ${snapshot.connectionName}, ${modelLabel}`
                    : undefined,
            };
        }),
    ], [
        connectedFavorites,
        props.capabilityServerId,
        props.entry,
        props.favoritePresentations,
        props.projectionCurrent,
        props.selectedMachineId,
        providerAccessibilityLabelByRefKey,
        refusedPresentationByValue,
        selectableFavorites,
        staleFavorites,
        teamFavorites,
    ]);

    const favoriteValues = React.useMemo(() => options.map((option) => option.value), [options]);
    const availableValues = React.useMemo(() => [
        ...selectableFavorites.map(model => buildFavoriteOptionValue(model.modelSelection)),
        ...teamFavorites.choices.keys(),
        ...connectedFavorites.choices.keys(),
    ], [connectedFavorites, selectableFavorites, teamFavorites]);
    const staleFavoriteByValue = React.useMemo(() => new Map(staleFavorites.map((favorite) => {
        const modelId = normalizeFavoriteModelId(getFavoriteModelRef(favorite).modelId);
        return [buildFavoriteOptionValue(favorite.selection), favorite] as const;
    })), [props.entry, staleFavorites]);
    const modelByValue = React.useMemo(() => new Map<string, FavoriteModelChoice>([
        ...connectedFavorites.choices,
        ...selectableFavorites.map((model) => {
            const ref = model.modelSelection.ref;
            const descriptor = ref.providerConnectionId === null ? null : resolveSessionModelSourceDescriptor({
                selected: ref,
                providerGroups,
            });
            return [buildFavoriteOptionValue(model.modelSelection), {
                modelSelection: model.modelSelection,
                modelId: model.modelId,
                modelLabel: model.modelLabel,
                reasoningEffort: model.reasoningEffort,
                modelConfigOptions: descriptor?.modelOptions,
            }] as const;
        }),
    ]), [connectedFavorites, providerGroups, selectableFavorites]);

    const selectedModelSelection = props.selectedModelSelection
        ?? (props.selectedBackendTargetKey === props.entry.backendTargetKey
            && props.selectedModelId.trim().length > 0
            && props.selectedModelId !== 'default'
            ? {
                v: 1 as const,
                updatedAt: 0,
                ref: {
                    agentTargetKey: props.entry.backendTargetKey,
                    providerConnectionId: null,
                    modelId: props.selectedModelId,
                },
            }
            : null);
    const selectedTeam = props.teamModels?.selectedTeamCredentialModel;
    const selectedValue = props.selectedBackendTargetKey !== props.entry.backendTargetKey ? ''
        : selectedTeam ? favoriteModelPickerKey(selectedTeam)
        : selectedModelSelection?.ref.agentTargetKey === props.entry.backendTargetKey
            ? buildFavoriteOptionValue(selectedModelSelection) : '';
    const selectedOption = options.find((option) => option.value === selectedValue) ?? null;
    const selectedFavorite = modelByValue.get(selectedValue)?.modelSelection;
    const selectedModelOption = selectedFavorite?.v === 1 && selectedFavorite.ref.providerConnectionId === null
        ? findModelOptionForEffectiveModelId(modelOptions, selectedFavorite.ref.modelId) : null;
    const selectedProviderConnectionId = selectedModelSelection
        ? readSessionModelRefProviderConnectionId(selectedModelSelection.ref) : null;
    const selectedOptionControls = React.useMemo(() => {
        const modelConfigOptions = selectedValue
            && selectedProviderConnectionId
            ? modelByValue.get(selectedValue)?.modelConfigOptions
            : selectedModelOption?.modelOptions;
        const baseControls = modelConfigOptions?.length
            ? [...(computeAcpConfigOptionControlsForProvider({
                providerId: resolveNewSessionOperationalProviderId({
                    backendTarget: props.entry.backendTarget,
                    runtimeCarrierAgentId: props.entry.agentId,
                }),
                configOptions: modelConfigOptions,
                overrides: Object.fromEntries(
                    Object.entries(props.selectedConfigOverrides ?? {}).map(([optionId, value]) => [optionId, { value }]),
                ),
            }) ?? [])]
            : [];
        const extendedContextControl = buildExtendedContextModelControl({
            model: selectedModelOption,
            effectiveModelId: selectedModelSelection?.ref.modelId,
        });
        if (extendedContextControl) baseControls.push(extendedContextControl);
        return baseControls.length > 0 ? baseControls : null;
    }, [
        props.entry,
        props.selectedConfigOverrides,
        modelByValue,
        selectedModelOption,
        selectedModelSelection?.ref.modelId,
        selectedProviderConnectionId,
        selectedValue,
    ]);
    const favoritesReady = matchingFavorites.length > 0
        && staleFavorites.every(favorite => availableValues.includes(buildFavoriteOptionValue(favorite.selection)));
    const unifiedProbe = React.useMemo(() => mergeOptionPickerProbes([
        presentDraftModelProbe(favoritesReady && modelProbe.phase === 'loading' ? { ...modelProbe, phase: 'idle' } : modelProbe),
        providerProjection.loading && !favoritesReady
            ? { phase: 'loading' as const }
            : { phase: 'idle' as const, onRefresh: () => { void providerProjection.refresh(); } },
    ]), [favoritesReady, modelProbe, providerProjection.loading, providerProjection.refresh]);

    const { entry } = props;
    const onSnapshot = React.useContext(FavoriteModelSnapshotSink);
    React.useEffect(() => {
        onSnapshot(entry.backendTargetKey, {
            entry,
            modelOptions,
            options,
            favoriteValues,
            availableValues,
            staleFavoriteByValue,
            teamModelsByValue: teamFavorites.choices,
            modelByValue,
            selectedNativeModelOption: selectedModelOption,
            selectedOptionControls,
            selectedValue,
            ...(selectedOption?.label ? { selectedLabel: selectedOption.label } : {}),
            probe: unifiedProbe ?? null,
            projectionError: providerProjection.error,
            refreshFailures: providerProjection.refreshFailures,
            retryProjection: providerProjection.refresh,
        });
    }, [
        availableValues,
        entry,
        favoriteValues,
        modelByValue,
        modelOptions,
        onSnapshot,
        options,
        selectedModelOption,
        selectedOptionControls,
        selectedOption?.label,
        selectedValue,
        staleFavoriteByValue,
        teamFavorites,
        unifiedProbe,
        providerProjection.error,
        providerProjection.refreshFailures,
        providerProjection.refresh,
    ]);

    return null;
}

export function NewSessionFavoriteModelsDetail(props: NewSessionFavoriteModelsDetailProps) {
    // New Session already owns demand for this exact Machine's Agent catalog.
    // Opening Favorites shares that current answer instead of loading once per Agent.
    const declarations = useDaemonMergedProjectionInputs({ sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS, machineId: props.selectedMachineId,
        serverId: props.capabilityServerId, enabled: Boolean(props.selectedMachineId), load: false });
    const declarationProjection = declarations.phase === 'ready' ? declarations.inputs?.pluginProjectionV2 ?? null : null;
    const settingsScope = useAccountSettingsScope();
    const favoritePresentations = useFavoriteModelPresentations(settingsScope);
    const favoriteBackendEntries = React.useMemo(() => props.resolvedBackendEntries.filter((entry) => {
        const backendIdentity = buildFavoriteBackendIdentity(entry);
        return props.favoriteModelSelections.some((favorite) => favoriteModelSelectionMatchesBackend(favorite, backendIdentity));
    }), [props.favoriteModelSelections, props.resolvedBackendEntries]);

    return (
        <FavoriteModelsPresentation {...props} favoriteBackendEntries={favoriteBackendEntries}>
            {favoriteBackendEntries.map((entry) => (
                <FavoriteBackendModelsCollector
                    declarationProjection={declarationProjection}
                    key={formatBackendTargetKeyV2(entry.backendTarget)}
                    entry={entry}
                    favoriteModelSelections={props.favoriteModelSelections}
                    favoritePresentations={favoritePresentations}
                    selectedBackendTargetKey={props.selectedBackendTargetKey}
                    selectedModelId={props.selectedModelId}
                    selectedModelSelection={props.selectedModelSelection}
                    teamModels={props.teamModels}
                    selectedConfigOverrides={props.selectedConfigOverrides}
                    selectedMachineId={props.selectedMachineId}
                    accountCatalog={props.accountCatalog}
                    capabilityServerId={props.capabilityServerId}
                    projectionCurrent={props.projectionCurrent}
                    cwd={props.cwd}
                    settings={props.settings}
                />
            ))}
        </FavoriteModelsPresentation>
    );
}

const FavoriteModelSnapshotSink = React.createContext<(targetKey: string, snapshot: FavoriteModelSnapshot) => void>(
    () => { throw new Error('Favorite model publisher is missing'); },
);

function FavoriteModelsPresentation(props: NewSessionFavoriteModelsDetailProps & React.PropsWithChildren<Readonly<{
    favoriteBackendEntries: readonly ResolvedBackendCatalogEntry[];
}>>) {
    const { favoriteBackendEntries } = props;
    const [snapshotsByTargetKey, setSnapshotsByTargetKey] = React.useState<ReadonlyMap<string, FavoriteModelSnapshot>>(() => new Map());

    React.useEffect(() => {
        const allowedTargetKeys = new Set(favoriteBackendEntries.map((entry) => entry.backendTargetKey));
        setSnapshotsByTargetKey((current) => {
            let changed = false;
            const next = new Map<string, FavoriteModelSnapshot>();
            for (const [targetKey, snapshot] of current) {
                if (!allowedTargetKeys.has(targetKey)) {
                    changed = true;
                    continue;
                }
                next.set(targetKey, snapshot);
            }
            return changed ? next : current;
        });
    }, [favoriteBackendEntries]);

    const handleSnapshot = React.useCallback((targetKey: string, snapshot: FavoriteModelSnapshot) => {
        setSnapshotsByTargetKey((current) => {
            const existing = current.get(targetKey);
            if (existing && areFavoriteModelSnapshotsEqual(existing, snapshot)) {
                return current;
            }
            const next = new Map(current);
            next.set(targetKey, snapshot);
            return next;
        });
    }, []);

    const orderedSnapshots = React.useMemo(() => favoriteBackendEntries
        .map((entry) => snapshotsByTargetKey.get(entry.backendTargetKey) ?? null)
        .filter((snapshot): snapshot is FavoriteModelSnapshot => Boolean(snapshot)), [
        favoriteBackendEntries,
        snapshotsByTargetKey,
    ]);
    const options = React.useMemo(() => orderedSnapshots.flatMap((snapshot) => {
        const reason = props.unavailableBackendReasonByKey?.get(snapshot.entry.backendTargetKey);
        return reason ? snapshot.options.map(option => ({
            ...option,
            disabled: true,
            description: reason,
            descriptionLines: undefined,
            accessibilityLabel: [option.accessibilityLabel ?? option.label, reason].join(', '),
        })) : snapshot.options;
    }), [orderedSnapshots, props.unavailableBackendReasonByKey]);
    const favoriteValues = React.useMemo(() => new Set(orderedSnapshots.flatMap((snapshot) => snapshot.favoriteValues)), [orderedSnapshots]);
    const availableValues = React.useMemo(() => new Set(orderedSnapshots.flatMap((snapshot) =>
        props.unavailableBackendReasonByKey?.has(snapshot.entry.backendTargetKey) ? [] : snapshot.availableValues,
    )), [orderedSnapshots, props.unavailableBackendReasonByKey]);
    const selectedSnapshot = orderedSnapshots.find((snapshot) => snapshot.selectedValue.length > 0) ?? null;
    const selectedValue = selectedSnapshot?.selectedValue ?? '';
    const projectionErrors = orderedSnapshots.flatMap((snapshot) => (
        snapshot.projectionError ? [{ snapshot, error: snapshot.projectionError }] : []
    ));
    const projectionFailures = orderedSnapshots.flatMap((snapshot) => (
        snapshot.refreshFailures.map((failure) => ({ snapshot, failure }))
    ));
    const unifiedProbe = React.useMemo(() => mergeOptionPickerProbes([
        props.refreshProbe ?? null,
        ...orderedSnapshots.map((snapshot) => snapshot.probe),
    ]), [orderedSnapshots, props.refreshProbe]);
    const snapshotByOptionValue = React.useMemo(() => {
        const out = new Map<string, FavoriteModelSnapshot>();
        for (const snapshot of orderedSnapshots) {
            for (const option of snapshot.options) {
                out.set(option.value, snapshot);
            }
        }
        return out;
    }, [orderedSnapshots]);
    const selectFavorite = React.useCallback((value: string) => {
        if (!availableValues.has(value)) return;
        const snapshot = snapshotByOptionValue.get(value);
        const teamModel = snapshot?.teamModelsByValue.get(value);
        if (teamModel) {
            void props.teamModels?.onSelectTeamCredentialModel?.(teamModel);
            return;
        }
        const model = snapshot?.modelByValue.get(value);
        if (!snapshot || !model) return;
        const providerId = resolveNewSessionOperationalProviderId({
            backendTarget: snapshot.entry.backendTarget,
            runtimeCarrierAgentId: snapshot.entry.agentId,
        });
        props.onSelectFavoriteModel(
            snapshot.entry,
            model.modelSelection,
            sanitizeNewSessionConfigOverridesForModelSelection({
                providerId,
                configOptions: null,
                modelOptions: snapshot.modelOptions,
                selectedModelId: model.modelId,
                selectedModelConfigOptions: model.modelSelection.v === 1 && model.modelSelection.ref.providerConnectionId === null
                    ? undefined : model.modelConfigOptions ?? [],
                selectedConfigOverrides: model.reasoningEffort === undefined
                    ? props.selectedConfigOverrides
                    : {
                        ...props.selectedConfigOverrides,
                        [PROVIDER_REASONING_EFFORT_OPTION_ID]: model.reasoningEffort,
                    },
            }),
            ...(model.connectedAccountBinding ? [model.connectedAccountBinding] as const : []),
        );
    }, [availableValues, props.onSelectFavoriteModel, props.selectedConfigOverrides, props.teamModels, snapshotByOptionValue]);
    const shortcutSlotByKey = React.useMemo(() => new Map(
        [...assignFavoriteModelSlots(props.favoriteModelSelections.map(({ selection }) => buildFavoriteOptionValue(selection)))]
            .filter(([key]) => availableValues.has(key)),
    ), [availableValues, props.favoriteModelSelections]);
    const quickActionShortcuts = React.useMemo(() => [...shortcutSlotByKey].map(([key, slot]) => ({
        shortcut: `cmd+${slot}` as const,
        onActivate: () => selectFavorite(key),
    })), [selectFavorite, shortcutSlotByKey]);
    const favoriteOptions = React.useMemo<OptionPickerFavoriteOptions<string>>(() => ({
        values: favoriteValues,
        shortcutSlotByKey,
        isFavoritable: (option) => favoriteValues.has(option.value) || availableValues.has(option.value),
        onToggle: (option) => {
            const snapshot = snapshotByOptionValue.get(option.value);
            if (!snapshot) return;
            const staleFavorite = snapshot.staleFavoriteByValue.get(option.value);
            if (staleFavorite) {
                props.onRemoveFavoriteModelSelection?.(staleFavorite);
                return;
            }
            const model = snapshot.modelByValue.get(option.value);
            if (!model) return;
            props.onToggleFavoriteModel(snapshot.entry, model);
        },
    }), [
        availableValues,
        favoriteValues,
        props.onRemoveFavoriteModelSelection,
        props.onToggleFavoriteModel,
        shortcutSlotByKey,
        snapshotByOptionValue,
    ]);

    return (
        <View style={styles.container}>
            <FavoriteModelSnapshotSink.Provider value={handleSnapshot}>{props.children}</FavoriteModelSnapshotSink.Provider>
            {options.length > 0 || projectionErrors.length > 0 || projectionFailures.length > 0 || unifiedProbe?.phase !== 'idle' ? (
                <OptionPickerOverlay
                    fillAvailableSpace
                    title={t('profiles.groups.favorites')}
                    effectiveLabel={selectedSnapshot?.selectedLabel}
                    notes={[]}
                    summary={projectionErrors.length > 0 || projectionFailures.length > 0 ? (
                        <>
                            {projectionErrors.map(({ snapshot, error }) => (
                                <ProviderErrorItems
                                    key={`${snapshot.entry.backendTargetKey}:projection`}
                                    error={error}
                                    retry={snapshot.retryProjection}
                                />
                            ))}
                            {projectionFailures.map(({ snapshot, failure }) => (
                                <ProviderErrorItems
                                    key={`${snapshot.entry.backendTargetKey}:${failure.error.connectedAccountTarget
                                        ? connectedAccountModelTargetKey(failure.error.connectedAccountTarget) : failure.connectionId}`}
                                    error={failure.error}
                                    retry={snapshot.retryProjection}
                                />
                            ))}
                        </>
                    ) : undefined}
                    options={options}
                    selectedValue={selectedValue}
                    emptyText={t('agentInput.model.unavailable')}
                    canEnterCustomValue={false}
                    optionTestIDPrefix="new-session-favorite-model-option"
                    refreshTestID="new-session-favorite-model-refresh"
                    probe={unifiedProbe ?? undefined}
                    selectedOptionControls={availableValues.has(selectedValue) ? selectedSnapshot?.selectedOptionControls ?? undefined : undefined}
                    onSelectOptionControlValue={(configId, valueId) => {
                        if (!selectedSnapshot || !availableValues.has(selectedValue)) return;
                        const model = selectedSnapshot.modelByValue.get(selectedValue);
                        if (!model || model.modelSelection.v !== 1) return;
                        if (configId === EXTENDED_CONTEXT_MODEL_TOGGLE_OPTION_ID) {
                            const modelId = resolveExtendedContextModelIdForToggle({
                                model: selectedSnapshot.selectedNativeModelOption,
                                enabled: valueId === 'true',
                            });
                            if (!modelId) return;
                            props.onSelectFavoriteModel(
                                selectedSnapshot.entry,
                                {
                                    ...model.modelSelection,
                                    updatedAt: Date.now(),
                                    ref: { ...model.modelSelection.ref, modelId },
                                },
                                props.selectedConfigOverrides,
                            );
                            return;
                        }
                        props.onSelectFavoriteModelOptionValue?.(
                            selectedSnapshot.entry,
                            model.modelSelection,
                            configId,
                            valueId,
                        );
                    }}
                    favoriteOptions={favoriteOptions}
                    quickActionShortcuts={quickActionShortcuts}
                    autoFocusInputOnWeb={quickActionShortcuts.length > 0}
                    onSelect={selectFavorite}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    container: {
        flex: 1,
        minHeight: 0,
        gap: 12,
    },
}));
