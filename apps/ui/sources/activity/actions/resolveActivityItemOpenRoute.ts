import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';

import type { ActivityAttentionItem } from '../attention/activityAttentionTypes';

export const ACTIVITY_ITEM_OPEN_TARGET_PREFIX = 'open-activity-item:';

/** A surface's current admission is necessary, and navigation always uses the current viewer. */
export function resolveActivityItemOpenRoute(
    itemKey: string | undefined,
    admitted: readonly ActivityAttentionItem[] | undefined,
) {
    if (!itemKey) return null;
    const item = admitted?.find(candidate => candidate.activityInstanceKey === itemKey);
    if (!item || !areServerAccountScopesEqual(item.scope,
        readCurrentServerCredentialAccountScopeLifetime(item.scope.serverId)?.scope)) return null;
    return admitInternalRouteHref(item.openRoute);
}
