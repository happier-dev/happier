import { hasUnsupportedParticipantTeamMessageContentV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { COMPOSER_HOST_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type {
    ComposerAttachmentDraftV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type {
    ComposerRefV1} from '@happier-dev/protocol/plugins/ui/composerRef';
import type {
    ComposerSnapshotV1,
    ComposerTransactionResultV1} from '@happier-dev/protocol/plugins/ui/composer';
import type {
    ParticipantRecipientV1} from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type {
    PendingMessageRequestedActionV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { parseSpecialCommand, type SpecialCommandType } from '@happier-dev/protocol/sessions/messages/special-commands';
import { composerRefsV1Equal } from '@happier-dev/protocol/plugins/ui/composerRef';
import * as React from 'react';
import { View } from 'react-native';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { UserMessageBubble, userMessageBubbleAlignerStyle } from '@/components/sessions/transcript/UserMessageBubble';

import type {
    ComposerReferenceSearchHost,
    ComposerSuggestionKindId,
} from '@/components/autocomplete/composerSuggestionKinds';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { resolveSessionComposerSuggestions } from '@/components/sessions/agentInput/sessionComposerSuggestions';
import { ParticipantAgentInput } from './ParticipantAgentInput';
import type { RunPendingPromptProjection } from './resolveRunPendingPromptProjection';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import {
    projectAgentInputAttachmentRowItems,
    type AgentInputAttachmentsRowItem,
    type AgentInputExtraActionChip,
} from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput/agentInputSendOptions';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { useUnreachableRecipientRefusal } from '@/components/sessions/agentInput/routing/useUnreachableRecipientRefusal';
import { createAttachmentActionChip } from '@/components/sessions/agentInput/sessionActions/createAttachmentActionChip';
import {
    buildStructuredInputMetaOverrides,
    mergeMessageMetaOverrides,
    type ComposerStructuredInputMention,
} from '@/components/sessions/agentInput/structuredInputMentions';
import {
    projectComposerAttachmentRowItems,
} from '@/components/sessions/composer/composerAttachmentProjection';
import {
    composerAttachmentDraftToView,
    composerAttachmentViewToDraft,
    composerReferencesFromStructuredMentions,
    composerStructuredMentionsFromReferences,
} from '@/components/sessions/composer/composerScopeAdapters';
import { returnUnarrivedSend, settleSentMessageRow, showSentMessage, useAbandonedSends, type SentMessageAddress } from '@/components/sessions/composer/sentMessageCustody';
import { useRepositoryComposerDocumentOwner } from '@/components/sessions/composer/useRepositoryComposerDocumentOwner';
import { AttachmentFilePicker } from '@/components/sessions/attachments/AttachmentFilePicker';
import {
    openAttachmentFilePickerFiles,
    openAttachmentFilePickerImages,
    takeAttachmentPhoto,
} from '@/components/sessions/attachments/attachmentFilePickerActions';
import {
    readSessionAttachmentDrafts,
    sessionAttachmentDraftKey,
    type SessionAttachmentDraftScope,
} from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { useNewSessionDockBlocksComposerFocus } from '@/components/sessions/new/navigation/newSessionEntry';
import { selectComposerAttachmentDrafts } from '@/components/sessions/attachments/attachmentDraftModel';
import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { moveAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { buildAttachmentUploadWaitingBadge } from '@/components/sessions/attachments/attachmentUploadWaitingBadge';
import {
    AttachmentUploadCancelled,
    buildSessionAttachmentIngressMeta,
    recoverRejectedAttachmentDrafts,
    uploadAttachmentDraftsToSession,
    type IssuedUploadedAttachment,
} from '@/components/sessions/attachments/uploadAttachmentDraftsToSession';
import { appendPictureStepNotes } from '@/components/sessions/attachments/pictureStepNotes';
import { useSessionFileUploadAvailability } from '@/components/sessions/files/useSessionFileUploadAvailability';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import {
    readComposerSubmissionErrorCode,
    submitComposerSnapshot,
} from '@/components/sessions/composer/composerSubmissionCoordinator';
import { presentComposerSubmissionBlockedAlert } from '@/components/sessions/composer/presentComposerSubmissionBlockedAlert';
import {
    applyComposerPresentationTransaction,
    insertComposerAttachmentReferences,
    removeMountedComposerAttachmentReferences,
    notifyComposerPresentationTargetChanged,
    readComposerPresentationSnapshot,
    registerComposerPresentationTarget,
    useStableComposerPresentationTarget,
    type ComposerPresentationDocumentMutation,
    type ComposerPresentationTarget,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { buildSessionDraftSyncStatusBadge, selectSessionDraftSyncBadgeStatus } from '@/components/sessions/drafts/sessionDraftStatusPresentation';
import { useComposerPresentationInputEffects } from '@/components/sessions/presentation/useComposerPresentationInputEffects';
import { useComposerScopePluginPresentation } from '@/components/sessions/presentation/useComposerScopePluginPresentation';
import { Modal } from '@/modal';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { randomUUID } from '@/platform/randomUUID';
import {
    areSessionDraftCurrentnessCapturesEqual,
    captureSessionDraftCurrentness,
    clearSessionDraftLaunchCurrentness,
    ensureSessionDraftAddressesHydrated,
    getSessionDraftSnapshot,
    readSessionDraftLaunchCapture,
    subscribeSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveParticipantRoutedSend } from '@/sync/domains/input/participants/resolveParticipantRoutedSend';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import type { BrowserContextState } from '@/sync/domains/browser/context';
import { mergeBrowserContextMessageMetaOverrides } from '@/sync/domains/session/input/browserContext';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/pendingMessageVisualState';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';


// A participant Composer presents the same plugin surfaces as the Session Composer, without its Agent chips.
const PARTICIPANT_COMPOSER_PROJECTION_SECTIONS = COMPOSER_HOST_PROJECTION_SECTIONS.filter(section => section !== 'agentsById'
    && section !== 'familiesById.providers' && section !== 'familiesById.connectedAccounts');

/**
 * Thrown by a prepared-submission handler that kept the draft and already shows what happens next
 * (a chooser, an inline state): the composer keeps the draft and says nothing more.
 */
export class ParticipantComposerSubmissionHeld extends Error {}

export type ParticipantComposerPreparedSubmission = Readonly<{
    text: string;
    localId: string;
    displayText?: string;
    metaOverrides?: Record<string, unknown>;
    recipient?: ParticipantRecipientV1;
    requestedAction?: PendingMessageRequestedActionV1;
    draft: ParticipantComposerDocument;
    /** Reads the live source document without accepting or clearing the captured submission. */
    readCurrentDraft: () => ParticipantComposerDocument;
    /** Clears the accepted capture and returns the source owner's live residual for destination promotion. */
    onOutboundHandoff: () => ParticipantComposerDocument;
}>;

// R-9: participant composers offer file, vendor-plugin, and daemon composer references plus
// slash commands. No $ skills.
const PARTICIPANT_COMPOSER_SUGGESTION_KINDS: readonly ComposerSuggestionKindId[] = [
    'file',
    'vendorPlugin',
    'composerReference',
    'slashCommand',
];
const PARTICIPANT_EXPRESSION_SUGGESTION_KINDS: readonly ComposerSuggestionKindId[] = [
    ...PARTICIPANT_COMPOSER_SUGGESTION_KINDS,
    'expression',
];

/**
 * The composer's engine chip for a start (lab `convo-S2/S3`): the one engine popover, listing who can
 * answer, with the Roles rail at its head when the host offers roles. The host owns what a choice
 * means; the composer only draws it.
 */
export type ParticipantComposerEngine = Readonly<{
    agentType: string;
    label: string;
    modelLabel?: string;
    title: string;
    options: ReadonlyArray<AgentInputChipPickerOption>;
    selectedOptionId: string | null;
    onSelect: (optionId: string) => void;
}>;

export type ParticipantComposerDocument = Readonly<{
    text: string;
    mentions: readonly ComposerStructuredInputMention[];
    // Persisted participant documents retain only semantic attachment draft
    // data. Availability is derived from the exact scoped projection at read
    // time, never retained from the generation that added the attachment.
    attachments: readonly ComposerAttachmentDraftV1[];
}>;

type SessionParticipantComposerProps = Readonly<{
    sessionId: string | null;
    workspace?: Readonly<{ machineId: string; cwd?: string }>;
    /** Exact Home route scope when the parent already owns qualified navigation. */
    serverId?: string | null;
    /** The parent Session's input grant, independent of transient launch readiness. */
    canSendMessages: boolean;
    /** Host work in flight may lock editing without changing the Session's access. */
    disabled?: boolean;
    /** Keep authoring available while the host is waiting for a required selection or resource. */
    isSendDisabled?: boolean;
    /** Text-only destinations keep any staged drafts visible for removal. */
    attachmentsEnabled?: boolean;
    /** The destination’s rich expression admission. Session input supports a separate send. */
    expressionAttachmentDelivery?: 'send' | 'draft' | 'unavailable';
    recipient: ParticipantRecipientV1 | null;
    recipientUnreachable?: boolean;
    recipientEnded?: boolean;
    /** On an Execution Run's own page: the Run whose requests wait in this composer, whoever the message goes to. */
    requestsOfRunId?: string;
    /** Attached Run requests whose presentation is shared with this conversation. */
    runPrompts?: RunPendingPromptProjection;
    executionRunRequestedAction?: PendingMessageRequestedActionV1;
    /** The draft was taken with this choice; a refused draft keeps it. */
    onExecutionRunRequestedActionSent?: (sent: PendingMessageRequestedActionV1) => void;
    onExecutionRunRequestedActionRestored?: (sent: PendingMessageRequestedActionV1) => void;
    onDraftRetentionChange?: (hasDraftOrSubmittedMessage: boolean) => void;
    extraActionChips?: ReadonlyArray<AgentInputExtraActionChip>;
    browserContextState?: BrowserContextState | null;
    /** Host-owned initial text for a newly mounted draft; never overwrites an existing edit. */
    initialText?: string;
    /** Host-provided authoring identity for this draft and its retries. A new value starts a new attempt. */
    initialLocalId?: string;
    initialSendFailure?: ActionExecuteFailure | string;
    /** Rowless first-send identity; a known Run naturally uses its Run id. */
    draftOccurrenceId?: string;
    /** Rowless Run authoring fields on the real parent Session draft. */
    launcherDraftKey?: string;
    onDraftDocumentEdit?: () => void;
    /** Reports this mounted composer's exact presentation ref to its host. */
    onComposerRefAvailable?: (ref: Extract<ComposerRefV1, { kind: 'participantMessage' | 'newSession' }> | null) => void;
    /**
     * Optional orchestration port for a destination that must be created before
     * canonical Session input admission. The composer still owns capture,
     * attachment preparation, browser/reference metadata and accepted clearing.
     */
    submitPreparedMessage?: (submission: ParticipantComposerPreparedSubmission) => Promise<void>;
    /** Who answers, when the host lets the person choose (a start); absent for a known target. */
    engine?: ParticipantComposerEngine | null;
    /** What the empty input says ("Reply to GPT-6 Sol…"); the generic prompt otherwise. */
    placeholder?: string;
    submitAccessibilityLabel?: string;
    /** What sending does, in words on the button ("Start review"); the arrow otherwise. */
    submitLabel?: string;
    /** What an empty box sends, for a host that can start without words (a Review). An attachment alone still sends without text. */
    emptyInputText?: string;
    /** Who answers, named and not chosen (a walkthrough's model); exclusive with `engine`. */
    fixedEngine?: Readonly<{ label: string; agentId: string | undefined }> | null;
    /**
     * The host draws the only input (a Review start sheet's step Focus): this composer stays mounted as the draft and
     * submission owner its host's primary reaches through `requestRegisteredComposerSubmit`, and draws nothing.
     */
    inputHidden?: boolean;
}>;

export const SessionParticipantComposer = React.memo((props: SessionParticipantComposerProps) => props.sessionId === null
    ? <SessionTranscriptSourceProvider source={null}><SessionParticipantComposerContent {...props} /></SessionTranscriptSourceProvider>
    : (
    <AppSessionTranscriptSourceProvider sessionId={props.sessionId} serverId={props.serverId}>
        <SessionParticipantComposerContent {...props} />
    </AppSessionTranscriptSourceProvider>
));

function SessionParticipantComposerContent(props: SessionParticipantComposerProps) {
    const preferredServerId = usePreferredServerIdForSession({
        serverId: props.serverId,
        sessionId: props.sessionId ?? '',
    });
    const participantServerId = props.serverId?.trim() || preferredServerId;
    const participantSessionAddress = React.useMemo(
        () => normalizeSessionAddress(participantServerId, props.sessionId),
        [participantServerId, props.sessionId],
    );
    const sessionMachineTarget = useSessionMachineTarget(props.sessionId, participantServerId);
    const participantMachineTarget = React.useMemo(() => props.sessionId === null
        ? props.workspace ? { machineId: props.workspace.machineId, basePath: props.workspace.cwd } : null
        : sessionMachineTarget, [props.sessionId, props.workspace?.machineId, props.workspace?.cwd, sessionMachineTarget]);
    const participantServerIds = React.useMemo(() => [participantServerId], [participantServerId]);
    const participantAccountBindings = useServerCredentialAccountScopeBindings(participantServerIds);
    const participantAccountBinding = React.useMemo(
        () => [...participantAccountBindings.values()][0] ?? null,
        [participantAccountBindings],
    );
    const composerAccountLifetime = participantAccountBinding;
    const attachmentsAllowed = props.attachmentsEnabled !== false;
    const sessionAttachmentsAllowed = attachmentsAllowed && props.sessionId !== null;
    const expressionAttachmentsAllowed = attachmentsAllowed && props.expressionAttachmentDelivery !== 'unavailable';
    const autocompleteKinds = expressionAttachmentsAllowed
        ? PARTICIPANT_EXPRESSION_SUGGESTION_KINDS
        : PARTICIPANT_COMPOSER_SUGGESTION_KINDS;
    const participantAccountId = participantAccountBinding?.accountId.trim() || null;
    const participantDaemonProjection = useDaemonMergedProjectionInputs({
        sections: PARTICIPANT_COMPOSER_PROJECTION_SECTIONS,
        machineId: participantMachineTarget?.machineId ?? null,
        serverId: participantServerId,
        // A hidden standalone input has no visible plugin controls or session attachments.
        enabled: participantMachineTarget !== null && (!props.inputHidden || props.sessionId !== null),
    });
    const [composerInstanceId] = React.useState(randomUUID);
    const composerRef = React.useMemo<Extract<ComposerRefV1, { kind: 'participantMessage' | 'newSession' }>>(() => props.sessionId === null
        ? { kind: 'newSession', instanceId: composerInstanceId }
        : { kind: 'participantMessage', sessionId: props.sessionId, instanceId: composerInstanceId }, [composerInstanceId, props.sessionId]);
    const composerRefRef = React.useRef<ComposerRefV1>(composerRef);
    const dockBlocksComposerFocus = useNewSessionDockBlocksComposerFocus();
    const layoutPresented = useLayoutPresentationActive();
    const composerFocusAvailable = layoutPresented && !dockBlocksComposerFocus;
    const composerFocusAvailableRef = React.useRef(composerFocusAvailable);
    composerFocusAvailableRef.current = composerFocusAvailable;
    const layoutPresentedRef = React.useRef(layoutPresented);
    layoutPresentedRef.current = layoutPresented;
    composerRefRef.current = composerRef;
    const availabilityRef = React.useRef({ canSendMessages: props.canSendMessages, disabled: props.disabled, isSendDisabled: props.isSendDisabled });
    availabilityRef.current = { canSendMessages: props.canSendMessages, disabled: props.disabled, isSendDisabled: props.isSendDisabled };
    const mountedRef = React.useRef(true);
    // The launcher can start another attempt without remounting the composer.
    // Keep the launcher's id across retries until that attempt hands off.
    const initialLocalId = props.initialLocalId?.trim() || null;
    const draftIdentityRef = React.useRef<{ initialLocalId: string | null; pendingLocalId: string | null } | null>(null);
    if (!draftIdentityRef.current || draftIdentityRef.current.initialLocalId !== initialLocalId) {
        draftIdentityRef.current = { initialLocalId, pendingLocalId: initialLocalId ?? randomUUID() };
    }
    const draftIdentity = draftIdentityRef.current;
    const composerInputFocusedRef = React.useRef(false);
    const composerActionBarLayoutRef = React.useRef<ComposerSnapshotV1['layout']>('wrap');
    const composerFocusRequestRef = React.useRef<(() => void) | null>(null);
    const isParticipantComposerCurrent = React.useCallback(() => (
        mountedRef.current
        && composerRefsV1Equal(composerRefRef.current, composerRef)
        && (composerAccountLifetime === null || composerAccountLifetime.isCurrent())
    ), [composerAccountLifetime, composerRef]);
    const runDraftAddress = React.useMemo(() => props.sessionId === null ? null : props.recipient?.kind === 'execution_run'
        ? { kind: 'run' as const, sessionId: props.sessionId, runId: props.recipient.runId }
        : props.launcherDraftKey ? { kind: 'session' as const, sessionId: props.sessionId } : null,
    [props.launcherDraftKey, props.recipient, props.sessionId]);
    // Known Runs and rowless launchers use the same repository while retaining
    // the public participant composer identity. Launcher fields are independent
    // of the parent Session composer's text and routing.
    const participantComposerDocumentOwner = useRepositoryComposerDocumentOwner({
        scopeLifetime: runDraftAddress ? composerAccountLifetime : null,
        ref: composerRef,
        address: runDraftAddress,
        launcherDraftKey: props.launcherDraftKey,
        onDocumentEdit: props.onDraftDocumentEdit,
        capabilities: { text: true, references: props.sessionId !== null, attachments: sessionAttachmentsAllowed, submit: true },
        isCurrent: isParticipantComposerCurrent,
        onDocumentChange: () => notifyComposerPresentationTargetChanged(composerRef),
    });
    const lastHeldRunReply = React.useRef<Readonly<{
        owner: typeof participantComposerDocumentOwner;
        settled: Promise<void>;
    }> | null>(null);
    const detachedRunComposer = props.sessionId === null && props.requestsOfRunId !== undefined && props.submitPreparedMessage !== undefined;
    const runRecipientId = detachedRunComposer ? props.requestsOfRunId : runDraftAddress?.kind === 'run' ? runDraftAddress.runId : undefined;
    const [commandRefusal, setCommandRefusal] = React.useState<{
        runId: string;
        draftRevision: number;
        command: SpecialCommandType;
    } | null>(null);
    const { refuse: refuseUnreachableRecipient, notice: unreachableRecipientNotice } = useUnreachableRecipientRefusal({
        recipient: props.recipient, unreachable: props.recipientUnreachable === true, ended: props.recipientEnded });
    const readSubmittedCount = () => detachedRunComposer ? participantComposerDocumentOwner.readSubmitted?.().size ?? 0 : 0;
    const submittedCount = React.useSyncExternalStore(participantComposerDocumentOwner.observe, readSubmittedCount, readSubmittedCount);
    const { onDraftRetentionChange } = props;
    React.useLayoutEffect(() => {
        if (!onDraftRetentionChange) return;
        const update = () => {
            const { document } = participantComposerDocumentOwner.read();
            onDraftRetentionChange(Boolean(document.text.trim()) || document.composerAttachments.length > 0
                || (participantComposerDocumentOwner.readSubmitted?.().size ?? 0) > 0);
        };
        update();
        return participantComposerDocumentOwner.observe(update);
    }, [onDraftRetentionChange, participantComposerDocumentOwner]);
    useAbandonedSends(composerAccountLifetime, props.launcherDraftKey ? null : runDraftAddress);
    // The synchronized draft says out loud when it is not reaching the
    // user's other devices; an ephemeral participant draft has nothing to say.
    const runDraftScope = runDraftAddress ? composerAccountLifetime?.scope ?? null : null;
    const subscribeRunDraft = React.useCallback((listener: () => void) => (
        runDraftScope && runDraftAddress
            ? subscribeSessionDraft(runDraftScope, runDraftAddress, listener)
            : () => undefined
    ), [runDraftAddress, runDraftScope]);
    // Only the badge status: the repository republishes this draft on every keystroke.
    const readRunDraftBadgeStatus = React.useCallback(() => (
        runDraftScope && runDraftAddress
            ? selectSessionDraftSyncBadgeStatus(getSessionDraftSnapshot(runDraftScope, runDraftAddress))
            : null
    ), [runDraftAddress, runDraftScope]);
    const runDraftBadgeStatus = React.useSyncExternalStore(
        subscribeRunDraft,
        readRunDraftBadgeStatus,
        readRunDraftBadgeStatus,
    );
    const runDraftStatusBadge = React.useMemo(
        () => buildSessionDraftSyncStatusBadge(runDraftBadgeStatus),
        [runDraftBadgeStatus],
    );
    const statusBadges = React.useMemo(
        () => (runDraftStatusBadge ? [runDraftStatusBadge] : []),
        [runDraftStatusBadge],
    );
    const appliedInitialTextRef = React.useRef<Readonly<{
        owner: typeof participantComposerDocumentOwner;
        text: string;
    }> | null>(null);
    React.useEffect(() => {
        const initialText = props.initialText;
        if (!initialText || (appliedInitialTextRef.current?.owner === participantComposerDocumentOwner
            && appliedInitialTextRef.current.text === initialText)) return;
        let mounted = true;
        const applyInitialText = () => {
            if (!mounted || !isParticipantComposerCurrent()) return;
            const current = participantComposerDocumentOwner.read().document;
            if (current.text.length === 0 && current.structuredInputMentions.length === 0 && current.composerAttachments.length === 0) {
                participantComposerDocumentOwner.replaceDocument({ ...current, text: initialText });
            }
            appliedInitialTextRef.current = { owner: participantComposerDocumentOwner, text: initialText };
        };
        if (runDraftScope && runDraftAddress) {
            fireAndForget(ensureSessionDraftAddressesHydrated(runDraftScope, [runDraftAddress]).then((current) => {
                if (current) applyInitialText();
            }), { tag: 'SessionParticipantComposer.initialText' });
        } else {
            applyInitialText();
        }
        return () => { mounted = false; };
    }, [isParticipantComposerCurrent, participantComposerDocumentOwner, props.initialText, runDraftAddress, runDraftScope]);
    const readParticipantDocument = React.useCallback((): ParticipantComposerDocument => {
        const document = participantComposerDocumentOwner.read().document;
        return {
            text: document.text,
            mentions: document.structuredInputMentions,
            attachments: document.composerAttachments,
        };
    }, [participantComposerDocumentOwner]);
    const composerInputEffects = useComposerPresentationInputEffects({
        ref: composerRef,
    });
    const participantComposerReferenceHostRef = React.useRef<ComposerReferenceSearchHost | null>(null);
    const participantComposerReferenceHost = React.useMemo<ComposerReferenceSearchHost | null>(() => {
        const projection = participantDaemonProjection.inputs?.pluginProjectionV2 ?? null;
        const machineId = participantMachineTarget?.machineId ?? null;
        if (
            participantDaemonProjection.phase !== 'ready'
            || machineId === null
            || projection === null
        ) {
            return null;
        }

        let host: ComposerReferenceSearchHost;
        host = {
            machineId,
            serverId: participantServerId,
            projection,
            pluginUiProjection: participantDaemonProjection.inputs!.pluginUiProjection,
            isCurrent: () => (
                participantComposerReferenceHostRef.current === host
                && isParticipantComposerCurrent()
                && composerInputFocusedRef.current
            ),
        };
        return host;
    }, [
        isParticipantComposerCurrent,
        participantDaemonProjection.inputs?.pluginProjectionV2,
        participantDaemonProjection.inputs?.pluginUiProjection,
        participantDaemonProjection.phase,
        participantMachineTarget?.machineId,
        participantServerId,
    ]);
    participantComposerReferenceHostRef.current = participantComposerReferenceHost;
    const participantComposerDropHost = React.useMemo<ComposerReferenceSearchHost | null>(() => (
        participantComposerReferenceHost ? {
            ...participantComposerReferenceHost,
            isCurrent: () => participantComposerReferenceHostRef.current === participantComposerReferenceHost
                && isParticipantComposerCurrent() && layoutPresentedRef.current,
        } : null
    ), [isParticipantComposerCurrent, layoutPresented, participantComposerReferenceHost]);
    const participantComposerPresentation = useComposerScopePluginPresentation({
        composer: composerRef,
        physicalTarget: props.sessionId === null ? { kind: 'app' } : { kind: 'session', sessionId: props.sessionId },
        resourceContext: props.sessionId === null ? { kind: 'global' } : { kind: 'session', sessionId: props.sessionId },
        machineId: participantMachineTarget?.machineId ?? null,
        serverId: participantServerId,
        projectionPhase: participantDaemonProjection.phase,
        projectionInputs: participantDaemonProjection.inputs,
        accountLifetime: composerAccountLifetime,
        isScopeCurrent: isParticipantComposerCurrent,
        attachmentsEnabled: sessionAttachmentsAllowed,
        includeSessionActions: props.sessionId !== null,
    });
    // The daemon catalog remains the only availability owner. Persisted
    // drafts contain semantic attachment data only, and this exact current
    // projection determines whether they are sendable.
    const participantComposerAttachmentEntriesById = participantComposerPresentation.attachmentEntriesById;
    const attachmentsUploadConfig = useAttachmentsUploadConfig();
    const attachmentsUploadsFeatureEnabled = useFeatureEnabled('attachments.uploads', { scopeKind: 'spawn', serverId: participantServerId });
    const attachmentsUploadsTransferAvailable = useSessionFileUploadAvailability(props.sessionId ?? '', participantServerId, 'attachment');
    const attachmentsUploadsShown = sessionAttachmentsAllowed && attachmentsUploadsFeatureEnabled
        && composerAccountLifetime !== null;
    const attachmentsUploadsEnabled = attachmentsUploadsShown && attachmentsUploadsTransferAvailable;
    const transferDraftScope = React.useMemo<SessionAttachmentDraftScope | null>(() => {
        const serverId = participantServerId?.trim();
        const occurrenceId = props.draftOccurrenceId?.trim()
            || initialLocalId
            || (props.recipient?.kind === 'execution_run' ? props.recipient.runId : draftIdentity.pendingLocalId);
        if (!serverId || !participantAccountId || !occurrenceId || props.sessionId === null) return null;
        return { serverId, accountId: participantAccountId, sessionId: props.sessionId, occurrenceId };
    }, [draftIdentity, initialLocalId, participantAccountId, participantServerId, props.draftOccurrenceId, props.recipient, props.sessionId]);
    // A text-only destination still shows and lets the person remove files staged for this draft.
    const retainTransferDrafts = attachmentsUploadsEnabled || !attachmentsAllowed;
    const initialTransferDrafts = React.useMemo(
        () => retainTransferDrafts && transferDraftScope ? readSessionAttachmentDrafts(transferDraftScope) : [],
        [retainTransferDrafts, transferDraftScope],
    );
    const document = readParticipantDocument();
    const transferDraftManager = useAttachmentDraftManager({
        references: document.mentions,
        pictureEditAddress: () => composerAccountLifetime?.isCurrent()
            ? { scope: composerAccountLifetime.scope, ref: composerRef } : null,
        enabled: attachmentsUploadsEnabled,
        maxFileBytes: attachmentsUploadConfig.maxFileBytes,
        initialDrafts: initialTransferDrafts,
        memoryKey: retainTransferDrafts && transferDraftScope ? sessionAttachmentDraftKey(transferDraftScope) : null,
        ...(props.sessionId && composerAccountLifetime ? { eagerUpload: { sessionId: props.sessionId,
            sessionTarget: { ...composerAccountLifetime.scope, sessionId: props.sessionId }, config: attachmentsUploadConfig } } : {}),
        onPickedDrafts: (drafts) => {
            if (!composerAccountLifetime?.isCurrent()) return;
            return insertComposerAttachmentReferences({ ref: composerRef,
                scope: composerAccountLifetime.scope, items: drafts.map(draft => ({ draft })) }).status === 'applied';
        },
        onRemoveDraft: (attachmentId) => {
            if (!composerAccountLifetime?.isCurrent()) return;
            removeMountedComposerAttachmentReferences({ ref: composerRef,
                scope: composerAccountLifetime.scope, attachmentId });
        },
    });
    const [isUploadingAttachments, setIsUploadingAttachments] = React.useState(false);
    const activeTransferDraftScopeRef = React.useRef(transferDraftScope);

    React.useEffect(() => {
        const previousScope = activeTransferDraftScopeRef.current;
        if (previousScope === transferDraftScope) return;
        activeTransferDraftScopeRef.current = transferDraftScope;
        // The same person's same unsent staging can be handed a new draft occurrence
        // when its launcher starts another attempt. Only an Account, Home or Session
        // change replaces the owner of these local sources, so the mounted
        // drafts move with the composer instead of being dropped for an empty one.
        if (
            retainTransferDrafts
            && previousScope
            && transferDraftScope
            && previousScope.serverId === transferDraftScope.serverId
            && previousScope.accountId === transferDraftScope.accountId
            && previousScope.sessionId === transferDraftScope.sessionId
        ) {
            fireAndForget(moveAttachmentDraftsForKey(sessionAttachmentDraftKey(previousScope), sessionAttachmentDraftKey(transferDraftScope)), {
                onError: () => Modal.alert(t('common.error'), t('attachments.alerts.recoveryFailedBody')),
            });
        }
    }, [
        retainTransferDrafts,
        transferDraftScope,
    ]);

    React.useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        const retirement = composerAccountLifetime?.onRetire(() => {
            composerInputEffects.retire();
        });
        return () => retirement?.dispose();
    }, [composerAccountLifetime, composerInputEffects.retire]);

    const onComposerFocusChange = React.useCallback((focused: boolean) => {
        if (!mountedRef.current || !composerRefsV1Equal(composerRefRef.current, composerRef)) return;
        if (composerInputFocusedRef.current === focused) return;
        composerInputFocusedRef.current = focused;
        notifyComposerPresentationTargetChanged(composerRef);
    }, [composerRef]);

    React.useLayoutEffect(() => {
        if (dockBlocksComposerFocus) composerInputFocusedRef.current = false;
        notifyComposerPresentationTargetChanged(composerRef);
    }, [composerRef, dockBlocksComposerFocus]);

    const onComposerFocusRequestChange = React.useCallback((request: (() => void) | null) => {
        composerFocusRequestRef.current = request;
    }, []);

    const onComposerActionBarLayoutChange = React.useCallback((layout: ComposerSnapshotV1['layout']) => {
        if (!mountedRef.current || !composerRefsV1Equal(composerRefRef.current, composerRef)) return;
        if (composerActionBarLayoutRef.current === layout) return;
        composerActionBarLayoutRef.current = layout;
        notifyComposerPresentationTargetChanged(composerRef);
    }, [composerRef]);

    const updateParticipantComposerDocument = React.useCallback((next: ParticipantComposerDocument, _notify: boolean): number => {
        if (!composerRefsV1Equal(composerRefRef.current, composerRef)) return participantComposerDocumentOwner.read().revision;
        const revision = participantComposerDocumentOwner.replaceDocument({
            text: next.text,
            structuredInputMentions: next.mentions,
            composerAttachments: next.attachments,
        });
        return revision;
    }, [composerRef, participantComposerDocumentOwner]);

    const readParticipantComposerSnapshot = React.useCallback((): ComposerSnapshotV1 => {
        const document = readParticipantDocument();
        const { canSendMessages, disabled, isSendDisabled } = availabilityRef.current;
        const inputLock = composerInputEffects.readComposerInputLock();
        const editable = canSendMessages && !disabled && inputLock?.mode !== 'editAndSubmit';
        const submittable = canSendMessages && !disabled && !isSendDisabled && inputLock === null;
        return {
            revision: participantComposerDocumentOwner.read().revision,
            ref: composerRef,
            text: document.text,
            references: [...composerReferencesFromStructuredMentions({
                text: document.text,
                mentions: document.mentions,
            })],
            attachments: document.attachments.map((attachment) => composerAttachmentDraftToView(attachment, {
                entriesById: participantComposerAttachmentEntriesById,
            })),
            layout: composerActionBarLayoutRef.current,
            capabilities: {
                text: true,
                references: props.sessionId !== null,
                attachments: sessionAttachmentsAllowed,
                submit: true,
            },
            state: {
                focused: composerFocusAvailableRef.current && composerInputFocusedRef.current,
                editable,
                submittable,
                submitting: false,
                running: false,
                ...(inputLock ? { inputLock } : {}),
            },
        };
    }, [composerInputEffects.readComposerInputLock, composerRef, participantComposerAttachmentEntriesById, participantComposerDocumentOwner, readParticipantDocument, props.sessionId, sessionAttachmentsAllowed]);

    const commitParticipantComposerDocument = React.useCallback((input: Readonly<{
        expectedRevision: number;
        mutation: ComposerPresentationDocumentMutation;
    }>): ComposerTransactionResultV1 => {
        if (!composerRefsV1Equal(composerRefRef.current, composerRef)) return { status: 'composerUnavailable' };
        return participantComposerDocumentOwner.apply(input.expectedRevision, input.mutation);
    }, [composerRef, participantComposerDocumentOwner]);

    // The send handler is declared below; a host primary outside the input (a sheet's Start) reaches it here.
    const participantSendRef = React.useRef<((options?: AgentInputSendOptions) => Promise<void>) | null>(null);
    const composerTarget = useStableComposerPresentationTarget(composerRef, {
        submitDraft: async options => {
            await participantSendRef.current?.(options);
            return { ok: true, result: null };
        },
        readPickedAttachments: () => transferDraftManager,
        readScope: () => composerAccountLifetime?.scope ?? null,
        readReferenceWorkspace: () => props.sessionId === null ? null : resolveWorkspaceTargetForSession(participantSessionAddress ?? props.sessionId),
        readRevision: () => participantComposerDocumentOwner.read().revision,
        replace: (text, expectedRevision) => {
            if (participantComposerDocumentOwner.read().revision !== expectedRevision) return participantComposerDocumentOwner.read().revision;
            return updateParticipantComposerDocument({
                ...readParticipantDocument(),
                text,
            }, true);
        },
        readSnapshot: readParticipantComposerSnapshot,
        isPresented: () => composerFocusAvailable,
        commitDocument: commitParticipantComposerDocument,
        createAttachmentInstanceId: randomUUID,
        openAttachmentPicker: () => {
            if (!attachmentsUploadsEnabled || isUploadingAttachments || !transferDraftManager.filePickerRef.current) return false;
            openAttachmentFilePickerFiles(transferDraftManager.filePickerRef.current);
            return true;
        },
        setComposerDecorations: composerInputEffects.setComposerDecorations,
        acquireComposerInputLock: composerInputEffects.acquireComposerInputLock,
        isCurrent: () => (
            mountedRef.current
            && composerRefsV1Equal(composerRefRef.current, composerRef)
            && (composerAccountLifetime === null || composerAccountLifetime.isCurrent())
        ),
        focusComposer: () => {
            if (
                !composerFocusAvailable
                || !mountedRef.current
                || !composerRefsV1Equal(composerRefRef.current, composerRef)
                || (composerAccountLifetime !== null && !composerAccountLifetime.isCurrent())
            ) {
                return false;
            }
            const focus = composerFocusRequestRef.current;
            if (!focus) return false;
            focus();
            return true;
        },
    } satisfies ComposerPresentationTarget);

    React.useEffect(() => registerComposerPresentationTarget(composerRef, composerTarget), [composerRef, composerTarget]);

    React.useEffect(() => {
        props.onComposerRefAvailable?.(composerRef);
        return () => props.onComposerRefAvailable?.(null);
    }, [composerRef, props.onComposerRefAvailable]);

    React.useEffect(() => {
        notifyComposerPresentationTargetChanged(composerRef);
    }, [composerRef, participantComposerAttachmentEntriesById, props.canSendMessages, props.disabled, props.isSendDisabled, sessionAttachmentsAllowed]);

    const removeComposerAttachment = React.useCallback((instanceId: string) => {
        const snapshot = readComposerPresentationSnapshot(composerRef);
        if (!snapshot) return;
        applyComposerPresentationTransaction({
            ref: composerRef,
            transaction: {
                expectedRevision: snapshot.revision,
                operations: [{ kind: 'attachment.remove', instanceId }],
            },
        });
    }, [composerRef]);

    const composerAttachmentViews = React.useMemo(() => document.attachments.map((attachment) => (
        composerAttachmentDraftToView(attachment, {
            entriesById: participantComposerAttachmentEntriesById,
        })
    )), [document.attachments, participantComposerAttachmentEntriesById]);
    const composerAttachmentRowItems = React.useMemo(() => projectComposerAttachmentRowItems({
        attachments: composerAttachmentViews,
        // Mirrors this scope's `ComposerSnapshotV1.state.editable`: removal is
        // a Composer mutation, so a view-only participant or an `editAndSubmit`
        // lock keeps preview/picker access without an enabled remove control
        // the transaction owner would refuse.
        ...(props.canSendMessages && !props.disabled && composerInputEffects.composerInputLock?.mode !== 'editAndSubmit'
            ? { onRemove: removeComposerAttachment }
            : {}),
        entriesById: participantComposerAttachmentEntriesById ?? undefined,
        renderSurface: participantComposerPresentation.renderAttachmentSurface,
        resolveInteraction: participantComposerPresentation.resolveAttachmentInteraction,
    }), [
        composerAttachmentViews,
        composerInputEffects.composerInputLock,
        participantComposerAttachmentEntriesById,
        participantComposerPresentation.renderAttachmentSurface,
        participantComposerPresentation.resolveAttachmentInteraction,
        props.canSendMessages,
        props.disabled,
        removeComposerAttachment,
    ]);

    const handleParticipantSend = React.useCallback(async (sendOptions?: AgentInputSendOptions, fromSendControl = false) => {
        if (!props.canSendMessages) {
            Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
            return;
        }
        if (props.disabled || props.isSendDisabled) return;

        const preserveDraft = sendOptions?.preserveDraft === true;
        const currentDocument = readParticipantDocument();
        const typedText = sendOptions?.inputTextOverride ?? currentDocument.text;
        const hasTransferAttachments = selectComposerAttachmentDrafts(transferDraftManager.getDraftsSnapshot(), currentDocument.mentions).length > 0;
        const liveComposerText = props.emptyInputText && !preserveDraft && !typedText.trim()
            && currentDocument.attachments.length === 0 && !hasTransferAttachments
            ? props.emptyInputText : typedText;
        if (!preserveDraft && liveComposerText !== currentDocument.text) {
            updateParticipantComposerDocument({
                ...currentDocument,
                text: liveComposerText,
            }, true);
        }

        if (fromSendControl && runRecipientId !== undefined) {
            const { type } = parseSpecialCommand(typedText);
            if (type !== null && typedText === `/${type}`) {
                setCommandRefusal({ runId: runRecipientId, draftRevision: participantComposerDocumentOwner.read().revision, command: type });
                return;
            }
        }

        if (refuseUnreachableRecipient()) return;

        const currentSnapshot = readParticipantComposerSnapshot();
        const snapshot = preserveDraft ? {
            ...currentSnapshot,
            text: liveComposerText,
            references: [],
            attachments: (sendOptions?.composerAttachmentsOverride ?? []).map(attachment => (
                composerAttachmentDraftToView(attachment, { entriesById: participantComposerAttachmentEntriesById })
            )),
        } : currentSnapshot;
        if (props.recipient && props.recipient.kind !== 'execution_run'
            && (snapshot.attachments.length > 0 || !preserveDraft && hasTransferAttachments
                || hasUnsupportedParticipantTeamMessageContentV1(sendOptions?.structuredInputMetaOverrides))) {
            Modal.alert(t('common.error'), t('session.participants.unsupportedAttachmentsOrReviewComments'));
            return;
        }
        const submittedCurrentness = preserveDraft ? null : participantComposerDocumentOwner.captureCurrentness();
        const runDraft = submittedCurrentness && runDraftAddress?.kind === 'run' && composerAccountLifetime
            ? { scope: composerAccountLifetime.scope, address: runDraftAddress }
            : null;
        const firstInput = runDraft && readSessionDraftLaunchCapture(runDraft);
        const firstInputRetry = firstInput && runDraft
            && areSessionDraftCurrentnessCapturesEqual(firstInput.currentness, captureSessionDraftCurrentness(runDraft))
            ? firstInput : null;
        const releaseAttachmentDrafts = preserveDraft ? undefined : transferDraftManager.retainDraftsForSubmit();
        // A detached Run has no Session upload drafts. Hold its captured text before yielding to another send.
        const submittedTransferDrafts = preserveDraft || detachedRunComposer ? [] : await transferDraftManager.prepareDraftsForSubmit(snapshot.references).catch(error => {
            releaseAttachmentDrafts?.();
            throw error;
        });
        if (!attachmentsAllowed && (snapshot.attachments.length > 0 || submittedTransferDrafts.length > 0)) {
            releaseAttachmentDrafts?.();
            Modal.alert(t('common.error'), t('session.participants.unsupportedAttachmentsOrReviewComments'));
            return;
        }
        const submittedTransferDraftIds = new Set(submittedTransferDrafts.map((draft) => draft.id));
        // A separate expression is its own send occurrence.
        const pendingLocalId = draftIdentity.pendingLocalId === firstInput?.userAttemptId
            ? firstInputRetry?.userAttemptId : draftIdentity.pendingLocalId;
        const submissionLocalId = (preserveDraft ? null : firstInputRetry?.userAttemptId ?? pendingLocalId) ?? randomUUID();
        if (!preserveDraft) draftIdentity.pendingLocalId = submissionLocalId;
        const releaseDraftIdentity = () => {
            if (draftIdentity.pendingLocalId === submissionLocalId) draftIdentity.pendingLocalId = null;
        };
        const sentMessage: SentMessageAddress | null = props.sessionId !== null && composerAccountLifetime ? {
            lifetime: composerAccountLifetime, sessionId: props.sessionId, localId: submissionLocalId,
            ...(props.recipient?.kind === 'execution_run' ? { recipient: { kind: 'execution_run', runId: props.recipient.runId } } : {}),
        } : null;
        let priorRunReply: Promise<void> | undefined;
        let finishRunReply: (() => void) | undefined;
        let submissionFailure: Readonly<{ errorCode?: string }> | null = null;
        fireAndForget(submitComposerSnapshot({
            snapshot,
            attachmentDraftIds: submittedTransferDrafts.map(draft => draft.id),
            signal: participantComposerPresentation.scopeSignal,
            additionalSendableContent: submittedTransferDrafts.length > 0,
            route: {
                ...(composerRef.kind === 'newSession'
                    ? { kind: 'newSession' as const, ref: composerRef }
                    : { kind: 'participantMessage' as const, ref: composerRef }),
                readCurrentExecutionTarget: () => (
                    participantComposerPresentation.scopeSignal.aborted
                        ? null
                        : {
                            serverId: participantServerId,
                            machineId: participantMachineTarget?.machineId,
                        }
                ),
                admit: async (submittedSnapshot, handoff) => {
                    const onOutboundHandoff = () => {
                        if (!preserveDraft) {
                            releaseDraftIdentity();
                            if (runDraft && firstInputRetry) {
                                clearSessionDraftLaunchCurrentness({ ...runDraft, userAttemptId: firstInputRetry.userAttemptId });
                            }
                            if (!detachedRunComposer && props.executionRunRequestedAction) {
                                props.onExecutionRunRequestedActionSent?.(props.executionRunRequestedAction);
                            }
                        }
                        handoff.accept();
                        finishRunReply?.();
                        transferDraftManager.removeSubmittedDrafts(submittedTransferDrafts);
                        return readParticipantDocument();
                    };
                    const text = submittedSnapshot.text.trim();
                    const hasComposerAttachments = submittedSnapshot.attachments.length > 0;
                    const snapshotStructuredInputMetaOverrides = buildStructuredInputMetaOverrides({
                        mentions: composerStructuredMentionsFromReferences({
                            references: submittedSnapshot.references,
                            existing: [],
                        }),
                        text: submittedSnapshot.text,
                        ...(hasComposerAttachments
                            ? { composerAttachments: submittedSnapshot.attachments.map(composerAttachmentViewToDraft) }
                            : {}),
                    });
                    const structuredInputMetaOverrides = mergeMessageMetaOverrides(
                        submittedSnapshot.references.length === 0
                            ? sendOptions?.structuredInputMetaOverrides
                            : undefined,
                        Object.keys(snapshotStructuredInputMetaOverrides).length > 0
                            ? snapshotStructuredInputMetaOverrides
                            : undefined,
                    );

                    let uploadedAttachments: readonly IssuedUploadedAttachment[] | undefined;
                    const mergeBrowserContextMeta = (metaOverrides?: Record<string, unknown>): Record<string, unknown> | undefined | null => {
                        const result = mergeBrowserContextMessageMetaOverrides({
                            // Detached text-only Runs do not inherit a parent Session's browser attachments.
                            state: props.sessionId === null ? null : props.browserContextState ?? null,
                            uploadedAttachments,
                            metaOverrides,
                        });
                        if (result.ok) {
                            return result.metaOverrides;
                        }
                        Modal.alert(t('common.error'), t('browserContext.composer.contextUnavailable'));
                        return null;
                    };

                    try {
                        if (priorRunReply) {
                            await priorRunReply;
                            if (participantComposerPresentation.scopeSignal.aborted || composerAccountLifetime?.isCurrent() === false) {
                                return { status: 'rejected' };
                            }
                        }
                        // Marked pictures send their numbered comments after the person's words (one projection owner).
                        const outboundText = submittedTransferDrafts.length > 0 ? appendPictureStepNotes(text, submittedTransferDrafts) : text;
                        let transferMetaOverrides: Record<string, unknown> | undefined;
                        if (submittedTransferDrafts.length > 0) {
                            if (!composerAccountLifetime || props.sessionId === null) {
                                throw new Error(t('common.unavailable'));
                            }
                            setIsUploadingAttachments(true);
                            const sendUpload = transferDraftManager.beginSendUpload(participantComposerPresentation.scopeSignal);
                            const { uploaded } = await uploadAttachmentDraftsToSession({
                                sessionId: props.sessionId,
                                signal: sendUpload.signal,
                                sessionTarget: {
                                    serverId: composerAccountLifetime.scope.serverId,
                                    accountId: composerAccountLifetime.scope.accountId,
                                    sessionId: props.sessionId,
                                },
                                drafts: submittedTransferDrafts,
                                config: attachmentsUploadConfig,
                                applyDraftPatch: transferDraftManager.applyDraftPatch,
                                messageLocalId: submissionLocalId,
                            }).finally(sendUpload.finish);
                            uploadedAttachments = uploaded;
                            transferMetaOverrides = buildSessionAttachmentIngressMeta(uploaded);
                        }
                        // Every Session-bound participant destination — including an Execution
                        // Run — is an ordinary target of canonical Session input admission. The
                        // Run carries the same text, structured references, composer attachments
                        // and browser/source context as the main Session; only the recipient
                        // differs. The previous direct `sessionExecutionRunSend` branch was a
                        // second admission system that had to reject attachments and browser
                        // context because it had no metadata channel of its own.
                        const routed =
                            props.recipient
                                ? resolveParticipantRoutedSend({
                                    text: outboundText,
                                    recipient: props.recipient,
                                    ...(props.recipient.kind === 'execution_run'
                                        ? {
                                            requestedAction: props.executionRunRequestedAction
                                                ?? DEFAULT_PENDING_REQUESTED_ACTION_V1,
                                        }
                                        : {}),
                                })
                                : null;

                        if (routed) {
                            const metaOverrides = mergeBrowserContextMeta(mergeMessageMetaOverrides(
                                mergeMessageMetaOverrides(routed.metaOverrides, structuredInputMetaOverrides),
                                transferMetaOverrides,
                            ));
                            if (metaOverrides === null) return { status: 'rejected' };
                            const submission = {
                                text: routed.text,
                                localId: submissionLocalId,
                                ...(routed.displayText
                                    ? { displayText: routed.displayText }
                                    : text.length > 0 && routed.text !== text
                                        ? { displayText: text }
                                        : {}),
                                ...(metaOverrides ? { metaOverrides } : {}),
                                recipient: routed.recipient,
                                ...(routed.requestedAction ? { requestedAction: routed.requestedAction } : {}),
                                draft: {
                                    text: submittedSnapshot.text,
                                    mentions: composerStructuredMentionsFromReferences({
                                        references: submittedSnapshot.references,
                                        existing: [],
                                    }),
                                    attachments: submittedSnapshot.attachments.map(composerAttachmentViewToDraft),
                                },
                                readCurrentDraft: readParticipantDocument,
                                onOutboundHandoff,
                            } satisfies ParticipantComposerPreparedSubmission;
                            if (props.submitPreparedMessage) {
                                await props.submitPreparedMessage(submission);
                            } else if (props.sessionId !== null) await sync.submitMessage(props.sessionId, submission.text, submission.displayText, metaOverrides, {
                                ...(participantServerId ? { serverId: participantServerId } : {}),
                                recipient: routed.recipient,
                                ...(routed.requestedAction ? { requestedAction: routed.requestedAction } : {}),
                                localId: submissionLocalId,
                                callerSurface: 'participant_composer',
                                onOutboundHandoff: submission.onOutboundHandoff,
                            });
                            else throw new Error(t('common.unavailable'));
                            return { status: 'accepted' };
                        }

                        const metaOverrides = mergeBrowserContextMeta(mergeMessageMetaOverrides(
                            structuredInputMetaOverrides,
                            transferMetaOverrides,
                        ));
                        if (metaOverrides === null) return { status: 'rejected' };
                        const submission = {
                            text: outboundText,
                            localId: submissionLocalId,
                            ...(text.length > 0 && outboundText !== text ? { displayText: text } : {}),
                            ...(metaOverrides ? { metaOverrides } : {}),
                            draft: {
                                text: submittedSnapshot.text,
                                mentions: composerStructuredMentionsFromReferences({
                                    references: submittedSnapshot.references,
                                    existing: [],
                                }),
                                attachments: submittedSnapshot.attachments.map(composerAttachmentViewToDraft),
                            },
                            readCurrentDraft: readParticipantDocument,
                            onOutboundHandoff,
                        } satisfies ParticipantComposerPreparedSubmission;
                        if (props.submitPreparedMessage) {
                            await props.submitPreparedMessage(submission);
                        } else if (props.sessionId !== null) await sync.submitMessage(
                            props.sessionId,
                            outboundText,
                            text.length > 0 && outboundText !== text ? text : undefined,
                            metaOverrides,
                            {
                                ...(participantServerId ? { serverId: participantServerId } : {}),
                                localId: submissionLocalId,
                                callerSurface: 'participant_composer',
                                onOutboundHandoff: submission.onOutboundHandoff,
                            },
                        );
                        else throw new Error(t('common.unavailable'));
                        return { status: 'accepted' };
                    } catch (error) {
                        submissionFailure = { errorCode: readComposerSubmissionErrorCode(error) };
                        if (error instanceof ParticipantComposerSubmissionHeld || error instanceof AttachmentUploadCancelled) return { status: 'rejected' };
                        if (uploadedAttachments && composerAccountLifetime?.isCurrent() && !participantComposerPresentation.scopeSignal.aborted) {
                            const recover = recoverRejectedAttachmentDrafts(error, submittedTransferDrafts, uploadedAttachments);
                            if (recover) {
                                const current = transferDraftManager.getDraftsSnapshot();
                                const recovered = recover(current);
                                if (recovered !== current) transferDraftManager.replaceDrafts(recovered);
                            }
                        }
                        const failureLabelKey = getSessionInputFailureLabelKey(error);
                        Modal.alert(
                            t('common.error'),
                            failureLabelKey
                                ? t(failureLabelKey)
                                : resolveActionExecutionErrorMessage(error, error instanceof Error ? error.message : t('errors.failedToSendMessage')),
                        );
                        return { status: 'rejected' };
                    } finally {
                        setIsUploadingAttachments(false);
                    }
                },
            },
            // A launcher's box stays with it until the new Run takes over what is left in it.
            ...(submittedCurrentness && !props.launcherDraftKey ? { submitted: {
                hold: () => {
                    // The submitted message keeps its id while the box takes a new draft.
                    releaseDraftIdentity();
                    const held = participantComposerDocumentOwner.holdSubmitted(submittedCurrentness, submissionLocalId);
                    if (held && runDraft) {
                        // A second reply leaves the box immediately, then waits for the previous reply's Home handoff.
                        const previous = lastHeldRunReply.current;
                        priorRunReply = previous?.owner === participantComposerDocumentOwner ? previous.settled : undefined;
                        const settled = new Promise<void>(resolve => { finishRunReply = resolve; });
                        const reply = {
                            owner: participantComposerDocumentOwner,
                            settled: priorRunReply ? priorRunReply.then(() => settled) : settled,
                        };
                        lastHeldRunReply.current = reply;
                        void reply.settled.then(() => {
                            if (lastHeldRunReply.current === reply) lastHeldRunReply.current = null;
                        });
                    }
                    if (detachedRunComposer && props.executionRunRequestedAction) {
                        props.onExecutionRunRequestedActionSent?.(props.executionRunRequestedAction);
                    }
                    if (sentMessage && snapshot.text.trim()) showSentMessage(sentMessage, { text: snapshot.text.trim() });
                },
                restore: () => {
                    const restore = () => {
                        const current = readParticipantDocument();
                        const restored = participantComposerDocumentOwner.restoreSubmitted(submittedCurrentness);
                        // Only the original input can retry under this id. A merged draft is a new send.
                        if (restored && draftIdentity.pendingLocalId === null
                            && !current.text.trim() && current.attachments.length === 0
                            && selectComposerAttachmentDrafts(transferDraftManager.getDraftsSnapshot(), current.mentions)
                                .every(draft => submittedTransferDraftIds.has(draft.id))) {
                            draftIdentity.pendingLocalId = submissionLocalId;
                            if (detachedRunComposer && props.executionRunRequestedAction) {
                                props.onExecutionRunRequestedActionRestored?.(props.executionRunRequestedAction);
                            }
                        }
                    };
                    if (!sentMessage) restore();
                    else returnUnarrivedSend({ message: sentMessage, started: submissionFailure !== null, errorCode: submissionFailure?.errorCode,
                        clear: () => { participantComposerDocumentOwner.clearAccepted(submittedCurrentness); }, restore });
                },
            } } : {}),
            clearAcceptedSnapshot: () => {
                if (sentMessage) settleSentMessageRow(sentMessage, true);
                return submittedCurrentness !== null && participantComposerDocumentOwner.clearAccepted(submittedCurrentness).changed;
            },
        }).then((result) => {
            if (
                result.status === 'blocked'
                && (result.reason === 'attachmentUnavailable' || result.reason === 'mediaContentUnavailable')
            ) {
                presentComposerSubmissionBlockedAlert(result);
            }
        }).finally(() => {
            finishRunReply?.();
            releaseAttachmentDrafts?.();
        }), { tag: 'SessionParticipantComposer.sendMessage' });
    }, [
        props.browserContextState,
        props.canSendMessages,
        props.disabled,
        props.emptyInputText,
        props.isSendDisabled,
        props.launcherDraftKey,
        props.executionRunRequestedAction,
        props.onExecutionRunRequestedActionSent,
        props.onExecutionRunRequestedActionRestored,
        props.recipient,
        props.sessionId,
        props.submitPreparedMessage,
        attachmentsAllowed,
        attachmentsUploadConfig,
        composerAccountLifetime,
        draftIdentity,
        detachedRunComposer,
        participantComposerAttachmentEntriesById,
        participantMachineTarget?.machineId,
        participantServerId,
        participantComposerDocumentOwner,
        participantComposerPresentation.scopeSignal,
        readParticipantComposerSnapshot,
        runDraftAddress,
        runRecipientId,
        refuseUnreachableRecipient,
        transferDraftManager.applyDraftPatch,
        transferDraftManager.getDraftsSnapshot,
        transferDraftManager.prepareDraftsForSubmit,
        transferDraftManager.removeSubmittedDrafts,
        transferDraftManager.replaceDrafts,
        updateParticipantComposerDocument,
    ]);
    participantSendRef.current = handleParticipantSend;
    const handleSendControl = React.useCallback((options?: AgentInputSendOptions) => (
        handleParticipantSend(options, true)
    ), [handleParticipantSend]);

    const transferAttachmentChip = React.useMemo(() => attachmentsUploadsShown
        ? createAttachmentActionChip({
            onPickFile: () => openAttachmentFilePickerFiles(transferDraftManager.filePickerRef.current),
            onPickImage: () => openAttachmentFilePickerImages(transferDraftManager.filePickerRef.current),
            onTakePhoto: () => takeAttachmentPhoto(transferDraftManager.filePickerRef.current),
            disabled: isUploadingAttachments || !attachmentsUploadsTransferAvailable,
            disabledReason: !attachmentsUploadsTransferAvailable ? t('files.transfers.uploadUnavailable') : undefined,
        })
        : null, [attachmentsUploadsShown, attachmentsUploadsTransferAvailable, isUploadingAttachments, transferDraftManager.filePickerRef]);
    const extraActionChips = React.useMemo(() => [
        ...(props.extraActionChips ?? []),
        ...(transferAttachmentChip ? [transferAttachmentChip] : []),
        ...participantComposerPresentation.extraActionChips,
    ], [participantComposerPresentation.extraActionChips, props.extraActionChips, transferAttachmentChip]);
    const uploadWaitingBadge = React.useMemo(() => isUploadingAttachments
        ? buildAttachmentUploadWaitingBadge(transferDraftManager.drafts, t('common.machine')) : null, [isUploadingAttachments, transferDraftManager.drafts]);
    const attachmentRowItems = React.useMemo<readonly AgentInputAttachmentsRowItem[]>(() => (
        projectAgentInputAttachmentRowItems({
            items: composerAttachmentRowItems,
            transferAttachments: retainTransferDrafts ? transferDraftManager.agentInputAttachments : undefined,
        })
    ), [retainTransferDrafts, composerAttachmentRowItems, transferDraftManager.agentInputAttachments]);

    if (props.inputHidden) return null;
    const initialSendFailure = initialLocalId !== null && draftIdentity.pendingLocalId === initialLocalId
        && (document.text.trim() || document.attachments.length > 0) ? props.initialSendFailure : undefined;
    const sendFailure = commandRefusal && commandRefusal.runId === runRecipientId
        && commandRefusal.draftRevision === participantComposerDocumentOwner.read().revision
        ? t('runs.send.commandUnavailable', { command: `/${commandRefusal.command}` })
        : initialSendFailure;
    return (
        <PluginContextualResourceStoreProvider>
            {participantComposerPresentation.beforeComposer}
            {submittedCount > 0 ? Array.from(participantComposerDocumentOwner.readSubmitted?.().values() ?? [], ({ localId, document: submitted }) => (
                <View key={localId} style={userMessageBubbleAlignerStyle}>
                    <UserMessageBubble externalLabel={t('session.pendingMessages.title')}>
                        <MarkdownView markdown={submitted.text} profile="user" />
                    </UserMessageBubble>
                </View>
            )) : null}
            {sendFailure !== undefined ? (
                <SurfaceStateCard testID="execution-run-first-send-error" kind="error" size="line"
                    title={t('common.error')} accessibilitySemantics="alert"
                    reason={typeof sendFailure === 'string' ? sendFailure
                        : resolveActionExecutionErrorMessage(sendFailure, t('errors.failedToSendMessage'))}
                    diagnosticCode={typeof sendFailure === 'string' ? undefined : sendFailure.errorCode} />
            ) : null}
            {unreachableRecipientNotice ? <ComposerAuxiliaryFrame>{unreachableRecipientNotice}</ComposerAuxiliaryFrame> : null}
            <ParticipantAgentInput
                runPrompts={props.runPrompts}
                statusRegions={participantComposerPresentation.statusRegions}
                composerRef={composerRef}
                composerReferenceHost={props.sessionId === null ? null : participantComposerDropHost}
                composerFileScope={props.sessionId === null ? undefined : resolveWorkspaceTargetForSession(participantSessionAddress ?? props.sessionId)}
                placeholder={props.canSendMessages ? props.placeholder ?? t('session.inputPlaceholder') : t('session.sharing.viewOnlyMode')}
                {...(props.engine ? {
                    agentType: props.engine.agentType,
                    agentLabel: props.engine.label,
                    engineLabel: props.engine.modelLabel ?? props.engine.label,
                    agentPickerTitle: props.engine.title,
                    agentPickerOptions: props.engine.options,
                    agentPickerSelectedOptionId: props.engine.selectedOptionId,
                    onAgentPickerSelect: props.engine.onSelect,
                } : props.fixedEngine ? {
                    engineControls: 'none' as const,
                    engineLabel: props.fixedEngine.label,
                    engineAgentId: props.fixedEngine.agentId,
                } : {})}
                value={document.text}
                onComposerFocusChange={onComposerFocusChange}
                onComposerFocusRequestChange={onComposerFocusRequestChange}
                onComposerActionBarLayoutChange={onComposerActionBarLayoutChange}
                composerDecorations={composerInputEffects.composerDecorations}
                composerInputLock={composerInputEffects.composerInputLock}
                onChangeText={(text) => {
                    updateParticipantComposerDocument({
                        ...readParticipantDocument(),
                        text,
                    }, true);
                }}
                structuredInputMentions={document.mentions}
                onStructuredInputMentionsChange={(mentions) => {
                    updateParticipantComposerDocument({
                        ...readParticipantDocument(),
                        mentions,
                    }, true);
                }}
                sessionId={props.sessionId ?? undefined}
                sessionAddress={participantSessionAddress}
                onSend={handleSendControl}
                submitAccessibilityLabel={props.submitAccessibilityLabel}
                submitLabel={props.submitLabel}
                autocompleteKinds={props.sessionId === null ? [] : autocompleteKinds}
                autocompleteSuggestions={(query, signal) => props.sessionId === null ? Promise.resolve([]) : resolveSessionComposerSuggestions(participantSessionAddress ?? props.sessionId, query, {
                    kinds: autocompleteKinds,
                    accountLifetime: composerAccountLifetime,
                    signal,
                    composerReferenceHost: participantComposerReferenceHost,
                })}
                isSendDisabled={!props.canSendMessages || props.disabled || props.isSendDisabled || composerInputEffects.composerInputLock !== null}
                disabled={!props.canSendMessages || props.disabled || composerInputEffects.composerInputLock?.mode === 'editAndSubmit'}
                extraActionChips={extraActionChips}
                statusBadges={uploadWaitingBadge ? [uploadWaitingBadge, ...statusBadges] : statusBadges}
                attachmentRowItems={attachmentRowItems}
                attachmentDraftIds={retainTransferDrafts ? transferDraftManager.attachmentDraftIds : undefined}
                attachmentsLoading={transferDraftManager.draftsLoading}
                onAttachmentsAdded={attachmentsUploadsEnabled ? transferDraftManager.addWebFiles : undefined}
                expressionMediaDelivery={props.expressionAttachmentDelivery === 'draft' ? 'draft' : 'send'}
                expressionAccountLifetime={composerAccountLifetime}
                onExpressionAttachment={expressionAttachmentsAllowed ? (attachment, delivery) => {
                    if (delivery === 'send') {
                        fireAndForget(handleParticipantSend({
                            inputTextOverride: '',
                            preserveDraft: true,
                            composerAttachmentsOverride: [attachment],
                        }), { tag: 'SessionParticipantComposer.sendExpression' });
                        return;
                    }
                    const current = readParticipantDocument();
                    updateParticipantComposerDocument({
                        ...current,
                        attachments: [...current.attachments, attachment],
                    }, true);
                } : undefined}
                hasSendableChanges={Boolean(props.emptyInputText)}
                hasSendableAttachments={
                    composerAttachmentViews.some((attachment) => attachment.availability.status === 'ready')
                    || transferDraftManager.hasSendableAttachments
                }
            />
            {participantComposerPresentation.afterComposer}
            {attachmentsUploadsEnabled ? (
                <AttachmentFilePicker
                    ref={transferDraftManager.filePickerRef}
                    onAttachmentsPicked={transferDraftManager.addPickedAttachments}
                    multiple
                />
            ) : null}
        </PluginContextualResourceStoreProvider>
    );
}
