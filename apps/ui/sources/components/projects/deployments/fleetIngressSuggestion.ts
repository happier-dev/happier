import type { Machine } from '@/sync/domains/state/storageTypes';
import { relayAccessProviderDescriptorsById } from '@happier-dev/cli-common/relayAccess/catalog';
import { hasSettledDeploymentDomainObservationV1, type DeploymentDomainReadItemV1, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { getDeploymentTargetLinkLineageV1 } from '@happier-dev/deployments/contracts/v1';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { readDeploymentDomainTemporaryMachineIdV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { MachineReachabilityObservationV1Schema } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { accessProviderRefsEqualV1, type MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';

const namedTunnel = relayAccessProviderDescriptorsById.cloudflareNamed!;
const tunnelCredential = namedTunnel.homeUi!.credentialBindings![0]!;

/** Membership replays saved Domain selections. Each relevant Domain needs its own settled DNS preparation. */
export function readFleetTunnelAccounts(
  detail: DeploymentEnvironmentReadDetailV1,
  domains: readonly DeploymentDomainReadItemV1[] | undefined,
): readonly QualifiedConnectedAccountRef[] {
  const runtime = detail.runtimeTargetLink;
  if (!runtime || !domains?.length) return [];
  const lineage = getDeploymentTargetLinkLineageV1(runtime, detail.targetLinks.map(item => item.targetLink));
  const accounts: QualifiedConnectedAccountRef[] = [];
  for (const { domain, content } of domains) {
    if (domain.environmentId !== detail.environment.id || !lineage.has(domain.targetLinkId)
      || domain.provider || domain.deletedAtMs !== undefined || domain.state === 'removing'
      || readDeploymentDomainTemporaryMachineIdV1(content)) continue;
    const { ingress, hostname, cloudflarePreparation } = content;
    if (!hasSettledDeploymentDomainObservationV1(domain) || !ingress
      || !accessProviderRefsEqualV1(ingress.provider, namedTunnel.provider)
      || !cloudflarePreparation?.dnsOwnership.some(record => record.hostname === hostname)) return [];
    const ref = ingress.credentialRefs.find(binding => binding.purpose === tunnelCredential.purpose)?.credentialRef;
    if (ref?.kind !== 'connectedAccount') return [];
    accounts.push(ref.account);
  }
  return accounts;
}

/** The loaded Account profile supplies credential health. The reviewed Domain Action owns provider calls and purpose admission. */
export function hasActiveFleetTunnelAccounts(
  requiredAccounts: readonly QualifiedConnectedAccountRef[],
  accounts: readonly QualifiedConnectedAccountProfileV4[],
  now = Date.now(),
): boolean {
  return requiredAccounts.length > 0 && requiredAccounts.every(ref => accounts.some(account =>
    sameQualifiedConnectedAccountRef(account.ref, ref)
    && isQualifiedConnectedAccountProfileActiveV4(account, now)
    && account.configurationReady
    && account.scopes.includes('Tunnel')
    && account.scopes.includes('DNS'),
  ));
}

// These are the published facts the native Caddy private binding consumes.
const hasPrivateBindingFacts = (network: MachinePrivateNetworkObservationV1) => network.state === 'ready'
  && network.networkIdentity !== null && network.addresses.length > 0
  && network.interfaceName !== null && network.sourceRanges.length > 0;

/** A reviewable suggestion from published Machine facts; Domain setup owns admission. */
export function suggestFleetEdgeMachineId(
  machines: readonly Machine[],
  activeRuntimeMachineIds: readonly string[],
): string | null {
  if (!activeRuntimeMachineIds.length) return null;
  const observations = new Map(machines.map(machine => {
    // Machine's dynamic daemonState crosses into this typed observation here.
    const daemonState: unknown = machine.daemonState;
    const parsed = MachineReachabilityObservationV1Schema.safeParse(
      daemonState !== null && typeof daemonState === 'object' && 'reachability' in daemonState
        ? daemonState.reachability : undefined,
    );
    return [machine.id, parsed.success ? parsed.data : null] as const;
  }));
  const runtimes = activeRuntimeMachineIds.map(id => observations.get(id));
  if (runtimes.some(observation => !observation)) return null;

  for (const machine of machines) {
    if (!machine.installationId) continue;
    const machineId = machine.id;
    const observation = observations.get(machineId);
    if (!observation?.ingress.some(capability => capability.state === 'ready'
      && capability.exposure === 'public' && capability.https
      && accessProviderRefsEqualV1(capability.provider, { kind: 'builtin', id: 'caddy' }))) continue;
    const sharedNetwork = observation.privateNetworks.some(network => hasPrivateBindingFacts(network)
      && runtimes.every(runtime => runtime?.privateNetworks.some(candidate => hasPrivateBindingFacts(candidate)
        && candidate.networkIdentity === network.networkIdentity
        && accessProviderRefsEqualV1(candidate.provider, network.provider))));
    if (sharedNetwork) return machineId;
  }
  return null;
}
