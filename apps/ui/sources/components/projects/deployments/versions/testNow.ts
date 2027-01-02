import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionTestView, DeploymentVersionView } from './deploymentVersionViews';
import { fallbackWords } from './testFallback';

/** What a running test's dates mean now: the Home follows them without anybody pressing. Before its first day it is planned and has nothing to read. */
export function testNow(test: DeploymentVersionTestView, nowMs: number): DeploymentVersionTestView {
    if (test.state !== 'running') return test;
    if (test.startedAtMs !== null && nowMs < test.startedAtMs) return { ...test, state: 'planned', reading: undefined };
    if (test.resultOnMs !== null && nowMs >= test.resultOnMs) return { ...test, state: 'decide' };
    if (test.newVisitorsUntilMs !== null && nowMs >= test.newVisitorsUntilMs) return { ...test, state: 'lastVisitors' };
    return test;
}

export function versionNow(version: DeploymentVersionView, nowMs: number): DeploymentVersionView {
    const test = version.test && testNow(version.test, nowMs);
    return test === version.test ? version : { ...version, test };
}

/** Nobody new comes in until somebody presses Go on; the test's dates stay. */
export function testPaused(test: DeploymentVersionTestView | null): boolean {
    return test?.state === 'running' && test.enrollmentPaused === true;
}

const DAY_MS = 86_400_000;

/** The first day of a running test: people are arriving, and there is nothing to read from them yet. */
export function testJustBegun(test: DeploymentVersionTestView | null, nowMs: number): boolean {
    return test?.state === 'running' && test.startedAtMs !== null && nowMs - test.startedAtMs < DAY_MS;
}

/** Until when whoever has a version keeps it after the result; null when the result takes them back from everybody. */
export function versionsKeptUntil(test: DeploymentVersionTestView | null, nowMs: number): number | null {
    return test?.endsAtMs !== undefined && nowMs < test.endsAtMs ? test.endsAtMs : null;
}

/** What the finished numbers did by themselves, for a test started with "By the results"; null when a person decides. */
export function choiceByResults(test: DeploymentVersionTestView | null): 'kept' | 'nothingKept' | null {
    const choice = test?.reading?.state === 'settled' ? test.reading.choice : null;
    if (choice?.kind === 'record') return test?.state === 'decide' ? 'nothingKept' : null;
    return choice?.kind === 'keep' && test?.state === 'kept' && test.keptVersionId === choice.versionId ? 'kept' : null;
}

/** The test is over and stays open until a person chooses. */
export function testWaits(test: DeploymentVersionTestView | null): boolean {
    return test?.state === 'decide' && choiceByResults(test) === null;
}

export const testWeekdayWords = (atMs: number) => formatWithCachedDateTimeFormatter(atMs, undefined, { weekday: 'long', day: 'numeric', month: 'long' });
export const testDayWords = (atMs: number) => formatWithCachedDateTimeFormatter(atMs, undefined, { day: 'numeric', month: 'long' });

/** The days a running test takes new visitors, and how many of them are over; null without dates and after the last one. */
export function testDays({ startedAtMs, newVisitorsUntilMs: until }: DeploymentVersionTestView, nowMs: number): Readonly<{ gone: number; all: number }> | null {
    if (startedAtMs === null || until === null || nowMs < startedAtMs || nowMs >= until) return null;
    const all = Math.max(1, Math.round((until - startedAtMs) / DAY_MS));
    return { gone: Math.min(all, Math.floor((nowMs - startedAtMs) / DAY_MS)), all };
}

/** When a finished test was over: when somebody ended it, or when its result came. */
export function testEndedAtMs({ test, changedAtMs }: DeploymentVersionView): number {
    return test?.endedAtMs ?? (test?.state === 'decide' ? test.resultOnMs : null) ?? changedAtMs;
}

/** How far a running test is and when it ends: "9 of 28 days. New visitors until 9 June, result on 16 June." A row says only how far. A planned one says when it starts. Null without dates. */
export function testProgressWords(test: DeploymentVersionTestView, serving: DeploymentVersionView['serving'], nowMs: number, row = false, anew = false): string | null {
    const { startedAtMs, newVisitorsUntilMs: until, resultOnMs } = test;
    if (testPaused(test)) return [t('visitorVersions.pausedLine'), ...(until === null ? [] : [t('visitorVersions.stillEnds', { day: testWeekdayWords(until) })])].join(' ');
    const starts = test.state === 'planned' && startedAtMs !== null ? t('visitorVersions.startsOn', { day: testDayWords(startedAtMs) }) : null;
    if (starts && row) return starts;
    if (startedAtMs === null || until === null || resultOnMs === null) return starts && `${starts} ${t('visitorVersions.untilStart')}`;
    const last = testDayWords(until), result = testDayWords(resultOnMs);
    const ends = last === result ? t('visitorVersions.untilWithResult', { last }) : t('visitorVersions.runningUntil', { last, result });
    if (starts) return [starts, t('visitorVersions.untilStart'), ends].join(' ');
    if (nowMs >= until) return row ? t('visitorVersions.untilWithResult', { last: result }) : t('visitorVersions.lastVisitorsLine', { last, result, version: fallbackWords(serving) });
    const number = (days: number) => formatWithCachedNumberFormatter(days);
    const { gone, all } = testDays(test, nowMs) ?? { gone: 0, all: 1 };
    const far = gone === 0 ? t(anew ? 'visitorVersions.startedAnew' : 'visitorVersions.justStarted') : t('visitorVersions.daysGone', { gone: number(gone), all: number(all) });
    return row ? far : `${far} ${ends}`;
}

/** What a finished test ran for: the whole days between its start and its end. */
export function testDaysRun(test: DeploymentVersionTestView): Readonly<{ gone: string; all: string }> | null {
    const { startedAtMs, newVisitorsUntilMs, endedAtMs } = test;
    if (startedAtMs === null || newVisitorsUntilMs === null || endedAtMs === null) return null;
    const all = Math.max(1, Math.round((newVisitorsUntilMs - startedAtMs) / DAY_MS));
    return { gone: formatWithCachedNumberFormatter(Math.min(all, Math.max(0, Math.floor((endedAtMs - startedAtMs) / DAY_MS)))), all: formatWithCachedNumberFormatter(all) };
}
