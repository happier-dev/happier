import type { DeploymentVersionVisitorSelectionV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

export type TestVisitorChoice = Readonly<{ visitors: DeploymentVersionVisitorSelectionV1; share: number | null }>;
export type TestVisitorChoices = Readonly<{ choices: readonly TestVisitorChoice[]; nextOffset: number | null }>;
export type TestVisitorDimension = 'device' | 'source' | 'campaign';

export type TestEventCondition = Readonly<{ key: string; value: string | number | boolean; title: string }>;
/** An event of this place that can be a goal. */
export type TestEventChoice = Readonly<{
    name: string; title: string; meaning: string | null; perWeek: number; conditions: readonly TestEventCondition[];
    loadNumericProperties?: (signal: AbortSignal) => Promise<readonly string[]>;
}>;

/** What a test looks for and how long it runs: everything the start window asks beside the shares. */
export type TestGoalPlan = Readonly<{
    event: string;
    title: string;
    /** Only events whose property has this value. */
    condition: TestEventCondition | null;
    /** "once" counts a visitor who did it; "often" how many times each did it. */
    withinDays: number;
} & ({ count: 'once' | 'often' } | { count: 'amount'; valueProperty: string; unit: string; direction: 'higher' | 'lower' })>;

export type TestLimitPlan = Readonly<{
    id: string;
    title: string;
    kind: 'event' | 'speed' | 'errors';
    event: string | null;
    /** The event property with the latency in milliseconds. */
    valueProperty?: string;
    /** The harm that is still allowed: of 100 visitors, or milliseconds for speed. */
    allowed: number;
}>;

const ERROR_WORDS = new Set(['error', 'errors', 'exception', 'exceptions', 'fail', 'fails', 'failed', 'failure', 'failures', 'crash', 'crashed', 'crashes']);

/** Sites name their own events, so an error is known only by its name: "checkout_error", "paymentFailed". */
export function isErrorEvent(name: string): boolean {
    return name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((word) => ERROR_WORDS.has(word));
}

/** An event that must not get worse: more of an error, less of anything else. */
export function limitOfEvent({ name, title }: Pick<TestEventChoice, 'name' | 'title'>): TestLimitPlan & Readonly<{ event: string }> {
    return { id: `event:${name}`, title, kind: isErrorEvent(name) ? 'errors' : 'event', event: name, allowed: 1 };
}

export type TestPlan = Readonly<{
    goal: TestGoalPlan;
    /** Also shown beside the goal; they decide nothing. */
    also: readonly Readonly<{ event: string; title: string }>[];
    limits: readonly TestLimitPlan[];
    /** Of 100 visitors, those the test is for. */
    participation: number;
    /** Groups included in the test. An omitted list includes everybody. */
    groupIds?: readonly string[];
    visitors?: DeploymentVersionVisitorSelectionV1;
    /** The smallest difference to find, as visitors of 100 who reach the goal with a new version. */
    smallest: number;
    startsAtMs: number | null;
    /** Whole weeks; null is as long as the numbers need. */
    weeks: number | null;
    /** Days somebody set instead of whole weeks. */
    otherDates?: Pick<TestDates, 'newVisitorsUntilMs' | 'resultOnMs'>;
    decides: 'person' | 'numbers';
}>;

/** What is known about the visitors of this place for one goal. */
export type TestTraffic = Readonly<{
    visitorsPerWeek: number;
    /** Of 100 visitors, those who reach the goal today; null when nothing arrived yet. */
    goalRate: number | null;
    /** How many days Insights keeps events here. */
    keepsDays: number | null;
}>;

export type TestEstimate = Readonly<{
    /** Visitors for the smallest version. */
    needed: number;
    /** How long new visitors have to come. */
    weeks: number;
    /** By limit, the smallest harm this many visitors can rule out. */
    surest: Readonly<Record<string, number>>;
}>;
export type TestSizingUnavailable =
    | Readonly<{ measure: 'goal'; reason: 'frequency-moments' | 'amount-moments' }>
    | Readonly<{ measure: 'limit'; limitId: string; reason: 'latency-moments' }>;

/** Both dates of a plan. */
export type TestDates = Readonly<{ startsAtMs: number; newVisitorsUntilMs: number; resultOnMs: number }>;

/** What the start window needs to know to offer a goal. */
export type TestStartNumbers = Readonly<{
    events: readonly TestEventChoice[];
    /** Events somebody added to the page of which none has arrived yet. */
    announced?: readonly TestEventChoice[];
    /** What usually must not get worse here; those the page can measure. */
    limitChoices: readonly TestLimitPlan[];
    groups: readonly Readonly<{ id: string; name: string }>[];
    /** Another running test on the same page. */
    overlapping: string | null;
    loadTraffic: (goal: Pick<TestGoalPlan, 'event' | 'condition' | 'withinDays'> & Pick<TestPlan, 'visitors'>, signal?: AbortSignal) => Promise<TestTraffic | null>;
    /** `shares` in the order of the versions; 0 is a version taken out before the start. */
    estimate: (plan: TestPlan, shares: readonly number[], traffic: TestTraffic) => TestEstimate | null;
    /** Addresses belonging to this Environment, excluded from offered traffic sources. */
    ownSourceHosts?: ReadonlySet<string>;
    loadVisitorChoices?: (dimension: TestVisitorDimension, offset: number, signal?: AbortSignal) => Promise<TestVisitorChoices | null>;
    sizingUnavailable: (plan: Pick<TestPlan, 'goal' | 'limits'>) => readonly TestSizingUnavailable[];
}>;

/** Whether a test can count here, and with what. Only `ready` may start one. */
export type TestStartRead =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; numbers: TestStartNumbers }>
    /** `off`: Insights is off here. `collector`: it runs on a computer, where a test can't be counted. `denied`: this person may not read it. */
    | Readonly<{ status: 'off' | 'collector' | 'denied' }>
    | Readonly<{ status: 'unavailable'; retry: () => void }>;

export const TEST_DAY_MS = 86_400_000;
export const LONG_TEST_WEEKS = 8;

/** Whole weeks, because weekdays differ, unless somebody set other dates. Every visitor has the goal's whole time before the result. */
export function testPlanDates(plan: Pick<TestPlan, 'goal' | 'startsAtMs' | 'weeks' | 'otherDates'>, estimate: Pick<TestEstimate, 'weeks'> | null, nowMs: number): TestDates | null {
    const startsAtMs = plan.startsAtMs ?? nowMs;
    const windowMs = plan.goal.withinDays * TEST_DAY_MS;
    if (plan.otherDates) {
        const newVisitorsUntilMs = Math.max(plan.otherDates.newVisitorsUntilMs, startsAtMs + TEST_DAY_MS);
        return { startsAtMs, newVisitorsUntilMs, resultOnMs: Math.max(plan.otherDates.resultOnMs, newVisitorsUntilMs + windowMs) };
    }
    const weeks = plan.weeks ?? (estimate ? Math.max(1, Math.ceil(estimate.weeks)) : null);
    if (weeks === null || !Number.isFinite(weeks)) return null;
    const newVisitorsUntilMs = startsAtMs + weeks * 7 * TEST_DAY_MS;
    return { startsAtMs, newVisitorsUntilMs, resultOnMs: newVisitorsUntilMs + windowMs };
}

/** What a start window begins with. Null while nothing arrived that could be a goal. */
export function initialTestPlan(numbers: TestStartNumbers, goalEvent?: string): TestPlan | null {
    const event = numbers.events.find(({ name }) => name === goalEvent) ?? numbers.events[0];
    if (!event) return null;
    return {
        goal: { event: event.name, title: event.title, condition: null, count: 'once', withinDays: 7 },
        also: numbers.events.filter(({ name }) => name !== event.name).slice(0, 2).map(({ name, title }) => ({ event: name, title })),
        limits: numbers.limitChoices, participation: 100, smallest: 0, startsAtMs: null, weeks: null, decides: 'person',
    };
}

export function testPlanScope(plan: Pick<TestPlan, 'participation' | 'groupIds' | 'visitors'>) {
    return {
        ...(plan.participation < 100 ? { participation: plan.participation } : {}),
        ...(plan.visitors ? { visitors: plan.visitors } : plan.groupIds?.length ? { groupIds: [...plan.groupIds] } : {}),
    };
}

/** The steps of the difference slider: how many of 100 would reach the goal, from a hair better to a lot. */
export function smallestSteps(goalRate: number): readonly number[] {
    const factors = [1.05, 1.1, 1.2, 1.33, 1.5, 1.75, 2];
    return factors.map((factor) => Math.min(99, Math.max(goalRate + 0.1, Math.round(goalRate * factor * 10) / 10)));
}
export const USUAL_STEP = 3;
