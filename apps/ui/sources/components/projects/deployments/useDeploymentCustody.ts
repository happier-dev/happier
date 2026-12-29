import { isHappierCloudHomeOrigin } from '@happier-dev/cli-common/happierCloud';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { loadAppConfig } from '@/sync/runtime/appConfig';
import { inspectUiDeploymentBrokerCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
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
  const installedPin = loadAppConfig().happierCloudBrokerPin;
  const installedCustody = inspectUiDeploymentBrokerCustody({ homeId: profile?.serverIdentityId,
    endpointUrl: activeHome ? activeServer.runtimeOrigin ?? activeServer.serverUrl : profile?.serverUrl, configuredHomeUrls }, installedPin);
  const signedSavedSecrets = installedCustody.kind !== 'none';
  const grantPin = installedCustody.kind === 'bound' ? installedCustody.pin
    : installedPin && !('proofLifetimeMs' in installedPin) && cloudHome && configuredHomeUrls.some(url => url && isHappierCloudHomeOrigin(url)
      && new URL(url).origin === installedPin.homeOrigin) ? installedPin : null;
  return { activeHome, cloudHome, custody, grantPin, signedSavedSecrets,
    legacyBrokerOnly: !signedSavedSecrets && (cloudHome || custody === 'broker') };
}

/** The legacy Broker pilot supports Vercel. */
export function deploymentNeedsMachine(legacyBrokerOnly: boolean, target: Readonly<{ pluginId: string; targetKind: string }> | null): boolean {
  return legacyBrokerOnly && target !== null && !requiresPrivateBrokerDeploymentCustodyV1(target.pluginId, target.targetKind);
}
