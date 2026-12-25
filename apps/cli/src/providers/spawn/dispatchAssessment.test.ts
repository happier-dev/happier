import { describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, ProviderContributionV1Schema, ProviderSettingsV1Schema } from '@happier-dev/protocol';
import { resolveProviderContributionRegistryView } from '../registry/contributions';
import { resolveProviderConnectionForMachine } from '../registry/resolve';
import { createProviderOperationLifetime } from '../operationLifetime';
import { assessProviderDispatch } from './resolve';

const connectionId = 'pc_dispatch';
const machineId = 'machine-a';
const baseUrl = 'https://dispatch.example/v1';
const publicAddress = '93.184.216.34';
const privateAddress = '10.0.0.5';

function admittedConnection(grant: 'all Machines' | 'this Machine' = 'all Machines') {
  const definition = ProviderContributionV1Schema.parse({ v: 1, id: 'dispatch', name: 'Dispatch', kind: 'cloud',
    endpointTemplates: [{ id: 'main', protocol: 'ollama-native', baseUrl, capabilities: {
      streaming: 'unsupported', toolRoundTrips: 'unsupported', statefulResponses: 'unsupported', reasoningControls: 'unsupported',
    } }],
    catalog: { source: 'static', manualModelPolicy: 'catalog-only', staticModels: [{ id: 'model', name: 'Model', contextWindowTokens: 8192 }] },
  });
  const registry = resolveProviderContributionRegistryView({ providersByContributionKey: new Map([['acme.dispatch/dispatch', {
    provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.dispatch',
    identity: { pluginId: 'acme.dispatch', localId: 'dispatch' }, definition,
  }]]) }, 1);
  const initial = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'acme.dispatch/dispatch' },
      role: 'default', displayName: 'Dispatch', displayNameMode: 'automatic', deployment: { kind: 'external' },
      revision: 0, createdAt: 1, updatedAt: 1 }] });
  const unconsented = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: initial, registry,
    dnsEvidenceByEndpointUrl: new Map([[baseUrl, [publicAddress]]]) });
  if (unconsented.status !== 'resolved') throw new Error('Fixture endpoint must resolve');
  const { connectionSecurityFingerprint, endpointSetFingerprint } = unconsented.record;
  const consent = { v: 1, connectionId, connectionSecurityFingerprint, confirmedAt: 1 };
  const providerSettings = ProviderSettingsV1Schema.parse({ ...initial, ...(grant === 'all Machines'
    ? { accountGrants: [consent] } : { machineGrants: [{ ...consent, machineId, endpointSetFingerprint }] }) });
  // A destination grant collects no DNS evidence: the admitted endpoint carries no addresses.
  const admitted = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings, registry,
    dnsEvidenceByEndpointUrl: new Map() });
  if (admitted.status !== 'resolved' || !admitted.record.authorization.authorized) throw new Error('Fixture grant must admit');
  return { record: admitted.record, providerSettings, endpoint: admitted.record.endpoints[0]! };
}

describe('Provider dispatch assessment', () => {
  it('refuses a destination whose DNS answer is empty instead of returning addresses to dial', async () => {
    const f = admittedConnection();
    const assessed = await assessProviderDispatch({ ...f, lifetime: createProviderOperationLifetime({}),
      resolveAddresses: async () => [] });
    expect(assessed).toMatchObject({ ok: false, error: { code: 'provider_endpoint_unreachable' } });
    expect(assessed).not.toHaveProperty('addresses');
  });

  it('returns the assessed answer as the only addresses to dial', async () => {
    const f = admittedConnection();
    expect(f.endpoint.resolvedAddresses).toEqual([]);
    expect(await assessProviderDispatch({ ...f, lifetime: createProviderOperationLifetime({}),
      resolveAddresses: async () => [publicAddress] })).toMatchObject({ ok: true, addresses: [publicAddress] });
  });

  // A company name can lead to a private address; the person typed it once, for all of their Machines.
  it.each([
    { grant: 'this Machine', address: publicAddress },
    { grant: 'this Machine', address: privateAddress },
    { grant: 'all Machines', address: privateAddress },
  ] as const)('with a grant for $grant, dials the address $address', async ({ grant, address }) => {
    const f = admittedConnection(grant);
    expect(await assessProviderDispatch({ ...f, lifetime: createProviderOperationLifetime({}),
      resolveAddresses: async () => [address] })).toMatchObject({ ok: true, addresses: [address] });
  });

  it('never dials a cloud metadata address, whatever was granted', async () => {
    expect(await assessProviderDispatch({ ...admittedConnection('this Machine'), lifetime: createProviderOperationLifetime({}),
      resolveAddresses: async () => ['169.254.169.254'] })).toMatchObject({ ok: false });
  });
});
