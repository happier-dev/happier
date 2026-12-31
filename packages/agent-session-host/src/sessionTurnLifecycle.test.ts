import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createSessionTurnLifecycle } from './sessionTurnLifecycle';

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
