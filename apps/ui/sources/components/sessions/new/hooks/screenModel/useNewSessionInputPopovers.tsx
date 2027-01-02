import * as React from 'react';
import { View } from 'react-native';

import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';

import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import type { AgentInputContentPopoverConfig } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { NewSessionResumeSelectionContent } from '@/components/sessions/new/components/NewSessionResumeSelectionContent';
import type { ServerScopedMachineGroup } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useProfile as useAccountProfile } from '@/sync/store/hooks';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import type { WorkProject } from '@/hooks/projects/useWorkProjectTeam';
import { t } from '@/text';
import { openExternalSessionsResumeIdPickerModal } from '@/components/sessions/external/browse/openExternalSessionsResumeIdPickerModal';
import { canBrowseExternalSessions, resolveExternalSessionBrowseLockedSource } from '@/components/sessions/external/browse/resolveExternalSessionBrowseLockedSourceOption';
import type { PluginProjectionV2} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { SessionAuthoringExecutionTargetV2 } from '@happier-dev/protocol/sessions/authoring/fieldCatalog';
import type { RunnerArtifactTarget } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import type { ManagedSessionPlacementV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { ServerScopedMachinePoolGroup } from '@/components/sessions/new/components/machineSelection/useMachineSelectionListModel';
import type { TemporaryComputerAvailability } from '@/components/sessions/new/hooks/useTemporaryComputerAvailability';
import type { TemporaryComputerLaunchBlock } from '@/components/sessions/new/hooks/temporaryComputerLaunchReadiness';
import {
    REMOTE_WORKSPACE_WHERE_POPOVER_MAX_HEIGHT_PX,
    REMOTE_WORKSPACE_WHERE_POPOVER_WIDTH_PX,
    RemoteWorkspaceWherePopoverContent,
} from '@/components/sessions/new/placement/RemoteWorkspaceWherePopoverContent';
import type { CloudWhereChoice, RemoteWorkspaceWherePopoverProps } from '@/components/sessions/new/placement/remoteWorkspacePlacementPresentation';
import { CloudWhereStep, CloudWhereStepHeader } from '@/components/sessions/new/placement/CloudWhereStep';
import { AGENT_INPUT_POPOVER_WIDTH_PX } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';
import { useSessionMachineChoicePopover, useSessionPathChoicePopover, type SessionMachineChoiceParams } from '@/components/sessions/new/placement/sessionPlacementPopovers';
import { type ManagedMachineSelectionDraft, type ManagedMachineSelectionOffer, type ManagedMachineUse } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import type { NewSessionMachinePickerInventory } from './useNewSessionMachinePickerInventory';
import type { MachineIsolationWorkKind } from '@/components/machines/security/isolation/machineIsolationChoices';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

type ExternalSessionBrowseLockContext = Parameters<typeof resolveExternalSessionBrowseLockedSource>[0];

export function useNewSessionInputPopovers(params: Readonly<{
    cloudWhere?: CloudWhereChoice;
    resumeCloudWhere?: CloudWhereChoice;
    cloudEnvironment?: AgentInputContentPopoverConfig;
    cloudCode?: Parameters<typeof useSessionPathChoicePopover>[0]['cloudCode'];
    selectedMachine: Machine | null;
    selectedMachineId: string | null;
    machineHomeDir?: string | null;
    requesterIsolation?: Parameters<typeof useSessionPathChoicePopover>[0]['requesterIsolation'];
    selectedPath: string;
    setSelectedPath: React.Dispatch<React.SetStateAction<string>>;
    setDraftSelectedPath: (path: string) => void;
    /** The draft has no folder; the picker marks "No folder". */
    noFolderSelected: boolean;
    /** Chooses no folder; absent where no-folder is not offered (Temporary computer). */
    onSelectNoFolder?: () => void;
    /** A seeded draft's unresolved saved projects: the folder picker lists them first. */
    placementCandidates?: Parameters<typeof useSessionPathChoicePopover>[0]['placementCandidates'];
    recentPaths: ReadonlyArray<string>;
    readRecentPaths?: () => ReadonlyArray<string>;
    favoriteDirectories: ReadonlyArray<string>;
    setFavoriteDirectories: (value: string[]) => void;
    /**
     * The one resolved Home-group set the screen already used to project Pools. Machines and Pools
     * must never be scoped to different Homes, including explicit-settings-rejected recovery, so the
     * popover consumes that exact set instead of resolving a second one.
     */
    machineGroups: ReadonlyArray<ServerScopedMachineGroup>;
    /** Closed simple composers carry intent; full inventory mounts inside the open popover. */
    machineInventory?: NewSessionMachinePickerInventory;
    selectedServerId: string | null;
    recentMachines: ReadonlyArray<Machine>;
    favoriteMachineItems: ReadonlyArray<Machine>;
    selectMachineTarget: (machine: Machine, serverId: string | null) => void;
    toggleFavoriteMachine: (machine: Machine) => void;
    useMachinePickerSearch: boolean;
    leadingMachineOptions?: SessionMachineChoiceParams['leadingOptions'];
    /** Focused remote-workspace Where popover (replaces the generic Machine Picker for remote checkouts). */
    remoteWorkspaceWhere?: RemoteWorkspaceWherePopoverProps | null;
    remoteWorkspaceCopy?: Readonly<{
        sourceServerId: string;
        onSourceMachine: boolean;
        /** The other computer that gets the copy. */
        machineName: string | null;
        selectMachine: SessionMachineChoiceParams['selectMachineTarget'];
    }>;
    machinePoolGroups: ReadonlyArray<ServerScopedMachinePoolGroup>;
    machinePoolRequestKey: string;
    selectMachinePoolTarget: NonNullable<SessionMachineChoiceParams['selectMachinePoolTarget']>;
    executionTarget: SessionAuthoringExecutionTargetV2 | null;
    managedMachines?: readonly ManagedMachineSelectionOffer[];
    selectedManagedMachine?: ManagedMachineSelectionDraft | null;
    managedPlacementPreset?: Extract<ManagedSessionPlacementV1, { kind: 'preset' }> | null;
    /** Which default placed that preset ("Team default"), for its picker row. */
    managedPlacementSourceLabel?: string | null;
    onSelectManagedMachine?: ManagedMachineUse;
    /** Whether the composer holds a drafted prompt; a getter, so typing never re-renders the picker. */
    managedMachineStartsSession?: () => boolean;
    /** The Project the Session belongs to. */
    project?: WorkProject | null;
    temporaryComputerAvailability: TemporaryComputerAvailability;
    /**
     * Exact launch-readiness block for the current authoring selection, or null.
     * The destination stays offerable either way; this only explains it.
     */
    temporaryComputerLaunchBlock: TemporaryComputerLaunchBlock | null;
    selectTemporaryComputer: (
        artifactTarget: RunnerArtifactTarget,
        workspace: Extract<SessionAuthoringExecutionTargetV2, { kind: 'temporary_computer' }>['workspace'],
        packageExpiresAt?: number,
    ) => void;
    /** Existing canonical Machine refresh, used when the Home Machine projection failed. */
    onRefreshMachines: (serverId: string) => void;
    /** Existing canonical Pool refresh, offered beside a failed or unavailable Pool row. */
    onRefreshMachinePools: (serverId: string) => void;
    /** Existing Machine Pool settings route, offered when the activated Pool has no enabled member. */
    onOpenMachinePoolSettings: (target: Readonly<{ serverId: string; poolId: string }>) => void;
    /** Existing Machines presets route, the managed group's trailing destination. */
    onOpenMachinePresets?: () => void;
    /** Existing Add a machine route, the machine list's last row. */
    onOpenAddMachine?: () => void;
    /** Fires when the machine picker popover opens so candidate-machine capability prefetch stays deferred until needed. */
    onMachinePickerOpen?: () => void;
    /** The work this draft starts; each reachable Machine row says what it does there. */
    isolationWorkKind?: MachineIsolationWorkKind;
    targetServerId: string | null;
    externalSessionsFeatureEnabled: boolean;
    resumeSessionId: string;
    setResumeSessionId: React.Dispatch<React.SetStateAction<string>>;
    agentType: string;
    agentLabel: string;
    agentOptionState: ExternalSessionBrowseLockContext['agentOptionState'];
    agentSettings?: ExternalSessionBrowseLockContext['agentSettings'];
    agentSettingsAccountScope?: ExternalSessionBrowseLockContext['agentSettingsAccountScope'];
    agentSettingsPending?: boolean;
    pluginProjectionV2: PluginProjectionV2 | null | undefined;
}>): Readonly<{
    pathPopover: AgentInputContentPopoverConfig;
    machinePopover: AgentInputContentPopoverConfig;
    resumePopover: AgentInputContentPopoverConfig;
}> {
    const modalPortalTarget = useModalPortalTarget();
    const accountProfile = useAccountProfile();
    const standardPathPopover = useSessionPathChoicePopover({
        cloudCode: params.cloudCode,
        selectedMachine: params.selectedMachine,
        targetServerId: params.targetServerId,
        machineHomeDir: params.machineHomeDir,
        requesterIsolation: params.requesterIsolation,
        selectedPath: params.selectedPath,
        setSelectedPath: params.setSelectedPath,
        setDraftSelectedPath: params.setDraftSelectedPath,
        noFolderSelected: params.noFolderSelected,
        onSelectNoFolder: params.onSelectNoFolder,
        placementCandidates: params.placementCandidates,
        recentPaths: params.recentPaths,
        readRecentPaths: params.readRecentPaths,
        favoriteDirectories: params.favoriteDirectories,
        setFavoriteDirectories: params.setFavoriteDirectories,
    });
    const { cloudWhere, resumeCloudWhere } = params;
    const cloudSelected = cloudWhere?.selected === true;
    // The Where picker's step for an Agent with a cloud (providers-gaps r4): the destination list, the cloud's own step,
    // or the Machine list that chooses the Machine starting it. Unset while closed, so it opens on the cloud's step
    // whenever the cloud is the selection.
    const [cloudWhereStep, setCloudWhereStep] = React.useState<'list' | 'cloud' | 'controller' | null>(null);
    const effectiveCloudWhereStep = cloudWhere ? cloudWhereStep ?? (cloudSelected ? 'cloud' : 'list') : null;
    const cloudWhereRef = React.useRef(cloudWhere);
    cloudWhereRef.current = cloudWhere;
    const replaceCloudWithMachine = React.useCallback(() => {
        // On the destination list a Machine replaces the cloud; on the cloud's own Machine step it starts the cloud.
        if (effectiveCloudWhereStep === 'list' && cloudWhereRef.current?.selected) cloudWhereRef.current.onSelectMachine?.();
    }, [effectiveCloudWhereStep]);
    const paramsSelectMachineTarget = params.selectMachineTarget;
    const selectWhereMachineTarget = React.useCallback((machine: Machine, serverId: string | null) => {
        replaceCloudWithMachine();
        paramsSelectMachineTarget(machine, serverId);
    }, [paramsSelectMachineTarget, replaceCloudWithMachine]);
    const homeController = cloudWhere?.homeController;
    const cloudDestinations = React.useMemo(() => effectiveCloudWhereStep === 'controller' && homeController ? [{
        id: 'home',
        testID: 'new-session-where-cloud-home',
        label: homeController.label,
        subtitle: t('settingsAccount.notEndToEndEncrypted'),
        icon: <Icon name="cloud" size={ICON_SIZE.sm} />,
        selected: homeController.selected,
        onSelect: () => {
            cloudWhereRef.current?.homeController?.onSelect();
            setCloudWhereStep('cloud');
        },
    }] : cloudWhere && effectiveCloudWhereStep === 'list' ? [{
        id: 'agent-cloud',
        testID: 'new-session-where-agent-cloud',
        label: cloudWhere.title,
        subtitle: cloudWhere.listSubtitle,
        icon: cloudWhere.mark ?? null,
        selected: cloudWhere.selected,
        onSelect: () => {
            if (!cloudWhereRef.current?.selected) cloudWhereRef.current?.onSelect();
            setCloudWhereStep('cloud');
        },
    }] : undefined, [cloudWhere?.title, cloudWhere?.listSubtitle, cloudWhere?.mark, cloudWhere?.selected, effectiveCloudWhereStep, homeController]);
    const pathPopover = cloudSelected && params.cloudEnvironment ? params.cloudEnvironment : standardPathPopover;
    const temporaryComputers = React.useMemo(() => ({
        availability: params.temporaryComputerAvailability,
        launchBlock: params.temporaryComputerLaunchBlock,
        select: params.selectTemporaryComputer,
    }), [params.selectTemporaryComputer, params.temporaryComputerAvailability, params.temporaryComputerLaunchBlock]);
    const standardMachinePopover = useSessionMachineChoicePopover({
        repository: !cloudSelected && params.cloudCode?.selected ? normalizeScmHostingRepositoryIdentity({
            kind: params.cloudCode.selected.source.provider.kind,
            deployment: params.cloudCode.selected.source.provider.baseUrl,
            repository: params.cloudCode.selected.source.repository.nameWithOwner,
        }) : null,
        machineInventory: params.machineInventory,
        machineGroups: params.machineGroups,
        selectedMachine: params.selectedMachine,
        selectedServerId: params.selectedServerId,
        targetServerId: params.targetServerId,
        recentMachines: params.recentMachines,
        favoriteMachineItems: params.favoriteMachineItems,
        selectMachineTarget: cloudWhere ? selectWhereMachineTarget : params.selectMachineTarget,
        toggleFavoriteMachine: params.toggleFavoriteMachine,
        useMachinePickerSearch: params.useMachinePickerSearch,
        leadingOptions: params.leadingMachineOptions,
        executionTarget: params.executionTarget,
        onRefreshMachines: params.onRefreshMachines,
        machinePoolGroups: params.machinePoolGroups,
        machinePoolRequestKey: params.machinePoolRequestKey,
        selectMachinePoolTarget: params.selectMachinePoolTarget,
        onMachinePoolSelected: cloudWhere ? replaceCloudWithMachine : undefined,
        onRefreshMachinePools: params.onRefreshMachinePools,
        onOpenMachinePoolSettings: params.onOpenMachinePoolSettings,
        managedMachines: params.managedMachines,
        selectedManagedMachine: params.selectedManagedMachine,
        managedPlacementPreset: params.managedPlacementPreset,
        managedPlacementSourceLabel: params.managedPlacementSourceLabel,
        onSelectManagedMachine: params.onSelectManagedMachine,
        managedMachineStartsSession: params.managedMachineStartsSession,
        project: params.project,
        temporaryComputers: cloudSelected ? undefined : temporaryComputers,
        destinations: cloudDestinations,
        bodyHeader: cloudWhere && effectiveCloudWhereStep === 'controller' ? (
            <CloudWhereStepHeader cloud={cloudWhere} title={t('newSession.cloudWhere.startedFrom')}
                onBack={() => setCloudWhereStep('cloud')} />
        ) : undefined,
        onOpenMachinePresets: params.onOpenMachinePresets,
        onOpenAddMachine: params.onOpenAddMachine,
        onOpen: params.onMachinePickerOpen,
        measureWebPickerReady: true,
        isolationWorkKind: params.isolationWorkKind,
    });
    const ordinaryWherePopover = React.useMemo<AgentInputContentPopoverConfig>(() => {
        if (!cloudWhere) return standardMachinePopover;
        return {
            ...standardMachinePopover,
            // The Where picker with a cloud destination is the composer's own picker width (providers-gaps r4 cl-list/cl-step).
            maxWidthCap: AGENT_INPUT_POPOVER_WIDTH_PX,
            scrollEnabled: effectiveCloudWhereStep === 'cloud',
            renderContent: props => effectiveCloudWhereStep === 'cloud' ? (
                <CloudWhereStep cloud={cloudWhere} onBack={() => setCloudWhereStep('list')}
                    onChooseController={() => setCloudWhereStep('controller')} />
            ) : typeof standardMachinePopover.renderContent === 'function'
                ? standardMachinePopover.renderContent(effectiveCloudWhereStep === 'controller'
                    ? { ...props, requestClose: () => setCloudWhereStep('cloud') }
                    : props)
                : standardMachinePopover.renderContent,
            onRequestOpen: () => {
                setCloudWhereStep(null);
                standardMachinePopover.onRequestOpen?.();
            },
            onRequestClose: () => {
                setCloudWhereStep(null);
                standardMachinePopover.onRequestClose?.();
            },
        };
    }, [cloudWhere, effectiveCloudWhereStep, standardMachinePopover]);
    const copy = params.remoteWorkspaceCopy;
    const copyHome = copy?.sourceServerId;
    const copyGroups = React.useMemo(() => copyHome && !params.machineInventory
        ? params.machineGroups.filter(group => areServerProfileIdentifiersEquivalent(group.serverId, copyHome))
        : undefined, [copyHome, params.machineGroups, params.machineInventory]);
    const copyInventory = React.useMemo(() => copyHome && params.machineInventory ? {
        ...params.machineInventory,
        allowedServerIds: params.machineInventory.allowedServerIds.filter(id => areServerProfileIdentifiersEquivalent(id, copyHome)),
    } : undefined, [copyHome, params.machineInventory]);
    const copyMachinePopover = useSessionMachineChoicePopover({
        machineInventory: copyInventory,
        machineGroups: copyGroups,
        selectedMachine: params.selectedMachine,
        selectedServerId: params.selectedServerId,
        targetServerId: params.targetServerId,
        selectMachineTarget: copy?.selectMachine ?? params.selectMachineTarget,
        recentMachines: params.recentMachines,
        favoriteMachineItems: params.favoriteMachineItems,
        toggleFavoriteMachine: params.toggleFavoriteMachine,
        useMachinePickerSearch: params.useMachinePickerSearch,
        onRefreshMachines: params.onRefreshMachines,
        onOpen: params.onMachinePickerOpen,
        isolationWorkKind: params.isolationWorkKind,
    });
    const remoteWorkspaceWhere = params.remoteWorkspaceWhere;
    const remoteWorkspaceWhereRef = React.useRef(remoteWorkspaceWhere);
    remoteWorkspaceWhereRef.current = remoteWorkspaceWhere;
    const remoteWorkspaceWhereSignature = remoteWorkspaceWhere
        ? JSON.stringify([
            remoteWorkspaceWhere.workspaceName,
            remoteWorkspaceWhere.projectName,
            remoteWorkspaceWhere.controllerName,
            remoteWorkspaceWhere.rootPath,
            remoteWorkspaceWhere.providerTitle,
            remoteWorkspaceWhere.providerPluginId,
            remoteWorkspaceWhere.providerGlyph,
            remoteWorkspaceWhere.selected,
            remoteWorkspaceWhere.copyOptionId,
            remoteWorkspaceWhere.gitRepository ?? null,
            remoteWorkspaceWhere.gitBranch ?? null,
            remoteWorkspaceWhere.isSsh,
        ])
        : null;
    const remoteWorkspacePopover = React.useMemo<AgentInputContentPopoverConfig | null>(() => {
        if (!remoteWorkspaceWhereSignature) return null;
        return {
            header: {
                title: t('newSession.remoteWorkspaceWhere.title'),
                placement: 'label',
            },
            renderContent: (props) => {
                const { requestClose, presentation } = props;
                const current = remoteWorkspaceWhereRef.current;
                if (!current) return null;
                return (
                    <RemoteWorkspaceWherePopoverContent
                        {...current}
                        cloudWhere={cloudWhere?.selected ? {
                            ...cloudWhere,
                            content: <>
                                {cloudWhere.content}
                                {typeof standardMachinePopover.renderContent === 'function'
                                    ? standardMachinePopover.renderContent(props) : standardMachinePopover.renderContent}
                            </>,
                        } : cloudWhere}
                        presentation={presentation}
                        onRequestClose={requestClose}
                        copyOnSourceMachine={copy?.onSourceMachine}
                        copyMachineName={copy?.machineName}
                        copyMachinePicker={copyHome ? (typeof copyMachinePopover.renderContent === 'function'
                            ? copyMachinePopover.renderContent(props) : copyMachinePopover.renderContent) : undefined}
                    />
                );
            },
            maxWidthCap: REMOTE_WORKSPACE_WHERE_POPOVER_WIDTH_PX,
            maxHeightCap: REMOTE_WORKSPACE_WHERE_POPOVER_MAX_HEIGHT_PX,
            scrollEnabled: true,
            keyboardShouldPersistTaps: 'handled',
        };
    }, [cloudWhere, copy?.machineName, copy?.onSourceMachine, copyHome, copyMachinePopover, remoteWorkspaceWhereSignature,
        cloudSelected ? standardMachinePopover : null]);
    const machinePopover = remoteWorkspacePopover ?? ordinaryWherePopover;

    const resumePopover = React.useMemo<AgentInputContentPopoverConfig>(() => {
        const browseEnabled = params.externalSessionsFeatureEnabled
            && !params.agentSettingsPending
            && Boolean(params.selectedMachineId)
            && canBrowseExternalSessions({
                agentId: params.agentType,
                projection: params.pluginProjectionV2,
                machineId: params.selectedMachineId,
                // The composer's resume chip only ever picks a remote session
                // id, so resume-only listing sources are in scope here.
                interaction: 'pickRemoteSessionId',
            });
        const resumeSourceTabs = resumeCloudWhere ? [
            { id: 'machine', label: t('newSession.cloudWhere.onMachine') },
            { id: 'cloud', label: resumeCloudWhere.label, icon: resumeCloudWhere.mark },
        ] as const : null;
        return {
            renderContent: ({ requestClose }) => (
                <>
                {resumeCloudWhere && resumeSourceTabs ? (
                    <View>
                        <SegmentedTabBar tabs={resumeSourceTabs} activeTabId={cloudSelected ? 'cloud' : 'machine'}
                            role="radiogroup" compact iconPlacement="leading" testIDPrefix="new-session-resume-source"
                            onSelectTab={id => id === 'cloud' ? resumeCloudWhere.onSelect() : resumeCloudWhere.onSelectMachine?.()} />
                    </View>
                ) : null}
                <NewSessionResumeSelectionContent
                    value={params.resumeSessionId}
                    onChangeValue={params.setResumeSessionId}
                    onSave={(nextValue) => {
                        params.setResumeSessionId(nextValue);
                        requestClose();
                    }}
                    onClear={() => {
                        params.setResumeSessionId('');
                        requestClose();
                    }}
                    onClose={requestClose}
                    agentType={params.agentType}
                    agentLabel={params.agentLabel}
                    maxHeight={460}
                    showInlineHeader={false}
                    helpText={cloudSelected ? t('newSession.resume.cloudHelpText', { agent: params.agentLabel }) : undefined}
                    resumeBrowse={!cloudSelected && browseEnabled ? {
                        enabled: true,
                        onBrowse: async () => {
                            if (!params.selectedMachineId) return null;
                            const accountScope = getActiveServerAccountScope();
                            const source = resolveExternalSessionBrowseLockedSource({
                                accountScope,
                                serverId: params.targetServerId,
                                providerId: params.agentType,
                                machineId: params.selectedMachineId,
                                agentOptionState: params.agentOptionState,
                                profile: accountProfile,
                                labelsByKey: getConnectedMetadataCatalog(accountScope).labelsByKey,
                                agentSettings: params.agentSettings,
                                agentSettingsAccountScope: params.agentSettingsAccountScope,
                                projection: params.pluginProjectionV2,
                                interaction: 'pickRemoteSessionId',
                            });
                            if (!source) return null;
                            requestClose();
                            const nextResumeSessionId = await openExternalSessionsResumeIdPickerModal({
                                title: t('directSessions.browseTitle'),
                                webPortalTarget: modalPortalTarget,
                                lockScope: {
                                    machineId: params.selectedMachineId,
                                    serverId: params.targetServerId ?? null,
                                    providerId: params.agentType,
                                    source,
                                },
                            });
                            // An Agent-issued session id is opaque identity, not
                            // user input: this surface only decides
                            // present-vs-absent and stores the exact bytes. The
                            // canonical authoring-draft owner
                            // (`buildNewSessionAuthoringDraft` →
                            // `normalizeOptionalString`) is the single normalizer.
                            if (
                                typeof nextResumeSessionId === 'string'
                                && nextResumeSessionId.trim().length > 0
                            ) {
                                params.setResumeSessionId(nextResumeSessionId);
                            }
                            return null;
                        },
                    } : null}
                />
                </>
            ),
            maxHeightCap: 460,
            maxWidthCap: 460,
        };
    }, [
        accountProfile,
        cloudSelected,
        resumeCloudWhere,
        modalPortalTarget,
        params.agentLabel,
        params.agentOptionState,
        params.agentSettings,
        params.agentSettingsAccountScope,
        params.agentSettingsPending,
        params.agentType,
        params.externalSessionsFeatureEnabled,
        params.pluginProjectionV2,
        params.resumeSessionId,
        params.selectedMachineId,
        params.setResumeSessionId,
        params.targetServerId,
    ]);

    return {
        pathPopover,
        machinePopover,
        resumePopover,
    };
}
