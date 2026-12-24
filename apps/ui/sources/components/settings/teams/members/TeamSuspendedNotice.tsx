import * as React from 'react';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';

/**
 * What a suspended member sees in place of the Team: their membership is suspended, and an admin is
 * who can end it. No action is offered. Neutral, because nothing here is a failure.
 */
export const TeamSuspendedNotice = React.memo(function TeamSuspendedNotice() {
    return (
        <AttentionBanner
            testID="team-overview-suspended"
            tone="neutral"
            title={t('teams.overview.suspendedTitle')}
            description={t('teams.overview.suspendedBody')}
        />
    );
});
