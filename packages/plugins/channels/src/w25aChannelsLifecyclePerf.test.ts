import { describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginServices } from '@happier-dev/plugin-sdk';

import { MemoryCollection } from './testkit/memoryCollection.js';
import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
} from './collections.js';
import { createConversationOutwardDeliverySupervisorRuntime } from './outwardDeliverySupervisorRuntime.js';
import { selectSessionPullRequestRelations } from './sessionPullRequestRelations.js';

describe('W25-A Channels Core outward reply & PR relation cost contracts', () => {
  it('does not trigger delete-finalization scans on ordinary outbound delivery wakes when no deletes are pending', async () => {
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    const observedDeleteFinalizationFlags: boolean[] = [];

    const supervisor = createConversationOutwardDeliverySupervisorRuntime({
      reconciliationIntervalMs: 60_000,
      runCycle: async (input) => {
        observedDeleteFinalizationFlags.push(input.runDeleteFinalization ?? true);
        return { hasPendingDeletes: false };
      },
    });

    const controller = new AbortController();
    const context = {
      signal: controller.signal,
      services: {
        logger: { info: vi.fn(), warn: vi.fn() },
        actions: { execute: vi.fn() },
        sessions: { watch: () => ({ dispose() {} }), list: vi.fn(), get: vi.fn() },
        storage: {
          account: {
            collection: (def: { id: string }) =>
              def.id === CHANNEL_DELIVERIES_COLLECTION.id ? deliveries : state,
          },
        },
      },
    } as unknown as BackgroundServiceContext;

    const running = supervisor.run(context);
    try {
      await vi.waitFor(() => expect(observedDeleteFinalizationFlags).toHaveLength(1));
      expect(observedDeleteFinalizationFlags[0]).toBe(true); // Initial startup check

      // Simulate an ordinary foreign non-terminal outward delivery arrival (new outbound reply).
      await deliveries.put({
        id: 'delivery-reply-1',
        'record-kind': 'outwardDelivery',
        terminal: false,
        'retry-due-at': 100,
      }, { expectedRevision: 'absent' });

      await vi.waitFor(() => expect(observedDeleteFinalizationFlags).toHaveLength(2));
      // Before: true (ran full delete-finalization Collection scan on EVERY outbound reply!).
      // After: false when hasPendingDeletes is false.
      expect(observedDeleteFinalizationFlags[1]).toBe(false);
    } finally {
      controller.abort();
      await running.catch(() => {});
    }
  });

  it('skips targetedContributions provider snapshot read when a Session has 0 PR bindings', async () => {
    const state = new MemoryCollection();
    const observeForSelf = vi.fn(() => {
      throw new Error('Should not read provider snapshot when 0 PR bindings exist');
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        storage: {
          account: {
            collection: (def: { id: string }) => {
              if (def.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('unexpected collection');
              return state;
            },
          },
        } as unknown as PluginServices['storage'],
        targetedContributions: {
          observeForSelf,
        } as unknown as PluginServices['targetedContributions'],
      },
    } as unknown as Parameters<typeof selectSessionPullRequestRelations>[1];

    const selected = await selectSessionPullRequestRelations(
      { kind: 'readRelations', sessionId: 'session-ordinary-chat', credentialRef: null },
      context,
    );

    expect(selected.result).toEqual({ kind: 'relations', links: [] });
    // Before: called observeForSelf() BEFORE checking bindingRows.length === 0.
    // After: 0 provider snapshot reads on PR-free sessions.
    expect(observeForSelf).not.toHaveBeenCalled();
  });
});
