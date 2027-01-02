import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { TestCard, VERSION_COLUMN_PHONE_PX, VERSION_COLUMN_PX, VersionColumns } from './TestCard';
import { measureFigure, measureOf, uncountedWords, type DeploymentTestReading, type TestComparison, type TestMeasure } from './testReading';
import { unversionedNote } from './unversionedNote';
import { useNarrowPage } from './useNarrowPage';
import { VersionBadge } from './VersionBadge';
import { VersionNotes } from './VersionNotes';
import { versionLetter } from './versionWords';

type Limit = TestComparison['limits'][number];

/** "1 fewer of 100 visitors", in the unit of the limit. */
function allowedWords(kind: TestMeasure['kind'], { unit, direction, permittedWorsening }: Limit): string {
    if (kind === 'latency') return t('visitorVersions.slowerBy', { amount: measureFigure(kind, unit, permittedWorsening) });
    const amount = kind === 'rate' ? formatWithCachedNumberFormatter(permittedWorsening * 100, undefined, { maximumFractionDigits: 1 }) : measureFigure(kind, unit, permittedWorsening);
    if (kind === 'rate') return t(direction === 'higher' ? 'visitorVersions.fewerVisitors' : 'visitorVersions.moreVisitors', { amount });
    return t(direction === 'higher' ? 'visitorVersions.fewerBy' : 'visitorVersions.moreBy', { amount });
}

const VERDICT = { within: 'visitorVersions.stayedWithin', worse: 'visitorVersions.gotWorse', uncertain: 'visitorVersions.notRuledOut' } as const;

/** Today's number, the allowed way from it, and where the other version came out. */
function Track({ limit, value, before, kind, bad }: Readonly<{ limit: Limit; value: number; before: number; kind: TestMeasure['kind']; bad: boolean }>) {
    const worst = limit.direction === 'higher' ? before - limit.permittedWorsening : before + limit.permittedWorsening;
    const most = Math.max(before, value, worst, 0) * (kind === 'rate' ? 1.6 : 1.35) || 1;
    const place = (point: number) => `${Math.max(0, Math.min(1, point / most)) * 100}%` as const;
    const low = Math.max(0, Math.min(before, worst));
    return (
        <View style={styles.track} aria-hidden>
            <View style={styles.rail} />
            <View style={[styles.room, { left: place(low), width: `${Math.max(0, Math.min(1, (Math.max(before, worst) - low) / most)) * 100}%` }]} />
            <View style={[styles.stop, { left: place(Math.max(0, worst)) }]} />
            <View style={[styles.point, bad ? styles.pointBad : null, { left: place(value) }]} />
            <View style={[styles.point, styles.pointBefore, { left: place(before) }]} />
        </View>
    );
}

/** What the test must not make worse: every version while it runs, today's and the other one once it is over. */
export const TestLimits = React.memo(function TestLimits({ reading, choices, over, besideId, replaced, onAskAboutEvent }: Readonly<{
    reading: DeploymentTestReading;
    choices: readonly DeploymentVersionChoiceView[];
    over: boolean;
    /** The version the answer is about. */
    besideId: string | null;
    replaced: boolean;
    /** Lets an agent look at how this measure's event is sent. */
    onAskAboutEvent?: (measureId: string) => void;
}>) {
    const phone = useNarrowPage();
    const { limits, versions } = reading.comparison;
    if (limits.length === 0) return null;
    const columnPx = phone ? VERSION_COLUMN_PHONE_PX : VERSION_COLUMN_PX;
    const originalId = choices.find((choice) => choice.original)?.id;
    /** Why a number is missing something: of the event, or of each version whose people couldn't all be counted. */
    const uncounted = (limit: Limit, shown: readonly DeploymentVersionChoiceView[]) => {
        const note = unversionedNote(reading.comparison, limit, over, onAskAboutEvent);
        if (note) return <View style={styles.uncounted}><VersionNotes notes={[note]} /></View>;
        const missing = shown.flatMap((choice) => { const words = uncountedWords(reading, limit, [choice.id]); return words === null ? [] : [{ choice, words }]; });
        return missing.length === 0 ? null : (
            <View style={styles.uncounted}>
                {missing.map(({ choice, words }) => (
                    <View key={choice.id} testID={`visitor-test.limit.${limit.id}.uncounted.${choice.id}`} style={styles.missing}>
                        <VersionBadge original={choice.original} index={choices.indexOf(choice)} replaced={replaced} />
                        <Text variant="meta" style={[styles.quiet, styles.missingWords]}>{words}</Text>
                    </View>
                ))}
            </View>
        );
    };
    const at = (limit: Limit, id: string | null | undefined) => limit.versions.find((version) => version.version === id)?.value ?? null;
    const place = choices.findIndex((choice) => choice.id === besideId);
    if (over && place > 0) {
        return (
            <TestCard testID="visitor-test.limits" title={t('visitorVersions.limitsCard')}>
                <Text variant="body" style={[styles.quiet, styles.purpose]}>{t(replaced ? 'visitorVersions.limitsBefore' : 'visitorVersions.limitsToday', { version: versionLetter(place) })}</Text>
                {limits.map((limit, index) => {
                    const { title, kind } = measureOf(reading, limit.id);
                    const before = at(limit, originalId), value = at(limit, besideId);
                    const judgment = limit.contrasts.find((contrast) => contrast.version === besideId)?.judgment ?? 'uncertain';
                    const figure = (number: number) => measureFigure(kind, limit.unit, number);
                    const verdict = t(VERDICT[judgment]);
                    const [head, tail = ''] = t('visitorVersions.limitVerdict', { limit: allowedWords(kind, limit), verdict: '\u0000' }).split('\u0000');
                    return (
                        <View key={limit.id} style={[styles.limit, index === 0 ? null : styles.next]}>
                            <View style={styles.limitHead}>
                                <View style={styles.limitWords}>
                                    <Text variant="body" emphasis="medium" style={styles.strong}>{title}</Text>
                                    {kind === 'rate' ? <Text variant="meta" style={styles.quiet}>{t('visitorVersions.ofHundredVisitors')}</Text> : null}
                                </View>
                                {before === null || value === null ? null : <Text variant="body" emphasis="semiBold" style={styles.figure}>{figure(before) === figure(value) ? figure(value) : `${figure(before)} → ${figure(value)}`}</Text>}
                            </View>
                            {before === null || value === null ? null : <Track limit={limit} value={value} before={before} kind={kind} bad={judgment !== 'within'} />}
                            <Text variant="meta" style={[styles.quiet, styles.verdict]}>{head}<Text variant="meta" emphasis="semiBold" style={judgment === 'within' ? styles.strong : styles.bad}>{verdict}</Text>{tail}</Text>
                            {uncounted(limit, choices.filter((choice) => choice.original || choice.id === besideId))}
                        </View>
                    );
                })}
            </TestCard>
        );
    }
    const missed = versions.some((version) => version.couldntShow > 0);
    return (
        <TestCard testID="visitor-test.limits" title={t('visitorVersions.limitsCard')}>
            <VersionColumns label={t('visitorVersions.atMostHead')} choices={choices} columnPx={columnPx} replaced={replaced} />
            {limits.map((limit, index) => {
                const { title, kind } = measureOf(reading, limit.id);
                return (
                    <View key={limit.id} style={index === 0 ? null : styles.next}><View style={styles.row}>
                        <View style={styles.limitWords}>
                            <Text variant="body" emphasis="medium" style={styles.strong}>{title}</Text>
                            <Text variant="meta" style={styles.quiet}>{allowedWords(kind, limit)}</Text>
                        </View>
                        {choices.map((choice) => {
                            const value = at(limit, choice.id), worse = limit.contrasts.some((contrast) => contrast.version === choice.id && contrast.judgment === 'worse');
                            return <Text key={choice.id} variant="body" emphasis={worse ? 'semiBold' : undefined} style={[styles.cell, { width: columnPx }, worse ? styles.bad : null]} numberOfLines={1}>{value === null ? '–' : measureFigure(kind, limit.unit, value)}</Text>;
                        })}
                    </View>{uncounted(limit, choices)}</View>
                );
            })}
            {missed ? (
                <View style={[styles.row, styles.next]}>
                    <View style={styles.limitWords}>
                        <Text variant="body" emphasis="medium" style={styles.strong}>{t('visitorVersions.notShown')}</Text>
                        <Text variant="meta" style={styles.quiet}>{t('visitorVersions.notShownBody')}</Text>
                    </View>
                    {choices.map((choice) => {
                        const counted = versions.find((version) => version.version === choice.id);
                        return <Text key={choice.id} variant="body" style={[styles.cell, { width: columnPx }]} numberOfLines={1}>{choice.original || !counted || counted.assigned === 0 ? '–' : measureFigure('rate', 'rate', counted.couldntShow / counted.assigned)}</Text>;
                    })}
                </View>
            ) : null}
        </TestCard>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
    next: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    cell: { textAlign: 'right', color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    purpose: { marginBottom: theme.space.s4 },
    limit: { paddingVertical: theme.space.s12 },
    limitHead: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    limitWords: { flex: 1, minWidth: 0, paddingVertical: theme.space.s2 },
    figure: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    track: { height: 14, marginTop: theme.space.s8 },
    rail: { position: 'absolute', left: 0, right: 0, top: 6, height: 2, borderRadius: 1, backgroundColor: theme.colors.border.divider },
    room: { position: 'absolute', top: 5, height: 4, borderRadius: 2, backgroundColor: theme.colors.border.strong },
    stop: { position: 'absolute', top: 0, width: 2, height: 14, marginLeft: -1, borderRadius: 1, backgroundColor: theme.colors.text.secondary },
    point: { position: 'absolute', top: 2, width: 10, height: 10, marginLeft: -5, borderRadius: 5, backgroundColor: theme.colors.text.primary },
    pointBefore: { backgroundColor: theme.colors.surface.base, borderWidth: 1.75, borderColor: theme.colors.text.secondary },
    pointBad: { backgroundColor: theme.colors.state.warning.foreground },
    verdict: { marginTop: theme.space.s6 },
    uncounted: { paddingVertical: theme.space.s10, gap: theme.space.s8 },
    missing: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    missingWords: { flex: 1, minWidth: 0, paddingTop: theme.space.s2 },
    strong: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    bad: { color: theme.colors.state.warning.foreground },
}));
