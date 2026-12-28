import { describe, expect, it, vi } from 'vitest';

import { createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';
import { createCurrentSessionTranscriptPort } from '../createCurrentSessionTranscriptPort';
import { createStreamedTranscriptWriter } from './createStreamedTranscriptWriter';

describe('createStreamedTranscriptWriter offline custody', () => {
  function createUnavailableSession() {
    return createBasicSessionClientWithOverrides({
      enqueueAgentMessageCommitted: async () => {
        throw new Error('session transport is offline');
      },
    });
  }

  it('retries a withdrawn row under its original identity without reporting it as the answer', async () => {
    const stored = new Map<string, string>();
    let online = true;
    const writer = createStreamedTranscriptWriter({
      provider: 'pi',
      makeLocalId: () => 'assistant-segment',
      session: {
        async enqueueAgentMessageCommitted(_provider, body, options) {
          if (!online) throw new Error('session transport is offline');
          if (body.type === 'message') stored.set(options.localId, body.message);
          return { persisted: true, delivered: true };
        },
      },
    });
    const sidechainId = 'run';
    const sourceMessageId = 'first-attempt';
    writer.appendAssistantDelta('withdrawn half', { sidechainId, sourceMessageId });
    await writer.flushAll({ reason: 'tool-call-boundary', retainNamedForTurnEnd: true });
    expect(stored.get('assistant-segment')).toBe('withdrawn half');

    online = false;
    await expect(writer.finalizeSegment({
      kind: 'assistant', sidechainId, sourceMessageId, text: '', withdrawn: true,
    })).resolves.toMatchObject({ segments: [{ didDurablyFlush: false }] });
    online = true;
    await expect(writer.flushAll({ reason: 'turn-end' })).resolves.toMatchObject({
      assistant: { sawText: false },
      segments: [{ localId: 'assistant-segment', sawText: false, didDurablyFlush: true }],
    });
    expect(stored.get('assistant-segment')).toBe('');
  });

  it('retains a failed offline segment and retries the same identity after a real session attaches', async () => {
    const offline = createUnavailableSession();
    const enqueueAgentMessageCommitted = vi.fn(async () => ({
      persisted: true as const,
      delivered: false as const,
    }));
    const attached = {
      enqueueAgentMessageCommitted,
    };
    let currentSession = offline;
    const session = createCurrentSessionTranscriptPort(() => currentSession as any);
    const writer = createStreamedTranscriptWriter({
      provider: 'claude',
      session,
      makeLocalId: () => 'offline-segment-1',
    });

    writer.appendAssistantDelta('must survive reconnect');
    await expect(writer.flushAll({ reason: 'turn-end' })).resolves.toMatchObject({
      assistantRoot: { sawText: true, didDurablyFlush: false },
    });

    currentSession = attached as any;
    await expect(writer.flushAll({ reason: 'turn-end' })).resolves.toMatchObject({
      assistantRoot: { sawText: true, didDurablyFlush: true },
    });

    expect(enqueueAgentMessageCommitted).toHaveBeenCalledOnce();
    expect(enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'claude',
      { type: 'message', message: 'must survive reconnect' },
      expect.objectContaining({
        localId: 'offline-segment-1',
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    );
  });

  it('retains a failed terminal predecessor without absorbing or overwriting its successor', async () => {
    const offline = createUnavailableSession();
    const enqueueAgentMessageCommitted = vi.fn(async () => ({
      persisted: true as const,
      delivered: false as const,
    }));
    const attached = {
      enqueueAgentMessageCommitted,
    };
    let currentSession = offline;
    let nextLocalId = 0;
    const session = createCurrentSessionTranscriptPort(() => currentSession as any);
    const writer = createStreamedTranscriptWriter({
      provider: 'claude',
      session,
      makeLocalId: () => `offline-segment-${++nextLocalId}`,
    });

    writer.appendAssistantDelta('first turn');
    await expect(writer.flushAll({ reason: 'turn-end' })).resolves.toMatchObject({
      assistantRoot: { sawText: true, didDurablyFlush: false },
    });

    writer.appendAssistantDelta('second turn');
    currentSession = attached as any;
    await expect(writer.flushAll({ reason: 'turn-end' })).resolves.toMatchObject({
      assistantRoot: { sawText: true, didDurablyFlush: true },
    });

    expect(enqueueAgentMessageCommitted).toHaveBeenCalledTimes(2);
    expect(enqueueAgentMessageCommitted.mock.calls).toEqual([
      [
        'claude',
        { type: 'message', message: 'first turn' },
        expect.objectContaining({ localId: 'offline-segment-1' }),
      ],
      [
        'claude',
        { type: 'message', message: 'second turn' },
        expect.objectContaining({ localId: 'offline-segment-2' }),
      ],
    ]);
  });
});
