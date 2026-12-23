import { createProviderErrorV1 } from '../errors.js';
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

/** One classification for catalog preparation and retained admission refusals. */
export function createProviderCatalogAdmissionError(
  catalog: ProviderConnectionsCatalogSnapshotV1 | undefined,
  identity: Readonly<{ connectionId?: string; machineId?: string }> = {},
): ReturnType<typeof createProviderErrorV1> {
  const reason = catalog?.status === 'unavailable' ? catalog.reason : catalog?.status ?? 'not_loaded';
  const code = reason === 'scope-retired' ? 'provider_authorization_changed'
    : reason === 'invalid-stored-content' || reason === 'partial' ? 'provider_settings_invalid'
    : 'provider_catalog_unavailable';
  return createProviderErrorV1(code, { ...identity,
    failureCause: { phase: 'providers.catalog', errorClass: 'Error', errorCode: reason, httpStatus: null } });
}

type SelectionInput = Readonly<{
  snapshot: ProviderConnectionsCatalogSnapshotV1;
  machineId: string;
  connectionId: string;
}>;

export function projectSelectedProviderConnectionV1(input: SelectionInput): SelectedProviderConnectionV1 | null {
  const result = selectProviderConnectionForActionV1(input);
  return result.ok ? result.selectedProviderConnection : null;
}

export function selectProviderConnectionForActionV1(input: SelectionInput) {
  const { snapshot, connectionId, machineId } = input;
  const identity = { connectionId, machineId };
  if (snapshot.status !== 'ready') return { ok: false as const, error: createProviderCatalogAdmissionError(snapshot, identity) };
  const { catalog } = snapshot;
  const connection = catalog.connections.find(row => row.id === connectionId);
  if (!connection || snapshot.revision === 'absent') {
    return { ok: false as const, error: createProviderErrorV1('provider_connection_not_found', identity) };
  }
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
  return parsed.success ? { ok: true as const, selectedProviderConnection: parsed.data }
    : { ok: false as const, error: createProviderErrorV1('provider_settings_invalid', identity) };
}

export function readSelectedProviderConnectionCatalogV1(selected: SelectedProviderConnectionV1): ReadyCatalog {
  return { status: 'ready', revision: selected.revision, catalog: {
    ...selected.catalog, connectionTombstones: [],
  } };
}
