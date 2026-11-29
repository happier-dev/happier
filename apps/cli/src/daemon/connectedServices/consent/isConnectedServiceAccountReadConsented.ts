import { isConnectedServiceProviderAccountAccessAllowed, type ConnectedServiceAccountUsageReadSettings } from '@happier-dev/agents';
import type { ConnectedServiceId } from '@happier-dev/protocol';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

export function readActiveConnectedServiceAccountUsageReadSettings(): ConnectedServiceAccountUsageReadSettings | null {
  const settings = getActiveAccountSettingsSnapshot()?.settings;
  if (!settings) return null;
  return {
    byServiceId: settings.connectedServicesAccountUsageReadsByServiceIdV1 ?? null,
    legacyByAgentId: settings.connectedServicesAccountStatusByAgentIdV1 ?? null,
  };
}

/**
 * The host's single answer to "may Happier read this account's provider status": the service's
 * "Read account usage" switch (declared default when unset), or pool membership for a service
 * whose reads are off by default (the process's active account settings unless the caller holds
 * them). Every quota, probe and verification-lookup path asks here; runtime events are not reads.
 */
export function isConnectedServiceAccountReadConsented(input: Readonly<{
  serviceId: ConnectedServiceId;
  poolMember: boolean;
  settings?: ConnectedServiceAccountUsageReadSettings | null;
}>): boolean {
  return isConnectedServiceProviderAccountAccessAllowed({
    serviceId: input.serviceId,
    poolMember: input.poolMember,
    settings: input.settings === undefined ? readActiveConnectedServiceAccountUsageReadSettings() : input.settings,
  });
}
