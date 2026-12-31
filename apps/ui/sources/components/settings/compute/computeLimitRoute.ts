import { homeAdministrationComputePath, homeAdministrationComputeProviderPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { teamComputePath, teamComputeProviderPath } from '@/components/settings/teams/teamsRoutes';

/** Where the spending limit of rented computers is set: the Team's that pays for them, else the Home's. */
export function computeLimitRoute({ serverId, teamId, providerId }: Readonly<{ serverId: string; teamId?: string; providerId?: string }>) {
  if (teamId) {
    const address = { serverId, teamId };
    return providerId ? teamComputeProviderPath(address, providerId) : teamComputePath(address);
  }
  return providerId ? homeAdministrationComputeProviderPath(serverId, providerId) : homeAdministrationComputePath(serverId);
}
