import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, waitForTestEvent } from '@/dev/testkit';
import { createNativeVoicePcmCaptureHarness } from '@/dev/testkit/harness/nativeVoicePcmCapture';
import { createVoiceEncodedAudioNativeBoundary } from '@/dev/testkit/harness/voiceEncodedAudioNativeBoundary';
import { getSharedVoiceAudioSessionCoordinator } from '@happier-dev/audio-stream-native';

const platformOsMock = vi.hoisted(() => ({ value: 'web' as 'web' | 'ios' | 'android' }));
const audioSession = createNativeVoicePcmCaptureHarness();
const encodedNative = createVoiceEncodedAudioNativeBoundary();
const nativeSdk = encodedNative.nativeModule(audioSession.nativeModule);

vi.mock('expo-modules-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('expo-modules-core')>();
  return { ...actual, requireOptionalNativeModule: (name: string) =>
    name === 'HappierAudioStreamNative' ? nativeSdk : actual.requireOptionalNativeModule(name) };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                    Platform: {
                        get OS() {
                            return platformOsMock.value;
                        },
                    },
                }
    );
});

import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import { createVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { resetWebAudioContextForTests } from '@/voice/output/webAudioContext';
import { createVoicePlaybackController } from '@/voice/runtime/playback/VoicePlaybackController';
import { voiceRuntimeLevelStore } from '@/voice/runtime/levels/voiceRuntimeLevelStore';
import {
  getVoiceQaOutputTapSnapshot,
  resetVoiceQaOutputTapForTests,
  setVoiceQaOutputTapEnabled,
  subscribeToVoiceQaOutputTap,
} from '@/voice/qa/voiceQaOutputTap';

const realURL = globalThis.URL;
const realCreateObjectURLDescriptor = Object.getOwnPropertyDescriptor(realURL, 'createObjectURL');
const realRevokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(realURL, 'revokeObjectURL');
const realAudio = (globalThis as typeof globalThis & { Audio?: unknown }).Audio;
const realAudioContext = (globalThis as typeof globalThis & { AudioContext?: unknown }).AudioContext;
const realExpoPublicDebug = process.env.EXPO_PUBLIC_DEBUG;

function restoreUrlHelper(
    name: 'createObjectURL' | 'revokeObjectURL',
    descriptor: PropertyDescriptor | undefined,
): void {
    if (descriptor) {
        Object.defineProperty(realURL, name, descriptor);
        return;
    }
    delete (realURL as unknown as Record<string, unknown>)[name];
}

function stubBlobUrlHelpers(input: Readonly<{
    createObjectURL: (value: Blob | MediaSource) => string;
    revokeObjectURL: (url: string) => void;
}>): void {
    Object.defineProperty(realURL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: input.createObjectURL,
    });
    Object.defineProperty(realURL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: input.revokeObjectURL,
    });
}

afterAll(async () => { await getSharedVoiceAudioSessionCoordinator()?.dispose(); await audioSession.coordinator.dispose(); });

afterEach(async () => {
    encodedNative.start.mockClear();
    encodedNative.stop.mockClear();
    encodedNative.setPaused.mockClear();
    resetWebAudioContextForTests();
    platformOsMock.value = 'web';
    (globalThis as typeof globalThis & { URL: typeof URL }).URL = realURL;
    restoreUrlHelper('createObjectURL', realCreateObjectURLDescriptor);
    restoreUrlHelper('revokeObjectURL', realRevokeObjectURLDescriptor);
    (globalThis as typeof globalThis & { Audio?: unknown }).Audio = realAudio;
    (globalThis as typeof globalThis & { AudioContext?: unknown }).AudioContext = realAudioContext;
    process.env.EXPO_PUBLIC_DEBUG = realExpoPublicDebug;
    resetVoiceQaOutputTapForTests();
    vi.restoreAllMocks();
});

describe('playAudioBytesWithStopper (web)', () => {
  it('retains the HTML media error code through the published Voice cause', async () => {
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    const revokeObjectURL = vi.fn();
    stubBlobUrlHelpers({ createObjectURL: vi.fn(() => 'blob:media-error'), revokeObjectURL });
    (globalThis as unknown as { Audio?: unknown }).Audio = function AudioMock() {
      return {
        error: { code: 3, message: 'private media URL' },
        onended: null,
        onerror: null as (() => void) | null,
        pause: vi.fn(),
        play() { this.onerror?.(); return Promise.resolve(); },
      };
    };
    const error = await playAudioBytesWithStopper({ bytes: new ArrayBuffer(4), format: 'wav',
      registerPlaybackStopper: createVoicePlaybackController().registerStopper }).catch((cause: unknown) => cause);
    expect(createVoiceMachineError({ kind: 'tts_failed', reason: 'tts_failed', cause: error }))
      .toMatchObject({ failureCause: { phase: 'voice.playback', nativeErrorCode: '3' } });
    expect(JSON.stringify(error)).not.toContain('private media URL');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:media-error');
  });
  it('does not start HTML audio when a stale attempt is rejected during registration', async () => {
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:stale-attempt'),
      revokeObjectURL: vi.fn(),
    });
    const play = vi.fn(async () => {});
    const onPlaybackStarted = vi.fn();
    (globalThis as unknown as { Audio?: unknown }).Audio = function AudioMock() {
      return {
        pause: vi.fn(),
        play,
        onended: null,
        onerror: null,
      };
    };
    const controller = createVoicePlaybackController();
    const staleAttempt = controller.registerStopper.captureAttempt?.() ?? controller.registerStopper;
    controller.interrupt();

    await playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: staleAttempt,
      onPlaybackStarted,
    });

    expect(play).not.toHaveBeenCalled();
    expect(onPlaybackStarted).not.toHaveBeenCalled();
  });

  it('revokes a created HTML-audio object URL when audio construction throws', async () => {
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    const revokeObjectURL = vi.fn();
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:audio-construction-failure'),
      revokeObjectURL,
    });
    (globalThis as unknown as { Audio?: unknown }).Audio = function AudioMock() {
      throw new Error('audio construction failed');
    };

    await expect(playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: () => () => {},
    })).rejects.toThrow('audio construction failed');

    expect(revokeObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:audio-construction-failure');
  });

  it('scans the currently playing WebAudio window only while output levels have subscribers', async () => {
    vi.useFakeTimers();
    const sourceActivity = vi.fn();
    const unsubscribeActivity = voiceRuntimeLevelStore.subscribeSourceActivity(sourceActivity);
    const unsubscribeInput = voiceRuntimeLevelStore.subscribe('input', () => {});
    let unsubscribeOutput = () => {};
    const playbackStopper: { current: (() => void) | null } = { current: null };
    try {
      const samples = new Float32Array(400);
      samples.fill(1, 0, 100);
      const getChannelData = vi.fn(() => samples);
      let currentTime = 0;
      let endedHandler: (() => void) | null = null;
      class WindowedMeterAudioContext {
        destination = {};
        get currentTime() { return currentTime; }
        async resume() {}
        async decodeAudioData() {
          return {
            duration: 0.4,
            length: samples.length,
            numberOfChannels: 1,
            sampleRate: 1_000,
            getChannelData,
          } as unknown as AudioBuffer;
        }
        createBufferSource() {
          return {
            buffer: null,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            set onended(value: (() => void) | null) { endedHandler = value; },
            get onended() { return endedHandler; },
          } as unknown as AudioBufferSourceNode;
        }
      }
      (globalThis as unknown as { AudioContext?: unknown }).AudioContext = WindowedMeterAudioContext;
      const playback = playAudioBytesWithStopper({
        bytes: new ArrayBuffer(4),
        format: 'wav',
        registerPlaybackStopper: (stopper) => {
          playbackStopper.current = stopper;
          return () => {};
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(300);
      expect(getChannelData).not.toHaveBeenCalled();
      expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: true });
      expect(sourceActivity).toHaveBeenCalledExactlyOnceWith({ inputSourceActive: false, outputSourceActive: true });

      unsubscribeOutput = voiceRuntimeLevelStore.subscribe('output', () => {});
      expect(getChannelData).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      expect(getChannelData).toHaveBeenCalledTimes(1);
      expect(voiceRuntimeLevelStore.getSnapshot().outputLevel).toBeGreaterThan(0);

      currentTime = 0.15;
      await vi.advanceTimersByTimeAsync(100);
      expect(getChannelData).toHaveBeenCalledTimes(2);
      expect(voiceRuntimeLevelStore.getSnapshot().outputLevel).toBe(0);

      unsubscribeOutput();
      await vi.advanceTimersByTimeAsync(300);
      expect(getChannelData).toHaveBeenCalledTimes(2);
      expect(sourceActivity).toHaveBeenCalledTimes(1);

      if (!playbackStopper.current) throw new Error('Expected playback stopper');
      playbackStopper.current();
      await playback;
      expect(sourceActivity).toHaveBeenLastCalledWith({ inputSourceActive: false, outputSourceActive: false });
    } finally {
      playbackStopper.current?.();
      unsubscribeOutput();
      unsubscribeInput();
      unsubscribeActivity();
      vi.useRealTimers();
    }
  });

  it('starts zero output meter intervals when unsubscribed and tears down the interval when the last subscriber detaches', async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    let unsubscribeA = () => {};
    let unsubscribeB = () => {};
    const playbackStopper: { current: (() => void) | null } = { current: null };
    try {
      const samples = new Float32Array(600);
      samples.fill(0.8, 0, 300);
      const getChannelData = vi.fn(() => samples);
      let currentTime = 0;
      class GatedTimerAudioContext {
        destination = {};
        get currentTime() { return currentTime; }
        async resume() {}
        async decodeAudioData() {
          return {
            duration: 0.6,
            length: samples.length,
            numberOfChannels: 1,
            sampleRate: 1_000,
            getChannelData,
          } as unknown as AudioBuffer;
        }
        createBufferSource() {
          return {
            buffer: null,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            onended: null,
          } as unknown as AudioBufferSourceNode;
        }
      }
      (globalThis as unknown as { AudioContext?: unknown }).AudioContext = GatedTimerAudioContext;

      const playback = playAudioBytesWithStopper({
        bytes: new ArrayBuffer(4),
        format: 'wav',
        registerPlaybackStopper: (stopper) => {
          playbackStopper.current = stopper;
          return () => {};
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(500);

      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(getChannelData).not.toHaveBeenCalled();
      expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: true });

      unsubscribeA = voiceRuntimeLevelStore.subscribe('output', () => {});
      unsubscribeB = voiceRuntimeLevelStore.subscribe('output', () => {});
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(100);
      expect(getChannelData).toHaveBeenCalledTimes(1);
      expect(voiceRuntimeLevelStore.getSnapshot().outputLevel).toBeGreaterThan(0);

      // Detaching one of two subscribers keeps the active meter running.
      unsubscribeA();
      unsubscribeA = () => {};
      expect(clearIntervalSpy).not.toHaveBeenCalled();
      currentTime = 0.1;
      await vi.advanceTimersByTimeAsync(100);
      expect(getChannelData).toHaveBeenCalledTimes(2);

      // Detaching the last subscriber immediately tears down the interval.
      unsubscribeB();
      unsubscribeB = () => {};
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(500);
      expect(getChannelData).toHaveBeenCalledTimes(2);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      if (!playbackStopper.current) throw new Error('Expected playback stopper');
      playbackStopper.current();
      await playback;
      expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: false });
    } finally {
      playbackStopper.current?.();
      unsubscribeA();
      unsubscribeB();
      vi.useRealTimers();
    }
  });

  it('uses WebAudio when available', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    stubBlobUrlHelpers({ createObjectURL, revokeObjectURL });
    const onPlaybackStarted = vi.fn();

    const audioCtor = vi.fn();
    (globalThis as any).Audio = audioCtor;

    let endedHandler: (() => void) | null = null;
    const stop = vi.fn(() => {
      if (endedHandler) endedHandler();
    });

    class FakeAudioBufferSourceNode {
      onended: (() => void) | null = null;
      connect() {}
      disconnect() {}
      start() {
        // let the test drive completion via onended
      }
      stop() {
        stop();
      }
    }

    class FakeAudioContext {
      state: 'suspended' | 'running' = 'suspended';
      destination = {};
      async resume() {
        this.state = 'running';
      }
      async decodeAudioData(_buf: ArrayBuffer) {
        return {
          duration: 0.1,
          numberOfChannels: 1,
          getChannelData: () => new Float32Array([0.5, -0.5]),
        } as any;
      }
      createBufferSource() {
        const node = new FakeAudioBufferSourceNode();
        Object.defineProperty(node, 'onended', {
          get() {
            return endedHandler;
          },
          set(v) {
            endedHandler = v;
          },
        });
        return node as any;
      }
    }

    (globalThis as any).AudioContext = FakeAudioContext;

    let registeredStopper: (() => void) | null = null;
    const registerPlaybackStopper = (s: () => void) => {
      registeredStopper = s;
      return () => {};
    };

    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'wav',
      registerPlaybackStopper,
      onPlaybackStarted,
    });

    expect(typeof registeredStopper).toBe('function');
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(audioCtor).not.toHaveBeenCalled();

    await waitForTestEvent(notify => voiceRuntimeLevelStore.subscribe('output', notify), voiceRuntimeLevelStore.getSnapshot,
      snapshot => snapshot.outputLevel > 0);
    expect(onPlaybackStarted).toHaveBeenCalledTimes(1);
    expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({ outputSourceActive: true });
    expect(voiceRuntimeLevelStore.getSnapshot().outputLevel).toBeGreaterThan(0);
    if (!endedHandler) throw new Error('Expected onended to be set');
    const onEnded: () => void = endedHandler;
    onEnded();
    await promise;
    expect(voiceRuntimeLevelStore.getSnapshot()).toMatchObject({ outputLevel: 0, outputSourceActive: false });
  });

  it('captures the canonical web sink artifact without letting QA observers break playback', async () => {
    process.env.EXPO_PUBLIC_DEBUG = '1';
    setVoiceQaOutputTapEnabled(true);
    subscribeToVoiceQaOutputTap(() => {
      throw new Error('qa_observer_failed');
    });

    let endedHandler: (() => void) | null = null;
    (globalThis as any).AudioContext = undefined;
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:qa-output'),
      revokeObjectURL: vi.fn(),
    });
    (globalThis as any).Audio = function AudioMock() {
      return {
        pause: vi.fn(),
        play: vi.fn(async () => {}),
        set onended(value: (() => void) | null) {
          endedHandler = value;
        },
        get onended() {
          return endedHandler;
        },
        onerror: null,
      };
    } as any;

    const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer;
    const playback = playAudioBytesWithStopper({
      bytes,
      format: 'wav',
      registerPlaybackStopper: () => () => {},
    });

    await waitForTestEvent(subscribeToVoiceQaOutputTap, getVoiceQaOutputTapSnapshot,
      snapshot => snapshot.artifact?.lifecycle === 'playing');
    expect(getVoiceQaOutputTapSnapshot().artifact?.lifecycle).toBe('playing');
    expect(getVoiceQaOutputTapSnapshot().artifact?.bytesBase64).toBe('UklGRgECAwQ=');
    if (!endedHandler) throw new Error('Expected web completion handler');
    (endedHandler as () => void)();
    await playback;

    expect(getVoiceQaOutputTapSnapshot().artifact?.lifecycle).toBe('completed');
  });

  it('marks a canonical WebAudio artifact cancelled when its registered stopper runs', async () => {
    process.env.EXPO_PUBLIC_DEBUG = '1';
    setVoiceQaOutputTapEnabled(true);
    let registeredStopper: (() => void) | null = null;
    class FakeAudioContext {
      destination = {};
      async resume() {}
      async decodeAudioData() {
        return { duration: 1 } as AudioBuffer;
      }
      createBufferSource() {
        return {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null,
        } as unknown as AudioBufferSourceNode;
      }
    }
    (globalThis as any).AudioContext = FakeAudioContext;

    const playback = playAudioBytesWithStopper({
      bytes: new Uint8Array([82, 73, 70, 70]).buffer,
      format: 'wav',
      registerPlaybackStopper: (stopper) => {
        registeredStopper = stopper;
        return () => {};
      },
    });
    await waitForTestEvent(subscribeToVoiceQaOutputTap, getVoiceQaOutputTapSnapshot,
      snapshot => snapshot.artifact?.lifecycle === 'playing');
    expect(getVoiceQaOutputTapSnapshot().artifact?.lifecycle).toBe('playing');
    if (!registeredStopper) throw new Error('Expected playback stopper');
    (registeredStopper as () => void)();
    await playback;

    expect(getVoiceQaOutputTapSnapshot().artifact?.lifecycle).toBe('cancelled');
  });

  it('captures canonical WebAudio bytes before decodeAudioData detaches its input buffer', async () => {
    process.env.EXPO_PUBLIC_DEBUG = '1';
    setVoiceQaOutputTapEnabled(true);
    let endedHandler: (() => void) | null = null;
    class DetachingAudioContext {
      destination = {};
      async resume() {}
      async decodeAudioData(bytes: ArrayBuffer) {
        structuredClone(bytes, { transfer: [bytes] });
        return { duration: 0.2 } as AudioBuffer;
      }
      createBufferSource() {
        return {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          set onended(value: (() => void) | null) {
            endedHandler = value;
          },
          get onended() {
            return endedHandler;
          },
        } as unknown as AudioBufferSourceNode;
      }
    }
    (globalThis as any).AudioContext = DetachingAudioContext;

    const playback = playAudioBytesWithStopper({
      bytes: new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer,
      format: 'wav',
      registerPlaybackStopper: () => () => {},
    });
    await waitForTestEvent(subscribeToVoiceQaOutputTap, getVoiceQaOutputTapSnapshot,
      snapshot => snapshot.artifact?.lifecycle === 'playing');
    expect(getVoiceQaOutputTapSnapshot().artifact).toMatchObject({
        originalByteLength: 8,
        capturedByteLength: 8,
        bytesBase64: 'UklGRgECAwQ=',
        lifecycle: 'playing',
    });
    if (!endedHandler) throw new Error('Expected WebAudio completion handler');
    (endedHandler as () => void)();
    await playback;
  });

  it('passes caller bytes directly and skips ctx.resume when QA output tap is disabled and AudioContext is running', async () => {
    setVoiceQaOutputTapEnabled(false);
    const resume = vi.fn(async () => {});
    let decodedInput: ArrayBuffer | null = null;
    class RunningAudioContext {
      state = 'running';
      destination = {};
      resume = resume;
      async decodeAudioData(bytes: ArrayBuffer) {
        decodedInput = bytes;
        return { duration: 0.1 } as AudioBuffer;
      }
      createBufferSource() {
        const source = {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(() => {
            queueMicrotask(() => source.onended?.());
          }),
          stop: vi.fn(),
          onended: null as (() => void) | null,
        };
        return source as unknown as AudioBufferSourceNode;
      }
    }
    (globalThis as any).AudioContext = RunningAudioContext;

    const inputBytes = new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6]).buffer;
    await playAudioBytesWithStopper({
      bytes: inputBytes,
      format: 'wav',
      registerPlaybackStopper: () => () => {},
    });

    expect(resume).toHaveBeenCalledTimes(0);
    expect(decodedInput).toBe(inputBytes);
  });

  it('registers a stopper and resolves when playback finishes', async () => {
    (globalThis as any).AudioContext = undefined;
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    stubBlobUrlHelpers({ createObjectURL, revokeObjectURL });

    let endedHandler: (() => void) | null = null;
    const pause = vi.fn();
    const play = vi.fn(() => Promise.resolve());

    (globalThis as any).Audio = function AudioMock(_url: string) {
      return {
        pause,
        play,
        set onended(cb: any) {
          endedHandler = cb;
        },
        get onended() {
          return endedHandler;
        },
        onerror: null,
      };
    } as any;

    let registeredStopper: (() => void) | null = null;
    let cleared = false;
    const registerPlaybackStopper = (stopper: () => void) => {
      registeredStopper = stopper;
      return () => {
        cleared = true;
      };
    };

    const promise = playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper,
    });

    expect(typeof registeredStopper).toBe('function');
    expect(play).toHaveBeenCalledTimes(1);

    if (!endedHandler) {
      throw new Error('Expected audio ended handler to be registered');
    }
    (endedHandler as unknown as () => void)();

    await promise;

    expect(pause).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
    expect(cleared).toBe(true);
  });

  it('pauses retained HTML audio for a speech candidate and resumes it after a false alarm', async () => {
    (globalThis as any).AudioContext = undefined;
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:candidate'),
      revokeObjectURL: vi.fn(),
    });
    const endedHandler = { current: null as (() => void) | null };
    const pause = vi.fn();
    const firstPlay = createDeferred<void>();
    const resumed = createDeferred<void>();
    const play = vi.fn(async () => {}).mockImplementationOnce(async () => { firstPlay.resolve(); })
      .mockImplementationOnce(async () => { resumed.resolve(); });
    (globalThis as any).Audio = function AudioMock() {
      return {
        pause,
        play,
        set onended(cb: (() => void) | null) { endedHandler.current = cb; },
        get onended() { return endedHandler.current; },
        onerror: null,
      };
    } as any;

    const controller = createVoicePlaybackController();
    const playback = playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: controller.registerStopper,
    });
    await firstPlay.promise;
    expect(play).toHaveBeenCalledTimes(1);

    expect(controller.beginInterruptionCandidate()).toBe('retained');
    expect(pause).toHaveBeenCalledTimes(1);
    controller.resolveInterruptionCandidate('false_alarm');
    await resumed.promise;
    expect(play).toHaveBeenCalledTimes(2);

    if (!endedHandler.current) throw new Error('Expected audio ended handler');
    endedHandler.current();
    await playback;
  });

  it('retains a WebAudio candidate that arrives while decoding and starts only after a false alarm', async () => {
    let resolveDecode!: (buffer: AudioBuffer) => void;
    const decoding = createDeferred<void>();
    const started = createDeferred<void>();
    let endedHandler: (() => void) | null = null;
    const start = vi.fn(() => { started.resolve(); });
    class DeferredDecodeAudioContext {
      destination = {};
      currentTime = 0;
      async resume() {}
      decodeAudioData() {
        return new Promise<AudioBuffer>((resolve) => { resolveDecode = resolve; decoding.resolve(); });
      }
      createBufferSource() {
        return {
          buffer: null,
          connect: vi.fn(), disconnect: vi.fn(), stop: vi.fn(), start,
          set onended(value: (() => void) | null) { endedHandler = value; },
          get onended() { return endedHandler; },
        } as unknown as AudioBufferSourceNode;
      }
    }
    (globalThis as any).AudioContext = DeferredDecodeAudioContext;
    const controller = createVoicePlaybackController();
    const playback = playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: controller.registerStopper,
    });
    await decoding.promise;
    expect(resolveDecode).toBeTypeOf('function');
    expect(controller.beginInterruptionCandidate()).toBe('retained');
    resolveDecode({ duration: 1 } as AudioBuffer);
    await Promise.resolve();
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();

    controller.resolveInterruptionCandidate('false_alarm');
    await started.promise;
    expect(start).toHaveBeenCalledTimes(1);
    if (!endedHandler) throw new Error('Expected WebAudio completion handler');
    (endedHandler as () => void)();
    await playback;
  });

  it('calls onPlaybackStarted after Audio.play() resolves', async () => {
    (globalThis as any).AudioContext = undefined;
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:mock'),
      revokeObjectURL: vi.fn(),
    });

    let endedHandler: (() => void) | null = null;
    let resolvePlay!: () => void;
    const play = vi.fn(() => new Promise<void>((resolve) => {
      resolvePlay = resolve;
    }));
    const started = createDeferred<void>();
    const onPlaybackStarted = vi.fn(() => { started.resolve(); });

    (globalThis as any).Audio = function AudioMock(_url: string) {
      return {
        pause: vi.fn(),
        play,
        set onended(cb: any) {
          endedHandler = cb;
        },
        get onended() {
          return endedHandler;
        },
        onerror: null,
      };
    } as any;

    const promise = playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: () => () => {},
      onPlaybackStarted,
    });

    expect(onPlaybackStarted).not.toHaveBeenCalled();
    resolvePlay();
    await started.promise;
    expect(onPlaybackStarted).toHaveBeenCalledTimes(1);
    const notifyEnded = endedHandler as (() => void) | null;
    if (!notifyEnded) {
      throw new Error('Expected audio ended handler to be registered');
    }
    notifyEnded();
    await promise;
  });

  it('does not report HTML playback started when stop wins before Audio.play() resolves', async () => {
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = undefined;
    stubBlobUrlHelpers({
      createObjectURL: vi.fn(() => 'blob:stopped-before-play'),
      revokeObjectURL: vi.fn(),
    });
    let resolvePlay!: () => void;
    const playEntered = createDeferred<void>();
    const play = vi.fn(() => new Promise<void>((resolve) => {
      resolvePlay = resolve;
      playEntered.resolve();
    }));
    const onPlaybackStarted = vi.fn();
    (globalThis as unknown as { Audio?: unknown }).Audio = function AudioMock() {
      return {
        pause: vi.fn(),
        play,
        onended: null,
        onerror: null,
      };
    };
    let registeredStopper: (() => void) | null = null;
    const playback = playAudioBytesWithStopper({
      bytes: new ArrayBuffer(4),
      format: 'wav',
      registerPlaybackStopper: (stopper) => {
        registeredStopper = stopper;
        return () => {};
      },
      onPlaybackStarted,
    });
    await playEntered.promise;
    expect(play).toHaveBeenCalledTimes(1);

    const stopPlayback = registeredStopper as (() => void) | null;
    if (!stopPlayback) throw new Error('Expected playback stopper to be registered');
    stopPlayback();
    await playback;
    resolvePlay();
    await Promise.resolve();

    expect(onPlaybackStarted).not.toHaveBeenCalled();
  });

  it('rejects when Audio.play() returns a rejected promise (autoplay blocked)', async () => {
    (globalThis as any).AudioContext = undefined;
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    stubBlobUrlHelpers({ createObjectURL, revokeObjectURL });

    const pause = vi.fn();
    const play = vi.fn(() => Promise.reject(new Error('NotAllowedError')));

    (globalThis as any).Audio = function AudioMock(_url: string) {
      return { pause, play, onended: null, onerror: null };
    } as any;

    const onPlaybackStarted = vi.fn();

    await expect(
      playAudioBytesWithStopper({
        bytes: new ArrayBuffer(4),
        format: 'wav',
        registerPlaybackStopper: () => () => {},
        onPlaybackStarted,
      }),
    ).rejects.toThrow(/NotAllowedError/);

    expect(onPlaybackStarted).not.toHaveBeenCalled();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });
});

describe('playAudioBytesWithStopper (native)', () => {
  it('uses the android Expo Audio playback boundary and releases its audio-session lease', async () => {
    platformOsMock.value = 'android';
    vi.spyOn(Date, 'now').mockReturnValue(1234);
    const { start: nativeStart } = encodedNative;
    const playbackReady = createDeferred<void>();

    const createAudioPlayer = vi.fn((source: string) => {
      playbackReady.resolve();
      let listener: ((status: any) => void) | null = null;
      return {
        source,
        addListener: (_event: string, cb: (status: any) => void) => {
          listener = cb;
          return { remove: vi.fn() };
        },
        play: vi.fn(),
        remove: vi.fn(),
        __emit: (status: any) => listener?.(status),
      };
    });
    const fileDelete = vi.fn(async () => {});
    const fileWrite = vi.fn(async () => {});

    vi.doMock('expo-audio', () => ({
      createAudioPlayer,
    }));
    vi.doMock('expo-file-system', () => ({
      Paths: { cache: 'file:///tmp/' },
      File: class {
        uri: string;
        constructor(...uris: any[]) {
          const [base, name] = uris;
          this.uri = `${String(base)}${String(name ?? '')}`;
        }
        write = fileWrite;
        delete = fileDelete;
      },
      deleteAsync: () => {
        throw new Error('deprecated_deleteAsync_called');
      },
    }));

    let registeredStopper: (() => void) | null = null;
    const registerPlaybackStopper = (stopper: () => void) => {
      registeredStopper = stopper;
      return () => {};
    };

    try {
      const promise = playAudioBytesWithStopper({
        bytes: new Uint8Array([1, 2, 3]).buffer,
        format: 'wav',
        registerPlaybackStopper,
      });

      await playbackReady.promise;
      expect(createAudioPlayer).toHaveBeenCalledTimes(1);
      expect(typeof registeredStopper).toBe('function');
      expect(createAudioPlayer).toHaveBeenCalledWith('file:///tmp/happier-voice-1234.wav', undefined);
      expect(nativeStart).not.toHaveBeenCalled();
      (createAudioPlayer.mock.results[0]?.value as { __emit?: (status: any) => void } | undefined)?.__emit?.({
        didJustFinish: true,
      });

      await promise;

      expect(fileDelete).toHaveBeenCalledTimes(1);
      expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot()).toMatchObject({ leaseCount: 0, configuration: null });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
