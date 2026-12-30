import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { usePendingNavigationLanding, type PendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { ScrollEdgeIndicators } from '@/components/ui/scroll/ScrollEdgeIndicators';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { HappierPressable, resolveHappierFactsRevealOffset } from '@happier-dev/plugin-ui/presentation';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { InlineQuestionSet, QuestionSendBar, useInlineQuestionSendGroup, useQuestionGroupSending, type ComposerQuestionReply, type ComposerOwnAnswer } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { useHoldInComposerTray } from '@/components/tools/shell/permissions/composerTrayHolds';
const LazyApprovalPromptCard = React.lazy(() =>
    import('@/components/tools/shell/approvals/ApprovalPromptCard').then((module) => ({
        default: module.ApprovalPromptCard,
    })),
);
import { ApprovalPromptRoomContext, resolveApprovalPromptTrayMaxHeight, shareApprovalPromptRoom, type ApprovalPromptCardHeights, type ApprovalPromptFactsWindow, type ApprovalPromptRoom } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { Typography } from '@/constants/Typography';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import type { Metadata } from '@happier-dev/session-core/state';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { OpenApprovalAttentionArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { isPendingRequestAnswerableHere, isQuestionAnsweredAfterResume, requestWaitsForMachine, shouldShowSessionRuntimePrompts, type TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { isLeftBehindWithoutCall } from '@/components/approvals/approvalLeftBehind';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { useSessionRunningExecutionRuns } from '@/hooks/session/useSessionRunningExecutionRuns';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';

type AttentionRequest =
    | Readonly<{ kind: 'permission'; request: PendingPermissionRequest }>
    // Waiting questions share one fixed decision whether the tray has a single Submit or a grouped Send.
    | Readonly<{ kind: 'questions'; requests: readonly PendingPermissionRequest[] }>
    | Readonly<{ kind: 'approval'; request: OpenApprovalAttentionArtifactForSession }>;

const NO_ATTENTION_REQUESTS: readonly AttentionRequest[] = Object.freeze([]);
const NO_PENDING_REQUESTS: readonly PendingPermissionRequest[] = Object.freeze([]);
const NO_APPROVAL_REQUESTS: readonly OpenApprovalAttentionArtifactForSession[] = Object.freeze([]);
const NO_COMMANDS: readonly CurrentUiContextLocalCommand[] = Object.freeze([]);
const EARLIER_FAILURES_COMMAND = 'earlierFailures';

/** A request still waiting for the person's decision; the rest are settled failures kept until dismissed. */
function isPendingAttentionRequest(request: AttentionRequest): boolean {
    return request.kind !== 'approval' || request.request.approval.status === 'open';
}

function getAttentionRequestKey(request: AttentionRequest): string {
    switch (request.kind) {
        case 'permission':
            return request.request.id;
        case 'questions':
            return 'questions';
        case 'approval':
            return `approval:${request.request.artifact.id}`;
    }
}

/** Whether this is the entry a notice, Next or an Inbox row was opened for. */
function holdsLanding(item: AttentionRequest, landing: PendingNavigationLanding): boolean {
    if (item.kind === 'approval') return item.request.artifact.id === landing.requestId;
    return (item.kind === 'questions' ? item.requests : [item.request]).some((request) => matchesPendingRequestOccurrence(landing.occurrence,
        { ...landing.address, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }));
}

// The tray's own spacing, which the requests' shared height leaves room for so the cards fit without a scroll.
const TRAY_BOTTOM_INSET_PX = 2;
const TRAY_DIVIDER_PX = 1;

const stylesheet = StyleSheet.create((theme) => ({
    permissionRequestTitle: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta', 'semiBold'),
    },
    // The tray caps the composer: the top of the same shell (its radius and rim are the panel's), one calm neutral
    // step off the composer body and one hairline above the input, no tint or shadow. Only the request's lock glyph is amber.
    chrome: {
        borderBottomWidth: TRAY_DIVIDER_PX,
        borderBottomColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.tray,
        overflow: 'hidden',
    },
    pager: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderTopWidth: TRAY_DIVIDER_PX,
        borderTopColor: theme.colors.border.subtle,
    },
    pagerPosition: {
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
    },
    divider: {
        height: TRAY_DIVIDER_PX,
        backgroundColor: theme.colors.border.subtle,
        opacity: 1,
    },
    // Folded failures sit above the pending requests on screen but after them in reading and focus order.
    pendingFirst: {
        flexDirection: 'column-reverse',
    },
    earlierFailures: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        minHeight: 32,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s4,
        borderBottomWidth: TRAY_DIVIDER_PX,
        borderBottomColor: theme.colors.border.subtle,
    },
    earlierFailuresPressed: {
        opacity: 0.6,
    },
    earlierFailuresLabel: {
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.secondary,
    },
    earlierFailuresToggle: {
        color: theme.colors.text.primary,
    },
}));

type AgentInputPermissionRequestsProps = Readonly<{
    sessionId: string;
    serverId?: string;
    permissionRequests: readonly PendingPermissionRequest[];
    questionRequests?: readonly PendingPermissionRequest[];
    onComposerQuestionReplyChange?: (reply: ComposerQuestionReply | null) => void;
    /** The message field takes the one question's own words. */
    composerAnswer?: ComposerOwnAnswer;
    approvalRequests?: readonly OpenApprovalAttentionArtifactForSession[];
    confidentialSendInProgress?: boolean;
    onConfidentialSend?: (request: OpenApprovalAttentionArtifactForSession, phase: 'sending' | 'settled' | 'dismissed') => void;
    permissionLocationsById: ReadonlyMap<string, PermissionToolCallMessageLocation | null>;
    approvalLocationsByArtifactId?: ReadonlyMap<string, PermissionToolCallMessageLocation | null>;
    metadata: Metadata | null;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    maxHeightPx: number;
    /** The room the rest of the composer leaves; the tray grows into it to keep its decisions whole. Null until measured. */
    maxHeightCeilingPx?: number | null;
    onContentSizeChange: (width: number, height: number) => void;
    onLayout: (event: LayoutChangeEvent) => void;
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    fadeVisibility?: Readonly<{ top?: boolean; bottom?: boolean }>;
}>;

type AgentInputPermissionRequestsBodyProps = AgentInputPermissionRequestsProps & Readonly<{
    questionRequests: readonly PendingPermissionRequest[];
    approvalRequests: readonly OpenApprovalAttentionArtifactForSession[];
}>;

export const AgentInputPermissionRequests = React.memo(function AgentInputPermissionRequests(props: AgentInputPermissionRequestsProps) {
    const showRuntimePrompts = shouldShowSessionRuntimePrompts(props.disabledReason);
    const permissionRequests = showRuntimePrompts ? props.permissionRequests : NO_PENDING_REQUESTS;
    const { processLost } = useSessionTranscriptSource().useInteraction();
    const questionRequests = React.useMemo(() => {
        const requests = props.questionRequests ?? NO_PENDING_REQUESTS;
        return showRuntimePrompts ? requests : requests.filter(request => isQuestionAnsweredAfterResume({ processLost }, request));
    }, [processLost, showRuntimePrompts, props.questionRequests]);
    const approvalRequests = props.approvalRequests ?? NO_APPROVAL_REQUESTS;
    if (permissionRequests.length === 0 && questionRequests.length === 0 && approvalRequests.length === 0) {
        return null;
    }
    return (
        <AgentInputPermissionRequestsBody
            {...props}
            permissionRequests={permissionRequests}
            questionRequests={questionRequests}
            approvalRequests={approvalRequests}
        />
    );
});

const AgentInputPermissionRequestsBody = React.memo(function AgentInputPermissionRequestsBody(props: AgentInputPermissionRequestsBodyProps) {
    const styles = stylesheet;
    const { theme } = useUnistyles();

    const { permissionRequests, questionRequests, approvalRequests } = props;
    const attentionRequests = React.useMemo<AttentionRequest[]>(() => [
        ...(questionRequests.length > 0
            ? [{ kind: 'questions' as const, requests: questionRequests }]
            : []),
        ...permissionRequests.map((request) => ({ kind: 'permission' as const, request })),
        ...approvalRequests.map((request) => ({ kind: 'approval' as const, request })),
    ], [approvalRequests, permissionRequests, questionRequests]);
    // A pending request is the one thing the person must act on. While one waits, the failures settled before it
    // fold into one quiet row so its decision has the tray; they stay in the transcript where they happened, and
    // the tray lists them only when the person asks. With nothing pending, the failures are the tray, as before.
    const { pendingRequests, foldedFailures } = React.useMemo(() => {
        const pending = attentionRequests.filter(isPendingAttentionRequest);
        if (pending.length === 0 || pending.length === attentionRequests.length) {
            return { pendingRequests: attentionRequests, foldedFailures: NO_ATTENTION_REQUESTS };
        }
        return { pendingRequests: pending, foldedFailures: attentionRequests.filter((item) => !isPendingAttentionRequest(item)
            // An answered request that only needs one more press is no failure; it comes back once nothing waits.
            && !(item.kind === 'approval' && !('kind' in item.request.approval) && isLeftBehindWithoutCall(item.request.approval)
                && readApprovalExecutionFailure(item.request.approval) === null)) };
    }, [attentionRequests]);
    // The calls' transcript rows say "Answering below" only while this tray holds their exact request, and not while
    // it can only be refused here until the computer is back.
    const interaction = useSessionTranscriptSource().useInteraction();
    const heldRequestIds = React.useMemo(() => pendingRequests.flatMap((item) => item.kind === 'approval'
        ? item.request.approval.status === 'open' ? [item.request.artifact.id] : []
        : (item.kind === 'permission' ? [item.request] : item.requests)
            .filter((request) => !requestWaitsForMachine(interaction, request)).map((request) => request.id)), [interaction, pendingRequests]);
    useHoldInComposerTray(props.sessionId, heldRequestIds);
    // Shown for the requests now pending; a new request folds them again.
    const pendingKey = pendingRequests.map(getAttentionRequestKey).join('|');
    const [failuresShownFor, setFailuresShownFor] = React.useState<string | null>(null);
    const failuresShown = foldedFailures.length > 0 && failuresShownFor === pendingKey;
    const earlierFailuresLabel = t('approvals.earlierFailures', { count: foldedFailures.length });
    // Showing the failures puts them above the pending request; the tray then scrolls back to the request once,
    // so its decision stays in view in a short tray. Later layouts leave the person's own scroll alone.
    const trayScrollRef = React.useRef<ScrollView>(null);
    const revealPendingOnLayout = React.useRef(false);
    // The folded failures' disclosure is the composer's current-context command, so an agent can show or hide them as
    // the row does; the row's press runs the same command. Transient view state only: it decides no approval.
    const earlierFailuresCommands = useCurrentUiContextLocalCommands(React.useMemo(() => foldedFailures.length === 0 ? NO_COMMANDS : [{
        key: EARLIER_FAILURES_COMMAND,
        title: earlierFailuresLabel,
        description: 'composer.attentionRequests.earlierFailures: show ({ shown: true }) or hide ({ shown: false }) the earlier failed actions folded above the pending request.',
        invoke: (input) => {
            if (!isJsonObject(input) || typeof input.shown !== 'boolean') return false;
            revealPendingOnLayout.current = input.shown;
            setFailuresShownFor(input.shown ? pendingKey : null);
        },
    }], [earlierFailuresLabel, foldedFailures.length, pendingKey]), { contextKey: 'composer.attentionRequests', unbound: 'local' });
    const shownFailures = failuresShown ? foldedFailures : NO_ATTENTION_REQUESTS;
    // Waiting requests show one at a time, whole, with a pager to the others, so a stack of them never takes the
    // screen from the transcript nor slips a card under the input. Deciding one shows the one that takes its place.
    const [current, setCurrent] = React.useState<Readonly<{ key: string; index: number }> | null>(null);
    // Opened for one exact request: the tray turns to it once, then paging is the person's own.
    const address = normalizeSessionAddress(props.serverId, props.sessionId);
    const pendingLanding = usePendingNavigationLanding(address);
    const landing = pendingLanding?.state === 'pending' ? pendingLanding : null;
    const landedIndex = landing ? pendingRequests.findIndex((item) => holdsLanding(item, landing)) : -1;
    const landedItem = pendingRequests[landedIndex];
    const [turnedTo, setTurnedTo] = React.useState<number | null>(null);
    if (landing && landedItem && landing.token !== turnedTo && !props.confidentialSendInProgress) {
        setTurnedTo(landing.token);
        setCurrent({ key: getAttentionRequestKey(landedItem), index: landedIndex });
    }
    const oneAtATime = pendingRequests.length > 1 && pendingRequests.every(isPendingAttentionRequest);
    const currentIndex = (() => {
        if (!oneAtATime || !current) return 0;
        const held = pendingRequests.findIndex((item) => getAttentionRequestKey(item) === current.key);
        return held >= 0 ? held : Math.min(current.index, pendingRequests.length - 1);
    })();
    const shownPending = oneAtATime ? pendingRequests.slice(currentIndex, currentIndex + 1) : pendingRequests;
    const shownRequests = shownFailures.length > 0 ? [...shownPending, ...shownFailures] : shownPending;
    const showRequestAt = React.useCallback((index: number) => {
        const item = pendingRequests[index];
        if (item) setCurrent({ key: getAttentionRequestKey(item), index });
    }, [pendingRequests]);
    // The folded row takes its own height from the room the composer leaves the tray.
    const [earlierFailuresRowPx, setEarlierFailuresRowPx] = React.useState(0);
    const foldRowPx = foldedFailures.length > 0 ? earlierFailuresRowPx : 0;
    const onEarlierFailuresLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        setEarlierFailuresRowPx((previous) => previous === height ? previous : height);
    }, []);
    // The set's one Send stands in the tray's fixed foot, where the pager is, so it never scrolls away from its questions.
    const questionSet = shownPending.find((item) => item.kind === 'questions');
    const questionSendGroup = useInlineQuestionSendGroup(questionSet !== undefined);
    // A set stays a set while its Send runs, as each accepted answer leaves the pending list. The one question left
    // after that is asked like any single one, so the message field answers it too.
    const questionsSending = useQuestionGroupSending(questionSendGroup);
    const [questionSetShown, setQuestionSetShown] = React.useState(questionRequests.length > 1);
    const showsQuestionSet = questionRequests.length > 1 || (questionSetShown && questionsSending && questionRequests.length > 0);
    if (showsQuestionSet !== questionSetShown) setQuestionSetShown(showsQuestionSet);
    const composerQuestionReply = questionSet && !showsQuestionSet ? questionSendGroup : null;
    const { onComposerQuestionReplyChange } = props;
    React.useLayoutEffect(() => {
        if (!composerQuestionReply || !onComposerQuestionReplyChange) return;
        onComposerQuestionReplyChange(composerQuestionReply);
        return () => onComposerQuestionReplyChange(null);
    }, [composerQuestionReply, onComposerQuestionReplyChange]);
    const [questionSendPx, setQuestionSendPx] = React.useState(0);
    const onQuestionSendLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        setQuestionSendPx((previous) => previous === height ? previous : height);
    }, []);
    // Sent answers stand in the conversation, so the tray shows the next question from its start; anything else is said at its end.
    const revealQuestionResults = React.useCallback((allSent: boolean) => {
        if (allSent) trayScrollRef.current?.scrollTo({ y: 0, animated: false });
        else trayScrollRef.current?.scrollToEnd({ animated: false });
    }, []);
    const fixedRowsPx = foldRowPx + (questionSendGroup ? questionSendPx : 0);
    // The requests share the tray: each card reports the height it wants, and the room is divided so every
    // card's decision is in view at once (the shortest keep their height; the rest split what is left).
    const [cardHeights, setCardHeights] = React.useState<ReadonlyMap<string, ApprovalPromptCardHeights>>(() => new Map());
    // A small page is worked in and pictures are compared, not only read: they get all the composer leaves.
    const showsLargeQuestion = React.useMemo(() => shownRequests.some((item) => item.kind === 'questions'
        && item.requests.some((request) => normalizeAskUserQuestionInput(request.arguments)?.questions
            .some((question) => question.page || question.options.some((option) => option.picture)))), [shownRequests]);
    // The tray grows to hold every shown card's head and decision whole, with the field a request asks for and the
    // consent it needs, within what the composer leaves.
    const trayMaxHeightPx = React.useMemo(() => {
        let decisionsPx: number | null = null;
        if (cardHeights.size === shownRequests.length && shownRequests.length > 0) {
            decisionsPx = TRAY_BOTTOM_INSET_PX + (shownRequests.length - 1) * TRAY_DIVIDER_PX;
            for (const [, card] of cardHeights) decisionsPx += card.comfortable ?? card.minimum;
        }
        const ceilingPx = props.maxHeightCeilingPx ?? null;
        return resolveApprovalPromptTrayMaxHeight({
            preferredPx: Math.max(0, (showsLargeQuestion ? ceilingPx ?? props.maxHeightPx : props.maxHeightPx) - fixedRowsPx), decisionsPx,
            ceilingPx: ceilingPx === null ? null : Math.max(0, ceilingPx - fixedRowsPx),
        });
    }, [cardHeights, fixedRowsPx, props.maxHeightCeilingPx, props.maxHeightPx, shownRequests.length, showsLargeQuestion]);
    const scrollStyle = React.useMemo(() => ({ maxHeight: trayMaxHeightPx }), [trayMaxHeightPx]);
    const reportCardHeights = React.useCallback((cardId: string, heights: ApprovalPromptCardHeights | null) => setCardHeights((current) => {
        const previous = current.get(cardId);
        if (heights === null ? !previous : previous?.natural === heights.natural && previous.minimum === heights.minimum && previous.comfortable === heights.comfortable
            && previous.floor === heights.floor) return current;
        const next = new Map(current);
        if (heights === null) next.delete(cardId); else next.set(cardId, heights);
        return next;
    }), []);
    // With the on-screen keyboard open the tray can be shorter than one card: it keeps the facts window whose input has
    // the focus in view, on focus and again whenever its own room or content changes size.
    const trayWindow = React.useRef({ viewport: 0, offset: 0 });
    const focusedFacts = React.useRef<Readonly<{ cardId: string; window: ApprovalPromptFactsWindow }> | null>(null);
    const revealFocusedFacts = React.useCallback(() => {
        const scroll = trayScrollRef.current;
        const content = scroll?.getInnerViewRef?.() ?? scroll?.getInnerViewNode?.();
        if (!content) return;
        focusedFacts.current?.window.measureLayout?.(content, (_x, top, _width, height) => {
            const next = resolveHappierFactsRevealOffset({ top, height, ...trayWindow.current });
            if (next !== null) scroll?.scrollTo({ y: next, animated: false });
        });
    }, []);
    const focusFacts = React.useCallback((cardId: string, window: ApprovalPromptFactsWindow | null) => {
        if (window) focusedFacts.current = { cardId, window };
        else if (focusedFacts.current?.cardId === cardId) focusedFacts.current = null;
        revealFocusedFacts();
    }, [revealFocusedFacts]);
    // Questions share one scroller, so the one opened for comes into view from its start, where its text is. It keeps
    // its place while the form loads; once the conversation has taken over, scrolling is the person's own.
    const landedQuestion = React.useRef<View>(null);
    const landedQuestionId = landing?.focusTarget === 'prompt' && landedItem?.kind === 'questions' ? landing.requestId : null;
    React.useEffect(() => {
        const card = landedQuestion.current;
        if (landedQuestionId === null || !card) return;
        // The room names its scroller without a type; it is always a mounted view.
        focusFacts(landedQuestionId, { measureLayout: (scroller, onMeasured, onFail) => card.measureLayout?.(scroller as View, onMeasured, onFail) });
        return () => focusFacts(landedQuestionId, null);
    }, [focusFacts, landedQuestionId]);
    const room = React.useMemo<ApprovalPromptRoom>(() => {
        const available = trayMaxHeightPx - TRAY_BOTTOM_INSET_PX - (shownRequests.length - 1) * TRAY_DIVIDER_PX;
        // Until every card has reported, each gets an even part, so no decision starts out of view.
        const bounds = cardHeights.size === shownRequests.length ? shareApprovalPromptRoom(available, cardHeights) : new Map<string, number>();
        return {
            boundFor: (cardId) => bounds.get(cardId) ?? Math.floor(available / Math.max(1, shownRequests.length)),
            report: reportCardHeights,
            focusFacts,
        };
    }, [shownRequests.length, cardHeights, trayMaxHeightPx, reportCardHeights, focusFacts]);

    // A question's header says who asks; what the answer does next is the footer's line (lab R6 A1).
    const askerAddresses = React.useMemo(() => [{ sessionId: props.sessionId, serverId: props.serverId ?? null }],
        [props.serverId, props.sessionId]);
    const askerName = useSessionDisplayTitles(askerAddresses)[0] ?? null;
    // A background Run asks in the Session it belongs to; its own name tells its question from another Run's.
    const runIdByRequestId = React.useMemo(() => new Map(questionRequests.flatMap((request) => {
        const runId = readRunScopedExecutionPermissionRequestIdentity(request.id)?.runId;
        return runId ? [[request.id, runId] as const] : [];
    })), [questionRequests]);
    const runs = useSessionRunningExecutionRuns({ sessionId: props.sessionId, serverId: props.serverId, enabled: runIdByRequestId.size > 0 });
    const questionWaitsById = React.useMemo(() => new Map(questionRequests.map((request) => {
        const run = runs.find((candidate) => candidate.runId === runIdByRequestId.get(request.id));
        return [request.id, { askerName: run ? resolveExecutionRunTitle(run, 'summary', resolveExecutionRunBackendLabel(run.backendTarget)) : askerName }];
    })), [askerName, questionRequests, runIdByRequestId, runs]);

    const onTrayContentSizeChange = (width: number, height: number) => {
        props.onContentSizeChange(width, height);
        revealFocusedFacts();
        if (!revealPendingOnLayout.current) return;
        // Inline question sets lay out in the tray without reporting approval-card heights.
        const measuredCards = shownRequests.filter(item => item.kind !== 'questions').length;
        if (cardHeights.size !== measuredCards) return;
        revealPendingOnLayout.current = false;
        trayScrollRef.current?.scrollToEnd({ animated: false });
    };

    if (attentionRequests.length === 0) {
        return null;
    }

    // One settled failure leads in full; each later one is its head line (Open keeps the rest), so a stack of failures
    // never takes the transcript's room above the composer.
    const leadingFailure = shownRequests.find((item) => !isPendingAttentionRequest(item));
    const renderQuestion = (request: PendingPermissionRequest) => (
        <UserActionPromptCard
            chrome="inline"
            questionPresentation="tray"
            // Nothing waits for someone who can't answer it: the question's own line says why.
            waits={isPendingRequestAnswerableHere(interaction, request) ? questionWaitsById.get(request.id) : undefined}
            request={request}
            location={props.permissionLocationsById.get(request.id) ?? null}
            sessionId={props.sessionId}
            serverId={props.serverId}
            metadata={props.metadata}
            canApprovePermissions={props.canApprovePermissions}
            disabledReason={props.disabledReason}
        />
    );
    const renderRequest = (item: AttentionRequest, dividerAbove: boolean) => (
        <React.Fragment key={getAttentionRequestKey(item)}>
            {dividerAbove ? (
                <View
                    testID={`agentInput.permissionRequests.divider:${getAttentionRequestKey(item)}`}
                    style={styles.divider}
                />
            ) : null}
            {item.kind === 'questions' ? questionSendGroup && (
                // One Send for the set, in the tray's foot (lab bots-next-1126 Questions Q1); each answer still goes to its own request.
                <InlineQuestionSet group={questionSendGroup} single={!showsQuestionSet} composer={props.composerAnswer} onResults={revealQuestionResults}>
                    {item.requests.map((request, index) => (
                        <View key={request.id} ref={request.id === landedQuestionId ? landedQuestion : undefined} collapsable={false}>
                            {index > 0 ? <View style={styles.divider} /> : null}
                            {renderQuestion(request)}
                        </View>
                    ))}
                </InlineQuestionSet>
            ) : item.kind === 'permission' ? (
                <PermissionPromptCard
                    chrome="inline"
                    request={item.request}
                    location={props.permissionLocationsById.get(item.request.id) ?? null}
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    metadata={props.metadata}
                    canApprovePermissions={props.canApprovePermissions}
                    disabledReason={props.disabledReason}
                />
            ) : (
                <React.Suspense fallback={null}>
                    <LazyApprovalPromptCard
                        chrome="inline"
                        artifact={item.request.artifact}
                        approval={item.request.approval}
                        location={props.approvalLocationsByArtifactId?.get(item.request.artifact.id) ?? null}
                        sessionId={props.sessionId}
                        metadata={props.metadata}
                        canApprovePermissions={props.canApprovePermissions}
                        disabledReason={props.disabledReason}
                        settledPresentation={isPendingAttentionRequest(item) || item === leadingFailure ? undefined : 'line'}
                        confidentialTray={{
                            serverId: props.serverId,
                            onSendStarted: () => {
                                setCurrent({ key: getAttentionRequestKey(item), index: currentIndex });
                                props.onConfidentialSend?.(item.request, 'sending');
                            },
                            onSendSettled: () => props.onConfidentialSend?.(item.request, 'settled'),
                            // An accepted answer is this row's receipt, so a row held for a send is released with it.
                            onDecisionRecorded: () => props.onConfidentialSend?.(item.request, 'dismissed'),
                            onDismiss: props.onConfidentialSend ? () => props.onConfidentialSend?.(item.request, 'dismissed') : undefined,
                        }}
                    />
                </React.Suspense>
            )}
        </React.Fragment>
    );
    const earlierFailuresToggle = failuresShown ? t('common.hide') : t('approvals.earlierFailuresShow');

    return (
            <View testID="agentInput.permissionRequests.chrome" style={styles.chrome}>
                <View style={foldedFailures.length > 0 ? styles.pendingFirst : null}>
                <View style={{ position: 'relative' }}>
                    <ScrollView
                        ref={trayScrollRef}
                        testID="agentInput.permissionRequests.scroll"
                        style={scrollStyle}
                        contentContainerStyle={{ paddingBottom: TRAY_BOTTOM_INSET_PX }}
                        nestedScrollEnabled={true}
                        keyboardShouldPersistTaps="handled"
                        scrollEventThrottle={16}
                        showsVerticalScrollIndicator={false}
                        onContentSizeChange={onTrayContentSizeChange}
                        onLayout={(event) => {
                            trayWindow.current.viewport = event.nativeEvent.layout.height;
                            props.onLayout(event);
                            revealFocusedFacts();
                        }}
                        onScroll={(event) => {
                            trayWindow.current.offset = event.nativeEvent.contentOffset.y;
                            props.onScroll(event);
                        }}
                    >
                        {/* The requests share the tray: each card's facts scroll and its decision stays in view. */}
                        <ApprovalPromptRoomContext.Provider value={room}>
                        <View style={shownFailures.length > 0 ? styles.pendingFirst : null}>
                            <View>{shownPending.map((item, index) => renderRequest(item, index > 0))}</View>
                            {/* Shown failures read after the pending requests and sit above them, each listed once. */}
                            {shownFailures.length > 0 ? (
                                <View>
                                    {shownFailures.map((item, index) => renderRequest(item, index > 0))}
                                    <View style={styles.divider} />
                                </View>
                            ) : null}
                        </View>
                        </ApprovalPromptRoomContext.Provider>
                    </ScrollView>

                    <ScrollEdgeFades
                        color={theme.colors.surface.tray}
                        edges={{
                            top: props.fadeVisibility?.top === true,
                            bottom: props.fadeVisibility?.bottom === true,
                        }}
                    />
                    <ScrollEdgeIndicators
                        color={theme.colors.text.secondary}
                        edges={{
                            top: props.fadeVisibility?.top === true,
                            bottom: props.fadeVisibility?.bottom === true,
                        }}
                    />
                </View>
                {foldedFailures.length > 0 ? (
                    <View onLayout={onEarlierFailuresLayout}>
                        <HappierPressable
                            testID="agentInput.permissionRequests.earlierFailures"
                            accessibilityRole="button"
                            accessibilityLabel={`${earlierFailuresLabel}, ${earlierFailuresToggle}`}
                            expanded={failuresShown}
                            onPress={() => { void earlierFailuresCommands.invoke(EARLIER_FAILURES_COMMAND, { shown: !failuresShown }); }}
                            style={({ pressed }: { pressed: boolean }) => [styles.earlierFailures, pressed ? styles.earlierFailuresPressed : null]}
                        >
                            <Icon name="warning-circle" size={14} color={theme.colors.text.secondary} />
                            <Text variant="meta" style={styles.earlierFailuresLabel} numberOfLines={1}>{earlierFailuresLabel}</Text>
                            <Text variant="meta" emphasis="medium" style={styles.earlierFailuresToggle}>{earlierFailuresToggle}</Text>
                        </HappierPressable>
                    </View>
                ) : null}
                </View>
                {/* The set's Send and the pager sit at the tray foot, which stays put while the requests scroll and page above it. */}
                {questionSendGroup ? (
                    <View testID="agentInput.permissionRequests.questionSend" onLayout={onQuestionSendLayout}>
                        <QuestionSendBar group={questionSendGroup} chrome="inline" questionCount={questionSet?.requests.length} single={!showsQuestionSet} composer={props.composerAnswer} />
                    </View>
                ) : null}
                {oneAtATime ? (
                    <View testID="agentInput.permissionRequests.pager" style={styles.pager}>
                        <Text variant="meta" emphasis="medium" style={styles.pagerPosition} numberOfLines={1}>
                            {t('approvals.trayPosition', { index: currentIndex + 1, total: pendingRequests.length })}
                        </Text>
                        <IconButton
                            testID="agentInput.permissionRequests.previous"
                            accessibilityLabel={t('common.previous')}
                            iconName="caret-left"
                            variant="plain"
                            size={24}
                            interactiveTargetGapPx={4}
                            disabled={currentIndex === 0 || props.confidentialSendInProgress}
                            onPress={() => showRequestAt(currentIndex - 1)}
                        />
                        <IconButton
                            testID="agentInput.permissionRequests.next"
                            accessibilityLabel={t('common.next')}
                            iconName="caret-right"
                            variant="plain"
                            size={24}
                            interactiveTargetGapPx={4}
                            disabled={currentIndex === pendingRequests.length - 1 || props.confidentialSendInProgress}
                            onPress={() => showRequestAt(currentIndex + 1)}
                        />
                    </View>
                ) : null}
            </View>
    );
});
