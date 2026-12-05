// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, configureNextTestSocket, jsonResponse, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

describe('sync AccountChange catch-up projection · Session socket handover', () => {
    it('applies each Session message once and resumes Changes from the retained cursor during socket handover', async () => {
        const { apiSocket } = await import('./api/session/apiSocket');
        const { storage } = await import('./domains/state/storage');
        const { clearRouteAnchorSessionId, markSessionSurfaceHidden, markSessionSurfaceVisible, setRouteAnchorSessionId } =
            await import('./domains/session/sessionSurfaceVisibility');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const sessionId = 'resume-handoff-transcript';
        const oldPing = createDeferred<Record<string, never>>();
        const newPing = createDeferred<Record<string, never>>();
        const candidateDials = createDeferred<Socket>();
        const rows = [1, 2, 3].map(seq => ({
            id: 'resume-message-' + seq, seq, localId: null, createdAt: seq, updatedAt: seq,
            content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Message ' + seq } } },
        }));
        let head = 0;
        const changesAfter: string[] = [];
        await restoreTestAccount({
            connectedSocket: true,
            runtimeRequest: (path) => {
                if (path === '/v2/sessions/' + sessionId) {
                    return jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: head }) });
                }
                if (path === '/v1/sessions/' + sessionId + '/messages') {
                    return jsonResponse({ messages: rows.slice(0, head), hasMore: false });
                }
                if (path === '/v1/sessions/' + sessionId + '/turns') {
                    return jsonResponse({ v: 1, sessionId, updatedAt: 1, turns: [] });
                }
                return undefined;
            },
        });
        if (!account || !syncRuntime) throw new Error('Expected the restored Account');
        const { serverId } = account;
        const sync = syncRuntime;
        const state = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const incumbent = sockets.findLast(socket => socket.connected && socket.listenersAny().length > 0);
        if (!incumbent) throw new Error('Expected the incumbent transport');
        const send = (socket: Socket, index: number) => {
            for (const listener of socket.listenersAny()) {
                listener('update', { id: 'resume-delivery-' + index, seq: index + 1, createdAt: index + 1,
                    body: { t: 'new-message', sid: sessionId, delivery: 'full', message: rows[index] } });
            }
        };
        const delivered: string[] = [];
        const incumbentListenersDuringDelivery: number[] = [];
        const stop = apiSocket.onMessage('update', (update) => {
            const id = (update as { id?: string }).id;
            if (id?.startsWith('resume-delivery-')) {
                delivered.push(id);
                incumbentListenersDuringDelivery.push(incumbent.listenersAny().length);
            }
        });
        const transcript = () => Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {})
            .flatMap(message => message.kind === 'user-text' ? [message.text] : []).sort();
        setRouteAnchorSessionId(sessionId, serverId);
        markSessionSurfaceVisible(sessionId, serverId);
        try {
            await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId, hydrateMessages: true, includeTurnsProjection: true,
            })).resolves.toMatchObject({ kind: 'available', sessionId });
            expect(state.changesCursor).toBe('0');
            changesResponse.mockImplementation(async ({ url }: { url: string }) => {
                const after = new URL(url).searchParams.get('after') ?? '';
                changesAfter.push(after);
                return { changes: after === '0' ? [{ cursor: 2, kind: 'session', entityId: sessionId, changedAt: 2 }] : [],
                    nextCursor: 2 };
            });
            const incumbentEmit = incumbent.emitWithAck.bind(incumbent);
            vi.spyOn(incumbent, 'emitWithAck').mockImplementation((event, ...args) =>
                event === 'ping' ? oldPing.promise : incumbentEmit(event, ...args));
            configureNextTestSocket(socket => {
                const emit = socket.emitWithAck.bind(socket);
                vi.spyOn(socket, 'emitWithAck').mockImplementation((event, ...args) =>
                    event === 'ping' ? newPing.promise : emit(event, ...args));
                candidateDials.resolve(socket);
            });
            apiSocket.connect({ verifyExisting: true });
            const candidate = await candidateDials.promise;
            head = 1;
            send(incumbent, 0);
            send(candidate, 0);
            await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1']));
            head = 2;
            send(candidate, 1);
            expect(delivered).toEqual(['resume-delivery-0']);
            expect(state.changesCursor).toBe('0');

            const handovers: number[] = [];
            const stopReconnect = apiSocket.onReconnected(() => { handovers.push(incumbent.listenersAny().length); });
            try {
                newPing.resolve({});
                await waitForHomeGovernance(() => expect(state.changesCursor).toBe('2'));
                expect(handovers).toEqual([0]);
                expect(changesAfter[0]).toBe('0');
                await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1', 'Message 2']));
                send(incumbent, 1);
                head = 3;
                send(candidate, 2);
                expect(delivered).toEqual(['resume-delivery-0', 'resume-delivery-2']);
                expect(incumbentListenersDuringDelivery).toEqual([1, 0]);
                await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1', 'Message 2', 'Message 3']));
            } finally { stopReconnect(); }
        } finally {
            configureNextTestSocket(undefined);
            stop();
            markSessionSurfaceHidden(sessionId, serverId);
            clearRouteAnchorSessionId(sessionId);
        }
    });
});
