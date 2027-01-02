import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { RouteRemovalStepConsumer } from '@/utils/navigation/RouteRemovalStepConsumer';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { FIRST_LINE_DAY } from './TestLine';
import { partRowWords, partVersionFigure, TEST_PART_CARDS, type TestPart, type TestPartKind } from './TestParts';
import { measureFigure, measureOf, measureSuffix, uncountedWords, type DeploymentTestReading } from './testReading';
import { unversionedNote } from './unversionedNote';
import { VersionPicture } from './VersionPicture';
import { versionLetter, versionName, versionValueWords } from './versionWords';

const COLUMN_PX = 62;

type Row = Readonly<{ id: string; title: string; more?: string; note?: string | null; before: string; now: string }>;

/** One question about this version, beside today's. */
function Rows({ title, rows, columns }: Readonly<{ title: string; rows: readonly Row[]; columns?: Readonly<{ before: string; now: string }> }>) {
    if (rows.length === 0) return null;
    return (
        <View>
            <Text variant="body" emphasis="semiBold" style={styles.quiet} accessibilityRole="header">{title}</Text>
            {columns ? <View style={styles.row}><View style={styles.words} /><Text variant="meta" style={[styles.before, styles.quiet]}>{columns.before}</Text><Text variant="meta" style={[styles.now, styles.quiet]}>{columns.now}</Text></View> : null}
            {rows.map((row, index) => (
                <View key={row.id} style={[styles.row, index === 0 ? null : styles.next]}>
                    <View style={styles.words}>
                        <Text variant="body" emphasis="medium" style={styles.strong}>{row.title}</Text>
                        {row.more ? <Text variant="meta" style={styles.quiet}>{row.more}</Text> : null}
                        {row.note ? <Text variant="meta" style={styles.quiet}>{row.note}</Text> : null}
                    </View>
                    <Text variant="body" style={[styles.before, styles.quiet]}>{row.before}</Text>
                    <Text variant="body" emphasis="semiBold" style={[styles.now, styles.strong]}>{row.now}</Text>
                </View>
            ))}
        </View>
    );
}


/** "B: Two columns"; today's version has no letter. */
export function versionPaneTitle(choice: DeploymentVersionChoiceView, place: number): string {
    const name = versionName(choice) || versionValueWords(choice);
    return choice.original ? name || t('visitorVersions.original') : [versionLetter(place), name].filter(Boolean).join(': ');
}

/** One version, large, with its numbers below it. It stands beside the test, and is a page of its own where there is no room for both. */
export const TestVersionPane = React.memo(function TestVersionPane({ choices, versionId, reading, over, replaced, parts, onSelect, onClose, onOpenProduct, keep, inBar = false }: Readonly<{
    choices: readonly DeploymentVersionChoiceView[];
    versionId: string;
    /** Null before anything was counted. */
    reading: DeploymentTestReading | null;
    over: boolean;
    replaced: boolean;
    /** What the visitors used and where they came from. */
    parts?: readonly Readonly<{ kind: TestPartKind; part: TestPart }>[];
    onSelect: (versionId: string) => void;
    onClose: () => void;
    onOpenProduct?: () => void;
    /** The answer names this version, and somebody may keep it. */
    keep?: Readonly<{ title: string; busy: boolean; onPress: () => void }>;
    /** As a page: the app bar already holds its name and Back. */
    inBar?: boolean;
}>) {
    const page = useHappierCollectionLayout()?.mode === 'stacked';
    const place = choices.findIndex((choice) => choice.id === versionId), choice = choices[place];
    if (!choice) return null;
    const original = choices.find((candidate) => candidate.original);
    const today = t(replaced ? 'visitorVersions.before' : 'visitorVersions.today'), letter = choice.original ? today : versionLetter(place);
    const main = reading && (over || reading.comparison.cohorts.length >= FIRST_LINE_DAY) ? reading.comparison.goals.find((goal) => goal.purpose === 'main') : undefined;
    const counted = main?.versions.find((version) => version.version === versionId);
    const unversioned = reading && main ? unversionedNote(reading.comparison, main, over) : null;
    const uncounted = reading && main ? uncountedWords(reading, main, [versionId]) : null;
    const kind = reading && main ? measureOf(reading, main.id).kind : 'rate';
    const figure = (value: number) => measureFigure(kind, main!.unit, value);
    const people = formatWithCachedNumberFormatter(counted?.n ?? 0), range = counted?.range;
    const basis = !counted || counted.value === null ? '' : uncounted ?? (!range ? t('visitorVersions.people', { people })
        : kind === 'rate' ? t('visitorVersions.countRange', { count: formatWithCachedNumberFormatter(Math.round(counted.value * counted.n)), people, low: figure(range.lower), high: figure(range.upper) })
            : t('visitorVersions.fromRange', { people, low: figure(range.lower), high: figure(range.upper) }));
    const measured = (measure: DeploymentTestReading['comparison']['goals'][number] | DeploymentTestReading['comparison']['limits'][number], more?: string): Row => {
        const { title, kind: how } = measureOf(reading!, measure.id);
        const at = (id: string | undefined) => { const value = measure.versions.find((version) => version.version === id)?.value ?? null; return value === null ? '–' : measureFigure(how, measure.unit, value); };
        return { id: measure.id, title, ...(more ? { more } : {}), note: uncountedWords(reading!, measure, choice.original || !original ? [versionId] : [original.id, versionId]), before: choice.original ? '' : at(original?.id), now: at(versionId) };
    };
    const columns = { before: choice.original ? '' : today, now: letter };
    const step = (by: number) => { const next = choices[place + by]; if (next) onSelect(next.id); };
    const close = <IconButton testID="visitor-test.version.close" iconName={page ? 'arrow-left' : 'x'} variant="plain" accessibilityLabel={t(page ? 'common.back' : 'common.close')} onPress={onClose} />;
    return (
        <View style={styles.pane} testID="visitor-test.version-pane">
            {/* A page of its own: the browser's and the device's Back return to the test too. */}
            {page ? <RouteRemovalStepConsumer active keepsPage consume={() => { onClose(); return true; }} /> : null}
            {page && inBar ? null : <View style={styles.head}>
                {page ? close : null}
                <Text variant="label" emphasis="semiBold" style={[styles.strong, styles.words]} numberOfLines={1} accessibilityRole="header">{versionPaneTitle(choice, place)}</Text>
                {page ? null : close}
            </View>}
            <ItemList style={styles.scroll}>
                <View style={styles.body}>
                    <View style={styles.steps}>
                        <IconButton testID="visitor-test.version.previous" iconName="arrow-left" variant="plain" disabled={place === 0} accessibilityLabel={t('visitorVersions.previousVersion')} onPress={() => step(-1)} />
                        <IconButton testID="visitor-test.version.next" iconName="arrow-right" variant="plain" disabled={place === choices.length - 1} accessibilityLabel={t('visitorVersions.nextVersion')} onPress={() => step(1)} />
                    </View>
                    <VersionPicture version={choice} letter={versionLetter(place)} />
                    {choice.sentence ? <Text variant="label" style={styles.quiet}>{choice.sentence}</Text> : null}
                    {counted && counted.value !== null ? (
                        <View>
                            <View style={styles.figure}>
                                <Text style={styles.large} disableUiFontScaling>{figure(counted.value)}</Text>
                                <Text variant="body" style={styles.quiet}>{measureSuffix(kind, !over)}</Text>
                            </View>
                            <Text variant="meta" style={styles.strong}>{basis}</Text>
                        </View>
                    ) : <Text variant="body" style={styles.quiet}>{unversioned?.text ?? uncounted ?? t(reading ? 'visitorVersions.firstNumbers' : 'visitorVersions.notStartedNumbers')}</Text>}
                    {reading && main ? <>
                        <Rows title={t('visitorVersions.furtherGoals')} columns={columns} rows={reading.comparison.goals.filter((goal) => goal !== main).map((goal) => measured(goal))} />
                        <Rows title={t('visitorVersions.lineLimits')} columns={columns} rows={reading.comparison.limits.map((limit) => measured(limit, measureOf(reading, limit.id).kind === 'rate' ? t('visitorVersions.ofHundredVisitors') : undefined))} />
                        {(parts ?? []).filter(({ part }) => part.status === 'ready').map(({ kind: what, part }) => (
                            <Rows key={what} columns={columns} title={t(TEST_PART_CARDS.find((card) => (card.kinds as readonly TestPartKind[]).includes(what))!.title)} rows={part.rows.map((row) => ({
                                id: row.key ?? '', title: partRowWords(what, row.key), before: choice.original ? '' : partVersionFigure(row, original?.id, { kind, unit: main.unit }), now: partVersionFigure(row, versionId, { kind, unit: main.unit }),
                                more: t('visitorVersions.people', { people: formatWithCachedNumberFormatter(row.versions.find((version) => version.version === versionId)?.visitors ?? 0) }),
                            }))} />
                        ))}
                    </> : null}
                </View>
            </ItemList>
            {main && (onOpenProduct || keep) ? (
                <View style={styles.foot}>
                    {onOpenProduct ? <RoundButton testID="visitor-test.version.product" display="secondary" style={page ? styles.wide : undefined} leading={<Icon name="chart-line" size={14} />} title={t('visitorVersions.openInProduct')} onPress={onOpenProduct} /> : null}
                    {keep ? <RoundButton testID="visitor-test.version.keep" style={page ? styles.wide : undefined} title={keep.title} loading={keep.busy} onPress={keep.onPress} /> : null}
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    pane: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 56, paddingHorizontal: theme.space.s20 },
    scroll: { flex: 1 },
    body: { gap: theme.space.s16, paddingHorizontal: theme.space.s20, paddingBottom: theme.space.s32 },
    steps: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s4 },
    figure: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: theme.space.s8 },
    large: { ...Typography.default('semiBold'), fontSize: 38, lineHeight: 44, letterSpacing: -1, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 36, gap: theme.space.s4 },
    next: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    words: { flex: 1, minWidth: 0 },
    before: { width: COLUMN_PX, textAlign: 'right', fontVariant: ['tabular-nums'] },
    now: { width: COLUMN_PX, textAlign: 'right', fontVariant: ['tabular-nums'] },
    foot: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s16, borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    wide: { flexGrow: 1 },
    strong: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
