import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ProviderMachineIdSchema } from '../ids.js';
import { deserializeModelVisibilityRefV1 } from '../selection/v1.js';
import { ProviderSettingsV1BaseSchema } from '../settings/v1.js';
import { ProviderConnectionsCatalogV1Schema, type ProviderConnectionsCatalogSnapshotV1 } from './catalogSchemasV1.js';

type ReadyCatalog = Extract<ProviderConnectionsCatalogSnapshotV1, { status: 'ready' }>;

/** The requester discloses a single connection for the addressed Machine. */
export const SelectedProviderConnectionV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: ProviderMachineIdSchema,
  revision: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  catalog: z.omit(ProviderSettingsV1BaseSchema, {
    connectionTombstones: true, migration: true, modelPickerVisibilityByConnectionId: true, defaultsByAgentTargetKey: true,
  }).check(z.superRefine((catalog, context) => {
    const connection = catalog.connections[0];
    const valid = catalog.connections.length === 1 && connection
      && Object.keys(catalog.modelVisibilityByRef).every(key => {
        try { return deserializeModelVisibilityRefV1(key).providerConnectionId === connection.id; }
        catch { return false; }
      })
      && catalog.experimentalBindingConfirmations.every(value => !value.connectedAccountTarget && !value.catalogSourceKey)
      && ProviderConnectionsCatalogV1Schema.safeParse({ ...catalog, connectionTombstones: [] }).success;
    if (!valid) context.addIssue({ code: 'custom', message: 'Expected one selected Provider connection' });
  })),
}).check(z.superRefine(({ catalog, machineId }, context) => {
  if (Object.keys(catalog.connections[0]?.endpointOverridesByMachineId ?? {}).some(id => id !== machineId)
    || catalog.machineGrants.some(grant => grant.machineId !== machineId)
    || Object.values(catalog.secretBindingsByConnectionId).some(slots =>
      Object.keys(slots.byMachineId ?? {}).some(id => id !== machineId))) {
    context.addIssue({ code: 'custom', message: 'Expected grants and credential references for the addressed Machine' });
  }
})));

export type SelectedProviderConnectionV1 = z.infer<typeof SelectedProviderConnectionV1Schema>;

export function projectSelectedProviderConnectionV1(input: Readonly<{
  snapshot: ProviderConnectionsCatalogSnapshotV1;
  machineId: string;
  connectionId: string;
}>): SelectedProviderConnectionV1 | null {
  const { snapshot, connectionId, machineId } = input;
  if (snapshot.status !== 'ready' || snapshot.revision === 'absent') return null;
  const { catalog } = snapshot;
  const connection = catalog.connections.find(row => row.id === connectionId);
  if (!connection) return null;
  const { endpointOverridesByMachineId, ...connectionFacts } = connection;
  const machineOverrides = endpointOverridesByMachineId?.[machineId];
  const slots = catalog.secretBindingsByConnectionId[connection.id];
  const machineSlots = slots?.byMachineId?.[machineId];
  const manualModels = catalog.manualModelsByConnectionId[connection.id];
  const parsed = SelectedProviderConnectionV1Schema.safeParse({
    machineId,
    revision: snapshot.revision,
    catalog: {
      v: catalog.v,
      connections: [{ ...connectionFacts,
        ...(machineOverrides ? { endpointOverridesByMachineId: { [machineId]: machineOverrides } } : {}),
      }],
      accountGrants: catalog.accountGrants.filter(grant => grant.connectionId === connectionId),
      machineGrants: catalog.machineGrants.filter(grant => grant.connectionId === connectionId && grant.machineId === machineId),
      secretBindingsByConnectionId: slots ? { [connectionId]: {
        ...(slots.account ? { account: slots.account } : {}),
        ...(machineSlots ? { byMachineId: { [machineId]: machineSlots } } : {}),
      } } : {},
      manualModelsByConnectionId: manualModels ? { [connectionId]: manualModels } : {},
      modelVisibilityByRef: Object.fromEntries(Object.entries(catalog.modelVisibilityByRef)
        .filter(([key]) => deserializeModelVisibilityRefV1(key).providerConnectionId === connectionId)),
      experimentalBindingConfirmations: catalog.experimentalBindingConfirmations.filter(value =>
        value.connectionId === connectionId && !value.connectedAccountTarget && !value.catalogSourceKey),
    },
  });
  return parsed.success ? parsed.data : null;
}

export function readSelectedProviderConnectionCatalogV1(selected: SelectedProviderConnectionV1): ReadyCatalog {
  return { status: 'ready', revision: selected.revision, catalog: {
    ...selected.catalog, connectionTombstones: [],
  } };
}
