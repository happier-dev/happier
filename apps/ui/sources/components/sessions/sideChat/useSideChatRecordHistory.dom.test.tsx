/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SESSION_RECORD_HISTORY_PATH_V1, SessionRecordHistoryRequestV1Schema } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useSideChatRecordHistory } from './useSideChatRecordHistory';

it.each(['more-first', 'reconnect-first', 'more-fails', 'both-fail'] as const)('settles More and reconnect when %s', async order => {
    const sockets = installDisconnectedServerSocketBoundary();
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const added = { sessionId: 'added-while-disconnected', createdAt: 40 };
    const first = { sessionId: 'newest', createdAt: 30 };
    const second = { sessionId: 'older', createdAt: 20 };
    const tail = { sessionId: 'tail', createdAt: 10 };
    const cursors: unknown[] = [];
    const releaseRead = createDeferred<void>();
    let changed = false;
    const homes = await serveAccountHomes({ homes: [{ key: 'history', serverUrl: 'https://history-in-flight.test', accountId: 'account' }],
        async route(request) {
            if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return undefined;
            const { cursor } = SessionRecordHistoryRequestV1Schema.parse(request.body);
            cursors.push(cursor);
            if (cursors.length === 2) {
                await releaseRead.promise;
                if (order === 'more-fails' || order === 'both-fail') return Response.json({}, { status: 503 });
            }
            if (cursors.length === 3 && order === 'both-fail') return Response.json({}, { status: 503 });
            if (!cursor) {
                const head = changed ? added : first;
                return Response.json({ sessions: [head], nextCursor: head });
            }
            if (cursor.sessionId === added.sessionId) return Response.json({ sessions: [first], nextCursor: first });
            if (cursor.sessionId === first.sessionId) return Response.json({ sessions: [second], nextCursor: second });
            return Response.json({ sessions: [tail], nextCursor: null });
        },
    });
    const root = createRoot(document.createElement('div'));
    const scope = { serverId: homes.homes.history!.id, accountId: 'account' };
    let history: ReturnType<typeof useSideChatRecordHistory> | undefined;
    function Harness() {
        history = useSideChatRecordHistory(scope, { kind: 'workflow', id: 'record' });
        return null;
    }
    const wake = () => publishHomeAccountChange(scope.serverId, [], { source: 'connected', changesCatchUp: true });
    const rowIds = () => history?.rows.map(row => row.sessionId);
    try {
        await act(async () => root.render(<Harness />));
        await vi.waitFor(() => expect(history?.nextCursor).toEqual(first));
        changed = true;

        if (order !== 'reconnect-first') {
            await act(async () => history!.loadNext());
            await vi.waitFor(() => expect(cursors).toEqual([undefined, first]));
            await act(async () => { wake(); wake(); });
        } else {
            await act(async () => wake());
            await vi.waitFor(() => expect(cursors).toEqual([undefined, undefined]));
            // The Switcher disables its existing More control while loading.
            expect(history?.loading).toBe(true);
        }
        expect(cursors).toHaveLength(2);
        await act(async () => releaseRead.resolve(undefined));

        if (order === 'more-fails') {
            await vi.waitFor(() => expect(history?.loading).toBe(false));
            expect(rowIds()).toEqual([added.sessionId, first.sessionId]);
            expect(history?.failed).toBe(true);
            await act(async () => history!.retry());
        } else if (order === 'both-fail') {
            await vi.waitFor(() => expect(cursors).toHaveLength(3));
            await vi.waitFor(() => expect(history?.loading).toBe(false));
            expect(rowIds()).toEqual([first.sessionId]);
            expect(history?.failed).toBe(true);
            // One Retry brings in what was added while disconnected, then the page More had asked for.
            await act(async () => history!.retry());
        } else if (order === 'reconnect-first') {
            await vi.waitFor(() => expect(history?.loading).toBe(false));
            expect(rowIds()).toEqual([added.sessionId, first.sessionId]);
            expect(history?.nextCursor).toEqual(first);
            await act(async () => history!.loadNext());
        }

        await vi.waitFor(() => expect(rowIds()).toEqual([added.sessionId, first.sessionId, second.sessionId]));
        expect(history?.nextCursor).toEqual(second);
        expect(history?.loading).toBe(false);
        expect(history?.failed).toBe(false);
        const expected = [undefined, undefined, added, first];
        if (order !== 'reconnect-first') expected[1] = first;
        if (order !== 'reconnect-first') expected.splice(2, 0, undefined);
        if (order === 'both-fail') expected.splice(2, 0, undefined);
        expect(cursors).toEqual(expected);
    } finally {
        releaseRead.resolve(undefined);
        await act(async () => root.unmount());
        await homes.dispose();
        sockets.dispose();
    }
});

it('reconciles the loaded history range on reconnect without dropping its tail or keeping deleted rows', async () => {
    const sockets = installDisconnectedServerSocketBoundary();
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const releaseRefresh = createDeferred<void>();
    const first = { sessionId: 'newest', createdAt: 30 };
    const second = { sessionId: 'older', createdAt: 20 };
    const tail = { sessionId: 'tail', createdAt: 10 };
    let changed = false;
    let refuseRefresh = false;
    const cursors: unknown[] = [];
    const homes = await serveAccountHomes({ homes: [{ key: 'history', serverUrl: 'https://history-reconnect.test', accountId: 'account' }],
        async route(request) {
            if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return undefined;
            const input = SessionRecordHistoryRequestV1Schema.parse(request.body);
            cursors.push(input.cursor);
            if (cursors.length === 3) await releaseRefresh.promise;
            if (refuseRefresh) return Response.json({}, { status: 503 });
            if (!input.cursor) return Response.json({ sessions: [first], nextCursor: first });
            if (input.cursor.sessionId === first.sessionId) return Response.json({ sessions: changed ? [tail] : [second], nextCursor: changed ? null : second });
            return Response.json({ sessions: [tail], nextCursor: null });
        },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    let history: ReturnType<typeof useSideChatRecordHistory> | undefined;
    const scope = { serverId: homes.homes.history!.id, accountId: 'account' };
    function Harness() {
        history = useSideChatRecordHistory(scope, { kind: 'workflow', id: 'record' });
        return null;
    }
    const wake = () => publishHomeAccountChange(scope.serverId, [], { source: 'connected', changesCatchUp: true });
    try {
        await act(async () => root.render(<Harness />));
        await vi.waitFor(() => expect(history?.loading).toBe(false));
        await act(async () => history!.loadNext());
        await vi.waitFor(() => expect(history?.rows.map(row => row.sessionId)).toEqual(['newest', 'older']));
        const settled = history!;
        await act(async () => wake());
        await vi.waitFor(() => expect(cursors).toEqual([undefined, first, undefined]));
        expect(history?.loading).toBe(true);
        expect(history?.rows).toBe(settled.rows);
        expect(history?.nextCursor).toBe(settled.nextCursor);

        await act(async () => releaseRefresh.resolve(undefined));
        await vi.waitFor(() => expect(history?.loading).toBe(false));
        expect(history?.rows).toBe(settled.rows);
        expect(history?.nextCursor).toBe(settled.nextCursor);
        expect(cursors).toEqual([undefined, first, undefined, first]);

        const refreshed = history!;
        await act(async () => publishHomeAccountChange(scope.serverId, [], { source: 'socket', changesCatchUp: true }));
        expect(history).toBe(refreshed);
        expect(cursors).toHaveLength(4);

        refuseRefresh = true;
        await act(async () => wake());
        await vi.waitFor(() => expect(history?.failed).toBe(true));
        expect(history?.rows.map(row => row.sessionId)).toEqual(['newest', 'older']);
        changed = true;
        refuseRefresh = false;
        await act(async () => history!.retry());
        await vi.waitFor(() => expect(history?.rows.map(row => row.sessionId)).toEqual(['newest', 'tail']));
        expect(history?.nextCursor).toBeNull();
    } finally {
        releaseRefresh.resolve(undefined);
        await act(async () => root.unmount());
        await homes.dispose();
        sockets.dispose();
    }
});

it('recovers only the first page after the first history read fails', async () => {
    const sockets = installDisconnectedServerSocketBoundary();
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const first = { sessionId: 'newest', createdAt: 30 };
    const second = { sessionId: 'older', createdAt: 20 };
    const tail = { sessionId: 'tail', createdAt: 10 };
    const cursors: unknown[] = [];
    const homes = await serveAccountHomes({ homes: [{ key: 'history', serverUrl: 'https://history-first-read.test', accountId: 'account' }],
        route(request) {
            if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return undefined;
            const { cursor } = SessionRecordHistoryRequestV1Schema.parse(request.body);
            cursors.push(cursor);
            if (cursors.length === 1) return Response.json({}, { status: 503 });
            if (!cursor) return Response.json({ sessions: [first], nextCursor: first });
            if (cursor.sessionId === first.sessionId) return Response.json({ sessions: [second], nextCursor: second });
            return Response.json({ sessions: [tail], nextCursor: null });
        },
    });
    const root = createRoot(document.createElement('div'));
    const scope = { serverId: homes.homes.history!.id, accountId: 'account' };
    let history: ReturnType<typeof useSideChatRecordHistory> | undefined;
    function Harness() {
        history = useSideChatRecordHistory(scope, { kind: 'workflow', id: 'record' });
        return null;
    }
    try {
        await act(async () => root.render(<Harness />));
        await vi.waitFor(() => expect(history?.failed).toBe(true));
        await act(async () => publishHomeAccountChange(scope.serverId, [], { source: 'connected', changesCatchUp: true }));
        await vi.waitFor(() => expect(history?.failed).toBe(false));
        expect(cursors).toEqual([undefined, undefined]);
        expect(history?.rows.map(row => row.sessionId)).toEqual([first.sessionId]);
        expect(history?.nextCursor).toEqual(first);
        await act(async () => history!.loadNext());
        await vi.waitFor(() => expect(history?.nextCursor).toEqual(second));
        expect(cursors).toEqual([undefined, undefined, first]);
    } finally {
        await act(async () => root.unmount());
        await homes.dispose();
        sockets.dispose();
    }
});
