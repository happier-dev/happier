import { describe, expect, it } from 'vitest';

import { nameOf, resultWords } from './qaWords.js';
import type { QaOverview } from './overview.js';
import { readQaOverview, type QaHostApi } from './overview.js';
import { answerQaRead, fileRow, LEDGER_AND_STORE, member, projectRow } from './qaFixtures.testSupport.js';
import { compileQaTestMatch, listQaTests, qaRunHref, qaTestHref, type QaFilter } from './qaTests.js';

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

    it('asks for the person once when a suite failed only through a test that asks itself', async () => {
        const needing = async (needsYou: NonNullable<Parameters<typeof answerQaRead>[0]['needsYou']>) =>
            listQaTests(await overviewOf({ ...LEDGER_AND_STORE, needsYou })).filter(test => test.needsYou).map(test => test.title);
        const nightly = { runId: 'run-nightly', count: 1 };
        expect(await needing({ ...LEDGER_AND_STORE.needsYou, nightly })).toEqual(['Sign in with an expired link']);
        expect(await needing({ nightly })).toEqual(['Every night']);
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
        expect(qaRunHref('run 1', 'home')).toBe('/workflows/runs/run%201?serverId=home');
    });
});
