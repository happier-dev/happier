import { createAttemptGuard } from '@/utils/timing/attemptGuard';
import type { VoiceRealtimeConnection } from '@happier-dev/plugin-sdk/voice/client';

export type VoicePlaybackInterruptionMode = ReturnType<
    VoiceRealtimeConnection['beginOutputInterruptionCandidate']
>;
export type VoicePlaybackInterruptionResolution = Parameters<
    VoiceRealtimeConnection['resolveOutputInterruptionCandidate']
>[0];

export type VoicePlaybackTarget = Readonly<{
    stop: () => void;
    beginCandidate?: () => VoicePlaybackInterruptionMode;
    resolveCandidate?: (resolution: VoicePlaybackInterruptionResolution) => void;
}>;

export type VoicePlaybackStopperRegistrar = ((stopper: () => void) => () => void) & Readonly<{
    registerTarget?: (target: VoicePlaybackTarget) => () => void;
    captureAttempt?: () => VoicePlaybackStopperRegistrar;
}>;

export type VoicePlaybackController = Readonly<{
    captureEpoch: () => number;
    isEpochCurrent: (epoch: number) => boolean;
    beginInterruptionCandidate: () => VoicePlaybackInterruptionMode;
    resolveInterruptionCandidate: (resolution: VoicePlaybackInterruptionResolution) => void;
    interrupt: () => void;
    registerTarget: (target: VoicePlaybackTarget) => () => void;
    registerStopper: VoicePlaybackStopperRegistrar;
    /** Fills the silence that began at `since` with a soft sound now and then. `null` ends it. */
    setWaitingCue: (since: number | null, play: (register: VoicePlaybackStopperRegistrar) => Promise<void>) => Promise<void>;
}>;

/** Lets the outer owner hold, resume and stop speech that plays through its own `playback`. */
export function registerNestedPlayback(
    register: VoicePlaybackStopperRegistrar,
    playback: Pick<VoicePlaybackController, 'beginInterruptionCandidate' | 'resolveInterruptionCandidate'>,
    stop: () => void,
): () => void {
    return register.registerTarget?.({
        stop,
        beginCandidate: playback.beginInterruptionCandidate,
        // A confirmed interruption arrives as `stop`.
        resolveCandidate: resolution => {
            if (resolution === 'false_alarm') playback.resolveInterruptionCandidate(resolution);
        },
    }) ?? register(stop);
}

/** An answer that comes about this soon after the person stopped needs no sound. */
const WAITING_CUE_AFTER_MS = 1_500;
const WAITING_CUE_AGAIN_MS = 4_000;

export function createVoicePlaybackController(): VoicePlaybackController {
    // The playback "epoch" is a latest-wins generation token: callers capture it
    // before async work and re-check it before committing playback; `interrupt()`
    // advances the generation so stale completions drop out. Back it with the
    // shared AttemptGuard so this staleness logic has one owner.
    const playbackGuard = createAttemptGuard();
    let activeTarget: VoicePlaybackTarget | null = null;
    let playbackEpoch = playbackGuard.next();
    let pendingInterrupt = false;
    let candidateActive = false;
    let candidateMode: VoicePlaybackInterruptionMode = 'unsupported';
    let waitingSince: number | null = null;
    let lastWaitingCueAt = 0;

    const stopTarget = (target: VoicePlaybackTarget): void => {
        try {
            target.stop();
        } catch {
            // best-effort only
        }
    };

    const registerTargetForAttempt = (
        target: VoicePlaybackTarget,
        attemptEpoch: number | null,
    ): (() => void) => {
        if (attemptEpoch !== null && !playbackGuard.isCurrent(attemptEpoch)) {
            stopTarget(target);
            return () => {};
        }

        const replacedTarget = activeTarget;
        if (replacedTarget && replacedTarget !== target) {
            stopTarget(replacedTarget);
        }
        activeTarget = target;

        let stoppedByPendingInterrupt = false;
        if (attemptEpoch !== null) {
            // An epoch-bound target created after the latest interrupt belongs
            // to a new attempt. It may consume the pending latch without
            // admitting any older attempt, because stale epochs are rejected
            // before they can replace the active target.
            pendingInterrupt = false;
        } else if (pendingInterrupt) {
            pendingInterrupt = false;
            stopTarget(target);
            stoppedByPendingInterrupt = true;
        }
        if (!stoppedByPendingInterrupt && candidateActive) {
            try {
                candidateMode = target.beginCandidate?.() ?? 'unsupported';
            } catch {
                candidateMode = 'unsupported';
            }
        }

        return () => {
            if (activeTarget === target) {
                activeTarget = null;
            }
        };
    };

    const createStopperRegistrar = (attemptEpoch: number | null): VoicePlaybackStopperRegistrar => {
        let registrar!: VoicePlaybackStopperRegistrar;
        registrar = Object.assign(
            (stopper: () => void) => registerTargetForAttempt({ stop: stopper }, attemptEpoch),
            {
                registerTarget: (target: VoicePlaybackTarget) => registerTargetForAttempt(target, attemptEpoch),
                captureAttempt: () => attemptEpoch === null
                    ? createStopperRegistrar(playbackEpoch)
                    : registrar,
            },
        );
        return registrar;
    };

    const registerTarget = (target: VoicePlaybackTarget): (() => void) =>
        registerTargetForAttempt(target, null);
    const registerStopper = createStopperRegistrar(null);

    const interrupt = (): void => {
        playbackEpoch = playbackGuard.next();

        if (candidateActive) {
            const target = activeTarget;
            candidateActive = false;
            candidateMode = 'unsupported';
            try {
                target?.resolveCandidate?.('confirmed');
            } catch {
                // Destructive stop below remains authoritative.
            }
        }

        const target = activeTarget;
        if (!target) {
            pendingInterrupt = true;
            return;
        }

        pendingInterrupt = false;
        try {
            target.stop();
        } catch {
            // best-effort only
        }
    };

    return {
        captureEpoch: () => playbackEpoch,
        isEpochCurrent: (epoch: number) => playbackGuard.isCurrent(epoch),
        beginInterruptionCandidate: () => {
            if (candidateActive) return candidateMode;
            candidateActive = true;
            const target = activeTarget;
            try {
                candidateMode = target?.beginCandidate?.() ?? 'unsupported';
            } catch {
                candidateMode = 'unsupported';
            }
            return candidateMode;
        },
        resolveInterruptionCandidate: (resolution) => {
            if (!candidateActive) return;
            if (resolution === 'confirmed') {
                interrupt();
                return;
            }
            const target = activeTarget;
            candidateActive = false;
            candidateMode = 'unsupported';
            try {
                target?.resolveCandidate?.('false_alarm');
            } catch {
                // A failed best-effort restore must not become a destructive stop.
            }
        },
        interrupt,
        registerTarget,
        registerStopper,
        setWaitingCue: async (since, play) => {
            if (waitingSince === since) return;
            waitingSince = since;
            interrupt();
            if (since === null) return;
            const epoch = playbackEpoch;
            const register = registerStopper.captureAttempt!();
            while (playbackGuard.isCurrent(epoch)) {
                const nextAt = Math.max(since + WAITING_CUE_AFTER_MS, lastWaitingCueAt + WAITING_CUE_AGAIN_MS);
                await new Promise<void>(resolve => {
                    const timer = setTimeout(() => { release(); resolve(); }, Math.max(0, nextAt - Date.now()));
                    const release = register(() => { clearTimeout(timer); resolve(); });
                });
                if (!playbackGuard.isCurrent(epoch)) return;
                lastWaitingCueAt = Date.now();
                await play(register);
            }
        },
    };
}
