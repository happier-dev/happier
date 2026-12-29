import * as React from 'react';

import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';

import { useStoredAccountServiceSignIn } from '@/components/account/auth/useAccountServiceSignedInName';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useAccountServiceCommunity } from '@/components/store/publish/useAccountServiceCommunity';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveSelectedAccountServiceEndpoint, subscribeAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';

/**
 * Whether a Cloud feature's entry point may make its one quiet connect offer (owner 2026-12-05 §5): the Home allows the
 * feature and suggestions, this Account has not turned suggestions off (both in the `happierCloud.suggest` decision),
 * and this device holds no Happier Cloud sign-in. An unread or unreadable sign-in offers nothing. Signing in to publish
 * is offered only once the community's server lists community items and takes new Accounts.
 */
export function useHappierCloudSuggestion(
    scope: ServerAccountScope,
    featureId: 'happierCloud.publishToCommunity' | 'happierCloud.hostLinks',
): boolean {
    const home = { scopeKind: 'spawn', serverId: scope.serverId } as const;
    const allowed = useFeatureEnabled(featureId, home);
    const suggested = useFeatureEnabled('happierCloud.suggest', home);
    const service = React.useSyncExternalStore(subscribeAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint, resolveSelectedAccountServiceEndpoint);
    const enabled = allowed && suggested && isHappierCloudServerUrl(service.url)
        && !areServerProfileIdentifiersEquivalent(scope.serverId, service.serverIdentityId);
    const { signedIn } = useStoredAccountServiceSignIn(enabled ? service : { url: '' });
    // A service this device never signed in to has no identity yet, so there is no stored sign-in to read.
    const offer = enabled && (!service.serverIdentityId || signedIn === false);
    const community = useAccountServiceCommunity(service, offer && featureId === 'happierCloud.publishToCommunity');
    return offer && (featureId !== 'happierCloud.publishToCommunity' || community.open && community.takesSignUps);
}

/** Where every connect offer goes: the Account settings that sign this device in to Happier Cloud. */
export function useConnectHappierCloud(onRequestClose?: () => void): () => void {
    const router = useRouter();
    return React.useCallback(() => {
        onRequestClose?.();
        router.push('/settings/account');
    }, [onRequestClose, router]);
}
