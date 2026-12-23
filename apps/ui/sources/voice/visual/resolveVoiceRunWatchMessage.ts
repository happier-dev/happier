import type { VoiceVisualWatchState } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export function resolveVoiceRunWatchMessage(state: VoiceVisualWatchState | null): string | null {
    if (state?.kind === 'run' && state.status === 'finished') {
        if (state.runStatus === 'cancelled') return t('voicePresence.runWatch.cancelled');
        return state.runStatus === 'failed' || state.runStatus === 'timeout' ? t('voicePresence.runWatch.failed') : t('voicePresence.runWatch.finished');
    }
    if (state?.status !== 'unavailable') return null;
    const fallback = t('voicePresence.runWatch.unavailable');
    return resolveActionExecutionFailureMessage(state.cause ?? { ok: false, errorCode: state.code }, fallback) ?? fallback;
}
