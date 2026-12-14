import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const micVadNew = vi.fn();
const micVadStart = vi.fn();
const micVadPause = vi.fn();
let activeOnSpeechEnd: (() => void) | null = null;
let activeOnSpeechStart: (() => void) | null = null;

vi.mock('./loadWebVad.web', () => ({
    loadWebVad: async () => ({
        assetBaseUrl: 'https://app.example/assets/voice-vad/',
        MicVAD: { new: (...args: unknown[]) => micVadNew(...args) },
    }),
}));
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');

describe('createWebVadController', () => {
    const previousWindow = (globalThis as { window?: object }).window;
    const previousDocument = (globalThis as { document?: object }).document;

    beforeEach(() => {
        micVadNew.mockReset();
        micVadStart.mockReset();
        micVadPause.mockReset();
        activeOnSpeechEnd = null;
        activeOnSpeechStart = null;
        (globalThis as { window?: object }).window = {};
        (globalThis as { document?: object }).document = {};
        micVadNew.mockImplementation(async (options: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
            activeOnSpeechEnd = typeof options.onSpeechEnd === 'function' ? options.onSpeechEnd : null;
            activeOnSpeechStart = typeof options.onSpeechStart === 'function' ? options.onSpeechStart : null;
            return {
                start: micVadStart,
                pause: micVadPause,
            };
        });
    });

    afterEach(() => {
        if (previousWindow === undefined) {
            Reflect.deleteProperty(globalThis as object, 'window');
        } else {
            (globalThis as { window?: object }).window = previousWindow;
        }

        if (previousDocument === undefined) {
            Reflect.deleteProperty(globalThis as object, 'document');
        } else {
            (globalThis as { document?: object }).document = previousDocument;
        }
    });

    it('starts a web VAD session and emits runtime-owned web_vad endpoint signals', async () => {
        const onEndpointSignal = vi.fn();
        const { createWebVadController } = await import('./WebVadController.web');

        const controller = createWebVadController({
            onEndpointSignal,
        });

        await expect(controller.startSession({
            minSpeechMs: 120,
            redemptionMs: 450,
            sessionId: 'session-web',
        })).resolves.toBe(true);

        expect(micVadNew).toHaveBeenCalledWith(expect.objectContaining({
            minSpeechMs: 120,
            model: 'v5',
            redemptionMs: 450,
        }));
        expect(micVadStart).toHaveBeenCalledTimes(1);

        activeOnSpeechEnd?.();

        expect(onEndpointSignal).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-web',
            source: 'web_vad',
            transcript: '',
        }));
    });

    it('records one safe detector failure when a conversation falls back to provider interruption', async () => {
        const { log } = await import('@/log');
        const { createWebVadController } = await import('./WebVadController.web');
        const previousCount = log.getCount();
        micVadNew.mockRejectedValueOnce(new Error('private asset URL from the browser loader'));
        const controller = createWebVadController({ onEndpointSignal: vi.fn() });

        await expect(controller.startSession({
            minSpeechMs: 120,
            redemptionMs: 450,
            sessionId: 'private-conversation-id',
        })).resolves.toBe(false);

        const diagnostics = log.getLogs().slice(previousCount);
        expect(diagnostics).toHaveLength(1);
        const [diagnostic] = diagnostics;
        expect(diagnostic).toContain('"reason":"detector_start_failed"');
        expect(diagnostic).not.toContain('private');
    });

    it('never starts audio from an instance acquired after the session stopped', async () => {
        const { createWebVadController } = await import('./WebVadController.web');
        const destroy = vi.fn();
        let finishConstruction!: () => void;
        micVadNew.mockImplementationOnce(async ({ startOnLoad = true }: { startOnLoad?: boolean }) => {
            await new Promise<void>(resolve => { finishConstruction = resolve; });
            if (startOnLoad) await micVadStart();
            return { start: micVadStart, pause: micVadPause, destroy };
        });
        const controller = createWebVadController({ onEndpointSignal: vi.fn() });

        const start = controller.startSession({ minSpeechMs: 120, redemptionMs: 450, sessionId: 'stopped' });
        await vi.waitFor(() => expect(micVadNew).toHaveBeenCalledOnce());
        await controller.stopSession('stopped');
        finishConstruction();

        await expect(start).resolves.toBe(false);
        expect(destroy).toHaveBeenCalledOnce();
        expect(micVadStart).not.toHaveBeenCalled();
    });

    it('records a disposal failure without replacing the stopped session outcome', async () => {
        const { log } = await import('@/log');
        const { createWebVadController } = await import('./WebVadController.web');
        const previousCount = log.getCount();
        let finishConstruction!: () => void;
        micVadNew.mockImplementationOnce(async () => {
            await new Promise<void>(resolve => { finishConstruction = resolve; });
            return { start: micVadStart, destroy: async () => { throw new Error('private cleanup details'); } };
        });
        const controller = createWebVadController({ onEndpointSignal: vi.fn() });

        const start = controller.startSession({ minSpeechMs: 120, redemptionMs: 450, sessionId: 'stopped' });
        await vi.waitFor(() => expect(micVadNew).toHaveBeenCalledOnce());
        await controller.stopSession('stopped');
        finishConstruction();

        await expect(start).resolves.toBe(false);
        const diagnostics = log.getLogs().slice(previousCount);
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toContain('"reason":"detector_dispose_failed"');
        expect(diagnostics[0]).not.toContain('private');
    });

    it('stops without waiting for microphone permission and retires the detector once permission settles', async () => {
        const { createWebVadController } = await import('./WebVadController.web');
        const destroy = vi.fn();
        let settlePermission!: () => void;
        const permission = new Promise<void>(resolve => { settlePermission = resolve; });
        const enterPermission = vi.fn();
        micVadNew.mockImplementationOnce(async ({ onSpeechStart }: { onSpeechStart: () => void }) => ({
            start: async () => { enterPermission(); await permission; onSpeechStart(); },
            pause: micVadPause,
            destroy,
        }));
        const onSpeechCandidateStart = vi.fn();
        const controller = createWebVadController({ onEndpointSignal: vi.fn(), onSpeechCandidateStart });

        const start = controller.startSession({ minSpeechMs: 120, redemptionMs: 450, sessionId: 'stopped' });
        await vi.waitFor(() => expect(enterPermission).toHaveBeenCalledOnce());
        const stopped = vi.fn();
        const stop = controller.stopSession('stopped').then(stopped);
        await new Promise<void>(resolve => setImmediate(resolve));
        try {
            expect(stopped).toHaveBeenCalledOnce();
            expect(destroy).not.toHaveBeenCalled();
            expect(controller.isActiveSession('stopped')).toBe(false);
            await expect(controller.startSession({ minSpeechMs: 120, redemptionMs: 450, sessionId: 'retry' })).resolves.toBe(true);
        } finally {
            settlePermission();
            await stop;
        }
        await expect(start).resolves.toBe(false);
        expect(destroy).toHaveBeenCalledOnce();
        expect(controller.isActiveSession('retry')).toBe(true);
        expect(onSpeechCandidateStart).not.toHaveBeenCalled();
    });

    it('reports a rejected browser start after Stop and still disposes its detector once', async () => {
        const { log } = await import('@/log');
        const { createWebVadController } = await import('./WebVadController.web');
        const previousCount = log.getCount();
        const destroy = vi.fn();
        let rejectPermission!: () => void;
        const enterPermission = vi.fn();
        micVadNew.mockImplementationOnce(async () => ({
            start: async () => {
                enterPermission();
                await new Promise<void>((_, reject) => {
                    rejectPermission = () => reject(new Error('private microphone reason'));
                });
            },
            pause: micVadPause,
            destroy,
        }));
        const controller = createWebVadController({ onEndpointSignal: vi.fn() });

        const start = controller.startSession({ minSpeechMs: 120, redemptionMs: 450, sessionId: 'stopped' });
        await vi.waitFor(() => expect(enterPermission).toHaveBeenCalledOnce());
        const stop = controller.stopSession('stopped');
        rejectPermission();

        await expect(start).resolves.toBe(false);
        await stop;
        expect(destroy).toHaveBeenCalledOnce();
        const diagnostics = log.getLogs().slice(previousCount);
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toContain('"reason":"detector_start_failed"');
        expect(diagnostics[0]).not.toContain('private');
    });

    it('consumes the canonical mic session stream and shared AudioContext instead of self-acquiring', async () => {
        const onEndpointSignal = vi.fn();
        const sharedAudioContext = new TestVoiceAudioContext();
        const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => sharedAudioContext as unknown as AudioContext });
        const micSession = browser.micSession;
        await micSession.ensureActive();
        const sharedStream = browser.micStream;

        const { createWebVadController } = await import('./WebVadController.web');
        const controller = createWebVadController({ onEndpointSignal });

        await expect(controller.startSession({
            minSpeechMs: 120,
            redemptionMs: 450,
            sessionId: 'session-shared',
            micSession,
        })).resolves.toBe(true);

        const options = micVadNew.mock.calls[0]?.[0] as {
            audioContext?: AudioContext;
            getStream?: () => Promise<MediaStream>;
            pauseStream?: (stream: MediaStream) => Promise<void>;
            resumeStream?: (stream: MediaStream) => Promise<MediaStream>;
        };
        expect(options.audioContext).toBe(sharedAudioContext);
        expect(typeof options.getStream).toBe('function');
        expect(typeof options.pauseStream).toBe('function');
        expect(typeof options.resumeStream).toBe('function');

        await expect(options.getStream?.()).resolves.toBe(sharedStream);
        expect(micSession.getStream()).toBe(sharedStream);
        // pauseStream must NOT stop the shared stream.
        await expect(options.pauseStream?.(sharedStream)).resolves.toBeUndefined();
        expect(browser.micTrack.stop).not.toHaveBeenCalled();
        await controller.stopSession();
        await micSession.teardown();
        browser.restore();
    });

    it('applies the two-stage confirmMs false-start debounce: a sub-confirmMs speech segment is suppressed', async () => {
        const onEndpointSignal = vi.fn();
        const onSpeechCandidateStart = vi.fn();
        const onSpeechCandidateFalseAlarm = vi.fn();
        let clock = 0;
        const { createWebVadController } = await import('./WebVadController.web');

        const controller = createWebVadController({
            onEndpointSignal,
            onSpeechCandidateStart,
            onSpeechCandidateFalseAlarm,
            now: () => clock,
            turnPolicy: { confirmMs: 800, silenceMs: 700 },
        });

        await expect(controller.startSession({
            minSpeechMs: 0,
            redemptionMs: 0,
            sessionId: 'session-web',
        })).resolves.toBe(true);

        // Speech starts at t=0, the VAD declares speech-end at t=300 (< confirmMs).
        clock = 0;
        activeOnSpeechStart?.();
        clock = 300;
        activeOnSpeechEnd?.();
        expect(onEndpointSignal).not.toHaveBeenCalled();
        expect(onSpeechCandidateStart).toHaveBeenCalledWith({ sessionId: 'session-web', source: 'web_vad' });
        expect(onSpeechCandidateFalseAlarm).toHaveBeenCalledWith({ sessionId: 'session-web', source: 'web_vad' });

        // A subsequent sustained segment (> confirmMs) still emits.
        clock = 1_000;
        activeOnSpeechStart?.();
        clock = 2_000;
        activeOnSpeechEnd?.();
        expect(onEndpointSignal).toHaveBeenCalledTimes(1);
        expect(onEndpointSignal).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-web',
            source: 'web_vad',
        }));
        expect(onSpeechCandidateStart).toHaveBeenCalledTimes(2);
        expect(onSpeechCandidateFalseAlarm).toHaveBeenCalledTimes(1);
    });

    it('emits a web_vad endpoint without a speech-start edge (no regression for start-less VADs)', async () => {
        const onEndpointSignal = vi.fn();
        const { createWebVadController } = await import('./WebVadController.web');

        const controller = createWebVadController({
            onEndpointSignal,
            turnPolicy: { confirmMs: 800, silenceMs: 700 },
        });

        await expect(controller.startSession({
            minSpeechMs: 0,
            redemptionMs: 0,
            sessionId: 'session-web',
        })).resolves.toBe(true);

        // No onSpeechStart fired; the endpoint must still pass through.
        activeOnSpeechEnd?.();
        expect(onEndpointSignal).toHaveBeenCalledTimes(1);
    });

    it('returns false when the web VAD runtime cannot start', async () => {
        micVadNew.mockRejectedValueOnce(new Error('vad unavailable'));
        const onEndpointSignal = vi.fn();
        const { createWebVadController } = await import('./WebVadController.web');

        const controller = createWebVadController({
            onEndpointSignal,
        });

        await expect(controller.startSession({
            minSpeechMs: 120,
            redemptionMs: 450,
            sessionId: 'session-web',
        })).resolves.toBe(false);

        expect(onEndpointSignal).not.toHaveBeenCalled();
    });
});
