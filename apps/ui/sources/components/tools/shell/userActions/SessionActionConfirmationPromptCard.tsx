import * as React from 'react';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { View } from 'react-native';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { StyleSheet } from 'react-native-unistyles';

import { ApprovalDecisionFooter } from '@/components/tools/shell/approvals/ApprovalDecisionFooter';
import { ApprovalPromptChrome } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { Text } from '@/components/ui/text/Text';
import { alertApprovalFailure } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptRetainedAnswer } from '@/components/sessions/transcript/source/waitingAnswers';
import { t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { isAnswerKeptForRequest, requestWaitsForMachine, type TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { SleepingComputerNotice } from '@/components/tools/shell/permissions/SleepingComputerNotice';
import { PermissionAnswerWaitingNotice } from '@/components/tools/shell/permissions/PermissionAnswerWaitingNotice';
import { markTranscriptPromptAnswered } from '@/components/tools/shell/permissions/usePendingPromptPrimaryFocus';
import { isSessionActionConfirmationRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';

type ActionConfirmationPresentation = Readonly<{
    actionTitle: string;
    previewSummary: string | null;
    turnId: string;
    isCurrentTarget: boolean;
}>;

function readNonEmptyString(record: Readonly<Record<string, unknown>>, key: string): string | null {
    const value = record[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readPreviewSummary(preview: unknown): string | null {
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return null;
    return readNonEmptyString(preview as Readonly<Record<string, unknown>>, 'summary');
}

function buildPresentation(
    request: PendingPermissionRequest,
    currentSessionId: string,
): ActionConfirmationPresentation | null {
    if (!isSessionActionConfirmationRequest(request)) return null;
    if (!request.arguments || typeof request.arguments !== 'object' || Array.isArray(request.arguments)) return null;
    const args = request.arguments as Readonly<Record<string, unknown>>;
    const actionId = readNonEmptyString(args, 'actionId');
    const targetSessionId = readNonEmptyString(args, 'sessionId');
    const turnId = readNonEmptyString(args, 'turnId');
    if (!actionId || !targetSessionId || !turnId) return null;

    const parsedActionId = ActionIdSchema.safeParse(actionId);
    const actionTitle = parsedActionId.success ? resolveActionTitle(parsedActionId.data, getActionSpec(parsedActionId.data)) : actionId;

    return {
        actionTitle,
        previewSummary: readPreviewSummary(args.preview),
        turnId,
        isCurrentTarget:
            targetSessionId === currentSessionId
            && request.turnId === turnId
            && parsedActionId.success,
    };
}

export const SessionActionConfirmationPromptCard = React.memo(function SessionActionConfirmationPromptCard(props: Readonly<{
    request: PendingPermissionRequest;
    sessionId: string;
    serverId?: string;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    /** Somebody already answered the request, so this person's own answer came too late. */
    answered?: boolean;
    chrome?: 'card' | 'inline';
}>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const actions = source.actions;
    const accountId = source.useAuthorship().viewerScope?.accountId;
    const presentation = React.useMemo(
        () => buildPresentation(props.request, source.sessionId),
        [props.request, source.sessionId],
    );
    const answerRequest = {
        id: props.request.id,
        turnId: presentation?.turnId ?? props.request.turnId,
        createdAt: pendingRequestOccurrenceFacts(props.request).requestCreatedAt,
    };
    const waitingAnswer = source.useWaitingAnswer?.(answerRequest) ?? null;
    const retainedAnswer = useTranscriptRetainedAnswer(source, answerRequest);
    const unsentAnswer = !waitingAnswer && retainedAnswer?.state === 'notSent' ? retainedAnswer.answer : null;
    const keptAnswer = waitingAnswer ?? unsentAnswer;
    source.useWaitingAnswersRead?.(isAnswerKeptForRequest(interaction, { ...props.request, turnId: presentation?.turnId ?? props.request.turnId }));
    const sleepingComputer = source.useSleepingComputer?.(interaction.machineOffline === true && !waitingAnswer) ?? null;
    const [isDeciding, setIsDeciding] = React.useState(false);
    const decisionInFlightRef = React.useRef(false);
    const chrome = props.chrome ?? 'card';
    const waitsForMachine = requestWaitsForMachine(interaction, { ...props.request, turnId: presentation?.turnId ?? props.request.turnId });
    const disabled = actions === null || !interaction.canApprovePermissions || !props.canApprovePermissions || Boolean(props.disabledReason) || waitsForMachine;
    const answersHeld = source.useAnswersHeld?.(!disabled && !keptAnswer) === true;

    const decide = React.useCallback(async (decision: 'approve' | 'reject') => {
        if (decisionInFlightRef.current || disabled || answersHeld || !actions) return;
        decisionInFlightRef.current = true;
        setIsDeciding(true);
        try {
            const turnId = presentation?.turnId ?? props.request.turnId;
            const requestCreatedAt = pendingRequestOccurrenceFacts(props.request).requestCreatedAt;
            if (decision === 'approve') {
                if (!presentation?.isCurrentTarget) return;
                await actions.respondToPermission({ id: props.request.id, approved: true, decision: 'approved', turnId, requestCreatedAt });
            } else {
                await actions.respondToPermission({ id: props.request.id, approved: false, decision: 'denied', turnId, requestCreatedAt });
            }
            markTranscriptPromptAnswered(source, props.request.id, { ...pendingRequestOccurrenceFacts(props.request), accountId });
        } catch (error) {
            alertApprovalFailure(error);
        } finally {
            decisionInFlightRef.current = false;
            setIsDeciding(false);
        }
    }, [actions, answersHeld, disabled, presentation, props.request, accountId, source]);

    if (props.disabledReason === 'inactive' && !keptAnswer) return null;

    return (
        <ApprovalPromptChrome
            testID="action-confirmation-prompt-card"
            accessibilityRole="summary"
            chrome={chrome}
            tone={keptAnswer ? 'neutral' : 'attention'}
            title={presentation?.actionTitle ?? t('approvals.unsafeDetailsTitle')}
            subtitle={t('actionConfirmations.requestedByAgent')}
            footer={keptAnswer ? (
                <PermissionAnswerWaitingNotice testIDPrefix="action-confirmation"
                    loading={keptAnswer === 'loading'} notSent={!unsentAnswer ? undefined : props.answered ? 'overtaken' : 'ended'}
                    answer={keptAnswer === 'loading' ? undefined : t(keptAnswer.approved ? 'common.yes' : 'notifications.actions.deny')} />
            ) : (
                <>
                {interaction.machineOffline && !disabled ? <SleepingComputerNotice computer={sleepingComputer} testIDPrefix="action-confirmation" /> : null}
                <ApprovalDecisionFooter
                    requestId={props.request.id}
                    testIDPrefix="action-confirmation"
                    disabled={disabled || answersHeld}
                    disabledReason={props.disabledReason ?? (waitsForMachine ? 'machineAway' : undefined)}
                    approveDisabled={!presentation?.isCurrentTarget}
                    isDeciding={isDeciding}
                    onApprove={() => { void decide('approve'); }}
                    onReject={() => { void decide('reject'); }}
                />
                </>
            )}
        >
            <View style={styles.details}>
                {presentation ? (
                    presentation.previewSummary ? <Text style={styles.preview}>{presentation.previewSummary}</Text> : null
                ) : (
                    <Text style={styles.preview}>{t('approvals.unsafeDetailsBody')}</Text>
                )}
                <Text style={styles.consequence}>{t('actionConfirmations.oneShotConsequence')}</Text>
            </View>
        </ApprovalPromptChrome>
    );
});

const styles = StyleSheet.create((theme) => ({
    details: {
        gap: theme.space.s4,
    },
    preview: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.text.secondary,
    },
    consequence: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.text.secondary,
    },
}));
