import type { TeamCredentialResourceSourcePresentationV1 } from '@happier-dev/protocol/teams';
import { CONNECTED_ACCOUNTS_SETTINGS_ROUTE } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { teamCredentialDetailPath } from '../teamsRoutes';

export function credentialShareRecoveryPath(
    address: Readonly<{ serverId: string; teamId: string | null }>,
    resourceId: string,
    sourceKind?: TeamCredentialResourceSourcePresentationV1['kind'],
) {
    if (address.teamId !== null) {
        return teamCredentialDetailPath({ serverId: address.serverId, teamId: address.teamId }, resourceId);
    }
    return sourceKind === 'provider' ? '/(app)/settings/providers' : CONNECTED_ACCOUNTS_SETTINGS_ROUTE;
}
