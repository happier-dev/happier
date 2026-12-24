import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ProviderMachineGrantV1Schema } from '../grants/v1.js';
import { ProviderConnectionIdSchema, ProviderLocalIdSchema, type ProviderConnectionId } from '../ids.js';
import { readOwnRecordValue } from '../ownRecordValue.js';
import { DEFAULT_PROVIDER_SETTINGS_V1, SavedSecretSlotBindingsV1Schema, type ProviderSettingsV1 } from '../settings/v1.js';
import type { ProviderConnectionsCatalogV1 } from './catalogSchemasV1.js';
import { ProviderConnectionTombstoneV1Schema } from './tombstoneV1.js';
import { ProviderConnectionV1Schema, type ProviderConnectionV1, type ProviderEndpointOverrideV1 } from './v1.js';

/** One saved connection of a Describe inside the requester box. Bindings are references only. */
const ProviderDescribeRowV1Schema = lazyZodSchema(() => z.strictObject({
  connectionId: ProviderConnectionIdSchema,
  connection: z.optional(ProviderConnectionV1Schema),
  additionalEndpointTemplateIds: z.optional(z.array(ProviderLocalIdSchema)),
  machineGrant: z.optional(ProviderMachineGrantV1Schema),
  bindings: z.optional(SavedSecretSlotBindingsV1Schema),
  tombstone: z.optional(ProviderConnectionTombstoneV1Schema),
}).check(z.refine(row => row.connection
  ? row.connection.id === row.connectionId && !row.tombstone
    && (!row.machineGrant || row.machineGrant.connectionId === row.connectionId)
  : !row.machineGrant && !row.bindings && !row.additionalEndpointTemplateIds
    && (!row.tombstone || row.tombstone.id === row.connectionId),
  'Describe facts must belong to the requested connection')));

/** What one Describe reads: the named connection, or every saved one when it names none. */
export const ProviderDescribeProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  connectionId: z.optional(ProviderConnectionIdSchema),
  rows: z.array(ProviderDescribeRowV1Schema),
}).check(z.refine(({ connectionId, rows }) => connectionId === undefined
  ? rows.every(row => row.connection) && new Set(rows.map(row => row.connectionId)).size === rows.length
  : rows.length === 1 && rows[0]!.connectionId === connectionId, 'Describe facts must answer the requested read')));
export type ProviderDescribeProjectionV1 = z.infer<typeof ProviderDescribeProjectionV1Schema>;

export function projectProviderDescribeV1(
  catalog: ProviderConnectionsCatalogV1,
  { connectionId, machineId }: Readonly<{ connectionId?: ProviderConnectionId; machineId: string }>,
): ProviderDescribeProjectionV1 {
  return connectionId === undefined
    ? { rows: catalog.connections.map(({ id }) => projectProviderDescribeRow(catalog, id, machineId, 'list')) }
    : { connectionId, rows: [projectProviderDescribeRow(catalog, connectionId, machineId, 'named')] };
}

/** The addresses without their headers. An override of headers alone has nothing left to send. */
function withoutPublicHeaders(overrides: readonly ProviderEndpointOverrideV1[]): ProviderEndpointOverrideV1[] {
  return overrides.flatMap(({ endpointTemplateId, baseUrl }) => baseUrl === undefined ? [] : [{ endpointTemplateId, baseUrl }]);
}

function withoutConnectionPublicHeaders(connection: ProviderConnectionV1): ProviderConnectionV1 {
  const { source, endpointOverrides, ...facts } = connection;
  return {
    ...facts,
    source: source.kind === 'custom' ? { ...source, template: { ...source.template,
      endpointTemplates: source.template.endpointTemplates.map(({ publicHeaders: _publicHeaders, ...template }) => template) } } : source,
    ...(endpointOverrides ? { endpointOverrides: withoutPublicHeaders(endpointOverrides) } : {}),
  };
}

function projectProviderDescribeRow(catalog: ProviderConnectionsCatalogV1, connectionId: ProviderConnectionId,
  machineId: string, read: 'list' | 'named'): z.infer<typeof ProviderDescribeRowV1Schema> {
  const saved = catalog.connections.find(row => row.id === connectionId);
  if (!saved) {
    const tombstone = catalog.connectionTombstones.find(row => row.id === connectionId);
    return tombstone ? { connectionId, tombstone } : { connectionId };
  }
  // "All machines" means the requester's own. Another person's Machine needs its own grant.
  const machineGrant = catalog.machineGrants.find(row => row.connectionId === connectionId && row.machineId === machineId);
  const { endpointOverridesByMachineId, modelSettings: _modelSettings, ...named } = saved;
  const machineOverrides = readOwnRecordValue(endpointOverridesByMachineId, machineId);
  // The Machine compares a grant with the headers it covers. A list has no other use for them.
  const omitHeaders = read === 'list' && !machineGrant;
  const connection = omitHeaders ? withoutConnectionPublicHeaders(named) : named;
  const overrides = machineOverrides && omitHeaders ? withoutPublicHeaders(machineOverrides) : machineOverrides;
  // The resolver checks template membership across all branches. Keep that input
  // without transmitting the identities, addresses or headers of other Machines.
  const additionalIds = new Set<string>();
  for (const branch of [named.endpointOverrides ?? [], ...Object.values(endpointOverridesByMachineId ?? {})]) {
    for (const override of branch) additionalIds.add(override.endpointTemplateId);
  }
  for (const override of connection.endpointOverrides ?? []) additionalIds.delete(override.endpointTemplateId);
  for (const override of overrides ?? []) additionalIds.delete(override.endpointTemplateId);
  const bindings = readOwnRecordValue(catalog.secretBindingsByConnectionId, connectionId);
  const machineBindings = readOwnRecordValue(bindings?.byMachineId, machineId);
  return {
    connectionId,
    connection: overrides ? { ...connection, endpointOverridesByMachineId: { [machineId]: overrides } } : connection,
    ...(additionalIds.size ? { additionalEndpointTemplateIds: [...additionalIds].sort() } : {}),
    ...(machineGrant ? { machineGrant } : {}),
    ...(bindings?.account || machineBindings ? { bindings: {
      ...(bindings?.account ? { account: bindings.account } : {}),
      ...(machineBindings ? { byMachineId: { [machineId]: machineBindings } } : {}),
    } } : {}),
  };
}

/** For the existing read-only Describe service only. Never persist or mount this as a catalog. */
export function providerSettingsForDescribeProjectionV1({ rows }: ProviderDescribeProjectionV1): ProviderSettingsV1 {
  return {
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: rows.flatMap(row => row.connection ?? []),
    connectionTombstones: rows.flatMap(row => row.tombstone ?? []),
    machineGrants: rows.flatMap(row => row.machineGrant ?? []),
    secretBindingsByConnectionId: Object.fromEntries(rows.flatMap(row => row.bindings ? [[row.connectionId, row.bindings]] : [])),
  };
}
