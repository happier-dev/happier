import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Svg, { Circle } from 'react-native-svg';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Slider } from '@/components/ui/forms/Slider';
import { Icon } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { SentenceLine, SentenceMenu } from './SentenceMenu';
import { countWord, sentenceStart } from './versionWords';
import { LONG_TEST_WEEKS, smallestSteps, testPlanDates, type TestDates, type TestEstimate, type TestPlan, type TestTraffic } from './testPlan';

const DAY_MS = 86_400_000;
const DOT_PX = 13;
const WEEK_CHOICES = [1, 2, 3, 4, 6, 8, 12];

export const weeksWords = (weeks: number) => formatWithCachedNumberFormatter(weeks, undefined, { style: 'unit', unit: 'week', unitDisplay: 'long' });
/** As prose writes it: four weeks. */
export const weeksInWords = (weeks: number) => weeks === 2 ? t('visitorVersions.twoWeeks') : weeksWords(weeks).replace(String(weeks), countWord(weeks));
export const daysWords = (days: number) => formatWithCachedNumberFormatter(days, undefined, { style: 'unit', unit: 'day', unitDisplay: 'long' });
/** How many days new visitors come. */
export const runDays = (dates: TestDates) => Math.round((dates.newVisitorsUntilMs - dates.startsAtMs) / DAY_MS);
/** Weeks where they are whole, otherwise days. */
export const runWords = (days: number) => days % 7 === 0 ? weeksWords(days / 7) : daysWords(days);
const dayWords = (atMs: number, nowMs: number) => formatWithCachedDateTimeFormatter(atMs, undefined, { day: 'numeric', month: 'long',
    ...(new Date(atMs).getFullYear() === new Date(nowMs).getFullYear() ? {} : { year: 'numeric' }) });
const oneDigit = (value: number) => formatWithCachedNumberFormatter(value, undefined, { maximumFractionDigits: 1 });

/** Every day new visitors come, seven beside each other. */
const Weeks = React.memo(function Weeks({ days }: Readonly<{ days: number }>) {
    const { theme } = useUnistyles();
    if (days > LONG_TEST_WEEKS * 7) return <Text style={styles.count} disableUiFontScaling>{days % 7 === 0 ? days / 7 : days}</Text>;
    return (
        <Svg width={7 * DOT_PX} height={Math.ceil(days / 7) * DOT_PX} aria-hidden>
            {Array.from({ length: days }, (_, index) => <Circle key={index} cx={(index % 7 + 0.5) * DOT_PX} cy={(Math.floor(index / 7) + 0.5) * DOT_PX} r={4} fill={theme.colors.text.primary} />)}
        </Svg>
    );
});

/** Of a hundred visitors: those who do it today, and those more a better version has to bring. */
const Difference = React.memo(function Difference({ today, wanted }: Readonly<{ today: number; wanted: number }>) {
    const { theme } = useUnistyles();
    const before = Math.round(today), after = Math.max(before + 1, Math.round(wanted));
    return (
        <Svg width={20 * 12} height={5 * 12} aria-hidden>
            {Array.from({ length: 100 }, (_, index) => <Circle key={index} cx={(index % 20 + 0.5) * 12} cy={(Math.floor(index / 20) + 0.5) * 12} r={4.4}
                fill={index < before ? theme.colors.text.primary : index < after ? theme.colors.state.success.foreground : theme.colors.border.default} />)}
        </Svg>
    );
});

/** The same hour on the days from `first` days later on. */
const dayItems = (fromMs: number, first: number, count: number) => Array.from({ length: count }, (_, index) => {
    const day = new Date(fromMs);
    day.setDate(day.getDate() + first + index);
    return { id: String(day.getTime()), title: formatWithCachedDateTimeFormatter(day.getTime(), undefined, { weekday: 'long', day: 'numeric', month: 'long' }) };
});

/** The people one version needs, as a crowd that grows with them. */
const People = React.memo(function People({ needed }: Readonly<{ needed: number }>) {
    const { theme } = useUnistyles();
    const count = Math.round(Math.min(620, Math.max(24, Math.sqrt(needed) * 4)));
    return (
        <Svg width={104} height={104} aria-hidden>
            {Array.from({ length: count }, (_, index) => {
                const away = Math.sqrt((index + 0.5) / 620) * 50, angle = index * 2.39996;
                return <Circle key={index} cx={52 + Math.cos(angle) * away} cy={52 + Math.sin(angle) * away} r={1.2} fill={theme.colors.text.primary} />;
            })}
        </Svg>
    );
});

/** How long the test takes, and what makes it shorter: opened, how small a difference it should find. */
export const TestLength = React.memo(function TestLength({ plan, untold, traffic, estimate, dates, nowMs, open, onOpenChange, onChange, shorter, disabled }: Readonly<{
    plan: TestPlan;
    /** Nothing can say how long a goal counted like this takes, so somebody chooses. */
    untold: boolean;
    traffic: TestTraffic | null | 'loading';
    estimate: TestEstimate | null;
    dates: TestDates | null;
    nowMs: number;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onChange: (plan: TestPlan) => void;
    /** One press that makes a very long test shorter. */
    shorter: readonly Readonly<{ id: string; title: string; onPress: () => void }>[];
    disabled: boolean;
}>) {
    const { theme } = useUnistyles();
    const days = dates ? runDays(dates) : null;
    const long = days !== null && days > LONG_TEST_WEEKS * 7;
    const known = !untold && traffic !== 'loading' && traffic?.goalRate != null && traffic.goalRate > 0 ? traffic : null;
    const steps = known ? smallestSteps(known.goalRate!) : [];
    const step = steps.reduce((best, value, index) => Math.abs(value - plan.smallest) < Math.abs(steps[best]! - plan.smallest) ? index : best, 0);
    const title = days === null ? traffic === 'loading' ? t('visitorVersions.lengthReading') : t('visitorVersions.lengthUnknown')
        : long ? t('visitorVersions.lengthLong', { time: runWords(days) }) : sentenceStart(days % 7 === 0 ? weeksInWords(days / 7) : daysWords(days).replace(String(days), countWord(days)));
    const startItems = [{ id: 'now', title: t('visitorVersions.startsNow') }, ...dayItems(new Date(nowMs).setHours(0, 0, 0, 0), 1, 14)];
    const weekItems = [...(untold ? [] : [{ id: 'needed', title: t('visitorVersions.asLongAsNeeded'), subtitle: t('visitorVersions.wholeWeeksBody') }]),
        ...WEEK_CHOICES.map((count) => ({ id: String(count), title: weeksWords(count) })), { id: 'dates', title: t('visitorVersions.otherDates') }];
    const otherDates = plan.otherDates ? dates : null;
    const startId = plan.startsAtMs === null ? 'now' : String(plan.startsAtMs);
    const weekId = plan.weeks === null ? 'needed' : String(plan.weeks);
    return (
        <View style={styles.card}>
            <ExpandableItem testID="visitor-start.length" expanded={open} onExpandedChange={onOpenChange} showDivider={false} header={({ headerProps }) => (
                <Pressable {...headerProps} testID="visitor-start.length.open" style={styles.head}>
                    {days === null ? null : <View style={styles.weeks}><Weeks days={days} /></View>}
                    <View style={styles.words}>
                        <Text variant="title" emphasis="semiBold" style={long ? styles.long : styles.title}>{title}</Text>
                        <Text variant="body" style={styles.quiet}>{dates ? t(dates.startsAtMs > nowMs ? 'visitorVersions.lengthDatesFrom' : 'visitorVersions.lengthDates', { start: dayWords(dates.startsAtMs, nowMs), last: dayWords(dates.newVisitorsUntilMs, nowMs), result: dayWords(dates.resultOnMs, nowMs) })
                            : traffic === 'loading' ? '' : t(untold ? 'visitorVersions.lengthCantTell' : 'visitorVersions.lengthPick')}</Text>
                    </View>
                    <Icon name={open ? 'caret-up' : 'caret-down'} size={12} color={theme.colors.text.secondary} />
                </Pressable>
            )}>
                <View style={styles.body}>
                    {known ? <>
                        <Text variant="label" emphasis="semiBold" style={styles.title}>{t('visitorVersions.howSmall')}</Text>
                        <View style={styles.pictures}>
                            <View style={styles.picture}>
                                <Difference today={known.goalRate!} wanted={plan.smallest} />
                                <Text variant="heading" emphasis="semiBold" style={styles.title}>{`${oneDigit(plan.smallest)} ${t('visitorVersions.ofHundredPlain')}`}</Text>
                                <Text variant="body" style={styles.quiet}>{t('visitorVersions.insteadOf', { before: oneDigit(known.goalRate!) })}</Text>
                            </View>
                            {estimate ? <View style={styles.picture}>
                                <People needed={estimate.needed} />
                                <Text variant="heading" emphasis="semiBold" style={styles.title}>{t('visitorVersions.people', { people: formatWithCachedNumberFormatter(estimate.needed) })}</Text>
                                <Text variant="body" style={styles.quiet}>{t('visitorVersions.forEach')}</Text>
                            </View> : null}
                        </View>
                        <View>
                            <Slider testID="visitor-start.smallest" min={0} max={steps.length - 1} step={1} value={step} disabled={disabled} accessibilityLabel={t('visitorVersions.howSmall')}
                                formatValueText={(value) => `${oneDigit(steps[Math.round(value)]!)} ${t('visitorVersions.ofHundredPlain')}`}
                                onValueChange={(value) => onChange({ ...plan, smallest: steps[Math.round(value)]! })} />
                            <View style={styles.ends}>
                                <Text variant="meta" style={styles.quiet}>{t('visitorVersions.hairBetter')}</Text>
                                <Text variant="meta" style={styles.quiet}>{t('visitorVersions.lotBetter')}</Text>
                            </View>
                        </View>
                        <Text variant="body" style={styles.quiet}>{t('visitorVersions.smallerTakesMore', { people: formatWithCachedNumberFormatter(known.visitorsPerWeek) })}</Text>
                    </> : null}
                    {otherDates ? <SentenceLine size="body" text={(marks) => t('visitorVersions.untilAndResult', { last: marks.last!, result: marks.result! })} slots={{
                        last: <SentenceMenu raised size="body" testID="visitor-start.until" label={t('visitorVersions.howLong')} value={dayWords(otherDates.newVisitorsUntilMs, nowMs)} selectedId={String(otherDates.newVisitorsUntilMs)}
                            items={[{ id: 'weeks', title: t('visitorVersions.wholeWeeks') }, ...dayItems(otherDates.startsAtMs, 1, WEEK_CHOICES.at(-1)! * 7)]}
                            onSelect={(id) => onChange({ ...plan, otherDates: id === 'weeks' ? undefined : { ...otherDates, newVisitorsUntilMs: Number(id) } })} />,
                        result: <SentenceMenu raised size="body" testID="visitor-start.result" label={t('visitorVersions.howLong')} value={dayWords(otherDates.resultOnMs, nowMs)} selectedId={String(otherDates.resultOnMs)}
                            items={dayItems(otherDates.newVisitorsUntilMs, plan.goal.withinDays, 28)} onSelect={(id) => onChange({ ...plan, otherDates: { ...otherDates, resultOnMs: Number(id) } })} />,
                    }} /> : <SentenceLine size="body" text={(marks) => t('visitorVersions.startAndRun', { start: marks.start!, time: marks.time! })} slots={{
                        start: <SentenceMenu raised size="body" testID="visitor-start.when" label={t('visitorVersions.start')} value={startItems.find((item) => item.id === startId)?.title ?? t('visitorVersions.startsNow')} items={startItems} selectedId={startId}
                            onSelect={(id) => onChange({ ...plan, startsAtMs: id === 'now' ? null : Number(id) })} />,
                        time: <SentenceMenu raised size="body" testID="visitor-start.weeks" label={t('visitorVersions.howLong')} value={weekItems.find((item) => item.id === weekId)?.title ?? (plan.weeks === null ? t('visitorVersions.chooseLength') : weeksWords(plan.weeks))} items={weekItems} selectedId={weekId}
                            onSelect={(id) => onChange(id === 'dates' ? { ...plan, otherDates: dates ?? testPlanDates({ ...plan, weeks: 2 }, null, nowMs) ?? undefined } : { ...plan, weeks: id === 'needed' ? null : Number(id) })} />,
                    }} />}
                </View>
            </ExpandableItem>
            {long ? (
                <View style={styles.warning}>
                    <Icon name="warning-circle" size={16} color={theme.colors.state.warning.foreground} />
                    <View style={styles.warningWords}>
                        <Text variant="body" style={styles.title}>{t('visitorVersions.lengthShorter')}</Text>
                        <View style={styles.shorter}>{shorter.map((choice) => <RoundButton key={choice.id} testID={`visitor-start.shorter.${choice.id}`} size="small" display="secondary" title={choice.title} disabled={disabled} onPress={choice.onPress} />)}</View>
                    </View>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset, paddingHorizontal: theme.space.s16 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, minHeight: 72, paddingVertical: theme.space.s14 },
    weeks: { width: 7 * DOT_PX, alignItems: 'flex-start' },
    count: { ...Typography.default('semiBold'), fontSize: 40, lineHeight: 46, letterSpacing: -1, color: theme.colors.text.primary },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    long: { color: theme.colors.state.warning.foreground },
    quiet: { color: theme.colors.text.secondary },
    body: { gap: theme.space.s14, borderTopWidth: 1, borderTopColor: theme.colors.border.divider, paddingTop: theme.space.s14, paddingBottom: theme.space.s16 },
    pictures: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    picture: { flexGrow: 1, flexBasis: 220, alignItems: 'center', justifyContent: 'flex-end' },
    ends: { flexDirection: 'row', justifyContent: 'space-between' },
    warning: { flexDirection: 'row', gap: theme.space.s10, marginHorizontal: -theme.space.s8, marginBottom: theme.space.s8, padding: theme.space.s12, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.state.warning.background },
    warningWords: { flex: 1, gap: theme.space.s8 },
    shorter: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
