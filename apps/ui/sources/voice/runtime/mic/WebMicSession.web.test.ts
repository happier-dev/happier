import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createWebMicSession } from './WebMicSession.web';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';

vi.mock('react-native', async () => (
    await import('@/dev/testkit/mocks/reactNative')
).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-audio', async () => (
    await import('@/dev/testkit/mocks/expoAudio')
).expoAudioModuleMock({ requestRecordingPermissionsAsync: async () => ({
    granted: true, canAskAgain: true, expires: 'never',
    // Expo's native permission enum is represented by its SDK wire value.
    status: 'granted' as Awaited<ReturnType<typeof import('expo-audio')['AudioModule']['requestRecordingPermissionsAsync']>>['status'],
}) }));

describe('WebMicSession', () => {
    const trackStop = vi.fn();
    const trackListeners = new Map<string, EventListener>();
    const track = {
        enabled: true,
        muted: false,
        stop: trackStop,
        addEventListener: vi.fn((event: string, listener: EventListener) => {
            trackListeners.set(event, listener);
        }),
        removeEventListener: vi.fn((event: string) => {
            trackListeners.delete(event);
        }),
    };
    const stream = {
        getAudioTracks: () => [track],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    const mediaDevices = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    };
    const documentLike = {
        visibilityState: 'visible' as DocumentVisibilityState,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    };

    beforeEach(() => {
        track.enabled = true;
        track.muted = false;
        trackStop.mockReset();
        trackListeners.clear();
        track.addEventListener.mockClear();
        track.removeEventListener.mockClear();
        getUserMedia.mockClear();
        mediaDevices.addEventListener.mockClear();
        mediaDevices.removeEventListener.mockClear();
        documentLike.addEventListener.mockClear();
        documentLike.removeEventListener.mockClear();
        documentLike.visibilityState = 'visible';
    });

    function createDeferred<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((innerResolve, innerReject) => {
            resolve = innerResolve;
            reject = innerReject;
        });
        return { promise, resolve, reject };
    }

    it('mutes by toggling the active track enabled flag instead of stopping the stream', async () => {
        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        await session.ensureActive();
        session.setMuted(true);

        expect(track.enabled).toBe(false);
        expect(trackStop).not.toHaveBeenCalled();
    });

    it('stops active tracks on teardown even when the SDK context close rejects, then permits fresh capture', async () => {
        const contexts: TestVoiceAudioContext[] = [];
        const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => {
            const context = new TestVoiceAudioContext();
            contexts.push(context);
            return context as unknown as AudioContext;
        } });
        const session = browser.micSession;
        const getAudioContext = session.getAudioContext;
        if (!getAudioContext) throw new Error('Expected the actual Web Audio context accessor');
        const closing = createDeferred<void>();
        try {
            await session.ensureActive();
            const firstStream = browser.micStream;
            const firstTrack = browser.micTrack;
            const firstContext = contexts[0]!;
            // The physical SDK can reject its asynchronous close; it has no
            // authority to keep the retired microphone owned by this session.
            firstContext.close.mockImplementationOnce(() => closing.promise);
            const teardown = session.teardown();
            expect(firstTrack.stop).toHaveBeenCalledOnce();
            expect(firstTrack.readyState).toBe('ended');
            expect(session.getStream()).toBeNull();
            expect(getAudioContext()).toBeNull();
            closing.reject(new DOMException('The audio device is unavailable', 'InvalidStateError'));
            await expect(teardown).resolves.toBeUndefined();

            await session.ensureActive();
            expect(browser.micStream).not.toBe(firstStream);
            expect(browser.micTrack).not.toBe(firstTrack);
            expect(browser.micTrack.readyState).toBe('live');
            expect(getAudioContext()).toBe(contexts[1]);
            expect(contexts[1]).not.toBe(firstContext);
            expect(contexts[1]!.close).not.toHaveBeenCalled();
            await session.teardown();
            expect(browser.micTrack.stop).toHaveBeenCalledOnce();
            expect(contexts[1]!.close).toHaveBeenCalledOnce();
        } finally {
            closing.resolve();
            await session.teardown();
            browser.restore();
        }
    });

    it.each([false, true])('meters RMS without amplifying room noise (float analyser: %s)', async (floatAvailable) => {
        let sample = 0;
        // Browser boundary: bytes reproduce the captured quantization error;
        // float samples preserve the real quiet-room and speech amplitudes.
        const analyser = {
            fftSize: 0,
            disconnect: vi.fn(),
            getByteTimeDomainData: (buffer: Uint8Array) => {
                for (let i = 0; i < buffer.length; i += 1) buffer[i] = Math.floor(128 + (i % 2 ? sample : -sample) * 128);
            },
            ...(floatAvailable ? { getFloatTimeDomainData: (buffer: Float32Array) => { buffer.fill(sample); } } : {}),
        };
        const source = { connect: vi.fn(), disconnect: vi.fn() };
        const audioContext = {
            state: 'running' as AudioContextState,
            resume: vi.fn(async () => {}),
            close: vi.fn(async () => {}),
            createAnalyser: vi.fn(() => analyser),
            createMediaStreamSource: vi.fn(() => source),
        };

        const frameCallbacks: Array<() => void> = [];
        const onLevel = vi.fn();
        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            createAudioContext: () => audioContext as unknown as AudioContext,
            requestLevelFrame: (cb) => {
                frameCallbacks.push(cb);
                return frameCallbacks.length;
            },
            cancelLevelFrame: vi.fn(),
            onLevel,
        });

        await session.ensureActive();
        for (const rms of [0, 0.002, 0.04]) {
            sample = rms;
            frameCallbacks.shift()?.();
            const level = onLevel.mock.lastCall![0] as number;
            if (floatAvailable) expect(level).toBeCloseTo(rms < 0.004 ? 0 : rms, 7);
            else if (rms === 0) expect(level).toBe(0);
            else expect(level).toBeGreaterThan(0);
        }

        await session.teardown();
        expect(source.disconnect).toHaveBeenCalled();
        // After teardown a stale queued frame must not keep emitting levels.
        onLevel.mockClear();
        frameCallbacks.shift()?.();
        expect(onLevel).not.toHaveBeenCalled();
    });

    it('pauses level-metering frames while muted and resumes cleanly on unmute', async () => {
        let sample = 0.08;
        const analyser = {
            fftSize: 0,
            disconnect: vi.fn(),
            getFloatTimeDomainData: (buffer: Float32Array) => { buffer.fill(sample); },
        };
        const source = { connect: vi.fn(), disconnect: vi.fn() };
        const audioContext = {
            state: 'running' as AudioContextState,
            resume: vi.fn(async () => {}),
            close: vi.fn(async () => {}),
            createAnalyser: vi.fn(() => analyser),
            createMediaStreamSource: vi.fn(() => source),
        };

        const frameCallbacks = new Map<number, () => void>();
        let nextFrameId = 1;
        const requestLevelFrame = vi.fn((cb: () => void) => {
            const id = nextFrameId++;
            frameCallbacks.set(id, cb);
            return id;
        });
        const cancelLevelFrame = vi.fn((id: number) => {
            frameCallbacks.delete(id);
        });
        const onLevel = vi.fn();
        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            createAudioContext: () => audioContext as unknown as AudioContext,
            requestLevelFrame,
            cancelLevelFrame,
            onLevel,
        });

        await session.ensureActive();
        expect(requestLevelFrame).toHaveBeenCalledTimes(1);
        const firstId = [...frameCallbacks.keys()][0]!;
        const firstCb = frameCallbacks.get(firstId)!;
        frameCallbacks.delete(firstId);
        firstCb();
        expect(onLevel.mock.lastCall?.[0]).toBeCloseTo(0.08, 6);
        expect(requestLevelFrame).toHaveBeenCalledTimes(2);
        const pendingId = [...frameCallbacks.keys()][0]!;

        // Muting cancels the pending animation frame, settles level to 0, and schedules no more frames.
        session.setMuted(true);
        expect(cancelLevelFrame).toHaveBeenCalledWith(pendingId);
        expect(frameCallbacks.size).toBe(0);
        expect(onLevel).toHaveBeenLastCalledWith(0);
        const requestsWhileMuted = requestLevelFrame.mock.calls.length;

        // Repeated setMuted(true) is a no-op; unmuting resumes metering once.
        session.setMuted(true);
        expect(requestLevelFrame).toHaveBeenCalledTimes(requestsWhileMuted);

        session.setMuted(false);
        expect(requestLevelFrame).toHaveBeenCalledTimes(requestsWhileMuted + 1);
        const resumedId = [...frameCallbacks.keys()][0]!;
        const resumedCb = frameCallbacks.get(resumedId)!;
        frameCallbacks.delete(resumedId);
        sample = 0.12;
        resumedCb();
        expect(onLevel.mock.lastCall?.[0]).toBeCloseTo(0.12, 6);

        await session.teardown();
    });

    it('reacquires the stream after the active track ends', async () => {
        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        await session.ensureActive();
        trackListeners.get('ended')?.(new Event('ended'));
        await session.ensureActive();

        expect(getUserMedia).toHaveBeenCalledTimes(2);
    });

    it('registers and removes device and visibility listeners with the active stream lifecycle', async () => {
        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        await session.ensureActive();

        expect(track.addEventListener).toHaveBeenCalledWith('ended', expect.any(Function));
        expect(track.addEventListener).toHaveBeenCalledWith('mute', expect.any(Function));
        expect(track.addEventListener).toHaveBeenCalledWith('unmute', expect.any(Function));
        expect(mediaDevices.addEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
        expect(documentLike.addEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));

        await session.teardown();

        expect(track.removeEventListener).toHaveBeenCalledWith('ended', expect.any(Function));
        expect(track.removeEventListener).toHaveBeenCalledWith('mute', expect.any(Function));
        expect(track.removeEventListener).toHaveBeenCalledWith('unmute', expect.any(Function));
        expect(mediaDevices.removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function));
        expect(documentLike.removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    });

    it('dedupes concurrent ensureActive calls to a single getUserMedia request', async () => {
        const gate = createDeferred<void>();
        const gatedGetUserMedia = vi.fn(async () => {
            await gate.promise;
            return stream;
        });

        const session = createWebMicSession({
            getUserMedia: gatedGetUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        const p1 = session.ensureActive();
        const p2 = session.ensureActive();

        expect(gatedGetUserMedia).toHaveBeenCalledTimes(1);

        gate.resolve(undefined);
        await Promise.all([p1, p2]);
    });

    it('discards a late getUserMedia result after teardown and permits a clean retry', async () => {
        const lateAcquisition = createDeferred<MediaStream>();
        const lateTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const lateStream = {
            getAudioTracks: () => [lateTrack],
        } as unknown as MediaStream;
        const retryTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const retryStream = {
            getAudioTracks: () => [retryTrack],
        } as unknown as MediaStream;
        const deferredGetUserMedia = vi.fn()
            .mockImplementationOnce(() => lateAcquisition.promise)
            .mockResolvedValueOnce(retryStream);
        const createAudioContext = vi.fn(() => null);
        const session = createWebMicSession({
            getUserMedia: deferredGetUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            createAudioContext,
        });

        const starting = session.ensureActive();
        const tearingDown = session.teardown();
        lateAcquisition.resolve(lateStream);
        await Promise.all([starting, tearingDown]);

        expect(lateTrack.stop).toHaveBeenCalledTimes(1);
        expect(lateTrack.addEventListener).not.toHaveBeenCalled();
        expect(mediaDevices.addEventListener).not.toHaveBeenCalled();
        expect(documentLike.addEventListener).not.toHaveBeenCalled();
        expect(createAudioContext).not.toHaveBeenCalled();
        expect(session.getStream()).toBeNull();

        await session.ensureActive();

        expect(deferredGetUserMedia).toHaveBeenCalledTimes(2);
        expect(session.getStream()).toBe(retryStream);
        expect(retryTrack.addEventListener).toHaveBeenCalled();
    });

    it.each([
        ['NotAllowedError', 'mic_permission_denied'],
        ['NotFoundError', 'mic_unavailable'],
    ])('normalizes browser microphone acquisition failure %s', async (name, code) => {
        const deniedGetUserMedia = vi.fn(async () => {
            throw new DOMException('Unable to open the input', name);
        });

        const session = createWebMicSession({
            getUserMedia: deniedGetUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        await expect(session.ensureActive()).rejects.toThrow(code);
        expect(deniedGetUserMedia).toHaveBeenCalledTimes(1);
    });

    it('owns and exposes a shared AudioContext and resumes it on foreground', async () => {
        const resume = vi.fn(async () => {});
        const close = vi.fn(async () => {});
        const audioContext = { state: 'suspended' as AudioContextState, resume, close };
        const createAudioContext = vi.fn(() => audioContext as unknown as AudioContext);

        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            createAudioContext,
        });

        await session.ensureActive();

        expect(createAudioContext).toHaveBeenCalledTimes(1);
        expect(session.getAudioContext?.()).toBe(audioContext);
        // resumed once during acquisition while suspended
        expect(resume).toHaveBeenCalledTimes(1);

        const visibilityHandler = documentLike.addEventListener.mock.calls.find(
            ([event]) => event === 'visibilitychange',
        )?.[1] as EventListener | undefined;
        documentLike.visibilityState = 'visible';
        visibilityHandler?.(new Event('visibilitychange'));

        expect(resume).toHaveBeenCalledTimes(2);
    });

    it('drops the stream and reports mic_ended only when devicechange leaves no audio inputs', async () => {
        const onFailure = vi.fn();
        let audioInputs: Array<{ kind: string }> = [{ kind: 'audioinput' }];
        const enumerateDevices = vi.fn(async () => audioInputs);
        const deviceMediaDevices = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            enumerateDevices,
        };

        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: deviceMediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            onFailure,
        });

        await session.ensureActive();
        const deviceChangeHandler = deviceMediaDevices.addEventListener.mock.calls.find(
            ([event]) => event === 'devicechange',
        )?.[1] as EventListener | undefined;

        // Route change: inputs still present -> no failure, stream preserved.
        deviceChangeHandler?.(new Event('devicechange'));
        await Promise.resolve();
        await Promise.resolve();
        expect(onFailure).not.toHaveBeenCalled();
        expect(session.getStream()).toBe(stream);

        // Input removed: no audio inputs -> drop stream and report mic_ended.
        audioInputs = [{ kind: 'audiooutput' }];
        deviceChangeHandler?.(new Event('devicechange'));
        await Promise.resolve();
        await Promise.resolve();
        expect(onFailure).toHaveBeenCalledWith({ kind: 'mic_ended', reason: 'web_mic_input_removed' });
        expect(session.getStream()).toBeNull();
        expect(trackStop).toHaveBeenCalledTimes(1);

        await session.ensureActive();

        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(trackStop).toHaveBeenCalledTimes(1);
    });

    it('does not let a stale device-loss enumeration retire a newer reacquired stream', async () => {
        const enumerateResult = createDeferred<Array<{ kind: string }>>();
        const firstTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const secondTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const firstStream = { getAudioTracks: () => [firstTrack] } as unknown as MediaStream;
        const secondStream = { getAudioTracks: () => [secondTrack] } as unknown as MediaStream;
        const replacementGetUserMedia = vi.fn()
            .mockResolvedValueOnce(firstStream)
            .mockResolvedValueOnce(secondStream);
        const deviceMediaDevices = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            enumerateDevices: vi.fn(() => enumerateResult.promise),
        };
        const session = createWebMicSession({
            getUserMedia: replacementGetUserMedia,
            mediaDevices: deviceMediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
        });

        await session.ensureActive();
        const deviceChangeHandler = deviceMediaDevices.addEventListener.mock.calls.find(
            ([event]) => event === 'devicechange',
        )?.[1] as EventListener | undefined;
        deviceChangeHandler?.(new Event('devicechange'));

        await session.teardown();
        await session.ensureActive();
        enumerateResult.resolve([{ kind: 'audiooutput' }]);
        await Promise.resolve();
        await Promise.resolve();

        expect(firstTrack.stop).toHaveBeenCalledTimes(1);
        expect(secondTrack.stop).not.toHaveBeenCalled();
        expect(session.getStream()).toBe(secondStream);
    });

    it('debounces a transient track mute and only escalates a sustained mute', async () => {
        const onFailure = vi.fn();
        const timers = new Map<number, () => void>();
        let nextTimerId = 1;
        const setTimer = vi.fn((task: () => void) => {
            const id = nextTimerId++;
            timers.set(id, task);
            return id as unknown as ReturnType<typeof setTimeout>;
        });
        const clearTimer = vi.fn((id: ReturnType<typeof setTimeout>) => {
            timers.delete(id as unknown as number);
        });

        const session = createWebMicSession({
            getUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            onFailure,
            setTimer,
            clearTimer,
        });

        await session.ensureActive();

        // Transient mute -> unmute before the grace window: no failure.
        track.muted = true;
        trackListeners.get('mute')?.(new Event('mute'));
        expect(onFailure).not.toHaveBeenCalled();
        track.muted = false;
        trackListeners.get('unmute')?.(new Event('unmute'));
        // Pending escalation timer was cancelled.
        expect(timers.size).toBe(0);

        // Sustained mute: timer fires while still muted -> escalate.
        track.muted = true;
        trackListeners.get('mute')?.(new Event('mute'));
        const pending = Array.from(timers.values());
        expect(pending).toHaveLength(1);
        pending[0]?.();
        expect(onFailure).toHaveBeenCalledWith({ kind: 'audio_context_suspended', reason: 'web_mic_track_muted' });
    });

    it('settles teardown and admits a fresh acquisition while the first getUserMedia never settles', async () => {
        // A `getUserMedia` the browser never settles must not make Stop unstoppable:
        // teardown owns the lifecycle, so it invalidates the outstanding attempt and
        // returns instead of joining it.
        const strandedAcquisition = createDeferred<MediaStream>();
        const strandedTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const strandedStream = {
            getAudioTracks: () => [strandedTrack],
        } as unknown as MediaStream;
        const restartTrack = {
            enabled: true,
            muted: false,
            stop: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const restartStream = {
            getAudioTracks: () => [restartTrack],
        } as unknown as MediaStream;
        const stallingGetUserMedia = vi.fn()
            .mockImplementationOnce(() => strandedAcquisition.promise)
            .mockResolvedValueOnce(restartStream);
        const session = createWebMicSession({
            getUserMedia: stallingGetUserMedia,
            mediaDevices: mediaDevices as unknown as MediaDevices,
            document: documentLike as unknown as Document,
            createAudioContext: () => null,
        });

        const flush = async () => {
            for (let tick = 0; tick < 20; tick += 1) {
                await Promise.resolve();
            }
        };

        const stranded = session.ensureActive();
        const strandedSettled = vi.fn();
        void stranded.then(strandedSettled, strandedSettled);
        await flush();

        const teardownSettled = vi.fn();
        const tearingDown = session.teardown().then(teardownSettled, teardownSettled);
        await flush();
        expect(teardownSettled).toHaveBeenCalledTimes(1);
        // The caller blocked on the abandoned acquisition is released too.
        expect(strandedSettled).toHaveBeenCalledTimes(1);

        const restarting = session.ensureActive();
        await flush();
        expect(stallingGetUserMedia).toHaveBeenCalledTimes(2);
        expect(session.getStream()).toBe(restartStream);

        // The abandoned acquisition finally arrives: it releases its own stream and
        // leaves the live one alone.
        strandedAcquisition.resolve(strandedStream);
        await flush();
        await Promise.all([tearingDown, restarting, stranded]);

        expect(strandedTrack.stop).toHaveBeenCalledTimes(1);
        expect(restartTrack.stop).not.toHaveBeenCalled();
        expect(session.getStream()).toBe(restartStream);
    });
});

describe('Voice mic platform source selection', () => {
    it('uses the actual selected entry and its physical browser or native permission owner', async () => {
        const browser = installVoiceWebRtcBrowserBoundary();
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
        vi.stubGlobal('window', { AudioContext: TestVoiceAudioContext });
        const { createLiveMicSession } = await import('./createLiveMicSession');
        const { createLiveMicSession: createWebLiveMicSession } = await import('./createLiveMicSession.web');
        const { createRealtimeMicSession } = await import('./createRealtimeMicSession');
        const { createRealtimeMicSession: createWebRealtimeMicSession } = await import('./createRealtimeMicSession.web');
        const { AudioModule } = await import('expo-audio');
        const permission = vi.mocked(AudioModule.requestRecordingPermissionsAsync);
        permission.mockClear();
        const mic = createLiveMicSession();
        try {
            const browserSelected = process.env.HAPPIER_UI_TEST_VOICE_MIC_PLATFORM === 'web';
            expect(createLiveMicSession === createWebLiveMicSession).toBe(browserSelected);
            expect(createRealtimeMicSession === createWebRealtimeMicSession).toBe(browserSelected);
            await mic.ensureActive();
            if (browserSelected) {
                expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
                expect(mic.getStream()).toBe(browser.micStream);
                expect(permission).not.toHaveBeenCalled();
            } else {
                expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
                expect(permission).toHaveBeenCalledOnce();
                expect(mic.getStream()).toBeNull();
            }
        } finally {
            await mic.teardown();
            browser.restore();
        }
    });

    it('retains the real NativeMicSession fallback when the web entry has no getUserMedia capability', async () => {
        const browser = installVoiceWebRtcBrowserBoundary();
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
        const { createLiveMicSession } = await import('./createLiveMicSession.web');
        const { AudioModule } = await import('expo-audio');
        const permission = vi.mocked(AudioModule.requestRecordingPermissionsAsync);
        permission.mockClear();
        const mic = createLiveMicSession();
        try {
            await mic.ensureActive();
            expect(permission).toHaveBeenCalledOnce();
            expect(mic.getStream()).toBeNull();
            expect(mic.isMuted()).toBe(false);
            mic.setMuted(true);
            expect(mic.isMuted()).toBe(true);
        } finally {
            await mic.teardown();
            browser.restore();
        }
    });
});
