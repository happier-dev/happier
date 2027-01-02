// @vitest-environment jsdom
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit, type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';

import type { AppMap } from './appMap.js';
import german from './i18n/de.json' with { type: 'json' };
import { LEDGER, LEDGER_MAP, ledgerFeature, NO_MAP, NO_TESTS } from './appMapFixtures.testSupport.js';
import { answerQaRead, fileRow, LEDGER_AND_STORE, member, NOW, projectRow, run, savedRow, type QaHostFixture } from './qaFixtures.testSupport.js';
import { readQaOverview, type QaHostApi, type QaOverview } from './overview.js';
import { QaOverviewPage, type QaAppView } from './QaOverviewPage.js';
import { listQaTests } from './qaTests.js';
import { renderSurface } from './QaPage.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ActionOptions = Parameters<UiHost['executeAction']>[2];
const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    for (const page of mounted.splice(0)) await page.dispose();
    vi.restoreAllMocks();
    window.dispatchEvent(new Event('resize'));
});

async function mount(fixture: QaHostFixture, handlers: PluginUiTestkitHostHandlers = {}, translations?: Readonly<Record<string, string>>,
    beforeRead?: (action: unknown, input: unknown) => Promise<void> | undefined) {
    const opened: string[] = [];
    // The testkit's own handler doesn't receive the folder an Action is addressed to, so the host answers here.
    const executeAction = (async (action: unknown, input: unknown, options?: ActionOptions) => {
        if (action === 'workspace.tabs.open') { opened.push((input as { href: string }).href); return { ok: true }; }
        const target = options?.externalActionTarget as { project?: { directory?: string } } | undefined;
        await beforeRead?.(action, input);
        return answerQaRead(fixture, action, input, target?.project?.directory);
    }) as UiHost['executeAction'];
    let page!: PluginUiTestkit;
    await act(async () => {
        page = await createPluginUiTestkit({
            identity: { instanceId: 'qa', mountNonce: 'mount-1' },
            authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => renderSurface({ ...context, activity: { active: true }, hostApi: { ...context.hostApi, executeAction } }),
            surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web', accountScope: { serverId: 'home', accountId: 'alice' },
                ...(translations ? { translations } : {}) }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
            handlers: { executeAction: () => null, ...handlers },
        });
    });
    mounted.push(page);
    return { page, opened };
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = () => document.body.textContent ?? '';
async function press(id: string) {
    const element = byId(id);
    if (!element) throw new Error(`Missing ${id}`);
    await act(async () => element.click());
}
async function choose(label: string) {
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(option => option.textContent?.includes(label));
    if (!row) throw new Error(`Missing choice ${label}`);
    await act(async () => row.click());
}
async function type(label: string, value: string) {
    const field = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea,input')]
        .find(candidate => candidate.getAttribute('aria-label') === label);
    if (!field) throw new Error(`Missing field ${label}`);
    await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

describe('QA overview page', () => {
    it('counts a failure once: a suite that failed through its test names the test', async () => {
        await mount(LEDGER_AND_STORE);
        await vi.waitFor(() => expect(byId('qa.test.saved:nightly')).not.toBeNull());
        expect(byId('qa.test.saved:nightly')?.textContent).toContain('Didn’t pass: Sign in with an expired link');
        expect(text()).toContain('1 didn’t pass');
        // The test passes again, so the red suite is a failure of its own until it runs again.
        for (const page of mounted.splice(0)) await page.dispose();
        await mount({ ...LEDGER_AND_STORE, needsYou: {}, runs: { ...LEDGER_AND_STORE.runs, signin: run('run-signin', 'succeeded', 5) },
            results: { ...LEDGER_AND_STORE.results, 'run-signin': { outcome: 'passed' } } });
        await vi.waitFor(() => expect(byId('qa.test.saved:signin')?.textContent).toContain('Passed'));
        expect(text()).toContain('1 didn’t pass');
    });

    it('keeps a confirmed pass visible during refresh until a newer suite verdict arrives', async () => {
        const path = '/work/ledger';
        const suite = fileRow('release', 'suite');
        const histories = { [suite.workflow]: [run('suite-first', 'succeeded', 20)] };
        const results: NonNullable<QaHostFixture['results']> & Record<string, { outcome: string; memberResults?: readonly object[] }> = {
            'payment-green': { outcome: 'passed' }, 'suite-first': { outcome: 'passed' },
        };
        const release = Promise.withResolvers<void>();
        const requested = Promise.withResolvers<void>();
        let refreshing = false;
        await mount({
            projects: [projectRow('ledger', path)], branches: { [path]: 'main' }, files: { [path]: [suite] },
            saved: [savedRow('payment', 'Payment', 'test')], runs: { payment: run('payment-green', 'succeeded', 12) },
            fileRuns: { [path]: histories }, results,
        }, {}, undefined, (action, input) => {
            if (!input || typeof input !== 'object') return;
            if (!refreshing && action === 'workflow.run.summaries' && 'sourceArtifactIds' in input) {
                throw new Error('Saved source summary unavailable');
            }
            if (refreshing && action === 'workflow.run.list' && 'repositoryWorkflows' in input && 'order' in input) {
                requested.resolve();
                return release.promise;
            }
        });
        const payment = () => byId('qa.test.saved:payment')?.textContent;
        await vi.waitFor(() => expect(payment()).toContain('Passed'));
        const retry = byId('qa.notice.results')?.querySelector<HTMLElement>('[role="button"],button');
        expect(retry).toBeDefined();
        refreshing = true;
        histories[suite.workflow].unshift(run('suite-red', 'failed', 1));
        results['suite-red'] = { outcome: 'failed', memberResults: [member('payment', 'failed', 1)] };
        try {
            await act(async () => retry!.click());
            await requested.promise;
            expect(payment()).toContain('Passed');
        } finally {
            await act(async () => release.resolve());
        }
        await vi.waitFor(() => expect(payment()).toContain('Didn’t pass'));
    });

    it('shows an empty result only once history is complete', async () => {
        const requestedHistory = Promise.withResolvers<void>();
        const releaseHistory = Promise.withResolvers<void>();
        const history = Array.from({ length: 9 }, (_, index) => run(`page-${index}`, 'succeeded', index));
        await mount({
            saved: [savedRow('other', 'Other', 'test'), savedRow('never-run', 'Never run', 'test')],
            runs: { other: history },
            results: Object.fromEntries(history.map(({ runId }) => [runId, { outcome: 'passed' }])),
        }, {}, undefined, (action, input) => {
            if (action !== 'workflow.run.list' || !(input as { cursor?: string }).cursor) return;
            requestedHistory.resolve();
            return releaseHistory.promise;
        });
        try {
            await requestedHistory.promise;
            await vi.waitFor(() => expect(byId('qa.test.saved:never-run')).not.toBeNull());
            expect(byId('qa.test.saved:never-run')?.textContent).not.toContain('No result here yet');
            expect(text()).not.toContain('Not every result was read');
        } finally {
            await act(async () => releaseHistory.resolve());
        }
        await vi.waitFor(() => expect(byId('qa.test.saved:never-run')?.textContent).toContain('No result here yet'));
    });

    it.each(['a failed continuation', 'an older Home'] as const)('reports incomplete history for %s', async refusal => {
        const history = Array.from({ length: 9 }, (_, index) => run(`page-${index}`, 'succeeded', index));
        await mount({
            saved: [savedRow('other', 'Other', 'test'), savedRow('never-run', 'Never run', 'test')],
            runs: { other: history },
            results: Object.fromEntries(history.map(({ runId }) => [runId, { outcome: 'passed' }])),
        }, {}, undefined, (action, input) => {
            if (action !== 'workflow.run.list' || !input || typeof input !== 'object') return;
            if (refusal === 'a failed continuation' && 'cursor' in input) {
                throw new Error('Membership page unavailable');
            }
            if (refusal === 'an older Home' && 'order' in input) {
                throw new PluginError({ code: 'invalid_input', failureCause: {
                    phase: 'workflow.run.list', errorClass: 'Error', errorCode: 'invalid-params', httpStatus: 400,
                } });
            }
        });
        await vi.waitFor(() => expect(text()).toContain('Not every result was read, so a test may need you.'));
        expect(text()).not.toContain('No result here yet');
    });

    it.each([false, true])('shows the Suite’s unknown branch once in the phone Test row (named failure: %s)', async namedFailure => {
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
        window.dispatchEvent(new Event('resize'));
        const path = '/work/ledger';
        const test = fileRow('pay', 'test');
        const failure = { outcome: 'failed', failedStepTitle: 'Pay' };
        await mount({
            projects: [projectRow('ledger', path)], branches: { [path]: 'main' }, files: { [path]: [test] },
            saved: [savedRow('nightly', 'Nightly', 'suite')], runs: { nightly: run('nightly-run', 'failed', 1) },
            fileRuns: namedFailure ? { [path]: { [test.workflow]: run('main-run', 'failed', 0) } } : {},
            results: {
                'main-run': failure,
                'nightly-run': { outcome: 'failed', workspaceRefId: 'ref-ledger',
                    memberResults: [member(test.workflow, 'failed', 1)] },
            },
        });
        const row = () => document.querySelector('[data-testid^="qa.test.repo:"]')?.textContent ?? '';
        if (namedFailure) await vi.waitFor(() => expect(row()).toContain('Didn’t pass at “Pay”'));
        await vi.waitFor(() => expect(row().match(/in Nightly · Branch unknown/g)).toHaveLength(1));
    });

    it('groups every test by Project and opens its Workflow or its Run', async () => {
        const { opened } = await mount(LEDGER_AND_STORE);
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
        const order = ['ledger', 'export-as-csv', 'storefront', 'add-to-cart', 'Your Workflows', 'Every night'].map(value => text().lastIndexOf(value));
        expect(order).toEqual([...order].sort((left, right) => left - right));
        await press('qa.test.saved:nightly');
        await press('qa.test.project:ledger:repo:.happier/workflows/export-as-csv.yaml');
        await press('qa.waiting.saved:signin');
        expect(opened).toEqual([
            '/workflows/nightly?serverId=home',
            `/workflows/new?serverId=home&projectSourceId=ref-ledger&workflow=${encodeURIComponent('repo:.happier/workflows/export-as-csv.yaml')}`,
            '/workflows/runs/run-earlier?serverId=home',
        ]);
    });

    describe('what needs you', () => {
        const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
        const red = (minutesAgo: number, more: object = {}) => ({ purpose: 'test', outcome: 'failed', failedStepTitle: 'Pay', at: at(minutesAgo), ...more });
        const saveFilter = { missingControl: { locator: { kind: 'role', role: 'button', name: 'Save filter' }, ambiguous: false } };
        const row = (id: string) => byId(`qa.needsYou.${id}`)?.textContent ?? '';

        it('puts what waits for the person first, then each red test at its failed step, with one row for one missing control', async () => {
            const { opened } = await mount({
                saved: ['rename', 'filter', 'pay', 'setup', 'ask'].map(id => savedRow(id, `Test ${id}`, 'test')),
                runs: { rename: run('r1', 'failed', 9), filter: run('r2', 'failed', 8), pay: run('r3', 'failed', 7), setup: run('r4', 'failed', 6),
                    ask: run('r5', 'running', 1, { finishedAt: null, invocationAttentionRequired: true }) },
                needsYou: { ask: { runId: 'r5', count: 1 } },
                results: { r1: red(9, saveFilter), r2: red(8, saveFilter), r3: red(7, { failedStepInvocationId: 'step-3' }), r4: red(6, { outcome: 'not_set_up', failedStepTitle: undefined }) },
            });
            await vi.waitFor(() => expect(row('saved:pay')).toContain('Didn’t pass at “Pay”'));
            const section = byId('qa.needsYou')!.textContent!;
            expect(section).toContain('“Save filter” wasn’t found');
            expect(section).toContain('2 tests stopped here');
            expect(section.match(/“Save filter” wasn’t found/g)).toHaveLength(1);
            expect(row('saved:setup')).toContain('Couldn’t start');
            expect(section.indexOf('Test ask')).toBeLessThan(section.indexOf('Save filter'));
            await press('qa.needsYou.saved:pay');
            expect(opened).toEqual(['/workflows/runs/r3?invocationId=step-3&serverId=home']);
        });

        it('opens the newest failed Run as a grouped problem gains another test, and keeps the first result reachable', async () => {
            const older = run('older', 'failed', 10);
            const newer = run('newer', 'failed', 20, { finishedAt: at(1) });
            const skipped = Array.from({ length: 7 }, (_, index) => run(`skipped-${index}`, 'succeeded', index + 2));
            const releaseNextPage = Promise.withResolvers<void>();
            const { opened } = await mount({
                saved: ['rename', 'filter', 'other'].map(id => savedRow(id, `Test ${id}`, 'test')),
                // The stopped card has no verdict, so the first failure for rename arrives on the next page.
                runs: { rename: [run('stopped-rename', 'cancelled', 0), older], filter: newer, other: skipped },
                results: { older: red(10, saveFilter), newer: red(1, saveFilter),
                    ...Object.fromEntries(skipped.map(run => [run.runId, { outcome: 'skipped' }])) },
            }, {}, undefined, (action, input) => action === 'workflow.run.list' && (input as { cursor?: string }).cursor
                ? releaseNextPage.promise : undefined);
            const groupedResult = () => document.querySelector<HTMLElement>('[data-testid^="qa.needsYou."][data-testid*="Save filter"]');
            try {
                await vi.waitFor(() => expect(groupedResult()?.textContent).toContain('Test filter'));
                const group = groupedResult()!;
                await act(async () => group.click());
                expect(opened).toEqual(['/workflows/runs/newer?serverId=home']);
            } finally {
                await act(async () => releaseNextPage.resolve());
            }
            await vi.waitFor(() => expect(groupedResult()?.textContent).toContain('2 tests stopped here'));
            expect(document.querySelectorAll('[data-testid^="qa.needsYou."][data-testid*="Save filter"]')).toHaveLength(1);
            await act(async () => groupedResult()!.click());

            const firstTest = byId('qa.test.saved:rename')!;
            await act(async () => firstTest.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
            await choose('Open last result');
            expect(opened).toEqual([
                '/workflows/runs/newer?serverId=home',
                '/workflows/runs/newer?serverId=home',
                '/workflows/runs/older?serverId=home',
            ]);
        });

        it('says quietly that a red test may be missing, and shows no count then', async () => {
            const fixture = { ...LEDGER_AND_STORE, needsYou: {}, branches: { '/work/ledger': 'main', '/work/storefront': 'main' },
                results: { ...LEDGER_AND_STORE.results, 'run-signin': red(12) } };
            await mount(fixture);
            await vi.waitFor(() => expect(row('saved:signin')).toContain('Didn’t pass at “Pay”'));
            await vi.waitFor(() => expect(byId('qa.needsYou')?.textContent).toContain('Needs you2'));
            expect(byId('qa.needsYou.more')).toBeNull();
            for (const page of mounted.splice(0)) await page.dispose();
            await mount({ ...fixture, branches: {} });
            await vi.waitFor(() => expect(byId('qa.needsYou.more')?.textContent).toContain('More tests may need you'));
            expect(byId('qa.needsYou')?.textContent).not.toContain('Needs you2');
        });
    });

    it('says what is missing when one Project is out of reach, reads it again, and keeps the rest', async () => {
        const files: Record<string, readonly object[] | Error> = { ...LEDGER_AND_STORE.files, '/work/storefront': new Error('target_unavailable') };
        await mount({ ...LEDGER_AND_STORE, files });
        await vi.waitFor(() => expect(byId('qa.notice.storefront')?.textContent).toContain('storefront'));
        // The project list says its computer answers, so the page doesn't guess that it is offline.
        expect(byId('qa.notice.storefront')?.textContent).not.toContain('offline');
        expect(text()).toContain('export-as-csv');
        expect(text()).not.toContain('add-to-cart');
        files['/work/storefront'] = LEDGER_AND_STORE.files['/work/storefront'];
        await act(async () => [...byId('qa.notice.storefront')!.querySelectorAll<HTMLElement>('[role="button"]')].at(-1)!.click());
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
        expect(byId('qa.notice.storefront')).toBeNull();
    });

    it('says why the tests of a Project couldn’t be read, and offers to try again only where that can help', async () => {
        const refused = (code: string, reason: string) => Object.assign(new Error(reason), { code });
        await mount({ ...LEDGER_AND_STORE, files: {
            '/work/ledger': refused('permission_denied', 'You can’t use this computer.'), '/work/storefront': refused('machine_unreachable', 'This computer doesn’t answer.') } });
        await vi.waitFor(() => expect(byId('qa.notice.storefront')?.textContent).toContain('This computer doesn’t answer.'));
        expect(byId('qa.notice.storefront')?.textContent).toContain('The tests in storefront couldn’t be read.');
        expect(byId('qa.notice.storefront')?.textContent).toContain('Try again');
        expect(byId('qa.notice.ledger')?.textContent).toContain('You can’t use this computer.');
        expect(byId('qa.notice.ledger')?.textContent).not.toContain('Try again');
    });

    it('offers the way back when nothing matches', async () => {
        await mount(LEDGER_AND_STORE);
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
        await type('Search tests', 'nothing like this');
        await vi.waitFor(() => expect(byId('qa.noMatch')).not.toBeNull());
        await press('qa.noMatch.clear');
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
    });

    it('asks what should always work the first time, and hands the sentence to a new Session', async () => {
        const openNewSession = vi.fn(() => ({ opened: true }));
        await mount({}, { openNewSession } as never);
        await vi.waitFor(() => expect(byId('qa.try')).not.toBeNull());
        expect(byId('qa.search')).toBeNull();
        await type('What should always work?', 'Renaming a filter keeps its results');
        await press('qa.try.start');
        await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledTimes(1));
        expect(JSON.stringify(openNewSession.mock.calls[0])).toContain('Renaming a filter keeps its results');
    });

    it('starts the new Session in the chosen Project', async () => {
        const openNewSession = vi.fn(() => ({ opened: true }));
        await mount(LEDGER_AND_STORE, { openNewSession } as never);
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
        await press('qa.new');
        await choose('New test');
        await type('What should always work?', 'Paying twice is refused');
        await press('qa.try.project');
        const storefront = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('storefront'));
        await act(async () => storefront!.click());
        await press('qa.try.start');
        await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledTimes(1));
        expect((openNewSession.mock.calls as unknown[][])[0]![0]).toMatchObject({ request: {
            placement: { kind: 'exactTarget', serverId: 'home', machineId: 'machine', directory: '/work/storefront' },
        } });
    });

    it.each([['phone', 390, 'qa.new'], ['wide window', 1440, 'qa.newSuite']] as const)('writes a new suite in the place the person chooses (%s)', async (_name, width, trigger) => {
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
        window.dispatchEvent(new Event('resize'));
        const { opened } = await mount(LEDGER_AND_STORE);
        await vi.waitFor(() => expect(text()).toContain('add-to-cart'));
        for (const place of ['storefront', 'Your Workflows']) {
            await press(trigger);
            await choose(place);
        }
        expect(opened).toEqual([
            '/workflows/new?purpose=suite&serverId=home&projectSourceId=ref-storefront',
            '/workflows/new?purpose=suite&serverId=home',
        ]);
    });

    it('speaks the language of the App', async () => {
        await mount(LEDGER_AND_STORE, {}, german);
        await vi.waitFor(() => expect(text()).toContain('Nicht bestanden'));
        expect(text()).not.toMatch(/Didn’t pass|New test|By project/u);
    });

    it('keeps unfiltered Needs you rows while filtered and computes tests once per overview', async () => {
        const fixture = {
            ...LEDGER_AND_STORE,
            needsYou: {},
            branches: { '/work/ledger': 'main', '/work/storefront': 'main' },
            results: {
                ...LEDGER_AND_STORE.results,
                'run-signin': { purpose: 'test', outcome: 'failed', failedStepTitle: 'Pay', at: new Date(NOW - 12 * 60_000).toISOString() },
            },
        };
        await mount(fixture);
        await vi.waitFor(() => expect(byId('qa.needsYou.saved:signin')).not.toBeNull());
        await type('Search tests', 'add-to-cart');
        await vi.waitFor(() => expect(byId('qa.test.saved:signin')).toBeNull());
        // Filtering the list must not filter or suppress the unfiltered Needs you section.
        expect(byId('qa.needsYou.saved:signin')?.textContent).toContain('Didn’t pass at “Pay”');

        // Mounting QaOverviewPage with one settled overview must compute listQaTests once, not twice.
        let overview!: QaOverview;
        const hostApi = { executeAction: async (action: unknown, input: unknown, options?: ActionOptions) => {
            const target = options?.externalActionTarget as { project?: { directory?: string } } | undefined;
            return answerQaRead(fixture, action, input, target?.project?.directory);
        } } as unknown as QaHostApi;
        await readQaOverview({ hostApi, serverId: 'home', active: true, signal: new AbortController().signal, onChange: next => { overview = next; } });
        const originalDefinitions = overview.library!.value!.definitions;
        const countReads = () => {
            let reads = 0;
            const instrumented: QaOverview = {
                ...overview,
                library: { value: { ...overview.library!.value!, get definitions() { reads += 1; return originalDefinitions; } } },
            };
            return { instrumented, getReads: () => reads };
        };
        const singlePass = countReads();
        listQaTests(singlePass.instrumented);
        const pagePass = countReads();
        const DirectSurface = defineUiSurface(() => (
            <QaOverviewPage
                overview={pagePass.instrumented}
                openFailed={false}
                onRetry={() => {}}
                onOpenTest={() => {}}
                onOpenRun={() => {}}
                onNewSuite={() => {}}
                onTry={async () => {}}
            />
        ));
        let directPage!: PluginUiTestkit;
        await act(async () => {
            directPage = await createPluginUiTestkit({
                identity: { instanceId: 'qa-direct', mountNonce: 'mount-2' },
                authorPlugin: { id: 'happier.qa', version: '0.1.0' },
                surface: context => DirectSurface({ ...context, activity: { active: true } }),
                surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web', accountScope: { serverId: 'home', accountId: 'alice' } }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
                handlers: { executeAction: () => null },
            });
        });
        mounted.push(directPage);
        expect(pagePass.getReads()).toBe(singlePass.getReads());
    });
});

describe('Your app', () => {
    type Given = Partial<Omit<QaAppView, 'mapOf'>> & Readonly<{ overview?: QaOverview; map?: AppMap | undefined }>;

    /** The page with a map beside its tests; it answers the switch and the Project like the page that owns the map. */
    async function mountApp({ overview = NO_TESTS, ...rest }: Given = {}) {
        const { map, ...given } = { map: LEDGER_MAP, ...rest };
        const mapOf = map === undefined ? undefined : () => map;
        vi.spyOn(Date, 'now').mockReturnValue(NOW);
        const opened: unknown[] = [];
        const App = () => {
            const [view, setView] = useState(given.view ?? 'app');
            const [featureName, setFeatureName] = useState<string | undefined>(given.featureName);
            return <QaOverviewPage overview={overview} openFailed={false} onOpenTest={open => opened.push(open)} onOpenRun={run => opened.push(run)}
                onNewSuite={() => {}} onRetry={() => {}} onTry={async () => {}}
                app={{ projects: [LEDGER], project: LEDGER, onProjectChange: () => {}, mapOf, read: 'ready', pictures: new Map([['signin', 'data:image/png;base64,AA==']]),
                    onRetry: () => opened.push('retry'), ...given, view, onViewChange: setView, featureName, onFeatureChange: name => setFeatureName(name ?? undefined) }} />;
        };
        const Surface = defineUiSurface(App);
        let page!: PluginUiTestkit;
        await act(async () => {
            page = await createPluginUiTestkit({
                identity: { instanceId: 'qa-app', mountNonce: 'mount-3' }, authorPlugin: { id: 'happier.qa', version: '0.1.0' },
                surface: context => Surface({ ...context, activity: { active: true } }),
                surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web', accountScope: { serverId: 'home', accountId: 'alice' } }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: { executeAction: () => null },
            });
        });
        mounted.push(page);
        return { opened };
    }
    const shown = () => [...document.querySelectorAll('[data-testid="qa.map"] [data-testid^="qa.map."][aria-label]:not([data-testid*=":"])')].map(tile => tile.getAttribute('aria-label')).filter(label => label !== 'Try again');

    it('says in one sentence what is missing and puts what needs somebody first, with one line at most', async () => {
        await mountApp();
        expect(byId('qa.map.sentence')?.textContent).toBe('Three features have no test linked yet, one had a test that failed yesterday, and the test of one was moved or renamed.');
        expect(shown()).toEqual([
            'Invite somebody, No test linked yet', 'Sign in', 'Bring in payments from a file',
            'Keep a filter, Test failed yesterday', 'Split a payment, Its test was moved or renamed', 'Find a payment',
            'Set a budget, No test linked yet', 'Take a month as a file',
            'Change your plan, No test linked yet, only the owner sees it, and the account signed in was ledger-dev.',
        ]);
        expect(byId('qa.map.picture.signin')).not.toBeNull();
        expect(byId('qa.map.budget')?.textContent).toContain('The category says how much is left of the new amount.');
        expect(byId('qa.map.changed')?.textContent).toBe('Last changed by Mika Tanaka yesterday.');
    });

    it('leaves only the features a part of the sentence is about, and shows all again', async () => {
        await mountApp();
        await press('qa.map.only.moved');
        expect(shown()).toEqual(['Split a payment, Its test was moved or renamed']);
        expect(byId('qa.map.only.moved')?.getAttribute('aria-pressed')).toBe('true');
        await press('qa.map.only.moved');
        await type('Search your app', 'refund');
        expect(byId('qa.map.noMatch')?.textContent).toContain('Nothing in your app is called “refund”.');
        await press('qa.map.showAll');
        expect(shown()).toHaveLength(9);
    });

    it('opens a feature with its tests, what failed first, and comes back to its picture', async () => {
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
        window.dispatchEvent(new Event('resize'));
        const { opened } = await mountApp();
        await press('qa.map.filter');
        expect(document.activeElement).toBe(byId('qa.feature.back'));
        expect(text()).toContain('You know it works when only the payments you asked for are left, also after a reload.');
        expect(text()).toContain('Picture from December 28, 2025');
        expect([...byId('qa.feature.way')!.querySelectorAll('[role="listitem"]')].map(step => step.textContent)).toEqual([
            '1Narrow the list, for example to Dining over $40', '2Press Save filter and give it a name', '3Choose it in the side column']);
        const tests = byId('qa.feature.tests')!.textContent!;
        expect(tests.indexOf('Renaming keeps')).toBeLessThan(tests.indexOf('Search narrows'));
        expect(tests).toContain('Didn’t pass at “Press Enter”');
        expect(tests).toContain('Failed yesterday');
        await press('qa.feature.test..happier/workflows/rename.yaml');
        await press('qa.feature.failure');
        expect(opened).toEqual([{ kind: 'repository', workflow: 'repo:.happier/workflows/rename.yaml', workspaceId: 'ref-ledger' }, expect.objectContaining({ runId: 'run-rename' })]);
        await press('qa.feature.back');
        expect(document.activeElement).toBe(byId('qa.map.filter'));
    });

    it('leaves the way back to the bar of the App on a phone', async () => {
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
        window.dispatchEvent(new Event('resize'));
        await mountApp();
        await press('qa.map.filter');
        expect(byId('qa.feature')).not.toBeNull();
        expect(byId('qa.feature.back')).toBeNull();
    });

    it('offers a test only where there is none, and no control nobody answers', async () => {
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
        window.dispatchEvent(new Event('resize'));
        const made: string[] = [];
        await mountApp({ onMakeTest: ({ page }) => made.push(page.name), onTryNow: ({ page }) => made.push(`try ${page.name}`) });
        await press('qa.map.invite');
        await press('qa.feature.make');
        await press('qa.feature.try');
        expect(made).toEqual(['invite', 'try invite']);
        await press('qa.feature.back');
        await press('qa.map.plan');
        expect(byId('qa.feature.make')).toBeNull();
        expect(byId('qa.feature.notReached')?.textContent).toBe('Not reached. Only the owner sees it, and the account signed in was ledger-dev.');
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp();
        await press('qa.map.invite');
        expect(byId('qa.feature.make')).toBeNull();
        expect(byId('qa.feature.try')).toBeNull();
    });

    it('goes between the two views with the keyboard and keeps the focus on the switch', async () => {
        await mountApp({ view: 'tests' });
        const tab = () => document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
        await act(async () => tab().focus());
        await act(async () => { tab().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        await vi.waitFor(() => expect(byId('qa.map')).not.toBeNull());
        expect(document.activeElement).toBe(tab());
        expect(tab().textContent).toBe('Your app');
    });

    it('keeps the way in without a test, and offers no button nobody answers', async () => {
        const asked: string[] = [];
        await mountApp({ view: 'tests', map: NO_MAP, onMakeMap: () => asked.push('make') });
        expect(byId('qa.try')).not.toBeNull();
        await press('qa.map.make');
        expect(asked).toEqual(['make']);
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp({ view: 'tests', map: NO_MAP });
        expect(byId('qa.map.make')).toBeNull();
        expect([...document.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Tests', 'Your app']);
    });

    it('says why there is no map, and keeps the one that was there while the computer is offline', async () => {
        const { opened } = await mountApp({ map: undefined, read: 'unreadable' });
        expect(byId('qa.map.unreadable')?.textContent).toContain('The files of ledger couldn’t be read');
        expect(shown()).toEqual([]);
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp({ read: 'offline' });
        expect(byId('qa.map.offline')).not.toBeNull();
        expect(shown()).toHaveLength(9);
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp({ map: undefined, read: 'loading' });
        expect(byId('qa.map.loading')).not.toBeNull();
        expect(opened).toEqual([]);
    });

    it('keeps the App Map from saying all tests passed when the available results are incomplete', async () => {
        const map = { groups: [{ features: [ledgerFeature('a', 'A', 'passed')] }], notReached: [], unreadable: 0 };
        await mountApp({ map, overview: { ...NO_TESTS, repositoryVerdicts: new Map([['ledger', { byKey: new Map(), complete: false }]]) } });
        expect(byId('qa.map.sentence')?.textContent).toContain('Not every result was read, so a test may need you.');
        expect(byId('qa.map.sentence')?.textContent).not.toContain('all of them passed');
        expect(shown()).toEqual(['A']);
    });

    it('speaks only about the shown Project’s results, and only once reading is over', async () => {
        const map = { groups: [{ features: [ledgerFeature('a', 'A', 'passed')] }], notReached: [], unreadable: 0 };
        await mountApp({ map, overview: { ...NO_TESTS,
            projects: { value: [LEDGER, { ...LEDGER, key: 'store', label: 'store', workspaceId: 'ref-store', offline: true }] } } });
        expect(byId('qa.map.sentence')?.textContent).toContain('all of them passed');
        expect(byId('qa.map.sentence')?.textContent).not.toContain('Not every result was read');
        for (const page of mounted.splice(0)) await page.dispose();

        await mountApp({ map, overview: { ...NO_TESTS, reading: true, repositoryVerdicts: new Map() } });
        expect(byId('qa.map.sentence')?.textContent).not.toContain('Not every result was read');
        expect(byId('qa.map.sentence')?.textContent).not.toContain('all of them passed');
    });

    it('says it once when no feature has a test, and that all passed only when all did', async () => {
        const only = (...features: ReturnType<typeof ledgerFeature>[]) => ({ groups: [{ features }], notReached: [], unreadable: 0 });
        await mountApp({ map: only(ledgerFeature('a', 'A', 'no_test'), ledgerFeature('b', 'B', 'no_test')) });
        expect(byId('qa.map.sentence')?.textContent).toBe('No feature has a test linked yet.');
        expect(shown()).toEqual(['A', 'B']);
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp({ map: only(ledgerFeature('a', 'A', 'passed'), ledgerFeature('b', 'B', 'passed')) });
        expect(byId('qa.map.sentence')?.textContent).toBe('Every feature has a test, and all of them passed yesterday.');
        for (const page of mounted.splice(0)) await page.dispose();
        await mountApp({ map: only(ledgerFeature('a', 'A', 'passed'), ledgerFeature('b', 'B', 'not_run')) });
        expect(byId('qa.map.sentence')?.textContent).toBe('The test of one feature hasn’t run yet.');
    });
});
