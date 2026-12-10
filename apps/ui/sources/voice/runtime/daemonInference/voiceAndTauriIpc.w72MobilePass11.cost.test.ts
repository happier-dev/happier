import { afterEach, describe, expect, it, vi } from 'vitest';

const base64Stats = vi.hoisted(() => ({
  encodeCalls: 0,
  decodeCalls: 0,
}));

vi.mock('@/encryption/base64', async (original) => {
  const actual = await original<typeof import('@/encryption/base64')>();
  return {
    ...actual,
    encodeBase64: (...args: Parameters<typeof actual.encodeBase64>) => {
      base64Stats.encodeCalls += 1;
      return actual.encodeBase64(...args);
    },
    decodeBase64: (...args: Parameters<typeof actual.decodeBase64>) => {
      base64Stats.decodeCalls += 1;
      return actual.decodeBase64(...args);
    },
  };
});

const tauriCoreState = vi.hoisted(() => ({
  shouldFail: false,
  invokeCalls: 0,
}));

vi.mock('@tauri-apps/api/core', () => ({
  get invoke() {
    if (tauriCoreState.shouldFail) {
      throw new Error('transient_tauri_core_load_failure');
    }
    return async (command: string, args?: Record<string, unknown>) => {
      tauriCoreState.invokeCalls += 1;
      return { kind: 'registered' };
    };
  },
}));

import { DaemonTtsController, toExactArrayBuffer } from './DaemonTtsController';
import { createTauriPluginNativeArtifactResourceRegistrar } from '@/sync/domains/plugins/availability/nativeArtifactResourceRegistrar.tauri';

describe('W72 Pass #11 — Voice TTS & Tauri Desktop IPC cost contracts', () => {
  afterEach(() => {
    base64Stats.encodeCalls = 0;
    base64Stats.decodeCalls = 0;
    tauriCoreState.shouldFail = false;
    tauriCoreState.invokeCalls = 0;
    delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('DaemonTtsController: toExactArrayBuffer uses native bytes.slice() (0 Uint8Array.from) and normalizeDaemonTtsOutput allocates 0 Sets', async () => {
    const backing = new Uint8Array(64);
    for (let i = 0; i < backing.length; i += 1) backing[i] = i & 0xff;
    const sub = backing.subarray(8, 40);

    const fromSpy = vi.spyOn(Uint8Array, 'from');
    const exact = toExactArrayBuffer(sub);
    expect(fromSpy).toHaveBeenCalledTimes(0);
    expect(exact.byteLength).toBe(32);
    expect(Array.from(new Uint8Array(exact))).toEqual(Array.from(sub));
    // Verify independence from backing buffer
    backing[8] = 0xff;
    expect(new Uint8Array(exact)[0]).toBe(8);

    const OriginalSet = globalThis.Set;
    let setAllocs = 0;
    const CountingSet = new Proxy(OriginalSet, {
      construct(target, args, newTarget) {
        setAllocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });

    let idx = 0;
    const segments = 6;
    const controller = new DaemonTtsController({
      client: {
        startSegmentedTts: async () => ({
          streamId: 's1',
          generation: 1,
          segmentCount: segments,
          next: async () => {
            if (idx >= segments) return { type: 'done' as const, streamId: 's1', generation: 1 };
            const current = idx++;
            return {
              type: 'segment' as const,
              streamId: 's1',
              generation: 1,
              segmentId: `seg-${current}`,
              segmentIndex: current,
              segmentCount: segments,
              text: 'hello',
              isLastSegment: current === segments - 1,
              bytes: new Uint8Array([1, 2, 3, 4]),
              output: { codec: 'wav' as const, mimeType: 'audio/wav' },
            };
          },
          ackSegment: async () => {},
          cancel: async () => {},
        }),
      },
      playAudioBytesWithStopper: async () => {},
    });

    globalThis.Set = CountingSet;
    try {
      await controller.speak({
        text: 'hello',
        packId: null,
        voiceId: null,
        speed: null,
        registerPlaybackStopper: () => () => {},
        onSpeaking: () => {},
      });
    } finally {
      globalThis.Set = OriginalSet;
    }
    // speakSegmented itself allocates 2 residency Sets + 1 in playback controller; normalizeDaemonTtsOutput adds 0 per segment (would be +7 without hoisting).
    expect(setAllocs).toBeLessThanOrEqual(4);
  });

  it('nativeArtifactResourceRegistrar.tauri: recovers after transient @tauri-apps/api/core load failure and routes encodeBase64 via @/encryption/base64', async () => {
    const registrar = createTauriPluginNativeArtifactResourceRegistrar();
    const registration = {
      token: 'tok',
      storagePartitionId: 'part',
      storage: {
        kind: 'currentLoad' as const,
        resources: [{
          resourceId: 'r1',
          digest: 'sha256:00',
          byteSize: 4,
          bytes: new Uint8Array([1, 2, 3, 4]),
        }],
      },
      policyTable: { version: 1 as const, routes: [] },
    } as Parameters<typeof registrar.register>[0];

    tauriCoreState.shouldFail = true;
    const first = await registrar.register(registration);
    expect(first.kind).toBe('unavailable');

    tauriCoreState.shouldFail = false;
    const second = await registrar.register(registration);
    expect(second.kind).toBe('registered');
    expect(base64Stats.encodeCalls).toBe(1);
  });
});
