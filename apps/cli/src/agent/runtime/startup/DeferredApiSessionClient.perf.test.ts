import { describe, expect, it, vi } from 'vitest';

import { DeferredApiSessionClient, type DeferredApiSessionTarget } from './DeferredApiSessionClient';

function createTargetStub(): Readonly<{ target: DeferredApiSessionTarget; flushedMessages: string[] }> {
  const flushedMessages: string[] = [];
  const target: DeferredApiSessionTarget = {
    sessionId: 'session-real',
    rpcHandlerManager: {
      registerHandler: () => undefined,
      invokeLocal: async () => ({}),
    },
    enqueueSessionEventCommitted: async (event) => {
      if (event && typeof event === 'object' && 'message' in event && typeof event.message === 'string') {
        flushedMessages.push(event.message);
      }
      return { persisted: true, delivered: true };
    },
    enqueueAgentMessageCommitted: async (_provider, body) => {
      const text = (body as { text?: string })?.text;
      if (typeof text === 'string') flushedMessages.push(text);
      return { persisted: true, delivered: true };
    },
    updateMetadata: () => undefined,
    updateAgentState: () => undefined,
    updateAgentStateRequestSettlement: async () => undefined,
    keepAlive: () => undefined,
    getMetadataSnapshot: () => null,
    getAgentStateSnapshot: () => null,
    waitForMetadataUpdate: async () => false,
    popPendingMessage: async () => false,
    peekPendingMessageQueueV2Count: async () => 0,
    discardPendingMessageQueueV2All: async () => 0,
    discardCommittedMessageLocalIds: async () => 0,
    setSessionRuntimeControls: () => undefined,
    flush: async () => undefined,
    close: async () => undefined,
  };
  return { target, flushedMessages };
}

describe('DeferredApiSessionClient buffer overflow cost contract', () => {
  it('evicts overflowed startup buffer entries in O(1) without Array.prototype.shift', async () => {
    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    try {
      const client = new DeferredApiSessionClient({
        placeholderSessionId: 'pending-1',
        limits: { maxEntries: 500, maxBytes: 10_000_000 },
      });

      const totalCalls = 3_000;
      const promises: Array<Promise<Readonly<{ persisted: boolean; delivered: boolean }>>> = [];
      for (let i = 0; i < totalCalls; i += 1) {
        promises.push(
          client.enqueueAgentMessageCommitted(
            'codex' as never,
            { type: 'message', text: `msg-${i}` } as never,
            { localId: `msg-${i}` } as never,
          ),
        );
      }

      expect(shiftSpy).not.toHaveBeenCalled();

      const stats = client.getBufferStats();
      expect(stats.entryCount).toBe(500);
      expect(stats.overflowed).toBe(true);

      const { target, flushedMessages } = createTargetStub();
      await client.attach(target);
      const outcomes = await Promise.all(promises);

      expect(client.getBufferStats().entryCount).toBe(0);
      expect(flushedMessages[0]).toContain('[startup-buffer-overflow]');
      const agentMessages = flushedMessages.filter((msg) => msg.startsWith('msg-'));
      expect(agentMessages).toHaveLength(500);
      expect(agentMessages[0]).toBe('msg-2500');
      expect(agentMessages[499]).toBe('msg-2999');
      expect(outcomes[0]).toEqual({ persisted: false, delivered: false });
      expect(outcomes[2499]).toEqual({ persisted: false, delivered: false });
      expect(outcomes[2500]).toEqual({ persisted: true, delivered: true });
      expect(outcomes[2999]).toEqual({ persisted: true, delivered: true });
    } finally {
      shiftSpy.mockRestore();
    }
  });

  it('evicts entries cleanly on maxBytes overflow and cancel() without Array.prototype.shift', async () => {
    const shiftSpy = vi.spyOn(Array.prototype, 'shift');
    try {
      const client = new DeferredApiSessionClient({
        placeholderSessionId: 'pending-2',
        limits: { maxEntries: 10_000, maxBytes: 400 },
      });

      const promises: Array<Promise<Readonly<{ persisted: boolean; delivered: boolean }>>> = [];
      for (let i = 0; i < 50; i += 1) {
        promises.push(
          client.enqueueAgentMessageCommitted(
            'codex' as never,
            { type: 'message', text: `byte-${i}` } as never,
            { localId: `byte-${i}` } as never,
          ),
        );
      }

      expect(shiftSpy).not.toHaveBeenCalled();
      expect(client.getBufferStats().overflowed).toBe(true);
      expect(client.getBufferStats().approxBytes).toBeLessThanOrEqual(400);

      client.cancel();
      const outcomes = await Promise.all(promises);
      expect(outcomes.every((outcome) => outcome.persisted === false && outcome.delivered === false)).toBe(true);
      expect(client.getBufferStats().entryCount).toBe(0);
      expect(client.getBufferStats().approxBytes).toBe(0);
    } finally {
      shiftSpy.mockRestore();
    }
  });
});
