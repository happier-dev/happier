import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { finishStartedConversationBinding } from './conversationStart.js';

describe('finishStartedConversationBinding parallel state lookup cost contract (W88-P6 W9)', () => {
  it('reads router binding row and connection row concurrently (2 -> 1 RTT) during conversation start recovery', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedIds: string[] = [];

    const stateCollection = {
      async get(id: string) {
        requestedIds.push(id);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 8));
        inFlight -= 1;
        return null;
      },
    };

    const context = {
      signal: new AbortController().signal,
      invokedAtMs: Date.now(),
      services: {
        storage: { account: { collection: () => stateCollection } },
      },
    } as unknown as PluginInvocationContext;

    const record = {
      custodyId: 'custody-w9',
      revision: 1,
      obligation: {
        connectionId: 'conn-w9',
        bindingId: 'router-w9',
        source: { kind: 'conversationStart', sessionId: 'sess-w9' },
        newThread: { title: 'Brief', recipients: ['user-1'] },
      },
      custody: {
        state: 'delivered', threadBindingPending: true,
        endpoint: { kind: 'thread', audience: 'shared', id: 'thread-1', parentId: 'parent-1' },
      },
    } as never;

    const finished = await finishStartedConversationBinding({
      record,
      store: {} as never,
      context,
    });

    expect(finished).toBe(false);
    expect(requestedIds.sort()).toEqual(['conn-w9', 'router-w9']);
    expect(maxInFlight).toBe(2);
  });
});
