import * as React from 'react';
import type { HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';

import { filterInboxQuestionsToFirstHome, type InboxQuestion } from './inboxQuestions';
import { openQuestionSet } from './openQuestionSet';

/** Starts the set with these questions, or goes on where it was left when one of them already holds an answer. */
export function answerQuestions(questions: readonly InboxQuestion[]): void {
    questionSet.start(questions.map(({ member }) => member));
    openQuestionSet();
}

const running = () => questionSet.readState().entries.some(entry => entry.outcome === null || typeof entry.outcome === 'object' || entry.outcome === 'unconfirmed');

/** At the head of the questions: answer them all in one go; while rows are being picked, pick all of them or none. */
export const AnswerQuestionsAction = React.memo(function AnswerQuestionsAction(props: Readonly<{
    questions: readonly InboxQuestion[];
    /** The rows under this head. */
    itemKeys: readonly string[];
    selection: HappierListMultiSelectionStore;
}>) {
    const { questions, itemKeys, selection } = props;
    const homeQuestions = React.useMemo(() => filterInboxQuestionsToFirstHome(questions), [questions]);
    const selected = React.useSyncExternalStore(selection.subscribe, () => selection.getSnapshot().selectedKeys, () => selection.getSnapshot().selectedKeys);
    const goesOn = React.useSyncExternalStore(questionSet.subscribe, running, running);
    if (selected.size > 0) {
        const all = itemKeys.every(key => selected.has(key));
        return <SectionActionButton testID="inbox.questions.select" title={t(all ? 'answerTogether.selectNone' : 'answerTogether.selectAll')}
            onPress={() => selection.setSelectedKeys(all ? [...selected].filter(key => !itemKeys.includes(key)) : [...new Set([...selected, ...itemKeys])])} />;
    }
    if (goesOn) return <SectionActionButton testID="inbox.questions.resume" title={t('answerTogether.resume')} icon="check-circle" onPress={() => openQuestionSet()} />;
    if (homeQuestions.length < 2) return null;
    return <SectionActionButton testID="inbox.questions.answer" title={t('answerTogether.open')} icon="check-circle" onPress={() => answerQuestions(homeQuestions)} />;
});
