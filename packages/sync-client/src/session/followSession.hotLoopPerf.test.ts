import { describe, expect, it, vi } from 'vitest';
import type { SessionMessageV1 } from '@happier-dev/protocol';
import { followSession, type FollowedSessionEvent } from './followSession.js';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function createMockConnection() {
    const listeners = new Map<string, (data: unknown) => void>();
    return {
        on: (event: string, listener: (data: unknown) => void) => {
            listeners.set(event, listener);
            return () => { listeners.delete(event); };
        },
        onConnected: () => () => {},
        sessionUpdate: (body: unknown) =>
            listeners.get('update')?.({ id: 'u-state', seq: 1, createdAt: 1, body }),
        messageUpdate: (message: SessionMessageV1) =>
            listeners.get('update')?.({ id: `u-rev-${message.seq}`, seq: 1, createdAt: 1, body: { t: 'message-updated', delivery: 'full', sid: 's', message } }),
        ephemeral: (data: unknown) => listeners.get('ephemeral')?.(data),
    };
}

describe('followSession hot-loop cost contracts', () => {
    it('caches unchanged agentState decryption across repeated identical update-session events', async () => {
        const wire = createMockConnection();
        const stop = new AbortController();
        const events: FollowedSessionEvent[] = [];
        const decryptRaw = vi.fn(async (ciphertext: string) => ({ decoded: ciphertext }));

        followSession({
            connection: wire,
            sessionId: 's',
            afterSeq: 0,
            content: {
                mode: 'e2ee',
                encryption: {
                    encryptRaw: async () => 'enc',
                    decryptRaw,
                },
            },
            signal: stop.signal,
            fetchPage: async () => ({ messages: [] }),
            onEvent: (event) => events.push(event),
            onError: (error) => { throw error; },
        });
        await tick();

        // 100 identical update-session ticks with the exact same agentState version + ciphertext.
        for (let i = 0; i < 100; i += 1) {
            wire.sessionUpdate({
                t: 'update-session',
                id: 's',
                agentState: { version: 5, value: 'ciphertext-v5' },
            });
        }
        await tick();

        // Now send a genuinely new agentState version + ciphertext.
        wire.sessionUpdate({
            t: 'update-session',
            id: 's',
            agentState: { version: 6, value: 'ciphertext-v6' },
        });
        await tick();

        const sessionEvents = events.filter((e) => e.kind === 'session-updated');
        expect(sessionEvents).toHaveLength(101);
        expect(sessionEvents[0]).toMatchObject({ agentState: { status: 'ready', value: { decoded: 'ciphertext-v5' } } });
        expect(sessionEvents[100]).toMatchObject({ agentState: { status: 'ready', value: { decoded: 'ciphertext-v6' } } });

        // Must decrypt v5 once and v6 once (2 total instead of 101).
        expect(decryptRaw).toHaveBeenCalledTimes(2);
        stop.abort();
    });

    it('drains a burst of stream deltas and out-of-order message revisions cleanly in order', async () => {
        const wire = createMockConnection();
        const stop = new AbortController();
        const events: FollowedSessionEvent[] = [];
        let releaseInitialFetch: (() => void) | undefined;

        followSession({
            connection: wire,
            sessionId: 's',
            afterSeq: 10,
            content: { mode: 'plain' },
            signal: stop.signal,
            fetchPage: async () => {
                await new Promise<void>((resolve) => { releaseInitialFetch = resolve; });
                return { messages: [] };
            },
            onEvent: (event) => events.push(event),
            onError: (error) => { throw error; },
        });
        await tick();

        // Queue out-of-order revisions and a burst of stream-segment deltas while initial drain is in flight.
        const revSeqs = [5, 2, 8, 1, 4, 3, 7, 6];
        for (const seq of revSeqs) {
            wire.messageUpdate({
                id: `m-${seq}`,
                seq,
                localId: null,
                content: { t: 'plain', v: { seq } },
                createdAt: 1,
                updatedAt: 2,
            });
        }
        for (let tickIdx = 1; tickIdx <= 200; tickIdx += 1) {
            wire.ephemeral({
                type: 'transcript-stream-segment-delta',
                sessionId: 's',
                message: {
                    localId: 'seg-1',
                    tick: tickIdx,
                    baseLength: tickIdx - 1,
                    content: { t: 'plain', v: { text: 'x' } },
                    createdAt: 1,
                    updatedAt: tickIdx,
                },
            });
        }
        releaseInitialFetch?.();
        await tick();

        const revEvents = events.filter((e): e is Extract<FollowedSessionEvent, { kind: 'message-updated' }> => e.kind === 'message-updated');
        expect(revEvents.map((e) => e.message.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        const streamEvents = events.filter((e) => e.kind === 'stream-segment');
        expect(streamEvents).toHaveLength(200);
        stop.abort();
    });
});
