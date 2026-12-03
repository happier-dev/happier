import { createSessionAccessActionChip } from '@/components/sessions/agentInput/definitions/createSessionAccessActionChip';
import * as React from 'react';
import type { ActionId} from '@happier-dev/protocol/actions/actionIds';
import type { SessionInitialTriggerV1} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WindowsRemoteSessionLaunchMode } from '@happier-dev/protocol/sessions/metadata/windowsRemoteSessionLaunchMode';

import type { AgentId } from '@/agents/catalog/catalog';
import {
    getNewSessionAgentInputExtraActionChips,
} from '@/agents/catalog/catalog';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { createAutomationEditorActionChip } from '@/components/sessions/agentInput/definitions/createAutomationEditorActionChip';
import { createServerActionChip } from '@/components/sessions/agentInput/definitions/createServerActionChip';
import { createTranscriptStorageActionChip } from '@/components/sessions/agentInput/definitions/createTranscriptStorageActionChip';
import { createWindowsRemoteSessionLaunchModeActionChip } from '@/components/sessions/agentInput/definitions/createWindowsRemoteSessionLaunchModeActionChip';
import { buildNewSessionActionShortcutChips } from '@/components/sessions/agentInput/sessionActions/buildNewSessionActionShortcutChips';
import { NewSessionServerSelectionContent } from '@/components/sessions/new/components/NewSessionServerSelectionContent';
import { createNewSessionTriggersActionChip } from '@/components/sessions/new/components/NewSessionTriggersActionChip';
import { storage } from '@/sync/domains/state/storage';
import type { NewSessionTranscriptStorage } from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import { resolveNewSessionBehaviorAgentId } from '@/components/sessions/new/modules/newSessionBehaviorAgent';

export function useNewSessionAgentInputExtraActionChips(params: Readonly<{
    sessionAccess?: Parameters<typeof createSessionAccessActionChip>[0] | null;
    /** Explicit bundled behavior backing for built-in action chips. */
    staticAgentId?: AgentId | null;
    /**
     * The Agent that will actually run the Session. An installed Agent has no
     * bundled presentation id, so reading its declared chips from
     * `staticAgentId` answers `null` for every one of them; the operational
     * identity is what the descriptor owner is keyed by.
     */
    runtimeCarrierAgentId?: string | null;
    /** @deprecated Direct callers without a projected backend entry are bundled-only. */
    agentId?: AgentId;
    agentOptionState?: Record<string, unknown> | null;
    setAgentOptionState: (key: string, next: unknown) => void;
    /**
     * The machine the composer is about to spawn on. An installed Agent's
     * descriptor is a per-machine fact, so its declared chips are read from the
     * machine that will run the Session.
     */
    selectedMachineId: string | null;
    connectedServicesAuthChip?: AgentInputExtraActionChip | null;
    multiProviderPoolChip?: AgentInputExtraActionChip | null;
    showAutomationActionChips: boolean;
    showInitialTriggers?: boolean;
    initialTriggers?: SessionInitialTriggerV1[];
    onInitialTriggersChange?: React.Dispatch<React.SetStateAction<SessionInitialTriggerV1[]>>;
    automationLabel: string;
    /** Opens the shared Automation editor with the composed draft. */
    onOpenAutomationEditor: () => void;
    checkoutActionChip?: AgentInputExtraActionChip | null;
    organizationPlacementActionChips?: readonly AgentInputExtraActionChip[];
    showServerPickerChip: boolean;
    targetServerId: string | null;
    targetServerName: string;
    capabilitiesChip?: AgentInputExtraActionChip | null;
    externalSessionsFeatureEnabled: boolean;
    supportsDirectTranscriptStorage: boolean;
    transcriptStorage: NewSessionTranscriptStorage;
    onTranscriptStorageChange: (next: NewSessionTranscriptStorage) => void;
    selectedMachineIsWindows: boolean;
    windowsRemoteSessionLaunchMode: WindowsRemoteSessionLaunchMode | null;
    windowsTerminalAvailable: boolean;
    onWindowsTerminalIntent?: () => void;
    onWindowsRemoteSessionLaunchModeChange: (next: WindowsRemoteSessionLaunchMode) => void;
    onActionShortcutPress: (actionId: ActionId) => void;
}>): ReadonlyArray<AgentInputExtraActionChip> {
    const staticAgentId = params.staticAgentId ?? params.agentId ?? null;
    const behaviorAgentId = resolveNewSessionBehaviorAgentId({
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
        staticAgentId,
    });
    const serverPickerActionChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (!params.showServerPickerChip) return null;
        return createServerActionChip({
            label: params.targetServerName,
            popoverContent: ({ requestClose, maxHeight }) => (
                <NewSessionServerSelectionContent
                    maxHeight={Math.min(760, maxHeight)}
                    onClose={requestClose}
                    dismissOnSelection={true}
                    ownsScrollViewport={false}
                    selectedServerId={params.targetServerId}
                />
            ),
            maxHeightCap: 760,
            maxWidthCap: 620,
        });
    }, [params.showServerPickerChip, params.targetServerId, params.targetServerName]);

    const automationActionChip = React.useMemo<AgentInputExtraActionChip>(() => (
        createAutomationEditorActionChip({
            label: params.automationLabel,
            onPress: params.onOpenAutomationEditor,
        })
    ), [params.automationLabel, params.onOpenAutomationEditor]);

    const triggersActionChip = React.useMemo(() => params.showInitialTriggers && params.initialTriggers && params.onInitialTriggersChange
        ? createNewSessionTriggersActionChip({ initialTriggers: params.initialTriggers,
            onInitialTriggersChange: params.onInitialTriggersChange,
            machineId: params.selectedMachineId, serverId: params.targetServerId }) : null,
    [params.showInitialTriggers, params.initialTriggers, params.onInitialTriggersChange, params.selectedMachineId, params.targetServerId]);

    const storageActionChip = React.useMemo<AgentInputExtraActionChip | null>(() => {
        if (!params.externalSessionsFeatureEnabled || !params.supportsDirectTranscriptStorage) return null;
        return createTranscriptStorageActionChip({
            transcriptStorage: params.transcriptStorage,
            onStorageChange: params.onTranscriptStorageChange,
        });
    }, [
        params.externalSessionsFeatureEnabled,
        params.onTranscriptStorageChange,
        params.supportsDirectTranscriptStorage,
        params.transcriptStorage,
    ]);

    return React.useMemo(() => {
        const baseChips = behaviorAgentId
            ? getNewSessionAgentInputExtraActionChips({
                agentId: behaviorAgentId,
                agentOptionState: params.agentOptionState,
                setAgentOptionState: params.setAgentOptionState,
                machineId: params.selectedMachineId,
            }) ?? []
            : [];
        const chips: AgentInputExtraActionChip[] = [];
        if (params.sessionAccess) chips.push(createSessionAccessActionChip(params.sessionAccess));

        if (params.connectedServicesAuthChip) {
            chips.push(params.connectedServicesAuthChip);
        }
        if (params.multiProviderPoolChip) chips.push(params.multiProviderPoolChip);
        if (params.checkoutActionChip) {
            chips.push(params.checkoutActionChip);
        }
        chips.push(...(params.organizationPlacementActionChips ?? []));
        if (params.showAutomationActionChips) {
            chips.push(automationActionChip);
        }
        if (triggersActionChip) chips.push(triggersActionChip);
        if (serverPickerActionChip) {
            chips.push(serverPickerActionChip);
        }
        if (params.capabilitiesChip) {
            chips.push(params.capabilitiesChip);
        }
        if (storageActionChip) {
            chips.push(storageActionChip);
        }
        if (params.selectedMachineIsWindows && params.windowsRemoteSessionLaunchMode) {
            chips.push(createWindowsRemoteSessionLaunchModeActionChip({
                mode: params.windowsRemoteSessionLaunchMode,
                windowsTerminalAvailable: params.windowsTerminalAvailable,
                onIntent: params.onWindowsTerminalIntent,
                onModeChange: params.onWindowsRemoteSessionLaunchModeChange,
            }));
        }

        chips.push(...buildNewSessionActionShortcutChips({
            stateSnapshot: storage.getState(),
            onPressAction: params.onActionShortcutPress,
        }));

        return [...chips, ...baseChips];
    }, [
        params.sessionAccess,
        params.agentOptionState,
        params.checkoutActionChip,
        params.connectedServicesAuthChip,
        params.multiProviderPoolChip,
        params.capabilitiesChip,
        params.organizationPlacementActionChips,
        params.onActionShortcutPress,
        params.selectedMachineId,
        params.selectedMachineIsWindows,
        params.setAgentOptionState,
        params.showAutomationActionChips,
        params.windowsRemoteSessionLaunchMode,
        params.windowsTerminalAvailable,
        params.onWindowsTerminalIntent,
        params.onWindowsRemoteSessionLaunchModeChange,
        automationActionChip,
        triggersActionChip,
        serverPickerActionChip,
        storageActionChip,
        behaviorAgentId,
    ]);
}
