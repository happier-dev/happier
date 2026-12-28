import * as React from 'react';
import type { Theme } from '@/theme';
import type { DirectUnavailable } from '@/components/sessions/agentInput/definitions/createTranscriptStorageActionChip';
import { View } from 'react-native';

import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ActionId} from '@happier-dev/protocol/actions/actionIds';
import type { BackendTargetRefV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { WindowsRemoteSessionLaunchMode } from '@happier-dev/protocol/sessions/metadata/windowsRemoteSessionLaunchMode';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ImperativeRouter } from 'expo-router';

import { describeMachineStartUnavailable } from '@/components/machines/page/machineStartAvailability';
import { useNewSessionCheckoutActionChip, type NewSessionPullRequestReview } from '@/components/sessions/new/hooks/screenModel/useNewSessionCheckoutActionChip';
import { useNewSessionAgentInputExtraActionChips } from '@/components/sessions/new/hooks/screenModel/useNewSessionAgentInputExtraActionChips';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import type { AgentId } from '@/agents/catalog/catalog';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { HandleCreateSessionOptions } from '@/components/sessions/new/hooks/useCreateNewSession';
import type { ScmWorkingSnapshot, Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { NewSessionCheckoutChipModel } from '@/components/sessions/new/modules/newSessionCheckoutChipModel';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type { ChooseNewSessionCheckout } from '@/components/sessions/new/hooks/screenModel/useNewSessionCheckoutSelectionState';
import type { NewSessionTranscriptStorage } from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import { t } from '@/text';
import { buildFileReferenceOperation } from '@/components/sessions/composer/composerEntityDrop';
import { applyComposerPresentationTransaction, readComposerPresentationSnapshot } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createNewSessionLinkedFilesActionChip } from '@/components/sessions/agentInput/definitions/createLinkedFilesActionChip';
import { canAttemptMachineSpawn, type MachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { resolveMachineDestinationPurposeEligibility, describeMachineDestinationWorkerFacts } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachineMissing } from '@/components/sessions/access/sessionMachineAccessRemoved';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { describeMachineOwnerShareRequired, getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import type { MachineManagedPresence } from '@/utils/sessions/machinePresenceLine';
import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { createTemporaryComputerTeamAccessActionChip } from '@/components/sessions/agentInput/definitions/createTemporaryComputerTeamAccessActionChip';

type ThemeLike = Readonly<{
    colors: Readonly<{
        state: Readonly<{
            success: Pick<Theme['colors']['state']['success'], 'foreground' | 'textForeground'>;
            danger: Pick<Theme['colors']['state']['danger'], 'foreground' | 'textForeground'>;
        }>;
    }>;
}>;

export function useNewSessionAgentInputPresentation(params: Readonly<{
    theme: ThemeLike;
    selectedMachine: Machine | null;
    selectedMachineSpawnReadiness?: MachineSpawnReadiness | null;
    selectedMachineManagedPresence?: MachineManagedPresence | null;
    repoScmSnapshot: ScmWorkingSnapshot | null;
    refreshRepoScmSnapshot?: () => void;
    checkoutChipModel: NewSessionCheckoutChipModel;
    checkoutPickerOpen: boolean;
    setCheckoutPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    pullRequestReview?: NewSessionPullRequestReview | null;
    onPullRequestCheckout?: (machineId: string, path: string) => void;
    selectedMachineId: string | null;
    /** A creation host has already resolved this exact Machine through its authoritative route. */
    hostBoundMachineId?: string | null;
    selectedPath: string;
    setSelectedPath: React.Dispatch<React.SetStateAction<string>>;
    setCheckoutCreationDraft: ChooseNewSessionCheckout;
    quickCreateWorktreeRef?: React.MutableRefObject<(() => void) | null>;
    sameFolderSelectedRef?: React.MutableRefObject<(() => void) | null>;
    pendingGitWorktreeBaseRefRef: React.MutableRefObject<string | null>;
    pendingGitWorktreeSourceKindRef: React.MutableRefObject<'current' | 'local' | 'remote'>;
    router: ImperativeRouter;
    promptStore: NewSessionPromptStore;
    composerRef: Extract<ComposerRefV1, { kind: 'newSession' }>;
    handleCreateSession: (opts?: HandleCreateSessionOptions) => void;
    backendTarget: BackendTargetRefV2;
    agentType: string;
    staticAgentId: AgentId | null;
    /** The Agent that will run the Session; see the chips hook. */
    runtimeCarrierAgentId: string | null;
    agentOptionState?: Record<string, unknown> | null;
    setAgentOptionStateForCurrentAgent: (key: string, next: unknown) => void;
    connectedServicesAuthChip?: AgentInputExtraActionChip | null;
    multiProviderPoolChip?: AgentInputExtraActionChip | null;
    organizationPlacementActionChips?: readonly AgentInputExtraActionChip[];
    sessionAccess?: Parameters<typeof useNewSessionAgentInputExtraActionChips>[0]['sessionAccess'];
    newSessionAutomation?: Parameters<typeof useNewSessionAgentInputExtraActionChips>[0]['newSessionAutomation'];
    showInitialTriggers?: Parameters<typeof useNewSessionAgentInputExtraActionChips>[0]['showInitialTriggers'];
    initialTriggers?: Parameters<typeof useNewSessionAgentInputExtraActionChips>[0]['initialTriggers'];
    onInitialTriggersChange?: Parameters<typeof useNewSessionAgentInputExtraActionChips>[0]['onInitialTriggersChange'];
    showServerPickerChip: boolean;
    targetServerId: string | null;
    targetServerName: string;
    capabilitiesChip?: AgentInputExtraActionChip | null;
    externalSessionsFeatureEnabled: boolean;
    directUnavailable: DirectUnavailable;
    transcriptStorage: NewSessionTranscriptStorage;
    hasUserSelectedTranscriptStorageRef: React.MutableRefObject<boolean>;
    setTranscriptStorage: React.Dispatch<React.SetStateAction<NewSessionTranscriptStorage>>;
    selectedMachineIsWindows: boolean;
    effectiveWindowsRemoteSessionLaunchMode: WindowsRemoteSessionLaunchMode | null;
    windowsTerminalAvailable: boolean;
    onWindowsTerminalIntent?: () => void;
    setWindowsRemoteSessionLaunchModeOverride: (mode: WindowsRemoteSessionLaunchMode | null) => void;
    temporaryComputerTeamAccess?: Readonly<{
        authorized: boolean;
        onChange: (authorized: boolean) => void;
    }> | null;
}>): Readonly<{
    connectionStatus: Readonly<{
        text: string;
        color: string;
        dotColor: string;
        isPulsing: boolean;
        recovery?: 'machine';
    }> | undefined;
    agentInputExtraActionChips: ReadonlyArray<AgentInputExtraActionChip>;
}> {
    const { binding } = useServerCredentialAccountScopeBinding(params.targetServerId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const readPresenceMachines = React.useCallback(() => [params.selectedMachine], [params.selectedMachine]);
    const readReachability = React.useCallback((nowMs: number) => (
        params.selectedMachine ? resolveMachineReachability(scope, params.selectedMachine, nowMs) : 'unknown'
    ), [params.selectedMachine, scope]);
    const presenceTargets = React.useMemo(() => [{ serverId: params.targetServerId,
        machineIds: params.selectedMachine ? [params.selectedMachine.id] : [] }], [params.targetServerId, params.selectedMachine?.id]);
    const selectedMachineReachability = useMachinePresenceSnapshot(readPresenceMachines, readReachability, presenceTargets);
    const selectedMachineMissing = useMachineMissing(params.targetServerId, params.selectedMachineId);
    const selectedMachineReadinessStatus = params.selectedMachineSpawnReadiness?.status;
    const selectedMachineKeyPending = params.selectedMachine?.access?.reason === 'recipient_key_pending';
    const ownerShareRefusal = params.selectedMachine?.access?.reason === MACHINE_OWNER_SHARE_REQUIRED
        ? describeMachineOwnerShareRequired(params.selectedMachine.access.custodian.displayName) : null;
    const hostResolvedMachine = Boolean(params.selectedMachineId)
        && params.selectedMachineId === params.hostBoundMachineId;
    const canAttemptSpawn = canAttemptMachineSpawn({
        scope,
        selectedMachineId: params.selectedMachineId,
        machine: params.selectedMachine,
        spawnReadiness: params.selectedMachineSpawnReadiness,
    });
    // The sentence names the machine, or says "this machine" while its details are locked or loading; never its id.
    const selectedMachineLabel = getMachineSentenceName(params.selectedMachine);
    const sessionsOffDescription = selectedMachineReachability === 'reachable'
        && params.selectedMachineSpawnReadiness?.status === 'roleInactive'
        ? describeMachineStartUnavailable(params.selectedMachineSpawnReadiness, selectedMachineLabel)
        : undefined;
    const destination = resolveMachineDestinationPurposeEligibility('session', undefined, params.selectedMachine ?? undefined, scope);
    const nativePresence = params.selectedMachineManagedPresence?.offline;
    const wakeDescription = nativePresence?.state === 'starting' ? nativePresence.word
        : destination.eligible && destination.managedWake === 'asleep'
            ? describeMachineDestinationWorkerFacts(destination, undefined, 'session') : undefined;
    // The composer's status line speaks only when the machine cannot take the session: a ready machine
    // is already named by its chip, and healthy state stays quiet (DESIGN "Status and badges", lab
    // `.l12-sr`). A green "Online" beside a blocked-launch badge contradicted it.
    const connectionStatus = React.useMemo(() => {
        if (!params.selectedMachineId) return undefined;
        if (params.selectedMachineManagedPresence?.offline?.state === 'resource_absent') return {
            text: params.selectedMachineManagedPresence.offline.word,
            color: params.theme.colors.state.danger.textForeground,
            dotColor: params.theme.colors.state.danger.foreground,
            isPulsing: false,
            recovery: 'machine' as const,
        };
        if (ownerShareRefusal) return {
            text: ownerShareRefusal,
            color: params.theme.colors.state.danger.textForeground,
            dotColor: params.theme.colors.state.danger.foreground,
            isPulsing: false,
            recovery: 'machine' as const,
        };
        if (hostResolvedMachine) return undefined;
        if (wakeDescription) return {
            text: wakeDescription,
            color: params.theme.colors.state.success.textForeground,
            dotColor: params.theme.colors.state.success.foreground,
            isPulsing: false,
        };
        if (!params.selectedMachine || selectedMachineReachability === 'unknown') {
            return {
                text: t(selectedMachineMissing ? 'session.machineNoLongerAvailable' : 'newSession.machineUnavailableStatus'),
                color: params.theme.colors.state.danger.textForeground,
                dotColor: params.theme.colors.state.danger.foreground,
                isPulsing: false,
                recovery: 'machine' as const,
            };
        }
        if (canAttemptSpawn) return undefined;
        return {
            text: selectedMachineReadinessStatus === 'keyUnavailable'
                ? selectedMachineKeyPending
                    ? t('errors.machineKeyPending')
                    : t('machineRequester.keyPending', { machine: selectedMachineLabel })
                : sessionsOffDescription ?? t('newSession.machineOfflineInlineTitle'),
            color: params.theme.colors.state.danger.textForeground,
            dotColor: params.theme.colors.state.danger.foreground,
            isPulsing: false,
            recovery: 'machine' as const,
        };
    }, [
        params.selectedMachine?.id,
        params.selectedMachineId,
        params.selectedMachineManagedPresence,
        hostResolvedMachine,
        ownerShareRefusal,
        wakeDescription,
        selectedMachineReachability,
        selectedMachineMissing,
        selectedMachineReadinessStatus,
        selectedMachineKeyPending,
        sessionsOffDescription,
        selectedMachineLabel,
        params.theme.colors.state.danger.foreground,
        params.theme.colors.state.danger.textForeground,
        params.theme.colors.state.success.foreground,
        params.theme.colors.state.success.textForeground,
        canAttemptSpawn,
    ]);


    const { composerRef } = params;
    const handleAppendLinkedPath = React.useCallback((path: string) => {
        const snapshot = readComposerPresentationSnapshot(composerRef);
        if (!snapshot) return;
        applyComposerPresentationTransaction({
            ref: composerRef,
            transaction: {
                expectedRevision: snapshot.revision,
                operations: buildFileReferenceOperation(path, snapshot, { kind: 'offset', offset: snapshot.text.length }),
            },
        });
    }, [composerRef]);

    const linkFileChip = React.useMemo<AgentInputExtraActionChip>(() => {
        return createNewSessionLinkedFilesActionChip({
            machineId: params.selectedMachineId,
            serverId: params.targetServerId ?? null,
            rootDirectoryPath: params.selectedPath ?? null,
            disabled: false,
            onPickPath: handleAppendLinkedPath,
        });
    }, [handleAppendLinkedPath, params.selectedMachineId, params.selectedPath, params.targetServerId]);

    const handleTranscriptStorageChange = React.useCallback((next: 'direct' | 'persisted') => {
        params.hasUserSelectedTranscriptStorageRef.current = true;
        params.setTranscriptStorage(next);
    }, [params.hasUserSelectedTranscriptStorageRef, params.setTranscriptStorage]);

    const checkoutActionChip = useNewSessionCheckoutActionChip({
        repoScmSnapshot: params.repoScmSnapshot,
        refreshRepoScmSnapshot: params.refreshRepoScmSnapshot,
        checkoutChipModel: params.checkoutChipModel,
        checkoutPickerOpen: params.checkoutPickerOpen,
        setCheckoutPickerOpen: params.setCheckoutPickerOpen,
        checkoutCreationDraft: params.checkoutCreationDraft,
        pullRequestReview: params.pullRequestReview,
        onPullRequestCheckout: params.onPullRequestCheckout,
        serverId: params.targetServerId,
        selectedMachineId: params.selectedMachineId,
        machineHomeDir: params.selectedMachine?.metadata?.homeDir ?? null,
        machinePlatform: params.selectedMachine?.metadata?.platform ?? null,
        selectedPath: params.selectedPath,
        setSelectedPath: params.setSelectedPath,
        setCheckoutCreationDraft: params.setCheckoutCreationDraft,
        quickCreateWorktreeRef: params.quickCreateWorktreeRef,
        sameFolderSelectedRef: params.sameFolderSelectedRef,
        pendingGitWorktreeBaseRefRef: params.pendingGitWorktreeBaseRefRef,
        pendingGitWorktreeSourceKindRef: params.pendingGitWorktreeSourceKindRef,
        router: params.router,
    });

    const actionDraftAccountScope = useActiveServerAccountScope();
    const openExecutionRunDraft = useOpenExecutionRunLauncherDraft();
    const handleActionShortcutPress = React.useCallback((actionId: ActionId) => {
        const instructions = params.promptStore.getPrompt();
        params.handleCreateSession({
            initialMessage: 'skip',
            afterCreated: async ({ sessionId }) => {
                if (!actionDraftAccountScope || actionDraftAccountScope.serverId !== params.targetServerId) return;
                const input = buildExecutionRunActionDraftInputForUi({
                    actionId,
                    sessionId,
                    defaultBackendTarget: params.backendTarget,
                    defaultBackendId: params.agentType,
                    instructions,
                });
                openExecutionRunDraft({ scope: actionDraftAccountScope, sessionId, actionId, input });
            },
        });
    }, [actionDraftAccountScope, openExecutionRunDraft, params.agentType, params.backendTarget, params.handleCreateSession, params.promptStore, params.targetServerId]);

    const agentInputExtraActionChips = useNewSessionAgentInputExtraActionChips({
        staticAgentId: params.staticAgentId,
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
        agentOptionState: params.agentOptionState,
        setAgentOptionState: params.setAgentOptionStateForCurrentAgent,
        selectedMachineId: params.selectedMachineId,
        connectedServicesAuthChip: params.connectedServicesAuthChip,
        multiProviderPoolChip: params.multiProviderPoolChip,
        newSessionAutomation: params.newSessionAutomation,
        showInitialTriggers: params.showInitialTriggers,
        // A computer that starts the Session without the person's sign-in can't save its automations with it.
        thisSessionTriggersUnavailable: params.selectedMachine?.access?.sessionStart === 'scoped',
        initialTriggers: params.initialTriggers,
        onInitialTriggersChange: params.onInitialTriggersChange,
        checkoutActionChip,
        organizationPlacementActionChips: params.organizationPlacementActionChips,
        sessionAccess: params.sessionAccess,
        showServerPickerChip: params.showServerPickerChip,
        targetServerId: params.targetServerId,
        targetServerName: params.targetServerName,
        capabilitiesChip: params.capabilitiesChip,
        externalSessionsFeatureEnabled: params.externalSessionsFeatureEnabled,
        directUnavailable: params.directUnavailable,
        transcriptStorage: params.transcriptStorage,
        onTranscriptStorageChange: handleTranscriptStorageChange,
        selectedMachineIsWindows: params.selectedMachineIsWindows,
        windowsRemoteSessionLaunchMode: params.effectiveWindowsRemoteSessionLaunchMode,
        windowsTerminalAvailable: params.windowsTerminalAvailable,
        onWindowsTerminalIntent: params.onWindowsTerminalIntent,
        onWindowsRemoteSessionLaunchModeChange: params.setWindowsRemoteSessionLaunchModeOverride,
        onActionShortcutPress: handleActionShortcutPress,
    });
    const temporaryComputerTeamAccessChip = React.useMemo(
        () => params.temporaryComputerTeamAccess
            ? createTemporaryComputerTeamAccessActionChip(params.temporaryComputerTeamAccess)
            : null,
        [params.temporaryComputerTeamAccess],
    );
    const combinedExtraActionChips = React.useMemo(
        () => [
            linkFileChip,
            ...(temporaryComputerTeamAccessChip ? [temporaryComputerTeamAccessChip] : []),
            ...agentInputExtraActionChips,
        ],
        [agentInputExtraActionChips, linkFileChip, temporaryComputerTeamAccessChip],
    );
    return React.useMemo(() => ({
        connectionStatus,
        agentInputExtraActionChips: combinedExtraActionChips,
    }), [connectionStatus, combinedExtraActionChips]);
}
