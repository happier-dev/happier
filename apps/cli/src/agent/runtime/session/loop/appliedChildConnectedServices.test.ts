import { expect, it } from 'vitest';

import { projectAppliedChildConnectedServices } from './appliedChildConnectedServices';

const pool = { source: 'connected', selection: 'group', groupId: 'own-pool' } as const;
const code = { source: 'connected', selection: 'profile', profileId: 'work' } as const;
const saved = { connectedServices: { v: 2, bindingsByServiceId: { 'acme.gateway/accounts': pool, 'acme.code/hosting': code,
  'acme.other/accounts': { source: 'native' } } } };
const poolTarget = { kind: 'group', service: { pluginId: 'acme.gateway', localId: 'accounts' }, groupId: 'own-pool' } as const;
/** The Provider holds the pool's sign-in, so the Agent's own accounts leave it out. */
const applied = { v: 2 as const, bindingsByServiceId: { 'acme.code/hosting': code } };
const poolChoice = { source: 'connected_account' as const, purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' },
  endpointTemplateId: 'api', agentTargetKey: 'agent:acme.run/agent', modelId: 'model' };

it('hands a child Run the pool its inherited model runs through', () => {
  expect(projectAppliedChildConnectedServices({ applied, suppressConnectedServiceIds: [], modelSelection: poolChoice, modelAccount: poolTarget, metadata: saved }))
    .toEqual({ v: 2, bindingsByServiceId: { 'acme.code/hosting': code, 'acme.gateway/accounts': pool } });
});

it('leaves out every other account the parent runs without', () => {
  const metadata = { connectedServices: { v: 2, bindingsByServiceId: { ...saved.connectedServices.bindingsByServiceId,
    'acme.unused/accounts': { ...pool, groupId: 'other-pool' }, 'acme.retired/accounts': code } } };
  const inherited = { v: 2, bindingsByServiceId: { 'acme.code/hosting': code, 'acme.gateway/accounts': pool } };
  expect(projectAppliedChildConnectedServices({ applied, suppressConnectedServiceIds: [], modelSelection: poolChoice, modelAccount: poolTarget, metadata }))
    .toEqual(inherited);
  // A shared account pays, so no account of the person's own is applied: it can only come from a pool.
  const { 'acme.unused/accounts': _unused, ...withoutUnused } = metadata.connectedServices.bindingsByServiceId;
  expect(projectAppliedChildConnectedServices({ applied, suppressConnectedServiceIds: [], modelSelection: poolChoice,
    metadata: { connectedServices: { v: 2, bindingsByServiceId: withoutUnused } } })).toEqual(inherited);
});

it('keeps only the applied accounts for a model that names no pool', () => {
  const native = { agentTargetKey: poolChoice.agentTargetKey, providerConnectionId: null, modelId: 'model' };
  expect(projectAppliedChildConnectedServices({ applied, suppressConnectedServiceIds: [], modelSelection: native, metadata: saved })).toEqual(applied);
});
