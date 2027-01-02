import * as React from 'react';
import type { ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';

import {
    resolveNewSessionCapabilityProbeContext,
    resolveNewSessionModelCapabilityProbeContext,
    resolveNewSessionOperationalBackendTarget,
    withNewSessionConfigOptionOverrides,
} from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { useSettingsSelector } from '@/sync/store/hooks';
import { getAgentUiSettingsKeys } from '@/agents/catalog/useAgentUiSettings';
import { resolveCatalogAgentIdForBackendTarget } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type {
    AgentPluginSettingsReadiness,
    AgentPluginSettingsSnapshot,
} from '@/agents/registry/registryUiBehavior';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import { presentDraftModelProbe } from '@/components/sessions/new/modules/presentDraftModelProbe';
import { useNewSessionPreflightConfigOptionsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightConfigOptionsState';
import { useNewSessionPreflightSessionModesState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightSessionModesState';
import { useNewSessionAfterFirstPaint } from '@/components/sessions/new/hooks/screenModel/newSessionPostPaint';

type ModelOptionsProbeState = ReturnType<typeof useNewSessionPreflightModelsState>['probe'];

type AcpSessionModeProbeState = Readonly<{
    phase: 'idle' | 'loading' | 'refreshing';
    onRefresh: (() => void) | undefined;
    onOpen?: () => void;
}>;

type AcpConfigOptionsProbeState = ReturnType<typeof useNewSessionPreflightConfigOptionsState>['probe'];

export function useNewSessionScreenPreflightState(params: Readonly<{
    backendTarget: PersistedBackendTargetRefV2;
    modelId?: string | null;
    runtimeDescriptorV1?: RuntimeDescriptorV1 | null;
    cloudSession?: Readonly<{ modeOptions: ReturnType<typeof useNewSessionPreflightSessionModesState>['modeOptions'] }>;
    runtimeCarrierAgentId?: string | null;
    selectedProfileId?: string | null;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    pluginSettingsReadiness?: AgentPluginSettingsReadiness | null;
    selectedMachineId: string | null;
    homeCloudModels?: Parameters<typeof useNewSessionPreflightModelsState>[0]['homeCloudModels'];
    capabilityServerId: string;
    cwd: string | null;
    includeConfiguredDefaultModel?: boolean;
    connectedServicesBindingsPayload?: ConnectedServiceBindingsV2 | null;
    selectedTeamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
    connectedServicesModelProbeCacheIdentity?: string | null;
    /** Inherited authentication cannot be probed as Native while its catalog is unread. */
    connectedAccountDefaultsReady?: boolean;
    /**
     * `false`: read cached probe results only and send no probe to the machine (an embedded
     * composer before the person reaches for it). Cache identity is unchanged, so the probes
     * that start on intent land in the same entries.
     */
    machineProbesEnabled?: boolean;
    configOptionOverrides?: Readonly<Record<string, string>> | null;
}>): Readonly<{
    connectedAccountSelected: boolean;
    preflightModels: ReturnType<typeof useNewSessionPreflightModelsState>['preflightModels'];
    preflightModelsTargetKey: ReturnType<typeof useNewSessionPreflightModelsState>['preflightModelsTargetKey'];
    unavailableConfiguredDefaultModel: ReturnType<typeof useNewSessionPreflightModelsState>['unavailableConfiguredDefaultModel'];
    modelOptions: ReturnType<typeof useNewSessionPreflightModelsState>['modelOptions'];
    selectedModelDiscovery: ReturnType<typeof useNewSessionPreflightModelsState> | undefined;
    connectedServicesForProviderProjection: ConnectedServiceBindingsV2 | undefined;
    modelOptionsProbeState: ModelOptionsProbeState;
    modelDiscoveryFailed: boolean;
    preflightSessionModes: ReturnType<typeof useNewSessionPreflightSessionModesState>['preflightModes'];
    acpSessionModeOptions: ReturnType<typeof useNewSessionPreflightSessionModesState>['modeOptions'];
    acpSessionModeProbeState: AcpSessionModeProbeState;
    acpConfigOptions: ReturnType<typeof useNewSessionPreflightConfigOptionsState>['configOptions'];
    acpConfigOptionsUnavailable: boolean;
    acpModelConfigOptionId: ReturnType<typeof useNewSessionPreflightConfigOptionsState>['modelConfigOptionId'];
    acpConfigOptionsProbeState: AcpConfigOptionsProbeState;
}> {
    const pluginSettingsReady = params.pluginSettingsReadiness === null
        || params.pluginSettingsReadiness === undefined
        || params.pluginSettingsReadiness.ready;
    const probesEnabled = pluginSettingsReady && params.connectedAccountDefaultsReady !== false;
    const effectivePluginSettings = probesEnabled ? params.pluginSettings : null;
    const machineProbesEnabled = useNewSessionAfterFirstPaint(probesEnabled && params.machineProbesEnabled !== false);
    const operationalBackendTarget = React.useMemo(() => resolveNewSessionOperationalBackendTarget({
        backendTarget: params.backendTarget,
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
    }), [params.backendTarget, params.runtimeCarrierAgentId]);
    const behaviorAgentId = params.runtimeCarrierAgentId?.trim()
        || resolveCatalogAgentIdForBackendTarget(operationalBackendTarget);
    const runtimeSettingsKeys = React.useMemo(() => getAgentUiSettingsKeys({
        agentIds: behaviorAgentId ? [behaviorAgentId] : [],
        machineId: params.selectedMachineId,
        domain: 'runtime',
    }), [behaviorAgentId, params.selectedMachineId]);
    const capabilityProbeContext = useSettingsSelector(React.useCallback((settings) => {
        if (!probesEnabled) return null;
        return resolveNewSessionCapabilityProbeContext({
            backendTarget: params.backendTarget,
            modelId: params.modelId,
            settings,
            selectedProfileId: params.selectedProfileId,
            runtimeCarrierAgentId: params.runtimeCarrierAgentId,
            machineId: params.selectedMachineId,
            pluginSettings: effectivePluginSettings,
        });
    }, [effectivePluginSettings, params.backendTarget, params.modelId, params.runtimeCarrierAgentId, params.selectedMachineId, params.selectedProfileId, probesEnabled]), runtimeSettingsKeys);
    const modelCapabilityProbeContext = useSettingsSelector(React.useCallback((settings) => {
        if (!probesEnabled) return null;
        return resolveNewSessionModelCapabilityProbeContext({
            backendTarget: params.backendTarget,
            modelId: params.runtimeDescriptorV1 ? undefined : params.modelId,
            settings,
            selectedProfileId: params.selectedProfileId,
            runtimeCarrierAgentId: params.runtimeCarrierAgentId,
            machineId: params.selectedMachineId,
            pluginSettings: effectivePluginSettings,
            runtimeDescriptorV1: params.runtimeDescriptorV1,
            connectedServices: params.connectedServicesBindingsPayload,
            connectedServicesCacheIdentity: params.connectedServicesModelProbeCacheIdentity,
        });
    }, [effectivePluginSettings, params.backendTarget, params.connectedServicesBindingsPayload, params.connectedServicesModelProbeCacheIdentity, params.modelId, params.runtimeCarrierAgentId, params.runtimeDescriptorV1, params.selectedMachineId, params.selectedProfileId, probesEnabled]), runtimeSettingsKeys);

    const modelProbeContext = React.useMemo(
        () => params.runtimeDescriptorV1 ? modelCapabilityProbeContext
            : withNewSessionConfigOptionOverrides(modelCapabilityProbeContext, params.configOptionOverrides),
        [modelCapabilityProbeContext, params.configOptionOverrides, params.runtimeDescriptorV1],
    );
    const sharedCapabilityProbeContext = React.useMemo(
        () => withNewSessionConfigOptionOverrides(capabilityProbeContext, params.configOptionOverrides),
        [capabilityProbeContext, params.configOptionOverrides],
    );

    const modelDiscovery = useNewSessionPreflightModelsState({
        backendTarget: operationalBackendTarget,
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
        selectedMachineId: params.selectedMachineId,
        capabilityServerId: params.capabilityServerId,
        cwd: params.cwd,
        homeCloudModels: params.homeCloudModels,
        includeConfiguredDefaultModel: !params.runtimeDescriptorV1 && params.includeConfiguredDefaultModel,
        probeContext: modelProbeContext,
        selectedTeamCredentialModel: params.selectedTeamCredentialModel,
        includeBorrowedPoolModels: true,
        enabled: machineProbesEnabled,
    });
    const {
        usesNativeCatalog, usesBorrowedPoolCatalog, connectedAccountSelected, preflightModels, preflightModelsTargetKey,
        unavailableConfiguredDefaultModel, modelOptions, probe: modelOptionsProbe, connectedServicesForProviderProjection,
    } = modelDiscovery;
    // Modes and options come from the same computer and account as the models.
    const controlsProbeContext = usesNativeCatalog ? modelProbeContext : sharedCapabilityProbeContext;
    const { preflightModes: preflightSessionModes, modeOptions: acpSessionModeOptions, probe: acpSessionModeProbe } =
        useNewSessionPreflightSessionModesState({
            backendTarget: operationalBackendTarget,
            runtimeCarrierAgentId: params.runtimeCarrierAgentId,
            selectedMachineId: params.selectedMachineId,
            capabilityServerId: params.capabilityServerId,
            cwd: params.cwd,
            probeContext: controlsProbeContext,
            enabled: machineProbesEnabled && !params.cloudSession && !params.runtimeDescriptorV1 && !usesBorrowedPoolCatalog,
            canProbeWhenOpened: probesEnabled && !params.cloudSession && !params.runtimeDescriptorV1 && !usesBorrowedPoolCatalog,
        });
    const { configOptions: acpConfigOptions, unavailable: acpConfigOptionsUnavailable, modelConfigOptionId: acpModelConfigOptionId, probe: acpConfigOptionsProbe } = useNewSessionPreflightConfigOptionsState({
        backendTarget: operationalBackendTarget,
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
        selectedMachineId: params.selectedMachineId,
        capabilityServerId: params.capabilityServerId,
        cwd: params.cwd,
        probeContext: controlsProbeContext,
        enabled: machineProbesEnabled && usesNativeCatalog,
    });
    const acpSessionModeProbeState = React.useMemo<AcpSessionModeProbeState>(
        () => ({
            phase: acpSessionModeProbe.phase,
            onRefresh: acpSessionModeProbe.onRefresh,
            onOpen: acpSessionModeProbe.onOpen,
        }),
        [acpSessionModeProbe.onOpen, acpSessionModeProbe.onRefresh, acpSessionModeProbe.phase],
    );

    const presentedModelProbe = React.useMemo(() => presentDraftModelProbe(modelOptionsProbe), [modelOptionsProbe]);

    return {
        connectedAccountSelected,
        preflightModels,
        preflightModelsTargetKey,
        unavailableConfiguredDefaultModel,
        modelOptions,
        modelOptionsProbeState: presentedModelProbe,
        modelDiscoveryFailed: modelOptionsProbe.failed,
        selectedModelDiscovery: params.homeCloudModels || usesBorrowedPoolCatalog ? modelDiscovery : undefined,
        connectedServicesForProviderProjection,
        preflightSessionModes,
        acpSessionModeOptions: params.cloudSession?.modeOptions ?? acpSessionModeOptions,
        acpSessionModeProbeState: params.cloudSession ? { phase: 'idle', onRefresh: undefined } : acpSessionModeProbeState,
        acpConfigOptions,
        acpConfigOptionsUnavailable,
        acpModelConfigOptionId,
        acpConfigOptionsProbeState: acpConfigOptionsProbe,
    };
}
