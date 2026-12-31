import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DeploymentVersionChoiceView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { ShareBoard } from '@/components/projects/deployments/versions/ShareBoard';
import { daysWords, weeksWords } from '@/components/projects/deployments/versions/TestLength';
import { testDayWords } from '@/components/projects/deployments/versions/testNow';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { ExperimentAnswerSource, ExperimentVisitorsAway } from './experimentStartDraft';
import {
    countExperimentRounds, EXPERIMENT_LATER_DAYS, EXPERIMENT_ROUND_DAYS, firstExperimentResultMs, listExperimentEnds, readExperimentVisitorProblem,
    type ExperimentVisitorDraft, type ExperimentVisitorNext, type ExperimentVisitorWinner,
} from './experimentVisitorDraft';

const SOURCES: readonly ExperimentAnswerSource[] = ['measurement', 'visitors'];
const WINNERS: readonly ExperimentVisitorWinner[] = ['person', 'results'];
const NEXT: readonly ExperimentVisitorNext[] = ['ask', 'continue'];
/** "1 week", or the days where they make no whole weeks. */
export const lengthWords = (days: number) => days > 0 && days % 7 === 0 ? weeksWords(days / 7) : daysWords(days);

type Fields = Readonly<{ draft: ExperimentVisitorDraft; nowMs: number; onChange: (patch: Partial<ExperimentVisitorDraft>) => void }>;

/** Where the answer comes from; for visitors, who picks the winner and whether the next versions ask first. */
export function ExperimentAnswerFields(props: Fields & Readonly<{ source: ExperimentAnswerSource; onSource: (source: ExperimentAnswerSource) => void; away?: ExperimentVisitorsAway | null; wayOut?: React.ReactNode }>) {
    const { draft, source, onChange, away } = props;
    const visitors = source === 'visitors';
    return (
        <View style={styles.root}>
            <View style={styles.pair}>
                <FieldItem label={t('experimentVisitors.start.answerTitle')} style={styles.half}>
                    <ValueFieldSelect testID="experiment-start-source" label={t('experimentVisitors.start.answerTitle')} fill selectedId={source}
                        items={SOURCES.map((id) => ({ id, title: t(`experimentVisitors.start.answer.${id}.title`), subtitle: id === 'visitors' && away ? t(`experimentVisitors.start.problems.${away}`) : t(`experimentVisitors.start.answer.${id}.line`), disabled: id === 'visitors' && Boolean(away) }))}
                        onSelect={(id) => { const next = SOURCES.find((item) => item === id); if (next) props.onSource(next); }} />
                </FieldItem>
                <View style={[styles.half, styles.beside]}>
                    <Text variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>{away ? t(`experimentVisitors.start.problems.${away}`)
                        : visitors ? t('experimentVisitors.start.roundLine', { time: lengthWords(draft.roundDays), date: testDayWords(firstExperimentResultMs(draft, props.nowMs)) })
                        : t('experimentVisitors.start.answer.measurement.line')}</Text>
                    {away ? props.wayOut : null}
                </View>
            </View>
            {visitors ? (
                <View style={styles.pair}>
                    <FieldItem label={t('experimentVisitors.start.winnerTitle')} style={styles.half}>
                        <ValueFieldSelect testID="experiment-start-winner" label={t('experimentVisitors.start.winnerTitle')} fill selectedId={draft.winner}
                            items={WINNERS.map((id) => ({ id, title: t(`experimentVisitors.start.winner.${id}.title`), subtitle: t(`experimentVisitors.start.winner.${id}.line`) }))}
                            onSelect={(id) => { const winner = WINNERS.find((item) => item === id); if (winner) onChange({ winner }); }} />
                    </FieldItem>
                    <FieldItem label={t('experimentVisitors.start.nextTitle')} style={styles.half}>
                        <ValueFieldSelect testID="experiment-start-next" label={t('experimentVisitors.start.nextTitle')} fill selectedId={draft.next}
                            items={NEXT.map((id) => ({ id, title: t(`experimentVisitors.start.next.${id}.title`), subtitle: id === 'ask' && draft.winner === 'person' ? t('experimentVisitors.start.askInOne') : t(`experimentVisitors.start.next.${id}.line`) }))}
                            onSelect={(id) => { const next = NEXT.find((item) => item === id); if (next) onChange({ next }); }} />
                    </FieldItem>
                    {draft.winner === 'results' ? <Text variant="body" style={styles.quiet}>{t('experimentVisitors.start.resultsLine')}</Text> : null}
                </View>
            ) : null}
        </View>
    );
}

/** Under Options: how many rounds, how long each is, when everything ends, and who sees what. */
export function ExperimentVisitorOptions(props: Fields & Readonly<{ place?: string }>) {
    const { draft, nowMs, onChange } = props;
    const { theme } = useUnistyles();
    const problem = readExperimentVisitorProblem(draft, nowMs);
    const fits = countExperimentRounds(draft, nowMs);
    const rounds = Number(draft.maxRounds);
    const choices = React.useMemo(() => draft.shares.map((_, index): DeploymentVersionChoiceView => {
        // The badge below says Today, A or B: the part itself has room for one word.
        const name = t(index === 0 ? 'experimentVisitors.start.boardBest' : 'experimentVisitors.start.boardNew');
        return { id: String(index), name, sentence: null, original: index === 0, value: { kind: 'text', text: name }, picture: null };
    }), [draft.shares]);
    // Another length keeps the number of rounds that was agreed, not the day.
    const setLength = (length: Partial<Pick<ExperimentVisitorDraft, 'roundDays' | 'laterDays'>>) => {
        const next = { ...draft, ...length };
        const durationMs = Math.max(1, fits) * (next.roundDays + next.laterDays) * 86_400_000;
        onChange({ ...length, endsAtMs: nowMs + durationMs, durationMs });
    };
    return (
        <View style={styles.options}>
            {props.place === undefined ? null : <View style={styles.place}>
                <View style={styles.placeMark}><Icon name="users" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /></View>
                <View style={styles.fill}>
                    <Text variant="body" emphasis="medium">{t('experimentVisitors.start.splitBy', { place: props.place })}</Text>
                    <Text variant="body" style={styles.quiet}>{t('experimentVisitors.start.splitLine')}</Text>
                </View>
            </View>}
            <View style={styles.pair}>
                <FieldItem label={t('experimentVisitors.start.roundsTitle')} style={styles.half} supportingText={problem === null && rounds <= fits ? t('experimentVisitors.start.stopsFirst') : undefined}>
                    <FieldTextInput value={draft.maxRounds} onChangeText={(maxRounds) => onChange({ maxRounds })} accessibilityLabel={`${t('experimentVisitors.start.roundsTitle')}: ${t('experimentVisitors.start.roundsUnit')}`}
                        inputMode="numeric" error={problem === 'rounds_missing' ? t('experimentVisitors.start.problems.rounds_missing') : null} testID="experiment-start-rounds" />
                </FieldItem>
                <FieldItem label={t('experimentVisitors.start.endTitle')} style={styles.half} supportingText={fits < 1 ? t('experimentVisitors.start.problems.end_too_early') : rounds > fits ? t('experimentVisitors.start.stopsFirst') : t('experimentVisitors.start.enoughFor', { count: fits })}>
                    <ValueFieldSelect testID="experiment-start-end" label={t('experimentVisitors.start.endTitle')} fill selectedId={String(draft.endsAtMs)}
                        items={listExperimentEnds(draft, nowMs).map((endsAtMs) => ({ id: String(endsAtMs), title: testDayWords(endsAtMs), subtitle: t('experimentVisitors.start.enoughFor', { count: countExperimentRounds({ ...draft, endsAtMs }, nowMs) }) }))}
                        onSelect={(id) => { const endsAtMs = Number(id); onChange({ endsAtMs, durationMs: endsAtMs - nowMs }); }} />
                </FieldItem>
            </View>
            <View style={styles.pair}>
                <FieldItem label={t('experimentVisitors.start.lengthTitle')} style={styles.half}>
                    <ValueFieldSelect testID="experiment-start-length" label={t('experimentVisitors.start.lengthTitle')} fill selectedId={String(draft.roundDays)}
                        items={EXPERIMENT_ROUND_DAYS.map((days) => ({ id: String(days), title: lengthWords(days) }))} onSelect={(id) => setLength({ roundDays: Number(id) })} />
                </FieldItem>
                <FieldItem label={t('experimentVisitors.start.laterTitle')} style={styles.half} supportingText={t('experimentVisitors.start.laterLine')}>
                    <ValueFieldSelect testID="experiment-start-later" label={t('experimentVisitors.start.laterTitle')} fill selectedId={String(draft.laterDays)}
                        items={EXPERIMENT_LATER_DAYS.map((days) => ({ id: String(days), title: days === 0 ? t('experimentVisitors.start.laterNone') : lengthWords(days) }))} onSelect={(id) => setLength({ laterDays: Number(id) })} />
                </FieldItem>
            </View>
            <FieldItem label={t('experimentVisitors.start.sharesTitle')} supportingText={t('experimentVisitors.start.sharesLine')}>
                <ShareBoard choices={choices} shares={draft.shares} onChange={(shares) => onChange({ shares })} />
            </FieldItem>
        </View>
    );
}

/** What the window promises beside Start. */
export function describeExperimentVisitorNote(draft: Pick<ExperimentVisitorDraft, 'shares'>): string {
    const share = 100 - draft.shares[0]!;
    return share === 50 ? t('experimentVisitors.start.noteHalf') : t('experimentVisitors.start.note', { share: String(share) });
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16 },
    options: { gap: theme.space.s16 },
    pair: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    half: { flexGrow: 1, flexBasis: 200, minWidth: 0 },
    beside: { justifyContent: 'flex-end' },
    fill: { flex: 1, minWidth: 0 },
    place: { flexDirection: 'row', gap: theme.space.s10 },
    placeMark: { height: 20, justifyContent: 'center' },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
