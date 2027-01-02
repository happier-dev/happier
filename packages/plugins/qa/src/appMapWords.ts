import type { AppFeature, AppFeatureTest, AppMap } from './appMap.js';
import { isRed } from './overview.js';
import { statusWord, type QaTranslate } from './qaWords.js';

/** What there is to say about a feature. A feature whose tests all passed says nothing. */
export type AppFeatureSay = 'failed' | 'no_test' | 'moved' | 'unread' | 'not_run';
/** The order a group shows them in, what needs somebody first. A test that hasn't run yet is said only in the sentence. */
const SPOKEN: readonly AppFeatureSay[] = ['failed', 'no_test', 'moved', 'unread'];

/** Stands where a word is drawn as its own piece of the sentence. No text has it. */
const SLOT = '\u0001';

export function sayOf({ state, tests }: AppFeature): AppFeatureSay | null {
    // A test can also be running or flaky; only one that never ran is said to have not run.
    if (state === 'not_run') return tests.some(({ test }) => test?.status === undefined || test.status === 'not_run') ? 'not_run' : null;
    return state === 'passed' ? null : state;
}

/** Whether a feature gets a line under its picture. When no feature has a test, the sentence says it once for all. */
export function speaks(say: AppFeatureSay | null, quiet: boolean): boolean {
    return !quiet && say !== null && SPOKEN.includes(say);
}

export function bySay(left: AppFeature, right: AppFeature): number {
    const rank = (feature: AppFeature) => { const at = SPOKEN.indexOf(sayOf(feature) ?? 'not_run'); return at < 0 ? SPOKEN.length : at; };
    return rank(left) - rank(right);
}

export const featuresOf = (map: AppMap): readonly AppFeature[] => [...map.groups.flatMap(group => group.features), ...map.notReached];
export const isQuiet = (map: AppMap): boolean => featuresOf(map).every(feature => sayOf(feature) === 'no_test');

export type AppMapClock = Readonly<{ now: number; locale: string }>;

function dateOf(at: string): Date {
    // A day without a time is that day wherever the person is.
    const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(at);
    return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(at);
}

function daysAgo(date: Date, now: number): number {
    const today = new Date(now);
    return Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
        - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
}

/** "today", "yesterday", then the date: bare, or as it stands behind a verb ("on December 29"). */
function dayWords(t: QaTranslate, at: string, { now, locale }: AppMapClock, bare = false): string {
    const date = dateOf(at);
    if (Number.isNaN(date.getTime())) return at;
    const ago = daysAgo(date, now);
    if (ago === 0) return t('plugins.qa.map.day.today', 'today');
    if (ago === 1) return t('plugins.qa.map.day.yesterday', 'yesterday');
    const text = date.toLocaleDateString(locale, { day: 'numeric', month: 'long',
        ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
    return bare ? text : t('plugins.qa.map.day.on', 'on {date}', { date: text });
}

export const isRedTest = ({ test }: AppFeatureTest) => isRed(test?.status);

/** The day all of these ended on. Undefined when they don't share one. */
function sharedDay(t: QaTranslate, tests: readonly AppFeatureTest[], clock: AppMapClock): string | undefined {
    const days = new Set(tests.map(({ test }) => test?.lastRun && dayWords(t, test.lastRun.at, clock)));
    return days.size === 1 ? [...days][0] : undefined;
}

/** The one line under a picture. */
export function featureLine(t: QaTranslate, feature: AppFeature, clock: AppMapClock): string | null {
    switch (sayOf(feature)) {
        case 'failed': {
            const day = sharedDay(t, feature.tests.filter(isRedTest), clock);
            return day === undefined ? t('plugins.qa.map.failedAnyDay', 'Test failed') : t('plugins.qa.map.failed', 'Test failed {day}', { day });
        }
        case 'no_test': return t('plugins.qa.map.noTest', 'No test linked yet');
        case 'moved': return t('plugins.qa.map.moved', 'Its test was moved or renamed');
        case 'unread': return t('plugins.qa.map.unread', 'Its test can’t be read');
        default: return null;
    }
}

export type SentencePiece = Readonly<{ text: string; say?: AppFeatureSay }>;

const upperFirst = (text: string, locale: string) => text === '' ? text : text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
export const capitalised = upperFirst;

/** The sentence over the map: how many features each thing is true for, every number a piece of its own. */
export function mapSentence(t: QaTranslate, map: AppMap, clock: AppMapClock, resultsComplete: boolean): readonly SentencePiece[] {
    const all = featuresOf(map);
    const said = new Map<AppFeatureSay, AppFeature[]>();
    for (const feature of all) {
        const say = sayOf(feature);
        if (say === null || (say === 'not_run' && !resultsComplete)) continue;
        const list = said.get(say);
        if (list) list.push(feature);
        else said.set(say, [feature]);
    }
    if (said.get('no_test')?.length === all.length) return [{ text: t('plugins.qa.map.say.noneAtAll', 'No feature has a test linked yet.') }];
    if (said.size === 0) {
        if (!resultsComplete || !all.every(feature => feature.state === 'passed')) return [{ text: t('plugins.qa.map.say.allTested', 'Every feature has a test.') }];
        const day = sharedDay(t, all.flatMap(feature => feature.tests), clock);
        return [{ text: day === undefined ? t('plugins.qa.map.say.allPassedAnyDay', 'Every feature has a test, and all of them passed.')
            : t('plugins.qa.map.say.allPassed', 'Every feature has a test, and all of them passed {day}.', { day }) }];
    }
    const words = t('plugins.qa.map.numbers', 'two,three,four,five,six,seven,eight,nine').split(',');
    const phrase = (say: AppFeatureSay, count: number): string => {
        switch (say) {
            case 'no_test': return count === 1 ? t('plugins.qa.map.say.noTestOne', '{part} has no test linked yet', { part: SLOT })
                : t('plugins.qa.map.say.noTest', '{part} have no test linked yet', { part: SLOT });
            case 'failed': {
                const day = sharedDay(t, said.get('failed')!.flatMap(feature => feature.tests.filter(isRedTest)), clock);
                return day === undefined ? t('plugins.qa.map.say.failedAnyDay', '{part} had a test that failed', { part: SLOT })
                    : t('plugins.qa.map.say.failed', '{part} had a test that failed {day}', { part: SLOT, day });
            }
            case 'moved': return t('plugins.qa.map.say.moved', 'the test of {part} was moved or renamed', { part: SLOT });
            case 'not_run': return t('plugins.qa.map.say.notRun', 'the test of {part} hasn’t run yet', { part: SLOT });
            case 'unread': return t('plugins.qa.map.say.unread', 'the test of {part} can’t be read', { part: SLOT });
        }
    };
    const order = (['no_test', 'failed', 'moved', 'not_run', 'unread'] as const).filter(say => said.has(say));
    const pieces: SentencePiece[] = [];
    order.forEach((say, index) => {
        const count = said.get(say)!.length;
        const number = words[count - 2] ?? String(count);
        // Only the first one names what is counted.
        const part = index === 0 ? count === 1 ? t('plugins.qa.map.say.featureOne', 'one feature') : t('plugins.qa.map.say.features', '{number} features', { number })
            : count === 1 ? t('plugins.qa.map.say.one', 'one') : t('plugins.qa.map.say.many', '{number}', { number });
        const [before = '', after = ''] = phrase(say, count).split(SLOT);
        const join = index === 0 ? '' : index === order.length - 1 ? t('plugins.qa.map.say.and', ', and ') : t('plugins.qa.map.say.comma', ', ');
        if (join + before) pieces.push({ text: join + before });
        pieces.push({ text: part, say });
        pieces.push({ text: after + (index === order.length - 1 ? t('plugins.qa.map.say.end', '.') : '') });
    });
    return pieces.map((piece, index) => index === 0 ? { ...piece, text: upperFirst(piece.text, clock.locale) } : piece).filter(piece => piece.text !== '');
}

/** "You know it works when …": the words the App says, and the page's own, which carry more weight. */
export function worksWhenPieces(t: QaTranslate): readonly [string, string] {
    const [before = '', after = ''] = t('plugins.qa.map.worksWhen', 'You know it works when {what}', { what: SLOT }).split(SLOT);
    return [before, after];
}

export function pictureWords(t: QaTranslate, { page }: AppFeature, clock: AppMapClock): string | null {
    const date = page.picture?.date;
    const day = date === undefined ? undefined : dayWords(t, date, clock, true);
    if (page.picture === undefined) return page.notReached === undefined ? t('plugins.qa.map.picture.none', 'No picture was kept') : null;
    if (page.notReached !== undefined) return day === undefined ? t('plugins.qa.map.picture.reachedAnyDay', 'As far as it got')
        : t('plugins.qa.map.picture.reached', 'As far as it got, {day}', { day });
    return day === undefined ? null : t('plugins.qa.map.picture.from', 'Picture from {day}', { day });
}

export function changedWords(t: QaTranslate, { by, at }: NonNullable<AppMap['changed']>, clock: AppMapClock): string {
    return t('plugins.qa.map.changed', 'Last changed by {name} {day}.', { name: by, day: dayWords(t, at, clock) });
}

/** "Failed yesterday", "Passed on December 28". */
export function testResultWords(t: QaTranslate, { test }: AppFeatureTest, clock: AppMapClock): string | null {
    if (!test) return null;
    if (test.status === undefined) return t('plugins.qa.status.unknown', 'No result here yet');
    const result = test.status === 'failed' ? t('plugins.qa.map.result.failed', 'Failed') : statusWord(t, test.status);
    return test.lastRun === undefined || (test.status !== 'failed' && test.status !== 'passed') ? result
        : t('plugins.qa.map.result.day', '{result} {day}', { result, day: dayWords(t, test.lastRun.at, clock) });
}
