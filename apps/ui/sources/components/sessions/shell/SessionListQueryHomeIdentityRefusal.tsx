import * as React from 'react';

import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export function SessionListQueryHomeIdentityRefusal(props: Readonly<{ serverId: string; testID?: string }>) {
    const { serverId, testID } = props;
    return <SurfaceStateCard
        testID={testID}
        title={t('errors.homeIdentityMismatch', { home: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId) })}
        kind="error"
        size="line"
        action={{ label: t('common.retry'), onPress: () => {
            fireAndForget(retryServerFeaturesSnapshot({ serverId }), { tag: 'SessionListQuery.retryHomeIdentity' });
        } }}
    />;
}
