import { useEffect, useState } from 'react';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { HostedDeploymentBrokerEntryV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { withInstalledBrokerJobSigningSeed } from '@/sync/ops/actions/actionAccountAutomationArming';
import { readBoundServerCredentials, readCurrentServerCredentialAccountScopeResolution } from '@/sync/domains/scope/serverCredentialAccountScope';
import { inspectUiDeploymentBrokerProfileCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

/** `null`: the Home answered without naming one. `undefined`: it hasn't answered yet. */
const selectDeploymentCredentialCustody = (entry: AccountPlanEntry) => entry.data?.offers?.deploymentCredentialCustody ?? entry.deploymentCredentialCustody
  ?? (entry.status === 'ready' || entry.status === 'unavailable' ? null : undefined);

/** `phone`: only the app on a phone or tablet can sign for this Home. `checking`: not known yet, so nothing is claimed. */
type HostedVariablesPlacement = Readonly<{
  home: 'home' | 'unavailable' | 'checking';
  broker: 'broker' | 'phone' | 'unavailable' | 'checking';
}>;

export function canSendHostedDeploymentVariables(placement: HostedVariablesPlacement,
  hostedBrokerEntry: HostedDeploymentBrokerEntryV1 | undefined): boolean {
  return hostedBrokerEntry === undefined ? placement.home === 'home' : placement.broker === 'broker';
}

/** What helps where this device can't send them: a Machine, or the phone app as well. Null: they can be sent, or it isn't known yet. */
export function hostedDeploymentVariablesNeed(placement: HostedVariablesPlacement,
  hostedBrokerEntry: HostedDeploymentBrokerEntryV1 | undefined): 'machine' | 'phoneOrMachine' | null {
  const selected = hostedBrokerEntry === undefined ? placement.home : placement.broker;
  if (selected === 'checking' || canSendHostedDeploymentVariables(placement, hostedBrokerEntry)) return null;
  return selected === 'phone' ? 'phoneOrMachine' : 'machine';
}

/** Who keeps the token of a deploy without a Machine on this Home: the Home itself, or only its private Broker. */
export function useDeploymentCustody(serverId: string, enabled: boolean, variableAccount?: ServerAccountScopeLifetime | null) {
  const activeServer = getActiveServerSnapshot();
  const activeHome = areServerProfileIdentifiersEquivalent(activeServer.serverId, serverId);
  const installedCustody = inspectUiDeploymentBrokerProfileCustody(serverId);
  const cloudHome = installedCustody.kind !== 'none' && installedCustody.cloud;
  const custody = useAccountPlan(selectDeploymentCredentialCustody, { enabled: enabled && !cloudHome, serverId });
  const signedSavedSecrets = installedCustody.kind === 'bound' || (installedCustody.kind === 'unbound' && installedCustody.matchesInstalledPin);
  const canUseHome = !cloudHome && installedCustody.kind !== 'unbound';
  const holdsVariables = canUseHome && custody === 'home';
  const brokerHomeId = installedCustody.kind === 'bound' && readInstalledBrokerClient() !== null ? installedCustody.pin.homeId : null;
  const accountMode = useAccountEncryptionMode({ binding: variableAccount ?? null, enabled: enabled && (holdsVariables || brokerHomeId !== null) });
  const [signer, setSigner] = useState<{
    lifetime: ServerAccountScopeLifetime; homeId: string; mode: 'plain' | 'e2ee'; available: boolean;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !brokerHomeId || !variableAccount || !variableAccount.isCurrent() || !accountMode) return;
    const resolution = readCurrentServerCredentialAccountScopeResolution(variableAccount.scope.serverId);
    if (resolution?.scope.accountId !== variableAccount.scope.accountId) return;
    const credentials = readBoundServerCredentials(resolution);
    if (!credentials) return;
    const abort = new AbortController();
    const isCurrent = () => variableAccount.isCurrent() && !abort.signal.aborted;
    void withInstalledBrokerJobSigningSeed({
      homeId: brokerHomeId, accountId: variableAccount.scope.accountId, credentials,
      encryptionMode: accountMode, signal: abort.signal, isCurrent,
    }, false, async () => true).then(
      available => { if (isCurrent()) setSigner({ lifetime: variableAccount, homeId: brokerHomeId, mode: accountMode, available: available === true }); },
      () => { if (isCurrent()) setSigner({ lifetime: variableAccount, homeId: brokerHomeId, mode: accountMode, available: false }); },
    );
    return () => abort.abort();
  }, [enabled, brokerHomeId, variableAccount, accountMode]);

  const homeVariablesPlacement = ((): HostedVariablesPlacement['home'] => {
    if (!enabled) return 'checking';
    if (!canUseHome) return 'unavailable';
    if (custody === undefined) return 'checking';
    if (!holdsVariables) return 'unavailable';
    return accountMode === null ? 'checking' : accountMode === 'plain' ? 'home' : 'unavailable';
  })();
  const brokerVariablesPlacement = ((): HostedVariablesPlacement['broker'] => {
    if (!enabled) return 'checking';
    // The browser can see a Broker-held credential but cannot sign for its use.
    if (readInstalledBrokerClient() === null && (installedCustody.kind !== 'none' || custody === 'broker')) return 'phone';
    if (installedCustody.kind !== 'bound') return 'unavailable';
    if (!signer || !variableAccount?.isCurrent() || signer.lifetime !== variableAccount || signer.homeId !== brokerHomeId
      || signer.mode !== accountMode) return 'checking';
    return signer.available ? 'broker' : 'unavailable';
  })();
  const hostedVariablesPlacement = { home: homeVariablesPlacement, broker: brokerVariablesPlacement };
  return { activeHome, cloudHome, custody, signedSavedSecrets, hostedVariablesPlacement,
    legacyBrokerOnly: !signedSavedSecrets && (cloudHome || custody === 'broker') };
}

/** Why this device can't check or link a platform with a key only the private Broker holds; null when it can. */
export function privateDeploymentCheckUnavailable(missingPin: boolean) {
  return readInstalledBrokerClient() === null ? 'projects.deployments.platformLink.brokerPilot.nativeOnly' as const
    : missingPin ? 'projects.deployments.platformLink.brokerPilot.grantPinUnavailable' as const : null;
}

/** The legacy Broker pilot supports Vercel. */
export function deploymentNeedsMachine(legacyBrokerOnly: boolean, target: Readonly<{ pluginId: string; targetKind: string }> | null): boolean {
  return legacyBrokerOnly && target !== null && !requiresPrivateBrokerDeploymentCustodyV1(target.pluginId, target.targetKind);
}
