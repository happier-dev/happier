import { SUPPORTER_GITHUB_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { canPublishGitHubLogin } from '@/sync/domains/purchases/purchaseFlow';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';

export async function openSupporterGitHubLink(actions: ReturnType<typeof createDefaultActionExecutor>) {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) return 'unavailable';
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    try {
        // The person chooses whether their GitHub name is public. Without that choice there is nothing to ask.
        const consent = canPublishGitHubLogin()
            ? await Modal.confirm(t('planSurface.claimGitHubShort'), undefined, {
                cancelText: t('common.cancel'), confirmText: t('common.continue'), signal: controller.signal,
                toggle: { label: t('planSurface.publishGitHubLogin') },
            })
            : { confirmed: true, checked: false };
        if (!consent.confirmed || controller.signal.aborted) return 'cancelled';
        const result = await actions.execute(SUPPORTER_GITHUB_LINK_ACTION_ID_V1, consent.checked ? { publishGitHubLogin: true } : {}, {
            surface: 'ui',
            serverId: lifetime.scope.serverId,
            expectedAccountId: lifetime.scope.accountId,
            signal: controller.signal,
        });
        return result.ok ? 'opened' : 'unavailable';
    } finally {
        retirement.dispose();
    }
}
