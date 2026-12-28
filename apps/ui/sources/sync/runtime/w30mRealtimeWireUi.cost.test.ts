import { createServer } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { createSessionMessageApplyCoalescer } from '@/sync/engine/sessions/sessionMessageApplyCoalescer';
import { dispatchKvBatchUpdate, subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { apiSocket } from '@/sync/api/session/apiSocket';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

const ioMock = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', () => ({ io: ioMock }));

const parseTokenSpy = vi.hoisted(() => vi.fn(() => 'acct-1'));
vi.mock('@/utils/auth/parseToken', () => ({
    parseToken: parseTokenSpy,
}));

describe('W30-M UI realtime WebSocket / KV dispatch / ApiSocket / coalescer cost contracts', () => {
    const server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
    });
    let endpoint = '';

    beforeAll(async () => {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        if (!addr || typeof addr === 'string') throw new Error('Missing loopback address');
        endpoint = `http://127.0.0.1:${addr.port}`;
    });

    afterEach(async () => {
        apiSocket.disconnect();
        await (await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool')).resetServerReachabilitySupervisors();
        ioMock.mockReset();
        parseTokenSpy.mockClear();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    });

    it('U1: kvUpdateDispatcher dispatches 50 batches across 20 subscribers with 0 per-subscriber Array.filter allocations', async () => {
        const credentials = { token: 'kv-cost-token-1', secret: 'kv-cost-secret-1' };
        const unsubs: Array<() => void> = [];
        let matchedCalls = 0;

        for (let i = 0; i < 19; i += 1) {
            unsubs.push(subscribeKvPrefixChanges(`unrelated.${i}.`, () => {}, {
                credentials,
                shouldContinue: () => true,
            }));
        }
        unsubs.push(subscribeKvPrefixChanges('workspace:tabs:', () => { matchedCalls += 1; }, {
            credentials,
            shouldContinue: () => true,
        }));

        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        try {
            for (let i = 1; i <= 50; i += 1) {
                await dispatchKvBatchUpdate({
                    kvUpdate: {
                        changes: [
                            { key: 'workspace:tabs:v1', value: `v-${i}`, version: i },
                            { key: 'other.domain.key', value: 'x', version: i },
                        ],
                    },
                    credentials,
                    cursor: i,
                    shouldContinue: () => true,
                    applyTodoSocketUpdates: async () => {},
                    invalidateTodosSync: () => {},
                    log: { log: () => {} },
                });
            }
        } finally {
            for (const unsub of unsubs) unsub();
        }

        expect(matchedCalls).toBe(50);
        expect(filterSpy).toHaveBeenCalledTimes(0);
    });

    it('U2: ApiSocket dispatches 50 update + 50 ephemeral events with 0 Array.from copies and <= 1 parseToken decode per connection', async () => {
        const boundary = createSocketIoBoundaryStub();
        ioMock.mockReturnValue(boundary.socket);
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2N0LTEifQ.' };
        apiSocket.initialize({
            endpoint,
            token: credentials.token,
            serverId: 'srv-1',
            request: createServerFetchAtEndpoint({ endpointUrl: endpoint, credentials }),
        }, null);
        await vi.waitFor(() => expect(boundary.socket.connected).toBe(true));

        let updateCount = 0;
        let ephemeralCount = 0;
        const unsubUpdate = apiSocket.onMessage('update', () => { updateCount += 1; });
        const unsubEphemeral = apiSocket.onMessage('ephemeral', () => { ephemeralCount += 1; });
        parseTokenSpy.mockClear();

        const arrayFromSpy = vi.spyOn(Array, 'from');
        for (let i = 0; i < 50; i += 1) {
            boundary.trigger('update', { id: `u-${i}`, seq: i, body: { t: 'noop' } });
            boundary.trigger('ephemeral', { type: 'activity', id: 's-1', active: true, activeAt: 1000 + i });
        }

        expect(updateCount).toBe(50);
        expect(ephemeralCount).toBe(50);
        expect(arrayFromSpy).toHaveBeenCalledTimes(0);
        expect(parseTokenSpy.mock.calls.length).toBeLessThanOrEqual(1);

        unsubUpdate();
        unsubEphemeral();
    });

    it('U3: SessionMessageApplyCoalescer evaluates shouldContinue once per message on flush and once per batch on immediate apply', () => {
        const applied: NormalizedMessage[][] = [];
        const durableApplied: NormalizedMessage[][] = [];
        const scheduled: { current: (() => void) | null } = { current: null };
        const coalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 16, maxBatchSize: 100 }),
            applyBatch: (_sid, msgs) => { applied.push(msgs); },
            frame: {
                schedule: (cb) => {
                    scheduled.current = cb;
                    return () => { scheduled.current = null; };
                },
                flushNow: () => { scheduled.current?.(); },
            },
        });

        let shouldContinueCalls = 0;
        const shouldContinue = () => {
            shouldContinueCalls += 1;
            return true;
        };
        const callbacks = {
            applyBatch: (_sid: string, msgs: NormalizedMessage[]) => { applied.push(msgs); },
            onDurableBatchApplied: (_sid: string, msgs: NormalizedMessage[]) => { durableApplied.push(msgs); },
        };

        const messages = Array.from({ length: 50 }, (_, i) => ({
            id: `m-${i}`,
            seq: i + 1,
            localId: null,
            createdAt: 1000 + i,
            role: 'agent',
            isSidechain: false,
            content: [],
        })) as unknown as NormalizedMessage[];

        // Open the burst window with a leading message, then verify the 50-message trailing batch.
        coalescer.enqueue('sess-1', [messages[0]!], { shouldContinue: () => true, callbacks });
        applied.length = 0;
        durableApplied.length = 0;

        coalescer.enqueue('sess-1', messages, { shouldContinue, callbacks });
        expect(scheduled.current).not.toBeNull();
        scheduled.current?.();

        expect(applied).toHaveLength(1);
        expect(applied[0]).toHaveLength(50);
        expect(durableApplied).toHaveLength(1);
        expect(durableApplied[0]).toHaveLength(50);
        // Must evaluate shouldContinue at most once per entry (50), not 3x per entry (150)!
        expect(shouldContinueCalls).toBeLessThanOrEqual(50);

        // Immediate mode: 1 shouldContinue check per batch, not 3x per message
        const immediateCoalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: false, windowMs: 0, maxBatchSize: 100 }),
            applyBatch: (_sid, msgs) => { applied.push(msgs); },
        });
        shouldContinueCalls = 0;
        immediateCoalescer.enqueue('sess-1', messages, { shouldContinue, callbacks });
        expect(shouldContinueCalls).toBeLessThanOrEqual(2);
    });
});
