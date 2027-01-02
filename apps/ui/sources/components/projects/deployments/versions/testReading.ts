import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import { deploymentVersionCountedMeasureUnitV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionChoiceView, DeploymentVersionView } from './deploymentVersionViews';
import { versionLetter } from './versionWords';

type Range = Readonly<{ lower: number; upper: number }>;
/** One goal by the day visitors were given their version, each day with everybody up to it. */
export type TestSeries = readonly Readonly<{ at: number; versions: readonly Readonly<{ version: string; value: number | null; range: Range | null }>[] }>[];
type Measured = Readonly<{
    id: string;
    unit: string;
    direction: 'higher' | 'lower';
    versions: readonly Readonly<{ version: string; n: number; value: number | null; range: Range | null }>[];
    /** So many of its events came during the test, and not one said which version its visitor had. */
    unversionedEvents?: number;
}>;

/** What this page reads of the one finished result (`VersionComparisonResultV1`). */
export type TestComparison = Readonly<{
    readAt: number;
    case: VersionComparisonResultV1['case'];
    keepVersion: string | null;
    qualifyingVersions: readonly string[];
    gaps: readonly Readonly<{ reason: 'retention' | 'monthly-allowance' | 'collector-away' | 'rollback' | 'move' | 'answer-refused'; since: number; until?: number }>[];
    versions: readonly Readonly<{ version: string; assigned: number; displayed: number; couldntShow: number }>[];
    goals: readonly (Measured & Readonly<{ purpose: 'main' | 'exploratory'; series?: TestSeries; contrasts: readonly Readonly<{ version: string; difference: number | null; range: Range | null }>[] }>)[];
    limits: readonly (Measured & Readonly<{ permittedWorsening: number; contrasts: readonly Readonly<{ version: string; judgment: 'within' | 'worse' | 'uncertain' }>[] }>)[];
    cohorts: readonly Readonly<{ at: number; evidence: 'known' | 'unavailable'; versions: readonly Readonly<{ version: string; assigned: number; waiting: number }>[] }>[];
}>;

export type TestMeasure = Readonly<{ title: string; kind: 'rate' | 'frequency' | 'amount' | 'latency' }>;

/** One reading of a test, with what each of its measures is called. */
export type DeploymentTestReading = Readonly<{ comparison: TestComparison; measures: Readonly<Record<string, TestMeasure>> }>;

type CountedMeasure = VersionComparisonInputV1['goal'];

export function comparisonMeasures({ goal, furtherGoals, limits }: Pick<VersionComparisonInputV1, 'goal' | 'furtherGoals' | 'limits'>) {
    return [goal, ...furtherGoals, ...limits.map(({ measure }) => measure)];
}

/** A test started without words of its own is counted by its events, so their own names stand for its measures. */
export function countedMeasures(measures: readonly CountedMeasure[], events: DeploymentVersionView['pageEvents'] = []): Readonly<Record<string, TestMeasure>> {
    return Object.fromEntries(measures.flatMap(({ id, kind, step }) => {
        if (!step) return [];
        const path = step.event === '$pageview' ? step.propertyFilter?.value : undefined;
        return [[id, { kind, title: path !== undefined ? String(path) : events.find(({ name }) => name === step.event)?.meaning ?? step.event }]];
    }));
}

/** What a measure is called: never by the id it is stored under. */
export function measureTitleOf(measures: DeploymentTestReading['measures'] | undefined, id: string): string {
    const title = measures?.[id]?.title;
    if (title === '$pageview') return t('visitorVersions.eventPageview');
    if (title) return title;
    const number = formatWithCachedNumberFormatter(Number(id.split(':')[1] ?? 0) + 1);
    return id.startsWith('limit:') ? t('visitorVersions.limitNumber', { number })
        : id.startsWith('exploratory:') ? t('visitorVersions.furtherGoalNumber', { number }) : t('visitorVersions.goal');
}

export function measureOf(reading: DeploymentTestReading, id: string): TestMeasure {
    const title = measureTitleOf(reading.measures, id), named = reading.measures[id];
    if (named) return named.title === title ? named : { ...named, title };
    const unit = [...reading.comparison.goals, ...reading.comparison.limits].find(measure => measure.id === id)?.unit;
    return { title, kind: unit === 'ms' ? 'latency' : unit === 'count' ? 'frequency' : unit === 'rate' || !unit ? 'rate' : 'amount' };
}

/** How many people given these versions couldn't be counted for a measure, in one sentence; null when its numbers are complete. Only those who did it have a time, and events that named no version have words of their own. */
export function uncountedWords(reading: DeploymentTestReading, measure: Measured, versionIds: readonly string[]): string | null {
    if (measure.unversionedEvents || measureOf(reading, measure.id).kind === 'latency') return null;
    let given = 0, missing = 0;
    for (const { version, n } of measure.versions) {
        const assigned = versionIds.includes(version) ? reading.comparison.versions.find((entry) => entry.version === version)?.assigned ?? 0 : 0;
        given += assigned;
        missing += Math.max(0, assigned - n);
    }
    return missing === 0 ? null : missing === given ? t('visitorVersions.nobodyCounted')
        : t('visitorVersions.someUncounted', { count: missing, people: formatWithCachedNumberFormatter(given) });
}

/** "5.0", "€1.24" or "340 ms". */
export function measureFigure(kind: TestMeasure['kind'], unit: string, value: number): string {
    const digits = { minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
    if (kind === 'rate') return formatWithCachedNumberFormatter(value * 100, undefined, digits);
    if (kind === 'frequency') return formatWithCachedNumberFormatter(value, undefined, digits);
    if (kind === 'latency' && unit === 'ms') {
        return value < 1000 ? formatWithCachedNumberFormatter(value, undefined, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 })
            : formatWithCachedNumberFormatter(value / 1000, undefined, { style: 'unit', unit: 'second', ...digits });
    }
    if (kind === 'amount' && /^[A-Z]{3}$/.test(unit)) return formatWithCachedNumberFormatter(value, undefined, { style: 'currency', currency: unit });
    const plain = formatWithCachedNumberFormatter(value, undefined, { maximumFractionDigits: 2 });
    return kind === 'amount' && unit === deploymentVersionCountedMeasureUnitV1.amount ? plain : `${plain} ${unit}`;
}

/** What stands behind the figure: "of 100", "per visitor", or nothing. */
export function measureSuffix(kind: TestMeasure['kind'], soFar: boolean): string {
    if (kind === 'rate') return t(soFar ? 'visitorVersions.ofHundredSoFar' : 'visitorVersions.ofHundredPlain');
    if (kind === 'latency') return soFar ? t('visitorVersions.soFar') : '';
    return t(soFar ? 'visitorVersions.perVisitorSoFar' : 'visitorVersions.perVisitor');
}

const spokenFigure = (kind: TestMeasure['kind'], unit: string, value: number) => [measureFigure(kind, unit, value), measureSuffix(kind, false)].filter(Boolean).join(' ');

const WEEK_DAYS = 7;

/** Visitors a week in this test, from its whole days; null before the first one is over. */
export function visitorsPerWeek(comparison: TestComparison): number | null {
    const days = comparison.cohorts.filter((cohort) => cohort.evidence === 'known' && cohort.at + 86_400_000 <= comparison.readAt);
    if (days.length === 0) return null;
    const came = days.reduce((sum, cohort) => sum + cohort.versions.reduce((all, version) => all + version.assigned, 0), 0);
    const perWeek = came / days.length * WEEK_DAYS;
    return perWeek >= 1000 ? Math.round(perWeek / 100) * 100 : Math.round(perWeek);
}

/** How much more of the main goal a version brings in a week, as far as the test can say; null when it brings none or isn't counted per visitor. */
export function moreAWeek(reading: DeploymentTestReading, versionId: string, originalId: string): Readonly<{ goal: string; count: string }> | null {
    const goal = reading.comparison.goals.find((candidate) => candidate.purpose === 'main');
    if (!goal || goal.direction !== 'higher' || measureOf(reading, goal.id).kind !== 'rate') return null;
    const at = (id: string) => goal.versions.find((entry) => entry.version === id)?.value ?? null;
    const now = at(versionId), before = at(originalId), perWeek = visitorsPerWeek(reading.comparison);
    if (now === null || before === null || perWeek === null) return null;
    const more = Math.round((now - before) * perWeek);
    return more < 1 ? null : { goal: measureOf(reading, goal.id).title, count: formatWithCachedNumberFormatter(more >= 20 ? Math.round(more / 10) * 10 : more) };
}

/** What speaks against the numbers while the test still runs. */
export function readingTrouble(comparison: TestComparison): boolean {
    return comparison.case === 'uneven' || comparison.case === 'display-gap' || comparison.case === 'missing-evidence';
}

export type TestAnswer = Readonly<{
    title: string;
    description: string;
    /** The version this answer is about, beside today's. */
    versionId: string | null;
    /** It may be named as better. */
    winner: boolean;
    keep: 'keep' | 'anyway' | null;
    next: 'round' | 'again' | null;
}>;

function better(goal: Measured, a: number, b: number): boolean {
    return goal.direction === 'higher' ? a > b : a < b;
}

/** The version with the best value beside today's; every sentence and the wide lane speak about this one. */
function bestVersion(comparison: TestComparison, among: readonly string[]): string | null {
    const goal = comparison.goals.find((candidate) => candidate.purpose === 'main');
    let best: { id: string; value: number } | null = null;
    for (const { version, value } of goal?.versions ?? []) {
        if (value === null || !among.includes(version)) continue;
        if (!best || better(goal!, value, best.value)) best = { id: version, value };
    }
    return best?.id ?? null;
}

/** The version whose number stands beside today's: the answer's, or the one that is ahead just now. */
export function versionBeside(comparison: TestComparison, choices: readonly DeploymentVersionChoiceView[]): string | null {
    return comparison.keepVersion ?? bestVersion(comparison, choices.filter((choice) => !choice.original).map((choice) => choice.id));
}

/** A measure with what it is counted in: "Sign-ups, of 100". A time says its unit in each figure. */
export function measureTitle({ title, kind }: TestMeasure): string {
    return kind === 'latency' ? title : t('visitorVersions.measureTitle', { goal: title, per: measureSuffix(kind, false) });
}

const GAP_WORDS = {
    'monthly-allowance': 'visitorVersions.gapAllowance',
    retention: 'visitorVersions.gapRetention',
    'collector-away': 'visitorVersions.gapAway',
    rollback: 'visitorVersions.gapRollback',
    move: 'visitorVersions.gapMove',
    'answer-refused': 'visitorVersions.gapRefused',
} as const;

type TestShares = readonly Readonly<{ percent: number }>[];

/** Every version got as many visitors as the others; without that, a number for each is only the least of them. */
export function sharesAreEven(shares: TestShares): boolean {
    const percents = shares.map((share) => share.percent);
    return Math.max(...percents) - Math.min(...percents) <= 1;
}

/** The part of a reading's explanation that needs no measured values. */
export function describeTestReadingCase(readingCase: TestComparison['case'] | undefined): string | undefined {
    switch (readingCase) {
        case 'too-close': return t('visitorVersions.resClose');
        case 'too-few': return t('visitorVersions.resFew');
        case 'uneven': return t('visitorVersions.descUneven');
        case 'display-gap': return t('visitorVersions.descDisplay');
        case 'missing-evidence': return t('visitorVersions.descMissing');
        case 'in-order': return t('visitorVersions.descOrder');
        default: return undefined;
    }
}

/** What the test brought back, in one sentence and what it stands on. Null while it is still collecting. */
export function testAnswer(reading: DeploymentTestReading, choices: readonly DeploymentVersionChoiceView[], day: (atMs: number) => string, shares: TestShares = []): TestAnswer | null {
    const { comparison } = reading;
    const even = shares.length === 0 || sharesAreEven(shares);
    const letter = (id: string) => versionLetter(choices.findIndex((choice) => choice.id === id));
    const originalId = choices.find((choice) => choice.original)?.id;
    const challengers = choices.filter((choice) => !choice.original).map((choice) => choice.id);
    const best = comparison.keepVersion ?? bestVersion(comparison, comparison.qualifyingVersions.length > 0 ? comparison.qualifyingVersions : challengers);
    const name = best === null ? '' : letter(best);
    const goal = comparison.goals.find((candidate) => candidate.purpose === 'main');
    const kind = goal ? measureOf(reading, goal.id).kind : 'rate';
    const at = (id: string | null | undefined) => goal?.versions.find((version) => version.version === id);
    const now = at(best);
    const before = at(originalId);
    const people = formatWithCachedNumberFormatter(Math.min(now?.n ?? 0, before?.n ?? 0));
    const measured = goal && now?.value != null && before?.value != null
        ? { goal: measureOf(reading, goal.id).title, now: spokenFigure(kind, goal.unit, now.value), before: spokenFigure(kind, goal.unit, before.value), people } : null;
    const more = best && originalId ? moreAWeek(reading, best, originalId) : null;
    const answer = (title: string, description: string, rest: Partial<TestAnswer> = {}): TestAnswer =>
        ({ title, description, versionId: best, winner: false, keep: null, next: 'again', ...rest });
    const limit = (judgment: 'worse' | 'uncertain') => {
        const found = comparison.limits.find((candidate) => candidate.contrasts.some((contrast) => contrast.version === best && contrast.judgment === judgment))
            ?? comparison.limits.find((candidate) => candidate.contrasts.some((contrast) => contrast.judgment === judgment));
        return found ? measureOf(reading, found.id).title : '';
    };
    switch (comparison.case) {
        case 'one-winner': return answer(t('visitorVersions.resWinner', { version: name }), [measured ? t(even ? 'visitorVersions.descBetter' : 'visitorVersions.descBetterLeast', measured) : '', more ? t('visitorVersions.moreAWeek', { count: more.count }) : ''].filter(Boolean).join(' '), { winner: true, keep: 'keep', next: 'round' });
        case 'several-winners': return answer(t('visitorVersions.resWinners', { versions: comparison.qualifyingVersions.map(letter).sort().join(', ') }),
            [measured ? t(even ? 'visitorVersions.descBetter' : 'visitorVersions.descBetterLeast', measured) : '', t('visitorVersions.descWinners', { version: name })].filter(Boolean).join(' '), { winner: true, keep: 'keep', next: 'round' });
        case 'too-close': return answer(t('visitorVersions.resClose'), measured ? t(even ? 'visitorVersions.descClose' : 'visitorVersions.descCloseLeast', { ...measured, now: measured.before, before: measured.now }) : '');
        case 'too-few': {
            if (comparison.versions.length > 0 && comparison.versions.every(({ assigned }) => assigned === 0)) return answer(t('visitorVersions.resNobody'), t('visitorVersions.descNobody'));
            // Without a figure to speak about, no version is the best one: then the least of them all counts.
            const least = now && before ? Math.min(now.n, before.n) : Math.min(...goal?.versions.map(({ n }) => n) ?? [], Infinity);
            return answer(t('visitorVersions.resFew'), least === 0 || least === Infinity ? t('visitorVersions.descFewNone')
                : t(even ? 'visitorVersions.descFew' : 'visitorVersions.descFewLeast', { people: formatWithCachedNumberFormatter(least) }));
        }
        case 'limit-uncertain': return answer(t('visitorVersions.resLimitOpen', { version: name }), t('visitorVersions.descLimitOpen', { limit: limit('uncertain') }), { keep: 'anyway' });
        case 'limit-exceeded': return answer(t('visitorVersions.resLimitBroken', { version: name }), t('visitorVersions.descLimitBroken', { limit: limit('worse') }), { keep: 'anyway' });
        case 'uneven': return answer(t('visitorVersions.resUneven'), describeTestReadingCase('uneven') ?? '');
        case 'display-gap': {
            const hidden = [...comparison.versions].sort((a, b) => b.couldntShow / Math.max(1, b.assigned) - a.couldntShow / Math.max(1, a.assigned))[0]?.version ?? best;
            return answer(t('visitorVersions.resDisplay', { version: hidden === null || hidden === originalId ? t('visitorVersions.today') : letter(hidden) }), describeTestReadingCase('display-gap') ?? '', { versionId: hidden });
        }
        case 'missing-evidence': {
            const gap = comparison.gaps[0];
            const uncounted = [...(goal ? [goal] : []), ...comparison.limits].find(({ unversionedEvents }) => unversionedEvents);
            return answer(t('visitorVersions.resMissing'), gap ? t(GAP_WORDS[gap.reason], { since: day(gap.since) })
                : uncounted ? t('visitorVersions.unversionedAnswer', { event: measureOf(reading, uncounted.id).title, count: uncounted.unversionedEvents! }) : describeTestReadingCase('missing-evidence') ?? '');
        }
        case 'in-order': return answer(t('visitorVersions.resOrder'), describeTestReadingCase('in-order') ?? '', { keep: best === null ? null : 'anyway' });
        case 'stopped': return { title: t('visitorVersions.stoppedTitle'), description: '', versionId: null, winner: false, keep: null, next: 'again' };
        default: return null;
    }
}
