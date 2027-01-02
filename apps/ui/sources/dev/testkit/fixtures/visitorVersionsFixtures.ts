import { pictureBinding, type TakenPicture, type VersionPictureBinding } from '@/components/projects/deployments/versions/versionPictureBinding';
import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol';
import type { DeploymentVersionStepsInputV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { AnalyticsVersionComparisonResultV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';

import type { DeploymentChangeView, DeploymentVersionActions, DeploymentVersionChoiceView, DeploymentVersionDraftView, DeploymentVersionTestView, DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { testSizingUnavailable } from '@/components/projects/deployments/versions/testEstimate';
import { LONG_TEST_WEEKS, type TestStartNumbers, type TestVisitorChoice } from '@/components/projects/deployments/versions/testPlan';
import type { DeploymentTestReading, TestComparison, TestSeries } from '@/components/projects/deployments/versions/testReading';
import type { TestPart, TestPartKind } from '@/components/projects/deployments/versions/TestParts';
import type { TestWayStep } from '@/components/projects/deployments/versions/TestWay';

/** Little Kiln, a small pottery shop: 14 May 2026, 10:00 UTC. */
export const VISITOR_VERSIONS_NOW = Date.UTC(2026, 4, 14, 10);
const HOUR = 3_600_000;

const words = (id: string, text: string, original = false): DeploymentVersionChoiceView =>
    ({ id, original, name: null, sentence: null, value: { kind: 'text', text }, picture: null });
const branch = (id: string, name: string, title: string, original = false): DeploymentVersionChoiceView =>
    ({ id, original, name: title, sentence: null, value: { kind: 'branch', name }, picture: null });

export const BASKET_WORDS = [words('original', 'Add to basket', true), words('a', 'Take it home')] as const;

/** The rules behind an audience, as the Home keeps them. */
function rulesOf({ audience, choices, off }: Pick<DeploymentVersionView, 'audience' | 'choices' | 'off'>): readonly DeploymentVersionRuleV1[] {
    const original = choices[0]?.id ?? 'original', versionId = choices[1]?.id ?? original;
    return [
        ...(audience.us ? [{ id: 'team', kind: 'team' as const, versionId, off }] : []),
        ...(audience.people.length > 0 ? [{ id: 'person', kind: 'person' as const, versionId, off, personIds: audience.people.map((person) => person.id) }] : []),
        ...(audience.groups.length > 0 ? [{ id: 'group', kind: 'group' as const, versionId, off, groupIds: audience.groups.map((group) => group.id) }] : []),
        ...(audience.visitors ?? []).map((visitors, index) => ({ id: `visitors-${index}`, kind: 'visitors' as const, versionId, off, visitors })),
        ...(audience.restricted ?? []).map(({ rule }) => ({ ...rule, versionId, off })),
        ...(audience.share > 0 ? [{ id: 'share', kind: 'share' as const, versionId, off, percent: audience.share }] : []),
        { id: original, kind: 'everyone' as const, versionId: original, off: false },
    ];
}

export function createVisitorVersion(input: Partial<DeploymentVersionView> = {}): DeploymentVersionView {
    const version = createBareVersion(input);
    const { choices } = version;
    return { ...version, serving: input.serving ?? { originalVersionId: choices[0]?.id ?? 'original', versions: choices.map(({ id, value }) => ({ id, value })), rules: [...rulesOf(version)], allowedOrigins: [], test: null } };
}

function createBareVersion(input: Partial<DeploymentVersionView>): Omit<DeploymentVersionView, 'serving'> {
    return { key: 'basket-button', environmentId: 'env-production', environmentName: 'Production', production: true, revision: 1, off: false,
        choices: BASKET_WORDS, audience: { us: false, people: [], groups: [], share: 0 }, offFor: null, changedByName: null, oneVersionId: null, keptOnPurpose: false, test: null, changedAtMs: VISITOR_VERSIONS_NOW - 2 * HOUR, publishedAtMs: VISITOR_VERSIONS_NOW - 2 * HOUR,
        lastAskedOnDay: '2026-05-14', askedBy: [], mayChange: true, ...input };
}

/** A flag whose last step went from `before` to where it stands now. */
export function createVisitorSteps(version: DeploymentVersionView, before: NonNullable<DeploymentVersionView['steps']>['restore']): DeploymentVersionView {
    const percents = [10, 50, 100];
    const at = percents.indexOf(version.audience.share);
    return { ...version, steps: { ruleId: 'share', versionId: version.choices[1]!.id, percents, advance: 'manual', activeIndex: at < 0 ? null : at, restore: before, hold: null } };
}

const guardMeasure = (index: number, event: string, direction: 'higher' | 'lower') =>
    ({ kind: 'rate' as const, id: `limit:${index}`, unit: 'rate', direction, windowMs: 7 * 24 * HOUR, step: { event } });

/** A step that is looked after, or went back by itself: errors and orders of the people in it. */
export function createGuardedSteps(version: DeploymentVersionView, input: Readonly<{ automatic?: boolean; hold?: NonNullable<DeploymentVersionView['steps']>['hold']; looked?: boolean; guards?: NonNullable<DeploymentVersionStepsInputV1['guards']> }> = {}): DeploymentVersionView {
    const { automatic = false, hold = null, looked = true } = input, restored = hold === 'restored';
    const [original, challenger] = [version.choices[0]!.id, version.choices[1]!.id];
    const reading = (index: number, event: string, direction: 'higher' | 'lower', judgment: 'within' | 'worse' | 'uncertain', old: readonly [number, number], next: readonly [number, number]) => {
        const measure = guardMeasure(index, event, direction);
        return { measure, permittedWorsening: 0.01, last: looked && hold !== 'evidence_gap' ? { measure, judgment,
            original: { versionId: original, value: old[0] / old[1], people: old[1] }, challenger: { versionId: challenger, value: next[0] / next[1], people: next[1] } } : null };
    };
    const { steps, ...rest } = createVisitorSteps(version, restored ? null : { kind: 'off' });
    return { ...rest, supportsSteps: true, supportsStepGuards: true, publishedAtMs: VISITOR_VERSIONS_NOW - 48 * HOUR, steps: { ...steps!, hold, advance: automatic ? 'automatic' : 'manual',
        ...(automatic && !restored ? { dueAtMs: VISITOR_VERSIONS_NOW + 23 * HOUR } : {}),
        guards: input.guards ? input.guards.map((guard) => ({ ...guard, last: null })) : restored ? [reading(0, 'exception', 'lower', 'worse', [1, 129], [5, 14]), reading(1, 'order_placed', 'higher', 'uncertain', [37, 129], [4, 14])]
            : [reading(0, 'exception', 'lower', 'uncertain', [1, 159], [0, 18]), reading(1, 'order_placed', 'higher', 'uncertain', [46, 159], [6, 18])],
        lookedAtMs: looked ? VISITOR_VERSIONS_NOW - 0.4 * HOUR : null, nextLookAtMs: restored || (input.guards?.length === 0 && !automatic) ? null : VISITOR_VERSIONS_NOW + 0.6 * HOUR } };
}

export function createVisitorTest(state: DeploymentVersionTestView['state'], versions: readonly DeploymentVersionChoiceView[] = BASKET_WORDS): DeploymentVersionTestView {
    const draft = state === 'draft';
    const percent = Math.floor(100 / versions.length);
    return { id: 'test-1', state, startedAtMs: draft ? null : VISITOR_VERSIONS_NOW - 26 * HOUR, newVisitorsUntilMs: null, resultOnMs: null,
        endedAtMs: state === 'stopped' ? VISITOR_VERSIONS_NOW - HOUR : null, keptVersionId: null,
        shares: versions.map((version, index) => ({ versionId: version.id, percent: index === 0 ? 100 - percent * (versions.length - 1) : percent })) };
}

export function createVisitorChange(input: Partial<DeploymentChangeView> = {}): DeploymentChangeView {
    return { key: 'basket-button', projectSourceId: 'project-little-kiln', title: 'What should the button say?', sentence: null,
        environments: [createVisitorVersion({ test: createVisitorTest('draft') })], ...input };
}

const FOUR = [branch('original', 'signup-form', 'Your page', true), branch('a', 'signup-address', 'Only the address'), branch('b', 'signup-pieces', 'See the new pieces'), branch('c', 'signup-letter', 'The last letter')];

export function createVisitorChanges(): readonly DeploymentChangeView[] {
    const one = (key: string, title: string, version: Partial<DeploymentVersionView>, sentence: string | null = null) => createVisitorChange({ key, title, sentence,
        environments: [createVisitorVersion({ key, ...version })] });
    return [
        one('basket-button', 'What should the button say?', { test: createVisitorTest('running') }),
        one('signup-page', 'Which sign-up page gets more readers?', { choices: FOUR, test: createVisitorTest('running', FOUR) }),
        one('delivery-words', 'Say what sending costs, or wait?', { choices: [words('original', 'Free from €60', true), words('a', 'Sending costs €4.90')], test: createVisitorTest('draft') }),
        one('hello', 'A warmer hello', { choices: [words('original', 'Welcome', true), words('a', 'Good to see you')], test: createVisitorTest('stopped') }),
    ];
}

export function createVisitorFlags(): readonly DeploymentChangeView[] {
    const pair = (key: string, title: string, sentence: string, choices: DeploymentVersionView['choices'], test: Partial<DeploymentVersionView>, production: Partial<DeploymentVersionView>): DeploymentChangeView =>
        ({ key, title, sentence, projectSourceId: 'project-little-kiln', environments: [
            createVisitorVersion({ key, choices, environmentId: 'env-test', environmentName: 'Test', production: false, ...test }),
            createVisitorVersion({ key, choices, ...production }),
        ] });
    const all = { audience: { us: false, people: [], groups: [], share: 100 } };
    return [
        pair('new-checkout', 'New checkout', 'Address, delivery and payment on one page.', [branch('original', 'checkout', 'The old checkout', true), branch('new', 'new-checkout', 'The new checkout')], all,
            { audience: { us: true, people: [], groups: [], share: 0 } }),
        pair('customer-photos', 'Photos from customers', 'Pictures people sent in, below the piece.', [branch('original', 'photos-off', 'Without photos', true), branch('new', 'photos-on', 'With photos')], all,
            { audience: { us: false, people: [], groups: [], share: 50 } }),
        pair('free-shipping-from', 'Free shipping from', 'What a basket has to cost.', [{ ...words('original', '', true), value: { kind: 'number', number: 60 } }, { ...words('new', ''), value: { kind: 'number', number: 40 } }], all,
            { off: true }),
        pair('search-words', 'Search knows other words', 'Finds a mug when somebody types cup.', [branch('original', 'search-plain', 'Search as before', true), branch('new', 'search-words', 'Search with other words')], all, { ...all, lastAskedOnDay: null }),
    ];
}

/** Words an agent saved for two changes that visitors don't get yet. */
export function createVisitorDrafts(): readonly DeploymentVersionDraftView[] {
    const place = { environmentId: 'env-production', environmentName: 'Production', production: true, revision: 1, changedAtMs: VISITOR_VERSIONS_NOW - HOUR };
    return [
        { ...place, key: 'gift-note', title: 'A note with a gift', sentence: 'Somebody writes a few words, and we put them in the box.',
            choices: [{ id: 'original', name: 'No note', sentence: null }, { id: 'a', name: 'A small card', sentence: 'Up to 120 letters, printed.' }] },
        { ...place, key: 'opening-line', title: 'Which first line?', sentence: null,
            choices: [{ id: 'original', name: 'Made by hand', sentence: null }, { id: 'a', name: 'Fired this week', sentence: null }, { id: 'b', name: 'Forty pieces a month', sentence: null }] },
    ];
}

/** Presses that answer like the Home does, without one. */
export function createVisitorVersionActions(answer: Awaited<ReturnType<DeploymentVersionActions['stop']>> = { status: 'done' }): DeploymentVersionActions {
    const settle = () => new Promise<typeof answer>((resolve) => { setTimeout(() => resolve(answer), 400); });
    return { save: settle, saveDraft: settle, start: settle, pause: settle, stop: settle, keep: settle, moveStep: settle, turnOff: settle, setAudience: settle, keepOnPurpose: settle, ask: settle };
}

/** Changed pages before anybody has photographed them, as the page editor puts them online. */
export const UNSEEN_PAGES: readonly DeploymentVersionChoiceView[] = [words('original', '', true),
    ...['a', 'b'].map((id): DeploymentVersionChoiceView => ({ id, original: false, name: id === 'b' ? 'One field' : null, sentence: null, value: { kind: 'page', address: `/v1/page-files/7f3c0e52-${id}` }, picture: null }))];

/** Versions whose pictures a computer still takes. `hand` gives one in, or null when it could not be taken, as the screen's queue does. */
export function createComingPictures(choices: readonly DeploymentVersionChoiceView[]) {
    const taken = new Map<string, TakenPicture>(), listeners = new Set<() => void>();
    return {
        choices: choices.map((choice): DeploymentVersionChoiceView => ({ ...choice, picture: null, ...({ [pictureBinding]: {
            expected: true, observe: () => () => {}, read: () => taken.get(choice.id),
            subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        } } satisfies VersionPictureBinding) })),
        hand: (id: string, picture: TakenPicture) => { taken.set(id, picture); for (const listener of listeners) listener(); },
    };
}

const DAY = 24 * HOUR;

/** One week of enrollment for the example limited to a share of one group. */
export function createScopedVisitorReading(): DeploymentTestReading {
    return createVisitorReading('collecting', undefined, [17, 16, 17, 17]);
}

/** The four sign-up pages with their numbers: nine of 28 days in, or over. */
export function createVisitorReading(found: TestComparison['case'], ids: readonly string[] = FOUR.map((choice) => choice.id), weeklyAssignments?: readonly number[]): DeploymentTestReading {
    const over = found !== 'collecting' && found !== 'last-visitors';
    const n = weeklyAssignments ?? (over ? [7403, 7397, 7397, 7403] : [2369, 2369, 2367, 2369]);
    const days = weeklyAssignments ? 7 : over ? 28 : 9;
    const close = found === 'too-close' || found === 'too-few';
    const rates = over ? close ? [0.03, 0.031, 0.033, 0.0295] : [0.03, 0.036, 0.05, 0.031] : [0.033, 0.038, 0.045, 0.027];
    const spread = over ? 0.0045 : 0.008;
    const measured = (id: string, values: readonly number[], range: number) => ({ id, unit: 'share', direction: 'higher' as const,
        versions: ids.map((version, index) => ({ version, n: n[index]!, value: values[index]!, range: { lower: values[index]! - range, upper: values[index]! + range } })) });
    const contrast = (values: readonly number[], range: number) => ids.slice(1).map((version, index) => {
        const difference = values[index + 1]! - values[0]!;
        return { version, difference, range: { lower: difference - range, upper: difference + range } };
    });
    const start = VISITOR_VERSIONS_NOW - (over ? 35 : days) * DAY;
    // Each day with everybody up to it: wide at first, and at the end what the whole test says.
    const line = (values: readonly number[], range: number): TestSeries => Array.from({ length: days }, (_, day) => {
        const left = Math.sqrt(days / (day + 1));
        return { at: start + day * DAY, versions: ids.map((version, index) => {
            const value = values[index]! * (1 + (left - 1) * Math.sin(day * 1.7 + index * 2.1) * 0.12);
            return { version, value, range: { lower: Math.max(0, value - range * left), upper: value + range * left } };
        }) };
    });
    const basket = [0.07, 0.071, 0.078, 0.069], loads = [1240, 1260, 1190, 1250], orders = [0.024, 0.024, 0.025, 0.023];
    const winner = found === 'one-winner' || found === 'several-winners' || found.startsWith('limit') ? ids[Math.min(2, ids.length - 1)]! : null;
    return {
        measures: { signup: { title: 'Sign-ups', kind: 'rate' }, basket: { title: 'Put it in the basket', kind: 'rate' }, loads: { title: 'Until the page is there', kind: 'latency' }, orders: { title: 'Orders', kind: 'rate' } },
        comparison: {
            readAt: VISITOR_VERSIONS_NOW, case: found, keepVersion: found === 'one-winner' || found === 'several-winners' ? winner : null,
            qualifyingVersions: found === 'several-winners' ? ids.slice(1, 3) : winner ? [winner] : [],
            gaps: found === 'missing-evidence' ? [{ reason: 'monthly-allowance', since: VISITOR_VERSIONS_NOW - 6 * DAY }] : [],
            versions: ids.map((version, index) => ({ version, assigned: n[index]!, displayed: weeklyAssignments ? n[index]! : n[index]! - 12, couldntShow: weeklyAssignments ? 0 : found === 'display-gap' && index === 1 ? 900 : 12 })),
            goals: [{ ...measured('signup', rates, spread), purpose: 'main', series: line(rates, spread), contrasts: contrast(rates, over ? 0.007 : 0.012) },
                { ...measured('basket', basket, 0.006), purpose: 'exploratory', series: line(basket, 0.006), contrasts: contrast(basket, 0.009) },
                { ...measured('loads', loads, 30), unit: 'ms', direction: 'lower', purpose: 'exploratory', series: line(loads, 30), contrasts: contrast(loads, 45) }],
            limits: [{ ...measured('orders', orders, 0.004), permittedWorsening: 0.005, contrasts: ids.slice(1).map((version) => ({ version,
                judgment: version === winner && found === 'limit-uncertain' ? 'uncertain' as const : version === winner && found === 'limit-exceeded' ? 'worse' as const : 'within' as const })) }],
            cohorts: Array.from({ length: days }, (_, day) => ({ at: start + day * DAY, evidence: 'known' as const,
                versions: ids.map((version, index) => ({
                    version,
                    assigned: weeklyAssignments ? Math.floor((n[index]! + day) / days) : [250, 251, 285, 252, 288, 287, 215, 251, 250][day % 9]!,
                    waiting: weeklyAssignments || over || day < 2 ? 0 : 40,
                })) })),
        },
    };
}

/** The saved result for the sign-up example, with the evidence fields the stored reading carries. */
export function createSettledVisitorReading(
    found: Extract<TestComparison['case'], 'one-winner' | 'too-close'>,
    ids: readonly string[],
    testId: string,
    keptVersionId: string | null = null,
): Extract<DeploymentVersionTestView['reading'], { state: 'settled' }> {
    const { comparison, measures } = createVisitorReading(found, ids);
    return {
        state: 'settled',
        choice: keptVersionId === null ? { kind: 'ask' } : { kind: 'keep', versionId: keptVersionId },
        measures,
        comparison: AnalyticsVersionComparisonResultV1Schema.parse({
            ...comparison,
            testId,
            round: 1,
            allocationRevision: 1,
            arrival: [],
            display: [],
            versions: comparison.versions.map((counts) => ({ ...counts, unreported: 0 })),
            goals: comparison.goals.map((goal) => ({
                ...goal,
                series: goal.series?.map((point, index, series) => ({
                    ...point,
                    evidence: 'known',
                    versions: point.versions.map((estimate, versionIndex) => ({
                        ...estimate,
                        n: Math.round(goal.versions[versionIndex]!.n * (index + 1) / series.length),
                    })),
                })),
            })),
            limits: comparison.limits.map((limit) => ({
                ...limit,
                contrasts: limit.contrasts.map((contrast) => ({ ...contrast, difference: null, range: null })),
            })),
            cohorts: comparison.cohorts.map((cohort) => ({
                ...cohort,
                versions: cohort.versions.map((counts) => ({
                    ...counts, displayed: counts.assigned, couldntShow: 0, unreported: 0, goal: null,
                })),
            })),
        }),
    };
}

/** Who the visitors of those pages were, by what they used, where they came from and the pages they saw. */
export function createVisitorTestPart(kind: TestPartKind, ids: readonly string[] = FOUR.map((choice) => choice.id)): TestPart {
    const rows: Readonly<Record<TestPartKind, readonly (readonly [string | null, number])[]>> = {
        device: [['mobile', 1290], ['desktop', 960], ['tablet', 119]], browser: [['Safari', 1050], ['Chrome', 890], ['Firefox', 210], ['Edge', 96]], os: [['iOS', 980], ['macOS', 540], ['Android', 430], ['Windows', 320]],
        referrer: [['instagram.com', 940], [null, 620], ['google.com', 510], ['pinterest.com', 24]], utm_campaign: [[null, 1700], ['spring-letter', 480], ['autumn', 60]],
        entry: [['/', 1480], ['/shop', 510], ['/bowls/moon', 210]], next: [['/shop', 900], [null, 820], ['/about', 240]],
    };
    return { status: 'ready', rows: rows[kind].map(([key, visitors], row) => ({ key, versions: ids.map((version, index) => ({ version, visitors: Math.round(visitors * (1 - index * 0.004)), value: [0.033, 0.038, 0.045, 0.027][index]! * (1.12 - row * 0.09) })) })) };
}

/** From the page to a sign-up. */
export function createVisitorTestWay(ids: readonly string[] = FOUR.map((choice) => choice.id)): readonly TestWayStep[] {
    const step = (id: string, title: string, parts: readonly number[]): TestWayStep => ({ id, title, versions: ids.map((version, index) => ({ version, visitors: Math.round(2369 * parts[index]!) })) });
    return [step('seen', 'Saw the page', [1, 1, 1, 1]), step('field', 'Pressed the field', [0.121, 0.131, 0.158, 0.112]), step('typed', 'Typed an address', [0.061, 0.068, 0.081, 0.055]), step('signup', 'Sign-ups', [0.033, 0.038, 0.045, 0.027])];
}

/** The dates of that test. */
export function createVisitorTestDates(over: boolean): Pick<DeploymentVersionTestView, 'startedAtMs' | 'newVisitorsUntilMs' | 'resultOnMs'> {
    const started = VISITOR_VERSIONS_NOW - (over ? 35 : 9) * DAY;
    return { startedAtMs: started, newVisitorsUntilMs: started + 28 * DAY, resultOnMs: started + 35 * DAY };
}

const SHOP_VISITORS: readonly TestVisitorChoice[] = [
    { visitors: { device: 'phones' }, share: 60.2 }, { visitors: { device: 'computers' }, share: 39.8 },
    { visitors: { source: 'instagram.com' }, share: 22.4 }, { visitors: { source: 'google.com' }, share: 18 }, { visitors: { source: 'pinterest.com' }, share: 6.1 },
    { visitors: { source: 'kilnmagazine.example' }, share: 0.4 }, { visitors: { source: 'potters.example' }, share: null }, { visitors: { source: 'news.example' }, share: 0.01 },
    { visitors: { campaign: 'spring-letter' }, share: 13 }, { visitors: { campaign: 'fair-2026' }, share: 2 },
];

/** What the shop counts, for a start window with a goal. `slow` is a shop with few visitors. */
export function createVisitorStartNumbers(slow = false): TestStartNumbers {
    const visitorsPerWeek = slow ? 900 : 7400;
    return {
        sizingUnavailable: testSizingUnavailable,
        loadVisitorChoices: async (dimension) => ({ choices: SHOP_VISITORS.filter(({ visitors }) => dimension in visitors), nextOffset: null }),
        events: [
            { name: 'newsletter_signed_up', title: 'Sign-ups', meaning: 'Somebody signs up for the newsletter', perWeek: 222, conditions: [] },
            { name: 'newsletter_confirmed', title: 'Email addresses that work', meaning: 'Somebody presses the button in the first letter', perWeek: 189, conditions: [] },
            { name: 'order_placed', title: 'Orders', meaning: 'Somebody orders', perWeek: 178, conditions: [], loadNumericProperties: async () => ['value'] },
            { name: 'basket_added', title: 'Pieces in the basket', meaning: 'Somebody puts a piece in the basket', perWeek: 518, conditions: [], loadNumericProperties: async () => ['price', 'pieces'] },
            { name: 'piece_opened', title: 'Pieces opened', meaning: 'Somebody looks at a piece', perWeek: 3034, conditions: [] },
        ],
        limitChoices: [
            { id: 'event:order_placed', title: 'Orders', kind: 'event', event: 'order_placed', allowed: 1 },
            { id: 'speed', title: 'Speed', kind: 'speed', event: null, allowed: 500 },
            { id: 'errors', title: 'Errors', kind: 'errors', event: 'exception', allowed: 1 },
        ],
        groups: [{ id: 'trade', name: 'Trade customers' }],
        overlapping: slow ? 'What should the button say?' : null,
        loadTraffic: ({ event, visitors }) => new Promise((resolve) => { setTimeout(() => resolve({ visitorsPerWeek: visitors && 'device' in visitors ? visitorsPerWeek * (visitors.device === 'phones' ? 0.6 : 0.4) : visitorsPerWeek, goalRate: event === 'piece_opened' ? 41 : 3, keepsDays: 180 }), 300); }),
        estimate: (plan, shares) => {
            if (plan.goal.count !== 'once' || plan.groupIds?.length) return null;
            const p = event(plan.goal.event) / 100, q = plan.smallest / 100, taking = shares.filter((share) => share > 0);
            const needed = Math.ceil((2.49 / (q - p)) ** 2 * (p * (1 - p) + q * (1 - q)) * (taking.length > 2 ? 1.4 : 1));
            return { needed, weeks: needed / (visitorsPerWeek * plan.participation / 100 * Math.min(...taking) / 100), surest: { errors: needed < LONG_TEST_WEEKS * 100 ? 2 : 0.5 } };
        },
    };
    function event(name: string): number { return name === 'piece_opened' ? 41 : 3; }
}

/** So many flags that they need a search: one waits, nine can go, four are forgotten. */
export function createManyVisitorFlags(): readonly DeploymentChangeView[] {
    const base = createVisitorFlags().map((change) => ({ ...change, environments: change.environments.map((version) => ({ ...version, askedBy: ['website' as const], changedByName: 'Nora' })) }));
    const titles = ['Sign in with a code', 'New foot of the page', 'Look closer at a piece', 'Basket at the side', 'Warmer letter after an order', 'Stock counted every minute', 'Thank-you after an order', 'Tabs at the bottom', 'Pay with one press',
        'Gift wrapping', 'Wish list', 'Faster pictures', 'Night colours', 'Sold-out letter'];
    return [
        { ...base[1]!, environments: base[1]!.environments.map((version) => version.production ? { ...version, test: createVisitorTest('decide', version.choices) } : version) },
        base[0]!, base[2]!,
        ...titles.map((title, index) => {
            const from = base[3]!;
            const key = title.toLowerCase().replaceAll(' ', '-');
            return { ...from, key, title, sentence: null, environments: from.environments.map((version) => ({ ...version, key, changedByName: index % 2 ? 'Sam' : 'Nora', askedBy: index % 5 === 4 ? ['server' as const] : index % 5 === 3 ? ['phone' as const] : index === 6 ? ['website' as const, 'server' as const] : ['website' as const], oneVersionId: index < 9 ? version.choices[1]!.id : null,
                publishedAtMs: VISITOR_VERSIONS_NOW - (index < 9 ? 34 + index : index < 13 ? 87 + index : 4) * 86_400_000, lastAskedOnDay: '2026-05-14', audience: { ...version.audience, share: index < 9 ? 100 : 30 } })) };
        }),
    ];
}

/** So many tests that they need a search: two wait, six run on four pages, one is planned and eight are over. */
export function createManyVisitorTests(): Readonly<{ changes: readonly DeploymentChangeView[]; readings: Readonly<Record<string, DeploymentTestReading>> }> {
    const at = (days: number) => VISITOR_VERSIONS_NOW + days * DAY;
    const dates = (from: number, until: number) => ({ startedAtMs: at(from), newVisitorsUntilMs: at(until), resultOnMs: at(until + 7) });
    const over = (days: number, keptVersionId: string) => ({ ...createVisitorTest('kept'), ...dates(days - 35, days - 7), keptVersionId, endedAtMs: at(days) });
    const rows: readonly Readonly<{ title: string; page: string; app?: 'phone'; choices?: readonly DeploymentVersionChoiceView[]; test: DeploymentVersionTestView; found?: Parameters<typeof createVisitorReading>[0] }>[] = [
        { title: 'Reviews below the price', page: '/shop/teapot', test: { ...createVisitorTest('decide'), ...createVisitorTestDates(true) }, found: 'one-winner' },
        { title: 'What should people see first?', page: '/', test: { ...createVisitorTest('decide'), ...createVisitorTestDates(true) }, found: 'too-close' },
        { title: 'Three pictures, or one?', page: '/shop/teapot', test: { ...createVisitorTest('running'), ...dates(-5, 23) }, found: 'collecting' },
        { title: 'A table, or white behind the teapot?', page: '/shop/teapot', test: { ...createVisitorTest('running'), ...dates(-23, 5) }, found: 'collecting' },
        { title: 'Which sign-up page gets more readers?', page: '/newsletter', choices: FOUR, test: { ...createVisitorTest('running', FOUR), ...dates(-9, 19) }, found: 'collecting' },
        { title: 'Show who made the piece', page: '/shop/teapot', test: { ...createVisitorTest('running'), ...dates(-17, 11), enrollmentPaused: true }, found: 'collecting' },
        { title: 'Pay with one press', page: '/checkout', app: 'phone', test: { ...createVisitorTest('running'), ...dates(0, 28) } },
        { title: 'Wrapped sets, or one by one?', page: '/presents', test: { ...createVisitorTest('running'), ...dates(-27, 1) }, found: 'collecting' },
        { title: 'Free delivery above', page: '/basket', test: { ...createVisitorTest('planned'), ...dates(6, 34) } },
        ...['A larger picture on the first page', 'A shorter headline', 'Prices with sending', 'Fewer questions', 'A line about the workshop', 'Opening hours at the top', 'A smaller letter at the end', 'Night colours'].map((title, index) =>
            ({ title, page: index % 3 ? '/' : '/about', test: over(-3 - index * 19, index % 2 ? 'original' : 'a'), found: index % 2 ? 'too-close' as const : 'one-winner' as const })),
    ];
    const readings: Record<string, DeploymentTestReading> = {};
    const changes = rows.map(({ title, page, app = 'website' as const, choices = BASKET_WORDS, test, found }, index) => {
        const key = title.toLowerCase().replaceAll(' ', '-');
        if (found) readings[key] = createVisitorReading(found, choices.map(({ id }) => id));
        return createVisitorChange({ key, title, environments: [createVisitorVersion({ key, choices, changedByName: index % 2 ? 'Sam' : 'Nora', askedBy: [app], pageAddress: `https://shop.example${page}`, test })] });
    });
    return { changes, readings };
}

/** The events of one measure came without a version, so none of them counted. */
export function createUnversionedReading(measureId: string, events: number, found: 'collecting' | 'missing-evidence' = 'missing-evidence'): DeploymentTestReading {
    const reading = createVisitorReading(found), { comparison } = reading;
    const uncounted = (versions: readonly Readonly<{ version: string; n: number }>[]) => versions.map(({ version, n }) => ({ version, n, value: null, range: null }));
    return { ...reading, comparison: { ...comparison, gaps: [],
        goals: comparison.goals.map((goal) => goal.id !== measureId ? goal : { ...goal, unversionedEvents: events, series: [], versions: uncounted(goal.versions), contrasts: goal.contrasts.map(({ version }) => ({ version, difference: null, range: null })) }),
        limits: comparison.limits.map((limit) => limit.id !== measureId ? limit : { ...limit, unversionedEvents: events, versions: uncounted(limit.versions), contrasts: limit.contrasts.map(({ version }) => ({ version, judgment: 'uncertain' as const })) }) } };
}

/** So many people of each version couldn't be counted for these measures, in the order of the versions. The Home then gives no range and compares nothing. */
export function createUncountedReading(measureIds: readonly string[], missing: readonly number[], found: 'collecting' | 'stopped' | 'missing-evidence' = 'missing-evidence'): DeploymentTestReading {
    const reading = createVisitorReading(found), { comparison } = reading;
    const some = (versions: TestComparison['goals'][number]['versions']) => versions.map((entry, index) => {
        const gone = missing[index] ?? 0, n = entry.n - gone;
        return gone === 0 ? entry : { ...entry, n, value: n === 0 ? null : entry.value, range: null };
    });
    const compared = (index: number) => !missing[0] && !missing[index + 1];
    return { ...reading, comparison: { ...comparison, gaps: [],
        goals: comparison.goals.map((goal) => !measureIds.includes(goal.id) ? goal : { ...goal, versions: some(goal.versions), contrasts: goal.contrasts.map((entry, index) => compared(index) ? entry : { version: entry.version, difference: null, range: null }) }),
        limits: comparison.limits.map((limit) => !measureIds.includes(limit.id) ? limit : { ...limit, versions: some(limit.versions), contrasts: limit.contrasts.map((entry, index) => compared(index) ? entry : { version: entry.version, judgment: 'uncertain' as const }) }) } };
}

/** The test is over and not one visitor came. */
export function createUnvisitedReading(ids: readonly string[]): DeploymentTestReading {
    const reading = createVisitorReading('too-few', ids), { comparison } = reading;
    const nothing = (versions: readonly Readonly<{ version: string }>[]) => versions.map(({ version }) => ({ version, n: 0, value: null, range: null }));
    return { ...reading, comparison: { ...comparison,
        versions: comparison.versions.map((entry) => ({ ...entry, assigned: 0, displayed: 0, couldntShow: 0 })),
        goals: comparison.goals.map((goal) => ({ ...goal, series: [], contrasts: goal.contrasts.map(({ version }) => ({ version, difference: null, range: null })), versions: nothing(goal.versions) })),
        limits: comparison.limits.map((limit) => ({ ...limit, versions: nothing(limit.versions), contrasts: limit.contrasts.map(({ version }) => ({ version, judgment: 'uncertain' as const })) })),
        cohorts: comparison.cohorts.map((cohort) => ({ ...cohort, versions: cohort.versions.map((entry) => ({ ...entry, assigned: 0, waiting: 0 })) })),
    } };
}
