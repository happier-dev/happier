import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useLatestUnseenSessionHandoffFailure } from '@/sync/domains/actionOperations/useActionOperations';
import { t } from '@/text';

import { openObservedSessionHandoffProgressModal } from './openSessionHandoffProgressModal';

export function SessionHandoffFailureNotice({ scope, sessionId }: Readonly<{ scope: ServerAccountScope; sessionId: string }>) {
    const handoff = useLatestUnseenSessionHandoffFailure({ ...scope, sessionId });
    if (!handoff) return null;
    const { requestId } = handoff;

    return (
        <ComposerAuxiliaryFrame>
            <WarningActionBanner
                testID="session-handoff-failure-notice"
                title={t('sessionHandoff.failure.title')}
                {...(requestId ? {
                    actionTestID: 'session-handoff-failure-details',
                    actionLabel: t('common.details'),
                    actionAccessibilityLabel: t('common.details'),
                    onActionPress: () => {
                        openObservedSessionHandoffProgressModal({ ...scope, sessionId, requestId });
                    },
                } : {})}
            />
        </ComposerAuxiliaryFrame>
    );
}
