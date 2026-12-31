// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit, type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';

import german from './i18n/de.json' with { type: 'json' };
import { answerQaRead, LEDGER_AND_STORE, NOW, run, savedRow, type QaHostFixture } from './qaFixtures.testSupport.js';
import { readQaOverview, type QaHostApi, type QaOverview } from './overview.js';
import { QaOverviewPage } from './QaOverviewPage.js';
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

async function mount(fixture: QaHostFixture, handlers: PluginUiTestkitHostHandlers = {}, translations?: Readonly<Record<string, string>>) {
    const opened: string[] = [];
    // The testkit's own handler doesn't receive the folder an Action is addressed to, so the host answers here.
    const executeAction = (async (action: unknown, input: unknown, options?: ActionOptions) => {
        if (action === 'workspace.tabs.open') { opened.push((input as { href: string }).href); return { ok: true }; }
        const target = options?.externalActionTarget as { project?: { directory?: string } } | undefined;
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
        await vi.waitFor(() => expect(text()).toContain('1 didn’t pass'));
        expect(byId('qa.test.saved:signin')?.textContent).toContain('Passed');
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
