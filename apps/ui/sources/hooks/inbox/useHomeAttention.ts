import * as React from 'react';
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';
import { readAccountNoticeReminderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { shallow } from 'zustand/shallow';

import { setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { comparePendingOccurrences, rankPendingRequest } from '@/activity/presentation/rankPendingOccurrences';
import type { HomeQuestionFacts } from '@/activity/presentation/homeQuestionFacts';
import { useIsFocused, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isInboxSessionStatusOnly, readInboxSessionTitle } from '@/components/inbox/sessionAttention/inboxSessionPrivacy';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionPresentationRequestCompletion } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { readSessionSnooze } from '@/sync/domains/session/organization/readSessionSnooze';
import { isQuestionForPerson } from '@/activity/presentation/questionSummary';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import { useSession, useSessionListRowSelector } from '@/sync/store/hooks';
import { readSessionRecordingVisibility, subscribeSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { useSetting } from '@/sync/store/settingsReadHooks';

import { readWayToHelp } from '@/components/sessions/ways/wayToHelp';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { usePublishedInboxAccountNotices } from './useInboxArtifactSource';
import { useInboxAccountCauses } from './useInboxAccountCauses';
import { useInboxSessionNeedsYou, useSharedInboxSummary } from './useInboxSummary';
import { useHomeAttentionCandidates, type BoundHomeQuestion } from './useHomeAttentionCandidates';
import { useQuickQuestionAnswer, type QuickQuestionAnswerPhase } from './useQuickQuestionAnswer';

export type HomeAttentionQuestion = HomeQuestionFacts & ReturnType<typeof useQuickQuestionAnswer> & Readonly<{
    leadTitle: string | null;
    answeredElsewhere: boolean;
    open(): void;
}>;

export type HomeAttention = Readonly<{
    question: HomeAttentionQuestion | null;
    /** A way to help, while no question waits. */
    way: Readonly<{ entry: AccountNoticeArtifact; serverId: string }> | null;
    otherCount: number | null;
    /** `otherCount` still grows: others wait, how many is not known yet. */
    otherCountLoading?: true;
    incomplete: boolean;
}>;

function occurrence(question: BoundHomeQuestion) {
    return { ...question.address, accountId: question.binding.accountId, requestId: question.request.id,
        ...pendingRequestOccurrenceFacts(question.request) };
}

const ignoreAction = async () => {};

export function useHomeAttention(presented = true, shownAccountCauseKeys?: ReadonlySet<string>): HomeAttention {
    const layoutActive = useLayoutPresentationActive();
    const focused = useIsFocused();
    const visible = layoutActive && focused && presented;
    const { needsYouCount, needsYouLoading } = useSharedInboxSummary(visible, { exactArtifactCounts: true });
    const { rows: accountCauses } = useInboxAccountCauses();
    const shownAccountCount = React.useMemo(() => shownAccountCauseKeys?.size
        ? accountCauses.filter(({ key }) => shownAccountCauseKeys.has(key)).length : 0,
    [accountCauses, shownAccountCauseKeys]);
    const order = useSetting('inboxShowFirst');
    // Home holds the exact occurrence it displayed until its presentation ends.
    const [held, setHeld] = React.useState<{ question: BoundHomeQuestion; answerStarted?: true } | null>(null);
    const heldQuestion = held?.question ?? null;
    const { questions, incomplete, heldDetail, standings } = useHomeAttentionCandidates(visible, heldQuestion);
    // The Home already keeps an answer to these, so nobody is asked again: they stay in the Inbox until they are through.
    const answered = useStorage(state => questions.filter(({ address, binding, request }) =>
        readWaitingSessionAnswer(state.sessionPending[address.sessionId]?.messages, request, binding.scope)),
    { sessionPending: questions.map(question => question.address.sessionId) }, shallow);
    const first = React.useMemo(() => {
        let first: BoundHomeQuestion | null = null;
        for (const question of questions) {
            if (answered.includes(question)) continue;
            if (!first || comparePendingOccurrences(
                { ...question.address, ...rankPendingRequest(question.request) },
                { ...first.address, ...rankPendingRequest(first.request) }, order,
            ) < 0) first = question;
        }
        return first;
    }, [answered, order, questions]);
    const [pending, current] = React.useMemo(() => [
        heldQuestion?.binding.isCurrent() ? heldQuestion : null,
        heldQuestion ? questions.find(question => question.binding === heldQuestion.binding
            && matchesPendingRequestOccurrence(occurrence(heldQuestion), occurrence(question))) : undefined,
    ] as const, [heldQuestion, questions]);
    const keepHeld = pending && (held?.answerStarted || !current);
    const selected = visible ? keepHeld ? current ?? pending : first : null;
    const serverId = selected?.address.serverId ?? null;
    const sessionId = selected?.address.sessionId ?? '';
    const storedSession = useSession(sessionId, serverId);
    const session = keepHeld && heldDetail ? heldDetail : storedSession;
    const row = useSessionListRowSelector(serverId, sessionId, readRow);
    const recordingVisible = React.useSyncExternalStore(subscribeSessionRecordingVisibility, readSessionRecordingVisibility, readSessionRecordingVisibility);
    const liveRequests = React.useMemo(() => session ? listPendingSessionRequests(session, []) : [], [session]);
    const liveRequest = selected && liveRequests.find(request => matchesPendingRequestOccurrence(occurrence(selected),
        { ...selected.address, accountId: selected.binding.accountId, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }));
    const canShow = Boolean(selected && selected.binding.isCurrent() && recordingVisible(selected.address)
        && readSessionSnooze(standings, selected.address, Date.now()) === null
        && (!row || isSessionContentReadable(readSessionContentAvailability(row)))
        && (!session || !isInboxSessionStatusOnly(session, serverId))
        && (!liveRequest || isQuestionForPerson(liveRequest, selected.binding.accountId)));
    React.useLayoutEffect(() => {
        if (!visible || !canShow) { if (held) setHeld(null); }
        else if (selected && selected !== pending && selected !== current) setHeld({ question: selected });
    }, [visible, canShow, held, pending, current, selected]);

    const completion = selected && session ? readSessionPresentationRequestCompletion(session, occurrence(selected)) : null;
    const replaced = completion === 'canceled' || Boolean(selected && !completion && !liveRequest
        && liveRequests.some(request => request.id === selected.request.id));
    const quick = useQuickQuestionAnswer({ serverId, sessionId, request: canShow ? selected?.request ?? null : null, completion,
        onAnswering: () => { if (selected) setHeld({ question: selected, answerStarted: true }); },
    });
    const answeredElsewhere = (completion === 'approved' || completion === 'denied') && (quick.phase === 'idle' || quick.phase === 'failed');
    const phase: QuickQuestionAnswerPhase = quick.phase === 'sent' ? 'sent' : replaced ? 'replaced' : answeredElsewhere ? 'sent' : quick.phase;
    const lead = useSession(selected?.leadId ?? '', serverId);
    const leadRow = useSessionListRowSelector(serverId, selected?.leadId ?? '', readRow);
    const leadDisplay = leadRow ?? lead;
    const leadTitle = leadDisplay && !isInboxSessionStatusOnly(leadDisplay, serverId) ? readInboxSessionTitle(leadDisplay, serverId) : null;
    const included = useInboxSessionNeedsYou(canShow ? selected?.address ?? null : null, visible);
    // Inbox counts one row per Session. After settlement its row may now represent another request.
    const countedQuestion = included && (Boolean(liveRequest) || (!completion && !replaced) || liveRequests.length === 0);
    const router = useRouter();
    const question: HomeAttentionQuestion | null = canShow && selected ? {
        address: selected.address, sessionTitle: selected.sessionTitle, summary: selected.summary, request: selected.request,
        leadId: selected.leadId, leadTitle, route: selected.route, ...quick, phase, answeredElsewhere,
        ...(answeredElsewhere || replaced ? { answer: ignoreAction, retry: ignoreAction, check: ignoreAction } : {}),
        open: () => {
            if (!selected.binding.isCurrent() || !recordingVisible(selected.address)) return;
            router.push(selected.route);
            setPendingNavigationLanding(selected.address, selected.request.id, completion || replaced ? 'settled' : 'pending',
                'prompt', selected.request.source, occurrence(selected));
        },
    } : null;
    const notices = usePublishedInboxAccountNotices(visible);
    const suggested = React.useMemo(() => notices && readFirstWayToHelp(notices, Date.now()), [notices]);
    const way = visible && question === null ? suggested : null;
    return {
        question, way,
        otherCount: needsYouCount === null ? null
            : Math.max(0, needsYouCount - shownAccountCount - Number(question !== null && countedQuestion || way !== null)),
        ...(needsYouLoading ? { otherCountLoading: needsYouLoading } : {}),
        incomplete: needsYouCount === null || incomplete,
    };
}

function readRow<T>(row: T) { return row; }

/** The newest one that is still to answer and wasn't put off until later. */
function readFirstWayToHelp({ scope, notices }: NonNullable<ReturnType<typeof usePublishedInboxAccountNotices>>, nowMs: number): HomeAttention['way'] {
    const entry = notices.find(({ header }) => readWayToHelp(header)?.state === 'open' && readAccountNoticeReminderV1(header, nowMs) === null);
    return entry ? { entry, serverId: scope.serverId } : null;
}
