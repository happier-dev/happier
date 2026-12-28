import type { DeploymentDomainReadItemV1, DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';
import type { MachineServiceRowV1 } from '@happier-dev/protocol';
import type { MachineNetworkFacts } from './networkSurface';
import type { AccessProviderRefV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { DeploymentDomainNetworkExposureV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { projectMachineNetworkAccessFacts } from './networkAccessFacts';

export type MachineNetworkExposureInput = Readonly<{
  machineId: string;
  facts: MachineNetworkFacts;
  environments: DeploymentEnvironmentReadCollectionV1['items'];
  domains: readonly DeploymentDomainReadItemV1[] | null;
  domainEnvironmentId: string | null;
  /** The Environment or Domain list goes on past what was read. */
  hasUnreadPages?: boolean;
  services: readonly MachineServiceRowV1[] | null;
}>;

type DomainObservation = DeploymentDomainReadItemV1['domain']['networkExposure'];
type DomainFact = Readonly<{
  domainId: string; environmentId: string; installationId: string; nativeServer: string;
  hostname: string | null; targetService: string | null; targetPort: number | null; provider: AccessProviderRefV1 | null;
  observedAtMs: number | null; observation: DeploymentDomainNetworkExposureV1;
}> & (Readonly<{ state: 'ready'; localOrigin: boolean; fallback: boolean }>
  | Readonly<{ state: 'unavailable'; reason: string }>);
export type MachineNetworkPortFact = Readonly<{
  /** Configured/last-observed audience, never an end-to-end reachability or application-health probe. */
  audience: 'internet' | 'privateNetwork' | 'thisMachine' | 'unknown';
  hostAddress: string | null; port: number | string; protocol: string;
  domainId?: string; serviceId?: string; networkIdentity?: string | null;
  interfaceName?: string; sourceCidrs?: readonly string[];
}>;
export type MachineNetworkExposureFacts = Readonly<{
  domains: readonly DomainFact[] | null;
  /** Another Environment or a further page was not read, so `ports` can lack some. */
  incomplete?: true;
  ports: readonly MachineNetworkPortFact[];
  services: readonly Readonly<{ service: MachineServiceRowV1; bindings: NonNullable<MachineServiceRowV1['configuration']>['ports'] | null;
    domainIds: readonly string[] | null }>[] | null;
}>;

/** Joins owner facts by Environment, runtime-link and installation identity, never display names. */
export function projectMachineNetworkExposureFacts(input: MachineNetworkExposureInput): MachineNetworkExposureFacts {
  const environments = new Map(input.environments.map(item => [item.environment.id, item]));
  const domains: DomainFact[] | null = input.domains === null ? null : [];
  const ports: MachineNetworkPortFact[] = [];
  const unknownSshPorts = new Map<string, MachineNetworkPortFact>();
  const privateAddresses = new Map(input.facts.observation?.privateNetworks.filter(network => network.state === 'ready')
    .flatMap(network => network.addresses.map(address => [address, network] as const)));
  const classifyBinding = (hostAddress: string | null): Pick<MachineNetworkPortFact, 'audience' | 'networkIdentity'> => {
    if (hostAddress && isLoopbackHostname(hostAddress)) return { audience: 'thisMachine' };
    const network = hostAddress ? privateAddresses.get(hostAddress) : null;
    return network ? { audience: 'privateNetwork', networkIdentity: network.networkIdentity } : { audience: 'unknown' };
  };
  const access = input.facts.access ?? projectMachineNetworkAccessFacts(input.facts);
  const nativeFirewall = input.facts.observation?.nativeFirewall;
  if (access?.ssh.state === 'open' && nativeFirewall?.status === 'available') {
    const publicEndpoints = new Set(access.ssh.endpoints);
    for (const endpoint of nativeFirewall.retainedSshEndpoints) {
      if (endpoint.sourceCidrs.length === 0) continue;
      const binding = publicEndpoints.has(endpoint) ? { audience: 'internet' as const } : classifyBinding(endpoint.hostAddress);
      const port = { ...binding, hostAddress: endpoint.hostAddress, port: endpoint.port, protocol: 'tcp',
        interfaceName: endpoint.interfaceName, sourceCidrs: endpoint.sourceCidrs };
      if (port.audience === 'unknown') unknownSshPorts.set(String(port.port), port);
      else ports.push(port);
    }
  }
  for (const item of input.domains ?? []) {
    const environment = environments.get(item.domain.environmentId);
    const link = environment?.runtimeTargetLink;
    if (!link || link.id !== item.domain.targetLinkId) continue;
    const member = link.members.find(candidate => candidate.machineId === input.machineId);
    const ingress = environment?.environment.ingress;
    const isDedicatedEdge = ingress?.kind === 'edgeCaddy' && ingress.edgeMachineId === input.machineId;
    if (!member && !isDedicatedEdge) continue;
    const captures: NonNullable<DomainObservation> = item.domain.networkExposure ?? [];
    for (const capture of captures) {
      if (capture.machineId !== input.machineId || (member && capture.installationId !== member.installationId)) continue;
      const target = item.content.target;
      if (target.kind === 'provider') continue;
      const observation = capture.observation;
      const provider = item.content.ingress?.provider ?? null;
      domains!.push({ domainId: item.domain.id, environmentId: item.domain.environmentId, installationId: capture.installationId,
        nativeServer: capture.nativeServer, hostname: item.content.hostname, targetService: target.service ?? null,
        targetPort: target.containerPort ?? null, provider, observedAtMs: item.domain.observedAtMs ?? null, observation,
        ...(observation.kind === 'ready' ? { state: 'ready', localOrigin: observation.localOrigin, fallback: observation.fallback } as const
          : { state: 'unavailable', reason: observation.reason } as const) });
      if (observation.kind !== 'ready') continue;
      // Neither a wildcard socket nor provider port requirements establish installed exposure.
      const publicIngress = capture.listener === 'public' && observation.listener === 'public';
      for (const listener of observation.listeners) for (const endpoint of listener.endpoints) {
        const audience = endpoint.audience === 'loopback' ? 'thisMachine'
          : endpoint.audience === 'privateNetwork' ? 'privateNetwork'
            : publicIngress ? 'internet' : 'unknown';
        ports.push({ audience, hostAddress: null, port: endpoint.hostPort, protocol: endpoint.protocol, domainId: item.domain.id });
      }
    }
  }
  const domainIdsByService = new Map<string, Set<string>>();
  for (const domain of domains ?? []) {
    const key = JSON.stringify([domain.environmentId, domain.installationId, domain.targetService]);
    const ids = domainIdsByService.get(key) ?? new Set<string>();
    ids.add(domain.domainId);
    domainIdsByService.set(key, ids);
  }
  const services = input.services?.map(service => {
    const witness = service.deployment;
    const matched = witness && witness.service.machineId === input.machineId ? domainIdsByService.get(JSON.stringify([
      witness.service.environmentId, witness.installationId, witness.service.composeService])) : undefined;
    const bindings = service.configuration?.ports ?? null;
    for (const binding of bindings ?? []) {
      if (binding.published === undefined || binding.published === null) continue;
      const hostAddress = binding.bindAddress ?? null;
      ports.push({ ...classifyBinding(hostAddress), hostAddress, port: binding.published,
        protocol: binding.protocol ?? 'tcp', serviceId: service.serviceId });
    }
    return { service, bindings, domainIds: domains === null || service.environmentId !== input.domainEnvironmentId
      ? null : [...matched ?? []] };
  }) ?? null;
  // The same number on a private network or this computer says nothing about who reaches this listener.
  if (unknownSshPorts.size > 0) {
    for (const { audience, port, protocol } of ports) {
      if (audience === 'internet' && protocol === 'tcp') unknownSshPorts.delete(String(port));
    }
    for (const port of unknownSshPorts.values()) ports.push(port);
  }
  const incomplete = input.hasUnreadPages
    || input.environments.some(item => item.environment.id !== input.domainEnvironmentId);
  return { domains, ports, services, ...(incomplete ? { incomplete: true as const } : {}) };
}
