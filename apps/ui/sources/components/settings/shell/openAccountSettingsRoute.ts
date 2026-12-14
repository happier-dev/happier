import { getCurrentAuth } from '@/auth/context/currentAuth';
import { Modal } from '@/modal';
import { openRouteWithEstablishedHome } from '@/sync/domains/server/selection/openRouteWithEstablishedHome';
import { t } from '@/text';

export async function openAccountSettingsRoute(serverId: string | null, navigate: () => void): Promise<void> {
    if (!serverId) {
        Modal.alert(t('common.error'), t('common.unavailable'));
        return;
    }
    try {
        const result = await openRouteWithEstablishedHome({
            serverId,
            refreshAuth: getCurrentAuth()?.refreshFromActiveServer,
            navigate,
        });
        if (result === 'blocked') Modal.alert(t('common.error'), t('common.unavailable'));
    } catch (error) {
        const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.unavailable')));
    }
}
