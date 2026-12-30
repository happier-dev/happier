import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeVoicePcmCaptureHarness } from '@/dev/testkit/harness/nativeVoicePcmCapture';
import { createVoiceEncodedAudioNativeBoundary } from '@/dev/testkit/harness/voiceEncodedAudioNativeBoundary';
import { getSharedVoiceAudioSessionCoordinator, getSharedVoicePcmCapture } from '@happier-dev/audio-stream-native';
import { createDeferred, type Deferred } from '@/dev/testkit';

const fileDelete = vi.fn<() => Promise<void>>(async () => {});
const audioSession = createNativeVoicePcmCaptureHarness();
const native = createVoiceEncodedAudioNativeBoundary();
type NativeSdk = ReturnType<typeof native.nativeModule>;
/** One case takes a function away, like an older installed app. */
const nativeSdk: { -readonly [Name in keyof NativeSdk]: NativeSdk[Name] } = native.nativeModule(audioSession.nativeModule);
let nativeStarting: Deferred<void>;
vi.mock('expo-modules-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('expo-modules-core')>();
  return { ...actual, requireOptionalNativeModule: (name: string) =>
    name === 'HappierAudioStreamNative' ? nativeSdk : actual.requireOptionalNativeModule(name) };
});
const reactNative = vi.hoisted(() => ({ platform: 'ios' }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ Platform: { get OS() { return reactNative.platform; } } });
});
vi.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///tmp/' },
  File: class {
    uri: string;
    constructor(base: string, name: string) { this.uri = `${base}${name}`; }
    async write(_content: Uint8Array) {}
    delete = fileDelete;
  },
}));
vi.mock('expo-audio', () => ({
  createAudioPlayer: () => { throw new Error('expo_audio_must_not_run'); },
}));

import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import { playWaitingCue } from '@/voice/output/playWaitingCue';
import { VOICE_PCM_CONVERSATION_AUDIO_SESSION } from '@/voice/runtime/nativePcmAudioSession';
import { acquireVoiceBackgroundCallAudioMode } from '@/voice/runtime/voiceAudioMode';
import { createVoicePlaybackController } from '@/voice/runtime/playback/VoicePlaybackController';

describe('playAudioBytesWithStopper (native iOS)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeStarting = createDeferred<void>();
    native.start.mockImplementation(async () => { nativeStarting.resolve(); });
    fileDelete.mockResolvedValue(undefined);
  });
  afterAll(async () => { await getSharedVoiceAudioSessionCoordinator()?.dispose(); await audioSession.coordinator.dispose(); });

  it('does not start native audio when a stale attempt is rejected during registration', async () => {
    const controller = createVoicePlaybackController();
    const staleAttempt = controller.registerStopper.captureAttempt?.() ?? controller.registerStopper;
    controller.interrupt();

    await playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: staleAttempt,
    });

    expect(native.start).not.toHaveBeenCalled();
  });

  it('plays encoded bytes through the coordinator-owned native module and never Expo Audio', async () => {
    const onPlaybackStarted = vi.fn();
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: () => () => {},
      onPlaybackStarted,
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();
    expect(native.start).toHaveBeenCalledWith(expect.stringMatching(/^file:\/\/\/tmp\/happier-voice-\d+\.mp3$/));
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot()).toMatchObject({ leaseCount: 1,
      configuration: { mode: 'playback', input: false, output: true } });

    native.emit({ status: 'started' });
    expect(onPlaybackStarted).toHaveBeenCalledOnce();
    native.emit({ status: 'finished' });
    await promise;

    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
    expect(fileDelete).toHaveBeenCalledOnce();
  });

  describe.each([
    ['the provider or WebRTC holds the audio', () => acquireVoiceBackgroundCallAudioMode('openai')],
    ['our own player holds the audio', () => getSharedVoicePcmCapture()!.acquire({
      ownerId: 'call', format: { sampleRate: 24_000, channels: 1, frameMs: 20 },
      audioSession: VOICE_PCM_CONVERSATION_AUDIO_SESSION, onFrame: () => {},
    })],
  ])('the waiting sound in a call where %s', (_name, startCall) => {
    it('plays inside the audio session of the call and ends when Voice speaks', async () => {
      const call = await startCall();
      try {
        const session = getSharedVoiceAudioSessionCoordinator()!.getSnapshot();
        const controller = createVoicePlaybackController();
        const cue = controller.setWaitingCue(Date.now() - 60_000, playWaitingCue);
        await Promise.race([nativeStarting.promise, cue]);
        expect(native.start).toHaveBeenCalledOnce();
        await controller.setWaitingCue(null, playWaitingCue);
        await cue;
        expect(native.stop).toHaveBeenCalledOnce();
        expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot()).toEqual(session);
        expect(audioSession.nativeModule.restoreAudioSession).not.toHaveBeenCalled();
      } finally { await call.release(); }
    });

    it('stays silent, without a failure, on a phone whose app cannot play inside the call', async () => {
      const call = await startCall();
      const { startEncodedAudioPlayback } = nativeSdk;
      delete nativeSdk.startEncodedAudioPlayback;
      reactNative.platform = 'android';
      try {
        const session = getSharedVoiceAudioSessionCoordinator()!.getSnapshot();
        await playWaitingCue(createVoicePlaybackController().registerStopper);
        expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot()).toEqual(session);
      } finally {
        reactNative.platform = 'ios';
        nativeSdk.startEncodedAudioPlayback = startEncodedAudioPlayback;
        await call.release();
      }
    });
  });

  it('keeps native playback paused across an interruption candidate and resumes a false alarm', async () => {
    const controller = createVoicePlaybackController();
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'wav',
      registerPlaybackStopper: controller.registerStopper,
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();

    expect(controller.beginInterruptionCandidate()).toBe('retained');
    expect(native.setPaused).toHaveBeenCalledWith(true);
    controller.resolveInterruptionCandidate('false_alarm');
    expect(native.setPaused).toHaveBeenCalledWith(false);
    native.emit({ status: 'finished' });
    await promise;
  });

  it('fails and cleans up on a native decode error', async () => {
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: () => () => {},
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();
    native.emit({ status: 'failed', reason: 'encoded_audio_decode_failed' });

    await expect(promise).rejects.toThrow('encoded_audio_decode_failed');
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
    expect(fileDelete).toHaveBeenCalledOnce();
  });

  it('cleans up when native playback cannot start', async () => {
    native.start.mockRejectedValueOnce(new Error('native_playback_start_failed'));
    await expect(playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: () => () => {},
    })).rejects.toThrow('native_playback_start_failed');

    expect(native.stop).not.toHaveBeenCalled();
    expect(fileDelete).toHaveBeenCalledOnce();
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
  });

  it('does not let temp-file deletion hold the coordinator lease', async () => {
    let finishDeletion!: () => void;
    fileDelete.mockImplementationOnce(() => new Promise<void>(resolve => { finishDeletion = resolve; }));
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: () => () => {},
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();
    native.emit({ status: 'finished' });

    await promise;
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
    expect(fileDelete).toHaveBeenCalledOnce();
    finishDeletion();
  });

  it('stops promptly and ignores a late native completion', async () => {
    const stopperRef: { current: (() => void) | null } = { current: null };
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: (stop) => { stopperRef.current = stop; return () => {}; },
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();
    stopperRef.current?.();
    await promise;
    native.emit({ status: 'finished' });

    expect(native.stop).toHaveBeenCalledOnce();
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
  });

  it('settles replacement as cancellation and releases its file and audio lease once', async () => {
    const onPlaybackCancelled = vi.fn();
    const promise = playAudioBytesWithStopper({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      format: 'mp3',
      registerPlaybackStopper: () => () => {},
      onPlaybackCancelled,
    });
    await nativeStarting.promise;
    expect(native.start).toHaveBeenCalledOnce();

    native.emit({ status: 'replaced', reason: 'encoded_audio_replaced' });
    await promise;
    native.emit({ status: 'finished' });

    expect(onPlaybackCancelled).toHaveBeenCalledOnce();
    expect(native.stop).not.toHaveBeenCalled();
    expect(fileDelete).toHaveBeenCalledOnce();
    expect(getSharedVoiceAudioSessionCoordinator()!.getSnapshot().leaseCount).toBe(0);
  });
});
