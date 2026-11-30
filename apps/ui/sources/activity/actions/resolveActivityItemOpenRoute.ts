import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';

import type { ActivityAttentionItem } from '../attention/activityAttentionTypes';
import { activityItemInstanceKey } from '../source/activityItemInstanceKey';

export const ACTIVITY_ITEM_OPEN_TARGET_PREFIX = 'open-activity-item:';

export function activityItemInteractionTarget(item: ActivityAttentionItem): string {
    const occurrence = activityItemInstanceKey(item.scope, JSON.stringify([item.sourceKey, item.occurrenceKey]));
    return `${ACTIVITY_ITEM_OPEN_TARGET_PREFIX}${occurrence}`;
}

/** A surface's current admission is necessary, and navigation always uses the current viewer. */
export function resolveActivityItemOpenRoute(
    target: string,
    admitted: readonly ActivityAttentionItem[] | undefined,
): ReturnType<typeof admitInternalRouteHref> | null {
    const item = admitted?.find(candidate => activityItemInteractionTarget(candidate) === target);
    if (!item || !areServerAccountScopesEqual(item.scope,
        readCurrentServerCredentialAccountScopeLifetime(item.scope.serverId)?.scope)) return null;
    return admitInternalRouteHref(item.openRoute);
}
