import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { t } from '@/text';
import { requestOpenExternalUrlResult } from '@/utils/url/requestOpenExternalUrl';

export async function openExternalUrlWithFeedback(url: string, options?: Parameters<typeof requestOpenExternalUrlResult>[1]): Promise<void> {
    const result = await requestOpenExternalUrlResult(url, options);
    if (!result.ok) {
        const { presentActionTurnedOffNoticeIfOff } = await import('@/sync/ops/actions/actionTurnedOffNotice');
        if (presentActionTurnedOffNoticeIfOff(result, 'links.openExternal')) return;
        const { alertActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        alertActionExecutionFailure(result, { fallbackMessage: t('connectedServices.oauthPaste.alerts.failedToOpenUrl') });
        return;
    }
    const { presentActionExecutionResult } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    presentActionExecutionResult(result);
}

export function useOpenExternalUrl(url: string) {
    return useHappyAction(() => openExternalUrlWithFeedback(url));
}
