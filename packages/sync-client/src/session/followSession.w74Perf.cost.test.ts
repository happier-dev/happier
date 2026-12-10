import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionMessageV1 } from '@happier-dev/protocol';
import { EphemeralUpdateSchema, UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { followSession, type FollowedSessionEvent } from './followSession.js';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const row = (seq: number): SessionMessageV1 => ({
  id: `m-${seq}`,
  seq,
  localId: null,
  content: { t: 'plain', v: { seq } },
  createdAt: 1,
  updatedAt: 1,
});

function createWire() {
  const listeners = new Map<string, (data: unknown) => void>();
  return {
    on: (event: string, listener: (data: unknown) => void) => {
      listeners.set(event, listener);
      return () => { listeners.delete(event); };
    },
    onConnected: () => () => {},
    update: (payload: unknown) => listeners.get('update')?.(payload),
    ephemeral: (payload: unknown) => listeners.get('ephemeral')?.(payload),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('followSession W74 hot-path cost contracts', () => {
  it('dequeues 200 buffered sequential live messages in O(1) without O(N^2) Map.keys() scans', async () => {
    const wire = createWire();
    const stop = new AbortController();
    const events: FollowedSessionEvent[] = [];
    let releaseInitialFetch: (() => void) | undefined;

    const follower = followSession({
      connection: wire,
      sessionId: 's',
      afterSeq: 0,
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

    for (let seq = 1; seq <= 200; seq += 1) {
      wire.update({
        id: `u-${seq}`,
        seq,
        createdAt: 1,
        body: { t: 'new-message', delivery: 'full', sid: 's', message: row(seq) },
      });
    }

    const keysSpy = vi.spyOn(Map.prototype, 'keys');
    releaseInitialFetch?.();
    await tick();

    expect(follower.lastSeq()).toBe(200);
    const liveCount = events.filter((e) => e.kind === 'messages' && e.source === 'live').length;
    expect(liveCount).toBe(200);
    expect(keysSpy.mock.calls.length).toBeLessThanOrEqual(2);
    stop.abort();
  });

  it('skips full Zod parsing on 400 unrelated account updates & ephemeral heartbeats while validating target session', async () => {
    const wire = createWire();
    const stop = new AbortController();
    const events: FollowedSessionEvent[] = [];
    const errors: unknown[] = [];

    const follower = followSession({
      connection: wire,
      sessionId: 's',
      afterSeq: 0,
      content: { mode: 'plain' },
      signal: stop.signal,
      fetchPage: async () => ({ messages: [] }),
      onEvent: (event) => events.push(event),
      onError: (error) => errors.push(error),
    });
    await tick();

    const updateParseSpy = vi.spyOn(UpdateContainerSchema, 'safeParse');
    const ephemeralParseSpy = vi.spyOn(EphemeralUpdateSchema, 'safeParse');

    for (let i = 0; i < 200; i += 1) {
      wire.update({
        id: `um-${i}`,
        seq: i + 1,
        createdAt: 1000 + i,
        body: i % 2 === 0
          ? { t: 'delete-session', sid: `other-${i}` }
          : { t: 'account-settings-changed', settingsVersion: i },
      });
      wire.ephemeral({
        type: i % 2 === 0 ? 'activity' : 'machine-activity',
        id: 'other',
        active: true,
        activeAt: 1000 + i,
      });
    }

    expect(updateParseSpy).toHaveBeenCalledTimes(0);
    expect(ephemeralParseSpy).toHaveBeenCalledTimes(0);
    expect(errors).toEqual([]);

    wire.update({
      id: 'u-real-1',
      seq: 1,
      createdAt: 1,
      body: { t: 'new-message', delivery: 'full', sid: 's', message: row(1) },
    });
    wire.ephemeral({
      type: 'transcript-stream-segment',
      sessionId: 's',
      message: {
        localId: 'seg-1',
        content: { t: 'plain', v: { text: 'ok' } },
        messageRole: null,
        tick: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    });
    await tick();

    expect(updateParseSpy).toHaveBeenCalledTimes(1);
    expect(ephemeralParseSpy).toHaveBeenCalledTimes(1);
    expect(follower.lastSeq()).toBe(1);
    expect(events.some((e) => e.kind === 'stream-segment')).toBe(true);
    stop.abort();
  });
});
