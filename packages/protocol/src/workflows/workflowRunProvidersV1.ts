import { listProviderBillingSlotsV1, mayNewOwnMachineUseProviderConnectionV1, type AccountProviderDeclarationV1 } from '../providers/connections/accountProviderActionV1.js';
import type { ProviderConnectionsCatalogSnapshotV1 } from '../providers/connections/catalogSchemasV1.js';
import { addressRunProviderConnectionV1, createProviderCatalogAdmissionError, listSelectedProviderCredentialRefsV1, selectProviderConnectionForActionV1, selectProviderConnectionForOwnRunV1, type RunProviderConnectionV1 } from '../providers/connections/selectedConnectionV1.js';
import type { ProviderConnectionId } from '../providers/ids.js';
import { readSessionModelSelectionProviderConnectionId } from '../providers/selection/projection.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import type { ArmedWorkflowVersionsV1 } from './armedWorkflowCopyV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import type { RunProviderKeyV1, WorkflowRunSignInsV1 } from './workflowRunSignInsV1.js';
import { resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';

type RunProviders = NonNullable<WorkflowRunSignInsV1['providers']>;
export type NewOwnRunProviderPlacementCheckV1 = Readonly<{
  kind: 'arming' | 'switch';
  workflows: Iterable<Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'>>;
}>;

/**
 * The Provider connections a Run names, as this person has them now, for one computer: another person's, where each was
 * turned on by itself, or one of their own that is only made for the Run, where "All machines" counts.
 */
export function readRunProvidersV1(connectionIds: Iterable<ProviderConnectionId>, input: Readonly<{
  snapshot: ProviderConnectionsCatalogSnapshotV1;
  definitions: readonly AccountProviderDeclarationV1[];
  computer: Readonly<{ kind: 'new-own'; checkPlacement?: NewOwnRunProviderPlacementCheckV1 }> | Readonly<{ kind: 'machine'; machineId: string }>;
}>): RunProviders {
  const { snapshot, definitions, computer } = input;
  if (snapshot.status !== 'ready') {
    // Unread is not gone: a saved start must not be replaced by one without the connection.
    const { code } = createProviderCatalogAdmissionError(snapshot);
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
  }
  const { catalog } = snapshot;
  const providers: RunProviders = [...connectionIds].map(connectionId => {
    const name = catalog.connections.find(({ id }) => id === connectionId)?.displayName
      ?? catalog.connectionTombstones.find(({ id }) => id === connectionId)?.lastDisplayName;
    const refused = (refusal: Extract<RunProviders[number]['content'], { refusal: unknown }>['refusal']) =>
      ({ connectionId, content: { refusal, ...(name ? { label: name } : {}) } });
    if (computer.kind === 'machine') {
      const selected = selectProviderConnectionForActionV1({ snapshot, connectionId, machineId: computer.machineId });
      if (!selected.ok) return refused(selected.error.code);
      const { revision, catalog: own } = selected.selectedProviderConnection;
      return own.machineGrants.length > 0 ? { connectionId, content: withoutBillingKeys({ revision, catalog: own }, definitions) } : refused('provider_not_enabled_on_machine');
    }
    const selected = selectProviderConnectionForOwnRunV1({ snapshot, connectionId });
    if (!selected.ok) return refused(selected.error.code);
    return mayNewOwnMachineUseProviderConnectionV1(catalog, connectionId, definitions)
      ? { connectionId, content: withoutBillingKeys(selected.connection, definitions) } : refused('placement_cannot_use_provider');
  });
  const check = computer.kind === 'new-own' ? computer.checkPlacement : undefined;
  if (check) {
    const checked = check.kind === 'arming' ? providers
      : providers.filter(({ content }) => 'refusal' in content && content.refusal === 'placement_cannot_use_provider');
    assertNewOwnRunProviderPlacementV1({ providers: checked }, check.workflows, [],
      connectionId => !catalog.accountGrants.some(grant => grant.connectionId === connectionId));
  }
  return providers;
}

export function withoutBillingKeys<Content extends RunProviderConnectionV1>(content: Content, definitions: readonly AccountProviderDeclarationV1[]): Content {
  const [connection] = content.catalog.connections;
  const billing = new Set(listProviderBillingSlotsV1(connection!, definitions));
  const slots = content.catalog.secretBindingsByConnectionId[connection!.id];
  if (!slots || billing.size === 0) return content;
  const kept = (keys: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(keys).filter(([slotId]) => !billing.has(slotId)));
  return { ...content, catalog: { ...content.catalog, secretBindingsByConnectionId: { [connection!.id]: {
    ...(slots.account ? { account: kept(slots.account) } : {}),
    ...(slots.byMachineId ? { byMachineId: Object.fromEntries(Object.entries(slots.byMachineId).map(([id, keys]) => [id, kept(keys)])) } : {}),
  } } } };
}

/** The saved keys these connections name on that computer, each once. */
export function listRunProviderKeyRefsV1(providers: RunProviders, computer: Parameters<typeof addressRunProviderConnectionV1>[1]): string[] {
  return [...new Set(providers.flatMap(({ content }) => {
    const selected = 'refusal' in content ? null : addressRunProviderConnectionV1(content, computer);
    return selected ? listSelectedProviderCredentialRefsV1(selected) : [];
  }))];
}

/** Those keys as the person's own device reads them. One that can't be read or sent there stops only the step that needs it. */
export async function lendRunProviderKeysV1(refs: readonly string[],
  readValues: (refs: readonly string[]) => Promise<ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>>): Promise<RunProviderKeyV1[]> {
  if (refs.length === 0) return [];
  const values = await readValues(refs);
  return refs.map(ref => {
    const read = values.get(ref);
    return { ref, content: read?.sendable ? { value: read.value } : { refusal: 'provider_secret_unavailable' } };
  });
}

export function assertRunProviderPlacementV1(signIns: Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'> | undefined): void {
  const refused = signIns?.providers?.find(({ content }) => 'refusal' in content);
  const missingKey = signIns?.providerKeys?.some(({ content }) => 'refusal' in content);
  if (!refused && !missingKey) return;
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: 'placement_cannot_use_provider',
    error: 'Choose a provider connection shared with this computer or use your own computer with Full access.',
    ...(refused ? { details: { connectionId: refused.connectionId } } : {}),
    effectAttempted: false,
  });
}

/** An unattended new computer can use only connections already admitted by the owner's Account switch. */
export function assertNewOwnRunProviderPlacementV1(signIns: Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'> | undefined,
  definitions: Iterable<Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'>> = [], missingKeys: readonly string[] = [],
  lacksAccountGrant?: (connectionId: ProviderConnectionId) => boolean): void {
  const absentKeys = [...missingKeys, ...(signIns?.providerKeys ?? []).flatMap(({ ref, content }) => 'refusal' in content ? [ref] : [])];
  const providers = signIns?.providers;
  const refused = listRefusedRunProvidersV1(providers, absentKeys);
  const selected = providers?.find(({ connectionId }) => refused.has(connectionId));
  if (!selected) return;

  const { connectionId, content } = selected;
  const reason = 'refusal' in content ? content.refusal : 'provider_secret_unavailable';
  const label = 'refusal' in content ? content.label : content.catalog.connections.find(connection => connection.id === connectionId)?.displayName;
  const blockId = readRunProviderRefusalV1([selected], definitions, absentKeys)?.blockId;
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: reason,
    error: reason === 'placement_cannot_use_provider' && lacksAccountGrant?.(connectionId)
      ? `Turn on All machines for ${label ?? connectionId} before starting a Workflow on a new computer.`
      : reason,
    details: { connectionId, ...(label ? { label } : {}), ...(blockId ? { blockId } : {}) },
    effectAttempted: false,
  });
}

/** Which version of each connection the person has now: everything that decides where it goes and what it uses. `null`: they have none. */
export function readRunProviderVersionsV1(connectionIds: Iterable<ProviderConnectionId>, snapshot: ProviderConnectionsCatalogSnapshotV1):
  NonNullable<ArmedWorkflowVersionsV1['providerConnections']> | undefined {
  if (snapshot.status !== 'ready') return undefined;
  const { catalog } = snapshot;
  return [...connectionIds].sort().map(connectionId => {
    const connection = catalog.connections.find(({ id }) => id === connectionId);
    const mine = (grant: Readonly<{ connectionId: string }>) => grant.connectionId === connectionId;
    return { connectionId, version: connection ? computeSha256HexDigest(createCanonicalJsonSigningInput({ connection,
      accountGrants: catalog.accountGrants.filter(mine), machineGrants: catalog.machineGrants.filter(mine),
      keys: catalog.secretBindingsByConnectionId[connectionId] ?? null })) : null };
  });
}

/** The connections that can't go to that computer: refused themselves, or with a saved key it can't get at all. */
export function listRefusedRunProvidersV1(providers: RunProviders | undefined, missingKeys: readonly string[]): ReadonlySet<string> {
  return new Set(providers?.flatMap(({ connectionId, content }) => 'refusal' in content
    || Object.values(content.catalog.secretBindingsByConnectionId[connectionId]?.account ?? {}).some(ref => missingKeys.includes(ref)) ? [connectionId] : []));
}

/** The first step whose Provider connection can't go to the computer that would run it, so the person hears it while saving. */
export function readRunProviderRefusalV1(providers: RunProviders | undefined, definitions: Iterable<Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'>>,
  missingKeys: readonly string[] = []):
  Readonly<{ code: 'placement_cannot_use_provider'; blockId?: string }> | undefined {
  const refused = listRefusedRunProvidersV1(providers, missingKeys);
  if (refused.size === 0) return undefined;
  for (const definition of definitions) for (const leaf of collectWorkflowLeavesV1(definition)) {
    if (leaf.kind !== 'step') continue;
    const { modelSelection } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: leaf.execution, purpose: 'authoring' }).selection;
    const connectionId = modelSelection && readSessionModelSelectionProviderConnectionId(modelSelection);
    if (connectionId && refused.has(connectionId)) return { code: 'placement_cannot_use_provider', blockId: leaf.id };
  }
  return { code: 'placement_cannot_use_provider' };
}
