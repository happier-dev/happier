import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createSessionTurnLifecycle } from './sessionTurnLifecycle';

it('exposes foreground custody before waking its observer, including an unannounced handover that is cancelled', async () => {
    const active: boolean[] = [];
    const lifecycle = createSessionTurnLifecycle({
        session: { sessionId: 'session-1', enqueueSessionTurnMutation: vi.fn() },
        classifyTurnFailure: () => { throw new Error('not used'); },
        onActiveTurnChanged: () => { active.push(lifecycle.hasActiveTurn()); },
    });
    const first = lifecycle.beginHandedOverTurn('unannounced');
    expect(lifecycle.hasActiveTurn('unannounced')).toBe(true);
    first();
    expect(lifecycle.hasActiveTurn()).toBe(false);

    lifecycle.beginHandedOverTurn('announced');
    const event = { sessionId: 'session-1', turnId: 'announced', sequence: 1, emittedAtMs: 1 };
    lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-start', startedBy: 'provider' });
    lifecycle.observeRuntimeEvent({ ...event, kind: 'turn-complete', sequence: 2 });
    await lifecycle.drainHomeLifecycle();
    expect(active).toEqual([true, false, true, false]);
});

describe('session turn lifecycle helper ownership', () => {
    it('keeps terminal Turn publication alive when the helper owner throws', async () => {
        const enqueue = vi.fn();
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'session-1', enqueueSessionTurnMutation: enqueue },
            classifyTurnFailure: () => {
                throw new Error('not used');
            },
            readHelpersOut: () => {
                throw new Error('return owner unavailable');
            },
        });
        const event = (kind: 'turn-start' | 'turn-complete', sequence: number): AgentSessionRuntimeEvent => ({
            kind,
            sessionId: 'session-1',
            sequence,
            emittedAtMs: sequence,
            turnId: 'turn-1',
            ...(kind === 'turn-start' ? { startedBy: 'host' as const } : {}),
        } as AgentSessionRuntimeEvent);
        await lifecycle.confirmSessionOpened();
        lifecycle.observeRuntimeEvent(event('turn-start', 1));
        lifecycle.observeRuntimeEvent(event('turn-complete', 2));
        await lifecycle.drainHomeLifecycle();
        const complete = enqueue.mock.calls.map(([mutation]) => mutation).find(mutation => mutation.action === 'complete');
        expect(complete).toMatchObject({ action: 'complete', turnId: 'turn-1' });
        expect(complete).not.toHaveProperty('helpersOut');
    });
});
