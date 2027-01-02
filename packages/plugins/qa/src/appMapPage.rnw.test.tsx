// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext, UiHost } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { AppFeaturePageV1 } from '@happier-dev/plugin-sdk/resources';

import type { AppMapReadResult } from './appMapReadContract.js';
import { renderSurface } from './QaPage.js';
import { answerQaRead, fileRow, NOW, projectRow, run, type QaHostFixture } from './qaFixtures.testSupport.js';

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
    window.dispatchEvent(new Event('resize'));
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
async function open(answer: (input: { workspaceId: string; pictures?: string[] }) => AppMapReadResult | Promise<AppMapReadResult>, subPath = '', qa: QaHostFixture = LEDGER) {
    const host = { fixture: qa, answer, partialProjectList: false, refusesToOpen: false };
    const opened: string[] = [];
    const reads: { workspaceId: string; pictures?: string[] }[] = [];
    const openNewSession = vi.fn(() => ({ opened: true }));
    const executeAction = (async (action: unknown, input: never, options?: Parameters<UiHost['executeAction']>[2]) => {
        if (typeof action === 'object' && (action as { localId?: string }).localId === 'app-map/read') {
            reads.push(input);
            return host.answer(input);
        }
        if (action === 'workspace.tabs.open') {
            opened.push((input as { href: string }).href);
            if (host.refusesToOpen) throw new PluginError({ code: 'plugin_action_unavailable', message: 'Not now' });
            return {};
        }
        if (action === 'projects.list' && host.partialProjectList) {
            return { items: host.fixture.projects, truncated: false, coverage: 'partial' };
        }
        return answerQaRead(host.fixture, action, input, (options?.externalActionTarget as { project?: { directory?: string } } | undefined)?.project?.directory);
    }) as UiHost['executeAction'];
    const locations: { subPath: string; backLocation?: string }[] = [];
    let fixture!: PluginUiTestkit;
    let show!: (active: boolean) => void;
    function Page({ context }: { context: RenderContext }) {
        const [active, setActive] = useState(true);
        const [hostApi] = useState(() => ({ ...context.hostApi, executeAction }));
        show = setActive;
        return <>{renderSurface({ ...context, activity: { active }, hostApi })}</>;
    }
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'qa-app-map', mountNonce: 'mount-1' }, authorPlugin: { id: 'happier.qa', version: '0.1.0' },
            surface: context => <Page context={context} />,
            surfaceContext: createSurfaceContextFixture({
                locale: 'en-US', platform: 'web', accountScope: { serverId: 'home', accountId: 'alice' },
                mount: { kind: 'destination', destination: { pluginId: 'happier.qa', localId: 'qa' }, container: 'appPage' },
            }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
            subPath,
            handlers: {
                executeAction: () => null,
                openNewSession,
                replacePageLocation: async ({ subPath, backLocation }: { subPath: string; backLocation?: string }) => {
                    locations.push({ subPath, ...(backLocation === undefined ? {} : { backLocation }) });
                    await fixture.updatePageLocation(subPath);
                    return subPath;
                },
            } as never,
        });
        mounted.push(fixture);
    });
    if (!subPath) await vi.waitFor(() => expect(document.body.textContent).toContain('search'));
    const again = async () => {
        await act(async () => show(false));
        await act(async () => show(true));
    };
    return { host, reads, openNewSession, opened, again, fixture, locations };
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

it('shows a missing linked test as unreadable when the Project catalog is incomplete', async () => {
    const linked = page('find', { tests: [{ path: '.happier/workflows/missing.yaml', title: 'Find' }] });
    const { host, again } = await open(answerWith([linked]));
    await openMap();

    const label = () => byId('qa.map.find')?.getAttribute('aria-label');
    await vi.waitFor(() => expect(label()).toContain('Its test was moved or renamed'));
    host.partialProjectList = true;
    await again();
    await vi.waitFor(() => expect(label()).toContain('Its test can’t be read'));
});

it('keeps linked verdicts and missing-file status when the feature itself was not reached', async () => {
    const red = fileRow('search', 'test');
    const green = fileRow('filter', 'test');
    const missing = fileRow('missing', 'test');
    const linked = page('find', {
        notReached: 'Owner required',
        tests: [red, green, missing].map(({ path }) => ({ path, title: path })),
    });
    const { host, again } = await open(answerWith([linked]), '', {
        ...LEDGER, files: { '/work/ledger': [red, green] },
        branches: { '/work/ledger': 'main' },
        fileRuns: { '/work/ledger': { [red.workflow]: run('red', 'failed', 60), [green.workflow]: run('green', 'succeeded', 120) } },
        results: { red: { purpose: 'test', outcome: 'failed' }, green: { purpose: 'test', outcome: 'passed' } },
    });
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.find')?.textContent).toContain('Owner required'));
    expect(byId('qa.map.find')?.textContent).toContain('Test failed');
    await press('qa.map.find');

    const row = (path: string) => byId(`qa.feature.test.${path}`)?.textContent;
    await vi.waitFor(() => expect(byId('qa.feature.notReached')?.textContent).toContain('Owner required'));
    expect(row(red.path)).toContain('Failed today');
    expect(row(green.path)).toContain('Passed today');
    expect(row(missing.path)).toContain('It was moved or renamed');
    host.partialProjectList = true;
    await again();
    await vi.waitFor(() => expect(row(missing.path)).toContain('can’t be read in this project'));
    expect(row(red.path)).toContain('Failed today');
    expect(row(green.path)).toContain('Passed today');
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

it('names unreadable files when none of the saved map can be read', async () => {
    await open(() => ({ state: 'ready', pages: [], unreadable: 2, unreadableFiles: ['broken.md', 'gone.md'] }));
    await openMap();
    await vi.waitFor(() => {
        expect(document.body.textContent).toContain('broken.md');
        expect(document.body.textContent).toContain('gone.md');
    });
    expect(byId('qa.map.empty')).toBeNull();
});

it('names the one page that can’t be read and says that the others are shown', async () => {
    await open(() => ({ state: 'ready', pages: [FILTER], unreadable: 1, unreadableFiles: ['broken.md'] }));
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.lost')).not.toBeNull());
    expect(byId('qa.map.lost')!.textContent).toContain('broken.md couldn’t be read · The others are shown');
    expect(byId('qa.map.filter')).not.toBeNull();
});

it.each([2, 20])('needs one read for the pages and one for the pictures in view (%i features)', async count => {
    const names = Array.from({ length: count }, (_, index) => `f${index}`);
    const { reads } = await open(answerWith(names.map(name => page(name))));
    await openMap();
    await vi.waitFor(() => expect(byId(`qa.map.picture.f${count - 1}`)).not.toBeNull());
    expect(reads.map(({ pictures }) => pictures?.length)).toEqual([undefined, count]);
});

it('shows catalog text while a picture is pending and ignores that picture after switching checkouts', async () => {
    let finishLedgerPicture!: (result: AppMapReadResult) => void;
    const ledgerPicture = new Promise<AppMapReadResult>(resolve => { finishLedgerPicture = resolve; });
    const storefront = { ...FILTER, title: 'Storefront filter' };
    const { fixture, reads } = await open(input => {
        if (input.workspaceId === 'ref-storefront') return answerWith([storefront])(input);
        return input.pictures ? ledgerPicture : answerWith([FILTER])(input);
    });
    const picture = () => byId('qa.map.picture.filter')?.querySelector('img')?.getAttribute('src');

    await openMap();
    await vi.waitFor(() => expect(reads).toContainEqual(expect.objectContaining({ workspaceId: 'ref-ledger', pictures: ['filter'] })));
    expect(byId('qa.map.filter')?.textContent).toContain(FILTER.title);
    expect(picture()).toBeUndefined();

    await act(async () => { await fixture.updatePageLocation('app/storefront'); });
    await vi.waitFor(() => expect(picture()).toBe('data:image/png;base64,iVBORw=='));
    expect(byId('qa.map.filter')?.textContent).toContain(storefront.title);
    await act(async () => finishLedgerPicture({
        state: 'ready', pages: [FILTER], unreadable: 0, pictures: [{ name: 'filter', pngBase64: 'aW1hZ2U=' }],
    }));
    expect(picture()).toBe('data:image/png;base64,iVBORw==');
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
    expect(made!.prompt).toContain("Couldn't link it to Keep a filter.");
});

it('gives the map and its feature an address Home can reopen and take Back from', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    window.dispatchEvent(new Event('resize'));
    const { fixture, locations } = await open(answerWith([FILTER]));

    await openMap();
    await vi.waitFor(() => expect(locations).toEqual([{ subPath: 'app/ledger', backLocation: '' }]));
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());

    await press('qa.map.filter');
    expect(byId('qa.feature')).not.toBeNull();
    expect(locations.at(-1)).toEqual({ subPath: 'app/ledger/filter.md', backLocation: 'app/ledger' });

    await act(async () => fixture.updatePageLocation('app/ledger'));
    expect(byId('qa.feature')).toBeNull();
    expect(byId('qa.map.filter')).not.toBeNull();

    await act(async () => fixture.dispose());
    mounted.splice(mounted.indexOf(fixture), 1);
    const storefront = page('filter', { title: 'Storefront search' });
    const direct = await open(input => answerWith([input.workspaceId === 'ref-storefront' ? storefront : FILTER])(input), 'app/storefront/filter.md');
    await vi.waitFor(() => expect(byId('qa.feature')?.textContent).toContain('Storefront search'));
    expect(new Set(direct.reads.map(read => read.workspaceId))).toEqual(new Set(['ref-storefront']));
    await press('qa.feature.back');
    expect(byId('qa.feature')).toBeNull();
    expect(direct.locations.at(-1)?.subPath).toBe('app/storefront');
});

it('shows edited feature text and picture when the feature is opened again', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    window.dispatchEvent(new Event('resize'));
    const { host } = await open(answerWith([FILTER]));
    const featureImage = () => byId('qa.feature.picture')?.querySelector('img')?.getAttribute('src');
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());
    await press('qa.map.filter');
    await vi.waitFor(() => expect(featureImage()).toBe('data:image/png;base64,iVBORw=='));
    await press('qa.feature.back');

    const updated = { ...FILTER, worksWhen: 'the new filter survives reopening.' };
    host.answer = input => {
        const result = answerWith([updated])(input);
        if (result.state !== 'ready' || !result.pictures) return result;
        return { ...result, pictures: result.pictures.map(picture => ({ ...picture, pngBase64: 'aW1hZ2U=' })) };
    };
    await press('qa.map.filter');
    await vi.waitFor(() => expect(byId('qa.feature')?.textContent).toContain(updated.worksWhen));
    await vi.waitFor(() => expect(featureImage()).toBe('data:image/png;base64,aW1hZ2U='));
});

it('says that the computer did not answer when it refuses the read, and never calls the files unreadable', async () => {
    await open(() => { throw new PluginError({ code: 'plugin_action_unavailable', message: 'Not available' }); });
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.notAnswered')).not.toBeNull());
    expect(byId('qa.map.unreadable')).toBeNull();
});

it.each([['when nobody has gone through it yet', [], 'qa.map.empty.make'], ['when a map is there', [FILTER], 'qa.map.goAgain']] as const)('opens the request to go through the app in its own Project %s', async (_name, pages, button) => {
    const { openNewSession } = await open(answerWith([...pages]));
    await openMap();
    await vi.waitFor(() => expect(byId(button)).not.toBeNull());
    await press(button);
    await vi.waitFor(() => expect(openNewSession).toHaveBeenCalledOnce());
    const [[{ request }]] = openNewSession.mock.calls as unknown as [[{ request: Record<string, unknown> }]];
    expect(request).toMatchObject({ exploreApp: { workspaceId: 'ref-ledger' }, placement: { kind: 'exactTarget', serverId: 'home', machineId: 'machine', directory: '/work/ledger' } });
    expect(String(request.prompt).trim()).not.toBe('');
});

it('opens the editor on the page of a feature from Edit, left of Try it now', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    window.dispatchEvent(new Event('resize'));
    const { host, opened } = await open(answerWith([FILTER]));
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());
    await press('qa.map.filter');
    await vi.waitFor(() => expect(byId('qa.feature.edit')).not.toBeNull());
    expect(byId('qa.feature.edit')!.textContent).toBe('Edit');
    expect(byId('qa.feature.edit')!.compareDocumentPosition(byId('qa.feature.try')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await press('qa.feature.edit');
    expect(opened).toEqual(['/projects/app-map?workspaceRefId=ref-ledger&serverId=home&feature=filter']);
    expect(byId('qa.openFailed')).toBeNull();

    host.refusesToOpen = true;
    await press('qa.feature.edit');
    await vi.waitFor(() => expect(byId('qa.openFailed')).not.toBeNull());
    // It belongs to this page, not to the map behind it.
    await press('qa.feature.back');
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());
    expect(byId('qa.openFailed')).toBeNull();
});

it('offers no Edit while the computer with the project is offline', async () => {
    const { host, again } = await open(answerWith([FILTER]));
    await openMap();
    await vi.waitFor(() => expect(byId('qa.map.filter')).not.toBeNull());
    await press('qa.map.filter');
    await vi.waitFor(() => expect(byId('qa.feature.edit')).not.toBeNull());
    host.fixture = { ...LEDGER, projects: [projectRow('ledger', '/work/ledger', { reachable: false }), LEDGER.projects![1]!] };
    await again();
    await vi.waitFor(() => expect(byId('qa.feature.edit')).toBeNull());
    expect(byId('qa.feature')).not.toBeNull();
});
