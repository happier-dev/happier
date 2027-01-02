import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { View } from 'react-native';
import { resolveHref } from 'expo-router/build/link/href';
import type { ApprovalRequest, ApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { useTargetActionApprovalPresentation } from '@/components/approvals/useTargetActionApprovalPresentation';
import { describeApprovalRequestFields, readDatabaseChangeApprovalTarget, resolveApprovalRequestApproveAdmission } from '@/components/approvals/approvalFieldValues';
import { StyleSheet } from 'react-native-unistyles';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import { HAPPIER_APPROVAL_PROMPT_MARK_COLUMN, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { readConfidentialFillSettlement, resolveConfidentialFillOutcome, resolveConfidentialSubmitOutcome } from '@/components/approvals/confidentialSecretApprovalModel';
import { t } from '@/text';
import { Modal } from '@/modal';
import { buildPermissionToolCallRoute, canOpenPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import { ApprovalDecisionFooter } from './ApprovalDecisionFooter';
import { ApprovalAutomaticChecks, readApprovalAutomaticChecksCarryRefusal, readApprovalAutomaticChecksForRequest, useApprovalAutomaticChecksControls } from '@/components/approvals/ApprovalAutomaticChecks';
import { readApprovalQuestionKey } from '@/components/approvals/approvalAutomaticChecksDecision';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PetImportConfirmationCard } from '@/components/approvals/PetImportConfirmationCard';
import { ApprovalPromptChrome } from './ApprovalPromptChrome';
import { ChannelMark } from '@/components/sessions/channelAnswers/ChannelMark';
import { useHeldChannelAnswer } from '@/components/sessions/channelAnswers/useHeldChannelAnswer';
import { ApprovalOpenButton } from './ApprovalOpenButton';
import { BrowserOpenApprovalProgress, BrowserSandboxAllowOnCard } from '@/components/approvals/BrowserOpenOperationStatus';
import { ApprovalSessionConsentRow, saveConsentWithAnswer, useApprovalRequestSessionConsentChoice } from '@/components/approvals/ApprovalSessionConsentChoice';
import { useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';
import { readApprovalAskingSessionIdV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readBrowserOpenAcceptance } from '@/sync/domains/browser/firstUse/browserFirstUse';
import { alertApprovalFailure, isApprovalReplayRouteUnavailable, useApprovalDecisionHandler, useApprovalHome } from './useApprovalDecisionHandler';
import { readApprovalArtifactTitleInput, resolveApprovalRequestTitle, useApprovalRequestTitle } from '@/components/approvals/approvalRequestTitle';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { isMachineAccessApproval } from '@/components/approvals/machineAccessApproval';
import { useMachineAccessApprovalNames } from '@/components/approvals/useMachineAccessApprovalNames';
import { useSteadyHelperQuestion } from '@/components/approvals/useHelperQuestionApproval';
import { ApprovalPreviewSummary, ApprovalPreviewSummaryRenderScope, ApprovalPreviewText } from '@/components/approvals/ApprovalPreviewCard';
import { WorkflowApprovalReason, type WorkflowApprovalReasonHref } from '@/components/approvals/WorkflowApprovalReason';
import { ServiceOutputDisclosure } from '@/components/sessions/localServices/ServiceOutputDisclosure';
import { presentActionFailureOutcome, presentApprovalFailureOutcome, readApprovalOfflineMachineId, resolveApprovalActionTitle } from './approvalFailureOutcome';
import { useFailedApprovalDismissal } from './failedApprovalDismissal';
import { ActionApprovalFieldsCard, ApprovalTechnicalDetails } from '@/components/approvals/ActionApprovalFieldsCard';
import { demoteStatedValues } from '@/components/approvals/approvalFieldRows';
import { DeploymentRequestFacts, readDeploymentRequest } from '@/components/approvals/DeploymentRequestFacts';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { DiscussionDraftAnswer, useDiscussionDraftApproval } from '@/components/approvals/discussionDraftApproval';
import { DiscussionTaskReturnReview, useDiscussionTaskReturnReview } from '@/components/discussions/DiscussionTaskReturnReview';
import { PromptDocApprovalDiff } from '@/components/approvals/PromptDocApprovalDiff';
import { ArtifactEditProposalReview } from '@/components/artifacts/ArtifactEditProposal';
import { ComputerActionApprovalCard, readComputerActLine } from '@/components/approvals/ComputerActionApprovalCard';
import { ComputerApprovalCapture } from '@/components/approvals/ComputerApprovalCapture';
import {
    ProjectCommandApprovalFacts,
    describeProjectCommandApprovalDecisions,
    readProjectCommandApproval,
    useProjectCommandApprovalTitle,
} from '@/components/approvals/ProjectCommandApprovalFacts';
import { useComputerApprovalChoice, type ComputerApprovalDecisionOptions } from '@/components/approvals/useComputerApprovalChoice';
import { ExperimentProposal } from '@/components/experiments/ExperimentProposal';
import { useExperimentStartApprovalChoice } from '@/components/approvals/useExperimentStartApprovalChoice';
import { useEnvironmentBindingApprovalChoice } from '@/components/approvals/useEnvironmentBindingApprovalChoice';
import { useActionApprovalReview, readApprovalCannotRunReason, readApprovalWithheldHint } from '@/components/approvals/actionApprovalReview';
import { ResourceProposalBody, ResourceProposalModeChip } from '@/components/approvals/resourceProposal/ResourceProposalBody';
import { useResourceProposalApprovalMode } from '@/components/approvals/resourceProposal/useResourceProposalApprovalMode';
import { resolveResourceProposalLabels } from '@/components/approvals/resourceProposal/resourceProposalLabels';
import { useResourceProposalCheck } from '@/components/approvals/resourceProposal/useResourceProposalCheck';
import { CapabilityEnableApproval } from '@/components/sessions/capabilities/CapabilityEnableApproval';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { ToolOutcomeStatus } from '../presentation/ToolOutcomeStatus';
import { formatApprovalStatusLabel, formatApprovedWaitingNote } from '@/components/approvals/approvalStatusLabel';
import {
    describeApprovalAgent,
    isApprovalAgentRequester,
    readApprovalRequesterSurface,
    readApprovalRequestViewerDecision,
    readDirectApprovalRequesterAccountId,
} from '@/components/approvals/approvalRequesterLabels';
import { useApprovalAccountLabel, useApprovalRequesterViewer } from '@/components/approvals/ApprovalRequesterConfirmationSection';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { resolveApprovalVisualTranscriptOccurrence } from '@/components/approvals/approvalVisualTranscriptOccurrence';
import { SessionBoardItemReferenceOccurrence } from '@/components/sessions/transcript/references/SessionBoardActionResultReference';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { SavedSkillResult } from '@/components/tools/renderers/system/SavedSkillResult';
import { readApprovedSavedSkillResult } from '@/components/tools/renderers/system/savedSkillResultModel';
import { useApprovalAutomaticChecksPresentation } from '@/components/approvals/useApprovalAutomaticChecksPresentation';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { presentApprovalResultDelivery, readApprovalResultDelivery } from '@/components/approvals/approvalResultDelivery';
import { useApprovalReview } from '@/components/approvals/useApprovalReview';
import { readApprovalResultDestinationKey, useApprovalResultDestination, useApprovalSessionReading } from '@/components/approvals/useApprovalSessionReading';
import { readApprovalOriginMachineId } from '@/components/approvals/approvalEndpointLabels';
import { ConfidentialEntryNotice, useConfidentialHomeSignIn } from '@/components/approvals/ConfidentialEntryNotice';
import { ApprovalDecisionBar } from '@/components/approvals/ApprovalDecisionBar';
import { useApprovalResultResend } from '@/components/approvals/useApprovalResultResend';
import { readApprovedRequestContinuation } from '@/sync/domains/artifacts/approvalContinuation';
import { isLeftBehindWithoutCall, runsInApprovingApp, useApprovalExecutorComputer } from '@/components/approvals/approvalLeftBehind';
import { useServerScopedMachineName } from '@/sync/domains/state/storage';
import { useApprovalAnswerInFlight } from '@/sync/domains/artifacts/approvalsDecidingHere';
import { PublicLinkApprovalChoiceField, readPublicLinkApprovalWithheldHint, usePublicLinkApprovalChoice } from '@/components/sharing/PublicLinkApprovalChoice';
import { withoutPublicLinkApprovalFacts } from '@/components/sharing/publicLinkApprovalRequest';


type ApprovalPromptCardArtifact = Pick<DecryptedArtifact, 'id' | 'header' | 'sourceServerId'>;
type ApprovalPromptCardProps<TApproval extends ApprovalRequest | TargetActionApprovalRequestV1> = Readonly<{
    artifact: ApprovalPromptCardArtifact;
    approval: TApproval;
    sessionId: string;
    metadata?: Metadata | null;
    location?: PermissionToolCallMessageLocation | null;
    canApprovePermissions?: boolean;
    canApprove?: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    chrome?: 'card' | 'inline';
    /** In the conversation an answer to somebody outside is the letter itself, with its own head, beside the ones already sent. */
    asLetter?: boolean;
    /** A declined request's tool row defers its output here: it stays reachable in Technical details. */
    toolOutput?: string | null;
    /** Whether the transcript row currently demands its visual body (an approved Agent visual reads as that visual). */
    contentDemand?: boolean;
    /**
     * `line`: a settled failure that is not the tray's first reads as its head line alone (what failed, Open, Dismiss);
     * Open keeps its full cause and recovery one press away. Without a place to open it reads in full.
     */
    settledPresentation?: 'full' | 'line' | 'receipt';
    confidentialTray?: Readonly<{
        serverId?: string;
        onSendStarted?: () => void;
        onSendSettled?: () => void;
        onDecisionRecorded?: () => void;
        onDismiss?: () => void;
    }>;
}>;

/**
 * Runtime permission prompts need a live process; artifact decisions use the same access grant without that
 * lifecycle restriction, so a stopped Session never takes the person's answer away. A request only its own
 * requester may decide doesn't use that grant, which is about the owner's requests: they need only work in the Session.
 * What a person asked for themselves is theirs to answer or take back, even where they may only view, as in the Inbox.
 * An Embed's visitor uses the owner's key and still isn't the owner: the Home takes a request's answer from a person only.
 */
function resolveArtifactDecisionAccess(
    props: Pick<ApprovalPromptCardProps<ApprovalRequest>, 'canApprove' | 'canApprovePermissions' | 'disabledReason'>,
    sourceHasActions: boolean,
    interaction: Readonly<{ canSendMessages: boolean; canApproveActions?: boolean; canApprovePermissions: boolean }>,
    requester: Readonly<{ viewerIsRequester: boolean; viewerAskedDirectly: boolean }> = { viewerIsRequester: false, viewerAskedDirectly: false },
): Readonly<{ canApprove: boolean; disabledReason: TranscriptPermissionDisabledReason | undefined }> {
    if (isEmbedWindowContext()) return { canApprove: false, disabledReason: 'readOnly' };
    if (requester.viewerAskedDirectly || requester.viewerIsRequester && interaction.canSendMessages) return { canApprove: sourceHasActions, disabledReason: undefined };
    const presentationAllowsApproval = props.disabledReason === 'inactive'
        ? props.canApprove !== false
        : props.canApprovePermissions ?? props.canApprove ?? true;
    return {
        canApprove: sourceHasActions && presentationAllowsApproval
            && (interaction.canApproveActions ?? interaction.canApprovePermissions),
        disabledReason: props.disabledReason === 'inactive' ? undefined : props.disabledReason,
    };
}

function SessionSecretPromptCard(props: ApprovalPromptCardProps<ApprovalRequest> & Readonly<{
    confidentialTray: NonNullable<ApprovalPromptCardProps<ApprovalRequest>['confidentialTray']>;
}>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const tray = props.confidentialTray;
    const serverId = tray.serverId ?? source.serverId ?? null;
    const signIn = useConfidentialHomeSignIn(serverId);
    const access = resolveArtifactDecisionAccess(props, source.actions !== null, interaction);
    const [dismissedReason, setDismissedReason] = React.useState<string | null>(null);
    const notPermitted = !access.canApprove || access.disabledReason !== undefined;
    usePreferredLanguage();
    const { title } = resolveApprovalRequestTitle(readApprovalArtifactTitleInput({ header: props.artifact.header, title: null },
        { family: 'built_in', request: props.approval }, [props.sessionId]));
    const render = (body: React.ReactNode, footer: React.ReactNode, subtitle?: string,
        decisionContext?: React.ComponentProps<typeof ApprovalPromptChrome>['decisionContext']) => (
        <ApprovalPromptChrome testID="approval-prompt" title={title} subtitle={subtitle} subtitleNumberOfLines={2} icon="lock"
            tone={notPermitted ? 'neutral' : 'attention'} chrome="inline" footer={footer} decisionContext={decisionContext}>{body}</ApprovalPromptChrome>
    );
    const review = useApprovalReview({
        artifactId: props.artifact.id,
        serverId: serverId ?? undefined,
        onDecisionRecorded: tray.onDecisionRecorded,
        confidentialTray: {
            ...tray,
            render,
            blocked: notPermitted ? { cause: 'not_permitted', reason: access.disabledReason }
                : props.disabledReason === 'inactive' ? { cause: 'session_stopped' } : null,
        },
    });
    if (review.kind === 'ready' && review.confidential) return review.confidential;
    // The Home that holds the request can't show it: the same notice names why, and only a Home that can answer is read again.
    if (review.kind === 'error' && review.homeUnavailableReason) {
        const reason = review.homeUnavailableReason;
        if (reason === dismissedReason) return null;
        const action = reason === 'signed_out' ? signIn
            : reason === 'unreachable' && review.retry ? { testID: 'approvals.secret-retry', label: t('common.retry'), onPress: review.retry } : undefined;
        const onDismiss = tray.onDismiss;
        const dismiss = onDismiss ? { testID: 'approvals.secret-dismiss', onPress: () => { setDismissedReason(reason); onDismiss(); } } : undefined;
        return render(<ConfidentialEntryNotice block={{ cause: `home_${reason}` }} presentation="tray" serverId={serverId} machineId={null} />,
            action || dismiss ? <ApprovalDecisionBar layout="inline" size="small" quiet approve={action} dismiss={dismiss} /> : null);
    }
    const message = review.kind === 'loading' ? t('approvals.confidential.loading')
        : review.kind === 'ready' ? t('approvals.confidential.unavailable') : review.message;
    const footer = review.kind === 'error' && review.retry
        ? <ApprovalDecisionBar layout="inline" size="small"
            approve={{ label: t('common.retry'), onPress: review.retry }} /> : null;
    return render(<Text style={styles.previewText}>{message}</Text>, footer);
}

function isTargetActionApproval(
    approval: ApprovalRequest | TargetActionApprovalRequestV1,
): approval is TargetActionApprovalRequestV1 {
    return 'kind' in approval && approval.kind === 'plugin_target_action';
}

function usePromptAutomaticChecksPresentation(
    approval: ApprovalRequest | TargetActionApprovalRequestV1,
    artifactId: string,
    serverId: string | null,
    unavailable: boolean,
) {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const presentation = useApprovalAutomaticChecksPresentation({
        request: isTargetActionApproval(approval) || approval.v === 2 ? approval : null,
        serverId, artifactId, unavailable, scope,
    });
    const viewerDecision = readApprovalRequestViewerDecision(
        readDirectApprovalRequesterAccountId(approval, readApprovalRequesterSurface(approval, !isTargetActionApproval(approval))),
        scope?.accountId,
    );
    return { presentation: { ...presentation, accountLifetime: binding }, viewerDecision };
}

function useRequesterDecisionPresentation(
    approval: ApprovalRequest | TargetActionApprovalRequestV1,
    serverId: string | null,
): Readonly<{ viewerIsRequester: boolean; viewerAskedDirectly: boolean; withheld: boolean; waitingText: string | null }> {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const subject: ApprovalRequesterConfirmationV1 | undefined = isTargetActionApproval(approval)
        ? approval.requesterConfirmation
        : approval.v === 2 ? approval.requesterConfirmation : undefined;
    const requesterMayDecide = useApprovalRequesterViewer(subject, serverId);
    const requester = useApprovalAccountLabel(
        serverId,
        subject?.requesterAccountId,
        'sentence',
    ) ?? resolveUnknownAccountActorName('sentence');
    return {
        viewerIsRequester: Boolean(subject && requesterMayDecide),
        viewerAskedDirectly: !subject && readApprovalRequestViewerDecision(readDirectApprovalRequesterAccountId(
            approval, readApprovalRequesterSurface(approval, !isTargetActionApproval(approval)),
        ), binding?.isCurrent() ? binding.scope.accountId : null).decision === 'cancel',
        withheld: Boolean(subject && !requesterMayDecide),
        waitingText: subject ? t('detailPages.approval.requester.thread.waiting', { name: requester }) : null,
    };
}

function resolveDeferredComputerPicker() {
    return (require('../../../computer/openComputerTargetPickerForSession') as typeof import('../../../computer/openComputerTargetPickerForSession')).openComputerTargetPickerForSession;
}


function usePromptResultDelivery(props: ApprovalPromptCardProps<ApprovalRequest | TargetActionApprovalRequestV1>,
    serverId: string | null, decisionDisabled: boolean, decide: ReturnType<typeof useApprovalDecisionHandler>) {
    // Where a settled result went, from the record's own receipt (the approval page's Delivery row); delivered stays
    // quiet unless the person just sent it again here.
    const resultResend = useApprovalResultResend({ artifactId: props.artifact.id, request: props.approval, serverId: serverId,
        delivery: readApprovalResultDelivery(props.approval), allowed: !decisionDisabled, decide });
    const deliveryReceipt = React.useMemo(() => props.approval.status === 'open' ? null
        : presentApprovalResultDelivery(resultResend.delivery, { sayDelivered: resultResend.resent, computerGone: resultResend.computerGone,
            unrecorded: resultResend.unrecorded }),
    [props.approval.status, resultResend.computerGone, resultResend.delivery, resultResend.resent, resultResend.unrecorded]);
    return { deliveryReceipt, resultResend };
}

function PromptDeliveryReceipt({ receipt, resend, settledStatus }: Readonly<{
    receipt: NonNullable<ReturnType<typeof presentApprovalResultDelivery>>;
    resend: ReturnType<typeof useApprovalResultResend>;
    settledStatus?: React.ReactNode;
}>) {
    return (
        <View style={styles.deliveryReceipt}>
            <View style={styles.deliveryWords}>
                {settledStatus}
                <ToolOutcomeStatus testID="approval-prompt-delivery" label={receipt.detail}
                    glyph={receipt.kind === 'sent' ? 'check' : receipt.kind === 'held' ? 'clock' : receipt.kind === 'not_sent' ? 'minus-circle' : 'warning-circle'}
                    tone="quiet" />
                {receipt.subtitle ? (
                    <Text testID="approval-prompt-delivery-reason" style={styles.previewText}>{receipt.subtitle}</Text>
                ) : null}
            </View>
            {resend.sendAgain ? (
                <ApprovalDecisionBar layout="inline" size="small" quiet busy={resend.sending}
                    approve={{ label: t('session.pendingMessages.actions.sendAgain'), onPress: resend.sendAgain,
                        disabled: resend.sending, testID: 'approval-prompt-send-again' }} />
            ) : null}
        </View>
    );
}

function TargetActionApprovalPromptCard(props: ApprovalPromptCardProps<TargetActionApprovalRequestV1>) {
    const transcriptSource = useSessionTranscriptSource();
    const decide = useApprovalDecisionHandler(props.artifact, props.approval, props.sessionId, transcriptSource.serverId);
    const approvalHome = useApprovalHome(props.artifact, props.approval, props.sessionId, transcriptSource.serverId);
    const computerNotice = useApprovalExecutorComputer(props.approval, props.artifact.id);
    const computerDeleted = computerNotice?.kind === 'deleted';
    const [isDeciding, setIsDeciding] = React.useState(false);
    const [recordedQuestion, setRecordedQuestion] = React.useState<string | null>(null);
    const sourceInteraction = transcriptSource.useInteraction();
    const requesterDecision = useRequesterDecisionPresentation(props.approval, approvalHome.serverId);
    const { canApprove, disabledReason: approvalDisabledReason } = resolveArtifactDecisionAccess(props, transcriptSource.actions !== null, sourceInteraction, requesterDecision);
    const approvalRouteUnavailable = props.approval.status === 'open' && isApprovalReplayRouteUnavailable(props.approval);
    const accessDisabled = !canApprove || Boolean(approvalDisabledReason);
    const decisionDisabled = accessDisabled || approvalRouteUnavailable || requesterDecision.withheld;
    const { presentation: automaticChecksPresentation, viewerDecision } = usePromptAutomaticChecksPresentation(
        props.approval, props.artifact.id, approvalHome.serverId, decisionDisabled,
    );
    // The page's own reading of the declaration: the card and the page name the Action and its fields alike.
    const { resultResend, deliveryReceipt } = usePromptResultDelivery(props, approvalHome.serverId, decisionDisabled, decide);
    const target = useTargetActionApprovalPresentation(props.approval, automaticChecksPresentation.accountLifetime);
    const title = target.title ?? props.approval.summary;
    const admission = React.useMemo(() => resolveApprovalRequestApproveAdmission(props.approval, target.fieldPresentation),
        [props.approval, target.fieldPresentation]);
    const actionFields = admission.presentation;
    const databaseTarget = React.useMemo(() => readDatabaseChangeApprovalTarget(props.approval), [props.approval]);
    const cannotRun = readApprovalCannotRunReason(admission);
    const automaticChecks = readApprovalAutomaticChecksForRequest(props.approval);
    const question = readApprovalQuestionKey(props.artifact.id, automaticChecks);
    const decisionRecorded = recordedQuestion === question;
    // An answer to somebody outside is read, changed and sent as the letter it is.
    const heldAnswer = useHeldChannelAnswer(props.approval, decisionDisabled || computerDeleted || isDeciding || decisionRecorded);
    const narrowedInput = heldAnswer?.narrowedInput;
    const unsendable = heldAnswer?.sendable === false;
    const askingSessionId = readApprovalAskingSessionIdV1(props.approval) ?? props.sessionId;
    const ownsAskingSession = useSessionOwnedByViewer(askingSessionId, approvalHome.serverId);
    const sessionConsentChoice = useApprovalRequestSessionConsentChoice({
        artifactId: props.artifact.id,
        request: props.approval,
        serverId: approvalHome.serverId,
        askingSessionId,
        viewerOwnsSession: ownsAskingSession,
    });
    const failure = React.useMemo(() => {
        const execution = readApprovalExecutionFailure(props.approval);
        if (!execution) return null;
        // A plugin Action's own sentence is the reason, as on the approval's page; a bare code is not one.
        const said = execution.error !== execution.errorCode ? execution.error : null;
        return presentActionFailureOutcome(execution, undefined, said || t('approvals.failureNoReason'));
    }, [props.approval]);
    const checksCarryRefusal = readApprovalAutomaticChecksCarryRefusal(automaticChecks);
    const checks = useApprovalAutomaticChecksControls({ checks: automaticChecks, decide, unavailable: decisionDisabled,
        isDeciding, setIsDeciding });
    const openChecksRoute = React.useMemo(() => transcriptSource.navigate
        ? (route: string) => navigateWithBlurOnWeb(() => transcriptSource.navigate?.(route)) : undefined, [transcriptSource]);
    const onOpenReason = React.useMemo(() => openChecksRoute
        ? (href: WorkflowApprovalReasonHref) => openChecksRoute(resolveHref(href)) : undefined, [openChecksRoute]);
    const onDecision = React.useCallback(async (decision: 'approve' | 'reject' | 'cancel') => {
        if (accessDisabled || requesterDecision.withheld || isDeciding || decision !== 'cancel' && approvalRouteUnavailable
            || decision === 'approve' && (computerDeleted || cannotRun || unsendable)) return;
        let settledOnCard = false;
        try {
            setIsDeciding(true);
            let consentSave: Promise<void> | null = null;
            const ok = await decide(decision, { ...(decision === 'approve' && narrowedInput ? { narrowedInput } : {}), onExecution: execution => {
                settledOnCard = execution !== null;
                consentSave = saveConsentWithAnswer(sessionConsentChoice, decision, execution);
                setRecordedQuestion(question);
            } });
            if (!ok) {
                Modal.alert(t('common.error'), t('approvals.decisionError'));
            } else await consentSave;
        } catch (error) {
            // Home could not answer: the approval stays saved, and the same press can be given again.
            if (!settledOnCard) alertApprovalFailure(error, undefined, decision === 'approve' ? () => { void onDecision('approve'); } : undefined);
        } finally {
            setIsDeciding(false);
        }
    }, [accessDisabled, approvalRouteUnavailable, requesterDecision.withheld, decide, isDeciding, question, cannotRun, computerDeleted, sessionConsentChoice, narrowedInput, unsendable]);
    const consentWithDecision = checks.decision?.kind === 'consent' && !decisionRecorded && !requesterDecision.withheld;
    const checksCard = automaticChecks ? (
        <ApprovalAutomaticChecks checks={automaticChecks} actionTitle={title} serverId={approvalHome.serverId}
            requestedByAgent={isApprovalAgentRequester(readApprovalRequesterSurface(props.approval, false), props.approval.createdBy.agentId)}
            {...automaticChecksPresentation} failureReason={failure?.reason ?? null}
            onOpenRoute={openChecksRoute} testID="approval-prompt-automatic-checks" />
    ) : null;
    const { dismiss: dismissFailure } = useFailedApprovalDismissal();
    const settledFailure = failure !== null && props.approval.status !== 'open';
    const settledChrome = settledFailure ? {
        title: props.approval.status === 'outcome_unknown' ? t('automations.detail.runMeta.dispatchState.outcomeUnknown')
            : t(props.approval.execution?.effectAttempted === false ? 'approvals.failureNotRun' : 'approvals.failureNamed',
                { action: target.actionTitle ?? title }),
        titleNumberOfLines: 1, subtitle: null, tone: 'danger' as const, icon: 'warning-circle' as const,
        headerAccessory: <ApprovalDecisionFooter isDeciding={false} onDismiss={() => dismissFailure(props.artifact.id)} />,
    } : null;
    const decisionFooter = (
        <ApprovalDecisionFooter
            {...(checks.decision?.kind === 'consent' ? { testIDPrefix: 'approval-prompt-consent',
                approveLabel: t('workflows.triggers.checks.allow'), rejectLabel: t('workflows.triggers.checks.skip') }
                : { rejectLabel: viewerDecision.decision === 'reject' && heldAnswer ? heldAnswer.keepLabel : viewerDecision.label,
                    ...(heldAnswer ? { approveLabel: heldAnswer.sendLabel } : {}),
                    ...(checks.decision?.kind === 'override' ? { approveLabel: t('workflows.triggers.checks.approveAnyway') } : {}) })}
            approveHidden={computerDeleted || (checks.decision?.kind === 'consent'
                ? !automaticChecksPresentation.canAllow : cannotRun !== null)}
            disabled={accessDisabled}
            decisionDisabled={approvalRouteUnavailable && (checks.decision?.kind === 'consent' || viewerDecision.decision !== 'cancel')}
            approveDisabled={approvalRouteUnavailable || checks.decision?.kind !== 'consent' && unsendable}
            disabledReason={approvalDisabledReason}
            isDeciding={isDeciding}
            onApprove={() => { void (checks.decision?.kind === 'consent' ? checks.answerConsent('allow') : onDecision('approve')); }}
            onReject={() => { void (checks.decision?.kind === 'consent' ? checks.answerConsent('skip') : onDecision(viewerDecision.decision)); }}
        />
    );
    // The person sends or keeps an answer right below its letter; every other state keeps the card's own footer.
    const answerFoot = heldAnswer && !decisionDisabled && !computerDeleted && !cannotRun && !checks.decision && viewerDecision.decision === 'reject'
        ? heldAnswer.foot({ decision: { busy: isDeciding,
            onSend: () => { void onDecision('approve'); }, onKeep: () => { void onDecision('reject'); } } }) : null;
    if (props.asLetter && heldAnswer && answerFoot && !checksCard) return (
        <View testID="approval-prompt-card">
            {heldAnswer.letter({ head: true, ...(decisionRecorded ? {} : { foot: answerFoot }) })}
            {computerNotice ? <Text style={styles.previewText}>{computerNotice.text}</Text> : null}
        </View>
    );
    const showsFields = !heldAnswer && actionFields.rows.length > 0 && !(settledFailure && props.approval.input === null);
    const receipt = deliveryReceipt ? <PromptDeliveryReceipt receipt={deliveryReceipt} resend={resultResend} /> : null;
    return (
        <ApprovalPromptChrome
            testID="approval-prompt-card"
            chrome={props.chrome ?? 'card'}
            title={heldAnswer?.title ?? title}
            subtitle={heldAnswer ? heldAnswer.detail : target.detail ?? props.approval.detail}
            subtitleNumberOfLines={2}
            {...(heldAnswer ? { mark: <ChannelMark channel={heldAnswer.channel} size={16} />, titleDetail: heldAnswer.question, titleNumberOfLines: 1 } : {})}
            {...settledChrome}
            footer={props.approval.status === 'open' && !decisionRecorded ? (requesterDecision.withheld ? (
                <Text testID="approval-prompt-requester-waiting" style={styles.previewText}>
                    {requesterDecision.waitingText}
                </Text>
            ) : checks.decision?.kind === 'checking' ? (
                <View style={styles.checksFooter}>
                    <RoundButton testID="approval-prompt-checks-cancel" size="small" display="secondary"
                        title={t('workflows.triggers.checks.cancel')} disabled={checks.cancelDisabled} loading={checks.isCancellingChecks}
                        onPress={() => { void checks.cancelChecks(); }} />
                </View>
            ) : consentWithDecision ? (
                <View style={styles.consentDecision}>{checksCard}{decisionFooter}</View>
            ) : answerFoot ? <View style={(props.chrome ?? 'card') === 'inline' ? styles.answerFootInline : null}>{answerFoot}</View> : decisionFooter) : undefined}
        >
            {props.approval.status === 'open' && !decisionRecorded ? (
                <WorkflowApprovalReason testID="approval-prompt-reason" origin={props.approval.executionOriginV1}
                    serverId={approvalHome.serverId} onNavigate={onOpenReason} />
            ) : null}
            {consentWithDecision ? null : checksCard}
            {heldAnswer ? receipt : null}
            {heldAnswer ? heldAnswer.letter({ head: false, reason: failure?.reason, ...(answerFoot && props.approval.status === 'open' && !decisionRecorded ? { foot: null } : {}) }) : failure?.reason && !checksCarryRefusal ? (
                <View testID="approval-prompt-execution-failure" accessibilityRole="alert">
                    <Text style={styles.previewText}>{failure.reason}</Text>
                </View>
            ) : null}
            {/* Why it failed reads before whether the Agent heard of it and the press that tells it again. */}
            {heldAnswer ? null : receipt}
            {/* A card is not a page section, wherever it sits: its disclosures stay the inline toggle. */}
            <ItemGroupRowPositionBoundary>
                {failure && failure.technicalDetails.length > 0 && !(settledFailure && showsFields) ? <ApprovalTechnicalDetails lines={failure.technicalDetails} /> : null}
                {/* A settled live-only request keeps no operands. */}
                {showsFields ? (
                    <ActionApprovalFieldsCard key={settledFailure ? 'failed' : 'asked'} presentation={actionFields}
                        databaseTarget={databaseTarget} serverId={approvalHome.serverId} settled={settledFailure}
                        failureTechnicalDetails={settledFailure ? failure?.technicalDetails : undefined}
                        collapsed={settledFailure || (props.chrome ?? 'card') === 'inline' && props.approval.status === 'open'} />
                ) : null}
            </ItemGroupRowPositionBoundary>
            {computerNotice || cannotRun ? <Text style={styles.previewText}>{computerNotice?.text ?? cannotRun}</Text> : approvalRouteUnavailable ? (
                <Text style={styles.previewText}>{t('actionConfirmations.homeUnavailable')}</Text>
            ) : null}
            <ApprovalSessionConsentRow choice={sessionConsentChoice} onCard
                open={props.approval.status === 'open' && !decisionRecorded && !decisionDisabled && !computerDeleted && !cannotRun}
                agentLabel={describeApprovalAgent(props.approval.createdBy.agentId)} actionTitle={target.actionTitle ?? title}
                disabled={isDeciding} />
        </ApprovalPromptChrome>
    );
}

const BuiltInApprovalPromptCard = React.memo(function BuiltInApprovalPromptCard(props: ApprovalPromptCardProps<ApprovalRequest>) {
    const transcriptSource = useSessionTranscriptSource();
    const decide = useApprovalDecisionHandler(props.artifact, props.approval, props.sessionId, transcriptSource.serverId);
    const approvalHome = useApprovalHome(props.artifact, props.approval, props.sessionId, transcriptSource.serverId);
    const computerNotice = useApprovalExecutorComputer(props.approval, props.artifact.id);
    const computerDeleted = computerNotice?.kind === 'deleted';
    const [isDeciding, setIsDeciding] = React.useState(false);
    const [recordedQuestion, setRecordedQuestion] = React.useState<string | null>(null);
    const chrome = props.chrome ?? 'card';
    const actionTitle = React.useMemo(() => resolveApprovalActionTitle(props.approval), [props.approval]);
    // The page's own title rule and presenter (`useApprovalRequestTitle`): the card and the page name a request alike.
    const presentedTitle = useApprovalRequestTitle(readApprovalArtifactTitleInput({ header: props.artifact.header, title: null },
        { family: 'built_in', request: props.approval }, [props.sessionId]), approvalHome.serverId ?? null);
    const bindingChoice = useEnvironmentBindingApprovalChoice({ artifactId: props.artifact.id, approval: props.approval,
        serverId: transcriptSource.serverId ?? approvalHome.serverId });
    const reviewedBindingRequest = bindingChoice.reviewRequest ?? props.approval;
    const review = useActionApprovalReview(reviewedBindingRequest, approvalHome.serverId);
    const { petImport } = review;
    // An agent's private Discussion draft reads as the answer it would post, as in the Discussion thread.
    const discussionDraft = useDiscussionDraftApproval(props.approval, approvalHome.serverId ?? null);
    // A Task's result goes only to the readers shown beside it, here as in the thread and on its page.
    const { review: taskReturn, copiesOpen, refused: taskReturnRefused } = useDiscussionTaskReturnReview(
        props.approval.status === 'open' ? discussionDraft : null, approvalHome.serverId ?? null, props.artifact.id);
    const taskReturnWithheld = taskReturn !== null && taskReturn.prepareApprove === null;
    const draftAnswer = props.approval.status === 'open' && !taskReturn ? discussionDraft?.answer ?? null : null;
    const approveAdmission = review.admission;
    const executionFailure = React.useMemo(
        () => readApprovalExecutionFailure(props.approval),
        [props.approval],
    );
    const offlineMachineName = useServerScopedMachineName(approvalHome.serverId, readApprovalOfflineMachineId(executionFailure), { loadHistorical: false });
    const shareNames = useMachineAccessApprovalNames(props.approval, approvalHome.serverId ?? null);
    const failureOutcome = React.useMemo(
        () => executionFailure ? presentApprovalFailureOutcome(props.approval, executionFailure, offlineMachineName, shareNames) : null,
        [executionFailure, offlineMachineName, props.approval, shareNames],
    );
    // A declined request keeps its review at its originating call: what was asked, and that the person said no.
    const declined = (props.approval.status === 'rejected' || props.approval.status === 'canceled') && executionFailure === null;
    const toolOutput = declined ? props.toolOutput?.trim() || undefined : undefined;
    const { dismiss: dismissFailure } = useFailedApprovalDismissal();
    const artifactId = props.artifact.id;
    const onDismissFailure = React.useCallback(() => dismissFailure(artifactId), [artifactId, dismissFailure]);
    const confidentialAction = review.confidentialAction;
    const confidentialApproval = review.confidential;
    // Declared secret inputs are chosen on the approval's own page, like a fill; plain Approve cannot answer them.
    const confidentialInputs = review.confidentialInputs;
    const secretPrompt = confidentialAction || confidentialInputs !== null;
    const fileEditorPrompt = isFileEditorMutationActionId(props.approval.actionId);
    // A settled confidential fill reads as what was entered and what is still held for the person (lab `b-secret` F);
    // a refused one is a failure and says why through the failure outcome.
    const confidentialOutcome = React.useMemo(() => {
        if (!confidentialAction || props.approval.status !== 'executed' || failureOutcome) return null;
        const fill = readConfidentialFillSettlement(props.approval);
        if (!fill) return null;
        return joinHappierFacts(resolveConfidentialFillOutcome(fill).title,
            resolveConfidentialSubmitOutcome(fill, confidentialApproval?.request.submit?.label ?? null));
    }, [confidentialAction, confidentialApproval, failureOutcome, props.approval]);
    const actionFields = React.useMemo(() => confidentialAction ? null
        : approveAdmission?.presentation ?? describeApprovalRequestFields(reviewedBindingRequest), [confidentialAction, approveAdmission, reviewedBindingRequest]);
    // A deployment request reads by the facts its own page shows.
    const deploymentRequest = React.useMemo(() => readDeploymentRequest(props.approval), [props.approval]);
    // An agent's finite Project command reads as its exact command, target and identity (lab `s-agent` ADHOC).
    const projectCommand = React.useMemo(() => readProjectCommandApproval(props.approval), [props.approval]);
    const projectCommandTitle = useProjectCommandApprovalTitle(projectCommand);
    const projectCommandDecisions = projectCommand ? describeProjectCommandApprovalDecisions(projectCommand) : null;
    // An Agent's instructions edit reads as its diff against the current document (lab `b-work P`).
    const promptDocUpdate = review.promptDocUpdate;
    const docEditProposal = review.docEditProposal;
    const capabilityEnable = review.capabilityEnable;
    const sessionId = props.sessionId;
    // The picker outlives the render it was opened from, so a pick is answered by the card as it is then.
    const answerWithComputerChoice = React.useRef<(options: ComputerApprovalDecisionOptions) => void>(() => undefined);
    const answerComputerRequest = React.useCallback((options: ComputerApprovalDecisionOptions) => answerWithComputerChoice.current(options), []);
    const computerChoice = useComputerApprovalChoice({
        answer: answerComputerRequest,
        artifactId: props.artifact.id,
        actionId: String(props.approval.actionId),
        actionArgs: props.approval.actionArgs,
        approvedInput: props.approval.v === 2 && props.approval.status !== 'open' && props.approval.decision?.kind === 'approve'
            ? props.approval.decision.narrowedInput : undefined,
        executionResult: props.approval.v === 2 && props.approval.execution?.ok ? props.approval.execution.result : undefined,
        preview: props.approval.preview,
        sessionId,
        serverId: transcriptSource.serverId,
        // Loaded on the press: the picker reads the Session and the store, which this card never does.
        resolveOpenPicker: resolveDeferredComputerPicker,
    });
    const experimentChoice = useExperimentStartApprovalChoice({ request: props.approval, answer: answerComputerRequest });
    const computerAction = computerChoice.presentation;
    const chooseComputerTarget = computerChoice.chooseTarget;
    // An agent's cleanup or stop proposal is this approval's body (plan 60 AGW-6): check on view, pick some.
    const proposal = useResourceProposalCheck(props.approval, approvalHome.serverId, props.artifact.id);
    const proposalLabels = proposal ? resolveResourceProposalLabels(proposal) : null;
    const proposalMode = useResourceProposalApprovalMode(props.approval);
    const approvalWithheld = secretPrompt ? (confidentialAction && confidentialApproval === null) || transcriptSource.navigate === null
        : approveAdmission?.status === 'unavailable' || Boolean(proposal?.approveWithheld);
    // A request that can never run says so on the card (owner ruling C3); Deny stays to clear it.
    const cannotRun = readApprovalCannotRunReason(approveAdmission);
    const sourceInteraction = transcriptSource.useInteraction();
    const requesterDecision = useRequesterDecisionPresentation(props.approval, approvalHome.serverId);
    const { canApprove, disabledReason: approvalDisabledReason } = resolveArtifactDecisionAccess(props, transcriptSource.actions !== null, sourceInteraction, requesterDecision);
    const decidingHere = useApprovalAnswerInFlight(props.artifact.id) !== undefined;
    const continuation = !computerNotice ? readApprovedRequestContinuation(props.approval) : null;
    const approvedNotStarted = !decidingHere && continuation !== null;
    const approvalRouteUnavailable = (props.approval.status === 'open' || approvedNotStarted) && isApprovalReplayRouteUnavailable(props.approval);
    const accessDisabled = !canApprove || Boolean(approvalDisabledReason);
    const decisionDisabled = accessDisabled || approvalRouteUnavailable || requesterDecision.withheld;
    const { resultResend, deliveryReceipt } = usePromptResultDelivery(props, approvalHome.serverId, decisionDisabled, decide);
    // The saved approval starts its Action: the choices made with it are recorded, so nothing is asked again.
    const starting = React.useRef(false);
    const answerApproved = React.useCallback(async (decision: 'approve' | 'cancel') => {
        if (!approvedNotStarted || starting.current) return;
        starting.current = true;
        setIsDeciding(true);
        try {
            if (!await decide(decision)) Modal.alert(t('common.error'), t('approvals.decisionError'));
        } catch (error) {
            alertApprovalFailure(error);
        } finally {
            starting.current = false;
            setIsDeciding(false);
        }
    }, [approvedNotStarted, decide]);
    const canOpenToolRoute = transcriptSource.navigate !== null && canOpenPermissionToolCallRoute(props.location ?? null);
    // Before checks hold this Action (05 S6/S8/S9): the footer answers a shared check's consent, cancels a running
    // check, or approves anyway after a failed one; the body says which check and why.
    const automaticChecks = readApprovalAutomaticChecksForRequest(props.approval.v === 2 ? props.approval : null);
    const question = readApprovalQuestionKey(props.artifact.id, automaticChecks);
    const decisionRecorded = recordedQuestion === question;
    const helperQuestion = useSteadyHelperQuestion(review.helperQuestion, isDeciding || decidingHere || decisionRecorded);
    const helperQuestionClosed = helperQuestion?.closed === true;
    const askingSessionId = readApprovalAskingSessionIdV1(props.approval.v === 2 ? props.approval : null) ?? props.sessionId;
    const ownsAskingSession = useSessionOwnedByViewer(askingSessionId, approvalHome.serverId);
    const sessionConsentChoice = useApprovalRequestSessionConsentChoice({
        artifactId: props.artifact.id,
        request: props.approval,
        serverId: approvalHome.serverId,
        askingSessionId,
        viewerOwnsSession: ownsAskingSession,
    });
    const askingSession = useApprovalSessionReading(approvalHome.serverId ?? null,
        readApprovalResultDestinationKey(props.approval) ? askingSessionId : '');
    const resultDestination = useApprovalResultDestination(approvalHome.serverId ?? null, props.approval, { name: askingSession.name,
        machineId: askingSession.machineId || readApprovalOriginMachineId({ family: 'built_in', request: props.approval }, askingSessionId) });
    // A refusal by a before check says its reason inside the checks block, once.
    const checksCarryRefusal = readApprovalAutomaticChecksCarryRefusal(automaticChecks);
    const { decision: checksDecision, answerConsent: onTriggerConsent, cancelChecks: onCancelChecks,
        cancelDisabled, isCancellingChecks } = useApprovalAutomaticChecksControls({
        checks: automaticChecks, decide, unavailable: decisionDisabled, isDeciding, setIsDeciding });
    const { presentation: automaticChecksPresentation, viewerDecision } = usePromptAutomaticChecksPresentation(
        props.approval, props.artifact.id, approvalHome.serverId, decisionDisabled,
    );
    // A public link's approval holds the choice of its visuals' network access (owner ruling, 15 December).
    const publicLinkAsks = !decisionDisabled && !decisionRecorded
        && (!approvalWithheld || approveAdmission?.status === 'unavailable' && approveAdmission.reason === 'subject_resolving')
        && (checksDecision === null || checksDecision.kind === 'override');
    const publicLink = usePublicLinkApprovalChoice({ artifactId, request: publicLinkAsks ? props.approval : null, serverId: approvalHome.serverId });
    const publicLinkWithheld = publicLink !== null && publicLink.review === null;
    const holdsNetworkChoice = publicLink !== null;
    const statedByHelperQuestion = helperQuestion !== null;
    const shownFields = React.useMemo(() => !actionFields ? actionFields
        : statedByHelperQuestion ? demoteStatedValues(actionFields)
        : holdsNetworkChoice ? withoutPublicLinkApprovalFacts(actionFields) : actionFields,
        [actionFields, holdsNetworkChoice, statedByHelperQuestion]);
    // A Project command keeps its own words; every other request of the viewer's own is taken back, as on its page.
    const ownDecision = checksDecision?.kind === 'override' || !projectCommand && viewerDecision.decision === 'cancel' ? viewerDecision : null;
    const openChecksRoute = React.useMemo(() => transcriptSource.navigate
        ? (route: string) => navigateWithBlurOnWeb(() => transcriptSource.navigate?.(route)) : undefined, [transcriptSource]);

    const onViewTool = React.useCallback(() => {
        navigateWithBlurOnWeb(() => {
            transcriptSource.navigate?.(buildPermissionToolCallRoute({
                sessionId: props.sessionId, serverId: transcriptSource.serverId ?? approvalHome.serverId, location: props.location ?? null,
            }));
        });
    }, [approvalHome.serverId, props.location, props.sessionId, transcriptSource]);

    const onOpenReason = React.useCallback((href: WorkflowApprovalReasonHref) => {
        navigateWithBlurOnWeb(() => transcriptSource.navigate?.(resolveHref(href)));
    }, [transcriptSource]);

    const onDecision = React.useCallback(async (decision: 'approve' | 'reject' | 'cancel', choice?: Readonly<{ keepUndo?: boolean;
        computer?: ComputerApprovalDecisionOptions }>) => {
        if (accessDisabled || requesterDecision.withheld || isDeciding || (decision !== 'cancel' && approvalRouteUnavailable)
            || (decision === 'approve' && (computerDeleted || helperQuestionClosed || approvalWithheld || publicLinkWithheld || taskReturnWithheld))) return;
        if (decision === 'approve' && fileEditorPrompt) {
            if (approvalHome.serverId && transcriptSource.navigate) {
                showApprovalReview({ artifactId: props.artifact.id, serverId: approvalHome.serverId });
            }
            return;
        }
        if (decision === 'approve' && secretPrompt) {
            // The asking Home as this device addresses it, else the Home this card was read from; never a raw identity.
            const home = resolveApprovalHomeServerId({
                serverIdentityId: (confidentialApproval ?? confidentialInputs)?.expectedServerIdentityId,
                serverId: confidentialApproval?.request.serverId ?? approvalHome.serverId,
            }, props.artifact.sourceServerId ?? transcriptSource.serverId);
            if (!home || !transcriptSource.navigate) return;
            navigateWithBlurOnWeb(() => transcriptSource.navigate?.(`/inbox/approvals/${encodeURIComponent(props.artifact.id)}?serverId=${encodeURIComponent(home)}`));
            return;
        }
        let settledOnCard = false;
        try {
            setIsDeciding(true);
            // An agent's window choice is approved with the exact window the person picked.
            if (decision === 'approve' && bindingChoice.needsChoiceBeforeApprove) {
                await bindingChoice.choose();
                return;
            }
            if (decision === 'approve' && !choice?.computer && experimentChoice.proposal) {
                experimentChoice.choose();
                return;
            }
            if (decision === 'approve' && !choice?.computer && computerChoice.needsChoiceBeforeApprove) {
                computerChoice.chooseTarget();
                return;
            }
            let consentSave: Promise<void> | null = null;
            const existingOptions = proposal && decision !== 'cancel' ? proposal.decisionOptions(decision, choice)
                : decision === 'approve' ? { ...choice?.computer ?? computerChoice.decisionOptions, ...bindingChoice.decisionOptions,
                    publicLinkReview: publicLink?.review, ...await taskReturn?.prepareApprove?.() } : undefined;
            const ok = await decide(decision, {
                ...existingOptions,
                onExecution: (execution) => {
                    settledOnCard = execution !== null;
                    consentSave = saveConsentWithAnswer(sessionConsentChoice, decision, execution);
                    setRecordedQuestion(question);
                },
            });
            if (!ok) {
                taskReturnRefused(null);
                Modal.alert(t('common.error'), t('approvals.decisionError'));
            } else await consentSave;
        } catch (error) {
            taskReturnRefused(error);
            // A saved decision whose effect failed or went stale settles on this card from its record
            // (owner ruling C3): one message, in place. Only a decision that was never saved alerts.
            if (!settledOnCard) alertApprovalFailure(error);
        } finally {
            setIsDeciding(false);
        }
    }, [accessDisabled, approvalHome.serverId, approvalRouteUnavailable, approvalWithheld, computerDeleted, bindingChoice, confidentialApproval, confidentialInputs, computerChoice, experimentChoice, fileEditorPrompt, helperQuestionClosed, requesterDecision.withheld, decide, isDeciding, proposal, publicLink, publicLinkWithheld, props.artifact.id, props.artifact.sourceServerId, question, secretPrompt, sessionConsentChoice, taskReturn, taskReturnRefused, taskReturnWithheld, transcriptSource]);
    answerWithComputerChoice.current = options => { void onDecision('approve', { computer: options }); };

    // The sentence the card reads (or its title already says): its folded facts do not say a value it names again.
    // Declared before the branches below return, so a card that changes branch keeps one hook order.
    const [cardSummary, setCardSummary] = React.useState<string | null>(null);
    // A prompt waiting on a decision shows what it changes and keeps the rest behind Details, at every width.
    const failedForGood = failureOutcome !== null && props.approval.status !== 'open';
    const factsCard = React.useMemo(() => ({ summary: draftAnswer ?? cardSummary, settled: failedForGood,
        failureTechnicalDetails: failureOutcome?.technicalDetails, outputText: toolOutput,
        collapsed: failureOutcome !== null || draftAnswer !== null || (chrome === 'inline' && props.approval.status === 'open') }),
    [cardSummary, chrome, draftAnswer, failedForGood, failureOutcome, props.approval.status, toolOutput]);

    // An approved Agent visual is that visual's one transcript occurrence (owner amendment 2026-10-26): the same
    // live reference and controls as an Allowed call, at the request's position, with no card around it.
    const visualOccurrence = React.useMemo(() => {
        // The row's own Home, as the Allowed reference reads it, so the panel and Show here controls bind to it.
        const address = normalizeSessionAddress(transcriptSource.serverId ?? approvalHome.serverId, props.sessionId);
        return address ? resolveApprovalVisualTranscriptOccurrence({ approval: props.approval, address }) : null;
    }, [approvalHome.serverId, props.approval, props.sessionId, transcriptSource.serverId]);
    if (visualOccurrence?.kind === 'approved' && visualOccurrence.reference.itemDestination !== 'board') {
        return <SessionBoardItemReferenceOccurrence reference={visualOccurrence.reference} contentDemand={props.contentDemand} />;
    }

    const savedSkill = readApprovedSavedSkillResult(props.approval);
    if (savedSkill) {
        return <SavedSkillResult fact={savedSkill} sessionId={props.sessionId}
            serverId={transcriptSource.serverId ?? approvalHome.serverId ?? undefined} />;
    }

    const viewToolButton = canOpenToolRoute ? <ApprovalOpenButton testID="approval-prompt-view-tool" onPress={onViewTool} /> : null;
    // An Agent asking to turn a skill or MCP server on for its session reads as that request (P8 U8.5, lab xi Q).
    if (capabilityEnable) {
        return <CapabilityEnableApproval artifact={props.artifact} approval={props.approval} sessionId={props.sessionId}
            chrome={chrome} decisionsAvailable={!decisionDisabled} headerAccessory={viewToolButton} />;
    }
    // An approved Browser open reads as its live operation, not as a decision.
    if (props.approval.status !== 'open' && readBrowserOpenAcceptance(props.approval)) {
        return <BrowserOpenApprovalProgress request={props.approval} serverId={approvalHome.serverId} title={actionTitle}
            chrome={chrome} decisionsAvailable={!decisionDisabled} headerAccessory={viewToolButton} />;
    }
    // A decided proposal stays in the transcript; declined collapses to its one line (lab `ra` A7·7).
    if (proposal && proposal.display.kind === 'declined' && props.approval.status !== 'open') {
        return <ResourceProposalBody controller={proposal} decisionsAvailable={!decisionDisabled} arrive={false} />;
    }

    // A Computer ask is asked by its one act line ("Click in Safari?"); its card starts at where.
    const requestTitle = helperQuestion?.title ?? projectCommandTitle ?? proposalLabels?.title ?? (computerAction ? readComputerActLine(computerAction) : presentedTitle.title || actionTitle);
    // A settled failure heads with what failed on one line, then says why and what to do in full beneath it, then
    // Details: a reason cut into the headline lost its next step in the tray and at 390 (DESIGN-ACCEPT-152 #5). The live
    // request beside it already says what the Action does, so the failure does not repeat that.
    const settledFailure = failedForGood && !petImport?.outcome;
    const cardTitle = petImport?.outcome ? requestTitle : failureOutcome ? failureOutcome.headline : requestTitle;
    // A summary that only repeats the title says nothing more: the card reads it once.
    // The failure headline names the action, so a summary that only repeats that name is not a second line.
    const failureSummary = failureOutcome && !settledFailure && !projectCommand && !petImport?.outcome
        && !isMachineAccessApproval(props.approval.actionId) ? props.approval.summary?.trim() || null : null;
    const sameWords = (left: string, right: string) => left.replace(/[.\s]+$/, '').toLowerCase() === right.replace(/[.\s]+$/, '').toLowerCase();
    const repeatsActionName = (text: string) => sameWords(text, requestTitle);
    const cardSubtitle = failureOutcome ? (failureSummary && !repeatsActionName(failureSummary) ? failureSummary : null)
        : projectCommand || computerAction || helperQuestion ? null
            // The page's description line: what the stored request says beyond its title.
            : presentedTitle.detail;
    const waiting = props.approval.status === 'open' && !failureOutcome;
    // A retained receipt is history. Dismiss belongs to the notice above the composer.
    const failureHeaderAccessory = props.settledPresentation !== 'receipt'
        && (failureOutcome || isLeftBehindWithoutCall(props.approval)) && props.approval.status !== 'open'
        ? <ApprovalDecisionFooter isDeciding={false} onDismiss={onDismissFailure} /> : null;
    if (settledFailure && props.settledPresentation === 'line' && viewToolButton) {
        return (
            <ApprovalPromptChrome testID="approval-prompt-card" chrome={chrome} title={cardTitle} titleNumberOfLines={1}
                tone="danger" icon="warning-circle"
                headerAccessory={<View style={styles.headerAccessories}>{viewToolButton}{failureHeaderAccessory}</View>} />
        );
    }
    const consentWithDecision = checksDecision?.kind === 'consent' && !decisionRecorded && !requesterDecision.withheld;
    const checksCard = automaticChecks ? (
        <ApprovalAutomaticChecks checks={automaticChecks} actionTitle={actionTitle} serverId={approvalHome.serverId}
            requestedByAgent={isApprovalAgentRequester(readApprovalRequesterSurface(props.approval, true), props.approval.createdBy.agentId)}
            {...automaticChecksPresentation} failureReason={failureOutcome?.reason ?? null}
            onOpenRoute={openChecksRoute} testID="approval-prompt-automatic-checks" />
    ) : null;
    // An instructions edit's body already says what its decline kept, so the generic line would say it twice.
    const settledStatus = declined && !promptDocUpdate || deliveryReceipt && props.approval.status === 'executed' && !failureOutcome ? (
        <ToolOutcomeStatus testID={declined ? 'approval-prompt-declined' : 'approval-prompt-done'} label={formatApprovalStatusLabel(props.approval.status)}
            glyph={declined ? 'minus-circle' : 'check'} tone="quiet" />
    ) : null;
    const receipt = deliveryReceipt ? <PromptDeliveryReceipt receipt={deliveryReceipt} resend={resultResend} settledStatus={settledStatus} /> : null;
    return (
        <ApprovalPromptChrome
            testID="approval-prompt-card"
            chrome={chrome}
            title={cardTitle}
            // A waiting request is read whole before it is answered; a settled one is a line of history.
            titleNumberOfLines={settledFailure ? 1 : failureOutcome ? 2 : waiting ? undefined : 1}
            tone={failureOutcome ? 'danger' : undefined}
            icon={failureOutcome ? 'warning-circle' : undefined}
            subtitle={cardSubtitle}
            subtitleNumberOfLines={waiting ? undefined : 2}
            // A failed card closes from its head, so several of them in the tray stay a line or two each.
            headerAccessory={canOpenToolRoute || failureHeaderAccessory || (proposal && proposalMode && props.approval.status === 'open') ? (
                <View style={styles.headerAccessories}>
                    {proposal && proposalMode && props.approval.status === 'open' ? <ResourceProposalModeChip mode={proposalMode} /> : null}
                    {viewToolButton}
                    {failureHeaderAccessory}
                </View>
            ) : null}
            footer={props.approval.status !== 'open' ? (settledStatus ? deliveryReceipt ? undefined : settledStatus
            : approvedNotStarted ? (
                <ApprovalDecisionBar layout="inline" size="small" quiet busy={isDeciding}
                    note={approvalRouteUnavailable ? t('actionConfirmations.homeUnavailable') : formatApprovedWaitingNote(props.approval)}
                    noteTestID="approval-prompt-not-started"
                    approve={decisionDisabled && !approvalRouteUnavailable ? undefined : {
                        label: continuation === 'app' ? undefined : t('common.retry'),
                        testID: continuation === 'app' ? 'approval-prompt-approve' : 'approval-prompt-retry',
                        disabled: isDeciding || decisionDisabled, onPress: () => { void answerApproved('approve'); } }}
                    reject={continuation === 'app' && !decisionDisabled ? { testID: 'approval-prompt-reject',
                        disabled: isDeciding, onPress: () => { void answerApproved('cancel'); } } : undefined} />
            ) : !decidingHere && runsInApprovingApp(props.approval) ? (
                <Text testID="approval-prompt-running" style={styles.previewText}>{t('approvals.runsInApprovingApp')}</Text>
            ) : undefined) : decisionRecorded ? undefined : requesterDecision.withheld ? (
                <Text testID="approval-prompt-requester-waiting" style={styles.previewText}>
                    {requesterDecision.waitingText}
                </Text>
            ) : checksDecision?.kind === 'checking' ? (
                <View style={styles.checksFooter}>
                    <RoundButton testID="approval-prompt-checks-cancel" size="small" display="secondary"
                        title={t('workflows.triggers.checks.cancel')} disabled={cancelDisabled} loading={isCancellingChecks}
                        onPress={() => { void onCancelChecks(); }} />
                </View>
            ) : checksDecision?.kind === 'consent' ? (
                <View style={styles.consentDecision}>
                    {checksCard}
                    <ApprovalDecisionFooter
                        testIDPrefix="approval-prompt-consent"
                        approveLabel={t('workflows.triggers.checks.allow')}
                        rejectLabel={t('workflows.triggers.checks.skip')}
                        approveHidden={computerDeleted || !automaticChecksPresentation.canAllow}
                        disabled={accessDisabled}
                        decisionDisabled={approvalRouteUnavailable}
                        disabledReason={approvalDisabledReason}
                        isDeciding={isDeciding}
                        onApprove={() => { void onTriggerConsent('allow'); }}
                        onReject={() => { void onTriggerConsent('skip'); }}
                    />
                </View>
            ) : (
                <ApprovalDecisionFooter
                    approveLabel={checksDecision?.kind === 'override' ? t('workflows.triggers.checks.approveAnyway')
                        : secretPrompt ? t('approvals.confidential.review')
                        : fileEditorPrompt ? t('approvals.review')
                        : projectCommandDecisions?.approve ?? proposalLabels?.approve ?? discussionDraft?.postLabel ?? review.approveVerb ?? undefined}
                    irreversible={review.irreversible && !secretPrompt}
                    rejectLabel={helperQuestionClosed ? t('approvals.dismiss') : ownDecision?.label ?? projectCommandDecisions?.reject ?? proposalLabels?.reject ?? discussionDraft?.declineLabel ?? viewerDecision.label}
                    disabled={accessDisabled}
                    decisionDisabled={approvalRouteUnavailable && ownDecision?.decision !== 'cancel'}
                    approveHidden={computerDeleted || helperQuestionClosed || fileEditorPrompt && !transcriptSource.navigate}
                    approveDisabled={approvalRouteUnavailable || approvalWithheld || publicLinkWithheld || taskReturnWithheld}
                    approveAccessibilityHint={approvalWithheld ? readApprovalWithheldHint(approveAdmission)
                        : publicLink && publicLinkWithheld ? readPublicLinkApprovalWithheldHint(publicLink) : undefined}
                    disabledReason={approvalDisabledReason}
                    isDeciding={isDeciding}
                    onApprove={() => { void onDecision('approve'); }}
                    onReject={() => { void onDecision(ownDecision?.decision ?? 'reject'); }}
                />
            )}
        >
            {consentWithDecision ? null : checksCard}
            {/* The page's one summary sentence (the same presenter, Home layout names included), on the card's own line. */}
            {!computerAction && !settledFailure ? (
                <ApprovalPreviewSummaryRenderScope render={(summary) => <ApprovalCardSummaryLine summary={summary}
                    onSummary={setCardSummary} style={styles.previewText}
                    shown={!(summary === cardSubtitle?.trim() || sameWords(summary, cardTitle)
                        || (failureOutcome && repeatsActionName(summary)))} />}>
                    {helperQuestion ? <ApprovalPreviewText summary={helperQuestion.text} />
                        : <ApprovalPreviewSummary preview={props.approval.preview} request={props.approval} serverId={approvalHome.serverId} />}
                </ApprovalPreviewSummaryRenderScope>
            ) : null}
            {resultDestination && !decisionRecorded && !helperQuestionClosed ? <Text style={styles.previewText}>{resultDestination}</Text> : null}
            {props.approval.status === 'open' && !decisionRecorded && props.approval.v === 2 ? (
                <WorkflowApprovalReason testID="approval-prompt-reason" origin={props.approval.executionOriginV1}
                    serverId={approvalHome.serverId}
                    onNavigate={transcriptSource.navigate ? onOpenReason : undefined} />
            ) : null}
            {settledFailure ? null : receipt}
            {draftAnswer !== null ? (
                <DiscussionDraftAnswer testID="approval-prompt-discussion-draft" answer={draftAnswer} />
            ) : null}
            {taskReturn && discussionDraft || copiesOpen ? (
                <DiscussionTaskReturnReview testID="approval-prompt-discussion-draft" draft={discussionDraft} review={taskReturn} copiesOpen={copiesOpen} />
            ) : null}
            {experimentChoice.proposal && !settledFailure ? <ExperimentProposal subject={experimentChoice.proposal.subject} draft={experimentChoice.proposal.draft} /> : null}
            {confidentialOutcome ? (
                <Text testID="approval-prompt-confidential-outcome" style={styles.previewText}>{confidentialOutcome}</Text>
            ) : null}
            {(!petImport?.outcome && failureOutcome?.reason && !checksCarryRefusal) || failureOutcome?.serviceStartFailure?.recovery ? (
                // The outcome is one paragraph: why it failed and its output, set apart from what was
                // approved below, so "Review output" never reads as the caption of the command block.
                <View style={styles.failureGroup}>
                    {failureOutcome?.reason && !checksCarryRefusal ? (
                        <View testID="approval-prompt-execution-failure" accessibilityRole="alert">
                            <Text style={styles.previewText}>{failureOutcome.reason}</Text>
                        </View>
                    ) : null}
                    {/* The same output disclosure the Service row and the Browser card use for this failed start. */}
                    {failureOutcome?.serviceStartFailure?.recovery ? (
                        <ServiceOutputDisclosure output={failureOutcome.serviceStartFailure.recovery} testID="approval-prompt-service-start" />
                    ) : null}
                </View>
            ) : null}
            {settledFailure ? receipt : null}
            {failureOutcome?.code === 'sandbox_unavailable' && !decisionDisabled ? (
                <BrowserSandboxAllowOnCard request={props.approval} serverId={approvalHome.serverId} />
            ) : null}
            {computerAction ? (
                <ComputerActionApprovalCard
                    presentation={computerAction}
                    titled
                    serverId={transcriptSource.serverId ?? approvalHome.serverId}
                    onChooseTarget={!decisionDisabled ? chooseComputerTarget : undefined}
                    media={<ComputerApprovalCapture presentation={computerAction}
                        serverId={transcriptSource.serverId ?? approvalHome.serverId} testID="approval-prompt-computer-action-capture" />}
                    testID="approval-prompt-computer-action"
                />
            ) : null}
            {proposal ? (
                <ResourceProposalBody controller={proposal} decisionsAvailable={!decisionDisabled}
                    arrive={Date.now() - props.approval.createdAtMs < 15_000}
                    onApproveKeepingUndo={computerDeleted ? undefined : () => { void onDecision('approve', { keepUndo: true }); }} />
            ) : petImport ? (
                <PetImportConfirmationCard confirmation={petImport} serverId={approvalHome.serverId}
                    testID="approval-prompt-pet-import" />
            ) : projectCommand ? (
                <ProjectCommandApprovalFacts presentation={projectCommand} testID="approval-prompt-project-command" />
            ) : docEditProposal ? (
                <ArtifactEditProposalReview proposal={docEditProposal} testID="approval-prompt-doc-edit-proposal" />
            ) : promptDocUpdate ? (
                <PromptDocApprovalDiff request={promptDocUpdate} serverId={transcriptSource.serverId ?? null}
                    testID="approval-prompt-prompt-doc-diff" />
            // A Computer ask's card already says what and where; only a failure or output adds to it (as on the approval page).
            ) : (computerAction || experimentChoice.proposal || taskReturn || fileEditorPrompt) && !failureOutcome && !toolOutput ? null
            : shownFields && (deploymentRequest || shownFields.rows.length > 0 || failureOutcome || toolOutput) ? (
                // A card is not a page section, wherever it sits: its disclosures stay the inline toggle.
                <ItemGroupRowPositionBoundary key={failedForGood ? 'failed' : 'asked'}>
                    {deploymentRequest ? <DeploymentRequestFacts reading={deploymentRequest} request={props.approval}
                        serverId={approvalHome.serverId} card={factsCard} decided={props.approval.status !== 'open'} testID="approval-prompt" />
                        : <ActionApprovalFieldsCard {...factsCard} presentation={shownFields} request={props.approval}
                            serverId={approvalHome.serverId} />}
                </ItemGroupRowPositionBoundary>
            ) : null}
            {/* A specialized body keeps the same failure facts when it replaces the generic fields card. */}
            {failureOutcome?.code && (proposal || projectCommand || promptDocUpdate || docEditProposal || petImport) ? (
                <ApprovalTechnicalDetails lines={failureOutcome.technicalDetails} />
            ) : null}
            {computerNotice || cannotRun ? (
                <Text testID="approval-prompt-cannot-run" style={styles.previewText}>{computerNotice?.text ?? cannotRun}</Text>
            ) : null}
            {approvalRouteUnavailable ? (
                <Text style={styles.previewText}>{t('actionConfirmations.homeUnavailable')}</Text>
            ) : null}
            {publicLink ? <PublicLinkApprovalChoiceField choice={publicLink} onCard disabled={isDeciding} /> : null}
            <ApprovalSessionConsentRow choice={sessionConsentChoice} onCard
                open={props.approval.status === 'open' && !decisionRecorded && !decisionDisabled && !fileEditorPrompt && !helperQuestionClosed}
                agentLabel={describeApprovalAgent(props.approval.createdBy.agentId)} actionTitle={actionTitle}
                disabled={isDeciding || approvalWithheld || publicLinkWithheld} />
        </ApprovalPromptChrome>
    );
});

/** The card's summary line; it tells the card which sentence it reads before paint, so no fact leaves after it. */
function ApprovalCardSummaryLine(props: Readonly<{ summary: string; shown: boolean;
    onSummary: (summary: string | null) => void; style: React.ComponentProps<typeof Text>['style'] }>) {
    const { summary, onSummary } = props;
    React.useLayoutEffect(() => {
        onSummary(summary);
        return () => onSummary(null);
    }, [onSummary, summary]);
    return props.shown ? <Text style={props.style}>{summary}</Text> : null;
}

export const ApprovalPromptCard = React.memo(function ApprovalPromptCard(
    props: ApprovalPromptCardProps<ApprovalRequest | TargetActionApprovalRequestV1>,
) {
    if (isTargetActionApproval(props.approval)) return <TargetActionApprovalPromptCard {...props} approval={props.approval} />;
    if (props.confidentialTray && props.approval.actionId === SECRET_REQUEST_ACTION_ID_V1 && props.approval.status === 'open') {
        return <SessionSecretPromptCard key={props.artifact.id} {...props} approval={props.approval} confidentialTray={props.confidentialTray} />;
    }
    return <BuiltInApprovalPromptCard {...props} approval={props.approval} />;
});

const styles = StyleSheet.create((theme) => ({
    // Under its letter, which starts on the title's column.
    answerFootInline: { paddingLeft: HAPPIER_APPROVAL_PROMPT_MARK_COLUMN },
    headerAccessories: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    deliveryReceipt: {
        alignItems: 'flex-start',
        gap: theme.space.s8,
        marginBottom: theme.space.s8,
    },
    deliveryWords: {
        alignItems: 'flex-start',
        gap: theme.space.s2,
    },
    failureGroup: {
        gap: theme.space.s2,
        marginBottom: theme.space.s8,
    },
    previewText: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.text.secondary,
    },
    consentDecision: {
        gap: theme.space.s8,
    },
    // A running check offers only Cancel, on the decision row's trailing edge.
    checksFooter: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
    },
}));
