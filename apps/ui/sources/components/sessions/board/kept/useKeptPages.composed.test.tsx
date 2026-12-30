import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    buildWidgetSurfaceArtifactHeaderV1,
    buildWidgetSurfaceArtifactIdV1,
    WidgetAreaLayoutV1Schema,
    WidgetInstanceV1Schema,
    WIDGET_SURFACE_ARTIFACT_KIND_V1,
    type KeptPageArrangementV1,
    type WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { ArtifactReadBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import {
    createDeferred, createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture,
    invokeTestInstanceHandler, pressTestInstanceAsync, renderScreen, standardCleanup,
} from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    createSessionSystemRecordHttpFixture,
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

// The native list draws nothing in this renderer; the shared stand-in draws every row it is given.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    (await import('@/dev/testkit/mocks/virtualizedList')).createCapturingFlatListMock().module));
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
const navigation = vi.hoisted(() => ({ push: vi.fn(), pushRetainingCurrent: vi.fn(), params: {} as Record<string, string> }));
vi.mock('@/components/appShell/workspace/destinationRoute', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>(),
    useRouter: () => navigation,
    useLocalSearchParams: () => navigation.params,
}));

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { publishHomeAccountChange, publishSessionRecordHistorySocketUpdate } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useKeptPages } = await import('./useKeptPages');
const { useKeepPage } = await import('./useKeepPage');
const { useKeepPageMenu } = await import('./useKeepPageMenu');
const { KeptPagesGroup } = await import('./KeptPagesGroup');
const { AllResultsScreen } = await import('@/components/results/AllResultsScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { formatShortRelativeTime } = await import('@/utils/time/formatShortRelativeTime');
const { usePageParts } = await import('./usePageParts');
const { ArrangePagePanel } = await import('../ArrangePagePanel');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { SessionSurfaceItemV1Schema, createSessionSurfaceNoteDocumentV1 } = await import('@happier-dev/protocol/sessions/board');
const { t } = await import('@/text');

const homeUrl = 'https://kept-pages.test';
const accountId = 'kept-pages-account';
const sessionId = 'shared-session';
const belongs = (id: string) => id === sessionId;
const itemId = 'transcript-page';
const otherItemId = 'second-transcript-page';
const sessionPrefix = `/v2/sessions/${sessionId}`;
const pageTitle = 'Shared page title';
const pageContent = 'Shared page contents';
type RestoreOptions = Parameters<typeof restoreServerAccountForTest>[0];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverId: string;
const sessionWrites: string[] = [];

const reader = {
    ...createSessionAccessFixture('view'),
    sources: [{ kind: 'direct' as const, shareId: 'direct-session-share' }],
};
const readerSession = createPlainSessionByIdResponseFixture(createSessionFixture({
    id: sessionId, accessLevel: 'view', access: reader,
}));
const recordFixture = (id: string) => ({
    id: `row-${id}`,
    address: { owner: 'host' as const, namespace: 'surface', kind: 'item.v1', localId: id },
    revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
    content: { t: 'plain' as const, v: {
        v: 1,
        title: pageTitle,
        destination: 'transcript',
        source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: pageContent } } },
        frame: 'card',
        height: { mode: 'auto', fallback: 'regular' },
    } },
    createdAt: '2026-09-05T00:00:00.000Z',
    updatedAt: '2026-09-05T00:00:00.000Z',
});
const emptyBoard = {
    ...recordFixture('layout'),
    address: { owner: 'host' as const, namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
    content: { t: 'plain' as const, v: { v: 1, tabs: [{ id: 'overview', title: 'Overview', items: [] }] } },
};

function readerRequest(readPage?: () => Response | undefined | Promise<Response | undefined>) {
    const { request } = createSessionSystemRecordHttpFixture({
        sessionId, records: [emptyBoard, recordFixture(itemId), recordFixture(otherItemId)], accountRequest: homes.request,
    });
    const route: NonNullable<RestoreOptions['request']> = async (url, init) => {
        const { pathname: path, searchParams } = new URL(String(url));
        const method = (init?.method ?? 'GET').toUpperCase();
        if (path.startsWith(sessionPrefix) && method !== 'GET') {
            sessionWrites.push(`${method} ${path}`);
            return Response.json({ error: 'forbidden' }, { status: 403 });
        }
        if (path === `${sessionPrefix}/system-records/record` && searchParams.get('localId') === itemId) {
            const response = await readPage?.();
            if (response) return response;
        }
        // A current recipient projection supplies the Session's actual access and
        // does not exercise owner-only maintenance of historical Session metadata.
        return path === sessionPrefix ? Response.json(readerSession) : request(url, init);
    };
    return createSessionReadBatchFetchBoundary(route);
}

function keptSurface(home = serverId, account = accountId): WidgetSurfaceRefV1 {
    return { serverId: home, accountId: account, owner: { kind: 'corePage', pageId: 'overview', area: 'kept' } };
}

function keptArtifactId(home = serverId, account = accountId) {
    return buildWidgetSurfaceArtifactIdV1(keptSurface(home, account));
}

function seedBlankLayout(home = serverId, account = accountId) {
    const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface: keptSurface(home, account), name: 'Kept pages', items: [] });
    homes.artifacts(home).replaceStoredRow(createPlainArtifactHttpFixture({
        id: keptArtifactId(home, account), isDecrypted: true, ownerAccountId: account,
        rawHeader: buildWidgetSurfaceArtifactHeaderV1(layout), header: { title: layout.name },
        title: layout.name, body: JSON.stringify(layout),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, account));
}

function storedLayout() {
    return WidgetAreaLayoutV1Schema.parse(JSON.parse(homes.artifacts(serverId).readPlainBody(keptArtifactId())!));
}

function keptReads(home = serverId, account = accountId) {
    const artifactId = keptArtifactId(home, account);
    return homes.requests.filter(({ serverId: homeId, method, path, input }) => {
        if (homeId !== home) return false;
        if (method === 'GET') return path === `/v1/artifacts/${artifactId}`;
        if (method !== 'POST' || path !== '/v1/artifacts/read') return false;
        const batch = ArtifactReadBatchInputV1Schema.safeParse(input);
        return batch.success && batch.data.artifactIds.includes(artifactId);
    });
}

async function restore(overrides: Partial<RestoreOptions> = {}) {
    connection = await restoreServerAccountForTest({
        serverUrl: homeUrl, accountId, request: readerRequest(), ...overrides,
    });
}

async function reopen(overrides: Partial<RestoreOptions> = {}) {
    await connection?.dispose();
    await restore(overrides);
}

beforeEach(async () => {
    sessionWrites.length = 0;
    await homes.reset();
    serverId = await homes.addHome({ name: 'Kept pages Home', serverUrl: homeUrl, accountId });
    await restore();
    await homes.setActionPolicy(serverId, ['widgets.item.add', 'widgets.item.remove', 'widgets.item.inputs.set'], 'ui', 'allowed');
    seedBlankLayout();
});

afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
});

const list = (enabled = true) => useKeptPages({ serverId, belongs, enabled });
const page = (id = itemId) => useKeepPage({ serverId, sessionId, itemId: id, enabled: true });

describe('Keep in Overview through the owner Action and Artifact', () => {
    it('shares the visible page read and reopens its arrangement independently of Keep', async () => {
        const before = keptReads().length;
        const viewer = await renderHook((enabled: boolean) => ({
            layout: useKeepPage({ serverId, sessionId, itemId, enabled }),
            overview: useKeptPages({ serverId, belongs, enabled }),
        }), { initialProps: false });
        expect(keptReads()).toHaveLength(before);
        await viewer.rerender(true);
        await vi.waitFor(() => expect(viewer.getCurrent().layout.settled).toBe(true));
        expect(keptReads()).toHaveLength(before + 1);
        const arrangement = { order: ['notes', 'chart'], takenOut: ['notes'] };
        await act(async () => expect(await viewer.getCurrent().layout.arrange(arrangement)).toMatchObject({ ok: true }));
        expect(viewer.getCurrent().overview.entries).toEqual([]);
        expect(viewer.getCurrent().layout.arrangement).toEqual(arrangement);
        await viewer.unmount();

        await reopen();
        const reopened = await renderHook(() => page());
        await vi.waitFor(() => expect(reopened.getCurrent().arrangement).toEqual(arrangement));
        await act(async () => expect(await reopened.getCurrent().keep()).toMatchObject({ ok: true }));
        expect(reopened.getCurrent()).toMatchObject({ kept: true, arrangement });
        await act(async () => expect(await reopened.getCurrent().takeOut()).toMatchObject({ ok: true }));
        expect(reopened.getCurrent()).toMatchObject({ kept: false, arrangement });

        homes.answer(serverId, `POST /v1/artifacts/${keptArtifactId()}`, {
            status: 403, body: { error: 'artifact_access_forbidden' },
        });
        await act(async () => expect(await reopened.getCurrent().arrange(null))
            .toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' }));
        expect(reopened.getCurrent()).toMatchObject({ arrangement, pending: false, failure: { errorCode: 'artifact_access_forbidden' } });
    });

    it('shows each step on the page, keeps nothing until Done, and stays open when Done is refused', async () => {
        const authored = [{ id: 'order', label: 'To order' }, { id: 'shelf', label: 'The shelf' }, { id: 'counts', label: 'Counts' }];
        const onClose = vi.fn();
        let shown: KeptPageArrangementV1 | null = null;
        let answers = true;
        function ArrangedPage() {
            const parts = usePageParts({ serverId, accountId, sessionId, itemId, revision: 'r1', enabled: true });
            const { bridge } = parts;
            // The page itself: it answers each arrangement with its parts as it now shows them.
            React.useEffect(() => {
                shown = bridge?.arrangement ?? null;
                if (!bridge || !answers) return;
                const order = shown?.order ?? authored.map(part => part.id);
                bridge.onParts([...authored].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
                    .map(part => ({ ...part, takenOut: shown?.takenOut.includes(part.id) ?? false })));
            }, [bridge]);
            return <ArrangePagePanel page={parts} onClose={onClose} testID="arrange" />;
        }
        const screen = await renderScreen(<ArrangedPage />);
        await screen.pressByTestIdAsync('arrange.down:order');
        // A second press builds on the first even before the page has answered.
        answers = false;
        await screen.pressByTestIdAsync('arrange.down:order');
        expect(shown).toEqual({ order: ['shelf', 'counts', 'order'], takenOut: [] });
        answers = true;
        await screen.pressByTestIdAsync('arrange.out:counts');
        expect(shown).toEqual({ order: ['shelf', 'counts', 'order'], takenOut: ['counts'] });
        expect(screen.findByTestId('arrange.part:counts')).toBeNull();
        expect(storedLayout().items).toEqual([]);

        await screen.pressByTestIdAsync('arrange.done');
        await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        await screen.unmount();

        const reopened = await renderScreen(<ArrangedPage />);
        await vi.waitFor(() => expect(shown).toEqual({ order: ['shelf', 'counts', 'order'], takenOut: ['counts'] }));
        homes.answer(serverId, `POST /v1/artifacts/${keptArtifactId()}`, {
            status: 403, body: { error: 'artifact_access_forbidden' },
        });
        await reopened.pressByTestIdAsync('arrange.back:counts');
        await reopened.pressByTestIdAsync('arrange.done');
        await vi.waitFor(() => expect(reopened.getTextContent()).toContain(t('keptPages.failed')));
        expect(onClose).toHaveBeenCalledOnce();
        // The page still shows what the person tried; what is kept hasn't changed.
        expect(shown).toEqual({ order: ['shelf', 'counts', 'order'], takenOut: [] });
        expect(JSON.stringify(storedLayout())).toContain('"takenOut":["counts"]');
    });

    it('says that an arrangement was refused when the person closed the panel while it was saving', async () => {
        const writer = await renderHook(() => page());
        await act(async () => expect(await writer.getCurrent().keep()).toMatchObject({ ok: true }));
        await writer.unmount();
        const releaseWrite = createDeferred<void>();
        const request = readerRequest();
        await reopen({ request: async (url, init) => {
            if (init?.method === 'POST' && decodeURIComponent(new URL(String(url)).pathname) === '/v1/artifacts/' + keptArtifactId()) {
                await releaseWrite.promise;
                return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            }
            return request(url, init);
        } });
        function Card() {
            const parts = usePageParts({ serverId, accountId, sessionId, itemId, revision: 'r1', enabled: true });
            const { bridge } = parts;
            const [open, setOpen] = React.useState(true);
            React.useEffect(() => {
                bridge?.onParts([{ id: 'order', label: 'To order', takenOut: false }, { id: 'shelf', label: 'The shelf', takenOut: false }]);
            }, [bridge]);
            return open ? <ArrangePagePanel page={parts} onClose={() => setOpen(false)} testID="arrange" /> : null;
        }
        const screen = await renderScreen(<Card />);
        await screen.pressByTestIdAsync('arrange.down:order');
        await screen.pressByTestIdAsync('arrange.done');
        await screen.pressByTestIdAsync('arrange.cancel');
        expect(screen.findByTestId('arrange.done')).toBeNull();
        expect(readPresentationNotice()).toBeNull();
        await act(async () => { releaseWrite.resolve(); });
        await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ severity: 'error', message: t('keptPages.failed') }));
        retirePresentationNotice('arrange');
    });

    it('retires the optimistic arrangement and its failure on a Home and Account switch', async () => {
        const writer = await renderHook(() => page());
        await act(async () => expect(await writer.getCurrent().keep()).toMatchObject({ ok: true }));
        await writer.unmount();

        const releaseWrite = createDeferred<void>();
        const request = readerRequest();
        let writeIsHeld = false;
        await reopen({ request: async (url, init) => {
            if (init?.method === 'POST' && decodeURIComponent(new URL(String(url)).pathname) === '/v1/artifacts/' + keptArtifactId()) {
                writeIsHeld = true;
                await releaseWrite.promise;
                return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            }
            return request(url, init);
        } });
        const heldConnection = connection;
        const viewer = await renderHook((home: string) => useKeepPage({ serverId: home, sessionId, itemId, enabled: true }), {
            initialProps: serverId,
        });
        let result: Promise<ActionExecuteResult> | undefined;
        try {
            await vi.waitFor(() => expect(viewer.getCurrent().kept).toBe(true));
            const arrangement = { order: ['notes', 'chart'], takenOut: ['notes'] };
            await act(async () => { result = viewer.getCurrent().arrange(arrangement); });
            await vi.waitFor(() => expect(writeIsHeld).toBe(true));
            expect(viewer.getCurrent()).toMatchObject({ arrangement, pending: true });

            const anotherUrl = 'https://other-layout.test';
            const anotherAccount = 'other-layout-account';
            const anotherHome = await homes.addHome({ name: 'Other Home', serverUrl: anotherUrl, accountId: anotherAccount });
            seedBlankLayout(anotherHome, anotherAccount);
            await restore({ serverUrl: anotherUrl, accountId: anotherAccount, activation: 'switch' });
            await viewer.rerender(anotherHome);
            await vi.waitFor(() => expect(viewer.getCurrent().settled).toBe(true));
            expect(viewer.getCurrent()).toMatchObject({ arrangement: null, pending: false, failure: null });
            await act(async () => {
                releaseWrite.resolve();
                expect(await result).toMatchObject({ ok: false });
            });
            expect(viewer.getCurrent()).toMatchObject({ arrangement: null, pending: false, failure: null });
        } finally {
            releaseWrite.resolve();
            if (heldConnection !== connection) await heldConnection?.dispose();
        }
    });

    it('can write the personal Overview area through the existing widget Action', async () => {
        const instance = WidgetInstanceV1Schema.parse({
            v: 1, id: 'control', bindings: {}, definition: { kind: 'inline', definition: {
                v: 1, id: 'constant', name: 'Constant', inputs: { fields: [] },
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
                provenance: { source: { kind: 'authored' } },
                body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Control' } } },
            } },
        });
        expect(await createDefaultActionExecutor().execute('widgets.item.add', {
            surface: keptSurface(), instance,
        }, {
            surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId,
        })).toMatchObject({ ok: true });
        expect(storedLayout().items).toMatchObject([{ instance: { id: 'control' } }]);
    });

    it('reopens the personal layout in a fresh Account store, then refreshes a mounted reader on a remote Artifact change', async () => {
        const firstDevice = await renderHook(() => page());
        await act(async () => {
            expect(await firstDevice.getCurrent().keep()).toMatchObject({ ok: true });
        });
        const keptRow = homes.artifacts(serverId).read(keptArtifactId())!;
        expect(storedLayout().items).toHaveLength(1);
        await firstDevice.unmount();

        const readsBeforeReopen = keptReads().length;
        await reopen();
        const secondDevice = await renderHook(() => ({ list: list(), page: page() }));
        await vi.waitFor(() => {
            expect(secondDevice.getCurrent().list.entries).toMatchObject([{ serverId, sessionId, itemId, kept: true }]);
            expect(secondDevice.getCurrent().page.kept).toBe(true);
        });
        expect(keptReads().length).toBeGreaterThan(readsBeforeReopen);
        await act(async () => {
            expect(await secondDevice.getCurrent().page.takeOut()).toMatchObject({ ok: true });
        });
        const removedRow = homes.artifacts(serverId).read(keptArtifactId())!;
        expect(storedLayout().items).toMatchObject([{ instance: { bindings: {
            kept: { kind: 'value', value: false },
        } } }]);
        await secondDevice.unmount();

        homes.artifacts(serverId).replaceStoredRow(keptRow);
        await reopen();
        const observer = await renderHook(() => list());
        await vi.waitFor(() => expect(observer.getCurrent().entries).toMatchObject([{ itemId }]));
        await act(async () => {
            homes.artifacts(serverId).replaceStoredRow(removedRow);
            publishHomeAccountChange(serverId, [keptArtifactId()], {
                changeKinds: ['artifact'], artifactKinds: [WIDGET_SURFACE_ARTIFACT_KIND_V1],
            });
        });
        await vi.waitFor(() => expect(observer.getCurrent()).toMatchObject({ entries: [], loading: false, failure: null }));
    });

    it('leaves the acknowledged state in place and exposes the typed refusal when taking a page out fails', async () => {
        const hook = await renderHook(() => page());
        await act(async () => {
            expect(await hook.getCurrent().keep()).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().kept).toBe(true));
        const body = homes.artifacts(serverId).readPlainBody(keptArtifactId());
        homes.answer(serverId, `POST /v1/artifacts/${keptArtifactId()}`, {
            status: 403, body: { error: 'artifact_access_forbidden' },
        });

        await act(async () => {
            expect(await hook.getCurrent().takeOut()).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
        });
        expect(hook.getCurrent()).toMatchObject({
            kept: true, pending: false, failure: { errorCode: 'artifact_access_forbidden' },
        });
        expect(homes.artifacts(serverId).readPlainBody(keptArtifactId())).toBe(body);
    });

    it('starts zero reads while disabled and shares one read across enabled consumers', async () => {
        const writer = await renderHook(() => page());
        await act(async () => expect(await writer.getCurrent().keep()).toMatchObject({ ok: true }));
        await writer.unmount();
        await reopen();

        const before = keptReads().length;
        const hook = await renderHook((enabled: boolean) => [list(enabled), list(enabled)], { initialProps: false });
        expect(keptReads()).toHaveLength(before);

        await hook.rerender(true);
        const loaded = { entries: [{ sessionId, itemId, kept: true }], loading: false, failure: null };
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject([loaded, loaded]));
        expect(keptReads()).toHaveLength(before + 1);
        await act(async () => {
            publishHomeAccountChange(serverId, ['another-widget-area'], {
                changeKinds: ['artifact'], artifactKinds: [WIDGET_SURFACE_ARTIFACT_KIND_V1],
            });
        });
        expect(keptReads()).toHaveLength(before + 1);

        await hook.rerender(false);
        expect(hook.getCurrent()).toMatchObject([loaded, loaded]);
        await act(async () => {
            publishHomeAccountChange(serverId, [keptArtifactId()], {
                changeKinds: ['artifact'], artifactKinds: [WIDGET_SURFACE_ARTIFACT_KIND_V1],
            });
        });
        expect(keptReads()).toHaveLength(before + 1);
    });

    it('discards an old Home response that arrives after switching Homes', async () => {
        const writer = await renderHook(() => page());
        await act(async () => {
            expect(await writer.getCurrent().keep()).toMatchObject({ ok: true });
        });
        await writer.unmount();
        let readIsHeld = false;
        const releaseRead = createDeferred<void>();
        const request = readerRequest();
        await reopen({ request: async (url, init) => {
            const response = await request(url, init);
            if (decodeURIComponent(String(url)).includes(keptArtifactId())
                || String(init?.body).includes(keptArtifactId())) {
                readIsHeld = true;
                await releaseRead.promise;
            }
            return response;
        } });
        const heldConnection = connection;
        const observer = await renderHook((home: string) => useKeptPages({ serverId: home, belongs, enabled: true }), {
            initialProps: serverId,
        });

        try {
            await vi.waitFor(() => expect(readIsHeld).toBe(true));
            expect(observer.getCurrent()).toMatchObject({ entries: [], loading: true, failure: null });
            const anotherUrl = 'https://other-kept-pages.test';
            const anotherAccount = 'different-account';
            const anotherHome = await homes.addHome({ name: 'Other Home', serverUrl: anotherUrl, accountId: anotherAccount });
            seedBlankLayout(anotherHome, anotherAccount);
            await restore({ serverUrl: anotherUrl, accountId: anotherAccount, activation: 'switch' });
            await observer.rerender(anotherHome);
            await vi.waitFor(() => expect(keptReads(anotherHome, anotherAccount)).toHaveLength(1));

            const statesAfterSwitch: unknown[] = [];
            const unsubscribe = observer.subscribe(() => statesAfterSwitch.push(observer.getCurrent().entries));
            await act(async () => { releaseRead.resolve(); });
            expect(observer.getCurrent()).toMatchObject({ entries: [], loading: false, failure: null });
            expect(statesAfterSwitch).not.toContainEqual(expect.arrayContaining([expect.objectContaining({ serverId, sessionId, itemId })]));
            unsubscribe();
        } finally {
            releaseRead.resolve();
            if (heldConnection !== connection) await heldConnection?.dispose();
        }
    });

    it('shows a loading page until its first answer and holds its title while the page refreshes', async () => {
        const writer = await renderHook(() => page());
        await act(async () => expect(await writer.getCurrent().keep()).toMatchObject({ ok: true }));
        await writer.unmount();
        const first = createDeferred<void>();
        const refresh = createDeferred<void>();
        let reads = 0;
        await reopen({ request: readerRequest(async () => {
            reads++;
            await (reads === 1 ? first.promise : refresh.promise);
            return undefined;
        }) });
        const observer = await renderHook(() => list());
        try {
            await vi.waitFor(() => {
                expect(reads).toBe(1);
                expect(observer.getCurrent().entries).toMatchObject([{ itemId, availability: 'loading', title: null }]);
            });
            await act(async () => { first.resolve(); });
            await vi.waitFor(() => expect(observer.getCurrent().entries).toMatchObject([
                { itemId, availability: 'available', title: pageTitle },
            ]));

            await act(async () => {
                publishHomeAccountChange(serverId, [sessionId], {
                    changeKinds: ['session'], sessionSystemRecords: [{ sessionId, address: recordFixture(itemId).address }],
                });
            });
            await vi.waitFor(() => expect(reads).toBe(2));
            expect(observer.getCurrent().entries).toMatchObject([{ itemId, availability: 'available', title: pageTitle }]);
        } finally {
            first.resolve();
            refresh.resolve();
            await observer.unmount();
        }
    });

    it('keeps a reader’s unplaced page without copying its contents and lets the reader remove a gone page', async () => {
        expect(reader.capabilities.editSessionRecords).toBe(false);
        type RecordAvailability = 'available' | 'unavailable' | 'gone';
        let recordState: RecordAvailability = 'available';
        const recordResponses: string[] = [];
        await reopen({ request: readerRequest(() => {
            recordResponses.push(recordState);
            if (recordState === 'unavailable') return Response.json({ error: 'plugin_session_not_found' }, { status: 404 });
            if (recordState === 'gone') return Response.json({ record: null });
            return undefined;
        }) });
        const hook = await renderHook(() => ({ list: list(), page: page() }));
        await act(async () => {
            expect(await hook.getCurrent().page.keep()).toMatchObject({ ok: true });
            expect(await hook.getCurrent().page.keep()).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().list.entries).toMatchObject([
            { sessionId, itemId, kept: true, availability: 'available' },
        ]));
        expect(storedLayout().items).toHaveLength(1);
        const body = homes.artifacts(serverId).readPlainBody(keptArtifactId());
        expect(body).not.toContain(pageTitle);
        expect(body).not.toContain(pageContent);
        expect(sessionWrites).toEqual([]);

        async function deliverRecordChange(next: RecordAvailability) {
            const previousResponses = recordResponses.length;
            await act(async () => {
                recordState = next;
                publishHomeAccountChange(serverId, [sessionId], {
                    changeKinds: ['session'], sessionSystemRecords: [{ sessionId, address: recordFixture(itemId).address }],
                });
            });
            await vi.waitFor(() => {
                expect(recordResponses.slice(previousResponses)).toContain(next);
                expect(hook.getCurrent().list.entries).toMatchObject([{ itemId, kept: true, availability: next }]);
            });
        }

        await deliverRecordChange('unavailable');
        await deliverRecordChange('gone');
        await deliverRecordChange('available');
        await act(async () => {
            publishSessionRecordHistorySocketUpdate(serverId, 'different-account', { t: 'delete-session', sid: sessionId });
        });
        expect(hook.getCurrent().list.entries).toMatchObject([{ itemId, availability: 'available' }]);
        await act(async () => {
            publishSessionRecordHistorySocketUpdate(serverId, accountId, { t: 'delete-session', sid: sessionId });
        });
        expect(hook.getCurrent().list.entries).toMatchObject([{ itemId, availability: 'gone' }]);

        await act(async () => {
            const result = await hook.getCurrent().page.takeOut();
            expect(result.ok, result.ok ? undefined : JSON.stringify(result)).toBe(true);
        });
        await vi.waitFor(() => expect(hook.getCurrent().list.entries).toEqual([]));
        expect(storedLayout().items).toMatchObject([{ instance: { bindings: {
            kept: { kind: 'value', value: false },
        } } }]);
        expect(sessionWrites).toEqual([]);
    });

    it('lists a kept live page in All results as the newest there is, and opens the page itself', async () => {
        const writer = await renderHook(() => page());
        await act(async () => expect(await writer.getCurrent().keep()).toMatchObject({ ok: true }));
        await writer.unmount();
        await reopen();
        navigation.params = { serverId, sessionId };
        const before = keptReads().length;
        const screen = await renderScreen(<AppPaneProvider><AllResultsScreen /></AppPaneProvider>);
        const rowId = `results:page:${itemId}`;
        await act(async () => {
            const stage = screen.findHostByTestId('results:collection:stage');
            if (stage) invokeTestInstanceHandler(stage, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(pageTitle));
        expect(screen.getTextContent()).toContain(t('sessionWork.allResults.alwaysNewest'));
        expect(screen.getTextContent()).toContain(formatShortRelativeTime(Date.parse(recordFixture(itemId).updatedAt)));
        expect(screen.findHostByTestId('results:empty')).toBeNull();
        // "You keep here" and this list share one read of what is kept.
        expect(keptReads()).toHaveLength(before + 1);
        await screen.pressByTestIdAsync(rowId);
        expect(navigation.pushRetainingCurrent).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(itemId));
        await screen.unmount();
    });

    it('keeps both acknowledged pages when two edits contend on the layout revision', async () => {
        const hook = await renderHook(() => ({ first: page(), second: page(otherItemId), list: list() }));
        const firstWriteReached = createDeferred<void>();
        const releaseFirstWrite = createDeferred<void>();
        homes.artifacts(serverId).beforeNextUpdate(async () => {
            firstWriteReached.resolve();
            await releaseFirstWrite.promise;
        });
        let first!: Promise<ActionExecuteResult>;
        await act(async () => { first = hook.getCurrent().first.keep(); });
        const contenders = Promise.race([
            firstWriteReached.promise.then(() => 'reached'),
            first.then(() => 'settled'),
        ]);
        try {
            expect(await contenders).toBe('reached');
            await act(async () => {
                expect(await hook.getCurrent().second.keep()).toMatchObject({ ok: true });
            });
        } finally {
            releaseFirstWrite.resolve();
        }
        await act(async () => expect(await first).toMatchObject({ ok: true }));
        await vi.waitFor(() => expect(hook.getCurrent().list.entries).toEqual(expect.arrayContaining([
            expect.objectContaining({ itemId, kept: true }), expect.objectContaining({ itemId: otherItemId, kept: true }),
        ])));
        expect(storedLayout().items).toHaveLength(2);
    });
});

describe('what a person sees of a kept page', () => {
    const livePage = SessionSurfaceItemV1Schema.parse({ ...recordFixture(itemId).content.v,
        source: { kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<main>12 left</main>') } });
    const note = SessionSurfaceItemV1Schema.parse({ ...livePage, source: { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1('Mine') } });

    it('reads nothing for a card whose menu stays closed, and keeps the page although the menu closes on the press', async () => {
        retirePresentationNotice();
        const hook = await renderHook(({ menuOpen }: { menuOpen: boolean }) =>
            useKeepPageMenu({ serverId, sessionId, itemId, item: livePage, menuOpen, active: true }), { initialProps: { menuOpen: false } });
        expect(hook.getCurrent()).toMatchObject({ kept: false, settled: false });
        expect(keptReads()).toHaveLength(0);

        await hook.rerender({ menuOpen: true });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kept: false, settled: true }));
        const { onKeep } = hook.getCurrent()!;
        await hook.rerender({ menuOpen: false });
        await act(async () => { onKeep(); });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kept: true }));
        expect(readPresentationNotice()).toMatchObject({ severity: 'info', message: t('keptPages.stays') });
    });

    it('offers no place in Overview for the person\'s own note', async () => {
        const hook = await renderHook(() => useKeepPageMenu({ serverId, sessionId, itemId, item: note, menuOpen: true, active: true }));
        expect(hook.getCurrent()).toBeUndefined();
        expect(keptReads()).toHaveLength(0);
    });

    it('draws nothing until a page is kept, opens it in its Session, and lets a deleted one be taken out', async () => {
        const testID = 'kept';
        const screen = await renderScreen(<KeptPagesGroup serverId={serverId} sessionId={sessionId} enabled testID={testID} />);
        expect(screen.getTextContent()).toBe('');
        const card = await renderHook(() => page());
        await act(async () => { expect(await card.getCurrent().keep()).toMatchObject({ ok: true }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(pageTitle));

        await pressTestInstanceAsync(screen.findHostByTestId(`${testID}:${itemId}`));
        const href = new URL(String(navigation.push.mock.lastCall?.[0]), homeUrl);
        expect(href.pathname).toBe(`/session/${sessionId}/details`);
        expect(href.searchParams.get('boardItemId')).toBe(itemId);

        await act(async () => { publishSessionRecordHistorySocketUpdate(serverId, accountId, { t: 'delete-session', sid: sessionId }); });
        expect(screen.getTextContent()).toContain(t('keptPages.gone'));
        await pressTestInstanceAsync(screen.findHostByTestId(`${testID}:${itemId}:remove`));
        await vi.waitFor(() => expect(screen.getTextContent()).toBe(''));
    });
});
