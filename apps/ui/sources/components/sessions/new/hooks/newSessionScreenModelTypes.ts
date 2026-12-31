import type { BotDraftInstructions, BotDraftStartModel, BotDraftUpkeepModel, BotTemplateDraftModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import type { SessionSpaceMembershipTargetV1 } from '@happier-dev/protocol/actions';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { NewSessionTemporaryComputerLaunch } from '../components/NewSessionLaunchSurface';
import type { HandleCreateSessionOptions } from './useCreateNewSession';

import type { NewSessionSimplePanelProps } from '@/components/sessions/new/components/NewSessionSimplePanel';
import type {
    NewSessionWizardAgentProps,
    NewSessionWizardFooterProps,
    NewSessionWizardLayoutProps,
    NewSessionWizardMachineProps,
    NewSessionWizardProfilesProps,
    NewSessionWizardProps,
} from '@/components/sessions/new/components/NewSessionWizard';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type { ManagedMachineSelectionDraft, ManagedMachineAcquisitionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import type { ComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionInstructionsAuthoringResult } from '@/sync/ops/promptLibrary/sessionInstructions';
import type { SessionInstructionsAuthoringDraft } from '@/sync/domains/state/sessionInstructionsDraft';
import type { PromptDocArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';

export type NewSessionInstructionsCreationModel = Readonly<{
    titleStore: ComposerTextStore;
    markdownStore: ComposerTextStore;
    getDraft: () => SessionInstructionsAuthoringDraft | null;
    /** The draft's reserved `session.instructions` stack entry, when it attaches a Prompt Library document. */
    getEntry: () => PromptStackEntryV1 | null;
    /** Reads presentation from the shared mounted Action approval continuation. */
    getApprovalPending: () => boolean;
    /** Notifies after the draft's Instructions (authored body or attached entry) change. */
    subscribe: (listener: () => void) => () => void;
    onDraftChange: (draft: SessionInstructionsAuthoringDraft) => void;
    selectReference: (ref: PromptDocArtifactRefV1 | null) => void;
    saveDraft: () => Promise<SessionInstructionsAuthoringResult | null>;
}>;

/** The PageHeader title leaf subscribes here; typing does not render the creation screen model. */
export type NewSessionBotCreationModel = Readonly<{
    nameStore: ComposerTextStore;
    onSessionNameChange: (value: string) => void;
    /** The face the Bot will be born with (its seed is concrete); the header previews it. */
    face?: SessionBotFaceV1 | null;
    /** Keeps a face choice with the draft (no server write); absent where the draft cannot be written. */
    onFaceChange?: (face: SessionBotFaceV1 | null) => void;
    /** The template this Bot is made from, and what it still needs here. */
    template?: BotTemplateDraftModel;
    /** The template's instructions for this one Bot; a Bot of the person's own keeps the Instructions chip. */
    instructions?: BotDraftInstructions;
    upkeep?: BotDraftUpkeepModel;
    /** Where it starts, when its computer is off or refused; the draft offers the ones that can do it. */
    start?: BotDraftStartModel;
}>;

export type PrepareManagedMachinePresetForFirstStart = (
    draft: ManagedMachineSelectionDraft,
    signal: AbortSignal,
    review: Readonly<{ startsSession: boolean; creationScope?: 'session' | 'task' }>,
    resume: () => void,
) => Promise<() => boolean> | undefined;

/** Non-visual managed configurator transaction; CUI owns its accessory/picker presentation. */
export type NewSessionManagedMachineDraftModel = Readonly<{
    selection: ManagedMachineSelectionDraft | null;
    acquisition: ManagedMachineAcquisitionDraft | null;
    onAcquisitionChange?: (value: ManagedMachineAcquisitionDraft | null) => void;
    preparePresetForFirstStart?: PrepareManagedMachinePresetForFirstStart;
    preparingPreset?: boolean;
    /** The existing scope-choice presentation uses this source's actual lifecycle boundary. */
    creationScope?: 'session' | 'task';
    select: (draft: ManagedMachineSelectionDraft, serverId?: string, options?: import('../components/machineSelection/managedMachineSelection').ManagedMachineUseOptions) => void;
    progress: ManagedMachineCreationProgress;
    targetScope?: ServerAccountScope | null;
    /** The retained resource row while no operation reports for it (its stages, or Setup interrupted). */
    retainedMachine?: Readonly<{ machine: ManagedMachineV1 }>;
    /** Installs the kept computer again, where sending again does not find that out itself. */
    retryInstallation?: () => void;
    /** Retry of any other failure: the composer's own Send, or the same request again. */
    retryCreation?: 'send' | (() => void);
    retrySetup?: () => void;
    continueWithoutSetup?: () => void;
    /** Stops the work and asks whether the computer it made stays (reviewed Delete); the draft keeps its text. */
    cancel?: () => void;
    /** The draft lets go of a creation that ended elsewhere. */
    retire?: () => void;
    /** Opens the composer's machine picker. */
    changeMachine?: () => void;
    /** Reopens a one-off's step two with the reviewed values kept, its archive choice named for `creationScope`. */
    editSettings?: (creationScope?: 'session' | 'task') => void;
}>;

export type NewSessionSimpleScreenProps = NewSessionSimplePanelProps & Readonly<{
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    setCheckoutCreationDraft: React.Dispatch<React.SetStateAction<NewSessionCheckoutCreationDraft | null>>;
}>;

export type NewSessionScreenModel =
    Readonly<{
        checkoutSubmission?: Readonly<{
            agent: Readonly<{ agentId: string; agentName: string }> | null;
            submit: ((options: HandleCreateSessionOptions) => Promise<void>) | null;
        }>;
        managedDefaults?: Readonly<{
            context: import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext;
            agentTarget: import('@happier-dev/protocol/teams/managedDefaults').ResolvedManagedSessionDefaults['agentTarget'];
            approvalProfileId: import('@happier-dev/protocol/teams/managedDefaults').ResolvedManagedSessionDefaults['approvalProfileId'];
            projectRead: ReturnType<typeof import('@/hooks/projects/useProjectSessionDefaults').useProjectSessionDefaults>;
            unavailableDefaults?: import('@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1').ProjectSessionDefaultsGetOutputV1['unavailableDefaults'];
        }>;
        /** Readiness of the exact accepted Project checkout selected in the composer. */
        projectSetup?: ReturnType<typeof import('./useNewSessionProjectSetup').useNewSessionProjectSetup>;
        /** Who starts, and what the chosen Crew needs from this person and Machine; null while the composer isn't shown. */
        startNeeds?: Readonly<{
            /** The Agent that starts, while nothing keeps it from starting. */
            agent: Readonly<{ agentId: string; name: string }> | null;
            crew: Readonly<{ crewId: string; needs: import('@happier-dev/protocol/sessions/creation/setupNeedsV1').SetupNeedsV1 }> | null;
            scope: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope | null;
            machineId: string | null;
            machineOnline: boolean;
        }> | null;
        /** Agent-specific placeholder for a Task's editable message. */
        taskInputPlaceholder?: string;
        /** Sources for the setup shown in the plain New Session composer. */
        sessionStartComposerSources?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartComposerSourcesV1;
        /** Read-only retained-copy fact fetched for the selected own computer. */
        retainedCopyLookup?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['retainedCopyLookup'];
        /** Editable local draft context; presentation is supplied by the creation host. */
        spaceMembership?: SessionSpaceMembershipTargetV1 | null;
        setSpaceMembership?: (next: SessionSpaceMembershipTargetV1 | null) => void;
        sessionIsolation?: Readonly<{
            snapshot: import('@/sync/domains/machines/machineIsolationPolicy').MachineIsolationPresentationV1;
            agentEnvironment?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['agentEnvironment'];
            hostedByHome?: boolean;
            homePictureLimits?: AgentUiCloudDeclarationV1['inputPictures'];
            /** The chosen Machine, for the outcome line (`SessionIsolationOutcomeLine`). */
            serverId: string | null;
            machineName: string | null;
            /** The chosen Machine answered as offline (not merely unknown): the outcome line says the draft waits. */
            offline?: boolean;
            startRefusal?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['startRefusal'];
            managedPresence?: import('@/utils/sessions/machinePresenceLine').MachineManagedPresence | null;
            /** Proposed stored Machine policy choice; receiver authorization and readiness remain unresolved. */
            proposedOutcome?: ReturnType<typeof import('@/hooks/machine/useMachineIsolationPolicy').useMachineIsolationProposedOutcome>;
            sharedMachine?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['sharedMachine'];
            worktree?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['worktree'];
            /** Actual accepted Session operation; presentation derives its stages from the existing progress owner. */
            progress?: ManagedMachineCreationProgress;
            override: 'directly' | undefined;
            onOverrideChange?: (value: 'directly' | undefined) => void;
            projectFilesOverride?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
            projectFilesOutcome?: import('@/components/sessions/new/hooks/screenModel/useNewSessionProjectFilesPlacement').NewSessionProjectFilesOutcome;
            onProjectFilesChange?: (value: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1 | undefined) => void;
            retainedCopyLookup?: import('@/components/sessions/new/placement/sessionIsolationOutcome').SessionIsolationOutcomeInput['retainedCopyLookup'];
            /** An explicit cloud preset chosen in the Machine picker: the outcome line names it instead of the Machine. */
            placementPreset?: Readonly<{ presetId: string; name?: string }> | null;
            /** Remote workspace checkout placement (Coder or SSH): the outcome line names the workspace or copy mode. */
            remoteWorkspace?: import('@/components/sessions/new/placement/remoteWorkspacePlacementPresentation').RemoteWorkspaceOutcomeProps | null;
        }>;
    }> & (
    | Readonly<{
        variant: 'simple';
        requesterIsolation?: ReturnType<typeof import('@/hooks/machine/useMachineOwnIsolationStatus').useMachineOwnIsolationStatus>;
        popoverBoundaryRef: NewSessionSimplePanelProps['popoverBoundaryRef'];
        temporaryComputerLaunch?: NewSessionTemporaryComputerLaunch;
        managedMachineDraft?: NewSessionManagedMachineDraftModel;
        botCreation?: NewSessionBotCreationModel;
        instructionsCreation?: NewSessionInstructionsCreationModel;
        simpleProps: NewSessionSimpleScreenProps;
    }>
    | Readonly<{
        variant: 'wizard';
        requesterIsolation?: ReturnType<typeof import('@/hooks/machine/useMachineOwnIsolationStatus').useMachineOwnIsolationStatus>;
        popoverBoundaryRef: NewSessionSimplePanelProps['popoverBoundaryRef'];
        temporaryComputerLaunch?: NewSessionTemporaryComputerLaunch;
        managedMachineDraft?: NewSessionManagedMachineDraftModel;
        botCreation?: NewSessionBotCreationModel;
        instructionsCreation?: NewSessionInstructionsCreationModel;
        wizardProps: Readonly<{
            layout: NewSessionWizardLayoutProps;
            sectionPresentation?: NewSessionWizardProps['sectionPresentation'];
            useColumnLayout?: NewSessionWizardProps['useColumnLayout'];
            profiles: NewSessionWizardProfilesProps;
            agent: NewSessionWizardAgentProps;
            machine: NewSessionWizardMachineProps;
            footer: NewSessionWizardFooterProps;
        }>;
    }>);
