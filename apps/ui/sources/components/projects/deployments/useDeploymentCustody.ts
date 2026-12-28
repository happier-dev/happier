import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

const selectDeploymentCredentialCustody = (entry: AccountPlanEntry) => entry.data?.offers?.deploymentCredentialCustody ?? entry.deploymentCredentialCustody;

/** Who keeps the token of a deploy without a Machine on this Home: the Home itself, or only its private Broker. */
export function useDeploymentCustody(serverId: string, enabled: boolean) {
  const activeServer = getActiveServerSnapshot();
  const activeHome = areServerProfileIdentifiersEquivalent(activeServer.serverId, serverId);
  const profile = getServerProfileById(serverId);
  const configuredHomeUrls = [profile?.canonicalServerUrl, profile?.serverUrl,
    ...(activeHome ? [activeServer.serverUrl, activeServer.runtimeOrigin] : []),
  ];
  // The client identifies Cloud by the configured endpoint, independently of the Home's offer.
  const cloudHome = configuredHomeUrls.some(url => typeof url === 'string' && isHappierCloudHomeOrigin(url));
  const custody = useAccountPlan(selectDeploymentCredentialCustody, { enabled: enabled && activeHome && !cloudHome });
  return { activeHome, configuredHomeUrls, cloudHome, custody, brokerOnly: cloudHome || custody === 'broker' };
}

/** A Home with a private Broker sends only what the Broker takes; every other platform deploys from a Machine. */
export function deploymentNeedsMachine(brokerOnly: boolean, target: Readonly<{ pluginId: string; targetKind: string }> | null): boolean {
  return brokerOnly && target !== null && !requiresPrivateBrokerDeploymentCustodyV1(target.pluginId, target.targetKind);
}
