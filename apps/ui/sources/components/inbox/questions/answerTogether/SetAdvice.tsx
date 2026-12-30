import * as React from 'react';

import { canAskSomebody } from '@/components/questions/askSomebody/canAskSomebody';
import { consultationFailureLabel } from '@/components/questions/askSomebody/consultationFailureLabel';
import { isConsultationInFlight } from '@/components/questions/askSomebody/consultationActions';
import { consultationOccurrenceKey, projectConsultation, readConsultationRecord, recordsForQuestion, subscribeToConsultations } from '@/components/questions/askSomebody/consultationState';
import { QuestionHelpLine } from '@/components/questions/askSomebody/QuestionHelpLine';
import { useConsultationAdvice } from '@/components/questions/askSomebody/useConsultationAdvice';
import { describeConsultation, fillQuestionFromAdvice } from '@/components/questions/askSomebody/useQuestionHelp';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

import { questionSetOccurrence } from '../askAboutQuestions';

const readQuestions = (entry: QuestionSetEntry) => normalizeAskUserQuestionInput(entry.member.request.arguments)?.questions ?? [];

export function readSetScope(entries: readonly QuestionSetEntry[]): ServerAccountScope | null {
    const first = entries[0];
    return first ? readCurrentServerCredentialAccountScopeLifetime(first.member.address.serverId)?.scope ?? null : null;
}

const consultationsOf = (scope: ServerAccountScope, entry: Pick<QuestionSetEntry, 'member'>) =>
    recordsForQuestion(scope, consultationOccurrenceKey(scope, questionSetOccurrence(scope, entry.member)));

/** What can still be said in one go: open, not answered yet, no secret, and nobody was asked about it. */
export function askableEntries(scope: ServerAccountScope | null, entries: readonly QuestionSetEntry[]): readonly QuestionSetEntry[] {
    return scope ? entries.filter(entry => entry.outcome === null && !entry.ready && !entry.skipped && canAskSomebody(readQuestions(entry))
        && consultationsOf(scope, entry).length === 0) : [];
}

/** The newest consultation of each question still open in the set, once each. */
export function useSetConsultationIds(scope: ServerAccountScope | null, entries: readonly Pick<QuestionSetEntry, 'member' | 'outcome'>[]): readonly string[] {
    const subscribe = React.useCallback((listener: () => void) => scope ? subscribeToConsultations(scope, listener) : () => {}, [scope]);
    const read = () => scope ? [...new Set(entries.flatMap(entry => {
        if (entry.outcome !== null) return [];
        const records = consultationsOf(scope, entry);
        return records.length ? [records.reduce((newest, record) => record.askedAt > newest.askedAt ? record : newest).id] : [];
    }))].join('\n') : '';
    const ids = React.useSyncExternalStore(subscribe, read, read);
    return React.useMemo(() => ids ? ids.split('\n') : [], [ids]);
}

/** Answers somebody prepared reach every question of the set, also those that aren't on the screen. */
export function SetAdvice(props: Readonly<{ scope: ServerAccountScope; id: string; entries: readonly QuestionSetEntry[]; shown: boolean }>) {
    const { scope, id, entries } = props;
    const read = React.useCallback(() => readConsultationRecord(scope, id), [scope, id]);
    const subscribe = React.useCallback((listener: () => void) => subscribeToConsultations(scope, listener), [scope]);
    const record = React.useSyncExternalStore(subscribe, read, read);
    const consultation = React.useMemo(() => record ? projectConsultation(record, null, isConsultationInFlight(scope, id)) : null, [id, record, scope]);
    const advice = useConsultationAdvice(consultation);
    React.useEffect(() => {
        if (!record || advice.status !== 'advised') return;
        for (const entry of entries) {
            if (entry.outcome !== null || entry.sending) continue;
            const form = retainQuestionForm(scope, entry.member.address.sessionId, entry.member.request);
            fillQuestionFromAdvice(form, record, questionSetOccurrence(scope, entry.member), readQuestions(entry), advice);
            form.dispose();
        }
    }, [advice, entries, record, scope]);
    if (!props.shown || !consultation || advice.status === 'advised' || advice.status === 'stopped') return null;
    return <QuestionHelpLine help={{ ...describeConsultation(consultation), state: advice.status,
        failure: advice.failure ? consultationFailureLabel(advice.failure) : undefined }} />;
}
