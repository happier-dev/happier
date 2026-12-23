import * as React from 'react';

import type { VoiceVisualGlanceController } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveDirectedVoicePlaybackControl } from '@/voice/runtime/input/resolveBackchannelDecision';
import {
    getRegisteredVoiceVisualFeature,
    getVoiceSessionAttemptId,
    subscribeToVoiceSessionSnapshot,
} from '@/voice/session/voiceSessionStore';

export function useVoiceGlanceHold(
    voice: VoiceAttemptControlProjection,
    onBargeIn: () => void | Promise<boolean>,
) {
    const holdEnabled = useLocalSetting('voiceHoldToTalkEnabled');
    const activeAttempt = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, getVoiceSessionAttemptId, getVoiceSessionAttemptId);
    const attemptId = holdEnabled && voice.canHoldToTalk && !voice.targetSessionAddress ? activeAttempt : null;
    const [mounted, setMounted] = React.useState<Readonly<{
        attemptId: string;
        controller: VoiceVisualGlanceController;
        signal: AbortSignal;
    }> | null>(null);
    const begin = useEventCallback(voice.beginHoldToTalk);
    const stopPlayback = useEventCallback(onBargeIn);
    const end = useEventCallback(voice.onToggle);

    React.useEffect(() => {
        if (!attemptId) return;
        const signal = new AbortController();
        const registration = getRegisteredVoiceVisualFeature(attemptId);
        if (!registration) return;
        fireAndForget(registration.then(feature => {
            if (signal.signal.aborted || !feature?.available) return;
            const controller = feature.createGlanceController({
                readAttemptId: getVoiceSessionAttemptId,
                async beginHold(expectedAttemptId, cancelSignal) {
                    if (expectedAttemptId !== attemptId) return { ok: false, errorCode: 'hold_cancelled' };
                    const input = begin();
                    if (!input) return { ok: false, errorCode: 'voice_turn_action_unsupported' };
                    const cancel = () => fireAndForget(input.cancel(), { tag: 'VoiceGlance.cancelHold' });
                    cancelSignal.addEventListener('abort', cancel, { once: true });
                    let admitted = false;
                    try {
                        if (await input.ready && !cancelSignal.aborted) {
                            admitted = true;
                            return { ok: true, held: {
                                release() {
                                    cancelSignal.removeEventListener('abort', cancel);
                                    return input.release();
                                },
                            } };
                        }
                    } catch (error) {
                        cancel();
                        throw error;
                    } finally {
                        if (!admitted) cancelSignal.removeEventListener('abort', cancel);
                    }
                    return { ok: false, errorCode: 'hold_cancelled' };
                },
                // This host presents the held microphone. The composer owns typed turns.
                submitText: async () => ({ ok: false, errorCode: 'voice_turn_action_unsupported' }),
                classifyDirectedSpeech(text) {
                    const command = resolveDirectedVoicePlaybackControl(text);
                    return command === 'hang_up' ? command : command ? 'stop_playback' : null;
                },
                async stopPlayback() { await stopPlayback(); },
                async endAttempt() { await end(); },
            }, signal.signal);
            setMounted({ attemptId, controller, signal: signal.signal });
        }), { tag: 'VoiceGlance.registerHold' });
        return () => signal.abort();
    }, [attemptId, begin, end, stopPlayback]);

    const controller = mounted && mounted.attemptId === attemptId && !mounted.signal.aborted ? mounted.controller : null;
    const beginHoldToTalk = React.useMemo(() => controller ? () => {
        const ready = controller.beginHold().then(result => result.ok);
        fireAndForget(ready, { tag: 'VoiceGlance.beginHold' });
        return {
            ready,
            async release() { await controller.releaseHold(); },
            async cancel() { await controller.cancelHold(); },
        };
    } : undefined, [controller]);
    const interrupt = React.useCallback(async () => {
        await controller?.cancelHold();
        return stopPlayback();
    }, [controller, stopPlayback]);
    return { beginHoldToTalk, onBargeIn: controller ? interrupt : onBargeIn };
}
