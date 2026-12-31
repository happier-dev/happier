// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { UiHost } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import type { AppMapReadResult } from './appMapReadContract.js';
import { renderSurface } from './QaPage.js';
import { answerQaRead, fileRow, NOW, projectRow, type QaHostFixture } from './qaFixtures.testSupport.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    // jsdom lays nothing out: every tile is in view as soon as it is watched.
    vi.stubGlobal('IntersectionObserver', class {
        constructor(private readonly tell: (entries: unknown[]) => void) {}
        observe(target: Element) { this.tell([{ target, isIntersecting: true }]); }
        disconnect() {}
    });
});
afterEach(async () => {
    for (const page of mounted.splice(0)) await act(async () => { await page.dispose(); });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function press(id: string) {
    const element = byId(id);
    if (!element) throw new Error(`Missing ${id}`);
    await act(async () => element.click());
}

const page = (name: string, more: Partial<AppFeaturePageV1> = {}): AppFeaturePageV1 =>
    ({ name, title: `Feature ${name}`, way: [], tests: [], picture: { file: `${name}.png` }, ...more });
const FILTER = page('filter', { title: 'Keep a filter', worksWhen: 'only those are left.', way: ['Narrow the list', 'Press Save filter'] });
const LEDGER: QaHostFixture = {
    projects: [projectRow('ledger', '/work/ledger'), projectRow('storefront', '/work/storefront')],
    files: { '/work/ledger': [fileRow('search', 'test')], '/work/storefront': [fileRow('pay', 'test')] },
};

/** The page as the App mounts it. Only the host answers for somebody else: Home, and the computer with the checkout. */
async function open(answer: (input: { workspaceId: string; pictures?: string[] }) => AppMapReadResult) {
    const host = { fixture: LEDGER, answer };
    const reads: { workspaceId: string; pictures?: string[] }[] = [];
    const openNewSession = vi.fn(() => ({ opened: true }));
    const executeAction = (async (action: unknown, input: never, options?: Parameters<UiHost['executeAction']>[2]) => {
        if (typeof action === 'object' && (action as { localId?: string }).localId === 'app-map/read') {
            reads.push(input);
            return host.answer(input);
        }
        return answerQaRead(host.fixture, action, input, (options?.externalActionTarget as { project?: { directory?: string } } | undefined)?.project?.directory);
    }) as UiHost['executeAction'];
    let show!: (active: boolean) => void;
    await act(async () => {
        mounted.push(await createPluginUiTestkit({
            identity: { instanceId: 'qa-app-map', mountNonce: 'mount-1' }, authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => {
                const Page = () => {
                    const [active, setActive] = useState(true);
                    show = setActive;
                    return <>{renderSurface({ ...context, activity: { active }, hostApi: { ...context.hostApi, executeAction } })}</>;
                };
                return <Page />;
            },
            surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web', accountScope: { serverId: 'home', accountId: 'alice' } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: { executeAction: () => null, openNewSession } as never,
        }));
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain('search'));
    const again = async () => {
        await act(async () => show(false));
        await act(async () => show(true));
    };
    return { host, reads, openNewSession, again };
}
async function openMap() {
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === 'Your app');
    if (!tab) throw new Error('Missing Your app');
    await act(async () => tab.click());
}
const answerWith = (pages: AppFeaturePageV1[]) => ({ pictures }: { pictures?: string[] }): AppMapReadResult => ({ state: 'ready', pages, unreadable: 0,
    ...(pictures ? { pictures: pictures.map(name => ({ name, pngBase64: 'iVBORw==' })) } : {}) });

it('reads one Project once somebody looks, joins its tests, and keeps the last map while its computer is offline', async () => {
    const linked = page('find', { tests: [{ path: '.happier/workflows/search.yaml', title: 'Search' }] });
    const { host, reads, again } = await open(answerWith([linked, FILTER]));
    expect(reads).toEqual([]);
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.picture.filter')).not.toBeNull());
    expect(new Set(reads.map(read => read.workspaceId))).toEqual(new Set(['ref-ledger']));
    expect(byId('qa.map.filter')?.getAttribute('aria-label')).toBe('Keep a filter, No test linked yet');
    expect(byId('qa.map.find')?.getAttribute('aria-label')).toBe('Feature find');

    host.fixture = { ...LEDGER, projects: [projectRow('ledger', '/work/ledger', { reachable: false }), LEDGER.projects![1]!] };
    const before = reads.length;
    await again();
    await vi.waitFor(() => expect(byId('qa.map.offline')).not.toBeNull());
    expect(byId('qa.map.picture.filter')).not.toBeNull();
    expect(byId('qa.map.find')).not.toBeNull();
    expect(byId('qa.map.empty')).toBeNull();
    // One read may have started before the answer that the computer is gone.
    expect(reads.length - before).toBeLessThanOrEqual(2);
});

it('says that the files can’t be read, never that nobody has gone through the app, and reads again when asked', async () => {
    const { host } = await open(() => ({ state: 'unavailable', reason: 'unreadable' }));
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.unreadable')).not.toBeNull());
    expect(byId('qa.map.empty')).toBeNull();
    host.answer = answerWith([]);
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="button"], button')].find(button => button.textContent === 'Try again')!.click(); });
    await vi.waitFor(() => expect(byId('qa.map.empty')).not.toBeNull());
    expect(byId('qa.map.unreadable')).toBeNull();
});

it.each([2, 20])('needs one read for the pages and one for the pictures in view (%i features)', async count => {
    const names = Array.from({ length: count }, (_, index) => `f${index}`);
    const { reads } = await open(answerWith(names.map(name => page(name))));
    await openMap();
    await vi.waitFor(() => expect(byId(`qa.map.picture.f${count - 1}`)).not.toBeNull());
    expect(reads.map(({ pictures }) => pictures?.length)).toEqual([undefined, count]);
});

it('starts a Session in the feature’s Project with the words of its page', async () => {
    const { openNewSession } = await open(answerWith([FILTER]));
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());
    await press('qa.map.filter');
    await press('qa.feature.try');
    await press('qa.feature.make');
    await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledTimes(2));
    const [tried, made] = (openNewSession.mock.calls as unknown as [{ request: { prompt: string; placement: unknown } }][]).map(([call]) => call.request);
    expect(tried!.placement).toMatchObject({ kind: 'exactTarget', machineId: 'machine', directory: '/work/ledger' });
    for (const { prompt } of [tried!, made!]) {
        expect(prompt).toContain('Keep a filter');
        expect(prompt).toContain('2. Press Save filter');
    }
    expect(tried!.prompt).not.toContain('save');
    expect(made!.prompt).toContain('.happier/app/filter.md');
});
