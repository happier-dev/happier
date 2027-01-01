import * as React from 'react';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';

import { useUnistyles } from 'react-native-unistyles';

import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { useNewSessionAvailabilityState } from './useNewSessionAvailabilityState';
import { isSessionCapableBackendEntry, type NewSessionProfileAvailabilityReason } from '@/components/sessions/new/modules/newSessionAgentSelection';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import type { OptionPickerProbeState } from '@/components/sessions/pickers/OptionPickerOverlay';
import type { FavoriteModelSelectionV1 } from '@/sync/domains/models/favoriteModelSelections';
import type { NewSessionAgentPickerViewV1 } from '@/sync/domains/state/newSessionInteractionSchemas';
import type { SessionModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import type { NewSessionEngineOptionDetailProps } from '@/components/sessions/new/components/NewSessionEngineOptionDetail';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { buildSessionAgentPickerOptions } from '@/components/sessions/agentPicker/buildSessionAgentPickerOptions';
import { mergeOptionPickerProbes } from '@/components/sessions/pickers/mergeOptionPickerProbes';
import { wasMachineAgentLastSeenAbsent } from '@/components/machines/agents/machineAgentPresentation';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { presentMachineAgentSetupRow, resolveMachineAgentRailGroup, resolveMachineAgentSetupRow, type MachineAgentSetupRow } from '@/components/sessions/agentPicker/machineAgentSetupRow';
import type { SessionAgentPickerSelection } from '@/components/sessions/agentPicker/buildSessionAgentPickerDetailContent';
import { buildNewSessionAgentPickerOptionInteractions } from './buildNewSessionAgentPickerOptionInteractions';
import {
    buildNewSessionFavoriteModelsPickerOption,
    type FavoriteModelTogglePayload,
} from './newSessionFavoriteModelsPickerOption';
import { resolveNewSessionAgentPickerOptionPresentation } from './resolveNewSessionAgentPickerOptionPresentation';
import { resolveNewSessionAgentPickerSelectionContext } from './resolveNewSessionAgentPickerSelectionContext';

const ENGINE_FAVORITE_RAIL_ICON_SIZE = 14;

type BuildNewSessionAgentPickerOptionsParams = Readonly<{
    selectedProfileId: string | null;
    profileMap: ReadonlyMap<string, AIBackendProfile>;
    resolvedBackendEntries: readonly ResolvedBackendCatalogEntry[];
    machineAllowedAgentIds?: readonly string[];
    getCompatibleProfileBackendEntries: (profile: AIBackendProfile) => readonly ResolvedBackendCatalogEntry[];
    isBackendEntrySelectable: (entry: ResolvedBackendCatalogEntry) => boolean;
    getBackendEntryUnavailabilityReason?: (entry: ResolvedBackendCatalogEntry) => NewSessionProfileAvailabilityReason | null;
    /** Why this Agent can't run in the sandbox or server folder the draft points at. */
    getBackendEntryPlaceRefusal?: (entry: ResolvedBackendCatalogEntry) => string | null;
    getBackendEntryPlacementAvailability?: ReturnType<typeof useNewSessionAvailabilityState>['getBackendEntryPlacementAvailability'];
    getEngineSelectionForTargetKey?: (targetKey: string) => SessionAgentPickerSelection;
    selectBackendTarget?: (entry: ResolvedBackendCatalogEntry) => void;
    selectEngineSelection?: (entry: ResolvedBackendCatalogEntry, selection: SessionAgentPickerSelection) => void;
    selectedMachineId: string | null;
    /** Set for a saved cloud computer: where its models come from, null being the Account's catalog. */
    modelMachineId?: string | null;
    capabilityServerId: string;
    projectionCurrent: boolean;
    selectedPath: string | null;
    selectedBackendTargetKey: string;
    selectedRuntimeDescriptor?: RuntimeDescriptorV1 | null;
    selectedModelDiscovery?: NewSessionEngineOptionDetailProps['modelDiscovery'];
    selectedModelId?: string;
    /** A step chooses the Agent only. Its setup and model detail belong to New Session. */
    stepChoice?: true;
    selectedModelSelection?: NewSessionEngineOptionDetailProps['selectedModelSelection'];
    selectedConfigOverrides?: Readonly<Record<string, string>>;
    refreshProbe?: OptionPickerProbeState | null;
    favoriteModelSelections?: readonly FavoriteModelSelectionV1[];
    favoriteBackendTargetKeys?: ReadonlyArray<string>;
    onSelectFavoriteModel?: Parameters<typeof buildNewSessionFavoriteModelsPickerOption>[0]['onSelectFavoriteModel'];
    onSelectFavoriteModelOptionValue?: (
        entry: ResolvedBackendCatalogEntry,
        modelSelection: SessionModelSelectionV1,
        configId: string,
        valueId: string,
    ) => void;
    onToggleFavoriteModel?: (entry: ResolvedBackendCatalogEntry, model: FavoriteModelTogglePayload) => void;
    onUpdateFavoriteModelReasoningEffort?: NewSessionEngineOptionDetailProps['onUpdateFavoriteModelReasoningEffort'];
    onToggleFavoriteBackendTarget?: (targetKey: string) => void;
    onRemoveFavoriteModelSelection?: (favorite: FavoriteModelSelectionV1) => void;
    onRememberAgentPickerView?: (view: NewSessionAgentPickerViewV1) => void;
    providerProjection?: NewSessionEngineOptionDetailProps['providerProjection'];
    teamModels?: NewSessionEngineOptionDetailProps['teamModels'];
    /** Known only for the selected Agent: the hook that resolves it follows the selection. */
    selectedNativeSourceLabel?: string | null;
    includeSelectedConfiguredDefaultModel?: boolean;
    selectedConnectedServices?: ConnectedServiceBindingsV2 | null;
    /** The agent on the composer's machine, from the one inventory owner (null: nothing known yet). */
    getBackendEntryMachineAgent?: (entry: ResolvedBackendCatalogEntry) => MachineAgent | null;
    /** The compact setup form for an agent that isn't ready here, shown in the right pane instead of its models. */
    renderMachineAgentSetup?: (entry: ResolvedBackendCatalogEntry, agent: MachineAgent) => React.ReactNode;
    /** Install from the rail's download glyph, through the install Action and its own confirmation. */
    installMachineAgent?: (agent: MachineAgent) => void;
    canManageMachine?: boolean;
    /** The composer's machine name, for the rail group headings. */
    selectedMachineName?: string | null;
    /**
     * The composer machine's inventory status, from the one inventory owner (`useMachineAgents`). While it has no
     * ready report, Agents are unready with no per-row reason; the open Agent's pane says why once.
     */
    machineAgentsStatus?: MachineAgentsSnapshot['status'];
    /** The sleeping computer wakes for this start, so its last known Agents stand and the pane doesn't call it offline. */
    machineStartsOnSend?: boolean;
}>;

type MachineAgentsPaneStatus = Readonly<{
    modelSummary?: string;
    refreshProbe?: OptionPickerProbeState | null;
}>;

/**
 * Why the strip's Agents are unready when the machine has not given a ready report, said once in the open Agent's
 * pane. The inventory owner's status is the only input; the per-entry `agent-not-ready` reason (the selection owner's
 * classification) only decides whether any Agent is waiting on it. A read failure is the pane's one failure line, whose
 * Retry is the caller's existing refresh (`refreshProbe`, which carries the inventory owner's refresh).
 */
function resolveMachineAgentsPaneStatus(params: Readonly<{
    status: MachineAgentsSnapshot['status'] | undefined;
    machineName: string | null | undefined;
    anyAgentWaitingOnMachine: boolean;
    refreshProbe: OptionPickerProbeState | null | undefined;
}>): MachineAgentsPaneStatus | null {
    if (!params.anyAgentWaitingOnMachine) return null;
    switch (params.status) {
        case undefined:
        case 'ready':
            return null;
        case 'offline':
            return { modelSummary: params.machineName
                ? t('machineAgents.offlineNote', { machine: params.machineName })
                : t('machineAgents.offlineUnknown') };
        // `idle` is the instant before the open picker's demand starts the check: the same fact for the person.
        case 'idle':
        case 'loading':
            return { modelSummary: t('machineAgents.checkingAgents') };
        case 'error':
            return { refreshProbe: mergeOptionPickerProbes([
                params.refreshProbe,
                { phase: 'idle', failed: true, refreshErrorMessage: t('machineAgents.unknown') },
            ]) ?? null };
    }
}

export type NewSessionAgentPickerOptionsState = Readonly<{
    agentPickerOptions?: ReadonlyArray<AgentInputChipPickerOption>;
    machineAgentsPaneStatus?: MachineAgentsPaneStatus;
    selectableBackendEntries: readonly ResolvedBackendCatalogEntry[];
}>;

function EngineFavoritePickerIcon(props: Readonly<{ favorite: boolean }>) {
    const { theme } = useUnistyles();
    const selectedColor = theme.dark ? theme.colors.text.primary : theme.colors.button.primary.background;
    return (
        <Icon
            name="star"
            size={ENGINE_FAVORITE_RAIL_ICON_SIZE}
            color={props.favorite ? selectedColor : theme.colors.text.secondary}
            weight={props.favorite ? 'fill' : 'regular'}
        />
    );
}

export function buildNewSessionAgentPickerOptions(
    params: BuildNewSessionAgentPickerOptionsParams,
): NewSessionAgentPickerOptionsState {
    const allowedAgentIds = params.machineAllowedAgentIds && new Set(params.machineAllowedAgentIds.map(normalizeBundledAgentRoutingId));
    const sessionCapableBackendEntries = params.resolvedBackendEntries.filter((entry) => (
        isSessionCapableBackendEntry(entry)
        && (!allowedAgentIds || allowedAgentIds.has(normalizeBundledAgentRoutingId(entry.agentId)))
    ));
    const {
        profileForAgentSelection,
        compatibleBackendTargetKeys,
        selectableBackendEntries,
    } = resolveNewSessionAgentPickerSelectionContext({
        selectedProfileId: params.selectedProfileId,
        profileMap: params.profileMap,
        resolvedBackendEntries: sessionCapableBackendEntries,
        getCompatibleProfileBackendEntries: params.getCompatibleProfileBackendEntries,
        isBackendEntrySelectable: entry => !params.getBackendEntryPlaceRefusal?.(entry) && params.isBackendEntrySelectable(entry),
    });

    const hasNonBuiltInBackend = sessionCapableBackendEntries.some((entry) => entry.kind !== 'builtInAgent');
    if (!params.stepChoice && !allowedAgentIds && sessionCapableBackendEntries.length <= 1 && !hasNonBuiltInBackend) {
        return {
            selectableBackendEntries,
        };
    }

    const machineAgentsPaneStatus = resolveMachineAgentsPaneStatus({
        status: params.machineStartsOnSend && params.machineAgentsStatus === 'offline' ? undefined : params.machineAgentsStatus,
        machineName: params.selectedMachineName,
        anyAgentWaitingOnMachine: sessionCapableBackendEntries.some((entry) => (
            params.getBackendEntryUnavailabilityReason?.(entry)?.startsWith('agent-not-ready:') === true
        )),
        refreshProbe: params.refreshProbe,
    });

    const modelMachineId = params.modelMachineId === undefined ? params.selectedMachineId : params.modelMachineId;
    const unavailableBackendReasonByKey = params.favoriteModelSelections?.length ? new Map<string, string>() : undefined;
    const favoriteOption = params.onSelectFavoriteModel && params.onToggleFavoriteModel
        ? buildNewSessionFavoriteModelsPickerOption({
            favoriteModelSelections: params.favoriteModelSelections ?? [],
            resolvedBackendEntries: sessionCapableBackendEntries,
            compatibleBackendTargetKeys,
            unavailableBackendReasonByKey,
            selectedBackendTargetKey: params.selectedBackendTargetKey,
            selectedModelId: params.selectedModelId ?? '',
            selectedModelSelection: params.selectedModelSelection,
            teamModels: params.teamModels,
            selectedConfigOverrides: params.selectedConfigOverrides,
            selectedMachineId: modelMachineId,
            accountCatalog: params.modelMachineId === null,
            capabilityServerId: params.capabilityServerId,
            projectionCurrent: params.projectionCurrent,
            selectedPath: params.selectedPath,
                refreshProbe: params.refreshProbe,
            onSelectFavoriteModel: params.onSelectFavoriteModel,
            onSelectFavoriteModelOptionValue: params.onSelectFavoriteModelOptionValue,
            onUpdateFavoriteModelReasoningEffort: params.onUpdateFavoriteModelReasoningEffort,
            onToggleFavoriteModel: params.onToggleFavoriteModel,
            onRemoveFavoriteModelSelection: params.onRemoveFavoriteModelSelection,
            onRememberAgentPickerView: params.onRememberAgentPickerView,
        })
        : null;

    return {
        ...(params.stepChoice && machineAgentsPaneStatus ? { machineAgentsPaneStatus } : {}),
        agentPickerOptions: buildSessionAgentPickerOptions({
            entries: sessionCapableBackendEntries,
            identityScope: {
                machineId: params.selectedMachineId,
                serverId: params.capabilityServerId,
                current: params.projectionCurrent,
            },
            machineAgentScope: params.getBackendEntryMachineAgent && params.selectedMachineId
                ? JSON.stringify([params.capabilityServerId, params.selectedMachineId, params.favoriteBackendTargetKeys ?? []]) : undefined,
            favoriteBackendTargetKeys: params.favoriteBackendTargetKeys ?? [],
            leadingOptions: favoriteOption ? [favoriteOption] : [],
            resolvePresentation: (entry) => {
                const placement = params.getBackendEntryPlacementAvailability?.(entry);
                const agent = params.getBackendEntryMachineAgent?.(entry) ?? null;
                const group = params.getBackendEntryMachineAgent && !placement?.hasPresetProgram ? resolveMachineAgentRailGroup({
                    agent,
                    inventoryStatus: params.machineAgentsStatus,
                    selected: entry.backendTargetKey === params.selectedBackendTargetKey,
                    cloudPreferred: placement?.preferred === 'cloud' && placement.provisional !== true,
                }) : null;
                if (group?.placementPending) {
                    const status = t('machineAgents.checking');
                    unavailableBackendReasonByKey?.set(entry.backendTargetKey, status);
                    return { disabled: true, muted: true, accessibilityLabel: `${entry.title}, ${status}`,
                        section: group.section };
                }
                // The rail is one narrow line per Agent; the start line names the place.
                if (params.getBackendEntryPlaceRefusal?.(entry)) {
                    const subtitle = t('machineAgents.cannotRunHere');
                    unavailableBackendReasonByKey?.set(entry.backendTargetKey, subtitle);
                    return { disabled: true, muted: true, subtitle, ...(group?.section ? { section: group.section } : {}) };
                }
                const selectable = params.isBackendEntrySelectable(entry);
                const presentation = resolveNewSessionAgentPickerOptionPresentation({
                    entry,
                    profileForAgentSelection,
                    compatibleBackendTargetKeys,
                    selectable,
                    unavailabilityReason: selectable
                        ? null
                        : params.getBackendEntryUnavailabilityReason?.(entry) ?? null,
                });
                if (presentation.disabled) {
                    unavailableBackendReasonByKey?.set(entry.backendTargetKey, presentation.subtitle ?? t('common.unavailable'));
                }
                const setup = resolveMachineAgentSetupOption(params, entry);
                if (setup) {
                    const row = presentMachineAgentSetupRow(setup, {
                        backendTargetKey: entry.backendTargetKey,
                        installMachineAgent: params.installMachineAgent,
                        canManageMachine: params.canManageMachine,
                    });
                    return params.stepChoice ? { ...row, disabled: true } : row;
                }
                if (group && wasMachineAgentLastSeenAbsent(agent)) {
                    const subtitle = t('machineAgents.lastSeenNotInstalled');
                    if (entry.backendTargetKey !== params.selectedBackendTargetKey) {
                        unavailableBackendReasonByKey?.set(entry.backendTargetKey, subtitle);
                        return null;
                    }
                    return { ...presentation, ...group, subtitle, accessibilityLabel: `${entry.title}, ${subtitle}` };
                }
                return group?.section ? { ...presentation, muted: true, section: group.section } : presentation;
            },
            resolveRailAction: ({ entry, favorite }) => (params.onToggleFavoriteBackendTarget ? {
                testID: `new-session-engine-favorite-rail:${entry.backendTargetKey}`,
                accessibilityLabel: favorite
                    ? t('profiles.actions.removeFromFavorites')
                    : t('profiles.actions.addToFavorites'),
                selected: favorite,
                icon: <EngineFavoritePickerIcon favorite={favorite} />,
                onPress: () => {
                    params.onToggleFavoriteBackendTarget?.(entry.backendTargetKey);
                },
            } : undefined),
            resolveBehavior: ({ entry, presentation, favorite }) => {
                if (!params.getEngineSelectionForTargetKey || !params.selectBackendTarget || !params.selectEngineSelection) return {};
                // Ineligible executables open setup. Credential choice stays in
                // model/source detail and is admitted separately at Start.
                const setup = resolveMachineAgentSetupOption(params, entry);
                if (setup && params.renderMachineAgentSetup) {
                    const renderSetup = params.renderMachineAgentSetup;
                    return {
                        closeOnSelectImmediate: false,
                        renderDetailContent: () => renderSetup(entry, setup.agent),
                    };
                }
                return buildNewSessionAgentPickerOptionInteractions({
                    selectedProfileId: params.selectedProfileId,
                entry,
                disabled: presentation.disabled,
                preferredPlacement: params.getBackendEntryPlacementAvailability?.(entry).preferred,
                selectedMachineId: modelMachineId,
                accountCatalog: params.modelMachineId === null ? true : undefined,
                capabilityServerId: params.capabilityServerId,
                selectedPath: params.selectedPath,
                        refreshProbe: params.refreshProbe,
                favoriteModelSelections: params.favoriteModelSelections ?? [],
                onToggleFavoriteModel: params.onToggleFavoriteModel,
                onUpdateFavoriteModelReasoningEffort: params.onUpdateFavoriteModelReasoningEffort,
                favoriteEngine: params.onToggleFavoriteBackendTarget ? {
                    favorite,
                    onToggle: () => {
                        params.onToggleFavoriteBackendTarget?.(entry.backendTargetKey);
                    },
                } : undefined,
                ...(entry.backendTargetKey === params.selectedBackendTargetKey && params.providerProjection
                    ? { providerProjection: params.providerProjection } : {}),
                teamModels: params.teamModels,
                nativeSourceLabel: entry.backendTargetKey === params.selectedBackendTargetKey ? params.selectedNativeSourceLabel : null,
                // The detail can start the shared catalog read before the composer demands it.
                includeConfiguredDefaultModel: entry.backendTargetKey === params.selectedBackendTargetKey
                    && params.includeSelectedConfiguredDefaultModel,
                runtimeDescriptorV1: entry.backendTargetKey === params.selectedBackendTargetKey ? params.selectedRuntimeDescriptor : null,
                modelDiscovery: entry.backendTargetKey === params.selectedBackendTargetKey ? params.selectedModelDiscovery : undefined,
                ...(entry.backendTargetKey === params.selectedBackendTargetKey && 'selectedConnectedServices' in params
                    ? { connectedServices: params.selectedConnectedServices } : {}),
                onRememberAgentPickerView: params.onRememberAgentPickerView,
                getEngineSelectionForTargetKey: params.getEngineSelectionForTargetKey,
                selectBackendTarget: params.selectBackendTarget,
                selectEngineSelection: params.selectEngineSelection,
                modelSummary: machineAgentsPaneStatus?.modelSummary
                    ?? (params.modelMachineId === null ? t('agentInput.model.presetAsleepNote') : undefined),
                ...(machineAgentsPaneStatus?.refreshProbe ? { refreshProbe: machineAgentsPaneStatus.refreshProbe } : {}),
                });
            },
        }),
        selectableBackendEntries,
    };
}

function resolveMachineAgentSetupOption(
    params: Pick<BuildNewSessionAgentPickerOptionsParams, 'getBackendEntryMachineAgent' | 'getBackendEntryPlaceRefusal' | 'getBackendEntryPlacementAvailability'
        | 'renderMachineAgentSetup' | 'isBackendEntrySelectable' | 'stepChoice'>,
    entry: ResolvedBackendCatalogEntry,
): MachineAgentSetupRow | null {
    if ((!params.renderMachineAgentSetup && !params.stepChoice) || params.isBackendEntrySelectable(entry) || params.getBackendEntryPlaceRefusal?.(entry)
        || params.getBackendEntryPlacementAvailability?.(entry).hasPresetProgram) return null;
    return resolveMachineAgentSetupRow(params.getBackendEntryMachineAgent?.(entry));
}
