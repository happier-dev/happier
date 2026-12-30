import { describe, expect, it } from 'vitest';
import { MachineReachabilityObservationV1Schema, MachineReachabilityPostureV1Schema } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { buildNetworkConsoleConfirmationChange, projectMachineNetworkAccessFacts } from './networkAccessFacts';
import { projectMachineNetworkExposureFacts } from './networkExposureFacts';
import { presentNetworkHeadline } from './networkSurface';
import { relayAccessProviderDescriptorsById } from '@happier-dev/cli-common/relayAccess/catalog';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

const selection = { provider: { kind: 'builtin' as const, id: 'tailscale' }, config: { profileId: 'work' }, credentialRefs: [] };
const posture = MachineReachabilityPostureV1Schema.parse({ revision: 2,
  management: { providers: [], publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0'] } },
  defaultServiceIngress: { kind: 'none' },
});
const observation = MachineReachabilityObservationV1Schema.parse({ revision: 4,
  management: { daemon: 'ready', providers: [], publicSsh: 'open' }, privateNetworks: [], ingress: [],
  nativeFirewall: { status: 'available', ownedTable: 'present', externalInterfaces: ['eth0'], privateInterfaces: [],
    retainedSshEndpoints: [{ interfaceName: 'eth0', hostAddress: '192.0.2.3', port: 2205, sourceCidrs: ['198.51.100.0/24'] },
      { interfaceName: 'eth0', hostAddress: '2001:db8::3', port: 2222, sourceCidrs: ['2001:db8:1::/64'] }] },
});

describe('Network admitted access facts', () => {
  it('offers retained Machine private-network selections, and the declared provider itself for the first Join', () => {
    const network = { ...selection, config: {} };
    const ingress = { ...network, provider: { kind: 'builtin' as const, id: 'tailscaleServe' } };
    const missing = { ...network, provider: { kind: 'builtin' as const, id: 'missing-provider' } };
    const result = projectMachineNetworkAccessFacts({ posture, selections: [ingress, missing, network], observation });
    expect(result?.privateNetworks).toEqual([]);
    expect(result?.privateNetworkJoin).toEqual({ kind: 'available',
      actionId: 'machines.reachability.configure', selections: [network] });
    if (result?.privateNetworkJoin.kind === 'available') expect(result.privateNetworkJoin.selections[0]).toBe(network);
    expect(projectMachineNetworkAccessFacts({ posture, selections: [ingress], observation })?.privateNetworkJoin)
      .toEqual({ kind: 'available', actionId: 'machines.reachability.configure', selections: [network] });
    expect(projectMachineNetworkAccessFacts({ posture, selections: null, observation })?.privateNetworkJoin)
      .toEqual({ kind: 'unavailable', reason: 'selections_unavailable' });
  });

  it('uses the exact contributed catalog declaration for retained plugin Join choices without inferring membership', () => {
    const network = { ...selection, provider: { pluginId: 'example.network', localId: 'netbird' }, config: {} };
    const other = { ...network, provider: { ...network.provider, pluginId: 'other.network' } };
    const providerProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
      accessProviders: { family: 'accessProviders', entriesById: {
        'example.network/netbird': { id: 'example.network/netbird', pluginId: 'example.network', pluginVersion: '1.0.0',
          definition: { ...relayAccessProviderDescriptorsById.tailscale!.definition, id: 'netbird',
            actions: { inspect: 'inspect', join: 'join', leave: 'leave' } } },
        'keyed.network/vpn': { id: 'keyed.network/vpn', pluginId: 'keyed.network', pluginVersion: '1.0.0',
          definition: { ...relayAccessProviderDescriptorsById.tailscale!.definition, id: 'vpn',
            credentialPurposes: [{ purpose: 'network.join', required: true }],
            actions: { inspect: 'inspect', join: 'join', leave: 'leave' } } },
      } },
    } });
    const input = { posture, selections: [other, network], observation };
    const tailscale = { provider: selection.provider, config: {}, credentialRefs: [] };
    expect(projectMachineNetworkAccessFacts(input)?.privateNetworkJoin)
      .toEqual({ kind: 'available', actionId: 'machines.reachability.configure', selections: [tailscale] });
    const result = projectMachineNetworkAccessFacts({ ...input, accessProviders: providerProjection.familiesById.accessProviders });
    expect(result?.privateNetworkJoin).toEqual({ kind: 'available',
      actionId: 'machines.reachability.configure', selections: [network, tailscale] });
    if (result?.privateNetworkJoin.kind === 'available') expect(result.privateNetworkJoin.selections[0]).toBe(network);
    expect(result?.privateNetworks).toEqual([]);
    // Nothing saved yet: a declared provider is there for the first Join, except one that needs a key first.
    expect(projectMachineNetworkAccessFacts({ ...input, selections: [], accessProviders: providerProjection.familiesById.accessProviders })
      ?.privateNetworkJoin).toMatchObject({ selections: [tailscale, network] });
  });

  it('builds an explicit user-attested console confirmation for the existing review Action without changing access policy', () => {
    expect(buildNetworkConsoleConfirmationChange(posture, 1_793_610_000_000)).toEqual({ kind: 'posture',
      posture: { ...posture, management: { ...posture.management,
        independentRecovery: { kind: 'providerConsole', evidence: 'userAttested', confirmedAtMs: 1_793_610_000_000 } } } });
  });

  it('reports only permitted external SSH listeners in the headline and Internet ports', () => {
    const nativeFirewall = observation.nativeFirewall;
    if (nativeFirewall?.status !== 'available') throw new Error('Expected native firewall facts');
    const [external] = nativeFirewall.retainedSshEndpoints;
    const mixed = MachineReachabilityObservationV1Schema.parse({
      ...observation,
      privateNetworks: [{
        provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'work', displayName: 'Work', dnsName: null,
        state: 'ready', addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false,
      }],
      nativeFirewall: { ...nativeFirewall, retainedSshEndpoints: [external,
        { ...external, port: 2222, sourceCidrs: [] },
        { ...external, interfaceName: 'tailscale0', hostAddress: '100.101.7.12', port: 2223 }],
      },
    });
    const facts = { posture, selections: [], observation: mixed };
    expect(projectMachineNetworkAccessFacts(facts)?.ssh).toEqual({ state: 'open',
      desired: posture.management.publicSsh, endpoints: [external] });
    expect(presentNetworkHeadline(facts)).toEqual({ kind: 'open', ports: [2205], ssh: true, services: null });
    expect(projectMachineNetworkExposureFacts({ machineId: 'machine', facts, environments: [], domains: [],
      domainEnvironmentId: null, services: [] }).ports.map(({ audience, port }) => ({ audience, port })))
      .toEqual([{ audience: 'internet', port: 2205 }, { audience: 'privateNetwork', port: 2223 }]);
  });

  it('lists an SSH port on a secondary interface once when its audience is unknown', () => {
    const endpoint = { hostAddress: '198.51.100.15', port: 2222, interfaceName: 'eth1', sourceCidrs: ['0.0.0.0/0'] };
    const mixed = MachineReachabilityObservationV1Schema.parse({
      ...observation,
      privateNetworks: [{
        provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'work', displayName: 'Work', dnsName: null,
        state: 'ready', addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false,
      }],
      nativeFirewall: { status: 'available', ownedTable: 'present', externalInterfaces: ['eth0'], privateInterfaces: [],
        retainedSshEndpoints: [
          { ...endpoint, hostAddress: '100.101.7.12', interfaceName: 'tailscale0' },
          { ...endpoint, port: 22 },
          endpoint,
          { ...endpoint, hostAddress: '198.51.100.16' },
          { ...endpoint, hostAddress: '203.0.113.15', port: 22, interfaceName: 'eth0' },
        ],
      },
    });
    const facts = { posture, selections: [], observation: mixed };
    expect(presentNetworkHeadline(facts)).toMatchObject({ kind: 'open', ports: [22] });
    const exposure = projectMachineNetworkExposureFacts({ machineId: 'machine', facts, environments: [], domains: [],
      domainEnvironmentId: null, services: [] });
    expect(exposure.ports.map(({ audience, port }) => ({ audience, port }))).toEqual([
      { audience: 'privateNetwork', port: 2222 },
      { audience: 'internet', port: 22 },
      { audience: 'unknown', port: 2222 },
    ]);
  });

  it('keeps missing native evidence unknown, and closed SSH distinct from a stale retained listener', () => {
    const { nativeFirewall: _nativeFirewall, ...withoutNative } = observation;
    expect(projectMachineNetworkAccessFacts({ posture, selections: [], observation: withoutNative })?.ssh.endpoints).toBeNull();
    expect(projectMachineNetworkAccessFacts({ posture, selections: [], observation: { ...observation,
      management: { ...observation.management, publicSsh: 'closed' } } })?.ssh).toMatchObject({ state: 'closed', endpoints: [] });
    expect(projectMachineNetworkAccessFacts({ posture, selections: [], observation: null })?.ssh)
      .toMatchObject({ state: 'unknown', endpoints: null });
    expect(projectMachineNetworkAccessFacts({ posture: null, selections: null, observation: null })).toBeNull();
  });

  it('projects the retained or native-only Leave selection and keeps ambiguous choices unavailable', () => {
    const privateNetworks = ['ready', 'needsAuth', 'stopped'].map((state, index) => ({
      provider: index === 0 ? selection.provider : { kind: 'builtin', id: `other-${index}` },
      networkIdentity: `network-${index}`, displayName: null, dnsName: null, addresses: [],
      state, interfaceName: null, sourceRanges: [], magicDnsEnabled: null,
    }));
    const native = MachineReachabilityObservationV1Schema.parse({ ...observation, privateNetworks });
    const result = projectMachineNetworkAccessFacts({ posture, selections: [selection], observation: native });
    expect(result?.privateNetworks?.map(entry => entry.network.state)).toEqual(['ready', 'needsAuth', 'stopped']);
    expect(result?.privateNetworks?.[0]?.selection).toBe(selection);
    expect(result?.privateNetworks?.[0]?.network).toBe(native.privateNetworks[0]);
    expect(result?.privateNetworks?.[1]?.selection).toBeNull();
    expect(projectMachineNetworkAccessFacts({ posture: null, selections: [], observation: native })?.privateNetworks?.[0]?.selection)
      .toEqual({ provider: selection.provider, config: {}, credentialRefs: [] });
    expect(projectMachineNetworkAccessFacts({ posture, selections: null, observation: native })?.privateNetworks?.[0]?.selection).toBeNull();
    expect(projectMachineNetworkAccessFacts({ posture, selections: [selection, { ...selection, config: { profileId: 'another' } }],
      observation: native })?.privateNetworks?.[0]?.selection).toBeNull();
  });

  it('selects the saved ingress with its truthful state and port requirements without asserting service exposure', () => {
    const saved = MachineReachabilityPostureV1Schema.parse({ ...posture,
      defaultServiceIngress: { kind: 'provider', selection: { ...selection, provider: { kind: 'builtin', id: 'caddy' } } } });
    const native = MachineReachabilityObservationV1Schema.parse({ ...observation, ingress: [
      { revision: 0, provider: selection.provider, state: 'ready', exposure: 'privateNetwork', inboundPorts: [], remedies: [] },
      { revision: 1, provider: { kind: 'builtin', id: 'caddy' }, state: 'needsSetup', exposure: 'public',
        inboundPorts: [{ port: 443, protocol: 'tcp', exposure: 'public' }], remedies: ['configure'] },
    ] });
    const result = projectMachineNetworkAccessFacts({ posture: saved, selections: [], observation: native });
    expect(result?.ingressChoices[0]?.capability).toBe(native.ingress[1]);
    expect(result?.ingressChoices[0]?.selection).toBe(saved.defaultServiceIngress.kind === 'provider' ? saved.defaultServiceIngress.selection : null);
    expect(projectMachineNetworkAccessFacts({ posture, selections: [], observation: native })?.ingressChoices
      .every(choice => choice.selection === null)).toBe(true);
    expect(projectMachineNetworkAccessFacts({ posture: saved, selections: [], observation })?.ingressChoices[0]?.capability).toBeNull();
  });

  it('uses native ports in the existing headline without promoting capability requirements or SSH closure to complete service exposure', () => {
    expect(presentNetworkHeadline({ posture, selections: [], observation }))
      .toEqual({ kind: 'open', ports: [2205, 2222], ssh: true, services: null });
    expect(presentNetworkHeadline({ posture, selections: [], observation: { ...observation,
      management: { ...observation.management, publicSsh: 'closed' } } })).toBeNull();
  });
});
