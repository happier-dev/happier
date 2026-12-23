import { isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AccountSettings } from '@happier-dev/protocol';
import { ReviewEngineListItemSchema, ReviewEngineScopeSchema, REVIEW_ENGINE_SCOPE_UNSUPPORTED, type ReviewEngineListItem, type ReviewEngineProfileSelection, type ReviewEngineScope } from '@happier-dev/protocol/reviews/reviewEngines';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AGENT_IDS, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import type { MachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { isAgentStartReadinessBlockingV1 } from '@happier-dev/protocol/actions/executor/agents/agentBackendReadiness';

import { readAgentContributionDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { resolveExecutionRunAgentDefaultSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { isNativeAutomaticModelSelectionInputV1, type ProviderBoundModelRef } from '@happier-dev/protocol/providers/selection/v1';
import { resolveModelStructuredOutputSupport, type AgentModelDescriptor } from '@happier-dev/protocol/models/descriptor';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import {
  ExecutionRunProfileSelectionError,
  resolveExecutionRunProfileSelectionForAgent,
  resolveExecutionRunProfileContributionDescriptor,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import { readAgentExecutionRunCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { ExecutionRunManagerStartParams } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type {
  ResolvedAgentContribution,
} from '@/plugins/projection/registry/types';

import { readReviewProfileCostConsent } from '@/agent/executionRuns/profiles/review/costConsent';
import { buildConfiguredAcpBackendInventoryItems } from './buildAgentBackendInventoryItems';

export type ActionReviewEngineInventoryItem = ReviewEngineListItem & Readonly<{
  value: string;
  backendId: string;
}>;

export type { ReviewEngineScope } from '@happier-dev/protocol/reviews/reviewEngines';

type ReviewAgentCatalog = Pick<ReturnType<typeof readAgentCatalogSnapshot>, 'agentDefinitionsById' | 'executionRunProfiles'>;

function normalizeLimit(value: unknown): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.max(1, Math.floor(parsed));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The Agent's declared title is owned by `readAgentContributionDisplayTitle`;
 * only the review-engine subtitle is read locally.
 */
function readReviewEngineDescription(
  agent: ResolvedAgentContribution,
): string | undefined {
  const definitions: readonly unknown[] = [
    agent.richDefinition?.definition,
    agent.definition,
  ];
  for (const definition of definitions) {
    const value = isRecord(definition) ? readTrimmedString(definition.subtitle) : '';
    if (value) return value;
  }
  return undefined;
}

function selectReviewEngineAgents(
  registry: ReviewAgentCatalog,
  scope?: ReviewEngineScope,
  profileCatalog?: ExecutionRunProfileContributionCatalog,
  defaultScope = scope,
) {
  const agents = new Map<string, ReturnType<typeof resolveReviewProfileFacts>>();
  for (const agent of registry.agentDefinitionsById.values()) {
    if (agent.identity && listAgentExecutionTargetsV1(agent.identity).length === 0) continue;
    const definition = agent.richDefinition?.definition;
    if (!readAgentExecutionRunCapabilities(definition)?.open.includes('create')) continue;
    const facts = resolveReviewProfileFacts(agent.id, profileCatalog, undefined, defaultScope);
    if (scope && !facts.reviewScopes.includes(scope)) continue;
    agents.set(agent.id, facts);
  }
  return agents;
}

function resolveReviewProfileFacts(
  agentId: string,
  catalog?: ExecutionRunProfileContributionCatalog,
  selection?: ReviewEngineProfileSelection,
  reviewScope?: ReviewEngineScope,
): Pick<ReviewEngineListItem, 'retentionPolicy' | 'profileId' | 'profileSourceCustody' | 'costConsent'> & {
  reviewScopes: ReviewEngineScope[];
  capabilities: Pick<ReviewEngineListItem['capabilities'], 'sessionTranscript' | 'savedReviewImport'>;
} {
  const selected = catalog ? resolveExecutionRunProfileSelectionForAgent(catalog, { intent: 'review', agentId, reviewScope, ...selection }) : null;
  const profile = selected && catalog ? resolveExecutionRunProfileContributionDescriptor(catalog, selected.profileId) : null;
  const costConsent = readReviewProfileCostConsent(profile);
  const declaredScopes = profile?.metadata?.reviewScopes;
  const reviewScopes = Array.isArray(declaredScopes)
    ? declaredScopes.filter((scope): scope is ReviewEngineScope => ReviewEngineScopeSchema.safeParse(scope).success)
    : [...ReviewEngineScopeSchema.options];
  return { reviewScopes, retentionPolicy: profile?.defaults.retention ?? 'resumable',
    ...(costConsent ? { costConsent } : {}),
    capabilities: {
      sessionTranscript: profile?.metadata?.reviewInstructionsInput !== 'unsupported',
      ...(profile?.metadata?.savedReviewImport === true ? { savedReviewImport: true } : {}),
    },
    ...(selected ? { profileId: selected.profileId,
      ...(selected.profileSourceCustody ? { profileSourceCustody: selected.profileSourceCustody } : {}) } : {}) };
}

/** Shared selector; contributed behavior comes only from the selected catalog profile. */
export function selectReviewEngineAgentIds(
  registry: ReviewAgentCatalog,
  scope?: ReviewEngineScope,
  profileCatalog?: ExecutionRunProfileContributionCatalog,
): ReadonlySet<string> {
  return new Set(selectReviewEngineAgents(registry, scope, profileCatalog).keys());
}

export async function buildReviewEngineInventoryItems(params: Readonly<{
  limit?: unknown;
  includeDisabled?: boolean;
  includeNarrationCapabilities?: boolean;
  requireNativeStartReadiness?: boolean;
  engineIds?: readonly string[];
  accountSettings?: AccountSettings | null;
  acpCatalogSnapshot?: AcpCatalogSnapshotV1;
  scope?: ReviewEngineScope;
  registrySnapshot?: ReviewAgentCatalog;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  cwd?: string;
  signal?: AbortSignal;
  readNativeOfferedModel?: ExecutionRunManagerStartParams['readNativeOfferedModel'];
  readProviderOfferedModel?: (ref: ProviderBoundModelRef) => Promise<Readonly<{
    model: AgentModelDescriptor;
    endpointProtocol: string;
  }> | undefined>;
  /** One batched observation from the existing Machine inventory readiness owner. */
  readReadiness?: (targetKeys: readonly string[]) => Promise<readonly (MachineAgentExecutionStateV1 | undefined)[] | null>;
}>, defaultScope = params.scope): Promise<readonly ActionReviewEngineInventoryItem[]> {
  const accountSettings = params.accountSettings ?? null;
  const includeDisabled = params.includeDisabled === true;
  const limit = normalizeLimit(params.limit);
  const registry = params.registrySnapshot ?? readAgentCatalogSnapshot();
  const reviewAgents = selectReviewEngineAgents(registry, includeDisabled ? undefined : params.scope, params.profileCatalog, defaultScope);
  // Match the shared Agent catalog's display/default order; installed Agents retain their registry order.
  const orderedReviewAgentIds = [
    ...AGENT_IDS.filter((agentId) => reviewAgents.has(agentId)),
    ...[...reviewAgents.keys()].filter((agentId) => !isBundledAgentId(agentId)),
  ];
  const agentItems = orderedReviewAgentIds
    .flatMap((agentId) => {
      const agent = registry.agentDefinitionsById.get(agentId);
      if (!agent) return [];
      const description = readReviewEngineDescription(agent);
      const { capabilities, ...profileFacts } = reviewAgents.get(agent.id)!;
      return [{
        engineId: agent.id,
        value: buildBackendTargetKeyV2(agent.identity
          ? { kind: 'agent', identity: agent.identity }
          : { kind: 'backend', backendId: agent.id }),
        label: readAgentContributionDisplayTitle(agent, agent.id) ?? agent.id,
        ...(description ? { description } : {}),
        enabled: !isBackendTargetDisabledByAccountSettings(accountSettings, { kind: 'backend', backendId: agent.id }),
        backendId: agent.id,
        ...(agent.richDefinition?.definition.runnerAgents ? { runnerAgents: agent.richDefinition.definition.runnerAgents } : {}),
        ...(agent.richDefinition?.definition.runnerSelection ? { runnerSelection: agent.richDefinition.definition.runnerSelection } : {}),
        ...profileFacts,
        capabilities: { ...capabilities, structuredNarration: false },
      }];
    });
  const configuredItems = (await buildConfiguredAcpBackendInventoryItems(accountSettings, params.acpCatalogSnapshot, registry))
    .filter((item): item is typeof item & { backendId: string } => typeof item.backendId === 'string')
    .map((item): ActionReviewEngineInventoryItem => ({
      engineId: item.targetKey,
      value: item.targetKey,
      label: item.label,
      enabled: item.enabled,
      backendId: item.backendId,
      capabilities: { structuredNarration: false, sessionTranscript: true },
      retentionPolicy: 'resumable',
      reviewScopes: [...ReviewEngineScopeSchema.options],
      ...(item.description ? { description: item.description } : {}),
    }));
  const allowedEngineIds = params.engineIds ? new Set(params.engineIds) : null;
  const roster = [...agentItems, ...configuredItems]
    .filter(item => !allowedEngineIds || allowedEngineIds.has(item.engineId) || allowedEngineIds.has(item.value));
  const readiness = params.requireNativeStartReadiness !== false && roster.length > 0
    ? await params.readReadiness?.(roster.map(item => item.value)) : undefined;
  // A null reply records an unavailable observation. An omitted read leaves
  // launch readiness outside this request, for example when listing decoders.
  const readinessUnreadable = readiness === null;
  const visible = roster
    .map((item, index) => ({ item, state: readinessUnreadable ? 'unknown' as const : readiness?.[index] }))
    .filter(({ item }) => includeDisabled || item.enabled);
  const items = limit ? visible.slice(0, limit) : visible;
  let offeredModelReaderPromise: Promise<typeof import('@/agent/runtime/bridges/executionRun/structuredOutputAdmission')> | undefined;
  const readStructuredOutputAdmission = () => offeredModelReaderPromise ??= import('@/agent/runtime/bridges/executionRun/structuredOutputAdmission');
  return await Promise.all(items.map(async ({ item, state }): Promise<ActionReviewEngineInventoryItem> => {
    const backendTarget = item.engineId === item.backendId ? { kind: 'backend' as const, backendId: item.backendId } : item.value;
    const selection = resolveExecutionRunAgentDefaultSelection({ backendTarget, accountSettings });
    const launchModelId = selection && !isNativeAutomaticModelSelectionInputV1(selection) ? selection.modelId : undefined;
    const unavailableCode = params.scope && !item.reviewScopes?.includes(params.scope) ? REVIEW_ENGINE_SCOPE_UNSUPPORTED
      : !item.enabled ? 'account_disabled' : readinessUnreadable || isAgentStartReadinessBlockingV1(state) ? state : undefined;
    let model: Awaited<ReturnType<typeof import('@/agent/runtime/bridges/executionRun/structuredOutputAdmission').readExecutionRunOfferedModel>> | AgentModelDescriptor;
    let endpointProtocol: string | null = null;
    if (!unavailableCode && params.includeNarrationCapabilities !== false) {
      try {
        if (selection?.providerConnectionId) {
          const offer = await params.readProviderOfferedModel?.(selection);
          model = offer?.model;
          endpointProtocol = offer?.endpointProtocol ?? null;
        } else if (params.readNativeOfferedModel) {
          const { readExecutionRunOfferedModel } = await readStructuredOutputAdmission();
          model = await readExecutionRunOfferedModel({
            backendTarget, modelSelection: selection, cwd: params.cwd, accountSettings,
            readNativeOfferedModel: params.readNativeOfferedModel, signal: params.signal,
          });
        }
      } catch {
        // A failed model read still leaves a findings-only reviewer.
        params.signal?.throwIfAborted();
      }
    }
    const structuredNarration = resolveModelStructuredOutputSupport({ model, catalogModel: Boolean(model), endpointProtocol }) === 'supported';
    return { ...ReviewEngineListItemSchema.parse({ ...item, enabled: !unavailableCode, available: !unavailableCode,
      capabilities: { ...item.capabilities, structuredNarration },
      ...(state ? { readiness: state } : {}), ...(unavailableCode ? { unavailableCode } : {}),
      ...(launchModelId ? { launchModelId } : {}) }),
      value: item.value, backendId: item.backendId };
  }));
}

export async function buildReviewEngineInventory(
  params: Parameters<typeof buildReviewEngineInventoryItems>[0] & Readonly<{
    profileSelections?: readonly ReviewEngineProfileSelection[];
  }>,
): Promise<Readonly<{ items: readonly ActionReviewEngineInventoryItem[]; selectionItems?: readonly ActionReviewEngineInventoryItem[] }>> {
  if (!params.profileSelections?.length) return { items: await buildReviewEngineInventoryItems(params) };
  // An authored profile can support a scope that this Agent's default profile does not.
  // Read Machine facts once for the roster, then project each selection's own scope.
  const roster = await buildReviewEngineInventoryItems({ ...params, scope: undefined }, params.scope);
  const forScope = (item: ActionReviewEngineInventoryItem): ActionReviewEngineInventoryItem[] => {
    if (!params.scope || item.reviewScopes?.includes(params.scope)) return [item];
    return params.includeDisabled ? [{ ...item, enabled: false, available: false, unavailableCode: REVIEW_ENGINE_SCOPE_UNSUPPORTED }] : [];
  };
  const items = roster.flatMap(forScope);
  const rosterByEngineId = new Map<string, ActionReviewEngineInventoryItem>();
  for (const row of roster) {
    if (!rosterByEngineId.has(row.engineId)) rosterByEngineId.set(row.engineId, row);
    if (!rosterByEngineId.has(row.value)) rosterByEngineId.set(row.value, row);
  }
  const selectionItems = params.profileSelections.flatMap(selection => {
    const item = rosterByEngineId.get(selection.engineId);
    if (!item) return [];
    const { costConsent: _defaultCostConsent, ...selectionItem } = item;
    try {
      const { capabilities, ...facts } = resolveReviewProfileFacts(item.backendId, params.profileCatalog, selection);
      return forScope({ ...selectionItem, ...facts, capabilities: { ...capabilities, structuredNarration: item.capabilities.structuredNarration } });
    } catch (error) {
      if (!(error instanceof ExecutionRunProfileSelectionError)) throw error;
      return [{
        engineId: item.engineId,
        value: item.value,
        backendId: item.backendId,
        label: item.label,
        enabled: false,
        available: false,
        capabilities: { structuredNarration: false },
        unavailableCode: error.code,
        profileId: selection.profileId,
        ...(selection.profileSourceCustody ? { profileSourceCustody: selection.profileSourceCustody } : {}),
      }];
    }
  });
  return { items, selectionItems };
}
