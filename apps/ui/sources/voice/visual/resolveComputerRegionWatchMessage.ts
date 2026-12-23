import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { RegionWatchState } from './registerVoiceVisualFeature';

export function resolveComputerRegionWatchMessage(region: RegionWatchState | null): string {
    if (region?.status === 'changed' || (region?.status === 'watching' && 'changes' in region)) {
        return t('voicePresence.heldPicture.changed');
    }
    if (region?.status === 'unavailable') {
        const fallback = t('voicePresence.heldPicture.unavailable');
        return resolveActionExecutionFailureMessage(region.cause ?? { ok: false, errorCode: region.code }, fallback) ?? fallback;
    }
    return '';
}
