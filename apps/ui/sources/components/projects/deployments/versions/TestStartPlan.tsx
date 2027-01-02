import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { CheckRow } from './CheckRow';
import type { CountedStartFilterRefusal, DeploymentVersionChoiceView } from './deploymentVersionViews';
import { SentenceLine, SentenceMenu } from './SentenceMenu';
import { StartLine } from './StartLine';
import { daysWords, runDays, runWords, TestLength } from './TestLength';
import { limitOfEvent, LONG_TEST_WEEKS, type TestDates, type TestEstimate, type TestEventChoice, type TestGoalPlan, type TestLimitPlan, type TestPlan, type TestStartNumbers, type TestTraffic } from './testPlan';
import { measureFigure } from './testReading';
import { NO_VISITOR_CHOICES, pickedVisitorWords, shareWords, testVisitorItems, type KnownVisitorChoices, type TestRuleAudience } from './testVisitorItems';
import { VersionEffectLine, VersionNotes, type VersionNote } from './VersionNotes';
import { hasPicturePlace } from './versionPictureBinding';
import { countWord, sentenceStart, testGroupWords, versionLetter, versionName } from './versionWords';

const WITHIN_DAYS = [1, 3, 7, 14, 30];
const PARTS = [100, 50, 20, 10];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'CNY', 'INR', 'BRL', 'MXN', 'PLN', 'CZK', 'SEK', 'NOK', 'DKK', 'RUB'];
const HARM_OF_HUNDRED = [0.2, 0.5, 1, 2, 5];
const HARM_MS = [100, 250, 500, 1000];

const withinWords = (days: number) => days === 1 ? t('visitorVersions.withinDay') : t('visitorVersions.withinDays', { words: countWord(days), days: String(days) });
const number = (value: number) => formatWithCachedNumberFormatter(value, undefined, { maximumFractionDigits: 1 });
const speed = (ms: number) => ms < 1000 ? formatWithCachedNumberFormatter(ms, undefined, { style: 'unit', unit: 'millisecond' }) : formatWithCachedNumberFormatter(ms / 1000, undefined, { style: 'unit', unit: 'second' });

const partWords = (part: number) => part === 100 ? t('visitorVersions.allOfThem') : part === 50 ? t('visitorVersions.halfOfThem') : shareWords(part);

type Line = 'length' | 'who' | 'also' | 'limits' | 'end' | 'know';

export type TestStartFilterRecovery = Readonly<{
    refusal: CountedStartFilterRefusal;
    prepareWithoutFilter(): void;
    prepareByHand(): void;
}>;

/** What the test looks for, how long it takes, and one line for everything already decided. */
export const TestStartPlan = React.memo(function TestStartPlan({ plan, numbers, choices, shares, taken, traffic, estimate, dates, nowMs, today, within, disabled, notes, filterRecovery, lengthAsked = 0, onChange, onEven, onFewNew, onTake, onAddEvent }: Readonly<{
    plan: TestPlan;
    numbers: TestStartNumbers;
    /** All versions; `taken` are those left out before the start. */
    choices: readonly DeploymentVersionChoiceView[];
    shares: readonly number[];
    taken: ReadonlySet<string>;
    traffic: TestTraffic | null | 'loading';
    estimate: TestEstimate | null;
    dates: TestDates | null;
    nowMs: number;
    /** What comes back after this test, as people know it. */
    today: string;
    /** Who the tested rule is for, when that isn't every visitor. */
    within?: TestRuleAudience;
    disabled: boolean;
    notes: readonly VersionNote[];
    filterRecovery?: TestStartFilterRecovery;
    /** Grows with each press beside Start that leads to how long the test runs. */
    lengthAsked?: number;
    onChange: (plan: TestPlan) => void;
    onEven: () => void;
    onFewNew: () => void;
    onTake: (versionId: string, out: boolean) => void;
    onAddEvent?: () => void;
}>) {
    const [open, setOpen] = React.useState<Line | null>(null);
    const lengthRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    const showLength = useEventCallback(() => {
        setOpen('length');
        revealInScrollSource(lengthRef.current, scrollSource, { reducedMotion });
    });
    React.useEffect(() => { if (lengthAsked > 0) showLength(); }, [lengthAsked, showLength]);
    const line = (id: Line) => ({ testID: `visitor-start.${id}`, open: open === id, onOpenChange: (next: boolean) => setOpen(next ? id : null) });
    const event = numbers.events.find((candidate) => candidate.name === plan.goal.event);
    const { goal } = plan;
    const setGoal = (next: TestGoalPlan) => onChange({ ...plan, goal: next });
    const counted = { event: goal.event, title: goal.title, condition: goal.condition, withinDays: goal.withinDays };
    // An amount is a number of its own event, so another event starts with its visitors again.
    const goalOf = (next: TestEventChoice): TestGoalPlan => ({ ...counted, event: next.name, title: next.title, condition: null, count: goal.count === 'often' ? 'often' : 'once' });
    const reading = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => reading.current?.abort(), []);
    const signal = () => (reading.current ??= new AbortController()).signal;
    /** The numbers an event carries, by its name. */
    const [properties, setProperties] = React.useState<Readonly<Record<string, readonly string[]>>>({});
    const amounts = properties[goal.event] ?? (goal.count === 'amount' ? [goal.valueProperty] : []);
    const readProperties = () => {
        const until = signal(), { event: name } = goal;
        void event?.loadNumericProperties?.(until).then((names) => { if (!until.aborted) setProperties((known) => ({ ...known, [name]: names })); }, () => {});
    };
    const setAmount = (valueProperty: string) => setGoal({ ...counted, count: 'amount', valueProperty,
        unit: goal.count === 'amount' && goal.unit !== goal.valueProperty ? goal.unit : valueProperty, direction: goal.count === 'amount' ? goal.direction : 'higher' });
    const [visitorChoices, setVisitorChoices] = React.useState<KnownVisitorChoices>(NO_VISITOR_CHOICES);
    const readVisitors = (dimension: keyof KnownVisitorChoices, offset = 0) => {
        const until = signal();
        void numbers.loadVisitorChoices?.(dimension, offset, until).then((next) => {
            if (next && !until.aborted) setVisitorChoices((known) => ({ ...known, [dimension]: offset === 0 ? next : { ...next, choices: [...known[dimension].choices, ...next.choices] } }));
        }, () => {});
    };
    const visitorItems = testVisitorItems(plan, visitorChoices, numbers.groups, within, numbers.ownSourceHosts);
    const setLimit = (id: string, allowed: number) => onChange({ ...plan, limits: plan.limits.map((limit) => limit.id === id ? { ...limit, allowed } : limit) });
    const conditions = event?.conditions ?? [];
    const conditionId = plan.goal.condition ? `${plan.goal.condition.key}\n${plan.goal.condition.value}` : '';
    const inTest = choices.filter((choice) => !taken.has(choice.id));
    const labelOf = (choice: DeploymentVersionChoiceView) => choice.original ? t('visitorVersions.today') : [versionLetter(choices.indexOf(choice)), versionName(choice)].filter(Boolean).join('. ');
    const even = Math.max(...shares) - Math.min(...shares) <= 1;
    const group = plan.visitors ? pickedVisitorWords(plan.visitors) : plan.groupIds?.length ? testGroupWords(plan.groupIds, numbers.groups) : within?.words ?? t('visitorVersions.withEverybody');
    const who = [sentenceStart(group), ...(plan.participation < 100 ? [partWords(plan.participation)] : []), ...(even ? [t('visitorVersions.spreadEven')] : [])].join(', ');
    const nearer = [...numbers.events].sort((a, b) => b.perWeek - a.perWeek).find((candidate) => candidate.name !== plan.goal.event && candidate.perWeek > (event?.perWeek ?? 0) * 1.5);
    const shorter = [
        ...(inTest.length > 2 ? [{ id: 'one', title: t('visitorVersions.onlyOneNew'), onPress: () => inTest.filter((choice) => !choice.original).slice(1).forEach((choice) => onTake(choice.id, true)) }] : []),
        ...(nearer ? [{ id: 'nearer', title: t('visitorVersions.countInstead', { goal: nearer.title }), onPress: () => setGoal(goalOf(nearer)) }] : []),
    ];
    const limitWords = (limit: TestLimitPlan, value: string) => t(limit.kind === 'speed' ? 'visitorVersions.atMostSlower' : limit.kind === 'errors' ? 'visitorVersions.atMostMore' : 'visitorVersions.atMostFewer', { value });
    const unsure = estimate ? plan.limits.filter((limit) => (estimate.surest[limit.id] ?? 0) > limit.allowed) : [];
    const known: VersionNote[] = [
        ...notes,
        { id: 'sees', icon: 'check-circle', text: t('visitorVersions.knowEnd', { version: today }) },
        { id: 'message', icon: 'bell', text: t(plan.decides === 'person' ? 'visitorVersions.knowMessage' : 'visitorVersions.knowNumbers') },
        { id: 'robots', icon: 'robot', text: t('visitorVersions.knowRobots') },
        { id: 'own', icon: 'users', text: t('visitorVersions.knowOwn') },
        { id: 'first', icon: 'eye', text: t('visitorVersions.knowFirst') },
    ];
    return (
        <View style={styles.root}>
            <SentenceLine text={(marks) => {
                const words = { thing: t(choices.some((choice) => choice.value.kind === 'page' || hasPicturePlace(choice)) ? 'visitorVersions.thePage' : 'visitorVersions.theVersion'), goal: marks.goal!, time: marks.time! };
                return goal.count === 'amount' ? t('visitorVersions.goalSentenceAmount', { ...words, most: marks.most!, number: marks.number ?? goal.valueProperty })
                    : t(goal.count === 'once' ? 'visitorVersions.goalSentence' : 'visitorVersions.goalSentenceOften', words);
            }} slots={{
                goal: <SentenceMenu testID="visitor-start.goal" label={t('visitorVersions.goal')} value={plan.goal.title} selectedId={plan.goal.event} search={numbers.events.length > 7} searchPlaceholder={t('visitorVersions.searchEvents')} onOpen={readProperties}
                    items={[{ id: '#count', testID: 'visitor-start.count', title: t('visitorVersions.countLabel'), segments: { selectedId: `#${plan.goal.count}`, options: [{ id: '#once', label: t('visitorVersions.countOnce') }, { id: '#often', label: t('visitorVersions.countOften') }, ...(amounts.length > 0 ? [{ id: '#amount', label: t('visitorVersions.countAmount') }] : [])] } },
                        ...numbers.events.map((candidate) => ({ id: candidate.name, title: candidate.title, subtitle: [candidate.meaning, t('visitorVersions.perWeek', { count: number(candidate.perWeek) })].filter(Boolean).join(' · '), searchText: candidate.name })),
                        ...(onAddEvent ? [{ id: '+', title: t('visitorVersions.addEvent'), subtitle: t('visitorVersions.addEventBody'), keepWhileSearching: true as const }] : [])]}
                    onSelect={(id) => {
                        if (id === '+') { onAddEvent?.(); return; }
                        if (id === '#once' || id === '#often') { setGoal({ ...counted, count: id === '#once' ? 'once' : 'often' }); return; }
                        if (id === '#amount') { if (goal.count !== 'amount') setAmount(amounts[0]!); return; }
                        const next = numbers.events.find((candidate) => candidate.name === id);
                        if (next && next.name !== goal.event) onChange({ ...plan, goal: goalOf(next), also: plan.also.filter((other) => other.event !== next.name) });
                    }} />,
                time: <SentenceMenu testID="visitor-start.within" label={t('visitorVersions.withinLabel')} value={withinWords(plan.goal.withinDays)} selectedId={String(plan.goal.withinDays)}
                    items={WITHIN_DAYS.map((days) => ({ id: String(days), title: withinWords(days) }))} onSelect={(id) => setGoal({ ...goal, withinDays: Number(id) })} />,
                ...(goal.count === 'amount' ? {
                    most: <SentenceMenu testID="visitor-start.direction" label={t('visitorVersions.goal')} value={t(goal.direction === 'higher' ? 'visitorVersions.theMost' : 'visitorVersions.theLeast')} selectedId={goal.direction}
                        items={[{ id: 'higher', title: t('visitorVersions.theMost') }, { id: 'lower', title: t('visitorVersions.theLeast') }]} onSelect={(id) => setGoal({ ...goal, direction: id === 'lower' ? 'lower' : 'higher' })} />,
                    ...(amounts.length > 1 ? { number: <SentenceMenu testID="visitor-start.number" label={t('visitorVersions.countAmount')} value={goal.valueProperty} selectedId={goal.valueProperty} search={amounts.length > 7}
                        items={amounts.map((name) => ({ id: name, title: name }))} onSelect={setAmount} /> } : {}),
                } : {}),
            }} />
            {goal.count === 'amount' ? <SentenceLine size="body" text={(marks) => t('visitorVersions.countedIn', { unit: marks.unit! })} slots={{
                unit: <SentenceMenu size="body" testID="visitor-start.unit" label={t('visitorVersions.countAmount')} value={goal.unit === goal.valueProperty ? t('visitorVersions.plainNumbers') : goal.unit} selectedId={goal.unit === goal.valueProperty ? '' : goal.unit} search
                    items={[{ id: '', title: t('visitorVersions.plainNumbers') }, ...CURRENCIES.map((unit) => ({ id: unit, title: unit, subtitle: measureFigure('amount', unit, 12.5) }))]} onSelect={(id) => setGoal({ ...goal, unit: id || goal.valueProperty })} />,
            }} /> : null}
            {conditions.length > 0 ? <SentenceLine size="body" text={(marks) => t('visitorVersions.onlyWhen', { condition: marks.condition! })} slots={{
                condition: <SentenceMenu size="body" testID="visitor-start.condition" label={t('visitorVersions.goal')} value={plan.goal.condition?.title ?? t('visitorVersions.anyOfThem')} selectedId={conditionId}
                    items={[{ id: '', title: t('visitorVersions.anyOfThem') }, ...conditions.map((condition) => ({ id: `${condition.key}\n${condition.value}`, title: condition.title }))]}
                    onSelect={(id) => setGoal({ ...goal, condition: conditions.find((condition) => `${condition.key}\n${condition.value}` === id) ?? null })} />,
            }} /> : null}
            {filterRecovery ? <VersionEffectLine note={{ tone: 'refused', text: t('visitorVersions.filterReadable', { condition: plan.goal.condition?.title ?? '' }) }}>
                <RoundButton testID="visitor-start.filter.all" size="small" title={t('visitorVersions.filterCountAll')} disabled={disabled} onPress={filterRecovery.prepareWithoutFilter} />
                <RoundButton testID="visitor-start.filter.byHand" size="small" display="secondary" title={t('visitorVersions.filterByHand')} disabled={disabled} onPress={filterRecovery.prepareByHand} />
            </VersionEffectLine> : null}
            <View ref={lengthRef} collapsable={false}><TestLength plan={plan} untold={numbers.sizingUnavailable(plan).some(({ measure }) => measure === 'goal')} traffic={traffic} estimate={estimate} dates={dates} nowMs={nowMs} open={open === 'length'} onOpenChange={(next) => setOpen(next ? 'length' : null)} onChange={onChange} shorter={shorter} disabled={disabled} /></View>
            <View style={styles.lines}>
                <StartLine {...line('who')} title={t('visitorVersions.lineWho')} value={who}>
                    <SentenceLine size="body" text={(marks) => t('visitorVersions.whoSentence', { who: marks.who!, part: marks.part! })} slots={{
                        who: <SentenceMenu size="body" testID="visitor-start.group" label={t('visitorVersions.lineWho')} value={group} selectedId={visitorItems.selectedId} items={visitorItems.items} phoneCard
                            onOpen={() => { readVisitors('device'); readVisitors('source'); readVisitors('campaign'); }}
                            onSelect={(id) => {
                                const more = visitorItems.more(id);
                                if (more) { readVisitors(more.dimension, more.offset); return; }
                                onChange({ ...plan, ...visitorItems.audience(id) });
                            }} />,
                        part: <SentenceMenu size="body" testID="visitor-start.part" label={t('visitorVersions.lineWho')} value={partWords(plan.participation)} selectedId={String(plan.participation)}
                            items={PARTS.map((part) => ({ id: String(part), title: partWords(part), ...(part === 50 ? { subtitle: t('visitorVersions.halfOfThemBody') } : {}) }))} onSelect={(id) => onChange({ ...plan, participation: Number(id) })} />,
                    }} />
                    <View style={styles.buttons}>
                        <RoundButton testID="visitor-start.even" size="small" display="secondary" title={t('visitorVersions.evenly')} disabled={disabled || even} onPress={onEven} />
                        <RoundButton testID="visitor-start.few" size="small" display="secondary" title={t('visitorVersions.fewNew')} disabled={disabled} onPress={onFewNew} />
                    </View>
                    {choices.length > 2 ? choices.filter((choice) => !choice.original).map((choice) => (
                        <CheckRow key={choice.id} testID={`visitor-start.in.${choice.id}`} title={labelOf(choice)} checked={!taken.has(choice.id)} disabled={disabled || (inTest.length <= 2 && !taken.has(choice.id))} onChange={(checked) => onTake(choice.id, !checked)} />
                    )) : null}
                </StartLine>
                <StartLine {...line('also')} title={t('visitorVersions.lineAlso')} value={plan.also.length > 0 ? joinList(plan.also.map((other) => other.title)) : t('visitorVersions.nothingElse')}>
                    {numbers.events.filter((candidate) => candidate.name !== plan.goal.event).map((candidate) => (
                        <CheckRow key={candidate.name} testID={`visitor-start.also.${candidate.name}`} title={candidate.title} detail={candidate.meaning} disabled={disabled} checked={plan.also.some((other) => other.event === candidate.name)}
                            onChange={(checked) => onChange({ ...plan, also: checked ? [...plan.also, { event: candidate.name, title: candidate.title }] : plan.also.filter((other) => other.event !== candidate.name) })} />
                    ))}
                </StartLine>
                <StartLine {...line('limits')} title={t('visitorVersions.lineLimits')} value={plan.limits.length > 0 ? joinList(plan.limits.map((limit) => limit.title)) : t('visitorVersions.nothingElse')}>
                    {[...numbers.limitChoices, ...plan.limits.filter((limit) => !numbers.limitChoices.some((choice) => choice.id === limit.id))].map((choice) => {
                        const limit = plan.limits.find((candidate) => candidate.id === choice.id);
                        const shown = (value: number) => choice.kind === 'speed' ? speed(value) : number(value);
                        const values = choice.kind === 'speed' ? HARM_MS : HARM_OF_HUNDRED;
                        return (
                            <CheckRow key={choice.id} testID={`visitor-start.limit.${choice.id}`} title={choice.title} checked={limit !== undefined} disabled={disabled}
                                onChange={(checked) => onChange({ ...plan, limits: checked ? [...plan.limits, choice] : plan.limits.filter((candidate) => candidate.id !== choice.id) })}>
                                {limit ? <SentenceLine size="body" text={(marks) => limitWords(limit, marks.value!)} slots={{
                                    value: <SentenceMenu size="body" testID={`visitor-start.limit.${choice.id}.value`} label={choice.title} value={shown(limit.allowed)} selectedId={String(limit.allowed)}
                                        items={values.map((value) => ({ id: String(value), title: shown(value) }))} onSelect={(id) => setLimit(choice.id, Number(id))} />,
                                }} /> : null}
                            </CheckRow>
                        );
                    })}
                    <View style={styles.buttons}>
                        <SentenceMenu size="body" testID="visitor-start.limit.add" label={t('visitorVersions.lineLimits')} value={t('visitorVersions.somethingElse')} selectedId=""
                            items={numbers.events.filter((candidate) => candidate.name !== plan.goal.event && !plan.limits.some((limit) => limit.id === `event:${candidate.name}`)).map((candidate) => ({ id: candidate.name, title: candidate.title }))}
                            onSelect={(id) => {
                                const added = numbers.events.find((candidate) => candidate.name === id);
                                if (added) onChange({ ...plan, limits: [...plan.limits, limitOfEvent(added)] });
                            }} />
                    </View>
                </StartLine>
                <StartLine {...line('end')} title={t('visitorVersions.lineEnd')} value={t(plan.decides === 'person' ? 'visitorVersions.youChoose' : 'visitorVersions.byResults')}>
                    <SelectionTiles<'person' | 'numbers'> testIdPrefix="visitor-start.decides" density="compact" minimumTileWidth={220} value={plan.decides} onChange={(next) => { if (next) onChange({ ...plan, decides: next }); }}
                        options={[{ id: 'person', title: t('visitorVersions.youChoose'), subtitle: t('visitorVersions.youChooseBody', { version: today }) }, { id: 'numbers', title: t('visitorVersions.byResults'), subtitle: t('visitorVersions.byResultsBody', { version: today }) }]} />
                </StartLine>
                <StartLine {...line('know')} title={t('visitorVersions.lineKnow')} value={t('visitorVersions.deviceShort')} last>
                    <VersionNotes notes={known} />
                </StartLine>
            </View>
            <VersionNotes notes={[
                ...(numbers.overlapping ? [{ id: 'overlap', icon: 'warning-circle' as const, text: t('visitorVersions.overlap', { name: numbers.overlapping }) }] : []),
                ...unsure.map((limit) => ({ id: `unsure.${limit.id}`, icon: 'warning-circle' as const, text: t('visitorVersions.limitTooFew', { limit: limit.title, can: `${number(estimate!.surest[limit.id]!)} ${t('visitorVersions.ofHundredPlain')}` }) })),
                ...(traffic !== 'loading' && traffic?.keepsDays && dates && (dates.resultOnMs - dates.startsAtMs) / 86_400_000 >= traffic.keepsDays
                    ? [{ id: 'kept', icon: 'warning-circle' as const, text: t('visitorVersions.keepsTooShort', { time: daysWords(traffic.keepsDays) }) }] : []),
            ]} />
        </View>
    );
});

/** What stands beside Start. Without a length there is no result date, and Start waits for one. */
export function startNote(dates: TestDates | null, needsLength: boolean): Readonly<{ text: string; long: boolean }> {
    if (needsLength) return { text: t('visitorVersions.lengthFirst'), long: false };
    if (!dates) return { text: t('visitorVersions.stopNote'), long: false };
    const days = runDays(dates);
    return days > LONG_TEST_WEEKS * 7 ? { text: t('visitorVersions.lengthLong', { time: runWords(days) }), long: true } : { text: t('visitorVersions.stopNote'), long: false };
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s20 },
    lines: { marginTop: -theme.space.s8 },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
