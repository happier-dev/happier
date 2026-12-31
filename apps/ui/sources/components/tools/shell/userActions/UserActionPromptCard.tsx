import { Typography } from '@/constants/Typography';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import { buildPermissionToolCallRoute, canOpenPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';

import { Text } from '@/components/ui/text/Text';
import { LazyToolInlineBody } from '@/components/tools/shell/views/LazyToolInlineBody';
import { buildPermissionPromptModel } from '@/components/tools/shell/permissions/presentation/buildPermissionPromptModel';
import { t } from '@/text';
import { PresentedQuestionRequest, type QuestionPresentation } from '@/components/tools/renderers/workflow/useQuestionForm';
import { QuestionStandsAlone } from '@/components/tools/renderers/workflow/QuestionCard';
import { Icon } from '@/components/ui/icons/Icon';
import type { PromptResponseOrigin } from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import {
    SessionActionConfirmationPromptCard,
} from './SessionActionConfirmationPromptCard';
import { isSessionActionConfirmationRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { isAnswerKeptForRequest, isQuestionAnsweredAfterResume, type TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';

export type QuestionWaits = Readonly<{
    askerName: string | null;
    onOpen?: () => void;
    /** What the place adds to the head: a way to fold the card at its title, controls at its end. */
    wrapTitle?: (title: React.ReactNode) => React.ReactNode;
    trailing?: React.ReactNode;
}>;

type UserActionPromptCardProps = PromptResponseOrigin & Readonly<{
    request: PendingPermissionRequest;
    location: PermissionToolCallMessageLocation | null;
    serverId?: string;
    session?: Session;
    metadata: Metadata | null;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    chrome?: 'card' | 'inline';
    questionPresentation?: QuestionPresentation;
    /** Who asks, where the place doesn't say it: the line under "Question" names them, in a row the line above the question does (a helper). Pressing the name opens their chat. */
    waits?: QuestionWaits;
    /** The foot holds a field for the person's own words; dismissing stands in the "…" (a Project's Overview). */
    answersInFoot?: boolean;
    /** Part of an Inbox row or of "Answer together", which already names the asker and says that this is a question. */
    inRow?: boolean;
    /** Why it stands here and wasn't answered for the person. */
    leftToYou?: string | null;
}>;

const ASKER_UNNAMED: QuestionWaits = Object.freeze({ askerName: null });

const GenericUserActionPromptCard = React.memo(function GenericUserActionPromptCard(props: UserActionPromptCardProps) {
    const { theme } = useUnistyles();
    const transcriptSource = useSessionTranscriptSource();
    const sourceInteraction = transcriptSource.useInteraction();
    const chrome = props.chrome ?? 'card';
    // Answered, and kept by the Home for the computer: the card no longer asks.
    const answerWaits = Boolean(transcriptSource.useWaitingAnswer?.(props.executionRun === undefined
        ? { id: props.request.id, turnId: props.request.turnId } : null));
    transcriptSource.useWaitingAnswersRead?.(props.executionRun === undefined && isAnswerKeptForRequest(sourceInteraction, props.request));

    const model = React.useMemo(() => {
        return buildPermissionPromptModel({ request: props.request, metadata: props.metadata, nowMs: Date.now() });
    }, [props.metadata, props.request]);
    const headerText = model.headerText;
    const [headerActions, setHeaderActions] = React.useState<React.ReactNode | null>(null);
    const presentedQuestion = React.useMemo(() => ({
        request: props.request,
        presentation: props.questionPresentation ?? 'surface',
        answersInFoot: props.answersInFoot,
        leftToYou: answerWaits ? null : props.leftToYou,
    } as const), [answerWaits, props.answersInFoot, props.leftToYou, props.request, props.questionPresentation]);

    const onViewTool = React.useCallback(() => {
        if (props.sessionId === undefined) return;
        transcriptSource.navigate?.(buildPermissionToolCallRoute({ sessionId: props.sessionId, serverId: props.serverId, location: props.location }));
    }, [props.location, props.sessionId, props.serverId, transcriptSource]);
    // A tool-call route is a Session transcript location; an Execution Run has none.
    const canOpenToolRoute = transcriptSource.navigate !== null && props.sessionId !== undefined && canOpenPermissionToolCallRoute(props.location);

    // Hooks are declared unconditionally above this point: a card that renders
    // inactive and later activates is the same instance, so its hook count must
    // not depend on this branch.
    if (props.canApprovePermissions === false && props.disabledReason === 'inactive' && !answerWaits
        && !isQuestionAnsweredAfterResume(sourceInteraction, props.request)) {
        return null;
    }

    const isQuestion = headerText.normalizedToolName === 'AskUserQuestion';
    // Nothing waits for someone who can't answer: the question's own line says why.
    // In the conversation the question is the card's own head (lab story 5): the asker is who speaks there.
    const speaksHere = isQuestion && props.questionPresentation === 'transcript';
    const waits = props.waits ?? (isQuestion && props.canApprovePermissions ? ASKER_UNNAMED : undefined);
    // A row says that an answer is awaited; a question that goes on says so itself, and then only the helper is named.
    const rowAwaits = props.request.questionV1?.mode !== 'continue' && props.request.currentHandler?.kind !== 'session';
    const helperName = props.waits?.askerName;
    const rowState = rowAwaits && helperName ? t('tools.askUserQuestion.trayAsks', { name: helperName })
        : rowAwaits && props.request.questionV1?.mode === 'wait' ? t('tools.askUserQuestion.trayWaits') : helperName;
    const title = <Text style={styles.title} numberOfLines={1}>{headerText.title}</Text>;

    return (
        <View testID="user-action-prompt-card" style={[styles.container, chrome === 'inline' || speaksHere ? styles.containerInline : null, speaksHere && styles.containerSpeaks]}>
            {speaksHere ? null : props.inRow && isQuestion ? (
                // The question itself says what it continues with; that an answer is awaited is said here.
                props.questionPresentation !== 'set' && rowState && !answerWaits ? (
                    <Text testID="user-action-prompt-card.waits.phrase" style={[styles.rowState, rowAwaits ? null : styles.rowStateQuiet]}>{rowState}</Text>
                ) : null
            ) : <View style={styles.header}>
                <View style={styles.icon}>
                    {/* A waiting question needs the person: its one mark of state is the attention ink. */}
                    <Icon name="chat-circle-dots" size={17} color={answerWaits ? theme.colors.text.secondary : theme.colors.state.attention.foreground} />
                </View>
                <View style={styles.headerText}>
                    {waits?.wrapTitle ? waits.wrapTitle(title) : title}
                    {/* A question's body states its title and prompt in full: the subline only says who waits on it. */}
                    {waits && !answerWaits ? (
                        // Short of room the words go on below the name.
                        <View testID="user-action-prompt-card.waits" style={styles.waits}>
                            {waits.askerName ? (
                                <Text testID="user-action-prompt-card.waits.asker" style={[styles.subtitle, styles.waitsAsker]} numberOfLines={1}
                                    {...(waits.onOpen ? { onPress: waits.onOpen, accessibilityRole: 'link' as const,
                                        accessibilityLabel: t('inbox.openSession', { session: waits.askerName }) } : {})}>
                                    {waits.askerName}
                                </Text>
                            ) : null}
                            <Text testID="user-action-prompt-card.waits.phrase" style={[styles.subtitle, styles.waitsPhrase]} numberOfLines={1}>
                                {waits.askerName
                                    ? t('tools.askUserQuestion.trayAsks', { name: '' }).trimStart()
                                    : t('tools.askUserQuestion.trayWaits')}
                            </Text>
                        </View>
                    ) : null}
                </View>
                {waits?.trailing}
                {canOpenToolRoute ? (
                    <Pressable
                        testID="user-action-prompt-view-tool"
                        onPress={onViewTool}
                        accessibilityRole="button"
                        accessibilityLabel={t('toolView.open')}
                        style={({ pressed }) => [styles.viewButton, pressed && styles.viewButtonPressed]}
                    >
                        <Icon name="arrow-square-out" size={16} color={theme.colors.text.secondary} />
                    </Pressable>
                ) : null}
                {headerActions ? <View style={styles.headerActions}>{headerActions}</View> : null}
            </View>}

            <View style={[styles.preview, chrome === 'card' || props.answersInFoot ? styles.previewCard : null, speaksHere && styles.previewSpeaks]}>
                <QuestionStandsAlone.Provider value={speaksHere}>
                <PresentedQuestionRequest.Provider value={presentedQuestion}>
                    <LazyToolInlineBody
                        mode="timeline"
                        tool={model.tool}
                        normalizedToolName={headerText.normalizedToolName}
                        metadata={props.metadata}
                        messages={[]}
                        sessionId={props.sessionId}
                        serverId={props.serverId}
                        session={props.session}
                        executionRun={props.executionRun}
                        interaction={{
                            canSendMessages: sourceInteraction.canSendMessages,
                            canApprovePermissions: props.canApprovePermissions,
                            permissionDisabledReason: props.disabledReason,
                        }}
                        detailLevel="full"
                        setHeaderActions={speaksHere ? undefined : setHeaderActions}
                    />
                </PresentedQuestionRequest.Provider>
                </QuestionStandsAlone.Provider>
            </View>
        </View>
    );
});

export const UserActionPromptCard = React.memo(function UserActionPromptCard(props: UserActionPromptCardProps) {
    // A Session Action confirmation is answered by its Session; it has no Execution Run form.
    if (props.sessionId !== undefined && isSessionActionConfirmationRequest(props.request)) {
        return (
            <SessionActionConfirmationPromptCard
                request={props.request}
                sessionId={props.sessionId}
                serverId={props.serverId}
                canApprovePermissions={props.canApprovePermissions}
                disabledReason={props.disabledReason}
                chrome={props.chrome}
            />
        );
    }
    return <GenericUserActionPromptCard {...props} />;
});

const styles = StyleSheet.create((theme) => ({
    // The card every group of rows stands on (`ResultSheet`), with the room of a card that is read.
    container: {
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.cardFill,
        overflow: 'hidden',
        paddingHorizontal: { xs: theme.space.s2, md: theme.space.s6 },
        paddingTop: { xs: 0, md: theme.space.s2 },
    },
    // The question brings its own card, whose shadow is not cut.
    containerSpeaks: {
        overflow: 'visible',
    },
    previewSpeaks: {
        paddingHorizontal: 0,
        paddingBottom: 0,
    },
    containerInline: {
        borderRadius: 0,
        borderWidth: 0,
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        paddingHorizontal: 0,
        paddingTop: 0,
    },
    rowState: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.state.attention.foreground,
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s4,
    },
    rowStateQuiet: {
        color: theme.colors.text.secondary,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s8,
    },
    icon: {
        width: 18,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerText: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    subtitle: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    waits: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s4,
    },
    waitsAsker: {
        flexShrink: 1,
        minWidth: 0,
    },
    waitsPhrase: {
        flexShrink: 0,
        maxWidth: '100%',
    },
    viewButton: {
        padding: theme.space.s6,
        borderRadius: 8,
    },
    viewButtonPressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    preview: {
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s12,
    },
    // The body's last section brings the room to the card's edge.
    previewCard: {
        paddingBottom: 0,
    },
}));
