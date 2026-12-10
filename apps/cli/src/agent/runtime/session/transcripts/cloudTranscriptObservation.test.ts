import { expect, it, vi } from 'vitest';

import type { RuntimeTranscriptProjectionSession } from './projectRuntimeTranscriptEvent';

it.each(['turn-complete', 'turn-failed'] as const)('holds the cursor and correlated %s until the whole replay is durable', async (kind) => {
    const { createCloudTranscriptObservation } = await import('./cloudTranscriptObservation');
    const delivered: string[] = [];
    let deliveryReady = false;
    const session: RuntimeTranscriptProjectionSession = {
        sessionId: 'host-session',
        enqueueAgentMessageCommitted: async (_provider, body, options) => {
            if (body.type !== 'message') throw new Error('Expected assistant text');
            if (body.message === 'second' && !deliveryReady) return { persisted: false, delivered: false };
            delivered.push(options.localId);
            return { persisted: true, delivered: true, committedSequence: delivered.length };
        },
    };
    const identity = { turnId: 'host-turn', sessionId: session.sessionId, sequence: 3, emittedAtMs: 1 };
    const terminalTurn = kind === 'turn-failed'
        ? { ...identity, kind, diagnostic: { code: 'vendor_turn_failed', severity: 'error' as const } }
        : { ...identity, kind };
    const observeTerminalTurn = vi.fn(() => {
        expect(delivered).toHaveLength(2);
    });
    const readCloudTranscript = vi.fn(async ({ after }: { after: string | null }) => ({
        status: 'replay' as const,
        events: after ? [] : ['first', 'second'].map((text, index) => ({
            kind: 'transcript-message-committed' as const, role: 'assistant' as const, sequence: index + 1,
            sessionId: session.sessionId, messageId: text, text, emittedAtMs: 1,
        })),
        nextCursor: 'provider-receipt',
        ...(after ? {} : { terminalTurn }),
    }));
    const lifetime = new AbortController();
    const observe = createCloudTranscriptObservation({
        session, provider: 'declarative-cloud', readCloudTranscript, lifetime: lifetime.signal, observeTerminalTurn,
    });

    await expect(observe()).resolves.toMatchObject({ status: 'unavailable' });
    expect(delivered).toHaveLength(1);
    expect(observeTerminalTurn).not.toHaveBeenCalled();
    deliveryReady = true;
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    expect(new Set(delivered).size).toBe(2);
    expect(delivered).toHaveLength(2);
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    expect(readCloudTranscript.mock.calls.map(([request]) => request.after)).toEqual([null, null, 'provider-receipt']);
    expect(observeTerminalTurn).toHaveBeenCalledExactlyOnceWith(terminalTurn);
});

it('keeps the existing live tool rows when replay has the same vendor IDs without the host Turn', async () => {
    const [{ createCloudTranscriptObservation }, { projectRuntimeTranscriptEvent }] = await Promise.all([
        import('./cloudTranscriptObservation'), import('./projectRuntimeTranscriptEvent'),
    ]);
    const delivered: string[] = [];
    const session: RuntimeTranscriptProjectionSession = {
        sessionId: 'host-session',
        enqueueAgentMessageCommitted: async (_provider, _body, options) => {
            delivered.push(options.localId);
            return { persisted: true, delivered: true, committedSequence: delivered.length };
        },
    };
    const identity = { sessionId: session.sessionId, toolCallId: 'vendor-tool', emittedAtMs: 1 };
    const events = [
        { ...identity, kind: 'tool-call', sequence: 1, toolName: 'Read', input: { path: 'package.json' } },
        { ...identity, kind: 'tool-result', sequence: 2, output: 'finished' },
    ] as const;
    const provider = 'declarative-cloud';
    const observe = createCloudTranscriptObservation({
        session, provider, lifetime: new AbortController().signal,
        readCloudTranscript: async () => ({ status: 'replay', events, nextCursor: 'vendor-cursor' }),
        observeTerminalTurn: () => { throw new Error('Tool replay has no terminal Turn'); },
    });

    for (const event of events) {
        await expect(projectRuntimeTranscriptEvent({ session, provider, event: { ...event, turnId: 'host-turn' } }))
            .resolves.toMatchObject({ projected: true });
    }
    expect(new Set(delivered).size).toBe(2);
    await expect(observe()).resolves.toEqual({ status: 'observed' });
    expect(delivered).toHaveLength(2);
});
