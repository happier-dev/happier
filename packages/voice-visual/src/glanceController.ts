import type { VoiceVisualGlanceHost as GlanceHost } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export type { VoiceVisualGlanceHost as GlanceHost } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type GlanceRefusal = Readonly<{ ok: false; errorCode: string }>;
type HeldInput = Readonly<{ release(): void | Promise<void> }>;
type HoldGesture = { cancel: AbortController; held?: HeldInput };

export function createGlanceController(host: GlanceHost, surfaceSignal: AbortSignal) {
    let gesture: HoldGesture | null = null;

    function finishHold(commit: boolean): void | Promise<void> {
        const active = gesture;
        gesture = null;
        if (!active) return;

        if (commit && active.held) return active.held.release();
        active.cancel.abort();
    }

    surfaceSignal.addEventListener('abort', () => finishHold(false), { once: true });

    return {
        async beginHold(): Promise<Readonly<{ ok: true }> | GlanceRefusal> {
            if (surfaceSignal.aborted) return { ok: false, errorCode: 'hold_cancelled' };
            if (gesture) return { ok: false, errorCode: 'hold_in_progress' };

            const active: HoldGesture = { cancel: new AbortController() };
            gesture = active;
            try {
                const result = await host.beginHold(host.readAttemptId(), active.cancel.signal);
                if (!result.ok) return result;
                if (active.cancel.signal.aborted) {
                    return { ok: false, errorCode: 'hold_cancelled' };
                }
                active.held = result.held;
                return { ok: true };
            } finally {
                if (gesture === active && !active.held) gesture = null;
            }
        },
        releaseHold: () => finishHold(true),
        cancelHold: () => finishHold(false),
    };
}
