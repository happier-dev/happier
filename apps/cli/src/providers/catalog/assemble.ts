import { ProviderAgentTargetKeySchema } from '@happier-dev/protocol/providers/ids';
import type { ProviderCatalogTransitionStateV1, ProviderCatalogRuntimeStateRecordV1, ProviderMergedCatalogRowV1, ProviderModelLoadRuntimeStateRecordV1, ProviderRuntimeStateFileV1 } from '@happier-dev/protocol';
import { serializeProviderCatalogRuntimeStateKeyV1 } from '@happier-dev/protocol/providers/runtimeState/v1';
import { mergeProviderCatalogV1, providerCatalogPermitsUnlistedModelIdV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { resolveModelDisplayName } from '@happier-dev/protocol/models/descriptor';
import { projectProviderModelReasoningForAgent } from '@happier-dev/protocol/providers/catalog/reasoningEffort';

import { resolveProviderSourceCatalog } from '../registry/sourceFacts';
import type {
  AssembleProviderConnectionCatalogInput,
  ProviderCatalogObservationPresentation,
  ProviderCatalogRowPresentation,
  ProviderConnectionCatalog,
  ProviderConnectionCatalogRow,
} from './types';

const EMPTY_PROBE_STATE: ProviderCatalogTransitionStateV1 = {
  snapshot: null,
  staleProbeModels: [],
};

function staticModels(catalog: ReturnType<typeof resolveProviderSourceCatalog>) {
  return 'staticModels' in catalog ? catalog.staticModels : [];
}

function membershipPolicy(catalog: ReturnType<typeof resolveProviderSourceCatalog>) {
  return 'membershipPolicy' in catalog ? catalog.membershipPolicy : undefined;
}

function providerName(connection: AssembleProviderConnectionCatalogInput['connection']): string {
  return connection.source.kind === 'contribution'
    ? connection.source.definition.name
    : connection.source.template.name;
}

function exactCatalogRecord(
  input: Pick<AssembleProviderConnectionCatalogInput, 'runtimeState' | 'connection' | 'catalogRuntimeKey'>,
): ProviderCatalogRuntimeStateRecordV1 | null {
  if (input.runtimeState.machineId !== input.connection.machineId) {
    throw new TypeError('Provider catalog runtime state belongs to another machine');
  }
  if (input.catalogRuntimeKey === null) return null;
  if (input.catalogRuntimeKey.machineId !== input.connection.machineId
    || input.catalogRuntimeKey.connectionId !== input.connection.connectionId) {
    throw new TypeError('Provider catalog runtime key does not belong to the resolved connection');
  }
  const key = serializeProviderCatalogRuntimeStateKeyV1(input.catalogRuntimeKey);
  const matches = input.runtimeState.catalogs.filter(
    (record) => serializeProviderCatalogRuntimeStateKeyV1(record.key) === key,
  );
  if (matches.length > 1) {
    throw new TypeError('Provider runtime state contains duplicate exact catalog keys');
  }
  return matches[0] ?? null;
}

function loadStatesForActiveGeneration(input: Readonly<{
  connectionId: string;
  machineId: string;
  record: ProviderCatalogRuntimeStateRecordV1 | null;
  loadRecords: readonly ProviderModelLoadRuntimeStateRecordV1[];
}>): ReadonlyMap<string, ProviderModelLoadRuntimeStateRecordV1> {
  if (!input.record || !('catalogObservationId' in input.record.state)) return new Map();
  const observationId = input.record.state.catalogObservationId;
  const result = new Map<string, ProviderModelLoadRuntimeStateRecordV1>();
  for (const record of input.loadRecords) {
    if (record.key.machineId !== input.machineId
      || record.key.connectionId !== input.connectionId
      || record.key.catalogObservationId !== observationId) continue;
    if (result.has(record.key.modelId)) {
      throw new TypeError('Provider runtime state contains duplicate model-load evidence');
    }
    result.set(record.key.modelId, record);
  }
  return result;
}

function catalogPresentation(
  record: ProviderCatalogRuntimeStateRecordV1 | null,
  staleRow: boolean,
): ProviderCatalogObservationPresentation {
  const snapshot = record?.state.snapshot ?? null;
  // Retained probe models became absent at the latest successful observation.
  // Their last-seen time is unknown; unlike synthetic current intent, however,
  // this row has a real source-owned absence observation.
  if (staleRow) return { stale: true, ...(snapshot ? { staleAt: snapshot.observedAt } : {}) };
  if (!snapshot) return { stale: false };
  return snapshot.stale
    ? { stale: true, observedAt: snapshot.observedAt, staleAt: snapshot.staleAt }
    : { stale: false, observedAt: snapshot.observedAt };
}

type ProviderCatalogMergeInput = Parameters<typeof mergeProviderCatalogV1>[0];

export type ProjectedProviderCatalogPresentationRow = Readonly<{
  row: ProviderMergedCatalogRowV1;
  catalog: ProviderCatalogObservationPresentation;
  loadState: ProviderModelLoadRuntimeStateRecordV1['loadState'];
  loadedInstance?: true;
}>;

/**
 * Canonical host presentation over the protocol-owned catalog merge. It owns
 * active-generation load evidence and stale-row presentation, while callers
 * remain free to project their distinct RPC or Agent-facing row shapes.
 */
export function projectProviderCatalogPresentation(input: Readonly<{
  modelNameCatalog?: ProviderCatalogMergeInput['modelNameCatalog'];
  staticModels: ProviderCatalogMergeInput['staticModels'];
  manualModels: ProviderCatalogMergeInput['manualModels'];
  probeState: ProviderCatalogMergeInput['probeState'];
  membershipPolicy?: ProviderCatalogMergeInput['membershipPolicy'];
  connectionId: string;
  machineId: string;
  catalogRecord: ProviderCatalogRuntimeStateRecordV1 | null;
  loadRecords: readonly ProviderModelLoadRuntimeStateRecordV1[];
  probeConfidence?: 'probe' | 'account_unverified';
}>): Readonly<{
  rows: readonly ProjectedProviderCatalogPresentationRow[];
  staleRows: readonly ProjectedProviderCatalogPresentationRow[];
}> {
  const merged = mergeProviderCatalogV1({
    modelNameCatalog: input.modelNameCatalog,
    staticModels: input.staticModels,
    manualModels: input.manualModels,
    probeState: input.probeState,
    ...(input.membershipPolicy
      ? { membershipPolicy: input.membershipPolicy }
      : {}),
    ...(input.probeConfidence ? { probeConfidence: input.probeConfidence } : {}),
  });
  const loadStates = loadStatesForActiveGeneration({
    connectionId: input.connectionId,
    machineId: input.machineId,
    record: input.catalogRecord,
    loadRecords: input.loadRecords,
  });
  const loadEvidenceIsCurrent =
    input.catalogRecord?.state.snapshot?.stale === false;
  const bind = (
    row: ProviderMergedCatalogRowV1,
    staleRow: boolean,
  ): ProjectedProviderCatalogPresentationRow => {
    const loadEvidence = staleRow || !loadEvidenceIsCurrent ? undefined : loadStates.get(row.descriptor.id);
    return {
      row,
      catalog: catalogPresentation(input.catalogRecord, staleRow),
      loadState: loadEvidence?.loadState ?? 'unknown',
      ...(loadEvidence?.loadedInstance ? { loadedInstance: loadEvidence.loadedInstance } : {}),
    };
  };
  return {
    rows: merged.rows.map((row) => bind(row, false)),
    staleRows: merged.staleRows.map((row) => bind(row, true)),
  };
}

function endpointHealthForRow(
  input: AssembleProviderConnectionCatalogInput,
  compatibility: ProviderCatalogRowPresentation['compatibility'],
) {
  if (input.connection.deployment.kind === 'managedLocal') return null;
  if (!compatibility) return null;
  const result = compatibility.result;
  if (result.status === 'incompatible') return null;
  const endpoint = input.connection.endpoints.find(
    (candidate) => candidate.protocol === result.selectedProtocol,
  );
  if (!endpoint) {
    throw new TypeError('Compatibility selected a protocol absent from the resolved connection');
  }
  return input.currentEndpointHealthByTemplateId?.get(endpoint.endpointTemplateId) ?? null;
}

/** Join model-produced purpose evidence to this connection's admitted slots. */
export function projectProviderCatalogGatewaySlots(
  connection: AssembleProviderConnectionCatalogInput['connection'],
  model: Pick<ProviderMergedCatalogRowV1, 'connectedAccountPurposes'>,
) {
  const deployment = connection.deployment;
  const observedPurposes = new Set(model.connectedAccountPurposes?.map(qualifiedPurposeKey));
  return deployment.kind === 'managedLocal'
    ? deployment.purposeBindingIntents.bindings.filter(binding => observedPurposes.has(qualifiedPurposeKey(binding.purpose))
        && binding.purpose.consumer.pluginId === deployment.implementationIdentity.pluginId
        && binding.purpose.consumer.localId === deployment.implementationIdentity.localId
        && deployment.managedRuntime.connectedAccounts.some(declaration => declaration.purpose === binding.purpose.purpose))
    : [];
}

function bindRow(input: Readonly<{
  hostInput: AssembleProviderConnectionCatalogInput;
  agentTargetKey: string;
  merged: ProviderMergedCatalogRowV1;
  catalog: ProviderCatalogObservationPresentation;
  loadState: ProviderModelLoadRuntimeStateRecordV1['loadState'];
}>): ProviderConnectionCatalogRow {
  const modelId = input.merged.descriptor.id;
  const compatibility = input.hostInput.resolveCompatibility?.(input.merged.descriptor) ?? null;
  const presentation: ProviderCatalogRowPresentation = {
    compatibility,
    endpointHealth: endpointHealthForRow(input.hostInput, compatibility),
    catalog: input.catalog,
    loadState: input.loadState,
  };
  // The resolved connection already owns declaration/default admission. Join
  // only those admitted bindings to the model producer's exact slot evidence;
  // this display projection never chooses credentials or infers a vendor.
  const gatewaySlots = projectProviderCatalogGatewaySlots(input.hostInput.connection, input.merged);
  return {
    ref: {
      agentTargetKey: input.agentTargetKey,
      providerConnectionId: input.hostInput.connection.connectionId,
      modelId,
    },
    descriptor: input.hostInput.agentSupportsReasoningEffort === undefined ? input.merged.descriptor
      : projectProviderModelReasoningForAgent(input.merged.descriptor, {
          supportsReasoningEffort: input.hostInput.agentSupportsReasoningEffort ? true : undefined,
        }),
    sources: input.merged.sources,
    confidence: input.merged.confidence,
    ...(gatewaySlots.length > 0 ? { gatewaySlots } : {}),
    presentation,
  };
}

/** Presents an observation made without a saved connection or model-load history. */
export function presentProviderCatalogObservation(input: Readonly<{
  catalog: ReturnType<typeof resolveProviderSourceCatalog>;
  manualModels?: ProviderCatalogMergeInput['manualModels'];
  probeState: ProviderCatalogTransitionStateV1;
  modelNameCatalog: ProviderCatalogMergeInput['modelNameCatalog'];
  connectionId: string;
  machineId: string;
}>) {
  return projectProviderCatalogPresentation({ ...input, staticModels: staticModels(input.catalog),
    membershipPolicy: membershipPolicy(input.catalog), manualModels: input.manualModels ?? [], catalogRecord: null, loadRecords: [] });
}

/** Source catalog observation before it is bound to a particular Agent. */
export function readProviderConnectionCatalogPresentation(
  input: Pick<AssembleProviderConnectionCatalogInput,
    'modelNameCatalog' | 'connection' | 'providerSettings' | 'runtimeState' | 'catalogRuntimeKey'>,
): ReturnType<typeof projectProviderCatalogPresentation> {
  const catalog = resolveProviderSourceCatalog(input.connection);
  const catalogRecord = exactCatalogRecord(input);
  const manualModels = readOwnRecordValue(
    input.providerSettings.manualModelsByConnectionId,
    input.connection.connectionId,
  ) ?? [];
  const probeState = catalogRecord === null
    ? EMPTY_PROBE_STATE
    : {
      snapshot: catalogRecord.state.snapshot,
      staleProbeModels: catalogRecord.state.staleProbeModels,
    };

  return projectProviderCatalogPresentation({
    modelNameCatalog: input.modelNameCatalog,
    staticModels: staticModels(catalog),
    manualModels,
    probeState,
    ...(membershipPolicy(catalog)
      ? { membershipPolicy: membershipPolicy(catalog) }
      : {}),
    connectionId: input.connection.connectionId,
    machineId: input.connection.machineId,
    catalogRecord,
    loadRecords: input.runtimeState.modelLoadStates,
    probeConfidence: input.connection.deployment.kind === 'managedLocal'
      ? 'account_unverified'
      : 'probe',
  });
}

/** Current intent recovery is shared by local and placed-source assembly;
 * only the selected worker supplies its Agent's freeform capability. */
export function projectProviderCatalogCurrentSelectionRecoveryRows(
  input: Pick<AssembleProviderConnectionCatalogInput, 'agentTargetKey' | 'connection' | 'modelNameCatalog'
    | 'currentSelectionForRecovery' | 'agentSupportsFreeformModelIds'> & Readonly<{
      hasCatalogModel(modelId: string): boolean;
    }>,
): readonly ProjectedProviderCatalogPresentationRow[] {
  const catalog = resolveProviderSourceCatalog(input.connection);
  const agentTargetKey = ProviderAgentTargetKeySchema.parse(input.agentTargetKey);
  const currentSelection = input.currentSelectionForRecovery;
  // The Session's current selection can be real without appearing in the merged
  // catalog. Retaining it here is what keeps the picker showing what the user
  // actually chose, and it is the same fact a "model not found" recovery reads.
  const unrepresentedCurrentSelection = currentSelection !== undefined
    && currentSelection.agentTargetKey === agentTargetKey
    && currentSelection.providerConnectionId === input.connection.connectionId
    && !input.hasCatalogModel(currentSelection.modelId)
    ? currentSelection
    : null;
  // Reason 1: authorization is unavailable, so the catalog cannot be observed at
  // all and the last probe-sourced selection is all the evidence there is.
  const retainUnobservableSelection = unrepresentedCurrentSelection !== null
    && !input.connection.authorization.authorized
    && 'probes' in catalog;
  // Reason 2: catalog membership is not the authority over whether the model is
  // real. The selection is already known to be unlisted here, so the remaining
  // question is exactly the Protocol-owned two-sided freeform policy that the
  // canonical reference resolver itself consults.
  const retainFreeformSelection = unrepresentedCurrentSelection !== null
    && !retainUnobservableSelection
    && providerCatalogPermitsUnlistedModelIdV1({
      manualModelPolicy: catalog.manualModelPolicy,
      agentSupportsFreeformModelIds: input.agentSupportsFreeformModelIds === true,
    });
  const recoveryRows: readonly ProjectedProviderCatalogPresentationRow[] =
    unrepresentedCurrentSelection !== null
      && (retainUnobservableSelection || retainFreeformSelection)
    ? [{
        row: {
          descriptor: {
            id: unrepresentedCurrentSelection.modelId,
            name: resolveModelDisplayName(
              { id: unrepresentedCurrentSelection.modelId }, input.modelNameCatalog ?? staticModels(catalog),
            ),
          },
          sources: { manual: false, static: false, probe: retainUnobservableSelection },
          confidence: retainUnobservableSelection
            ? input.connection.deployment.kind === 'managedLocal'
              ? 'account_unverified'
              : 'probe'
            : 'manual',
          catalogStale: true,
          stale: true,
        },
        catalog: { stale: true, selectionRecovery: true },
        loadState: 'unknown',
      }]
    : [];
  return recoveryRows;
}

export function assembleProviderConnectionCatalog(
  input: AssembleProviderConnectionCatalogInput,
): ProviderConnectionCatalog {
  const catalog = resolveProviderSourceCatalog(input.connection);
  const agentTargetKey = ProviderAgentTargetKeySchema.parse(input.agentTargetKey);
  const projected = readProviderConnectionCatalogPresentation(input);
  const bind = (row: ProjectedProviderCatalogPresentationRow) => bindRow({
    hostInput: input, agentTargetKey, merged: row.row, catalog: row.catalog, loadState: row.loadState,
  });
  const recoveryRows = projectProviderCatalogCurrentSelectionRecoveryRows({ ...input,
    hasCatalogModel: modelId => projected.rows.some(row => row.row.descriptor.id === modelId)
      || projected.staleRows.some(row => row.row.descriptor.id === modelId),
  });
  return {
    agentTargetKey,
    connectionId: input.connection.connectionId,
    authorization: input.connection.authorization.authorized
      ? { authorized: true }
      : input.connection.authorization,
    providerName: providerName(input.connection),
    connectionName: input.connection.displayName,
    connectionRole: input.connection.connection.role,
    connectionDisplayNameMode: input.connection.connection.displayNameMode,
    manualModelPolicy: catalog.manualModelPolicy,
    sourceKind: input.connection.source.kind === 'custom' ? 'custom' : input.connection.source.definition.kind,
    rows: projected.rows.map(bind),
    staleRows: [...projected.staleRows, ...recoveryRows].map(bind),
  };
}
