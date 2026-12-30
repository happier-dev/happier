import { projectActionFailureCauseV1, type ActionFailureCauseV1, type ActionExecuteFailure, type ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '../actions/actionIds.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { DaemonProviderModelProjectionResponseV1Schema } from '../rpc/providers.js';
import { TeamsPageV1Schema } from '../teams/projections.js';
import {
  mergeTeamCredentialCatalogResourcesV1,
  resolveMachineAgentTeamCredentialDemandV1,
} from '../teams/credentials/teamCredentialModelCatalogV1.js';
import {
  TeamCredentialResourceDiscoveryPageV1Schema,
  type TeamCredentialResourceCatalogEntryV1,
} from '../teams/credentials/resourceV1.js';
import type { InputOption } from './inputFields.js';

const AVAILABILITY_DESCRIPTIONS = Object.freeze({
  source_owner_required: 'Needs the credential owner',
  resource_corrupt: 'Credential needs repair',
  policy_denied: 'Not allowed for this agent',
} as const);

const INVALID_HOME_PAGE: ActionExecuteFailure = Object.freeze({
  ok: false, errorCode: 'invalid_response', error: 'invalid_response',
});
const INVALID_MODEL_PROJECTION: ActionExecuteFailure = Object.freeze({
  ok: false, errorCode: 'provider_rpc_response_invalid', error: 'provider_rpc_response_invalid',
});

/**
 * `teams.credential_models.available`: the Team credential models an Agent can
 * run on the Machine that runs it. Same pipeline as the Session authoring
 * picker: the Machine's broker applications for that Agent
 * (`resolveMachineAgentTeamCredentialDemandV1`), the Home's entitled catalog
 * across those applications, the shared merge, then the Machine's own model
 * projection, which alone decides each row's availability.
 */
export async function resolveTeamCredentialModelOptionsV1(params: Readonly<{
  deps: ActionExecutorDeps;
  ctx: ActionExecutorContext;
  actionId: ActionId | null;
  machineId: string | undefined;
  agentTargetKey: string | undefined;
  executeOwnerAction?: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
  readFailure: (result: unknown) => ActionExecuteFailure | null;
}>): Promise<ActionExecuteFailure | Readonly<{ ok: true; result: readonly InputOption[]; teamCatalogFailureCause?: ActionFailureCauseV1 }>> {
  const { deps, ctx, machineId, agentTargetKey } = params;
  if (!agentTargetKey) return { ok: false, errorCode: 'missing_option_dependency', error: 'missing_option_dependency',
    details: { requiredDraftPath: 'backendTargetKeys' } };
  if (!machineId) return { ok: false, errorCode: 'missing_option_dependency', error: 'missing_option_dependency',
    details: { requiredDraftPath: 'machineId' } };
  if (!deps.machinePluginProjectionRead || !deps.homeDomainAction) {
    return { ok: false, errorCode: 'unsupported_action', error: 'teams.credential_models.available' };
  }
  const projection = await deps.machinePluginProjectionRead({ machineId, ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx);
  const demand = resolveMachineAgentTeamCredentialDemandV1(projection, agentTargetKey);
  // Unknown Agent requirements admit no model application: nothing is offered.
  if (demand.requirements === null || demand.applications.length === 0) return { ok: true, result: [] };

  const home = (actionId: 'teams.list' | 'teams.credentials.entitled.list', input: unknown) => {
    ctx.signal?.throwIfAborted();
    return deps.homeDomainAction!({ actionId, input, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  };
  const teamIds: string[] = [];
  let firstFailure: ActionExecuteFailure | null = null;
  let cursor: string | null = null;
  do {
    const result = await home('teams.list', { v: 1, scope: 'member', archived: 'active', ...(cursor ? { cursor } : {}) });
    ctx.signal?.throwIfAborted();
    const page = TeamsPageV1Schema.safeParse(result);
    if (!page.success) {
      const refusal = params.readFailure(result) ?? INVALID_HOME_PAGE;
      if (refusal.errorCode === 'cancelled') return refusal;
      firstFailure ??= refusal;
      break;
    }
    for (const team of page.data.items) teamIds.push(team.id);
    cursor = page.data.nextCursor;
  } while (cursor);

  let includeAccountShares = true;
  const pages = demand.applications.map((): TeamCredentialResourceCatalogEntryV1[] => []);
  type Application = (typeof demand.applications)[number];
  const readSelection = async (
    selection: Readonly<{ application: Application }> | Readonly<{ applications: readonly Application[] }>,
    firstApplicationIndex: number,
  ): Promise<ActionExecuteFailure | 'use_legacy_discovery' | undefined> => {
    if (!includeAccountShares && !teamIds.length) return;
    let pageCursor: string | null = null;
    while (true) {
      const result = await home('teams.credentials.entitled.list', {
        teamIds, ...(includeAccountShares ? { includeAccountShares: true } : {}),
        ...selection, executionMachineId: machineId, ...(pageCursor ? { cursor: pageCursor } : {}),
      });
      ctx.signal?.throwIfAborted();
      const page = TeamCredentialResourceDiscoveryPageV1Schema.safeParse(result);
      if (!page.success) {
        const refusal = params.readFailure(result) ?? INVALID_HOME_PAGE;
        if (refusal.errorCode === 'cancelled') return refusal;
        if (pageCursor === null && includeAccountShares && refusal.errorCode === 'invalid_resource_input') {
          includeAccountShares = false;
          if (!teamIds.length) return;
          continue;
        }
        if ('applications' in selection && pageCursor === null
          && (refusal.errorCode === 'invalid_resource_input' || refusal.errorCode === 'unsupported_action')) {
          return 'use_legacy_discovery';
        }
        firstFailure ??= refusal;
        break;
      }
      const { applicationPages, nextCursor } = page.data;
      if ('applications' in selection) {
        if (applicationPages?.length !== selection.applications.length
          || applicationPages.some(applicationPage => applicationPage.nextCursor !== nextCursor)) {
          firstFailure ??= INVALID_HOME_PAGE;
          break;
        }
        for (const [index, applicationPage] of applicationPages.entries()) {
          pages[index]!.push(...applicationPage.resources);
        }
      } else {
        pages[firstApplicationIndex]!.push(...page.data.resources);
      }
      const failureCode = page.data.failures[0]?.error;
      if (failureCode) firstFailure ??= { ok: false, errorCode: failureCode, error: failureCode };
      pageCursor = nextCursor;
      if (!pageCursor) break;
    }
  };
  const batch = demand.applications.length > 1
    ? await readSelection({ applications: demand.applications }, 0)
    : 'use_legacy_discovery';
  if (batch === 'use_legacy_discovery') {
    for (const [index, application] of demand.applications.entries()) {
      const refusal = await readSelection({ application }, index);
      if (refusal && refusal !== 'use_legacy_discovery') return refusal;
    }
  } else if (batch) {
    return batch;
  }
  const resources = [...mergeTeamCredentialCatalogResourcesV1(pages, demand.connectedServiceKeys,
    { requireProviderModels: true, providerApplications: demand.applications }).values()]
    .filter(resource => resource.providerModels.length > 0);
  if (resources.length === 0) return firstFailure ?? { ok: true, result: [] };

  const projectionInput = { machineId, agentTargetKey, mode: 'picker' as const, teamCredentialResources: resources };
  const described = params.executeOwnerAction
    ? await params.executeOwnerAction('providers.models.projection', projectionInput)
    : deps.providerActionExecute
      ? await deps.providerActionExecute({ actionId: 'providers.models.projection', input: projectionInput } as Parameters<NonNullable<ActionExecutorDeps['providerActionExecute']>>[0], ctx)
      : null;
  ctx.signal?.throwIfAborted();
  if (!described) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:providers.models.projection' };
  const failure = params.readFailure(described);
  if (failure) return failure;
  const response = DaemonProviderModelProjectionResponseV1Schema.safeParse(described.ok ? described.result : null);
  if (!response.success) return INVALID_MODEL_PROJECTION;
  if (response.data.status === 'error') {
    const { code, requestId, failureCause } = response.data.error;
    return { ok: false, errorCode: code, error: code, ...(requestId ? { requestId } : {}),
      ...(failureCause ? { failureCause } : {}) };
  }
  if (response.data.teamCredentialResources === undefined) return INVALID_MODEL_PROJECTION;

  const openedResources = await Promise.all(response.data.teamCredentialResources.map(async resource => ({
    resource,
    displayName: await deps.privateLabelOpen?.({
      binding: { entity: 'team_credential_resource', field: 'displayName', id: resource.id },
      label: resource.displayName, readPolicy: { kind: 'team-resource' },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }, ctx) ?? null,
  })));
  const options = openedResources.flatMap(({ resource, displayName }) => resource.providerModels
    .filter(model => model.selection.agentTargetKey === agentTargetKey)
    .map((model): InputOption => {
      // Spawn admission attaches the Machine's current native delivery witness.
      const { kind: _kind, nativeDelivery: _nativeDelivery, ...ref } = model.selection;
      const description = model.availability === 'available' ? displayName
        : [displayName, AVAILABILITY_DESCRIPTIONS[model.availability]].filter(Boolean).join(' · ');
      return { value: params.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 ? { source: 'team_resource', ...ref } : JSON.stringify(model.selection),
        label: model.descriptor.name,
        ...(description === null ? {} : { description }),
        ...(model.availability === 'available' ? {} : { disabled: true }) };
    }));
  ctx.signal?.throwIfAborted();
  if (firstFailure && !options.some(option => !option.disabled)) return firstFailure;
  return { ok: true, result: options, ...(firstFailure ? { teamCatalogFailureCause: projectActionFailureCauseV1(firstFailure) } : {}) };
}
