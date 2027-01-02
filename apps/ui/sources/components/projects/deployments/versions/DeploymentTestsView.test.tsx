// @vitest-environment jsdom
import * as React from 'react';
import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChanges, createVisitorReading, createVisitorTest, createVisitorVersion, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import type { createDeploymentReadTransport } from '../deploymentReadTransport';
import { TelemetryCaptureTransportContext, type HostedAnalyticsQuery } from '../telemetryCaptureReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { testDayWords, versionNow } from './testNow';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
const transport = vi.hoisted(() => ({
    readEnvironment: vi.fn<ReturnType<typeof createDeploymentReadTransport>['readEnvironment']>(),
    listVersionRows: vi.fn<ReturnType<typeof createDeploymentReadTransport>['listVersionRows']>(),
}));
vi.mock('../deploymentReadTransport', async importOriginal => ({
    ...await importOriginal<typeof import('../deploymentReadTransport')>(),
    createDeploymentReadTransport: () => transport,
}));

const { t } = await import('@/text');
const { DeploymentTestsView, deploymentTestEntries } = await import('./DeploymentTestsView');
const { projectDeploymentVersionReadRow } = await import('./deploymentVersionReadRow');
const { VersionsToolbar } = await import('./VersionsToolbar');
const { versionName, versionValueWords } = await import('./versionWords');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('says in the list what was chosen, instead of asking to start a finished test', async () => {
    const [first, change] = createVisitorChanges();
    const version = change!.environments[0]!;
    const original = version.choices.find((choice) => choice.original)!;
    const kept = version.choices.find((choice) => !choice.original)!;
    const ended = (keptVersionId: string): DeploymentVersionView => ({ ...version, test: { ...version.test!, state: 'kept', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId } });
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[
        { change: change!, version: ended(kept.id) },
        { change: { ...change!, key: first!.key }, version: ended(original.id) },
    ]} />);
    const words = screen.getTextContent();
    expect(words).toContain(t('visitorVersions.keptName', { name: versionName(kept) || versionValueWords(kept) }));
    expect(words).toContain(t('visitorVersions.stayedTitle'));
    expect(words).not.toContain(t('visitorVersions.waitsForStart'));
});

it('says by its letter which version of an experiment was kept, never by its ID', async () => {
    const [change] = createVisitorChanges();
    const ids = ['original', '4b8652f7-5f6a-4d33-bd9e-660a82dbcfcc-1-1', '4b8652f7-5f6a-4d33-bd9e-660a82dbcfcc-1-2'];
    const { serving } = createVisitorVersion({ choices: ids.map((id, index) => ({ id, original: index === 0, name: null, sentence: null, value: { kind: 'branch' as const, name: id }, picture: null })) });
    const { environment } = projectDeploymentVersionReadRow({ environmentId: 'env-production', environmentName: 'Production', production: true, key: change!.key, revision: 1, changedAtMs: 1, mayChange: true,
        serving, content: null, lastAskedOnDay: null }, serving, null);
    const version: DeploymentVersionView = { ...environment, test: { ...createVisitorTest('kept', environment.choices), endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: ids[2]! } };
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change: change!, version }]} />);
    expect(screen.getTextContent()).toContain(t('visitorVersions.keptName', { name: `B. ${t('visitorVersions.newOne')}` }));
    expect(screen.getTextContent()).not.toContain(ids[2]);
});

it('shows compact tests in the order waiting, running, planned and finished', async () => {
    const change = createVisitorChanges()[1]!;
    const states = ['stopped', 'planned', 'running', 'draft', 'decide'] as const;
    const entries = states.map((state) => ({
        change: { ...change, key: state, title: `Example ${state}` },
        version: createVisitorVersion({ key: state, test: createVisitorTest(state) }),
    }));
    const screen = await renderScreen(<DeploymentTestsView entries={deploymentTestEntries(entries.map(({ change, version }) => ({ ...change, environments: [version] })))}
        nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
    const words = screen.getTextContent();
    const positions = ['decide', 'draft', 'running', 'planned', 'stopped'].map((state) => words.indexOf(`Example ${state}`));
    expect(positions[0]).toBeGreaterThanOrEqual(0);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

it('searches rows by page, person, app and state with four running tests', async () => {
    const change = createVisitorChanges()[1]!;
    const entries = Array.from({ length: 5 }, (_, index) => {
        const key = `experiment-${index}`;
        return { change: { ...change, key, title: `Example ${index}` }, version: createVisitorVersion({
            key, test: createVisitorTest(index === 4 ? 'planned' : 'running'),
            ...(index === 0 ? { pageAddress: 'https://shop.example/summer', changedByName: 'Ada Woods', askedBy: ['phone'] } : {}),
        }) };
    });
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
    expect(screen.findByTestId('visitor-tests.experiment-3')).not.toBeNull();
    for (const [query, matching] of [['shop.example/summer', 0], ['Ada Woods', 0], [t('visitorVersions.appPhone'), 0], [t('visitorVersions.planned'), 4]] as const) {
        await act(async () => { screen.changeTextByTestId('visitor-tests.search', query); });
        expect.soft(screen.findByTestId(`visitor-tests.experiment-${matching}`), query).not.toBeNull();
        expect.soft(screen.findByTestId('visitor-tests.experiment-3'), query).toBeNull();
    }
});

it('narrows many tests by app, page, state and person, in this order', async () => {
    const change = createVisitorChanges()[1]!;
    const entries = Array.from({ length: 5 }, (_, index) => ({ change: { ...change, key: `experiment-${index}`, title: `Example ${index}` }, version: createVisitorVersion({
        key: `experiment-${index}`, test: createVisitorTest(index === 4 ? 'planned' : 'running'),
        pageAddress: index === 1 ? 'https://shop.example/summer?from=mail' : 'https://shop.example/', changedByName: index === 2 ? 'Ada Woods' : 'Sam Lee', askedBy: [index === 0 ? 'phone' : 'website'],
    }) }));
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
    const filters = () => screen.tree.findByType(VersionsToolbar).props.filters as React.ComponentProps<typeof VersionsToolbar>['filters'];
    expect(filters().map((filter) => filter.id)).toEqual(['app', 'page', 'state', 'person']);
    expect(filters()[1]!.choices.map((choice) => choice.title)).toEqual(['/', '/summer']);
    for (const [id, value, matching] of [['app', 'phone', 0], ['page', '/summer', 1], ['person', 'Ada Woods', 2], ['state', 'planned', 4]] as const) {
        await act(async () => { filters().find((filter) => filter.id === id)!.onChange(value); });
        expect.soft(entries.filter(({ change: { key } }) => screen.findByTestId(`visitor-tests.${key}`) !== null).map(({ change: { key } }) => key), id).toEqual([`experiment-${matching}`]);
        await act(async () => { filters().find((filter) => filter.id === id)!.onChange(null); });
    }
});

/** Many tests, each told apart only by what the case names. */
const manyTests = (tests: readonly Readonly<{ key: string; version?: Partial<DeploymentVersionView>; test: Partial<NonNullable<DeploymentVersionView['test']>> & { state: NonNullable<DeploymentVersionView['test']>['state'] } }>[]) =>
    tests.map(({ key, version, test }) => ({ change: { ...createVisitorChanges()[1]!, key, title: `Example ${key}`, sentence: null },
        version: createVisitorVersion({ key, ...version, test: { ...createVisitorTest(test.state), ...test } }) }));
const DAY = 86_400_000;
const endsIn = (days: number) => ({ state: 'running' as const, startedAtMs: VISITOR_VERSIONS_NOW - 10 * DAY, newVisitorsUntilMs: VISITOR_VERSIONS_NOW + days * DAY, resultOnMs: VISITOR_VERSIONS_NOW + (days + 7) * DAY });

it('puts the running test that ends first at the top of many, and the last finished first', async () => {
    const entries = manyTests([
        { key: 'later', test: endsIn(18) }, { key: 'undated', test: { state: 'running' } }, { key: 'soon', test: endsIn(1) }, { key: 'middle', test: endsIn(4) },
        { key: 'old', test: { state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW - 90 * DAY } }, { key: 'new', test: { state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW - DAY } },
    ]);
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
    const words = screen.getTextContent();
    expect(words.match(/Example \w+?(?=Example|[^a-z])/g)).toEqual(['soon', 'middle', 'later', 'undated', 'new', 'old'].map((key) => `Example ${key}`));
    expect(words).toContain(t('visitorVersions.daysLeft', { count: 1 }));
    expect(words).toContain(t('visitorVersions.daysLeft', { count: 18 }));
});

it('shows six of many finished tests until somebody asks for all, and searches through all of them', async () => {
    const entries = manyTests(Array.from({ length: 12 }, (_, index) => ({ key: `done-${index}`, version: { changedByName: index === 11 ? 'Ada Woods' : 'Sam Lee' }, test: { state: 'stopped' as const, endedAtMs: VISITOR_VERSIONS_NOW - index * DAY } })));
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
    const shown = () => entries.filter(({ change: { key } }) => screen.findByTestId(`visitor-tests.${key}`) !== null).map(({ change: { key } }) => key);
    const first = [0, 1, 2, 3, 4, 5].map((index) => `done-${index}`);
    expect(shown()).toEqual(first);
    expect(screen.getTextContent()).toContain(t('visitorVersions.showAllCount', { count: 12 }));
    await act(async () => { screen.changeTextByTestId('visitor-tests.search', 'done-11'); });
    expect(shown()).toEqual(['done-11']);
    await act(async () => { screen.changeTextByTestId('visitor-tests.search', 'Sam Lee'); });
    expect(shown()).toHaveLength(11);
    await act(async () => { screen.changeTextByTestId('visitor-tests.search', ''); });
    expect(shown()).toEqual(first);
    await screen.pressByTestIdAsync('visitor-tests.all.done');
    expect(shown()).toHaveLength(12);
});

it('says of many tests where each one is, and how many others run on the same page', async () => {
    const page = (path: string, askedBy: DeploymentVersionView['askedBy'] = ['website']) => ({ pageAddress: `https://shop.example${path}`, askedBy });
    const entries = manyTests([
        { key: 'one', version: page('/teapot'), test: endsIn(3) }, { key: 'two', version: page('/teapot?from=mail'), test: { ...endsIn(4), enrollmentPaused: true } }, { key: 'three', version: page('/teapot'), test: endsIn(5) },
        { key: 'alone', version: page('/basket', ['phone']), test: endsIn(6) }, { key: 'over', version: page('/teapot'), test: { state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW } },
        { key: 'elsewhere', version: { ...page('/teapot'), pageAddress: 'https://help.example/teapot' }, test: endsIn(7) },
    ]);
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}}
        readings={Object.fromEntries(entries.map(({ change }) => [change.key, createVisitorReading('collecting', ['original', 'a'])]))} />);
    const label = (key: string) => String(screen.findByTestId(`visitor-tests.${key}`)?.props.accessibilityLabel);
    const more = t('visitorVersions.moreHere', { count: 2 });
    for (const key of ['one', 'two', 'three']) expect.soft(label(key), key).toContain(more);
    for (const key of ['alone', 'over', 'elsewhere']) expect.soft(label(key), key).not.toContain(t('visitorVersions.moreHereWhy'));
    expect(screen.getTextContent().split(more)).toHaveLength(4);
    expect(screen.getTextContent()).toContain(`${t('visitorVersions.appPhone')} · /basket · ${t('visitorVersions.ofHundredPlain')}`);
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.appWebsite'));
    // A search narrows what is shown, not what runs.
    await act(async () => { screen.changeTextByTestId('visitor-tests.search', 'Example one'); });
    expect(label('one')).toContain(more);
});

it('says of many finished tests what was kept and when, not which version was better', async () => {
    const entries = manyTests([...Array.from({ length: 8 }, (_, index) => ({ key: `filler-${index}`, test: { state: 'planned' as const } })),
        { key: 'kept', test: { state: 'kept', keptVersionId: 'a', endedAtMs: VISITOR_VERSIONS_NOW } },
        { key: 'stayed', test: { state: 'kept', keptVersionId: 'original', endedAtMs: VISITOR_VERSIONS_NOW } },
        { key: 'same', test: { state: 'kept', keptVersionId: 'original', endedAtMs: VISITOR_VERSIONS_NOW } },
    ]);
    const screen = await renderScreen(<DeploymentTestsView entries={entries} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} readings={{
        kept: createVisitorReading('one-winner', ['original', 'a']), stayed: createVisitorReading('one-winner', ['original', 'a']), same: createVisitorReading('too-close', ['original', 'a']) }} />);
    const label = (key: string) => String(screen.findByTestId(`visitor-tests.${key}`)?.props.accessibilityLabel);
    expect(label('kept')).toContain(t('visitorVersions.keptVersion', { version: 'A' }));
    expect(label('stayed')).toContain(t('visitorVersions.stayedTitle'));
    expect(label('same')).toContain(t('visitorVersions.noDifferenceShort'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.resWinner', { version: 'A' }));
});

it('lets someone take the old code out from a finished test', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const done: DeploymentVersionView = { ...version, test: {
        ...version.test!, state: 'kept', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: version.choices.find((choice) => !choice.original)!.id,
    } };
    const onTakeOut = vi.fn();
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible
        entries={[{ change, version: done }]} onOpen={() => {}} onTakeOut={onTakeOut} removable={new Set([change.key])} />);
    expect(screen.getTextContent()).toContain(t('visitorVersions.oldVersionInCode'));
    await screen.pressByTestIdAsync(`visitor-tests.${change.key}.takeOut`);
    expect(onTakeOut).toHaveBeenCalledWith(change.key);
    await screen.update(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} onTakeOut={onTakeOut} removable={new Set([change.key])}
        entries={[{ change, version: { ...done, test: { ...done.test!, keptVersionId: version.choices.find((choice) => choice.original)!.id } } }]} />);
    expect(screen.getTextContent()).toContain(`${t('visitorVersions.newVersionsInCode')} ${t('visitorVersions.takeThemOut')}`);
});

it('names the versions in the list as the test compared them', async () => {
    const change = createVisitorChanges()[1]!;
    const version = createVisitorVersion();
    // A version everybody already had was compared with the original, and it stayed.
    const had = version.choices.find((choice) => !choice.original)!, original = version.choices.find((choice) => choice.original)!;
    const done: DeploymentVersionView = { ...version, test: { ...createVisitorTest('kept', version.choices), endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: had.id } };
    const page = (first: string, second: string) => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: done }]}
        readings={{ [change.key]: createVisitorReading('one-winner', [first, second]) }} />;
    const screen = await renderScreen(page(had.id, original.id));
    expect(screen.getTextContent()).toContain(t('visitorVersions.stayedTitle'));
    await screen.update(page(original.id, had.id));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.stayedTitle'));
});

it('leaves a test the results already closed out of what waits for somebody', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const comparison = { testId: 'test-1', round: 1, allocationRevision: 1, readAt: VISITOR_VERSIONS_NOW, case: 'too-few' as const, keepVersion: null, qualifyingVersions: [],
        gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [] };
    const over = (kind: 'ask' | 'record'): DeploymentVersionView => ({ ...version, test: { ...version.test!, state: 'decide', reading: { state: 'settled', choice: { kind }, comparison, measures: {} } } });
    const page = (kind: 'ask' | 'record') => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: over(kind) }]} readings={{ [change.key]: createVisitorReading('too-few') }} />;
    const screen = await renderScreen(page('ask'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.waitsForYou'));
    await screen.update(page('record'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.waitsForYou'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.resFew'));
});

it.each([1, 10])('says when a planned test starts, not that it runs or waits for somebody, among %i', async (count) => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const startedAtMs = VISITOR_VERSIONS_NOW + 5 * 86_400_000;
    const planned = versionNow({ ...version, test: { ...version.test!, startedAtMs, newVisitorsUntilMs: startedAtMs + 14 * 86_400_000, resultOnMs: startedAtMs + 21 * 86_400_000 } }, VISITOR_VERSIONS_NOW);
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}}
        entries={Array.from({ length: count }, (_, index) => ({ change: { ...change, key: `planned-${index}` }, version: planned }))} />);
    const row = screen.findByTestId('visitor-tests.planned-0');
    expect(row?.props.accessibilityLabel).toContain(t('visitorVersions.startsOn', { day: testDayWords(startedAtMs) }));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.justStarted'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.waitsForYou'));
});

it('says in the list when only new visitors get today’s version until somebody chooses', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const page = (endsAtMs?: number) => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: { ...version, test: { ...version.test!, state: 'decide', ...(endsAtMs === undefined ? {} : { endsAtMs }) } } }]} />;
    const screen = await renderScreen(page());
    expect(screen.getTextContent()).toContain(t('visitorVersions.untilYouChoose', { version: t('visitorVersions.backToday') }));
    await screen.update(page(VISITOR_VERSIONS_NOW + 86_400_000));
    expect(screen.getTextContent()).toContain(t('visitorVersions.newUntilYouChoose', { version: t('visitorVersions.backToday') }));
});

it('says that everything stayed as it was only where a stop gave people back what they had', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const stopped = (versionId: string): DeploymentVersionView => {
        const test = { ...version.test!, state: 'stopped' as const, endedAtMs: VISITOR_VERSIONS_NOW };
        return { ...version, test, serving: { ...version.serving, rules: [{ id: 'everyone', kind: 'everyone', versionId, off: versionId !== 'original' }],
            test: { id: test.id, ruleId: 'everyone', shares: [...test.shares], allocationRevision: 1, round: 1, startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null, state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: null } } };
    };
    const page = (versionId: string) => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: stopped(versionId) }]} />;
    const screen = await renderScreen(page('original'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.stoppedRow'));
    // B was out for everybody and nobody had kept it: the stop brought the original.
    await screen.update(page('b'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.stoppedRow'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.histStopped'));
});

it('lists a Project test in each Environment where it runs and preserves the Insights scope', () => {
    const change = createVisitorChanges()[1]!;
    const production = { ...change.environments[0]!, environmentId: 'production' };
    const preview = { ...production, environmentId: 'preview', changedAtMs: production.changedAtMs + 1 };
    const flag = { ...production, test: null };
    const changes = [{ ...change, environments: [production, preview] },
        { ...change, key: 'flag', environments: [flag] }];

    expect(deploymentTestEntries(changes).map(({ change, version }) => [change.key, version.environmentId]))
        .toEqual([[change.key, 'preview'], [change.key, 'production']]);
    expect(deploymentTestEntries(changes, 'production').map(({ version }) => version.environmentId))
        .toEqual(['production']);
});

it('holds comparison reads only for the running tests shown on the page', async () => {
    const { DeploymentVersionsPage } = await import('./DeploymentVersionsPage');
    const environmentId = 'env-production';
    const projectSourceId = 'project-little-kiln';
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'home', accountId: 'account-owner' },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    };
    const now = Date.now();
    const rows = Array.from({ length: 20 }, (_, index) => {
        const key = `experiment-${index}`;
        const version = createVisitorVersion({ environmentId, key });
        return { title: key, sentence: null, environment: { ...version, test: {
            ...createVisitorTest('running', version.choices), id: key,
            reading: { state: 'live' as const, measures: {}, comparison: {
                testId: key, round: 1, allocationRevision: 1, state: 'running' as const, mode: 'concurrent' as const,
                enrollmentStartsAt: now - 60_000, enrollmentEndsAt: now + 60_000, evidenceEndsAt: now + 120_000,
                versions: version.choices.map(({ id }) => ({ version: id, share: 5000, needed: 400 })),
                goal: { id: 'goal', kind: 'rate' as const, unit: 'rate', direction: 'higher' as const, windowMs: 60_000, step: { event: 'purchase' } },
                furtherGoals: [], limits: [], gaps: [],
            } },
        } } };
    });
    transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: rows } });
    transport.readEnvironment.mockResolvedValue({ ok: true, value: createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, projectSourceId, telemetryPlacement: 'hosted' }),
        targetLinks: [],
    }) });
    const inFlight = new Map<AbortSignal, { testId: string; finish(): void }>();
    const queryHostedAnalytics: HostedAnalyticsQuery = ({ operation, input, signal }) => {
        if (operation !== 'versionComparison' || !signal || signal.aborted) throw new Error('Expected an active comparison read');
        const { testId, round, allocationRevision } = input as VersionComparisonInputV1;
        const result: VersionComparisonResultV1 = {
            testId, round, allocationRevision, readAt: now, case: 'collecting', keepVersion: null,
            qualifyingVersions: [], gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [],
        };
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                inFlight.delete(signal);
                reject(signal.reason);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            inFlight.set(signal, {
                testId,
                finish() {
                    signal.removeEventListener('abort', onAbort);
                    inFlight.delete(signal);
                    resolve(result);
                },
            });
        });
    };
    const heldKeys = () => [...inFlight.values()].map(({ testId }) => testId).sort();
    const settleReads = () => act(async () => {
        for (const { finish } of inFlight.values()) finish();
    });
    const wake = () => act(async () => {
        publishHomeAccountChange(lifetime.scope.serverId, undefined, { source: 'connected' });
    });
    const screen = await renderScreen(<TelemetryCaptureTransportContext.Provider value={{ queryHostedAnalytics }}>
        <DeploymentVersionsPage lifetime={lifetime} projectSourceId={projectSourceId} environmentId={environmentId}
            lens="tests" changeKey={undefined} demand={{ mounted: true, visible: true, focused: true }} open={() => {}} />
    </TelemetryCaptureTransportContext.Provider>);
    try {
        expect(heldKeys()).toEqual(rows.map(({ environment }) => environment.key).sort());
        await settleReads();
        await act(async () => { screen.changeTextByTestId('visitor-tests.search', 'experiment-19'); });
        expect(screen.findByTestId('visitor-tests.experiment-19')).toBeTruthy();
        expect(screen.findByTestId('visitor-tests.experiment-18')).toBeNull();
        // A refresh exposes current demand after previously admitted reads have settled.
        await settleReads();
        await wake();
        expect(heldKeys()).toEqual(['experiment-19']);
    } finally {
        await settleReads();
        await screen.unmount();
    }
    await wake();
    expect(heldKeys()).toEqual([]);
});
