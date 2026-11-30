import { useMemo } from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ActivityAttentionItem } from '../attention/activityAttentionTypes';
import type { ActivityAttentionSource } from '../source/activityAttentionSourceTypes';
import type { MountedActivityAttentionSource } from '../source/useActivityAttentionSource';

/** An item can be the only work on a Home. Its scope comes from the same credential-bound mute census. */
export function useActivityDeliveryScopes(
    sessionScopes: MountedActivityAttentionSource['audienceScopes'],
    items: readonly ActivityAttentionItem[] | undefined,
    mutes: ActivityAttentionSource['accountDeliveryMutesByServerId'],
) {
    return useMemo(() => {
        if (!items?.length) return sessionScopes;
        const scopes = new Map<string, ServerAccountScope>(sessionScopes);
        for (const { scope } of items) {
            const bound = mutes?.[scope.serverId]?.scope;
            if (bound && !scopes.has(scope.serverId)) scopes.set(scope.serverId, bound);
        }
        return scopes;
    }, [items, mutes, sessionScopes]);
}
