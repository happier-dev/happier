// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit, type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import german from './i18n/de.json' with { type: 'json' };
import { answerQaRead, LEDGER_AND_STORE, run, type QaHostFixture } from './qaFixtures.testSupport.js';
import { renderSurface } from './QaPage.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ActionOptions = Parameters<UiHost['executeAction']>[2];
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const page of mounted.splice(0)) await page.dispose(); });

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
        await press('qa.needsYou.saved:signin');
        expect(opened).toEqual([
            '/workflows/nightly?serverId=home',
            `/workflows/new?serverId=home&projectSourceId=ref-ledger&workflow=${encodeURIComponent('repo:.happier/workflows/export-as-csv.yaml')}`,
            '/workflows/runs/run-signin?serverId=home',
        ]);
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

    it('speaks the language of the App', async () => {
        await mount(LEDGER_AND_STORE, {}, german);
        await vi.waitFor(() => expect(text()).toContain('Nicht bestanden'));
        expect(text()).not.toMatch(/Didn’t pass|New test|By project/u);
    });
});
