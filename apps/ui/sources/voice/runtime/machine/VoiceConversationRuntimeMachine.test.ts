import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createVoiceConversationRuntimeMachine } from './VoiceConversationRuntimeMachine';
import { createVoiceMachineError } from './voiceMachineError';
import { ensureInterruptionWordSegmentationAvailable } from '../input/segmentInterruptionWords';
import { deriveLocalVoiceSessionSnapshot } from './deriveLocalVoiceSessionSnapshot';
import { resolveVoiceSurfaceState } from '@/components/voice/surface/resolveVoiceSurfaceState';
import { resolveVoiceSurfaceStatusPresentation } from '@/components/voice/surface/resolveVoiceSurfaceStatusPresentation';

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((nextResolve, nextReject) => {
        resolve = nextResolve;
        reject = nextReject;
    });
    return { promise, resolve, reject };
}

describe('VoiceConversationRuntimeMachine', () => {
    it('ends cleanly after capture recovered while preserving real terminal failures', () => {
        const machine = createVoiceConversationRuntimeMachine();
        const target = { controlSessionId: 'recovered' };
        machine.transitionToConnecting(target);
        machine.transitionToListening(target);
        machine.setReconnecting({
            ...target,
            reconnecting: false,
            recoveryNotice: createVoiceMachineError({ kind: 'transport_disconnect', reason: 'voice_capture_recovered' }),
        });
        expect(machine.getSnapshot().error?.reason).toBe('voice_capture_recovered');
        machine.transitionToEnding(target);
        machine.transitionToDisconnected({ ...target, error: machine.getSnapshot().error });
        const ended = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot());
        expect(resolveVoiceSurfaceState(ended)).toBe('idle');
        expect(ended.errorCode).toBeUndefined();

        machine.transitionToConnecting(target);
        machine.transitionToListening(target);
        const failure = createVoiceMachineError({ kind: 'transport_disconnect', reason: 'transport_lost' });
        machine.transitionToEnding(target);
        machine.transitionToDisconnected({ ...target, error: failure });
        expect(resolveVoiceSurfaceState(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot())))
            .toBe('error');
    });

    it('projects admitted Agent readiness only for its owning attempt and withdraws it on failure', () => {
        const machine = createVoiceConversationRuntimeMachine();
        const agentRuntime = { serverId: 'home', machineId: 'machine',
            backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' }, ready: false };
        machine.transitionToConnecting({ controlSessionId: 'a', attemptId: 1 });
        machine.setAgentRuntime({ controlSessionId: 'a', attemptId: 1, agentRuntime });
        machine.transitionToListening({ controlSessionId: 'a', attemptId: 1 });
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()).agentRuntime).toEqual(agentRuntime);
        machine.setAgentRuntime({ controlSessionId: 'a', attemptId: 1, agentRuntime: { ...agentRuntime, ready: true } });
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()).agentRuntime?.ready).toBe(true);
        machine.setError({ controlSessionId: 'a', attemptId: 1, error: createVoiceMachineError({
            kind: 'provider_error', reason: 'runtime_unavailable',
        }) });
        expect(machine.getSnapshot().agentRuntime).toBeUndefined();
        machine.transitionToDisconnected({ controlSessionId: 'a' });
        machine.transitionToConnecting({ controlSessionId: 'a', attemptId: 2 });
        machine.setAgentRuntime({ controlSessionId: 'a', attemptId: 1, agentRuntime: { ...agentRuntime, ready: true } });
        expect(machine.getSnapshot().agentRuntime).toBeUndefined();
    });
    it('projects delivered instructions only for their current attempt and retires them on End', () => {
        const machine = createVoiceConversationRuntimeMachine();
        const receipt = { serverId: 'home', sessionId: 'target' };
        machine.transitionToConnecting({ controlSessionId: 'a', attemptId: 1 });
        machine.transitionToSpeaking({ controlSessionId: 'a', attemptId: 1 });
        machine.setPreparedInstructionsFor({ controlSessionId: 'a', attemptId: 1, preparedInstructionsFor: receipt });
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()).preparedInstructionsFor).toEqual(receipt);
        machine.transitionToEnding({ controlSessionId: 'a', attemptId: 1 });
        expect(machine.getSnapshot().preparedInstructionsFor).toBeUndefined();
        machine.transitionToDisconnected({ controlSessionId: 'a', attemptId: 1 });
        machine.transitionToConnecting({ controlSessionId: 'a', attemptId: 2 });
        machine.setPreparedInstructionsFor({ controlSessionId: 'a', attemptId: 1, preparedInstructionsFor: receipt });
        expect(machine.getSnapshot().preparedInstructionsFor).toBeUndefined();
    });
    beforeEach(() => {
        createVoiceConversationRuntimeMachine().reset();
    });

    it('projects actual applied local speech and retires it with its owning attempt', () => {
        const machine = createVoiceConversationRuntimeMachine();
        machine.transitionToConnecting({ controlSessionId: 'a' });
        machine.transitionToSpeaking({ controlSessionId: 'a' });
        const voice = { providerContributionId: 'acme.voice/tts', settingFieldPath: 'voiceName', value: 'selected', displayName: 'Selected' };
        machine.setInUseVoice({ controlSessionId: 'a', inUseVoice: voice });
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()).inUseVoice).toEqual(voice);
        machine.transitionToEnding({ controlSessionId: 'a' });
        expect(machine.getSnapshot().inUseVoice).toBeUndefined();
        machine.transitionToConnecting({ controlSessionId: 'b' });
        machine.setInUseVoice({ controlSessionId: 'a', inUseVoice: voice });
        expect(machine.getSnapshot().inUseVoice).toBeUndefined();
    });

    it.each([false, true])('keeps missing installed word segmentation visible through listening startup (connected: %s)', async (connected) => {
        const unavailableIntl = Object.create(Intl);
        Object.defineProperty(unavailableIntl, 'Segmenter', { value: undefined });
        vi.stubGlobal('Intl', unavailableIntl);
        try {
            const machine = createVoiceConversationRuntimeMachine();
            if (connected) machine.transitionToSpeaking({ controlSessionId: 's1' });
            await machine.rearmListening({
                controlSessionId: 's1',
                startListening: async () => ensureInterruptionWordSegmentationAvailable(),
            });
            expect(machine.getSnapshot()).toMatchObject({
                state: 'mic_error',
                error: { kind: 'provider_setup_required', reason: 'voice_text_segmentation_unavailable',
                    presentation: 'error', recoverable: false },
            });
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps an established call connected until listening start confirmation', async () => {
        const deferred = createDeferred<void>();
        const machine = createVoiceConversationRuntimeMachine();
        const readPresentation = () => resolveVoiceSurfaceStatusPresentation(resolveVoiceSurfaceState(
            deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()),
        ));

        machine.transitionToConnecting({ controlSessionId: 's1' });
        machine.transitionToConnected({ controlSessionId: 's1' });
        expect(readPresentation().labelKey).toBe('voiceAssistant.connected');

        const rearmPromise = machine.rearmListening({
            controlSessionId: 's1',
            startListening: () => deferred.promise,
        });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'connected',
        });
        expect(readPresentation().labelKey).toBe('voiceAssistant.connected');

        deferred.resolve();
        await rearmPromise;

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'listening',
            error: null,
        });
        expect(readPresentation().labelKey).toBe('voiceAssistant.listening');
        machine.transitionToEnding({ controlSessionId: 's1' });
        machine.transitionToDisconnected({ controlSessionId: 's1' });
        expect(readPresentation().labelKey).toBe('voiceAssistant.label');
    });

    it('keeps a listening hold visible while its capture producer rearms', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        machine.transitionToListening({ controlSessionId: 's1' });
        const captureReady = createDeferred<void>();
        const rearming = machine.rearmListening({ controlSessionId: 's1', startListening: () => captureReady.promise });
        expect(machine.getSnapshot().state).toBe('listening');
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()))
            .toMatchObject({ status: 'connected', mode: 'listening' });
        captureReady.resolve();
        await rearming;
        expect(machine.getSnapshot().state).toBe('listening');
    });

    it('retiring input to connected cancels its pending listening attempt', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        machine.transitionToConnected({ controlSessionId: 's1' });
        const capture = createDeferred<void>();
        let signal: AbortSignal | undefined;
        const starting = machine.rearmListening({ controlSessionId: 's1', startListening: next => {
            signal = next;
            return capture.promise;
        } });
        machine.transitionToConnected({ controlSessionId: 's1' });
        expect(signal?.aborted).toBe(true);
        capture.resolve();
        await starting;
        expect(machine.getSnapshot()).toMatchObject({ controlSessionId: 's1', state: 'connected' });
    });

    it('keeps three consecutive turn rearms connected until capture is ready', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        machine.transitionToListening({ controlSessionId: 's1' });
        for (let turn = 0; turn < 3; turn++) {
            machine.transitionToSpeaking({ controlSessionId: 's1' });
            const captureReady = createDeferred<void>();
            const rearming = machine.rearmListening({ controlSessionId: 's1', startListening: () => captureReady.promise });
            const pendingCapture = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot());
            expect(pendingCapture.status).toBe('connected');
            expect(pendingCapture.canCommitInput).not.toBe(true);
            captureReady.resolve();
            await rearming;
            expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()))
                .toMatchObject({ status: 'connected', mode: 'listening', canCommitInput: true });
        }
    });

    it('keeps a bounded provider-owned start acquiring beyond the former blanket timeout, then listens', async () => {
        vi.useFakeTimers();
        try {
            const deferred = createDeferred<void>();
            const machine = createVoiceConversationRuntimeMachine();

            const rearmPromise = machine.rearmListening({
                controlSessionId: 's1',
                startListening: () => deferred.promise,
            });

            await vi.advanceTimersByTimeAsync(30);

            expect(machine.getSnapshot()).toMatchObject({
                controlSessionId: 's1',
                state: 'acquiring_mic',
                error: null,
            });

            deferred.resolve();
            await rearmPromise;

            expect(machine.getSnapshot()).toMatchObject({
                controlSessionId: 's1',
                state: 'listening',
                error: null,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('maps rejected startListening calls onto recoverable mic_error', async () => {
        const machine = createVoiceConversationRuntimeMachine();

        await machine.rearmListening({
            controlSessionId: 's1',
            startListening: async () => {
                throw new Error('device_stt_start_failed');
            },
        });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'mic_error',
            error: {
                kind: 'provider_error',
                reason: 'device_stt_start_failed',
                recoverable: true,
            },
        });
    });

    it('keeps micMuted as an orthogonal snapshot attribute', async () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToListening({ controlSessionId: 's1', adapterId: null, attemptId: null });
        machine.setMuted({
            controlSessionId: 's1',
            adapterId: null,
            attemptId: null,
            micMuted: true,
        });
        machine.transitionToSpeaking({ controlSessionId: 's1', adapterId: null, attemptId: null });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'speaking',
            micMuted: true,
        });
    });

    it.each([null, 'happier.voice.openai/realtime-openai'] as const)(
        'preserves mute through End for %s and initializes a fresh attempt independently', (adapterId) => {
            const machine = createVoiceConversationRuntimeMachine();
            const owner = { controlSessionId: 's1', adapterId, attemptId: adapterId === null ? null : 1 };
            machine.transitionToConnecting(owner);
            machine.transitionToListening(owner);
            machine.setMuted({ ...owner, micMuted: true });
            machine.transitionToEnding(owner);
            machine.transitionToDisconnected(owner);
            expect(machine.getSnapshot()).toMatchObject({ state: 'disconnected', micMuted: true });

            machine.transitionToConnecting({ ...owner, attemptId: adapterId === null ? null : 2 });
            expect(machine.getSnapshot()).toMatchObject({ state: 'connecting', micMuted: false });
        },
    );

    it('does not let a replaced realtime owner retain or restore its mute projection', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToConnecting({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.openai/realtime-openai',
            attemptId: 1,
        });
        machine.setMuted({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.openai/realtime-openai',
            attemptId: 1,
            micMuted: true,
        });

        machine.transitionToConnecting({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            attemptId: 2,
        });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            state: 'connecting',
            micMuted: false,
        });

        // This represents a delayed provider-side mute settlement from the
        // replaced OpenAI attempt. It must not overwrite ElevenLabs' current
        // physical/projected microphone state.
        machine.setMuted({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.openai/realtime-openai',
            attemptId: 1,
            micMuted: true,
        });

        expect(machine.getSnapshot().micMuted).toBe(false);

        machine.setMuted({
            controlSessionId: 'voice-session',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            attemptId: 2,
            micMuted: true,
        });

        expect(machine.getSnapshot().micMuted).toBe(true);
    });

    it('supports explicit listening and disconnected lifecycle transitions', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToListening({ controlSessionId: 's1' });
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'listening',
            error: null,
        });

        machine.transitionToDisconnected({
            controlSessionId: 's1',
            error: createVoiceMachineError({ kind: 'transport_disconnect', reason: 'lost connection' }),
        });
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'disconnected',
            error: {
                kind: 'transport_disconnect',
                reason: 'lost connection',
                recoverable: true,
            },
        });
    });

    it('renames the post-transcription compute state to thinking', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToListening({ controlSessionId: 's1' });
        machine.transitionToThinking({ controlSessionId: 's1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'thinking',
            error: null,
        });
    });

    it('records the owning adapter for an entry transition and clears it on disconnect', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToConnecting({ controlSessionId: 's1', adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs' });
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'connecting',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        });

        // A non-owner mid-pipeline transition is rejected (owner guard).
        machine.transitionToSpeaking({ controlSessionId: 's2' });
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'connecting',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
        });

        machine.transitionToDisconnected({ controlSessionId: 's1' });
        expect(machine.getSnapshot()).toMatchObject({
            state: 'disconnected',
            adapterId: null,
            reconnecting: false,
        });
    });

    it('projects reconnecting only for the current adapter and control-session owner', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToConnecting({ controlSessionId: 's1', adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs' });
        machine.transitionToConnected({ controlSessionId: 's1', adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs' });
        machine.setReconnecting({
            controlSessionId: 's1',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            reconnecting: true,
            retryAvailable: true,
        });
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            state: 'connected',
            reconnecting: true,
            reconnectRetryAvailable: true,
        });

        // The controller owns availability: once the retained slot leaves its
        // timer, the snapshot stays reconnecting but must no longer expose Retry.
        machine.setReconnecting({
            controlSessionId: 's1',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            reconnecting: true,
            retryAvailable: false,
        });
        expect(machine.getSnapshot()).toMatchObject({ reconnecting: true });
        expect(machine.getSnapshot().reconnectRetryAvailable).toBeUndefined();

        machine.setReconnecting({
            controlSessionId: 'stale-session',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            reconnecting: false,
        });
        machine.setReconnecting({
            controlSessionId: 's1',
            adapterId: 'happier.voice.openai/realtime-openai',
            reconnecting: false,
        });
        expect(machine.getSnapshot().reconnecting).toBe(true);

        machine.transitionToDisconnected({ controlSessionId: 's1', adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs' });
        expect(machine.getSnapshot().reconnecting).toBe(false);
        expect(machine.getSnapshot().reconnectRetryAvailable).toBeUndefined();
    });

    it('clears a stale realtime owner when a local entry transition starts after a declined realtime attempt', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToConnecting({ controlSessionId: 'realtime-s1', adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs' });
        machine.transitionToDisconnected({
            controlSessionId: 'realtime-s1',
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            error: createVoiceMachineError({ kind: 'provider_error', reason: 'realtime_declined' }),
        });

        // Local adapters intentionally omit adapterId because null is the local
        // engine owner. Starting local capture must replace, not inherit, the
        // retained realtime owner used to project the declined error.
        machine.transitionToAcquiringMic({ controlSessionId: 'local-s1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 'local-s1',
            state: 'acquiring_mic',
            adapterId: null,
            error: null,
        });
    });

    it('rejects an illegal source-state transition as a no-op', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToEnding({ controlSessionId: 's1' });
        // ending -> speaking is not a legal transition; it must be ignored.
        machine.transitionToSpeaking({ controlSessionId: 's1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'ending',
        });
    });

    it('ignores late listening confirmations after the machine resets the active session', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToAcquiringMic({ controlSessionId: 's1' });
        machine.reset();
        machine.confirmListeningStarted({ controlSessionId: 's1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: null,
            state: 'disconnected',
            error: null,
        });
    });

    it('ignores late listening confirmations after control session ownership retargets', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToAcquiringMic({ controlSessionId: 's1' });
        machine.transitionToAcquiringMic({ controlSessionId: 's2' });
        machine.confirmListeningStarted({ controlSessionId: 's1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's2',
            state: 'acquiring_mic',
            error: null,
        });
    });

    it('can enter acquiring_mic before a recorder-backed listen path finishes starting', () => {
        const machine = createVoiceConversationRuntimeMachine();

        machine.transitionToAcquiringMic({ controlSessionId: 's1' });

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'acquiring_mic',
            error: null,
        });
    });

    it('ignores a stale rearm rejection after control session ownership retargets', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        const deferred = createDeferred<void>();

        const rearmPromise = machine.rearmListening({
            controlSessionId: 's1',
            startListening: () => deferred.promise,
        });

        // A newer owner takes over while the first start is still in flight.
        machine.transitionToAcquiringMic({ controlSessionId: 's2' });

        // The losing start now rejects late — it must not stomp mic_error onto s2.
        deferred.reject(new Error('device_stt_start_failed'));
        await rearmPromise;

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's2',
            state: 'acquiring_mic',
            error: null,
        });
    });

    it('ignores a stale rearm completion after control session ownership retargets', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        const deferred = createDeferred<void>();

        const rearmPromise = machine.rearmListening({
            controlSessionId: 's1',
            startListening: () => deferred.promise,
        });

        machine.transitionToAcquiringMic({ controlSessionId: 's2' });
        deferred.resolve();
        await rearmPromise;

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's2',
            state: 'acquiring_mic',
            error: null,
        });
    });

    it('aborts the in-flight provider start when the runtime is explicitly reset', async () => {
        const machine = createVoiceConversationRuntimeMachine();
        let observedSignal: AbortSignal | undefined;
        const rearmPromise = machine.rearmListening({
            controlSessionId: 's1',
            startListening: (signal) => {
                observedSignal = signal;
                return new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
            },
        });

        expect(observedSignal?.aborted).toBe(false);
        machine.reset();
        expect(observedSignal?.aborted).toBe(true);
        await rearmPromise;

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: null,
            state: 'disconnected',
            error: null,
        });
    });

    it.each([false, true])('aborts the in-flight provider start when the owning session disconnects (connected: %s)', async (connected) => {
        const machine = createVoiceConversationRuntimeMachine();
        if (connected) machine.transitionToSpeaking({ controlSessionId: 's1' });
        let observedSignal: AbortSignal | undefined;
        const rearmPromise = machine.rearmListening({
            controlSessionId: 's1',
            startListening: (signal) => {
                observedSignal = signal;
                return new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
            },
        });

        machine.transitionToDisconnected({ controlSessionId: 's1' });

        expect(observedSignal?.aborted).toBe(true);
        await rearmPromise;
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'disconnected',
            error: null,
        });
    });

    it('interrupts speaking and rearms listening through the machine owner seam', async () => {
        const deferred = createDeferred<void>();
        const machine = createVoiceConversationRuntimeMachine();
        const startListening = vi.fn(() => deferred.promise);

        machine.transitionToSpeaking({ controlSessionId: 's1' });
        const rearmPromise = machine.interruptAndRearmListening({
            controlSessionId: 's1',
            startListening,
        });

        expect(startListening).toHaveBeenCalledTimes(1);
        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'connected',
            error: null,
        });

        deferred.resolve();
        await rearmPromise;

        expect(machine.getSnapshot()).toMatchObject({
            controlSessionId: 's1',
            state: 'listening',
            error: null,
        });
    });
});
