import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ProviderAccountGrantV1Schema, ProviderMachineGrantV1Schema } from '../grants/v1.js';
import { ProviderConnectionIdSchema, ProviderLocalIdSchema, type ProviderConnectionId } from '../ids.js';
import { readOwnRecordValue } from '../ownRecordValue.js';
import { DEFAULT_PROVIDER_SETTINGS_V1, SavedSecretSlotBindingsV1Schema, type ProviderSettingsV1 } from '../settings/v1.js';
import type { ProviderConnectionsCatalogV1 } from './catalogSchemasV1.js';
import { ProviderConnectionTombstoneV1Schema } from './tombstoneV1.js';
import { ProviderConnectionV1Schema } from './v1.js';

/** One saved Describe operand inside the requester box. Bindings are references only. */
export const ProviderDescribeProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  connectionId: ProviderConnectionIdSchema,
  connection: z.optional(ProviderConnectionV1Schema),
  additionalEndpointTemplateIds: z.optional(z.array(ProviderLocalIdSchema)),
  accountGrant: z.optional(ProviderAccountGrantV1Schema),
  machineGrant: z.optional(ProviderMachineGrantV1Schema),
  bindings: z.optional(SavedSecretSlotBindingsV1Schema),
  tombstone: z.optional(ProviderConnectionTombstoneV1Schema),
}).check(z.refine(row => row.connection
  ? row.connection.id === row.connectionId && !row.tombstone
    && (!row.accountGrant || row.accountGrant.connectionId === row.connectionId)
    && (!row.machineGrant || row.machineGrant.connectionId === row.connectionId)
  : !row.accountGrant && !row.machineGrant && !row.bindings && !row.additionalEndpointTemplateIds
    && (!row.tombstone || row.tombstone.id === row.connectionId),
  'Describe facts must belong to the requested connection')));
export type ProviderDescribeProjectionV1 = z.infer<typeof ProviderDescribeProjectionV1Schema>;

export function projectProviderDescribeV1(
  catalog: ProviderConnectionsCatalogV1,
  { connectionId, machineId }: Readonly<{ connectionId: ProviderConnectionId; machineId: string }>,
): ProviderDescribeProjectionV1 {
  const saved = catalog.connections.find(row => row.id === connectionId);
  if (!saved) {
    const tombstone = catalog.connectionTombstones.find(row => row.id === connectionId);
    return tombstone ? { connectionId, tombstone } : { connectionId };
  }
  const { endpointOverridesByMachineId, ...connection } = saved;
  const overrides = readOwnRecordValue(endpointOverridesByMachineId, machineId);
  // The resolver checks template membership across all branches. Keep that input
  // without transmitting the identities, addresses or headers of other Machines.
  const additionalIds = new Set<string>();
  for (const branch of Object.values(endpointOverridesByMachineId ?? {})) {
    for (const override of branch) additionalIds.add(override.endpointTemplateId);
  }
  for (const override of connection.endpointOverrides ?? []) additionalIds.delete(override.endpointTemplateId);
  for (const override of overrides ?? []) additionalIds.delete(override.endpointTemplateId);
  const bindings = readOwnRecordValue(catalog.secretBindingsByConnectionId, connectionId);
  const machineBindings = readOwnRecordValue(bindings?.byMachineId, machineId);
  const accountGrant = catalog.accountGrants.find(row => row.connectionId === connectionId);
  const machineGrant = catalog.machineGrants.find(row => row.connectionId === connectionId && row.machineId === machineId);
  return {
    connectionId,
    connection: overrides ? { ...connection, endpointOverridesByMachineId: { [machineId]: overrides } } : connection,
    ...(additionalIds.size ? { additionalEndpointTemplateIds: [...additionalIds].sort() } : {}),
    ...(accountGrant ? { accountGrant } : {}),
    ...(machineGrant ? { machineGrant } : {}),
    ...(bindings?.account || machineBindings ? { bindings: {
      ...(bindings?.account ? { account: bindings.account } : {}),
      ...(machineBindings ? { byMachineId: { [machineId]: machineBindings } } : {}),
    } } : {}),
  };
}

/** For the existing read-only Describe service only. Never persist or mount this as a catalog. */
export function providerSettingsForDescribeProjectionV1(row: ProviderDescribeProjectionV1): ProviderSettingsV1 {
  return {
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: row.connection ? [row.connection] : [],
    connectionTombstones: row.tombstone ? [row.tombstone] : [],
    accountGrants: row.accountGrant ? [row.accountGrant] : [],
    machineGrants: row.machineGrant ? [row.machineGrant] : [],
    secretBindingsByConnectionId: row.bindings ? { [row.connectionId]: row.bindings } : {},
  };
}
