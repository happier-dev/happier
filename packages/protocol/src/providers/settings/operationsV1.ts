import { ProviderConnectionIdSchema, ProviderContributionKeySchema, ProviderLocalIdSchema, ProviderMachineIdSchema, ProviderModelIdSchema } from '../ids.js';
import { compareProviderCanonicalStringsV1 } from '../canonicalOrderV1.js';
import {
  areProviderContributionKeysEqualV1,
  canonicalizeProviderContributionKeyV1,
} from '../contributionIdentityV1.js';
import { readOwnRecordValue } from '../ownRecordValue.js';
import { selectProviderSecurityFingerprintProjectionV1 } from '../fingerprints.js';
import { ProviderConnectionV1Schema, type ProviderConnectionV1 } from '../connections/v1.js';
import type { ProviderAccountGrantV1 } from '../grants/v1.js';
import {
  ModelVisibilityRefV1Schema,
  deserializeModelVisibilityRefV1,
  serializeModelVisibilityRefV1,
  type ModelVisibilityRefV1,
} from '../selection/v1.js';
import {
  ProviderSettingsV1Schema,
  assertProviderSettingsV1WithinLimits,
  type ProviderSettingsV1,
  type ProviderManualModelInputV1,
  ProviderManualModelV1Schema,
  ProviderExperimentalBindingConfirmationV1Schema,
  getProviderExperimentalConfirmationSourceKeyV1,
  normalizeProviderExperimentalConfirmationAgentTargetKeyV1,
  type SavedSecretSlotBindingsV1,
} from './v1.js';

/** Named/custom authoring and imported connections share the same append rules. */
export function addProviderConnectionV1(settings: ProviderSettingsV1, connection: ProviderConnectionV1): ProviderSettingsV1 {
  return ProviderSettingsV1Schema.parse({
    ...settings,
    connections: [...settings.connections, ProviderConnectionV1Schema.parse(connection)],
  });
}

/** Binding mutations belong to the Provider domain, not a client transport. */
export function bindProviderConnectionSecretV1(input: Readonly<{
  settings: ProviderSettingsV1;
  connectionId: string;
  machineId?: string | null;
  slotId: string;
  savedSecretId: string | null;
}>): ProviderSettingsV1 {
  const previous = readOwnRecordValue(input.settings.secretBindingsByConnectionId, input.connectionId) ?? {};
  const account = { ...(previous.account ?? {}) };
  const byMachineId = { ...(previous.byMachineId ?? {}) };
  if (input.machineId) {
    const machine = { ...(byMachineId[input.machineId] ?? {}) };
    if (input.savedSecretId === null) delete machine[input.slotId];
    else machine[input.slotId] = input.savedSecretId;
    if (Object.keys(machine).length === 0) delete byMachineId[input.machineId];
    else byMachineId[input.machineId] = machine;
  } else if (input.savedSecretId === null) {
    delete account[input.slotId];
  } else {
    account[input.slotId] = input.savedSecretId;
  }
  const nextBinding = {
    ...(Object.keys(account).length > 0 ? { account } : {}),
    ...(Object.keys(byMachineId).length > 0 ? { byMachineId } : {}),
  };
  const secretBindingsByConnectionId: Record<string, typeof nextBinding> = {
    ...input.settings.secretBindingsByConnectionId,
  };
  if (Object.keys(nextBinding).length === 0) delete secretBindingsByConnectionId[input.connectionId];
  else secretBindingsByConnectionId[input.connectionId] = nextBinding;
  return ProviderSettingsV1Schema.parse({ ...input.settings, secretBindingsByConnectionId });
}

function requireProviderConnection(settings: ProviderSettingsV1, connectionIdInput: string) {
  const connectionId = ProviderConnectionIdSchema.parse(connectionIdInput);
  if (!settings.connections.some((connection) => connection.id === connectionId)) {
    throw new TypeError('Provider settings mutation references an unknown connection');
  }
  return connectionId;
}

export function addOrUpdateProviderManualModelV1(
  settings: ProviderSettingsV1,
  input: Readonly<{
    connectionId: string;
    model: Readonly<ProviderManualModelInputV1>;
    addedAt: number;
  }>,
): ProviderSettingsV1 {
  return addOrUpdateProviderManualModelsV1(settings, {
    connectionId: input.connectionId,
    models: [input.model],
    addedAt: input.addedAt,
  });
}

export function addOrUpdateProviderManualModelsV1(
  settings: ProviderSettingsV1,
  input: Readonly<{
    connectionId: string;
    models: readonly Readonly<ProviderManualModelInputV1>[];
    addedAt: number;
  }>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  const connectionId = requireProviderConnection(parsed, input.connectionId);
  const seen = new Set<string>();
  const modelsToAdd = input.models.map((candidate) => {
    const model = ProviderManualModelV1Schema.parse({ ...candidate, addedAt: input.addedAt });
    if (seen.has(model.id)) throw new TypeError('Provider manual-model batch contains a duplicate model id');
    seen.add(model.id);
    return model;
  });
  const current = readOwnRecordValue(parsed.manualModelsByConnectionId, connectionId) ?? [];
  const replacements = new Map(modelsToAdd.map((model) => [model.id, model]));
  const models = current.map((candidate) => {
    const replacement = replacements.get(candidate.id);
    if (!replacement) return candidate;
    replacements.delete(candidate.id);
    return { ...replacement, addedAt: candidate.addedAt };
  });
  models.push(...replacements.values());
  return assertProviderSettingsV1WithinLimits({
    ...parsed,
    manualModelsByConnectionId: { ...parsed.manualModelsByConnectionId, [connectionId]: models },
  });
}

export function removeProviderManualModelV1(
  settings: ProviderSettingsV1,
  input: Readonly<{ connectionId: string; modelId: string }>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  const connectionId = requireProviderConnection(parsed, input.connectionId);
  const modelId = ProviderModelIdSchema.parse(input.modelId);
  const current = readOwnRecordValue(parsed.manualModelsByConnectionId, connectionId) ?? [];
  const remaining = current.filter((candidate) => candidate.id !== modelId);
  const manualModelsByConnectionId = { ...parsed.manualModelsByConnectionId };
  if (remaining.length > 0) manualModelsByConnectionId[connectionId] = remaining;
  else delete manualModelsByConnectionId[connectionId];
  return assertProviderSettingsV1WithinLimits({ ...parsed, manualModelsByConnectionId });
}

export function setProviderModelVisibilityV1(
  settings: ProviderSettingsV1,
  input: Readonly<{ ref: ModelVisibilityRefV1; hidden: boolean }>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  const ref = ModelVisibilityRefV1Schema.parse(input.ref);
  if (ref.providerConnectionId !== null) requireProviderConnection(parsed, ref.providerConnectionId);
  const key = serializeModelVisibilityRefV1(ref);
  const modelVisibilityByRef = { ...parsed.modelVisibilityByRef };
  if (input.hidden) modelVisibilityByRef[key] = 'hidden';
  else delete modelVisibilityByRef[key];
  return assertProviderSettingsV1WithinLimits({ ...parsed, modelVisibilityByRef });
}

export function resetProviderModelVisibilityV1(
  settings: ProviderSettingsV1,
  input: Readonly<{
    scope: Readonly<{ kind: 'agent'; agentTargetKey: string } | { kind: 'connection'; connectionId: string }>;
  }>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  if (input.scope.kind === 'connection') requireProviderConnection(parsed, input.scope.connectionId);
  const modelVisibilityByRef = Object.fromEntries(Object.entries(parsed.modelVisibilityByRef).filter(([key]) => {
    const ref = deserializeModelVisibilityRefV1(key);
    return input.scope.kind === 'agent'
      ? !(ref.scope === 'agent' && ref.agentTargetKey === input.scope.agentTargetKey)
      : ref.providerConnectionId !== input.scope.connectionId;
  }));
  return assertProviderSettingsV1WithinLimits({ ...parsed, modelVisibilityByRef });
}

export function setProviderModelPickerVisibilityV1(
  settings: ProviderSettingsV1,
  input: Readonly<{ connectionId: string; shown: boolean | null }>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  const connectionId = requireProviderConnection(parsed, input.connectionId);
  const modelPickerVisibilityByConnectionId = { ...parsed.modelPickerVisibilityByConnectionId };
  if (input.shown === null) delete modelPickerVisibilityByConnectionId[connectionId];
  else modelPickerVisibilityByConnectionId[connectionId] = input.shown;
  const { modelPickerVisibilityByConnectionId: _previous, ...rest } = parsed;
  return assertProviderSettingsV1WithinLimits({ ...rest,
    ...(Object.keys(modelPickerVisibilityByConnectionId).length > 0 ? { modelPickerVisibilityByConnectionId } : {}),
  });
}

export function setProviderExperimentalConfirmationV1(
  settings: ProviderSettingsV1,
  input: Readonly<Omit<ProviderSettingsV1['experimentalBindingConfirmations'][number], 'v'>>,
): ProviderSettingsV1 {
  const parsed = assertProviderSettingsV1WithinLimits(settings);
  if (!input.connectedAccountTarget && !input.catalogSourceKey) requireProviderConnection(parsed, input.connectionId);
  const confirmation = ProviderExperimentalBindingConfirmationV1Schema.parse({ v: 1, ...input });
  const sourceKey = getProviderExperimentalConfirmationSourceKeyV1(confirmation);
  const agentTargetKey = normalizeProviderExperimentalConfirmationAgentTargetKeyV1(confirmation.agentTargetKey);
  // A connection-wide offer can cover a different set of models for each fingerprint.
  const remaining = parsed.experimentalBindingConfirmations.filter((candidate) => !(
    candidate.modelId === confirmation.modelId
    && normalizeProviderExperimentalConfirmationAgentTargetKeyV1(candidate.agentTargetKey) === agentTargetKey
    && getProviderExperimentalConfirmationSourceKeyV1(candidate) === sourceKey
    && (confirmation.modelId !== null || candidate.compatibilityFingerprint === confirmation.compatibilityFingerprint)
  ));
  return assertProviderSettingsV1WithinLimits({
    ...parsed,
    experimentalBindingConfirmations: [...remaining, confirmation],
  });
}

export function ensureDefaultProviderConnectionV1(
  settings: ProviderSettingsV1,
  input: Readonly<{
    contributionKey: string;
    allocatedConnectionId: string;
    providerName: string;
    now: number;
  }>,
): Readonly<{
  settings: ProviderSettingsV1;
  connection: ProviderSettingsV1['connections'][number];
  changed: boolean;
}> {
  const parsedSettings = assertProviderSettingsV1WithinLimits(settings);
  const contributionKey = canonicalizeProviderContributionKeyV1(
    ProviderContributionKeySchema.parse(input.contributionKey),
  );
  const existing = parsedSettings.connections.find((connection) =>
    connection.role === 'default'
    && connection.source.kind === 'contribution'
    && areProviderContributionKeysEqualV1(connection.source.contributionKey, contributionKey));
  if (existing) return { settings: parsedSettings, connection: existing, changed: false };
  const id = ProviderConnectionIdSchema.parse(input.allocatedConnectionId);
  if (!Number.isFinite(input.now) || input.now < 0) throw new TypeError('Connection creation time must be non-negative');
  if (parsedSettings.connections.some((connection) => connection.id === id)
    || parsedSettings.connectionTombstones.some((tombstone) => tombstone.id === id)) {
    throw new TypeError('Allocated provider connection id is already used');
  }
  const displayName = input.providerName.trim();
  if (!displayName || displayName.length > 128) throw new TypeError('Provider name is invalid');
  const connection = {
    v: 1 as const,
    id,
    source: { kind: 'contribution' as const, contributionKey },
    role: 'default' as const,
    displayName,
    displayNameMode: 'automatic' as const,
    revision: 0,
    createdAt: input.now,
    updatedAt: input.now,
  };
  const next = assertProviderSettingsV1WithinLimits({
    ...parsedSettings,
    connections: [...parsedSettings.connections, connection],
  });
  return { settings: next, connection: next.connections[next.connections.length - 1]!, changed: true };
}

export type ProviderGrantResolutionV1 =
  | Readonly<{ state: 'valid'; authorized: true; grantKind: 'account' | 'machine' }>
  | Readonly<{
      state: 'absent' | 'stale';
      authorized: false;
      errorCode:
        | 'provider_connection_not_found'
        | 'provider_connection_disabled'
        | 'provider_account_grant_stale'
        | 'provider_not_enabled_on_machine'
        | 'provider_machine_grant_stale';
    }>;

type ProviderGrantFingerprintProjectionV1 = Readonly<{
  connectionSecurityFingerprint: string;
  endpointSetFingerprint: string;
  legacyGrantFingerprints?: Readonly<{ connectionSecurityFingerprint: string; endpointSetFingerprint: string }>;
}>;

export function resolveProviderAccountGrantV1(
  grant: ProviderAccountGrantV1 | undefined,
  input: ProviderGrantFingerprintProjectionV1 | null,
): ProviderGrantResolutionV1 {
  if (!grant) return { state: 'absent', authorized: false, errorCode: 'provider_connection_disabled' };
  if (!input) return { state: 'stale', authorized: false, errorCode: 'provider_account_grant_stale' };
  const expected = selectProviderSecurityFingerprintProjectionV1(grant.connectionSecurityFingerprint, input);
  if (grant.connectionSecurityFingerprint !== expected.connectionSecurityFingerprint) {
    return { state: 'stale', authorized: false, errorCode: 'provider_account_grant_stale' };
  }
  return { state: 'valid', authorized: true, grantKind: 'account' };
}

export function resolveProviderGrantV1(
  settings: ProviderSettingsV1,
  input: ProviderGrantFingerprintProjectionV1 & Readonly<{
    scope: 'account' | 'machine';
    connectionId: string;
    machineId: string;
  }>,
): ProviderGrantResolutionV1 {
  const connectionId = ProviderConnectionIdSchema.parse(input.connectionId);
  if (!settings.connections.some((connection) => connection.id === connectionId)) {
    return { state: 'absent', authorized: false, errorCode: 'provider_connection_not_found' };
  }
  if (input.scope === 'account') {
    return resolveProviderAccountGrantV1(settings.accountGrants.find(candidate => candidate.connectionId === connectionId), input);
  }
  const machineId = ProviderMachineIdSchema.parse(input.machineId);
  const grant = settings.machineGrants.find((candidate) =>
    candidate.connectionId === connectionId && candidate.machineId === machineId);
  if (!grant) return { state: 'absent', authorized: false, errorCode: 'provider_not_enabled_on_machine' };
  const expected = selectProviderSecurityFingerprintProjectionV1(grant.connectionSecurityFingerprint, input);
  if (grant.connectionSecurityFingerprint !== expected.connectionSecurityFingerprint
    || grant.endpointSetFingerprint !== expected.endpointSetFingerprint) {
    return { state: 'stale', authorized: false, errorCode: 'provider_machine_grant_stale' };
  }
  return { state: 'valid', authorized: true, grantKind: 'machine' };
}

export function resolveProviderSecretBindingIdV1(
  settings: ProviderSettingsV1,
  connectionIdInput: string,
  machineIdInput: string,
  credentialSlotId: string,
): string | null {
  const connectionId = ProviderConnectionIdSchema.parse(connectionIdInput);
  const bindings = readOwnRecordValue(settings.secretBindingsByConnectionId, connectionId);
  return resolveSavedSecretSlotBindingIdV1(bindings, machineIdInput, credentialSlotId);
}

export function resolveSavedSecretSlotBindingIdV1(
  bindings: SavedSecretSlotBindingsV1 | null | undefined,
  machineIdInput: string,
  credentialSlotId: string,
): string | null {
  const machineId = ProviderMachineIdSchema.parse(machineIdInput);
  const credentialSlot = ProviderLocalIdSchema.parse(credentialSlotId);
  return readSavedSecretSlotBindingIdAtScopeV1(bindings, machineId, credentialSlot)
    ?? readSavedSecretSlotBindingIdAtScopeV1(bindings, null, credentialSlot);
}

/** Read an admitted slot at one scope. A null Machine ID selects the Account. */
export function readSavedSecretSlotBindingIdAtScopeV1(
  bindings: SavedSecretSlotBindingsV1 | null | undefined,
  machineId: string | null,
  credentialSlotId: string,
): string | null {
  const slots = machineId === null ? bindings?.account : readOwnRecordValue(bindings?.byMachineId, machineId);
  return readOwnRecordValue(slots, credentialSlotId) ?? null;
}

export function removeProviderMachineGrantV1(
  settings: ProviderSettingsV1,
  connectionId: string,
  machineId: string,
): ProviderSettingsV1 {
  const machineGrants = settings.machineGrants.filter(grant => grant.connectionId !== connectionId || grant.machineId !== machineId);
  return machineGrants.length === settings.machineGrants.length ? settings : { ...settings, machineGrants };
}

export function removeProviderMachineStateV1(
  settings: ProviderSettingsV1,
  machineIdInput: string,
): ProviderSettingsV1 {
  const machineId = ProviderMachineIdSchema.parse(machineIdInput);
  const connections = settings.connections.map((connection) => {
    const overridesByMachine = connection.endpointOverridesByMachineId;
    if (!overridesByMachine || !readOwnRecordValue(overridesByMachine, machineId)) return connection;
    const { [machineId]: _removed, ...remaining } = overridesByMachine;
    const { endpointOverridesByMachineId: _previous, ...base } = connection;
    return Object.keys(remaining).length > 0 ? { ...base, endpointOverridesByMachineId: remaining } : base;
  });
  const secretBindingsByConnectionId: Record<string, unknown> = {};
  for (const [connectionId, bindings] of Object.entries(settings.secretBindingsByConnectionId)) {
    const { [machineId]: _removed, ...remainingMachines } = bindings.byMachineId ?? {};
    const next = {
      ...(bindings.account ? { account: bindings.account } : {}),
      ...(Object.keys(remainingMachines).length > 0 ? { byMachineId: remainingMachines } : {}),
    };
    if (Object.keys(next).length > 0) secretBindingsByConnectionId[connectionId] = next;
  }
  return ProviderSettingsV1Schema.parse({
    ...settings,
    connections,
    machineGrants: settings.machineGrants.filter((grant) => grant.machineId !== machineId),
    secretBindingsByConnectionId,
  });
}

export function hasProviderMachineStateV1(
  settings: ProviderSettingsV1,
  machineIdInput: string,
): boolean {
  const machineId = ProviderMachineIdSchema.parse(machineIdInput);
  if (settings.machineGrants.some((grant) => grant.machineId === machineId)) return true;
  if (settings.connections.some((connection) =>
    Boolean(readOwnRecordValue(connection.endpointOverridesByMachineId, machineId)))) return true;
  return Object.values(settings.secretBindingsByConnectionId).some((bindings) =>
    Boolean(readOwnRecordValue(bindings.byMachineId, machineId)));
}

export function deleteProviderConnectionV1(
  settings: ProviderSettingsV1,
  connectionIdInput: string,
  deletedAt: number,
): ProviderSettingsV1 {
  const connectionId = ProviderConnectionIdSchema.parse(connectionIdInput);
  const connection = settings.connections.find((candidate) => candidate.id === connectionId);
  if (!connection) return ProviderSettingsV1Schema.parse(settings);
  if (!Number.isFinite(deletedAt) || deletedAt < 0) throw new TypeError('Deletion time must be non-negative');

  const secretBindingsByConnectionId = { ...settings.secretBindingsByConnectionId };
  const manualModelsByConnectionId = { ...settings.manualModelsByConnectionId };
  delete secretBindingsByConnectionId[connectionId];
  delete manualModelsByConnectionId[connectionId];
  const modelPickerVisibilityByConnectionId = { ...settings.modelPickerVisibilityByConnectionId };
  delete modelPickerVisibilityByConnectionId[connectionId];
  const modelVisibilityByRef = Object.fromEntries(Object.entries(settings.modelVisibilityByRef).filter(([key]) => {
    try { return deserializeModelVisibilityRefV1(key).providerConnectionId !== connectionId; } catch { return false; }
  }));
  const connectionTombstones = [
    ...settings.connectionTombstones,
    {
      v: 1 as const,
      id: connectionId,
      contributionKey: connection.source.kind === 'contribution' ? connection.source.contributionKey : null,
      lastDisplayName: connection.displayName,
      deletedAt,
    },
  ].sort((a, b) => a.deletedAt - b.deletedAt || compareProviderCanonicalStringsV1(a.id, b.id));
  return ProviderSettingsV1Schema.parse({
    ...settings,
    connections: settings.connections.filter((candidate) => candidate.id !== connectionId),
    connectionTombstones,
    accountGrants: settings.accountGrants.filter((grant) => grant.connectionId !== connectionId),
    machineGrants: settings.machineGrants.filter((grant) => grant.connectionId !== connectionId),
    secretBindingsByConnectionId,
    manualModelsByConnectionId,
    ...(settings.modelPickerVisibilityByConnectionId ? { modelPickerVisibilityByConnectionId } : {}),
    modelVisibilityByRef,
    experimentalBindingConfirmations: settings.experimentalBindingConfirmations.filter((confirmation) =>
      confirmation.connectionId !== connectionId),
  });
}
