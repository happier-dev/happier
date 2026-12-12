import * as React from 'react';
import type { CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { subscribeAccountDirectoryCredentialMutations } from '@/auth/storage/tokenStorage';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { createDesignCloudPreviewPublicLink } from '@/sync/api/accountDirectory/designCloudPreviewPublicLink';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveUniqueServerProfileByUrl, subscribeAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';

type ConnectedCloud = Readonly<{
    key: string;
    destination: CloudDesignPreviewDestinationV1;
    link: ReturnType<typeof createDesignCloudPreviewPublicLink>;
}>;

export function useDesignCloudLinkDestination(scope: ServerAccountScope, eligible: boolean) {
    const enabled = useFeatureEnabled(eligible ? 'happierCloud.hostLinks' : null, { scopeKind: 'spawn', serverId: scope.serverId });
    const [connected, setConnected] = React.useState<ConnectedCloud>();
    const [selection, select] = React.useState<'home' | 'cloud'>('home');
    React.useEffect(() => {
        if (!enabled) {
            setConnected(undefined);
            select('home');
            return;
        }
        let pending: AbortController | undefined;
        const resolve = () => {
            pending?.abort();
            const { signal } = pending = new AbortController();
            setConnected(undefined);
            select('home');
            void import('@/sync/api/accountDirectory/designCloudPreviewPublicLink').then(async bridge => {
                if (signal.aborted) return;
                const destination = await bridge.resolveDesignCloudPreviewDestination(signal);
                if (signal.aborted) return;
                const destinationProfile = resolveUniqueServerProfileByUrl(destination.endpoint, { includeCanonicalServerUrl: true });
                if (areServerProfileIdentifiersEquivalent(scope.serverId, destination.serverIdentityId)
                    || areServerProfileIdentifiersEquivalent(scope.serverId, destinationProfile?.id)) return;
                setConnected({
                    key: JSON.stringify([destination.endpoint, destination.serverIdentityId, destination.accountId]),
                    destination,
                    link: bridge.createDesignCloudPreviewPublicLink({ scope, destination }),
                });
            }).catch(() => {});
        };
        const unsubscribeEndpoint = subscribeAccountServiceEndpoint(resolve);
        const unsubscribeCredential = subscribeAccountDirectoryCredentialMutations(resolve);
        resolve();
        return () => {
            pending?.abort();
            unsubscribeEndpoint();
            unsubscribeCredential();
        };
    }, [enabled, scope.serverId, scope.accountId]);
    const cloud = enabled ? connected : undefined;
    return { cloud, selection: cloud ? selection : 'home' as const, select };
}
