import { describe, expect, it, vi } from 'vitest';

import type {
  AudioStreamFrameEvent,
  HappierAudioStreamNativeModule,
  HappierAudioStreamNativePlaybackModule,
} from './HappierAudioStreamNative.types';
import type { VoiceAudioSessionCoordinator } from './voiceAudioSessionCoordinator';
import { createVoicePcmCapture } from './voicePcmCapture';
import { createVoicePcmPlayback } from './voicePcmPlayback';

const FORMAT = { sampleRate: 16_000, channels: 1 as const, frameMs: 20 };

function createCaptureHarness() {
  let frameListener: ((event: AudioStreamFrameEvent) => void) | null = null;
  const nativeModule: HappierAudioStreamNativeModule = {
    start: vi.fn(async () => ({ streamId: 'stream-1' })),
    stop: vi.fn(async () => undefined),
    configureAudioSession: vi.fn(async ({ generation, configuration }) => ({
      generation,
      aecAvailable: true,
      aecActive: configuration.aec !== 'off',
      route: 'speaker',
    })),
    restoreAudioSession: vi.fn(async () => undefined),
    addListener: vi.fn((eventName, listener) => {
      if (eventName === 'audioFrame') frameListener = listener as (event: AudioStreamFrameEvent) => void;
      return {
        remove: () => {
          if (eventName === 'audioFrame') frameListener = null;
        },
      };
    }),
  };
  const sessionLease = {
    id: 'audio-lease',
    capabilities: { aecAvailable: true, aecActive: false, route: 'speaker' as const },
    release: vi.fn(async () => undefined),
  };
  const audioSessionCoordinator = {
    acquireForCapture: vi.fn(async (_request, startCapture: () => Promise<void>) => {
      await startCapture();
      return sessionLease;
    }),
    subscribe: vi.fn(() => ({ remove: vi.fn() })),
    getSnapshot: vi.fn(() => ({ capabilities: sessionLease.capabilities })),
  } as unknown as VoiceAudioSessionCoordinator;

  return {
    nativeModule,
    audioSessionCoordinator,
    emit: (event: AudioStreamFrameEvent) => frameListener?.(event),
  };
}

describe('W87 Mobile Voice Audio Native Cost Contracts', () => {
  it('avoids per-frame Promise chain allocation storm across 50Hz PCM capture frames while preserving FIFO ordering and backpressure', async () => {
    const harness = createCaptureHarness();
    const capture = createVoicePcmCapture({
      nativeModule: harness.nativeModule,
      audioSessionCoordinator: harness.audioSessionCoordinator,
    });

    const delivered: string[] = [];
    const lease = await capture.acquire({
      ownerId: 'w87-cost-subscriber',
      format: FORMAT,
      maxQueuedFrames: 8,
      onFrame: (frame) => {
        delivered.push(frame.pcm16leBase64);
      },
    });

    const originalThen = Promise.prototype.then;
    let promiseThenCalls = 0;
    Promise.prototype.then = function (this: Promise<unknown>, onFulfilled?: any, onRejected?: any) {
      promiseThenCalls += 1;
      return originalThen.call(this, onFulfilled, onRejected);
    } as typeof Promise.prototype.then;

    try {
      const frameCount = 400;
      for (let i = 1; i <= frameCount; i += 1) {
        harness.emit({
          streamId: lease.streamId,
          sampleRate: FORMAT.sampleRate,
          channels: FORMAT.channels,
          pcm16leBase64: `frame-${i}`,
        });
        if (i % 4 === 0) {
          await lease.waitForDrain();
        }
      }
      await lease.waitForDrain();
    } finally {
      Promise.prototype.then = originalThen;
    }

    // Old implementation chained .catch().then(async).catch().finally() per frame (>2000 Promise.then calls for 400 frames).
    // FIFO drain queue with sync fast-path keeps Promise.then hops proportional only to explicit waitForDrain calls (<= 250 vs > 2000).
    expect(delivered.length).toBe(400);
    expect(delivered[0]).toBe('frame-1');
    expect(delivered[399]).toBe('frame-400');
    expect(promiseThenCalls).toBeLessThanOrEqual(250);

    await lease.finish();
    await capture.dispose();
  });

  it('preserves async FIFO ordering, maxQueuedFrames backpressure, error isolation, and finish drain on FIFO queue', async () => {
    const harness = createCaptureHarness();
    const capture = createVoicePcmCapture({
      nativeModule: harness.nativeModule,
      audioSessionCoordinator: harness.audioSessionCoordinator,
    });

    const order: string[] = [];
    const errors: unknown[] = [];
    const drops: number[] = [];
    const resolvers: Array<() => void> = [];

    const lease = await capture.acquire({
      ownerId: 'w87-async-subscriber',
      format: FORMAT,
      maxQueuedFrames: 2,
      onDroppedFrames: (total) => drops.push(total),
      onError: (err) => errors.push(err),
      onFrame: async (frame) => {
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        order.push(frame.pcm16leBase64);
        if (frame.pcm16leBase64 === 'frame-2') throw new Error('frame_2_boom');
      },
    });

    for (let seq = 1; seq <= 4; seq += 1) {
      harness.emit({
        streamId: lease.streamId,
        sampleRate: FORMAT.sampleRate,
        channels: FORMAT.channels,
        pcm16leBase64: `frame-${seq}`,
      });
    }

    // maxQueuedFrames=2: frames 1 and 2 admitted, frames 3 and 4 dropped
    expect(drops).toEqual([1, 2]);
    while (resolvers.length === 0) await Promise.resolve();
    resolvers.shift()!();
    while (resolvers.length === 0) await Promise.resolve();
    resolvers.shift()!();
    await lease.waitForDrain();

    expect(order).toEqual(['frame-1', 'frame-2']);
    expect(errors).toHaveLength(1);
    await expect(lease.finish()).rejects.toThrow('frame_2_boom');
    await capture.dispose();
  });

  it('reuses a stable identity argument across playbackCursorMs and clearPlayback bridge calls', async () => {
    const cursorArgs: unknown[] = [];
    const clearArgs: unknown[] = [];
    const nativeModule = {
      start: vi.fn(async () => ({ streamId: 'stream-1' })),
      stop: vi.fn(async () => undefined),
      configureAudioSession: vi.fn(),
      restoreAudioSession: vi.fn(),
      addListener: vi.fn(() => ({ remove: vi.fn() })),
      startPlayback: vi.fn(async ({ streamId, generation }: { streamId: string; generation: number }) => ({ streamId, generation })),
      enqueuePlayback: vi.fn(() => ({ accepted: true, level: 0.4 })),
      clearPlayback: vi.fn((arg: unknown) => { clearArgs.push(arg); }),
      stopPlayback: vi.fn(async () => undefined),
      setPlaybackGain: vi.fn(),
      getPlaybackCursorMs: vi.fn((arg: unknown) => {
        cursorArgs.push(arg);
        return 120;
      }),
    } as unknown as HappierAudioStreamNativePlaybackModule;

    const playback = createVoicePcmPlayback({
      nativeModule,
      capture: {
        getSnapshot: () => ({ generation: 1, streamId: 'stream-1', subscriberCount: 1, format: FORMAT }),
      },
    });

    const lease = await playback.open({
      capture: { streamId: 'stream-1', generation: 1 },
      format: { sampleRate: 16_000, channels: 1 },
    });

    expect(lease.playbackCursorMs()).toBe(120);
    expect(lease.playbackCursorMs()).toBe(120);
    lease.clear();
    lease.clear();

    // Must reuse one immutable identity object instead of spreading { ...state.identity } on every native call.
    expect(cursorArgs[0]).toBe(cursorArgs[1]);
    expect(clearArgs[0]).toBe(clearArgs[1]);
    expect(cursorArgs[0]).toBe(clearArgs[0]);

    await lease.release();
    await playback.dispose();
  });
});
