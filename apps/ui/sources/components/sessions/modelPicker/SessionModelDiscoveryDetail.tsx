import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import * as React from 'react';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { getModelOptionsForSession, supportsFreeformModelSelectionForSession, type ModelOption, type SessionModelOptionsContext } from '@/sync/domains/models/modelOptions';
import type { OptionPickerProbeState } from '@/components/sessions/pickers/OptionPickerOverlay';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type SessionModelDiscoveryContext = Parameters<typeof useNewSessionPreflightModelsState>[0];
export type SessionModelDetailState = Readonly<{
    connectedServices: ConnectedServiceBindingsV2 | null;
    modelOptions: readonly ModelOption[];
    modelOptionsContext: SessionModelOptionsContext;
    canEnterCustomModel: boolean;
    probe: OptionPickerProbeState;
}>;

/** The deferred picker detail owns discovery; a closed composer never mounts it. */
export function SessionModelDiscoveryDetail(props: Readonly<{
    agentId: string;
    machineId?: string | null;
    accountScope?: ServerAccountScope | null;
    composerOptionsInput: ComposerOptionsInputV1 | null;
    discovery: (settings: Readonly<Record<string, unknown>>) => SessionModelDiscoveryContext;
    selectedModelId?: SessionModelOptionsContext['selectedModelId'];
    renderDetail: (state: SessionModelDetailState) => React.ReactNode;
}>) {
    const settings = useAgentUiSettings({ agentIds: [props.agentId], machineId: props.machineId, accountScope: props.accountScope, domain: 'runtime' });
    const discovery = React.useMemo(() => props.discovery(settings), [props.discovery, settings]);
    const { preflightModels, preflightModelsTargetKey, connectedAccountSelected, probe } = useNewSessionPreflightModelsState(discovery);
    const currentTargetKey = discovery.backendTargetKey ?? (discovery.backendTarget ? resolveBackendTargetKeyV2(discovery.backendTarget) : null);
    const modelOptionsContext = React.useMemo<SessionModelOptionsContext>(() => ({
        connectedAccountSelected: discovery.homeCloudModels !== undefined || connectedAccountSelected,
        preflight: preflightModels,
        preflightUpdatedAt: probe.refreshedAt,
        preflightTargetKey: preflightModelsTargetKey,
        currentTargetKey,
        selectedModelId: props.selectedModelId,
    }), [discovery.homeCloudModels, connectedAccountSelected, preflightModels, preflightModelsTargetKey, currentTargetKey, probe.refreshedAt, props.selectedModelId]);
    const modelMetadata = discovery.homeCloudModels ? null : props.composerOptionsInput;
    const modelOptions = React.useMemo(() => getModelOptionsForSession(props.agentId, modelMetadata, modelOptionsContext),
        [props.agentId, modelMetadata, modelOptionsContext]);
    return props.renderDetail({
        connectedServices: discovery.probeContext?.capabilityParams?.connectedServices ?? null,
        modelOptions, modelOptionsContext, probe,
        canEnterCustomModel: supportsFreeformModelSelectionForSession(props.agentId, modelMetadata, modelOptionsContext),
    });
}
