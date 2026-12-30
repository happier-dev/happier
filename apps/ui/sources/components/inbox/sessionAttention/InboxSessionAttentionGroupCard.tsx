import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageRowDividerWidth, useHappierPageSection, HAPPIER_WORK_PAGE_ROW_METRICS, HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { useRouter } from 'expo-router';
import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';

import { readSessionPresentationControl, type SessionPresentationRecord,
    type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { readDisplayMachineIdForSession } from '@/sync/ops/sessionMachineTarget';
import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { UserActionPromptCard, type QuestionWaits } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { useHelperQuestionAskers } from '@/components/tools/shell/userActions/useHelperQuestionAskers';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { isSessionProcessLost } from '@/sync/domains/session/control/sessionStopHold';
import { deriveTranscriptInteractionFromSession, isQuestionAnsweredAfterResume } from '@/utils/sessions/deriveTranscriptInteraction';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { isInboxSessionStatusOnly, readInboxSessionTitle } from './inboxSessionPrivacy';
import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { InboxSessionAttentionHeader } from './InboxSessionAttentionHeader';
import { readQuickQuestion } from '@/activity/presentation/questionSummary';
import { useWhyQuestionsLeftToYou } from '@/components/inbox/lead/QuestionsLeftToYou';
import { InboxQuickQuestion } from '@/components/inbox/questions/InboxQuickQuestion';
import { InboxRowControls, useInboxRowSelection } from '@/components/inbox/InboxSelection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { SessionListIdentityDisplay } from '@/components/sessions/shell/SessionListIdentity';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionWaitingAnswerIds, withoutAnswered } from '@/components/sessions/transcript/source/waitingAnswers';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

const NO_REQUESTS: readonly PendingPermissionRequest[] = [];

function selectMachineDisplayName(machine: Machine | null): string | null {
    return getMachineDisplayName(machine);
}

export const InboxSessionAttentionGroupCard = React.memo(function InboxSessionAttentionGroupCard(props: Readonly<{
    session: SessionPresentationRecord;
    presentationSource?: SessionListPresentationSource;
    requestSession?: Session;
    serverId: string | null;
    identityDisplay: SessionListIdentityDisplay;
    connected: boolean;
    contextLine?: string | null;
    /** The surface is this Session's own place (a Project's Overview), so its computer isn't named again. */
    placeInHeader?: boolean;
    permissionRequests: readonly PendingPermissionRequest[];
    userActionRequests: readonly PendingPermissionRequest[];
    showDivider?: boolean;
    onBeforeNavigate?: () => void;
    /** The item open beside the list: its row is drawn selected. */
    selected?: boolean;
    /** Beside the Inbox's detail pane the header selects the Session there instead of leaving the Inbox. */
    onSelect?: () => void;
    /** State, age and menu of the row this card draws; the same ones the session row beside it shows. */
    row?: React.ComponentProps<typeof InboxSessionAttentionHeader>['row'];
}>) {
    // A displayed request card is a full control demand; overview/closed rows never enter here.
    const session = props.requestSession ?? readSessionPresentationControl({ record: props.session,
        serverId: props.serverId ?? props.presentationSource?.serverId,
        baseSession: props.presentationSource?.baseSession });
    const router = useRouter();
    const resumeAbort = React.useRef<AbortController | null>(null);
    // On the Inbox page the card is one of the sheet's rows: it draws the sheet's own full-width hairline.
    const pageSection = useHappierPageSection();
    // On a page's sheet or a Project's card the request is part of its row (lab `phone-P4`), not a card inside a card.
    const requestChrome = pageSection || props.placeInHeader ? 'inline' : undefined;
    const isRecordingVisible = useSessionRecordingVisibility();
    const recordingVisible = isRecordingVisible({ sessionId: session.id, serverId: props.serverId });
    const statusOnly = !recordingVisible || isInboxSessionStatusOnly(session, props.serverId);
    // While a set is being chosen, a press on an answer would send it: the answers rest, and the whole row is picked.
    const picked = useInboxRowSelection().isSelected;
    const whyLeftToYou = useWhyQuestionsLeftToYou();
    const pendingPrompt = React.useMemo(() => !statusOnly && props.requestSession ? {
        session: props.requestSession,
        requests: { permissionRequests: props.permissionRequests, userActionRequests: props.userActionRequests },
    } : undefined, [statusOnly, props.requestSession, props.permissionRequests, props.userActionRequests]);
    const ownerMetadata = statusOnly ? null : readSessionOwnerMetadataView(session);
    const machineId = statusOnly ? '' : readDisplayMachineIdForSession({
        // Qualified cards already carry their exact Home metadata. A bare-id store lookup
        // could substitute the active Home's same-id Session.
        sessionId: props.serverId ? null : session.id,
        metadata: ownerMetadata,
    });
    const machineLabel = useServerScopedMachine(
        props.serverId,
        statusOnly ? '' : machineId,
        selectMachineDisplayName,
    );
    const sessionServerId = props.serverId ?? props.presentationSource?.serverId;
    const { machineAway } = useSessionMachineAway(session.id, sessionServerId, session);
    const processLost = isSessionProcessLost(session);
    const transcriptInteraction = React.useMemo(() => {
        return deriveTranscriptInteractionFromSession({
            access: session.access,
            active: session.active,
            presence: session.presence,
            processLost,
        }, machineAway ? 'unreachable' : undefined);
    }, [machineAway, processLost, session.access, session.active, session.presence]);
    const openSession = React.useCallback(() => {
        props.onBeforeNavigate?.();
        router.push(createActivitySurfaceSessionRoute(session.id, sessionServerId));
    }, [props.onBeforeNavigate, sessionServerId, session.id, router]);
    const inactive = !statusOnly && transcriptInteraction.permissionDisabledReason === 'inactive';
    const questions = inactive ? props.userActionRequests.filter(request => isQuestionAnsweredAfterResume(transcriptInteraction, request)) : NO_REQUESTS;
    // Another Home may hold a Session of the same ID: only this row's own Home and Account say what it keeps.
    const { binding } = useServerCredentialAccountScopeBinding(questions.length > 0 ? sessionServerId : null);
    const answeredIds = useSessionWaitingAnswerIds(session.id, questions, sessionServerId ? binding?.scope ?? null : undefined);
    const openRequests = (session.pendingPermissionRequestCount ?? 0) + (session.pendingUserActionRequestCount ?? 0);
    const stoppedWithPendingRequests = inactive && questions.length === 0
        && (props.permissionRequests.length > 0 || props.userActionRequests.length > 0);
    // Its requests are read and none can be answered (a plan), or all are answered: only a resume goes on from here.
    const onlyResumeGoesOn = inactive && !stoppedWithPendingRequests && session.agentState != null && openRequests > 0
        && withoutAnswered(questions, answeredIds).length === 0;
    const offersResume = stoppedWithPendingRequests || onlyResumeGoesOn;
    // On an Overview a question is a card of its own (lab story 6): its head says who asks, so no row above it does.
    const questionLeads = props.placeInHeader === true && !pageSection && !statusOnly && !offersResume
        && props.permissionRequests.length === 0 && props.userActionRequests.length > 0;
    const activeServerId = useActiveServerSnapshot(offersResume && !sessionServerId).serverId;
    const resumeServerId = sessionServerId ?? activeServerId;
    React.useEffect(() => () => resumeAbort.current?.abort(), [resumeServerId, session.id]);
    const { execute } = useMountedActionExecution(offersResume ? resumeServerId : null);
    const [resumeFailureMessage, setResumeFailureMessage] = React.useState<string | null>(null);
    // Returned to `RoundButton`'s `action`, whose shared pending lifecycle marks the
    // control busy and refuses a second press until this settles.
    const resumeStoppedSession = React.useCallback(async () => {
        setResumeFailureMessage(null);
        resumeAbort.current?.abort();
        const abort = new AbortController();
        resumeAbort.current = abort;
        try {
            const result = await execute(SESSION_OPEN_ACTION_ID_V1, {
                sessionId: session.id, serverId: resumeServerId, intent: 'resume',
            }, { signal: abort.signal });
            if (abort.signal.aborted) return;
            if (!result.ok) {
                const fallback = t('session.resumeFailed');
                const presentation = resolveResumeFailurePresentation(result, fallback);
                setResumeFailureMessage(resolveActionExecutionErrorMessage(result,
                    'message' in presentation ? presentation.message : fallback, { closedCodesOnly: true }));
                return;
            }
            openSession();
        } catch (error) {
            if (!abort.signal.aborted) setResumeFailureMessage(resolveActionExecutionErrorMessage(error,
                t('session.resumeFailed'), { closedCodesOnly: true }));
        }
    }, [execute, openSession, resumeServerId, session.id]);

    const sessionTitle = readInboxSessionTitle(session, props.serverId);
    const openAsker = props.onSelect ?? openSession;
    // A helper's question names the helper. Its Session stands in the row above; without that row, beside "Question".
    const helperAskers = useHelperQuestionAskers({ sessionId: session.id, serverId: sessionServerId, requests: statusOnly ? NO_REQUESTS : props.userActionRequests });
    const { canApprovePermissions } = transcriptInteraction;
    const waitsById = React.useMemo(() => new Map(props.userActionRequests.map((request): [string, QuestionWaits | undefined] => {
        const helperName = helperAskers.get(request.id);
        if (helperName === undefined) return [request.id, questionLeads ? { askerName: sessionTitle, onOpen: openAsker } : undefined];
        if (!questionLeads) return [request.id, canApprovePermissions ? { askerName: helperName } : undefined];
        return [request.id, { askerName: helperName, wrapTitle: (title) => (
            <View style={styles.titleWithSession}>
                {title}
                <Text testID="inbox.session_attention.asker_session" style={styles.askerSession} numberOfLines={1} onPress={openAsker}
                    accessibilityRole="link" accessibilityLabel={t('inbox.openSession', { session: sessionTitle })}>
                    {`· ${sessionTitle}`}
                </Text>
            </View>
        ) }];
    })), [canApprovePermissions, helperAskers, openAsker, props.userActionRequests, questionLeads, sessionTitle]);

    return (
        // Its requests are answered in Inbox → Needs you, which then moves on to the next item.
        <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={props.serverId} interaction={transcriptInteraction}
            answerSurface="needs_you" pendingPrompt={pendingPrompt}>
        <View testID={`inbox.session_attention.${session.id}`} style={picked ? styles.picked : null}>
            {questionLeads ? null : <InboxSessionAttentionHeader
                session={session}
                serverId={props.serverId}
                identityDisplay={props.identityDisplay}
                connected={props.connected}
                sessionTitle={sessionTitle}
                machineLabel={statusOnly || props.placeInHeader ? null : machineLabel}
                pathLabel={recordingVisible ? props.contextLine ?? null : null}
                onOpenSession={props.onSelect ?? openSession}
                selected={props.selected}
                hostFill={picked}
                row={props.row}
            />}

            {/* A card whose requests cannot be shown yet is its header row alone, with no empty band under it. */}
            {offersResume || (!statusOnly && (props.permissionRequests.length > 0 || props.userActionRequests.length > 0)) ? (
            <InboxRowControls><View testID="inbox.session_attention.requests" style={[styles.items, pageSection ? styles.pageSheetItems : questionLeads ? styles.leadingQuestion : props.placeInHeader ? styles.paneRowItems : null]}>
                {offersResume ? (
                    <View testID="inbox.session_attention.stopped" style={[styles.stoppedRow, pageSection ? styles.pageStoppedRow : null]}>
                        <Text style={styles.stoppedText}>{t(onlyResumeGoesOn ? 'errors.sessionNotRunning' : 'inbox.stoppedResumeToAnswer')}</Text>
                        <RoundButton
                            testID="inbox.session_attention.resume"
                            size="small"
                            display="secondary"
                            title={t('session.pendingActivation.actions.resume')}
                            accessibilityLabel={t('session.pendingActivation.actions.resume')}
                            action={resumeStoppedSession}
                            style={styles.resumeButton}
                        />
                        {resumeFailureMessage ? <Text testID="inbox.session_attention.resume_error" style={styles.errorText}>{resumeFailureMessage}</Text> : null}
                    </View>
                ) : null}
                {(statusOnly || stoppedWithPendingRequests ? [] : props.permissionRequests).map((request) => (
                    <PermissionPromptCard
                        key={request.id}
                        request={request}
                        location={null}
                        sessionId={session.id}
                        serverId={props.serverId ?? undefined}
                        metadata={ownerMetadata}
                        canApprovePermissions={transcriptInteraction.canApprovePermissions}
                        disabledReason={transcriptInteraction.permissionDisabledReason}
                        chrome={requestChrome}
                    />
                ))}

                {(statusOnly || stoppedWithPendingRequests ? [] : props.userActionRequests).map((request) => pageSection && transcriptInteraction.canApprovePermissions
                    && request.currentHandler?.kind !== 'session' && readQuickQuestion(request) ? (
                    <View key={request.id} style={styles.quickQuestion}>
                        <InboxQuickQuestion helperName={helperAskers.get(request.id)} leftToYou={whyLeftToYou(request)} request={request} sessionId={session.id} session={session} serverId={sessionServerId ?? null} />
                    </View>
                ) : (
                    <UserActionPromptCard
                        session={session}
                        key={request.id}
                        leftToYou={whyLeftToYou(request)}
                        request={request}
                        location={null}
                        sessionId={session.id}
                        serverId={props.serverId ?? undefined}
                        metadata={ownerMetadata}
                        canApprovePermissions={transcriptInteraction.canApprovePermissions}
                        disabledReason={transcriptInteraction.permissionDisabledReason}
                        chrome={requestChrome}
                        inRow={pageSection !== null}
                        answersInFoot={questionLeads}
                        waits={waitsById.get(request.id)}
                    />
                ))}
            </View></InboxRowControls>
            ) : null}
            {props.showDivider ? (
                <View style={pageSection
                    ? { height: happierPageRowDividerWidth(), backgroundColor: pageSection.rowDividerColor }
                    : styles.divider} />
            ) : null}
        </View>
        </AppSessionTranscriptSourceProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    picked: { backgroundColor: theme.colors.surface.selected, borderRadius: 10 },
    items: {
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        paddingBottom: theme.space.s16,
    },
    // In a page sheet the row's requests are part of the row (lab `phone-P4`): their inline prompt's own
    // icon column (the approval chrome's medium inset) lands on the row's text column.
    pageSheetItems: {
        paddingLeft: HAPPIER_WORK_PAGE_ROW_METRICS.textInsetPx - theme.space.s12,
        paddingRight: Math.max(0, HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx - theme.space.s12),
        // The inline prompt closes with its own inset; a second one would leave a band under the decision.
        paddingBottom: 0,
    },
    // The same on a compact row, on the row's own edges: a phone needs the width for the answer's buttons.
    paneRowItems: { paddingHorizontal: Math.max(0, HAPPIER_WORK_PANE_METRICS.rowInsetPx - theme.space.s12), paddingBottom: 0 },
    // With the inline prompt's own 12 these are the card's edges.
    leadingQuestion: { paddingHorizontal: { xs: theme.space.s2, md: theme.space.s6 }, paddingTop: { xs: 0, md: theme.space.s2 }, paddingBottom: 0 },
    titleWithSession: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s4 },
    askerSession: { ...Typography.variant('body'), color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0 },
    // On the row's text column, as an inline prompt's own words are.
    quickQuestion: { paddingLeft: theme.space.s12, paddingRight: theme.space.s12, paddingBottom: theme.space.s16 },
    stoppedRow: { gap: theme.space.s8, minHeight: 44 },
    // On the row's text column too.
    pageStoppedRow: { paddingHorizontal: theme.space.s12 },
    stoppedText: { color: theme.colors.text.secondary, ...Typography.variant('label', 'regular') },
    resumeButton: { alignSelf: 'flex-start' },
    errorText: { color: theme.colors.status.error, ...Typography.variant('label', 'regular') },
    divider: {
        height: 1,
        marginLeft: theme.space.s16,
        backgroundColor: theme.colors.border.default,
    },
}));
