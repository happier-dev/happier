import type { VoiceVisualWatchState } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** `sessionName` is set when the watch follows a whole Session instead of one Run. */
export type VoiceRunWatchState = VoiceVisualWatchState & Readonly<{ sessionName?: string }>;

export function resolveVoiceRunWatchMessage(state: VoiceRunWatchState | null): string | null {
    const name = state?.sessionName;
    const say = (result: 'finished' | 'failed' | 'cancelled' | 'unavailable') =>
        name === undefined ? t(`voicePresence.runWatch.${result}`) : t(`voicePresence.sessionWatch.${result}`, { name });
    if (state?.kind === 'run' && state.status === 'finished') {
        if (state.runStatus === 'cancelled') return say('cancelled');
        return say(state.runStatus === 'failed' || state.runStatus === 'timeout' ? 'failed' : 'finished');
    }
    if (state?.status !== 'unavailable') return null;
    const fallback = say('unavailable');
    return resolveActionExecutionFailureMessage(state.cause ?? { ok: false, errorCode: state.code }, fallback) ?? fallback;
}
