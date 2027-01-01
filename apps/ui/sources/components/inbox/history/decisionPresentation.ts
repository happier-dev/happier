import * as React from 'react';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { describeAnswersWithQuestions, describeRecordedAnswers, type QuestionArtifactReference } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { readQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionFormAnswers';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionDisplayNameSource } from '@/sync/store/hooks';
import { useKnownAccountActor } from '@/components/account/useKnownAccountActor';
import { resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';
import type { QuestionCorrection, QuestionCorrectionDraft, QuestionCorrectionFailureReason } from '@/sync/ops/questionCorrection/questionCorrectionTypes';
import { countCalendarDaysAgo } from '@/sync/domains/session/listing/sessionListDateGroups';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { getSessionName } from '@/utils/sessions/sessionUtils';

/** Who gave the answer, as the record says it; null when nobody was recorded. */
export type DecisionAnswerer = Readonly<{ kind: 'you' }> | Readonly<{ kind: 'other'; name: string }>;

export function useDecisionAnswerer(row: DecisionHistoryRow, automationName: string | null | undefined): DecisionAnswerer | null {
    const { answeredBy } = row;
    const { serverId, accountId } = row.source.scope;
    const sessionId = answeredBy?.kind === 'session' ? answeredBy.sessionId : '';
    const address = normalizeSessionAddress(serverId, sessionId);
    useSessionContentDemand(address ? [address] : [], { tag: 'inbox.readDecisionAnswerer', hydrate: 'unsettled', contentDemand: 'list-display' });
    const session = useSessionDisplayNameSource(sessionId, serverId);
    const { viewerScope, actor } = useKnownAccountActor(serverId, answeredBy?.kind === 'person' ? answeredBy.accountId : undefined);
    if (answeredBy?.kind === 'session') {
        return { kind: 'other', name: (session ? getSessionName(session, serverId)?.trim() : '') || t('message.provenanceSession') };
    }
    if (answeredBy?.kind === 'automation') return automationName ? { kind: 'other', name: automationName } : null;
    if (answeredBy?.kind !== 'person' || !answeredBy.accountId) return null;
    if (answeredBy.accountId === accountId) return { kind: 'you' };
    return actor ? { kind: 'other', name: resolveAccountActorPresentation(actor, viewerScope).name } : null;
}

/** Somebody else answered in the person's place: a lead, another Session or the starter's Workflow. */
export function wasAnsweredForPerson(row: DecisionHistoryRow): boolean {
    if (row.workflowReview) {
        const source = row.workflowReview.review.resultSource;
        return source.kind === 'human' && source.accountId !== row.source.scope.accountId;
    }
    return row.kind === 'question' && (row.answeredBy?.kind === 'automation' || row.answeredBy?.kind === 'session');
}

export function describeAnswerer(answerer: DecisionAnswerer | null): string | null {
    if (!answerer) return null;
    return answerer.kind === 'you' ? t('inbox.work.history.you') : t('inbox.work.history.forYou', { name: answerer.name });
}

/** What was asked: the question's own words, or what the approval was about. */
export function describeDecisionSubject(row: DecisionHistoryRow): string {
    if (row.kind === 'approval') return row.approvalSubject?.trim() || row.tool;
    const [first] = row.questions ?? [];
    if (!first) return buildAgentRequestSemanticSummary({ kind: 'user_action', toolName: row.tool, toolInput: row.prompt, questionV1: row.questionV1 })
        .firstQuestionText ?? t('inbox.work.history.untitledQuestion');
    return row.questions!.length > 1
        ? `${first.question} · ${t('tools.askUserQuestion.multipleQuestions', { count: row.questions!.length })}` : first.question;
}

/** The answer in the choices' own words; only what the record keeps. */
export function describeDecisionAnswer(row: DecisionHistoryRow): string {
    if (row.status === 'canceled') return t('inbox.work.history.canceled');
    if (row.kind === 'approval') {
        if (row.status === 'denied') return t('inbox.work.history.denied');
        return row.approvalDecision === 'approved_for_session'
            ? t('inbox.work.history.approvedForSession') : t('inbox.work.history.approved');
    }
    if (row.status === 'denied') return t('inbox.work.history.dismissed');
    if (row.answer?.answerConsentOutcome) return t(row.answer.answerConsentOutcome === 'allowed' ? 'channelAnswer.allow' : 'channelAnswer.keepAsking');
    return joinAnswers(row, row.answer?.described) ?? t('inbox.work.history.answerUnrecorded');
}

export function describeCorrectedAnswer(row: DecisionHistoryRow, draft: QuestionCorrectionDraft): string | null {
    return joinAnswers(row, describeRecordedAnswers(row.questions ?? [], draft));
}

/** The answer that took the first one's place; null while the first one stands, also after it was put back. */
export function describeReplacingAnswer(row: DecisionHistoryRow, latest: QuestionCorrection | undefined): string | null {
    const words = latest && latest.status !== 'failed' ? describeCorrectedAnswer(row, latest.draft) : null;
    return words === describeDecisionAnswer(row) ? null : words;
}

/** What a decision was about, as a picture: the choice that stands now, else the thing that was asked about. */
export function readDecisionPicture(row: Pick<DecisionHistoryRow, 'questions' | 'answer'>, latest?: QuestionCorrection): QuestionArtifactReference | null {
    const questions = row.questions ?? [];
    const chosen = readQuestionFormAnswers(questions, latest && latest.status !== 'failed' ? latest.draft
        : { answers: row.answer?.values, answerDetails: row.answer?.details }).selections;
    const choice = questions.flatMap((question, index) => question.options.filter((option, at) => option.picture && chosen.get(index)?.has(at)))[0];
    return choice?.picture ?? questions.find(question => question.picture)?.picture ?? null;
}

/** Question and answer in one line, as a lesson needs them; the corrected answer once there is one, and never a secret. */
export function describeWholeDecision(row: DecisionHistoryRow, corrected?: QuestionCorrectionDraft | null): string {
    const answers = corrected ? describeRecordedAnswers(row.questions ?? [], corrected) : row.answer?.described;
    return describeAnswersWithQuestions(row.questions ?? [], answers);
}

export function describeCorrectionFailure(reason: QuestionCorrectionFailureReason): string {
    return reason.kind === 'refusal' ? t(`inbox.work.history.refusal.${reason.code}`)
        : reason.kind === 'unchanged' ? t('inbox.work.history.answerUnchanged') : t('inbox.work.history.didNotGetThrough');
}

function joinAnswers(row: DecisionHistoryRow, described: Readonly<Record<string, string>> | null | undefined): string | null {
    if (!described) return null;
    const words = row.questions ? row.questions.map(question => described[question.answerKey]) : Object.values(described);
    return words.map(word => word?.trim()).filter(Boolean).join('; ') || null;
}

/** A row's clock: the day heading says the day, the row only its time. */
export const decisionTimeOf = (row: DecisionHistoryRow): number => row.completedAt ?? 0;

/** Today stays "Today"; every other day reads as its date, with the year once it isn't this one. */
export function describeDecisionDay(at: number, todayTitle: string, now: number = Date.now()): string {
    if (countCalendarDaysAgo(at, now) <= 0) return todayTitle;
    return formatWithCachedDateTimeFormatter(at, undefined, {
        weekday: 'long', day: 'numeric', month: 'long', ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
    });
}

/** A step's own line: the day, and its time. */
export function describeDecisionMoment(at: number): string {
    return `${describeDecisionDay(at, t('sessionHistory.today'))}, ${formatAsOfTime(at, at)}`;
}

/** Stable while the same row stays open. */
export function useDecisionSourceName(row: DecisionHistoryRow, title?: string): string {
    return React.useMemo(() => title?.trim() || row.sessionTitle?.trim() || t('message.provenanceSession'), [row.sessionTitle, title]);
}
