import { readManagedMachineSelectionName } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { NewSessionSimplePanelProps } from '@/components/sessions/new/components/NewSessionSimplePanel';
import { useNewSessionSimplePanelProps } from '@/components/sessions/new/hooks/useNewSessionSimplePanelProps';
import type { MachinePoolSelectionOriginV1} from '@happier-dev/protocol/machines/pools/v1';
import type { SessionAuthoringExecutionTargetV2 } from '@happier-dev/protocol/sessions/authoring/fieldCatalog';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { describeExecutionTargetDestination } from '@/components/sessions/new/hooks/temporaryComputerTargetPresentation';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { ManagedSessionPlacementV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { t } from '@/text';

type ModelOptionsProbe = NonNullable<NewSessionSimplePanelProps['modelOptionsProbe']>;
type AcpSessionModeProbe = NonNullable<NewSessionSimplePanelProps['acpSessionModeProbe']>;
type AcpConfigOptionsProbe = NonNullable<NewSessionSimplePanelProps['acpConfigOptionsProbe']>;

type ModelOptionsProbeState = ModelOptionsProbe;

type AcpSessionModeProbeState = Readonly<{
    onOpen?: () => void;
    phase: AcpSessionModeProbe['phase'];
    onRefresh: AcpSessionModeProbe['onRefresh'];
}>;

type AcpConfigOptionsProbeState = Readonly<{
    phase: AcpConfigOptionsProbe['phase'];
    onRefresh: AcpConfigOptionsProbe['onRefresh'];
    failed?: boolean;
    refreshErrorMessage?: string;
}>;

/** The Pool a choice came from: it names a computer that exists, or the preset it makes the next one from. */
export function readDestinationPoolOrigin(
    executionTarget: SessionAuthoringExecutionTargetV2 | null | undefined,
    managedMachineSelection: ManagedMachineSelectionDraft | null,
): MachinePoolSelectionOriginV1 | undefined {
    if (executionTarget?.kind === 'machine') return executionTarget.selectionOrigin;
    const selection = managedMachineSelection?.selection;
    return selection?.kind === 'preset' && selection.poolId ? { kind: 'machine_pool', poolId: selection.poolId } : undefined;
}

export function useNewSessionScreenSimplePanelProps(params: Readonly<{
    layout: Pick<
        NewSessionSimplePanelProps,
        | 'popoverBoundaryRef'
        | 'headerHeight'
        | 'safeAreaTop'
        | 'safeAreaBottom'
        | 'newSessionTopPadding'
        | 'newSessionSidePadding'
        | 'newSessionBottomPadding'
        | 'shouldBottomAnchor'
        | 'containerStyle'
    >;
    creation: Pick<
        NewSessionSimplePanelProps,
        | 'promptStore'
        | 'composerDocument'
        | 'composerReferenceHost'
        | 'composerFileScope'
        | 'setSessionPrompt'
        | 'handleCreateSession'
        | 'requestMachineForSend'
        | 'automationSubmit'
        | 'automationStatus'
        | 'newSessionAfterSendMode'
        | 'registerTemporaryComputerReplacementLaunch'
        | 'canCreate'
        | 'isCreating'
        | 'pendingLaunchAttempt'
        | 'launchPendingPreviewText'
        | 'providerLaunchError'
        | 'retryProviderLaunch'
        | 'launchApproval'
        | 'submitAccessibilityLabel'
        | 'emptyAutocompleteKinds'
        | 'emptyAutocompleteSuggestions'
        | 'sessionPromptInputMaxHeight'
        | 'statusBadges'
        | 'composerTopContent'
        | 'composerPickerRequest'
        | 'composerBottomContent'
        | 'statusTrailingActions'
        | 'trailingActionMenuActions'
    >;
    agent: Pick<
        NewSessionSimplePanelProps,
        | 'agentInputExtraActionChips'
        | 'sourceContextPresentation'
        | 'agentType'
        | 'agentLabel'
        | 'agentPending'
        | 'handleAgentClick'
        | 'agentPickerOptions'
        | 'onAgentPickerSelect'
        | 'agentPickerProbe'
        | 'onAgentPickerVisibilityChange'
    > & Readonly<{
        selectedBackendTargetKey: string;
        selectedBackendEntryTargetKey?: string;
        agentPickerSelectedOptionId?: string | null;
    }>;
    model: Pick<
        NewSessionSimplePanelProps,
        'permissionMode' | 'nativeSandbox' | 'permissionModeLock' | 'allowedPermissionModes' | 'permissionModeAttribution' | 'approvalInvolvement' | 'chosenForStart' | 'handlePermissionModeChange' | 'modelMode' | 'setModelMode' | 'modelOptions' | 'modelPickerProps' | 'modelPickerPresentation'
    > & Readonly<{
        modelOptionsProbeState: ModelOptionsProbeState;
    }>;
    acp: Pick<
        NewSessionSimplePanelProps,
        | 'acpSessionModeOptions'
        | 'acpSessionModeId'
        | 'setAcpSessionModeId'
        | 'acpConfigOptions'
        | 'acpModelConfigOptionId'
        | 'acpConfigOptionOverrides'
        | 'setAcpConfigOptionOverride'
    > & Readonly<{
        acpSessionModeProbeState: AcpSessionModeProbeState;
        acpConfigOptionsProbeState: AcpConfigOptionsProbeState;
    }>;
    machineAndResume: Pick<
        NewSessionSimplePanelProps,
        | 'connectionStatus'
        | 'machinePopover'
        | 'onChooseWorkflowMachine'
        | 'selectedMachineHomeDir'
        | 'selectedPath'
        | 'onChangeDirectory'
        | 'pathPopover'
        | 'folderChipState'
        | 'onRemoveFolder'
        | 'showResumePicker'
        | 'resumeSessionId'
        | 'resumePopover'
        | 'isResumeSupportChecking'
    > & Readonly<{
        selectedMachine: Pick<MachineDisplayRenderable, 'id' | 'metadata' | 'availability'> | null;
        /**
         * Whether the Home has a machine (the getting-started owner's fact; `null` while unknown). With none
         * yet the machine chip asks where to run, and the folder chip waits for a machine (58d AF1).
         */
        hasMachine?: boolean | null;
        /**
         * The draft's committed target. A Temporary computer has no Machine to
         * name, so the composer chip must read it from here or keep telling the
         * author to "Select machine" for a destination they already chose.
         */
        executionTarget?: SessionAuthoringExecutionTargetV2 | null;
        managedMachineSelection?: ManagedMachineSelectionDraft | null;
        managedPlacementPreset?: Extract<ManagedSessionPlacementV1, { kind: 'preset' }> | null;
        /** The managed layer that placed the preset; a Team or Group default says so in the chip. */
        /** The placed preset's name once its record is read; the chip says "New machine" until then. */
        managedPlacementPresetName?: string | null;
        /** Closed Where chip label for a remote workspace checkout (`<workspace>` or `<controller> · <mode>`). */
        remoteWorkspaceChipLabel?: string | null;
        destination?: Readonly<{
            selectionOrigin?: MachinePoolSelectionOriginV1;
            machineGroups: readonly Readonly<{ serverId: string; serverName: string }>[];
            poolGroups: readonly Readonly<{
                serverId: string;
                pools: readonly Readonly<{ pool: Readonly<{ id: string; name: string }> }>[];
            }>[];
        }>;
    }>;
    profile: Pick<NewSessionSimplePanelProps, 'selectedProfileId' | 'selectedMachineId' | 'profilePopover' | 'startAsLabel'>;
    targetServerId: NewSessionSimplePanelProps['targetServerId'];
    attachmentFlowId: NewSessionSimplePanelProps['attachmentFlowId'];
}>): NewSessionSimplePanelProps {
    const { selectedBackendEntryTargetKey, selectedBackendTargetKey, agentPickerSelectedOptionId, ...agentProps } = params.agent;
    const { modelOptionsProbeState, ...modelProps } = params.model;
    const { acpSessionModeProbeState, acpConfigOptionsProbeState, ...acpProps } = params.acp;
    const {
        selectedMachine,
        destination,
        executionTarget,
        managedMachineSelection,
        managedPlacementPreset,
        managedPlacementPresetName,
        remoteWorkspaceChipLabel,
        hasMachine,
        pathPopover,
        ...machineAndResumeProps
    } = params.machineAndResume;
    // A chosen destination (a machine being created, a Temporary computer) is named even before it exists.
    const noMachineYet = hasMachine === false && !executionTarget && !selectedMachine && !managedMachineSelection && !managedPlacementPreset;
    const temporaryComputerName = describeExecutionTargetDestination(executionTarget);
    const resolvedRemoteWorkspaceChipLabel = remoteWorkspaceChipLabel?.trim() || null;
    const machineName = resolvedRemoteWorkspaceChipLabel ?? temporaryComputerName ?? getMachineDisplayName(selectedMachine)
        ?? (managedMachineSelection?.selection.kind === 'preset' ? managedPlacementPresetName || undefined : undefined)
        ?? readManagedMachineSelectionName(managedMachineSelection)
        ?? (managedPlacementPreset ? managedPlacementPresetName || t('managedMachines.picker.newMachine') : undefined);
    const destinationParts = machineName ? [machineName] : [];
    // Chips show the value only; which default placed a preset is said on its machine picker row (owner ruling 2026-11-16).
    const serverId = params.targetServerId;
    // Pool provenance and the Home prefix describe an exact Machine choice; a
    // Temporary computer or remote workspace checkout keeps its own single-part label.
    if (resolvedRemoteWorkspaceChipLabel === null && temporaryComputerName === null && machineName && destination && serverId) {
        if (destination.machineGroups.some((group) => group.serverId !== serverId)) {
            destinationParts.unshift(destination.machineGroups.find((group) => group.serverId === serverId)?.serverName
                ?? serverId);
        }
        if (destination.selectionOrigin) {
            // Origin is informational. Only the selected Home's independently readable projection
            // can name it; restored drafts and Session metadata never carry a private Pool label.
            const poolName = destination.poolGroups.find((group) => group.serverId === serverId)
                ?.pools.find((view) => view.pool.id === destination.selectionOrigin?.poolId)?.pool.name.trim();
            destinationParts.unshift(`${t('machinePools.chosenFrom')}: ${poolName || t('machinePools.aMachinePool')}`);
        }
    }

    return useNewSessionSimplePanelProps({
        ...params.layout,
        ...params.creation,
        ...agentProps,
        ...modelProps,
        ...acpProps,
        ...machineAndResumeProps,
        ...params.profile,
        isTemporaryComputer: executionTarget?.kind === 'temporary_computer',
        targetServerId: params.targetServerId,
        attachmentFlowId: params.attachmentFlowId,
        agentPickerSelectedOptionId: agentPickerSelectedOptionId ?? selectedBackendEntryTargetKey ?? selectedBackendTargetKey,
        modelOptionsProbe: modelOptionsProbeState,
        acpSessionModeProbe: acpSessionModeProbeState,
        acpConfigOptionsProbe: acpConfigOptionsProbeState,
        // `null` is the chip's "no machine yet" state: it reads "Run on…" and opens the one picker. A chosen cloud needs none.
        machineName: noMachineYet && !resolvedRemoteWorkspaceChipLabel ? null : destinationParts.length > 0 ? destinationParts.join(' · ') : undefined,
        // A folder belongs to a machine: with none yet there is nothing to choose, so its chip waits.
        pathPopover: noMachineYet ? undefined : pathPopover,
    });
}
