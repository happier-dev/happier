import type { DeploymentVersionStepsInputV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { joinChoices } from '@/utils/text/joinList';

import type { DeploymentVersionChoiceView, DeploymentVersionHistoryView, DeploymentVersionView } from './deploymentVersionViews';
import { limitOfEvent, TEST_DAY_MS, type TestLimitPlan, type TestStartNumbers } from './testPlan';
import { measureFigure } from './testReading';
import { comparisonLimit } from './testStartComparison';
import { versionValueWords } from './versionWords';

export type FlagGuards = NonNullable<NonNullable<DeploymentVersionStepsInputV1>['guards']>;
export type FlagGuardReading = NonNullable<DeploymentVersionHistoryView['guardReading']>;
type Measured = Pick<FlagGuards[number]['measure'], 'id' | 'direction' | 'step'>;

/** A guard counts as long after somebody got a version as a new test does. */
const GUARD_WINDOW_MS = 7 * TEST_DAY_MS;

export type FlagGuardChoice = Readonly<{ id: string; title: string; subtitle?: string; guards: FlagGuards }>;

/** The Home looks after the step served now. After a step back, by hand or by itself, nothing does. */
export function stepLooksOn(version: Pick<DeploymentVersionView, 'steps'>): boolean {
    return version.steps?.nextLookAtMs != null;
}

export function goesOnByItself(version: Pick<DeploymentVersionView, 'steps'>): boolean {
    return stepLooksOn(version) && version.steps?.advance === 'automatic';
}

export function capital(words: string): string {
    return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

/** The meaning people gave their events, by event name. */
export function guardTitles(version: Pick<DeploymentVersionView, 'pageEvents'>, numbers: TestStartNumbers | null | undefined): ReadonlyMap<string, string> {
    return new Map([
        ...(version.pageEvents ?? []).flatMap(({ name, meaning }) => meaning ? [[name, meaning] as const] : []),
        ...(numbers?.events ?? []).map(({ name, title }) => [name, title] as const),
        ...(numbers?.limitChoices ?? []).flatMap(({ event, title }) => event ? [[event, title] as const] : []),
    ]);
}

export function guardTitle({ id, direction, step }: Measured, titles: ReadonlyMap<string, string>): string {
    if (direction === 'lower') return capital(t('visitorVersions.guardErrors'));
    return (step && titles.get(step.event)) ?? step?.event ?? id;
}

/** A name inside a sentence: "The old checkout" goes in as "the old checkout", another name in quotes, a number as it is. */
export function nameInSentence({ name, value }: DeploymentVersionChoiceView): string {
    if (name && getPreferredLanguage().startsWith('en') && /^The /.test(name)) return `t${name.slice(1)}`;
    if (name || value.kind === 'text') return t('visitorVersions.guardNamed', { name: name || versionValueWords({ value }) });
    return value.kind === 'number' ? versionValueWords({ value }) : t('visitorVersions.guardOld');
}

/** "Orders" inside a sentence is "orders", but not in German, nor for "PayPal", "SMS" or a raw event name. */
function titleInSentence(measure: Measured, titles: ReadonlyMap<string, string>): string {
    const title = guardTitle(measure, titles);
    return title === measure.step?.event || getPreferredLanguage().startsWith('de') || /\p{Lu}/u.test(title.split(/\s/)[0]!.slice(1)) ? title : title.charAt(0).toLocaleLowerCase() + title.slice(1);
}

/** "errors or orders", as it stands in the sentence. */
export function guardWords(guards: FlagGuards, titles: ReadonlyMap<string, string>): string {
    if (guards.length === 0) return capital(t('visitorVersions.guardNothing'));
    return joinChoices([...new Set(guards.map(({ measure }) => measure.direction === 'lower' ? t('visitorVersions.guardErrors') : titleInSentence(measure, titles)))]);
}

export function sameGuards(a: FlagGuards, b: FlagGuards): boolean {
    const events = (guards: FlagGuards) => guards.map(({ measure }) => measure.step?.event ?? measure.id).sort().join('\n');
    return events(a) === events(b);
}

/** What can be checked: the events a new test can hold as limits. Errors are offered only where the site sends one. */
export function flagGuardChoices(numbers: TestStartNumbers | null | undefined): Readonly<{ choices: readonly FlagGuardChoice[]; usual: FlagGuards }> {
    const limits = new Map<string, TestLimitPlan>();
    for (const limit of [...(numbers?.limitChoices ?? []), ...(numbers?.events ?? []).map(limitOfEvent)]) {
        if (limit.event && limit.kind !== 'speed' && !limits.has(limit.event)) limits.set(limit.event, limit);
    }
    const all = [...limits.values()], titles = guardTitles({}, numbers);
    const guardsOf = (chosen: readonly TestLimitPlan[]): FlagGuards => chosen.map((limit, index) => comparisonLimit(limit, index, GUARD_WINDOW_MS));
    const errors = all.filter(({ kind }) => kind === 'errors'), others = all.filter(({ kind }) => kind === 'event');
    // Only an event somebody said the meaning of stands for how the site does; a raw name may be any click.
    const main = others.find(({ title, event }) => title !== event);
    const usual = guardsOf([...errors, ...(main ? [main] : [])]);
    return { usual, choices: [
        ...(errors.length > 0 && main ? [{ id: 'both', title: capital(guardWords(usual, titles)), subtitle: t('visitorVersions.guardFirst'), guards: usual }] : []),
        ...(errors.length > 0 ? [{ id: 'errors', title: t('visitorVersions.guardOnlyErrors'), guards: guardsOf(errors) }] : []),
        ...others.map((limit) => ({ id: limit.id, title: limit.title, guards: guardsOf([limit]) })),
        { id: 'nothing', title: capital(t('visitorVersions.guardNothing')), subtitle: t('visitorVersions.guardNothingHint'), guards: [] },
    ] };
}

const number = (value: number) => formatWithCachedNumberFormatter(value);
const counted = (value: number) => Math.round(value) === 0 ? t('visitorVersions.guardNobody') : number(Math.round(value));

/** The two sides of a reading, new beside old; null while one of them has no number. */
export function guardReadingWords({ original, challenger }: Pick<FlagGuardReading, 'original' | 'challenger'>): string | null {
    if (original.value === null || challenger.value === null) return null;
    // Of few people a share says more than was seen.
    if (challenger.people < 100) return t('visitorVersions.guardCount', { count: counted(challenger.value * challenger.people), people: number(challenger.people),
        oldCount: counted(original.value * original.people), oldPeople: number(original.people) });
    return t('visitorVersions.guardShare', { value: measureFigure('rate', 'rate', challenger.value), people: number(challenger.people),
        old: measureFigure('rate', 'rate', original.value), oldPeople: number(original.people) });
}

/** "5 of 14 people saw an error" */
export function guardSideWords(measure: Measured, { value, people }: FlagGuardReading['original'], titles: ReadonlyMap<string, string>): string {
    if (value === null) return t('visitorVersions.guardNoNumber');
    const count = Math.round(value * people), facts = { count: number(count), people: number(people) };
    if (measure.direction === 'lower') return count === 0 ? t('visitorVersions.guardSawNone', { people: facts.people }) : t('visitorVersions.guardSaw', facts);
    const what = guardTitle(measure, titles);
    return count === 0 ? t('visitorVersions.guardDidNone', { what, people: facts.people }) : t('visitorVersions.guardDid', { ...facts, what });
}
