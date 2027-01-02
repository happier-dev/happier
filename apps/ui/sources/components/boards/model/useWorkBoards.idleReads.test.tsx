import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { ReactNode } from 'react';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { createArtifactStoreBoundary, createArtifactBodyUpdateFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { useDispatchWorkBoardIntent, useWorkBoard, useWorkBoardReadState, useWorkBoards, useWorkBoardSummaries } from './useWorkBoards';
import { storage } from '@/sync/domains/state/storage';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import type { Socket } from 'socket.io-client';
import { configureConnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const requests: string[] = [];
const unreadable = new Set<string>();
let pendingList: Readonly<{ started: () => void; response: Promise<void> }> | null = null;
let pendingRead: Readonly<{ path: string; fail: boolean; response: Promise<void> }> | null = null;
const homeSockets: Socket[] = [];
const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
// Real Account, Artifact store, sync and Action owners run; only the Home HTTP boundary is observed.
const runtime = installSessionPaneRuntimeTestHarness({
    configureSocket: socket => {
        homeSockets.push(socket);
        configureConnectedServerSocketBoundary(socket);
    },
    request: async (input, init) => {
        const url = new URL(String(input));
        requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/v1/artifacts' && pendingList) {
            const pending = pendingList;
            pendingList = null;
            pending.started();
            await pending.response;
        }
        if (pendingRead?.path === url.pathname && (!init?.method || init.method === 'GET')) {
            const pending = pendingRead;
            pendingRead = null;
            await pending.response;
            if (pending.fail) return Response.json({ error: 'invalid_request' }, { status: 400 });
        }
        if (unreadable.has(url.pathname)) return Response.json({ error: 'invalid_request' }, { status: 400 });
        return await artifacts.handle(`${url.pathname}${url.search}`, init);
    },
});

describe('Board body reads', () => {
    it.each([{ count: 1, opened: true }, { count: 8, opened: true }, { count: 8, opened: false }])(
        'reads only demanded bodies with $count Board headers (opened: $opened)', async ({ count, opened }) => {
        artifacts.clear();
        const boards = Array.from({ length: count }, (_, index) => createWorkBoardV1({
            id: `33333333-3333-4333-8333-${String(index + 1).padStart(12, '0')}`, name: `Board ${index + 1}`,
        }));
        const executor = createDefaultActionExecutor();
        for (const { id, name } of boards) expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name } } },
            { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true })).toMatchObject({ ok: true });
        requests.length = 0;
        const openedId = boards[count - 1]!.id;
        // These are the column's collection readers and the screen's exact reader, sharing the real Account owner.
        const hook = await renderHook(({ openedId }: { openedId: string | null }) => ({
            bodies: useWorkBoards(), summaries: useWorkBoardSummaries(), opened: useWorkBoard(openedId),
        }), { initialProps: { openedId: opened ? openedId : null }, wrapper: runtime.Wrapper });
        const bodyReads = () => requests.filter(request => /^GET \/v1\/artifacts\/[^/]+$/.test(request));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().summaries).toHaveLength(count));
            if (!opened) {
                expect(bodyReads(), `Header-only column with N=${count}`).toEqual([]);
                await hook.rerender({ openedId });
            }
            await vi.waitFor(() => expect(hook.getCurrent().opened?.id).toBe(openedId));
            expect(bodyReads(), `One open Board with N=${count}`).toEqual([`GET /v1/artifacts/${openedId}`]);
            expect(hook.getCurrent().bodies.boards.map(board => board.id)).toEqual([openedId]);
            expect(requests.filter(request => request.endsWith('/access/grants'))).toHaveLength(1);
            if (count > 1) {
                requests.length = 0;
                const nextId = boards[0]!.id;
                await hook.rerender({ openedId: nextId });
                await vi.waitFor(() => expect(hook.getCurrent().opened?.id).toBe(nextId));
                expect(bodyReads()).toEqual([`GET /v1/artifacts/${nextId}`]);
                expect(requests.filter(request => request === 'GET /v1/artifacts')).toEqual([]);
            }
        } finally { await hook.unmount(); }
    });

    it.each([
        { connection: 'still open', reopen: false },
        { connection: 'after closing every reader', reopen: true },
    ])('consumes exact pushed revisions $connection without re-listing headers or reading neighbours', async ({ reopen }) => {
        const id = reopen ? '22222222-2222-4222-8222-222222222229' : '22222222-2222-4222-8222-222222222223';
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Before push' } } }, context))
            .toMatchObject({ ok: true });
        const open = () => renderHook(() => ({ board: useWorkBoard(id), summaries: useWorkBoardSummaries() }), { wrapper: runtime.Wrapper });
        let hook: Awaited<ReturnType<typeof open>> | undefined = await open();
        try {
            await vi.waitFor(() => expect(hook!.getCurrent().board?.name).toBe('Before push'));
            const oldBoard = hook!.getCurrent().board!;
            const current = storage.getState().artifacts[id]!;
            expect(current).toBeDefined();
            if (!current.isDecrypted) throw new Error('The created Board must be readable');
            requests.length = 0;
            for (let index = 0; index < 3; index++) await act(async () => {
                storage.getState().applyArtifacts([{ ...current, id: 'unrelated', header: { kind: 'note', title: 'Note' },
                    rawHeader: { kind: 'note', title: 'Note' }, headerVersion: index + 1 }]);
            });
            expect(requests).toEqual([]);
            const board = { ...oldBoard, name: 'After push', pinnedInSessions: true };
            const header = buildWorkBoardArtifactHeaderV1(board);
            const committed = createPlainArtifactHttpFixture({ ...current, header: { ...header, title: board.name }, rawHeader: header,
                body: JSON.stringify(board), headerVersion: current.headerVersion + 1, bodyVersion: (current.bodyVersion ?? 1) + 1 }, 'account-a');
            artifacts.replaceStoredRow(committed);
            const bodyUpdate = createArtifactBodyUpdateFixture(committed, 1);
            const update = UpdateContainerSchema.parse({ ...bodyUpdate, body: { ...bodyUpdate.body,
                header: { value: committed.header, version: committed.headerVersion } } });
            if (reopen) {
                await hook.unmount();
                hook = undefined;
            }
            await act(async () => {
                // RPC pool sockets share this boundary but do not consume Account pushes.
                const pushSockets = homeSockets.filter(socket => socket.connected && socket.listenersAny().length > 0);
                expect(pushSockets).toHaveLength(1);
                const listeners = pushSockets[0]!.listenersAny();
                await Promise.all(listeners.map(listener => listener('update', update)));
            });
            if (reopen) {
                expect(storage.getState().artifacts[id]?.header?.title).toBe('After push');
                expect(requests).toEqual([]);
                hook = await open();
            }
            await vi.waitFor(() => expect(hook!.getCurrent().board?.name).toBe('After push'));
            expect(hook!.getCurrent().summaries.find(summary => summary.id === id)).toMatchObject({ name: 'After push', pinnedInSessions: true });
            expect(requests.filter(request => request === 'GET /v1/artifacts')).toEqual([]);
            expect(requests.filter(request => request === `GET /v1/artifacts/${id}`)).toHaveLength(1);
            const acknowledged = hook!.getCurrent().board;
            requests.length = 0;
            await act(async () => { storage.getState().applyArtifacts([{ ...storage.getState().artifacts[id]! }]); });
            expect(requests).toEqual([]);
            expect(hook!.getCurrent().board).toBe(acknowledged);
            if (reopen) {
                await hook!.unmount();
                hook = undefined;
                hook = await open();
                expect(hook.getCurrent().board).toBe(acknowledged);
                expect(requests).toEqual([]);
            }
        } finally { await hook?.unmount(); }
    });
    it('leaves a hidden Board revision unread while a visible unfocused Board updates', async () => {
        artifacts.clear();
        const hiddenId = '22222222-2222-4222-8222-222222222227';
        const visibleId = '22222222-2222-4222-8222-222222222228';
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        for (const id of [hiddenId, visibleId]) {
            expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Before update' } } }, context))
                .toMatchObject({ ok: true });
        }
        let presented = true;
        const Retained = ({ children }: { children?: ReactNode }) => (
            <runtime.Wrapper>
                <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
                    {children}
                </PluginSurfaceFocusEligibilityProvider>
            </runtime.Wrapper>
        );
        const Visible = ({ children }: { children?: ReactNode }) => (
            <runtime.Wrapper>
                <PluginSurfaceFocusEligibilityProvider active={false} presentationActive>
                    {children}
                </PluginSurfaceFocusEligibilityProvider>
            </runtime.Wrapper>
        );
        const hidden = await renderHook(() => useWorkBoard(hiddenId), { wrapper: Retained });
        const visible = await renderHook(() => useWorkBoard(visibleId), { wrapper: Visible });
        const inventoryReads = () => requests.filter(request => request === 'GET /v1/artifacts');
        const exactReads = (id: string) => requests.filter(request => request === `GET /v1/artifacts/${id}`
            || request === `GET /v1/artifacts/${id}/access/grants`);
        try {
            await vi.waitFor(() => {
                expect(hidden.getCurrent()?.name).toBe('Before update');
                expect(visible.getCurrent()?.name).toBe('Before update');
            });
            presented = false;
            await hidden.rerender();
            requests.length = 0;
            const committed = [hidden.getCurrent()!, visible.getCurrent()!].map(previous => {
                const current = storage.getState().artifacts[previous.id];
                if (!current?.isDecrypted) throw new Error('Expected the created Board in the Account store');
                const board = { ...previous, name: 'After update' };
                const header = buildWorkBoardArtifactHeaderV1(board);
                const row = { ...current, header: { ...header, title: board.name }, rawHeader: header,
                    body: JSON.stringify(board), headerVersion: current.headerVersion + 1, bodyVersion: (current.bodyVersion ?? 1) + 1 };
                artifacts.replaceStoredRow(createPlainArtifactHttpFixture(row, 'account-a'));
                return row;
            });
            await act(async () => { storage.getState().applyArtifacts(committed); });
            await vi.waitFor(() => expect(visible.getCurrent()?.name).toBe('After update'));
            expect(inventoryReads()).toEqual([]);
            expect(exactReads(visibleId)).toHaveLength(2);
            expect(exactReads(hiddenId), 'Hidden Board body and audience must wait for presentation').toEqual([]);
            expect(hidden.getCurrent()?.name).toBe('Before update');

            presented = true;
            await hidden.rerender();
            await vi.waitFor(() => expect(hidden.getCurrent()?.name).toBe('After update'));
            expect(exactReads(hiddenId)).toHaveLength(2);
            expect(exactReads(visibleId)).toHaveLength(2);
            expect(inventoryReads()).toEqual([]);
        } finally {
            await visible.unmount();
            await hidden.unmount();
        }
    });

    it('does not start Board bodies when the last view closes before its inventory returns', async () => {
        const executor = createDefaultActionExecutor();
        const created = await executor.execute('boards.apply', { intent: { kind: 'create', board: { id: '22222222-2222-4222-8222-222222222221', name: 'Closed Board' } } },
            { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true });
        expect(created).toMatchObject({ ok: true });
        requests.length = 0;
        const started = createDeferred<void>();
        const response = createDeferred<void>();
        pendingList = { started: () => started.resolve(), response: response.promise };
        const hook = await renderHook(() => useWorkBoard('22222222-2222-4222-8222-222222222221'), { wrapper: runtime.Wrapper });
        let mounted = true;
        try {
            await started.promise;
            await hook.unmount();
            mounted = false;
            await act(async () => { response.resolve(); });
            expect(requests.filter(request => request.startsWith('GET /v1/artifacts/'))).toEqual([]);
        } finally {
            pendingList = null;
            response.resolve();
            if (mounted) await hook.unmount();
        }
    });

    it.each(['Retry', 'reconnect'] as const)('reads an unreadable Board once while its page swaps scenes, and again on %s', async (recovery) => {
        const id = '22222222-2222-4222-8222-222222222229';
        const path = `/v1/artifacts/${id}`;
        expect(await createDefaultActionExecutor().execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Unreadable' } } },
            { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true })).toMatchObject({ ok: true });
        // The Board page: each scene is its own component and reads the collection for its title, as the real ones do.
        let read: ReturnType<typeof useWorkBoardReadState>;
        const Opening = () => { useWorkBoardSummaries(); return null; };
        const Failed = () => { useWorkBoardSummaries(); return null; };
        function Page() {
            const board = useWorkBoard(id);
            read = useWorkBoardReadState(id);
            return board ? null : read.status === 'loading' ? <Opening /> : <Failed />;
        }
        unreadable.add(path);
        requests.length = 0;
        const reads = () => requests.filter(request => request === `GET ${path}`).length;
        const screen = await renderScreen(<runtime.Wrapper><Page /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(read.status).toBe('error'), { timeout: 5_000 });
            const settled = reads();
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_000)); });
            expect(reads()).toBe(settled);
            expect(read!.status).toBe('error');
            unreadable.delete(path);
            requests.length = 0;
            if (recovery === 'Retry') {
                await act(async () => { await read.retry(); });
            } else {
                const socket = homeSockets.at(-1);
                if (!socket) throw new Error('Expected the Home Account transport');
                await act(async () => {
                    socket.connected = false;
                    for (const listener of socket.listeners('disconnect')) listener('transport close');
                    socket.connected = true;
                    for (const listener of socket.listeners('connect')) listener();
                });
            }
            await vi.waitFor(() => expect(read.status).toBe('ready'), { timeout: 5_000 });
            if (recovery === 'reconnect') {
                expect(requests.filter(request => request.startsWith('GET /v1/artifacts')
                    && !request.endsWith('/access/grants'))).toEqual([`GET ${path}`]);
            }
        } finally {
            unreadable.delete(path);
            await screen.unmount();
        }
    });

    it.each([
        { connection: 'first connect', resource: 'body', fail: true },
        { connection: 'reconnect', resource: 'inventory', fail: true },
        { connection: 'first connect', resource: 'body', fail: false },
    ])('settles a held Board $resource read after $connection (fails: $fail)', async ({ connection, resource, fail }) => {
        const id = '22222222-2222-4222-8222-222222222231';
        const path = resource === 'body' ? `/v1/artifacts/${id}` : '/v1/artifacts';
        expect(await createDefaultActionExecutor().execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Pending Board' } } },
            { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true })).toMatchObject({ ok: true });
        requests.length = 0;
        const response = createDeferred<void>();
        const reads = () => requests.filter(request => request === `GET ${path}`).length;
        pendingRead = { path, fail, response: response.promise };
        const hook = await renderHook<ReturnType<typeof useWorkBoard> | ReturnType<typeof useWorkBoardSummaries>>(
            resource === 'body' ? () => useWorkBoard(id) : () => useWorkBoardSummaries(),
            { wrapper: runtime.Wrapper });
        try {
            await vi.waitFor(() => expect(reads()).toBe(1));
            expect(hook.getCurrent()).toEqual(resource === 'body' ? null : []);
            await act(async () => {
                publishHomeAccountChange(runtime.serverId, undefined, { source: 'connected', changesCatchUp: true,
                    ...(connection === 'first connect' ? { firstConnect: true } : {}) });
            });
            expect(reads()).toBe(1);
            response.resolve();
            const board = { id, name: 'Pending Board' };
            await vi.waitFor(() => {
                if (resource === 'body') expect(hook.getCurrent()).toMatchObject(board);
                else expect(hook.getCurrent()).toEqual(expect.arrayContaining([expect.objectContaining(board)]));
            });
            await flushHookEffects({ cycles: 4 });
            expect(reads()).toBe(fail ? 2 : 1);
        } finally {
            pendingRead = null;
            response.resolve();
            await hook.unmount();
        }
    });

    it('reads a mounted Board once and stays quiet while nothing changes', async () => {
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        const created = await executor.execute('boards.apply', { intent: { kind: 'create', board: { id: '22222222-2222-4222-8222-222222222222', name: 'My Board' } } }, context);
        expect(created, JSON.stringify(created) + ' ' + requests.join(' | ')).toMatchObject({ ok: true });
        requests.length = 0;

        const hook = await renderHook(() => useWorkBoard('22222222-2222-4222-8222-222222222222'), { wrapper: runtime.Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent()?.id).toBe('22222222-2222-4222-8222-222222222222'));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });

        // The Board's audience is still read, but as part of that one read, not by reopening the Artifact.
        expect(requests.filter(request => request === 'GET /v1/artifacts/22222222-2222-4222-8222-222222222222'), requests.join(' | ')).toHaveLength(1);
        expect(requests.filter(request => request === 'GET /v1/artifacts/22222222-2222-4222-8222-222222222222/access/grants')).toHaveLength(1);
    });

    it('reads nothing on a socket reconnect while the mounted Board read is current', async () => {
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        const id = '44444444-4444-4444-8444-444444444444';
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Reconnect Board' } } }, context)).toMatchObject({ ok: true });
        const hook = await renderHook(() => useWorkBoard(id), { wrapper: runtime.Wrapper });
        try {
            await vi.waitFor(() => expect(hook.getCurrent()?.id).toBe(id));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
            const socket = homeSockets.at(-1);
            if (!socket) throw new Error('Expected the Home Account transport');
            requests.length = 0;
            // Board changes made while the socket was down reach `storage.artifacts` through the changes catch-up.
            await act(async () => {
                socket.connected = false;
                for (const listener of socket.listeners('disconnect')) listener('transport close');
                socket.connected = true;
                for (const listener of socket.listeners('connect')) listener();
                await new Promise(resolve => setTimeout(resolve, 1000));
            });
            expect(requests.filter(request => request.startsWith('GET /v1/artifacts')), requests.join(' | ')).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('switches an open Board layout with one write from the Board it holds, and reads nothing back', async () => {
        const id = '22222222-2222-4222-8222-222222222224';
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Layout Board' } } }, context))
            .toMatchObject({ ok: true });
        const hook = await renderHook(() => ({ board: useWorkBoard(id), dispatch: useDispatchWorkBoardIntent() }), { wrapper: runtime.Wrapper });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().board?.mode).toBe('canvas'));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
            requests.length = 0;
            // One layout switch, as the header's Canvas | By status control dispatches it.
            await act(async () => {
                expect(await hook.getCurrent().dispatch({ kind: 'update', boardId: id, patch: { mode: 'by_status' } }))
                    .toMatchObject({ status: 'applied' });
            });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
            expect(hook.getCurrent().board?.mode).toBe('by_status');
            const exact = `/v1/artifacts/${id}`;
            const reads = requests.filter(request => request === `GET ${exact}` || request === 'POST /v1/artifacts/read');
            const grants = requests.filter(request => request === `GET ${exact}/access/grants`);
            const writes = requests.filter(request => request === `POST ${exact}`);
            // The CAS write starts from the Board the open view already read, so it leaves at once; its expected
            // revision still decides, and its own acknowledged revision is not read back.
            expect({ reads: reads.length, grants: grants.length, writes: writes.length }, requests.join(' | '))
                .toEqual({ reads: 0, grants: 0, writes: 1 });
        } finally { await hook.unmount(); }
    });

    it('does not re-read an already-loaded Board body when initial header-only Artifact hydration arrives (W8-FIN-04)', async () => {
        const id = '22222222-2222-4222-8222-222222222225';
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Pinned Board' } } }, context))
            .toMatchObject({ ok: true });
        // Simulate cold boot: storage.artifacts has not hydrated yet when useWorkBoard mounts.
        const hydratedRow = storage.getState().artifacts[id]!;
        expect(hydratedRow).toBeDefined();
        await act(async () => {
            const { [id]: _removed, ...rest } = storage.getState().artifacts;
            storage.setState({ artifacts: rest });
        });
        requests.length = 0;

        const hook = await renderHook(() => useWorkBoard(id), { wrapper: runtime.Wrapper });
        try {
            await vi.waitFor(() => expect(hook.getCurrent()?.name).toBe('Pinned Board'));
            const exact = `/v1/artifacts/${id}`;
            const bodyReads = () => requests.filter(request => request === `GET ${exact}` || request === 'POST /v1/artifacts/read');
            expect(bodyReads()).toHaveLength(1);
            requests.length = 0;

            // Initial GET /v1/artifacts header-only hydration populates storage.artifacts without bodyVersion.
            await act(async () => {
                storage.getState().applyArtifacts([{ ...hydratedRow, bodyVersion: undefined, body: undefined }]);
            });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });

            expect(bodyReads(), requests.join(' | ')).toEqual([]);
            expect(requests.filter(request => request === 'GET /v1/artifacts'), requests.join(' | ')).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('coalesces concurrent summary+board mounts during initial inventory and ignores body hydration matching held revision (W8-FIN-05)', async () => {
        const id = '22222222-2222-4222-8222-222222222226';
        const executor = createDefaultActionExecutor();
        const context = { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true } as const;
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id, name: 'Coalesced Board' } } }, context))
            .toMatchObject({ ok: true });
        const hydratedRow = storage.getState().artifacts[id]!;
        expect(hydratedRow).toBeDefined();
        await act(async () => {
            const { [id]: _removed, ...rest } = storage.getState().artifacts;
            storage.setState({ artifacts: rest });
        });
        requests.length = 0;

        // Hold initial GET /v1/artifacts?kind=work_board in flight while a second hook (useWorkBoard) mounts.
        const started = createDeferred<void>();
        const releaseList = createDeferred<void>();
        pendingList = { started: () => started.resolve(), response: releaseList.promise };

        const hook = await renderHook(({ readBody }: { readBody: boolean }) => ({
            summaries: useWorkBoardSummaries(),
            board: useWorkBoard(readBody ? id : null),
        }), { initialProps: { readBody: false }, wrapper: runtime.Wrapper });
        try {
            await started.promise;
            // Mounting board body demand while inventory is still in flight must NOT queue a second GET /v1/artifacts.
            await hook.rerender({ readBody: true });
            await act(async () => { releaseList.resolve(); });
            await vi.waitFor(() => expect(hook.getCurrent().board?.name).toBe('Coalesced Board'));
            expect(requests.filter(request => request === 'GET /v1/artifacts'), requests.join(' | ')).toHaveLength(1);

            requests.length = 0;
            // Full artifact hydration into storage.artifacts matching the already-held revision must NOT re-list or re-read.
            await act(async () => {
                storage.getState().applyArtifacts([{ ...hydratedRow }]);
            });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
            expect(requests.filter(request => request === 'GET /v1/artifacts'), requests.join(' | ')).toEqual([]);
            expect(requests.filter(request => request === `GET /v1/artifacts/${id}`), requests.join(' | ')).toEqual([]);
        } finally {
            pendingList = null;
            releaseList.resolve();
            await hook.unmount();
        }
    });
});
