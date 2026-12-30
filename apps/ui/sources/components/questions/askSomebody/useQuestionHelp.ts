import * as React from 'react';
import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';

import { useOpenDiscussion } from '@/components/discussions/useOpenDiscussion';
import { useOpenExecutionRunDetails } from '@/components/sessions/runs/useOpenExecutionRunDetails';
import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { useQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { canAskSomebody } from './canAskSomebody';
import type { AdviceSuggestion, Consultation, ConsultationResult } from './askSomebodyTypes';
import { consultationFailureLabel } from './consultationFailureLabel';
import { createConsultationActions } from './consultationActions';
import { consultationOccurrenceKey, readConsultationRecord } from './consultationState';
import type { QuestionHelp, QuestionHelpActions } from './QuestionHelpLine';
import { readAdviceForQuestion, readAdvicePart } from './readAdviceForQuestion';
import { useConsultationAdvice } from './useConsultationAdvice';
import { useQuestionConsultations } from './useQuestionConsultations';

type QuestionEditor = Pick<ReturnType<typeof useQuestionForm>, 'tryApplyAdviceDraft' | 'update'>;
const noHelp: readonly QuestionHelp[] = [];

// The update function identifies the retained form across presentations. The
// form still decides whether the person edited the field and whether it can be written.
const filledDrafts = new WeakMap<QuestionEditor['update'], Map<string, Set<number>>>();

export function useQuestionHelp(input: Readonly<{
    scope: ServerAccountScope | null;
    occurrence: PendingRequestOccurrence | null;
    questions: readonly Question[];
    editor: QuestionEditor;
    canAnswer: boolean;
}>): Readonly<{ mayAsk: boolean; help: readonly QuestionHelp[]; open(): void; actions: QuestionHelpActions }> {
    const { scope, occurrence, questions, editor, canAnswer } = input;
    const visibleOccurrence = canAskSomebody(questions) ? occurrence : null;
    const consultations = useQuestionConsultations(scope, visibleOccurrence);
    const latest = consultations.reduce<Consultation | null>(
        (newest, item) => !newest || item.askedAt > newest.askedAt ? item : newest, null);
    const advice = useConsultationAdvice(latest);
    const route = advice.open;
    const { openDiscussion } = useOpenDiscussion({ address: { serverId: route?.serverId ?? scope?.serverId ?? '' }, observeActiveKey: false });
    const openRun = useOpenExecutionRunDetails();
    const record = latest ? readConsultationRecord(latest.scope, latest.id) : undefined;
    const first = record && visibleOccurrence ? record.positions[consultationOccurrenceKey(record.scope, visibleOccurrence)] : undefined;
    const replies = React.useMemo(() => {
        if (first === undefined || !record || advice.status !== 'advised' || advice.advice.length === 0) return [];
        return questions.map((question, index) => {
            let said: string | null = null;
            for (const reply of advice.advice) {
                const part = readAdvicePart(reply.text, first + index, record.questionCount);
                const suggestion = readAdviceForQuestion(reply.text, first + index, question, record.questionCount);
                if (suggestion) return { text: part ?? reply.text, suggestion };
                said ??= part;
            }
            return { text: said ?? advice.advice[0]!.text, suggestion: null };
        });
    }, [advice.advice, advice.status, first, questions, record]);

    const id = latest?.id;
    const filled = id ? filledDrafts.get(editor.update)?.get(id) : undefined;
    const { tryApplyAdviceDraft, update } = editor;
    const apply = React.useCallback((index: number, draft: AdviceSuggestion, replace: boolean) => {
        if (!id || !canAnswer) return;
        const byConsultation = filledDrafts.get(update) ?? new Map<string, Set<number>>();
        const applied = byConsultation.get(id) ?? new Set<number>();
        if (applied.has(index)) return;
        byConsultation.set(id, applied);
        filledDrafts.set(update, byConsultation);
        applied.add(index);
        if (!tryApplyAdviceDraft(index, draft, { replace })) applied.delete(index);
    }, [canAnswer, id, tryApplyAdviceDraft, update]);

    React.useEffect(() => {
        if (!canAnswer) return;
        replies.forEach(({ suggestion }, index) => {
            if (suggestion && !questions[index]?.freeform?.initialValue) apply(index, suggestion, false);
        });
    }, [apply, canAnswer, questions, replies]);

    const open = React.useCallback(() => {
        if (!canAnswer || !scope || !visibleOccurrence) return;
        void import('./openAskSomebody').then(({ openAskSomebody }) =>
            openAskSomebody({ scope, items: [{ occurrence: visibleOccurrence, questions }] }));
    }, [canAnswer, questions, scope, visibleOccurrence]);

    const runAction = React.useCallback((action: 'stop' | 'retry', selected: string) => {
        if (!latest || latest.id !== selected) return;
        const showFailure = (result: ConsultationResult) => {
            if (!result.ok && (action === 'stop' || !result.consultation)) {
                Modal.alert(t('askSomebody.failed'), consultationFailureLabel(result.failure));
            }
        };
        void createConsultationActions(latest.scope)[action](selected).then(showFailure, () => Modal.alert(t('askSomebody.failed')));
    }, [latest]);

    const actions: QuestionHelpActions = {
        onStop: canAnswer ? selected => runAction('stop', selected) : undefined,
        onTryAgain: canAnswer ? selected => runAction('retry', selected) : undefined,
        onAskAgain: canAnswer ? selected => {
            if (!latest || latest.id !== selected || !visibleOccurrence) return;
            void import('./openAskSomebody').then(({ openAskSomebody }) =>
                openAskSomebody({ scope: latest.scope, items: [{ occurrence: visibleOccurrence, questions }], again: latest }));
        } : undefined,
        onUse: canAnswer ? (selected, index) => {
            const suggestion = replies[index]?.suggestion;
            if (selected === id && suggestion) apply(index, suggestion, true);
        } : undefined,
        onOpen: route ? selected => {
            if (selected !== id) return;
            if (route.kind === 'discussion') openDiscussion(route.discussionId, null, route.messageId);
            else void openRun(route.machineId ? { ...route, machineId: route.machineId } : { ...route, machineId: undefined });
        } : undefined,
    };
    const failure = advice.failure ? consultationFailureLabel(advice.failure) : undefined;
    return {
        mayAsk: Boolean(canAnswer && scope && visibleOccurrence),
        open,
        actions,
        help: latest ? questions.map((_, index) => {
            const reply = replies[index];
            return {
                id: latest.id, name: latest.adviser.name, person: latest.adviser.kind === 'person',
                state: advice.status, failure, canOpenAlready: latest.canOpenAlready,
                said: reply ? { text: reply.text, draft: !reply.suggestion ? 'none' : filled?.has(index) ? 'filled' : 'offered' } : null,
            };
        }) : noHelp,
    };
}
