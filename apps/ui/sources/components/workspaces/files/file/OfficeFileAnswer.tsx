import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { Href } from 'expo-router';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';

import { buildActivityPreviewText } from '@/activity/attention/buildActivityPreviewText';
import { readInboxReadySessionMessage } from '@/activity/presentation/buildInboxReadySessionResult';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isTargetActionRequest } from '@/components/approvals/ApprovalInlineDecision';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { describeSessionLastTurnFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { readFailedApprovalReason } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { COMPOSER_SETTLED_APPROVAL_PRESENTATIONS } from '@/components/tools/shell/approvals/transcriptSettledApprovalPresentations';
import { PendingPromptDot } from '@/components/tools/shell/permissions/PendingPromptPointer';
import { isComposerTrayQuestion } from '@/components/tools/renderers/workflow/askUserQuestionCardState';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { derivePendingRequestFlagsFromSession, listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { useSessionAsksPerson } from '@/sync/domains/session/pending/useSessionAsksPerson';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useComposerApprovalArtifactsForSession, useSessionOpenApproval } from '@/sync/store/hooks';
import { t } from '@/text';
import { buildPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';
import { resolvePermissionToolCallLocations } from '@/utils/sessions/permissions/resolvePermissionToolCallLocations';

export type OpenedOfficeEdition = Pick<PluginSurfaceOpenableContentBinding, 'readOpenedEdition' | 'watchOpenedEdition'>;

/** The turn she started about this file while looking at it, and the file as it was then. */
type FollowedTurn = Readonly<{ turnId: string; path: string; sha256: string | null; changed: boolean }>;
const NO_ADDRESSES: readonly SessionAddress[] = [];
const NOTHING = { line: null, waiting: false } as const;
const watchNothing = () => () => {};

type AnswerFacts = Readonly<{
    agentId: string | null;
    canAnswer: boolean;
    asks: boolean;
    /** Every waiting question has its card in the Session's composer. */
    composerShowsAsk: boolean;
    question: string | null;
    settled: string | null;
    words: string | null;
    /** The words say what failed. */
    failed: boolean;
    seq: number | null;
}>;

/**
 * What the Agent said when its turn about the open file ended without changing the file (lab 16, "if macros"):
 * one plain line at the file, so a phone reader needn't look for the reason in the chat. It is kept with the
 * page, never stored: the next turn, a changed file or the person puts it away, and a file opened later starts without it.
 * While the Agent waits for her, the same line says that instead, unless the composer under the file holds the question.
 * A question about another file stands there, and nothing about it here.
 * When what she approved here could not be done, the line says why; the chat keeps its own card.
 */
export function useOfficeFileAnswer({ sessionId, serverId, accountServerId, path, activeTurnId, asks, docked, enabled, edition }: Readonly<{
    sessionId: string;
    serverId: string;
    accountServerId?: string;
    path: string;
    /** The running turn, when it is about this file. */
    activeTurnId: string | null;
    /** How the Session waits for her: `elsewhere` when each question is about another file. */
    asks: ReturnType<typeof useSessionAsksPerson>;
    /** The Session's composer stands under the file. */
    docked: boolean;
    enabled: boolean;
    edition?: OpenedOfficeEdition;
}>): Readonly<{ line: React.ReactElement | null; waiting: boolean }> {
    const router = useRouter();
    const { theme } = useUnistyles();
    const sha256 = React.useSyncExternalStore(edition?.watchOpenedEdition ?? watchNothing,
        () => edition?.readOpenedEdition?.()?.sha256 ?? null, () => null);
    const [turn, follow] = React.useState<FollowedTurn | null>(null);
    React.useEffect(() => {
        follow(known => {
            if (activeTurnId && (known?.turnId !== activeTurnId || known.path !== path)) return { turnId: activeTurnId, path, sha256, changed: false };
            if (!known || known.path !== path || sha256 === null || known.sha256 === sha256) return known;
            // An Undo brings the first bytes back, but the answer still belonged to the change.
            return known.sha256 === null ? { ...known, sha256 } : { ...known, changed: true };
        });
    }, [activeTurnId, path, sha256]);
    const settledTurnId = !activeTurnId && turn?.path === path ? turn.turnId : null;
    const turnId = enabled ? activeTurnId ?? settledTurnId : null;
    const answerTurnId = enabled && !turn?.changed ? settledTurnId : null;
    const address = React.useMemo(() => ({ serverId, sessionId }), [serverId, sessionId]);
    const facts = useStorage(useShallow((state): AnswerFacts | null => {
        if (!turnId) return null;
        const session = selectHomeQualifiedSession(state, sessionId, serverId, accountServerId);
        if (!session || session.latestTurnId !== turnId) return null;
        const flags = derivePendingRequestFlagsFromSession(session);
        const asks = flags.hasPendingPermissionRequests || flags.hasPendingUserActionRequests;
        const requests = asks ? listPendingRequestListsFromSession(session) : null;
        const listed = requests ? [...requests.permissionRequests, ...requests.userActionRequests] : [];
        const outsideComposer = requests?.userActionRequests.find(request => !isComposerTrayQuestion(request));
        const known: AnswerFacts = {
            agentId: readSessionPresentationAgentId(session), canAnswer: hasSessionAgentInputAccess(session),
            asks, composerShowsAsk: !asks || (listed.length > 0 && !outsideComposer),
            question: (outsideComposer ?? listed[0])?.id ?? null, settled: null, words: null, failed: false, seq: null,
        };
        if (!answerTurnId) return known;
        if (session.latestTurnStatus === 'failed') return { ...known, settled: answerTurnId, failed: true, words: describeSessionLastTurnFailure(session.lastRuntimeIssue) };
        if (session.latestTurnStatus !== 'completed') return known;
        const settled = session.sessionTurns?.turns.find(entry => entry.turnId === answerTurnId) ?? null;
        const message = settled ? readInboxReadySessionMessage(settled, Object.values(state.sessionMessages[sessionId]?.messagesById ?? {})) : null;
        return { ...known, settled: answerTurnId, words: message ? buildActivityPreviewText({ messages: [message] }) : null,
            seq: message?.kind === 'agent-text' ? message.seq ?? null : null };
    }), { sessions: [sessionId], sessionMessages: [sessionId] });
    // The finished turn and its last words, also when the conversation itself isn't loaded here.
    const demanded = facts?.settled ?? undefined;
    useSessionContentDemand(React.useMemo(() => demanded ? [address] : NO_ADDRESSES, [address, demanded]),
        { tag: 'files.officeAnswer', hydrate: 'unsettled', resultTurnId: demanded });
    // An approval lies beside the Session; the composer lists the same ones.
    const openApproval = useSessionOpenApproval(serverId, turnId ? sessionId : '');
    const composerApprovals = useComposerApprovalArtifactsForSession(enabled ? address : null, COMPOSER_SETTLED_APPROVAL_PRESENTATIONS);
    const openRequestId = composerApprovals.find(({ approval }) => approval.status === 'open')?.artifact.id ?? null;
    const [asked, followRequest] = React.useState<Readonly<{ id: string; path: string }> | null>(null);
    React.useEffect(() => { if (openRequestId && asks === 'here') followRequest({ id: openRequestId, path }); }, [asks, openRequestId, path]);
    const canAnswer = useStorage(state => {
        const session = enabled && asks === 'here' && !docked ? selectHomeQualifiedSession(state, sessionId, serverId, accountServerId) : null;
        return session !== null && session !== undefined && hasSessionAgentInputAccess(session);
    }, { sessions: [sessionId] });
    const failed = !openRequestId && asked?.path === path ? composerApprovals.find(({ artifact, approval }) =>
        artifact.id === asked.id && (approval.status === 'failed' || approval.status === 'outcome_unknown'))?.approval : undefined;

    /** Without a message to jump to, a phone would keep showing the Session's files. */
    const conversation = buildScopedSessionRouteHref({ sessionId, serverId, query: { mobileSurface: 'chat' } });
    const waits = (question: string | null) => ({ waiting: true, line: <OfficeFileLine testID="office-file-waiting" mark={<PendingPromptDot />} waiting
        words={t('session.transcriptNavigation.waitingForYou')} onOpen={() => {
            const transcript = question ? storage.getState().sessionMessages[sessionId] : undefined;
            const location = question && transcript ? resolvePermissionToolCallLocations({
                permissionIds: [question], messageIdsOldestFirst: transcript.messageIdsOldestFirst, messagesById: transcript.messagesById,
            }).get(question) ?? null : null;
            if (location) router.pushRetainingCurrent(buildPermissionToolCallRoute({ sessionId, serverId, location }) as Href);
            else router.pushRetainingCurrent(conversation);
        }} /> });
    // "Waiting for you" under this file would say something untrue about it; the question stands at its own.
    if (asks === 'elsewhere') return NOTHING;
    if (canAnswer && !facts) return waits(null);
    if (facts && (facts.asks || openApproval)) {
        const shownBelow = docked && facts.composerShowsAsk && (!openApproval || openRequestId !== null);
        if (shownBelow || !facts.canAnswer) return NOTHING;
        return waits(facts.question);
    }
    if (failed) {
        const reason = readFailedApprovalReason(isTargetActionRequest(failed) ? { family: 'target_action', request: failed } : { family: 'built_in', request: failed });
        return { waiting: false, line: <OfficeFileLine testID="office-file-refused" mark={<Icon name="info" size={16} color={theme.colors.text.secondary} />}
            words={reason ?? t('approvals.failureNoReason')} whole onClose={() => followRequest(null)}
            onOpen={() => router.pushRetainingCurrent(conversation)} /> };
    }
    if (!facts?.words) return NOTHING;
    const seq = facts.seq;
    return { waiting: false, line: <OfficeFileLine testID="office-file-answer" mark={<AgentMarkGlyph agentId={facts.agentId} size={16} />}
        words={facts.words} whole={facts.failed} onClose={() => follow(null)} onOpen={() => router.pushRetainingCurrent(seq === null
            ? conversation : buildScopedSessionRouteHref({ sessionId, serverId, query: { jumpSeq: seq } }))} /> };
}

function OfficeFileLine({ testID, mark, words, waiting, whole, onOpen, onClose }: Readonly<{
    testID: string; mark: React.ReactNode; words: string; waiting?: boolean;
    /** A refusal ends with what to do, so none of it is cut. */
    whole?: boolean;
    onOpen: () => void; onClose?: () => void;
}>) {
    const { theme } = useUnistyles();
    return <View style={styles.line} testID={testID}>
        <HappierPressable testID={`${testID}-open`} accessibilityRole="button" accessibilityLabel={words} onPress={onOpen}
            style={({ focused }) => [styles.open, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
            <View style={styles.mark}>{mark}</View>
            <View style={styles.words} accessibilityLiveRegion="polite">
                <Text variant="body" numberOfLines={whole ? undefined : 2} style={waiting ? styles.waiting : undefined}>{words}</Text>
            </View>
        </HappierPressable>
        {onClose ? <IconButton testID={`${testID}-close`} variant="plain" size={28} iconName="x" iconSize={16}
            accessibilityLabel={t('common.close')} onPress={onClose} /> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingLeft: 20, paddingRight: 12, paddingBottom: 10 },
    open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 10, minHeight: 28, borderRadius: 8 },
    mark: { width: 16, minHeight: 22, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
    waiting: { color: theme.colors.state.attention.textForeground },
}));
