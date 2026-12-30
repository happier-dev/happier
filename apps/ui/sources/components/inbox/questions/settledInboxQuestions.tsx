import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PAGE_ROW_METRICS, HAPPIER_WORK_PANE_METRICS, happierPageRowDividerWidth, useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

import { questionSet, type QuestionSetEntry } from '@/components/tools/renderers/workflow/questionSet';

import { inboxNeedsYouGroupOf, type InboxItem } from '../inboxItems';
import { isSettledQuestion, SettledQuestion } from './answerTogether/SettledQuestion';
import { putAwayFinishedQuestions } from './answerTogether/putAwayFinishedQuestions';
import type { InboxQuestion } from './inboxQuestions';
import { openQuestionSet } from './openQuestionSet';

const NONE: readonly QuestionSetEntry[] = [];

function createSettledReader() {
    let settled = NONE;
    return () => {
        // A question that closed by itself, with nothing answered, just leaves the list.
        const next = questionSet.readState().entries.filter(entry => isSettledQuestion(entry) && (entry.outcome !== 'replaced' || entry.answered > 0));
        if (next.length !== settled.length || next.some((entry, index) => entry !== settled[index])) settled = next.length ? next : NONE;
        return settled;
    };
}

export type SettledInboxRow = Readonly<{ entries: readonly QuestionSetEntry[]; /** Nothing else is asked on this row. */ alone: boolean }>;
const NO_ROWS: ReadonlyMap<string, SettledInboxRow> = new Map();

/** What was sent from **Answer together** stays where its question stood, with what became of it, until the person leaves the Inbox. */
export function useSettledInboxQuestions(items: readonly InboxItem[], questions: readonly InboxQuestion[], active: boolean):
    Readonly<{ items: readonly InboxItem[]; rows: ReadonlyMap<string, SettledInboxRow> }> {
    const [read] = React.useState(createSettledReader);
    const settled = React.useSyncExternalStore(questionSet.subscribe, read, read);
    const [places] = React.useState(() => new Map<string, Readonly<{ item: InboxItem; at: number }>>());
    React.useLayoutEffect(() => {
        if (!active) return;
        const byKey = new Map(items.map((item, at) => [item.key, { item, at }]));
        for (const { itemKey, member } of questions) {
            const place = byKey.get(itemKey);
            if (place) places.set(member.key, place);
        }
    }, [active, items, places, questions]);
    React.useEffect(() => {
        if (!active) return;
        return () => {
            putAwayFinishedQuestions();
            places.clear();
        };
    }, [active, places]);
    return React.useMemo(() => {
        if (!active || settled.length === 0) return { items, rows: NO_ROWS };
        const settledKeys = new Set(settled.map(entry => entry.key));
        const stillAsking = new Set(questions.filter(({ member }) => !settledKeys.has(member.key)).map(({ itemKey }) => itemKey));
        const listed = new Map(items.map(item => [item.key, item]));
        const rows = new Map<string, SettledInboxRow>();
        const gone: { item: InboxItem; at: number }[] = [];
        for (const entry of settled) {
            const place = places.get(entry.key);
            if (!place) continue;
            const { key } = place.item;
            const current = listed.get(key);
            const row = rows.get(key);
            if (!current && !row) gone.push(place);
            rows.set(key, { entries: [...row?.entries ?? [], entry],
                alone: !stillAsking.has(key) && (!current || inboxNeedsYouGroupOf(current) === 'decision') });
        }
        const next = [...items];
        for (const { item, at } of gone.sort((a, b) => a.at - b.at)) next.splice(Math.min(at, next.length), 0, item);
        return { items: gone.length ? next : items, rows };
    }, [active, items, places, questions, settled]);
}

const change = (key: string) => {
    questionSet.go(key);
    openQuestionSet({ view: 'check' });
};
const sendAgain = (key: string) => { void questionSet.send([key]); };
const look = (key: string) => { void questionSet.checkAgain(key); };

/** The answers of one Inbox row, on the row's own edges. */
export function SettledInboxQuestions({ entries, showDivider }: Readonly<{ entries: readonly QuestionSetEntry[]; showDivider: boolean }>) {
    const section = useHappierPageSection();
    return <View>
        <View style={section ? styles.pageRow : styles.paneRow}>
            {entries.map(entry => <SettledQuestion key={entry.key} entry={entry} onChange={change} onSendAgain={sendAgain} onLook={look} />)}
        </View>
        {showDivider && section ? <View style={{ height: happierPageRowDividerWidth(), backgroundColor: section.rowDividerColor }} /> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    pageRow: { gap: theme.space.s12, paddingVertical: 11, paddingLeft: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx, paddingRight: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx },
    paneRow: { gap: theme.space.s12, paddingVertical: theme.space.s8, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
}));
