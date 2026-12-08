import { useMemo } from 'react';

import { needsPairingContentRelink, type AuthCredentials } from '@/auth/storage/tokenStorage';
import type { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';

export function useAccountContentRelink(
    router: Pick<ReturnType<typeof useRouter>, 'push'>,
    scope: AccountSettingsScope | null,
    authenticatedAccountId: string | null,
    credentials: AuthCredentials | null,
): (() => void) | undefined {
    const serverId = scope?.serverId;
    const repairAccountId = scope?.accountId === authenticatedAccountId && needsPairingContentRelink(credentials)
        ? authenticatedAccountId
        : null;
    return useMemo(() => serverId && repairAccountId
        ? () => router.push({ pathname: '/restore/show-qr', params: { serverId, repairAccountId } })
        : undefined, [repairAccountId, router, serverId]);
}
