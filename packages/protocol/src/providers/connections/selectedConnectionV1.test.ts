import { expect, it, vi } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { RestrictedSessionStartValuesV1Schema, prepareRestrictedSessionStartV1 } from '../../sessions/creation/restrictedSessionStartValuesV1.js';
import { SessionModelSelectionV2Schema } from '../selection/v2.js';
import { ProviderConnectionsCatalogV1Schema } from './catalogSchemasV1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from './connectionRowsV1.js';
import { openSelectedProviderCredentialsV1, selectProviderConnectionForActionV1 } from './selectedConnectionV1.js';

const keyRef = formatSharedSavedSecretRefV1('gateway-key');
const grant = { v: 1 as const, connectionId: 'pc_mine', connectionSecurityFingerprint: 'connection', confirmedAt: 1 };

/** The requester's own catalog: their connection is enabled on all their machines, and maybe on a friend's too. */
function select(enabledOn: readonly string[]) {
  const connection = { v: 1, id: 'pc_mine', role: 'named', source: { kind: 'contribution', contributionKey: 'plugin/gateway' },
    displayName: 'Mine', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 };
  const selection = selectProviderConnectionForActionV1({ connectionId: 'pc_mine', machineId: 'friend', snapshot: { status: 'ready', revision: 1,
    catalog: ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [connection, { ...connection, id: 'pc_other' }], accountGrants: [grant],
      machineGrants: enabledOn.map(machineId => ({ ...grant, machineId, endpointSetFingerprint: 'endpoints' })),
      secretBindingsByConnectionId: { pc_mine: { account: { key: keyRef } }, pc_other: { account: { key: 'other-ref' } } } }) } });
  if (!selection.ok) throw new Error(selection.error.code);
  return selection.selectedProviderConnection;
}
const start = (selected: ReturnType<typeof select>) => prepareRestrictedSessionStartV1({
  spawnInput: { modelSelection: SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1,
    ref: { source: 'account_provider_connection', agentTargetKey: 'agent:a/b', providerConnectionId: 'pc_mine', modelId: 'model-a' } }) },
  readAgentDefinition: async () => null, readLaunchProfile: async () => null,
  selectProviderConnection: async () => ({ ok: true, selectedProviderConnection: selected }),
  readSavedSecretRevisions: async ids => new Map(ids.map(id => [id, 3])),
});

it('opens the key only for a computer where the requester enabled the Provider', async () => {
  const open = vi.fn(async (_ref: string) => 'provider-key');
  const elsewhere = select(['another-friend']);
  expect(await openSelectedProviderCredentialsV1(elsewhere, open)).toEqual(elsewhere);
  expect(open).not.toHaveBeenCalled();
  expect(elsewhere.catalog).toMatchObject({ accountGrants: [], machineGrants: [] });
  expect(await openSelectedProviderCredentialsV1(select(['friend']), open)).toMatchObject({ credentials: [{ ref: keyRef, value: 'provider-key' }] });
  expect(open.mock.calls).toEqual([[keyRef]]);
});

it('starts a Session with the picked model and a reference to the key, never its value', async () => {
  const selected = select(['friend']);
  const started = await start(selected);
  expect(started).toMatchObject({ ok: true, startValues: { provider: { machineId: 'friend',
    catalog: { manualModelsByConnectionId: { pc_mine: [{ id: 'model-a' }] } } } } });
  expect(Object.values('secretReferenceOverlay' in started ? started.secretReferenceOverlay?.bindings ?? {} : {})).toEqual([{ ref: keyRef, revision: 3 }]);
  const opened = await openSelectedProviderCredentialsV1(selected, async () => 'provider-key');
  expect(RestrictedSessionStartValuesV1Schema.safeParse({ provider: opened }).success).toBe(false);

  expect(await start(select([]))).not.toHaveProperty('secretReferenceOverlay');
});
