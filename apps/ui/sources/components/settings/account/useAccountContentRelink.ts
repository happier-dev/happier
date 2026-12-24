import { useMemo } from 'react';

import { needsPairingContentRelink } from '@/auth/storage/tokenStorage';
import type { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readBoundServerCredentials } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

export function useAccountContentRelink(
    router: Pick<ReturnType<typeof useRouter>, 'push'>,
    scope: ServerAccountScope | null,
): (() => void) | undefined {
    const serverId = scope?.serverId;
    const repairAccountId = scope?.accountId;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const credentials = binding?.isCurrent() && binding.accountId === repairAccountId && resolution.kind === 'bound'
        ? readBoundServerCredentials(resolution) ?? null : null;
    return useMemo(() => {
        if (!serverId || !repairAccountId || !needsPairingContentRelink(credentials)) return undefined;
        return () => router.push({ pathname: '/restore/show-qr', params: { serverId, repairAccountId } });
    }, [credentials, repairAccountId, router, serverId]);
}
