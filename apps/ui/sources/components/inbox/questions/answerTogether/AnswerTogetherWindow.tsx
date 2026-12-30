import * as React from 'react';

import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { toggleQuestionOption } from '@/components/tools/renderers/workflow/questionAnswers';
import { useQuestionSet, type QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm, type QuestionFormState } from '@/components/tools/renderers/workflow/useQuestionForm';
import { InboxModelBoundary, useInboxModel } from '@/hooks/inbox/useInboxModel';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { askAboutQuestions } from '../askAboutQuestions';
import { useSyncOpenInboxQuestions } from '../useSyncOpenInboxQuestions';
import { AnswerTogetherSheet, type AnswerTogetherView } from './AnswerTogetherSheet';
import { hearAnswers } from './hearAnswers';
import { putAwayFinishedQuestions } from './putAwayFinishedQuestions';
import { QuestionSetCard } from './QuestionSetCard';
import { SayInOneGo } from './SayInOneGo';
import { askableEntries, readSetScope, SetAdvice, useSetConsultationIds } from './SetAdvice';

function SyncOpenInboxQuestions() {
    const model = useInboxModel();
    useSyncOpenInboxQuestions(model.items, model, model.source.isDataReady);
    return null;
}

const readQuestions = (entry: QuestionSetEntry) => normalizeAskUserQuestionInput(entry.member.request.arguments)?.questions ?? [];
const isOpen = (entry: QuestionSetEntry) => !entry.sending && (entry.outcome === null || typeof entry.outcome === 'object');

/** Fills in what one line names, and takes it back when the line no longer says it; an answer the person gave stays. */
function applyHeardAnswers(scope: ServerAccountScope, entries: readonly QuestionSetEntry[], words: string, filled: Map<string, number>): void {
    const asked = entries.filter(isOpen).flatMap(entry => readQuestions(entry).map((question, index) => ({ entry, question, index })));
    const heard = hearAnswers(words, asked.map(({ question }) => question.multiSelect ? [] : question.options.map(option => option.label)));
    asked.forEach(({ entry, index }, position) => {
        const key = `${entry.key}:${index}`;
        const before = filled.get(key);
        const next = heard[position] ?? undefined;
        if (before === next) return;
        const form = retainQuestionForm(scope, entry.member.address.sessionId, entry.member.request);
        form.update((current): QuestionFormState => {
            const chosen = current.selections.get(index);
            const untouched = before === undefined ? !chosen?.size : chosen?.size === 1 && chosen.has(before);
            if (!untouched || current.freeformAnswers.get(index)?.trim()) return current;
            if (next !== undefined) {
                filled.set(key, next);
                return toggleQuestionOption(current, index, next, false);
            }
            filled.delete(key);
            const selections = new Map(current.selections);
            selections.delete(index);
            return { ...current, selections };
        });
        form.dispose();
    });
}

/** The first choice of up to three questions, as somebody would say them in one breath. */
function readSayExample(entries: readonly QuestionSetEntry[]): string | undefined {
    const labels = entries.filter(isOpen).flatMap(entry => readQuestions(entry).map(question => question.options[0]?.label.trim() ?? ''));
    const short = [...new Set(labels.filter(label => label && label.length <= 24))].slice(0, 3);
    return short.length > 0 ? joinList(short) : undefined;
}

/** The person's running set. Closing keeps it, so nothing typed is lost; once every answer is settled it is put away. */
export function AnswerTogetherWindow(props: CustomModalInjectedProps & Readonly<{ view: AnswerTogetherView; results: 'inbox' | 'here'; onSent?: () => void }>) {
    const set = useQuestionSet();
    const router = useRouter();
    const { onClose, results } = props;
    // The Inbox behind the window still shows what became of each answer; it puts the set away when it is left.
    React.useEffect(() => results === 'here' ? putAwayFinishedQuestions : undefined, [results]);
    const openAsker = React.useCallback((entry: QuestionSetEntry) => {
        const { sessionId, serverId } = entry.member.address;
        onClose();
        router.push(createActivitySurfaceSessionRoute(sessionId, serverId));
    }, [onClose, router]);
    const { entries } = set;
    const scope = React.useMemo(() => readSetScope(entries), [entries]);
    const consultationIds = useSetConsultationIds(scope, entries);
    const askable = askableEntries(scope, entries);
    const [words, setWords] = React.useState('');
    const [filled] = React.useState(() => new Map<string, number>());
    const hear = (said: string) => {
        setWords(said);
        if (scope) applyHeardAnswers(scope, entries, said, filled);
    };
    const ask = (said: string) => askAboutQuestions(askable.map(entry => entry.member), t('answerTogether.sayLine', { words: said }));
    return <>
        {scope ? consultationIds.map(id => <SetAdvice key={id} scope={scope} id={id} entries={entries} />) : null}
        <InboxModelBoundary><SyncOpenInboxQuestions /></InboxModelBoundary>
        <AnswerTogetherSheet {...props} set={set} initialView={props.view} closeOnSend={results === 'inbox'} onOpenAsker={openAsker}
            renderQuestion={entry => <QuestionSetCard member={entry.member} />}
            renderSay={() => <SayInOneGo words={words} onWords={hear} example={readSayExample(entries)} onSay={askable.length > 0 ? ask : undefined} />} />
    </>;
}
