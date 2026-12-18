import * as React from 'react';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useAccountSupporterRingVisible } from '@/sync/domains/plans/useAccountSupporterRingVisible';

export function AccountAvatar(props: Pick<React.ComponentProps<typeof Avatar>, 'id' | 'imageUrl' | 'thumbhash'> & { size: number }) {
    const enabled = useFeatureDecision('supporter')?.state === 'enabled';
    const supporterRing = useAccountSupporterRingVisible(enabled);
    return <Avatar {...props} supporter={supporterRing} />;
}
