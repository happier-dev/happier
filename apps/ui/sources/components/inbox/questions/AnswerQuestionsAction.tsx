import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';

import { filterInboxQuestionsToFirstHome, type InboxQuestion } from './inboxQuestions';
import { openQuestionSet } from './openQuestionSet';

type OpenQuestionSetOptions = NonNullable<Parameters<typeof openQuestionSet>[0]>;

/** Starts the set with these questions, or goes on where it was left when one of them already holds an answer. */
export function answerQuestions(questions: readonly InboxQuestion[], options?: OpenQuestionSetOptions): void {
    questionSet.start(questions.map(({ member }) => member));
    openQuestionSet(options);
}

const running = () => questionSet.readState().entries.some(entry => entry.outcome === null ? entry.sending || entry.answered > 0 : typeof entry.outcome === 'object' || entry.outcome === 'unconfirmed');

/** At the head of the questions: answer them all in one go, or pick all of them; while rows are being picked, only that. */
export const AnswerQuestionsAction = React.memo(function AnswerQuestionsAction(props: Readonly<{
    questions: readonly InboxQuestion[];
    /** The rows under this head. */
    itemKeys: readonly string[];
    selection: HappierListMultiSelectionStore;
    /** Where the answers show what became of them. */
    results?: OpenQuestionSetOptions['results'];
}>) {
    const { questions, itemKeys, selection, results } = props;
    const homeQuestions = React.useMemo(() => filterInboxQuestionsToFirstHome(questions), [questions]);
    const selected = React.useSyncExternalStore(selection.subscribe, () => selection.getSnapshot().selectedKeys, () => selection.getSnapshot().selectedKeys);
    const goesOn = React.useSyncExternalStore(questionSet.subscribe, running, running);
    const all = itemKeys.length > 0 && itemKeys.every(key => selected.has(key));
    const select = selected.size === 0 && itemKeys.length < 2 ? null
        : <SectionActionButton testID="inbox.questions.select" title={t(all ? 'answerTogether.selectNone' : 'answerTogether.selectAll')}
            onPress={() => selection.setSelectedKeys(all ? [...selected].filter(key => !itemKeys.includes(key)) : [...new Set([...selected, ...itemKeys])])} />;
    if (selected.size > 0) return select;
    return <View style={styles.actions}>
        {goesOn ? <SectionActionButton testID="inbox.questions.resume" title={t('answerTogether.resume')} icon="check-circle" onPress={() => openQuestionSet({ results })} />
            : homeQuestions.length > 1 ? <SectionActionButton testID="inbox.questions.answer" title={t('answerTogether.open')} icon="check-circle" onPress={() => answerQuestions(homeQuestions, { results })} /> : null}
        {select}
    </View>;
});

const styles = StyleSheet.create((theme) => ({ actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 } }));
