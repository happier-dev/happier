import { describe, expect, it } from 'vitest';

import { nameOf, resultWords } from './qaWords.js';
import type { QaOverview, QaVerdictRun } from './overview.js';
import { readQaOverview, type QaHostApi } from './overview.js';
import { answerQaRead, fileRow, LEDGER_AND_STORE, member, NOW, projectRow, run, savedRow } from './qaFixtures.testSupport.js';
import { compileQaTestMatch, listQaNeedsYou, listQaTests, qaRunHref, qaTestHref, type QaFilter } from './qaTests.js';

async function overviewOf(fixture: Parameters<typeof answerQaRead>[0]): Promise<QaOverview> {
    let overview: QaOverview | undefined;
    // The reader calls this one method of the host.
    const hostApi = { executeAction: async (action: unknown, input: unknown, options?: { externalActionTarget?: { project?: { directory?: string } } }) =>
        answerQaRead(fixture, action, input, options?.externalActionTarget?.project?.directory) } as unknown as QaHostApi;
    await readQaOverview({ hostApi, serverId: 'home', active: true, signal: new AbortController().signal, onChange: next => { overview = next; } });
    if (!overview) throw new Error('Nothing was read');
    return overview;
}

const names = async (query: string, filter: QaFilter = {}) =>
    listQaTests(await overviewOf(LEDGER_AND_STORE)).filter(compileQaTestMatch(query, filter)).map(test => test.title);

describe('QA tests', () => {
    it('lists tests and suites, the ones that need you first, and no other Workflow', async () => {
        expect(await names('')).toEqual([
            'Sign in with an expired link', 'Every night', 'Approve a split on the phone', 'Checkout', 'Refund part of a payment',
            'Send an invoice to two people', 'Import last year’s invoices',
            'add-to-cart', 'before-a-release', 'export-as-csv', 'pay-with-a-saved-card', 'rename-a-saved-filter', 'undo-a-payment',
        ]);
    });

    it('finds authored titles and file names and disambiguates only within a project', async () => {
        const title = 'Undo a payment';
        const file = (name: string) => fileRow(name, 'test', { title });
        const tests = listQaTests(await overviewOf({
            projects: LEDGER_AND_STORE.projects,
            files: {
                '/work/ledger': [file('refund-card'), file('refund-cash'), fileRow('settle-invoice', 'test')],
                '/work/storefront': [file('order-refund')],
            },
        }));
        const matches = (query: string) => tests.filter(compileQaTestMatch(query, {}));
        const name = (test: (typeof tests)[number]) => nameOf((_key, fallback) => fallback, test);
        expect(matches('UNDO A PAYMENT').map(name).sort()).toEqual([
            'Undo a payment', 'Undo a payment · refund-card.yaml', 'Undo a payment · refund-cash.yaml',
        ]);
        expect(matches('refund-cash').map(name)).toEqual(['Undo a payment · refund-cash.yaml']);
        expect(matches('order-refund').map(name)).toEqual(['Undo a payment']);
        expect(matches('settle-invoice').map(name)).toEqual(['settle-invoice']);
    });

    it('shows the newest result of a repository test like that of a saved one', async () => {
        const at = new Date(NOW - 60_000).toISOString();
        const [suite, cart] = ['every-night', 'add-to-cart'].map(name => fileRow(name, name === 'every-night' ? 'suite' : 'test'));
        const tests = listQaTests(await overviewOf({
            projects: [projectRow('storefront', '/work/storefront')], branches: { '/work/storefront': 'main' }, files: { '/work/storefront': [suite!, cart!] },
            fileRuns: { '/work/storefront': { [suite!.workflow]: run('nightly', 'failed', 1) } },
            results: { nightly: { purpose: 'suite', outcome: 'failed', at, memberResults: [
                { ...member(cart!.workflow, 'failed', 2), failedStepTitle: 'Put it in the cart', failedStepInvocationId: 'step-1' }] } },
        }));
        expect(tests).toMatchObject([
            { title: 'add-to-cart', status: 'failed', failedStepTitle: 'Put it in the cart', lastRun: { runId: 'nightly', failedStepInvocationId: 'step-1' } },
            { title: 'every-night', status: 'failed', failedTests: [{ title: 'add-to-cart' }], lastRun: { runId: 'nightly', at } },
        ]);
    });

    it('finds a test by words of its name, its file or its Project', async () => {
        expect(await names('LINK expired')).toEqual(['Sign in with an expired link']);
        expect(await names('storefront')).toEqual(['add-to-cart', 'pay-with-a-saved-card']);
        expect(await names('ledger csv')).toEqual(['export-as-csv']);
        expect(await names('nothing like this')).toEqual([]);
    });

    it('filters by status, Project and kind together', async () => {
        const include = (...values: string[]) => ({ include: values, exclude: [] });
        expect(await names('', { status: include('failed') })).toEqual(['Sign in with an expired link', 'Every night']);
        expect(await names('', { purpose: include('suite') })).toEqual(['Every night', 'Checkout', 'before-a-release']);
        expect(await names('', { purpose: include('suite'), project: include('ledger') })).toEqual(['before-a-release']);
        // Nothing is known about the Runs of a file, so it is never counted as "not run".
        expect(await names('', { status: include('not_run') })).toEqual(['Import last year’s invoices']);
    });

    it('takes the newest result of a test, from its own Run or from a suite that ran it', async () => {
        const tests = new Map(listQaTests(await overviewOf(LEDGER_AND_STORE)).map(test => [test.key, test]));
        const seen = (id: string) => { const test = tests.get(`saved:${id}`); return [test?.status, test?.lastRun?.runId, test?.runBy]; };
        // Its own Run is newer than the suite's.
        expect(seen('signin')).toEqual(['failed', 'run-signin', ['Every night']]);
        // It only ran in the suite, once per row: the worst row is its result.
        expect(seen('refund')).toEqual(['flaky', 'run-nightly', ['Every night']]);
        expect(seen('phone')).toEqual(['not_set_up', 'run-nightly', ['Every night']]);
        // The suite ended before it got there.
        expect(seen('import')).toEqual(['not_run', undefined, ['Every night']]);
        expect(seen('checkout')).toEqual(['running', 'run-checkout', []]);
    });

    it('says at which step a test stopped, and which tests a suite failed through', async () => {
        const words = (_key: string, fallback: string, values: object = {}) =>
            Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), fallback);
        const said = async (results: NonNullable<Parameters<typeof answerQaRead>[0]['results']>) =>
            Object.fromEntries(listQaTests(await overviewOf({ ...LEDGER_AND_STORE, results })).map(test => [test.key, resultWords(words, test)]));
        const nightly = (...memberResults: object[]) => ({ 'run-nightly': { purpose: 'suite', outcome: 'failed', failedStepTitle: 'Pay the refund', memberResults } });

        const named = await said({
            'run-signin': { outcome: 'failed', failedStepTitle: 'Open the old link' },
            ...nightly(
                { ...member('refund', 'passed', 606, 0) }, { ...member('refund', 'failed', 604, 1), failedStepTitle: 'Pay the refund' },
                { ...member('phone', 'not_set_up', 602), failedStepTitle: 'Fill the shop' }),
        });
        expect(named).toMatchObject({
            'saved:signin': 'Didn’t pass at “Open the old link”', 'saved:refund': 'Didn’t pass at “Pay the refund”',
            'saved:phone': 'Couldn’t start, stopped at “Fill the shop”', 'saved:nightly': 'Didn’t pass: Refund part of a payment',
        });

        const untitled = await said({ 'run-signin': { outcome: 'failed' }, ...nightly(member('phone', 'not_set_up', 602)) });
        expect(untitled).toMatchObject({
            'saved:signin': 'Didn’t pass', 'saved:phone': 'Not set up', 'saved:nightly': 'Didn’t pass at “Pay the refund”',
        });
    });

    describe('what needs you', () => {
        const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
        const checkout = { locator: { testId: 'checkout' }, ambiguous: false };
        const red = (minutesAgo: number, more: object = {}) => ({ purpose: 'test', outcome: 'failed', errorCode: 'workflow_tests_failed', failedStepTitle: 'Pay', at: at(minutesAgo), ...more });
        const rows = async (fixture: Parameters<typeof answerQaRead>[0]) => {
            const { rows: list, complete } = listQaNeedsYou(await overviewOf(fixture));
            return { complete, rows: list.map(({ tests, runs, outcome, missingControl }) => ({ tests: tests.map(({ title }) => title), runIds: runs.map(({ runId }) => runId), outcome,
                ...(missingControl ? { missingControl } : {}) })) };
        };

        it('keeps a red test through a rerun, a stopped Run and being seen, until a newer Run passes', async () => {
            const fixture = { projects: [], saved: [savedRow('pay', 'Pay', 'test'), savedRow('setup', 'Set up', 'test')],
                results: { red: red(60), passed: { purpose: 'test', outcome: 'passed', at: at(5) }, unready: red(50, { outcome: 'not_set_up' }) } };
            const setup = run('unready', 'failed', 50);
            const needs = [{ tests: ['Set up'], runIds: ['unready'], outcome: 'not_set_up' }, { tests: ['Pay'], runIds: ['red'], outcome: 'failed' }];
            expect(await rows({ ...fixture, runs: { setup, pay: [run('again', 'running', 1, { finishedAt: null }), run('stopped', 'cancelled', 2), run('red', 'failed', 60)] } }))
                .toEqual({ complete: true, rows: needs });
            expect((await rows({ ...fixture, runs: { setup, pay: [run('passed', 'succeeded', 5), run('red', 'failed', 60)] } })).rows).toEqual(needs.slice(0, 1));
        });

        it('opens the newest failed Run of a problem that several tests share', async () => {
            const fixture = { projects: [], saved: [savedRow('basket', 'Basket', 'test'), savedRow('pay', 'Pay', 'test')],
                results: { older: red(60, { missingControl: checkout }), newer: red(5, { missingControl: checkout }) },
                runs: { basket: run('older', 'failed', 60), pay: run('newer', 'failed', 5) } };
            expect((await rows(fixture)).rows).toEqual([{ tests: ['Basket', 'Pay'], runIds: ['newer', 'older'], outcome: 'failed', missingControl: checkout }]);
        });

        it('counts a suite and its own red test once, and takes a test away that passed by itself since', async () => {
            const suite = { purpose: 'suite', outcome: 'failed', errorCode: 'workflow_tests_failed', at: at(60),
                memberResults: [{ ...member('pay', 'failed', 60), missingControl: checkout }, member('refund', 'passed', 60)] };
            const fixture = { projects: [], saved: [savedRow('pay', 'Pay', 'test'), savedRow('refund', 'Refund', 'test'), savedRow('nightly', 'Nightly', 'suite')],
                results: { nightly: suite, passed: { purpose: 'test', outcome: 'passed', at: at(5) } } };
            const nightly = run('nightly', 'failed', 60);
            expect((await rows({ ...fixture, runs: { nightly } })).rows)
                .toEqual([{ tests: ['Pay'], runIds: ['nightly'], outcome: 'failed', missingControl: checkout }]);
            expect((await rows({ ...fixture, runs: { nightly, pay: run('passed', 'succeeded', 5) } })).rows)
                .toEqual([]);
        });

        it('joins tests of one Project that miss the same control, and only those', async () => {
            const names = ['cart', 'coupon', 'guest', 'refund', 'search'];
            const ambiguous = { ...checkout, ambiguous: true };
            const fixture = { projects: LEDGER_AND_STORE.projects, branches: { '/work/ledger': 'main', '/work/storefront': 'main' },
                files: { '/work/storefront': names.map(name => fileRow(name, 'test')), '/work/ledger': [fileRow('ledger', 'test')] },
                fileRuns: {
                    '/work/storefront': Object.fromEntries(names.map((name, i) => [fileRow(name).workflow, run(name, 'failed', 9 - i)])),
                    '/work/ledger': { [fileRow('ledger').workflow]: run('ledger', 'failed', 4) },
                },
                results: { cart: red(9, { missingControl: checkout }), coupon: red(8, { missingControl: checkout }), guest: red(7, { missingControl: ambiguous }),
                    refund: red(6), search: red(5), ledger: red(4, { missingControl: checkout }) } };
            const { complete, rows: listed } = await rows(fixture);
            expect(complete).toBe(true);
            expect(listed.map(({ tests }) => tests).sort()).toEqual([['cart', 'coupon'], ['guest'], ['ledger'], ['refund'], ['search']]);
            expect(await rows({ ...fixture, branches: { '/work/ledger': 'main' } })).toMatchObject({ complete: false, rows: [{ tests: ['ledger'] }] });
            expect(await rows({ ...fixture, files: { ...fixture.files, '/work/storefront': new Error('off') } })).toMatchObject({ complete: false, rows: [{ tests: ['ledger'] }] });
        });
    });

    it('addresses the Workflow page and the Run page on the Home the page is open for', async () => {
        const tests = listQaTests(await overviewOf({ ...LEDGER_AND_STORE, projects: [
            projectRow('ledger', '/work/ledger', { sourceId: 'source-ledger' }),
            projectRow('storefront', '/work/storefront', { sourceId: undefined }),
        ] }));
        const hrefOf = (title: string) => {
            const open = tests.find(test => test.title === title)?.open;
            return open && qaTestHref(open, 'home');
        };
        expect(hrefOf('Every night')).toBe('/workflows/nightly?serverId=home');
        expect(Object.fromEntries(new URL(hrefOf('export-as-csv')!, 'https://happier.invalid').searchParams)).toEqual({
            serverId: 'home', projectSourceId: 'ref-ledger', workflow: fileRow('export-as-csv').workflow,
        });
        expect(Object.fromEntries(new URL(hrefOf('add-to-cart')!, 'https://happier.invalid').searchParams)).toEqual({
            serverId: 'home', projectSourceId: 'ref-storefront', workflow: fileRow('add-to-cart').workflow,
        });
    });

    it('opens a Run at its failed step, and the person’s own Automation through its own page', () => {
        const alice = { serverId: 'home', accountId: 'alice' };
        const automation = { runId: 'run 1', failedStepInvocationId: 'step 1', ownerAccountId: 'alice', origin: { kind: 'automation', automationId: 'every night' } } as QaVerdictRun;
        expect(qaRunHref({ runId: 'run 1' }, alice)).toBe('/workflows/runs/run%201?serverId=home');
        expect(qaRunHref({ runId: 'run 1' }, undefined)).toBe('/workflows/runs/run%201');
        expect(qaRunHref(automation, alice)).toBe('/workflows/runs/run%201?target=occurrence&automationId=every%20night&invocationId=step%201&serverId=home');
        // Somebody else's Automation is the plain Run, still at its failed step.
        expect(qaRunHref(automation, { serverId: 'home', accountId: 'bob' })).toBe('/workflows/runs/run%201?invocationId=step%201&serverId=home');
    });

    it('indexes failed suite tests linearly while keeping unique membership and definition order', async () => {
        const measure = (size: number) => {
            const at = new Date(NOW - 60_000).toISOString();
            let inSuitesReads = 0;
            const definitions = Array.from({ length: size }, (_, i) => {
                const isSuite = i === 0;
                const inSuites = isSuite ? []
                    : i <= 2
                        ? [
                            { suiteId: 'def-0', runId: 'run-suite', outcome: 'failed' as const, at },
                            { suiteId: 'def-0', runId: 'run-suite', outcome: 'failed' as const, at },
                            { suiteId: 'def-0', runId: 'run-suite', outcome: 'passed' as const, at },
                        ]
                        : [{ suiteId: 'def-0', runId: 'run-suite', outcome: 'passed' as const, at }];
                const entry = {
                    definitionId: `def-${i}`,
                    purpose: isSuite ? 'suite' as const : 'test' as const,
                    contentStatus: 'available' as const,
                    metadata: { title: `Item ${String(i).padStart(2, '0')}` },
                };
                Object.defineProperty(entry, 'inSuites', {
                    enumerable: true,
                    get() { inSuitesReads += 1; return inSuites; },
                });
                return entry as unknown as NonNullable<NonNullable<QaOverview['library']>['value']>['definitions'][number];
            });
            const overview: QaOverview = {
                library: { value: { definitions, needsYou: [], verdicts: { byKey: new Map(), complete: true } } },
                projects: { value: [] },
                tests: new Map(),
            };
            const listed = listQaTests(overview);
            const suite = listed.find(test => test.key === 'saved:def-0');
            return { readsPerDef: inSuitesReads / size, failedTests: suite?.failedTests };
        };

        const small = measure(3);
        const large = measure(20);
        expect(large.readsPerDef).toBe(small.readsPerDef);
        expect(large.failedTests).toEqual([
            { key: 'saved:def-1', title: 'Item 01' },
            { key: 'saved:def-2', title: 'Item 02' },
        ]);
    });

    it('reuses precomputed unfiltered tests in listQaNeedsYou without re-reading definitions', async () => {
        const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
        const checkout = { locator: { testId: 'checkout' }, ambiguous: false };
        const overview = await overviewOf({
            projects: [],
            saved: [savedRow('pay', 'Pay', 'test'), savedRow('refund', 'Refund', 'test'), savedRow('nightly', 'Nightly', 'suite')],
            runs: { nightly: run('nightly', 'failed', 60) },
            results: {
                nightly: {
                    purpose: 'suite',
                    outcome: 'failed',
                    errorCode: 'workflow_tests_failed',
                    at: at(60),
                    memberResults: [{ ...member('pay', 'failed', 60), missingControl: checkout }, member('refund', 'passed', 60)],
                },
            },
        });
        const baseline = listQaNeedsYou(overview);
        const unfilteredTests = listQaTests(overview);
        const originalDefinitions = overview.library!.value!.definitions;
        let definitionsReads = 0;
        const instrumented: QaOverview = {
            ...overview,
            library: {
                value: {
                    ...overview.library!.value!,
                    get definitions() {
                        definitionsReads += 1;
                        return originalDefinitions;
                    },
                },
            },
        };
        const reused = listQaNeedsYou(instrumented, unfilteredTests);
        expect(reused).toEqual(baseline);
        expect(definitionsReads).toBe(0);
    });
});
