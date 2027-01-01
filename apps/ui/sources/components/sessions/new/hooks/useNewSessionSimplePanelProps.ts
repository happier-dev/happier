import * as React from 'react';

import type {
    AgentInputContentPopoverConfig,
    AgentInputContentPopoverRenderArgs,
} from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import type { NewSessionSimplePanelProps } from '../components/NewSessionSimplePanel';

const objectSignatureIds = new WeakMap<object, number>();
let nextObjectSignatureId = 1;

function getObjectSignature(value: object | null | undefined): string {
    if (!value) return '';
    const existing = objectSignatureIds.get(value);
    if (existing !== undefined) return String(existing);
    const next = nextObjectSignatureId;
    nextObjectSignatureId += 1;
    objectSignatureIds.set(value, next);
    return String(next);
}

function stableJsonSignature(value: unknown): string {
    try {
        return JSON.stringify(value) ?? 'null';
    } catch {
        return 'unserializable';
    }
}

function buildContentPopoverStaticSignature(config: AgentInputContentPopoverConfig | undefined): string {
    if (!config) return 'undefined';
    return stableJsonSignature({
        boundaryRef: getObjectSignature(config.boundaryRef ?? null),
        maxHeightCap: config.maxHeightCap ?? null,
        maxWidthCap: config.maxWidthCap ?? null,
        scrollEnabled: config.scrollEnabled ?? null,
        keyboardShouldPersistTaps: config.keyboardShouldPersistTaps ?? null,
        edgeFades: config.edgeFades ?? null,
        edgeIndicators: config.edgeIndicators ?? null,
        initialVisibility: config.initialVisibility ?? null,
        header: config.header ?? null,
        // What the chip itself shows of the choice.
        selectionIcon: typeof config.selectionIcon === 'function' ? getObjectSignature(config.selectionIcon) : config.selectionIcon ?? null,
        selectionAgentRole: config.selectionAgentRole ?? null,
        selectionUnavailable: config.selectionUnavailable ?? null,
        selectionAccessibilityLabel: config.selectionAccessibilityLabel ?? null,
    });
}

function useLatestRef<Value>(value: Value): React.MutableRefObject<Value> {
    const ref = React.useRef(value);
    ref.current = value;
    return ref;
}

function useStableContentPopoverConfig(
    config: AgentInputContentPopoverConfig | undefined,
): AgentInputContentPopoverConfig | undefined {
    const configRef = useLatestRef(config);
    const renderContentRef = useLatestRef(config?.renderContent);
    const signature = React.useMemo(
        () => buildContentPopoverStaticSignature(config),
        [
            // Presence is part of the signature: a popover that appears (the folder chip once the first
            // machine exists) must not keep the absent config.
            config === undefined,
            config?.boundaryRef,
            config?.edgeFades,
            config?.edgeIndicators,
            config?.initialVisibility,
            config?.keyboardShouldPersistTaps,
            config?.maxHeightCap,
            config?.maxWidthCap,
            config?.scrollEnabled,
            config?.header,
            config?.selectionIcon,
            config?.selectionAgentRole,
            config?.selectionUnavailable,
            config?.selectionAccessibilityLabel,
        ],
    );
    const onRequestCloseRef = useLatestRef(config?.onRequestClose);
    const hasOnRequestClose = typeof config?.onRequestClose === 'function';

    return React.useMemo(() => {
        const currentConfig = configRef.current;
        if (!currentConfig) return undefined;
        // Every field the config carries passes through; only the callbacks are re-pointed at their
        // latest version so the stable config keeps its identity.
        return {
            ...currentConfig,
            ...(hasOnRequestClose ? { onRequestClose: () => onRequestCloseRef.current?.() } : {}),
            renderContent: (args: AgentInputContentPopoverRenderArgs) => {
                const renderContent = renderContentRef.current;
                return typeof renderContent === 'function' ? renderContent(args) : renderContent;
            },
        };
    }, [configRef, renderContentRef, onRequestCloseRef, hasOnRequestClose, signature]);
}

/** The screen and its variant builder add these after this hook. Every other panel prop must be carried below. */
type PropsAddedAfterThisHook = 'creationReviewSummary' | 'requesterIsolation'
    | 'sessionIsolation' | 'managedMachineDraft' | 'managedRun' | 'intro' | 'inputPlaceholder' | 'renderComposerHeader' | 'composerCardNotice'
    | 'firstMessageRequiresSession';

export function useNewSessionSimplePanelProps(
    params: NewSessionSimplePanelProps,
): NewSessionSimplePanelProps {
    const machinePopover = useStableContentPopoverConfig(params.machinePopover);
    const resumePopover = useStableContentPopoverConfig(params.resumePopover);
    const profilePopover = useStableContentPopoverConfig(params.profilePopover);
    const pathPopover = useStableContentPopoverConfig(params.pathPopover);

    return React.useMemo(() => ({
        popoverBoundaryRef: params.popoverBoundaryRef,
        headerHeight: params.headerHeight,
        safeAreaTop: params.safeAreaTop,
        safeAreaBottom: params.safeAreaBottom,
        newSessionTopPadding: params.newSessionTopPadding,
        newSessionSidePadding: params.newSessionSidePadding,
        newSessionBottomPadding: params.newSessionBottomPadding,
        shouldBottomAnchor: params.shouldBottomAnchor,
        containerStyle: params.containerStyle,
        promptStore: params.promptStore,
        composerDocument: params.composerDocument,
        composerReferenceHost: params.composerReferenceHost,
        composerFileScope: params.composerFileScope,
        setSessionPrompt: params.setSessionPrompt,
        handleCreateSession: params.handleCreateSession,
        requestMachineForSend: params.requestMachineForSend,
        automationSubmit: params.automationSubmit,
        automationStatus: params.automationStatus,
        newSessionAfterSendMode: params.newSessionAfterSendMode,
        registerTemporaryComputerReplacementLaunch: params.registerTemporaryComputerReplacementLaunch,
        canCreate: params.canCreate,
        isCreating: params.isCreating,
        pendingLaunchAttempt: params.pendingLaunchAttempt,
        launchPendingPreviewText: params.launchPendingPreviewText,
        providerLaunchError: params.providerLaunchError,
        retryProviderLaunch: params.retryProviderLaunch,
        launchApproval: params.launchApproval,
        emptyAutocompleteKinds: params.emptyAutocompleteKinds,
        emptyAutocompleteSuggestions: params.emptyAutocompleteSuggestions,
        sessionPromptInputMaxHeight: params.sessionPromptInputMaxHeight,
        submitAccessibilityLabel: params.submitAccessibilityLabel,
        agentInputExtraActionChips: params.agentInputExtraActionChips,
        sourceContextPresentation: params.sourceContextPresentation,
        agentType: params.agentType,
        agentLabel: params.agentLabel,
        agentPending: params.agentPending,
        handleAgentClick: params.handleAgentClick,
        agentPickerTitle: params.agentPickerTitle,
        agentPickerOptions: params.agentPickerOptions,
        agentPickerSelectedOptionId: params.agentPickerSelectedOptionId,
        onAgentPickerSelect: params.onAgentPickerSelect,
        agentPickerApplyLabel: params.agentPickerApplyLabel,
        agentPickerProbe: params.agentPickerProbe,
        onAgentPickerVisibilityChange: params.onAgentPickerVisibilityChange,
        permissionMode: params.permissionMode,
        nativeSandbox: params.nativeSandbox,
        permissionModeLock: params.permissionModeLock,
        permissionModeAttribution: params.permissionModeAttribution,
        approvalInvolvement: params.approvalInvolvement,
        chosenForStart: params.chosenForStart,
        allowedPermissionModes: params.allowedPermissionModes,
        handlePermissionModeChange: params.handlePermissionModeChange,
        modelMode: params.modelMode,
        setModelMode: params.setModelMode,
        modelOptions: params.modelOptions,
        modelOptionsProbe: params.modelOptionsProbe,
        modelPickerProps: params.modelPickerProps,
        modelPickerPresentation: params.modelPickerPresentation,
        modelContentOverride: params.modelContentOverride,
        acpSessionModeOptions: params.acpSessionModeOptions,
        acpSessionModeProbe: params.acpSessionModeProbe,
        acpSessionModeId: params.acpSessionModeId,
        setAcpSessionModeId: params.setAcpSessionModeId,
        acpConfigOptions: params.acpConfigOptions,
        acpModelConfigOptionId: params.acpModelConfigOptionId,
        acpConfigOptionsProbe: params.acpConfigOptionsProbe,
        acpConfigOptionOverrides: params.acpConfigOptionOverrides,
        setAcpConfigOptionOverride: params.setAcpConfigOptionOverride,
        connectionStatus: params.connectionStatus,
        statusBadges: params.statusBadges,
        composerTopContent: params.composerTopContent,
        composerPickerRequest: params.composerPickerRequest,
        composerBottomContent: params.composerBottomContent,
        statusTrailingActions: params.statusTrailingActions,
        trailingActionMenuActions: params.trailingActionMenuActions,
        machineName: params.machineName,
        machinePopover,
        onChooseWorkflowMachine: params.onChooseWorkflowMachine,
        selectedPath: params.selectedPath,
        onChangeDirectory: params.onChangeDirectory,
        showResumePicker: params.showResumePicker,
        resumeSessionId: params.resumeSessionId,
        resumePopover,
        isResumeSupportChecking: params.isResumeSupportChecking,
        selectedProfileId: params.selectedProfileId,
        startAsLabel: params.startAsLabel,
        selectedMachineId: params.selectedMachineId,
        isTemporaryComputer: params.isTemporaryComputer,
        selectedMachineHomeDir: params.selectedMachineHomeDir,
        profilePopover,
        pathPopover,
        folderChipState: params.folderChipState,
        onRemoveFolder: params.onRemoveFolder,
        targetServerId: params.targetServerId,
        attachmentFlowId: params.attachmentFlowId,
    } satisfies Record<Exclude<keyof NewSessionSimplePanelProps, PropsAddedAfterThisHook>, unknown>), [
        params.acpConfigOptionOverrides,
        params.acpConfigOptions,
        params.acpModelConfigOptionId,
        params.acpConfigOptionsProbe,
        params.acpSessionModeId,
        params.acpSessionModeOptions,
        params.acpSessionModeProbe,
        params.agentInputExtraActionChips,
        params.sourceContextPresentation,
        params.agentLabel,
        params.agentPending,
        params.agentPickerApplyLabel,
        params.agentPickerProbe,
        params.onAgentPickerVisibilityChange,
        params.agentPickerOptions,
        params.agentPickerSelectedOptionId,
        params.agentPickerTitle,
        params.agentType,
        params.canCreate,
        params.connectionStatus,
        params.composerTopContent,
        params.composerPickerRequest,
        params.composerBottomContent,
        params.containerStyle,
        params.emptyAutocompleteKinds,
        params.emptyAutocompleteSuggestions,
        params.handleAgentClick,
        params.handleCreateSession,
        params.requestMachineForSend,
        params.automationSubmit,
        params.automationStatus,
        params.newSessionAfterSendMode,
        params.registerTemporaryComputerReplacementLaunch,
        params.handlePermissionModeChange,
        params.allowedPermissionModes,
        params.headerHeight,
        params.isCreating,
        params.isResumeSupportChecking,
        params.machineName,
        machinePopover,
        params.modelMode,
        params.modelOptions,
        params.modelOptionsProbe,
        params.modelPickerProps,
        params.modelPickerPresentation,
        params.modelContentOverride,
        params.newSessionBottomPadding,
        params.newSessionSidePadding,
        params.newSessionTopPadding,
        params.onAgentPickerSelect,
        params.permissionMode,
        params.nativeSandbox,
        params.permissionModeLock,
        params.permissionModeAttribution,
        params.approvalInvolvement,
        params.chosenForStart,
        params.pendingLaunchAttempt,
        params.launchPendingPreviewText,
        params.popoverBoundaryRef,
        params.providerLaunchError,
        profilePopover,
        pathPopover,
        params.folderChipState,
        params.onRemoveFolder,
        resumePopover,
        params.resumeSessionId,
        params.retryProviderLaunch,
        params.launchApproval,
        params.safeAreaBottom,
        params.safeAreaTop,
        params.selectedPath,
        params.onChangeDirectory,
        params.onChooseWorkflowMachine,
        params.selectedProfileId,
        params.startAsLabel,
        params.selectedMachineId,
        params.isTemporaryComputer,
        params.selectedMachineHomeDir,
        params.shouldBottomAnchor,
        params.composerDocument,
        params.composerReferenceHost,
        params.composerFileScope,
        params.promptStore,
        params.sessionPromptInputMaxHeight,
        params.setAcpConfigOptionOverride,
        params.setAcpSessionModeId,
        params.setModelMode,
        params.setSessionPrompt,
        params.showResumePicker,
        params.statusBadges,
        params.statusTrailingActions,
        params.trailingActionMenuActions,
        params.submitAccessibilityLabel,
        params.targetServerId,
        params.attachmentFlowId,
    ]);
}
