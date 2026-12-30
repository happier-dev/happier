import { createProviderErrorV1 } from '../errors.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ProviderMachineIdSchema } from '../ids.js';
import { deserializeModelVisibilityRefV1 } from '../selection/v1.js';
import { ProviderSettingsV1BaseSchema } from '../settings/v1.js';
import { resolveSavedSecretSlotBindingIdV1 } from '../settings/operationsV1.js';
import { ProviderConnectionsCatalogV1Schema, type ProviderConnectionsCatalogSnapshotV1 } from './catalogSchemasV1.js';

type ReadyCatalog = Extract<ProviderConnectionsCatalogSnapshotV1, { status: 'ready' }>;

const selectedConnectionFields = () => ({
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
      && ProviderConnectionsCatalogV1Schema.safeParse({ ...catalog, connectionTombstones: [] }).success;
    if (!valid) context.addIssue({ code: 'custom', message: 'Expected one selected Provider connection' });
  })),
});

/** The requester discloses a single connection for the addressed Machine. */
export const SelectedProviderConnectionV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: ProviderMachineIdSchema,
  ...selectedConnectionFields(),
  /** The keys this connection is bound to, for one request. Only inside a packet sealed to the addressed installation. */
  credentials: z.optional(z.array(z.strictObject({
    ref: z.string().check(z.minLength(1)),
    value: z.string().check(z.minLength(1)),
  }))),
}).check(z.superRefine(({ catalog, machineId }, context) => {
  if (Object.keys(catalog.connections[0]?.endpointOverridesByMachineId ?? {}).some(id => id !== machineId)
    || catalog.machineGrants.some(grant => grant.machineId !== machineId)
    || Object.values(catalog.secretBindingsByConnectionId).some(slots =>
      Object.keys(slots.byMachineId ?? {}).some(id => id !== machineId))) {
    context.addIssue({ code: 'custom', message: 'Expected grants and credential references for the addressed Machine' });
  }
})));

export const SelectedProviderConnectionWithoutCredentialsV1Schema = lazyZodSchema(() => SelectedProviderConnectionV1Schema.check(
  z.refine(selected => selected.credentials === undefined, 'Start values carry no secret value'),
));

export type SelectedProviderConnectionV1 = z.infer<typeof SelectedProviderConnectionV1Schema>;

/**
 * One connection a Workflow Run takes along. The computer that runs it may not exist yet when the person saves the start,
 * so the connection names none until `addressRunProviderConnectionV1`. It names its keys by reference only.
 */
export const RunProviderConnectionV1Schema = lazyZodSchema(() => z.strictObject(selectedConnectionFields()));
export type RunProviderConnectionV1 = z.infer<typeof RunProviderConnectionV1Schema>;

/**
 * The Run's connection on the computer that runs it. `null`: it was turned on for another one.
 * "All machines" counts only on the person's `own` computer.
 */
export function addressRunProviderConnectionV1(connection: RunProviderConnectionV1,
  { machineId, own }: Readonly<{ machineId: string; own: boolean }>): SelectedProviderConnectionV1 | null {
  return SelectedProviderConnectionV1Schema.safeParse({ ...connection, machineId,
    ...(own ? {} : { catalog: { ...connection.catalog, accountGrants: [] } }) }).data ?? null;
}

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
  /** The Action's own operand. A test before saving carries its whole connection there. */
  input?: unknown;
}>;
type Selection = Readonly<{ selectedProviderConnection: SelectedProviderConnectionV1; unsaved?: true }>;

/** The saved keys the addressed Machine uses for this connection. */
export function listSelectedProviderCredentialRefsV1({ catalog, machineId }: SelectedProviderConnectionV1): readonly string[] {
  const slots = catalog.secretBindingsByConnectionId[catalog.connections[0]!.id];
  const slotIds = new Set([...Object.keys(slots?.account ?? {}), ...Object.keys(slots?.byMachineId?.[machineId] ?? {})]);
  return [...new Set([...slotIds].flatMap(slotId => resolveSavedSecretSlotBindingIdV1(slots, machineId, slotId) ?? []))];
}

/** The requester's device opens the connection's keys, only for a Machine where the requester enabled it
 * or is testing it before saving. One it can't open stays out, and the Machine refuses its use as unavailable. */
export async function openSelectedProviderCredentialsV1({ selectedProviderConnection: selected, unsaved }: Selection,
  open: (ref: string) => Promise<string | null>): Promise<SelectedProviderConnectionV1> {
  if (!unsaved && !selected.catalog.machineGrants.length) return selected;
  const opened = await Promise.all(listSelectedProviderCredentialRefsV1(selected).map(async ref => ({ ref, value: await open(ref) })));
  return { ...selected, credentials: opened.flatMap(({ ref, value }) => value ? [{ ref, value }] : []) };
}

/** The names under which a Session on the addressed Machine is granted those keys. They never reach the Agent as variables. */
export function listSelectedProviderSessionGrantsV1(selected: SelectedProviderConnectionV1): readonly Readonly<{ name: string; ref: string }>[] {
  return listSelectedProviderCredentialRefsV1(selected).map((ref, index) => ({ name: `HAPPIER_SESSION_PROVIDER_KEY_${index + 1}`, ref }));
}

export function projectSelectedProviderConnectionV1(input: SelectionInput): SelectedProviderConnectionV1 | null {
  const result = selectProviderConnectionForActionV1(input);
  return result.ok ? result.selectedProviderConnection : null;
}

/** The connection a form describes before it is saved, bound to the one key picked in it. */
function selectUnsavedProviderConnection(draft: Readonly<Record<string, unknown>>, identity: Readonly<{ connectionId: string; machineId: string }>) {
  const { template, savedSecretId } = draft;
  const { name, credential } = readRecord(template);
  const { slotId } = readRecord(credential);
  const { connectionId, machineId } = identity;
  const parsed = SelectedProviderConnectionV1Schema.safeParse({ machineId, revision: 0, catalog: { v: 1,
    connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named', displayName: name, displayNameMode: 'custom',
      revision: 0, createdAt: 0, updatedAt: 0 }],
    accountGrants: [], machineGrants: [], manualModelsByConnectionId: {}, modelVisibilityByRef: {}, experimentalBindingConfirmations: [],
    secretBindingsByConnectionId: typeof slotId === 'string' && savedSecretId ? { [connectionId]: { account: { [slotId]: savedSecretId } } } : {},
  } });
  return parsed.success ? { ok: true as const, selectedProviderConnection: parsed.data, unsaved: true as const }
    : { ok: false as const, error: createProviderErrorV1('provider_settings_invalid', identity) };
}

export function selectProviderConnectionForActionV1(input: SelectionInput) {
  const operand = readRecord(input.input);
  if (operand.kind === 'draft') return selectUnsavedProviderConnection(operand, { connectionId: input.connectionId, machineId: input.machineId });
  // "All machines" means the requester's own. Another person's Machine needs its own grant.
  return selectSavedProviderConnection(input, false);
}

/** The same for the person's own computer, where "All machines" counts. One made for a Run has no id yet. */
export function selectProviderConnectionForOwnRunV1(input: Omit<SelectionInput, 'input' | 'machineId'>):
  Readonly<{ ok: true; connection: RunProviderConnectionV1 }> | Extract<ReturnType<typeof selectSavedProviderConnection>, { ok: false }> {
  const selected = selectSavedProviderConnection({ ...input, machineId: 'new' }, true);
  if (!selected.ok) return selected;
  const { revision, catalog } = selected.selectedProviderConnection;
  return { ok: true, connection: { revision, catalog } };
}

function selectSavedProviderConnection(input: Omit<SelectionInput, 'input'>, ownMachine: boolean) {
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
      accountGrants: ownMachine ? catalog.accountGrants.filter(grant => grant.connectionId === connectionId) : [],
      machineGrants: catalog.machineGrants.filter(grant => grant.connectionId === connectionId && grant.machineId === machineId),
      secretBindingsByConnectionId: slots ? { [connectionId]: {
        ...(slots.account ? { account: slots.account } : {}),
        ...(machineSlots ? { byMachineId: { [machineId]: machineSlots } } : {}),
      } } : {},
      manualModelsByConnectionId: manualModels ? { [connectionId]: manualModels } : {},
      modelVisibilityByRef: Object.fromEntries(Object.entries(catalog.modelVisibilityByRef)
        .filter(([key]) => deserializeModelVisibilityRefV1(key).providerConnectionId === connectionId)),
      experimentalBindingConfirmations: [],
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
