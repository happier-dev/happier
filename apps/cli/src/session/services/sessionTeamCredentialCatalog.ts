import type { ActionExecutorDeps, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourcePageV1Schema,
  type TeamCredentialResourceDiscoverInputV1, type TeamCredentialResourceDiscoveryPageV1,
  type TeamCredentialResourcePageV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { mergeTeamCredentialCatalogResourcesV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { createTeamCredentialLaunchFailureCause, projectTeamCredentialLaunchFailure, readTeamCredentialLaunchFailureCode,
  SessionTeamCredentialLaunchUnavailableError, type TeamCredentialLaunchFailurePhase } from './sessionTeamCredentialLaunchError';

const TEAM_CREDENTIAL_RESOURCE_PAGE_STORED_SCHEMA = createStoredReadSchema(TeamCredentialResourcePageV1Schema);

async function readCatalogPage(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  request: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0];
  phase: TeamCredentialLaunchFailurePhase;
  onUnsupported?: () => Promise<unknown>;
  resourceId?: string;
  signal?: AbortSignal;
}>): Promise<unknown> {
  let raw: unknown;
  try {
    raw = await input.homeDomainAction(input.request);
  } catch (error) {
    throw projectTeamCredentialLaunchFailure(error, input.phase, 'provider_catalog_unavailable');
  } finally {
    input.signal?.throwIfAborted();
  }
  if (raw && typeof raw === 'object' && (('ok' in raw && raw.ok === false) || 'error' in raw)) {
    const homeCode = parseActionExecuteFailure(raw)?.errorCode
      ?? (await import('@happier-dev/protocol/actions/homeDomainActionFamily')).readHomeDomainActionErrorV1(raw)?.code;
    if ((homeCode === 'invalid_resource_input' || homeCode === 'unsupported_action') && input.onUnsupported) return input.onUnsupported();
    if (homeCode === 'model_not_allowed') {
      throw new SessionTeamCredentialBindingRejectedError(homeCode);
    }
    // A caller-supplied selection cannot distinguish a missing Team from a
    // lost grant. Both refuse acquisition with the same closed reason.
    if (input.resourceId && homeCode === 'not_found_or_not_visible') {
      throw new SessionTeamCredentialBindingRejectedError('access_removed');
    }
    const code = readTeamCredentialLaunchFailureCode(raw) ?? 'provider_catalog_unavailable';
    const cause = createTeamCredentialLaunchFailureCause(code, input.phase);
    throw new SessionTeamCredentialLaunchUnavailableError(code, input.phase, homeCode ? {
      failureCause: { ...cause, actionCause: { ...cause.actionCause, errorCode: homeCode } },
    } : undefined);
  }
  return raw;
}

/** Authenticated custodian selection shares the recipient catalog transport;
 * the Home, not a daemon-wide Team census, selects the affected sources. */
export async function readCustodianTeamCredentialDirectResources(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  signal?: AbortSignal;
}>): Promise<NonNullable<TeamCredentialResourcePageV1['directSources']>> {
  const resources: NonNullable<TeamCredentialResourcePageV1['directSources']> = [];
  let useSourcesProjection = true;
  let includeAccountShares = true;
  let cursor: string | null = null;
  do {
    input.signal?.throwIfAborted();
    const read = (lean: boolean): Promise<unknown> => readCatalogPage({
      ...input, phase: 'resource_catalog', request: {
        actionId: 'teams.credentials.list', input: { scope: 'custodian', filter: 'direct',
          ...(lean ? { projection: 'sources' } : {}), ...(includeAccountShares ? { includeAccountShares: true } : {}),
          ...(cursor ? { cursor } : {}) },
        context: { surface: 'cli' }, ...(input.signal ? { signal: input.signal } : {}),
      },
      ...(!cursor && (includeAccountShares || lean) ? { onUnsupported: () => {
        if (includeAccountShares) {
          includeAccountShares = false;
          return read(lean);
        }
        useSourcesProjection = false;
        return read(false);
      } } : {}),
    });
    const parsed = TEAM_CREDENTIAL_RESOURCE_PAGE_STORED_SCHEMA.safeParse(await read(useSourcesProjection));
    if (!parsed.success) throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'resource_catalog');
    useSourcesProjection = useSourcesProjection && parsed.data.directSources !== undefined;
    resources.push(...(parsed.data.directSources ?? parsed.data.resources.flatMap(({ id, teamId, source }) =>
      source ? [{ id, teamId, source }] : [])));
    cursor = parsed.data.nextCursor;
  } while (cursor);
  return resources;
}

/** One paginated recipient transport shared by explicit launch and Account defaults. */
export async function readSpawnConnectedServicesTeamResources(params: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  serverId?: string;
  teamIds: readonly string[];
  resourceId?: string;
  executionMachineId?: string;
  sessionId?: string;
  application?: TeamCredentialProviderApplicationQueryV1;
  brokerModelId?: string;
  signal?: AbortSignal;
}>): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  if (params.teamIds.length === 0) return [];
  if (params.teamIds.length !== 1) {
    return readDiscoveredSessionTeamCredentialResources({
      homeDomainAction: params.homeDomainAction,
      teamIds: params.teamIds,
      includeAccountShares: false,
      applications: params.application ? [params.application] : [],
      ...(params.resourceId ? { resourceIds: [params.resourceId] } : {}),
      ...(params.executionMachineId ? { executionMachineId: params.executionMachineId } : {}),
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.brokerModelId && params.resourceId ? {
        brokerModel: { resourceId: params.resourceId, modelId: params.brokerModelId },
      } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    }, params.teamIds, params.resourceId ? [params.resourceId] : undefined);
  }

  const teamId = params.teamIds[0]!;
  const resources: TeamCredentialResourceCatalogEntryV1[] = [];
  let cursor: string | null = null;
  let brokerModelId = params.brokerModelId;
  do {
    params.signal?.throwIfAborted();
    const read = (): Promise<unknown> => readCatalogPage({ ...params, phase: 'resource_catalog', request: {
      actionId: 'teams.credentials.entitled.list', input: { teamId, ...(cursor ? { cursor } : {}),
        ...(params.resourceId ? { resourceId: params.resourceId } : {}),
        ...(params.executionMachineId ? { executionMachineId: params.executionMachineId } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.application ? { application: params.application } : {}),
        ...(brokerModelId ? { brokerModelId } : {}) },
      context: { surface: 'cli', ...(params.serverId ? { serverId: params.serverId } : {}) },
      ...(params.signal ? { signal: params.signal } : {}),
    }, ...(brokerModelId && !cursor ? { onUnsupported: () => {
      brokerModelId = undefined;
      return read();
    } } : {}) });
    const parsed = TeamCredentialResourceEntitledPageV1Schema.safeParse(await read());
    if (!parsed.success) throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'resource_catalog');
    resources.push(...parsed.data.resources);
    cursor = parsed.data.nextCursor ?? null;
  } while (cursor);
  return resources;
}

export async function readSessionMemberTeamIds(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  signal?: AbortSignal;
}>): Promise<readonly string[]> {
  const teamIds: string[] = [];
  let cursor: string | null = null;
  do {
    input.signal?.throwIfAborted();
    const raw = await readCatalogPage({ ...input, phase: 'teams_catalog', request: {
      actionId: 'teams.list', input: { v: 1, scope: 'member', archived: 'active', ...(cursor ? { cursor } : {}) },
      context: { surface: 'cli' }, ...(input.signal ? { signal: input.signal } : {}),
    } });
    const parsed = TeamsPageV1Schema.safeParse(raw);
    if (!parsed.success) throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'teams_catalog');
    teamIds.push(...parsed.data.items.map(team => team.id));
    cursor = parsed.data.nextCursor;
  } while (cursor);
  return teamIds;
}

export function isDirectCredentialResourceWithdrawn(resource: TeamCredentialResourceCatalogEntryV1 | undefined): boolean {
  // A successful absence or a visible offer with Direct delivery removed is
  // conclusive. An unavailable source alone says nothing about the grant.
  if (!resource) return true;
  if (resource.allowedRoutes) return !resource.allowedRoutes.includes('direct');
  // A legacy row confirms withdrawal only if it still grants the other route.
  // Rows with both flags unset can also describe an unreadable source.
  return !resource.mayReceiveDirect && resource.mayBroker;
}

type CatalogInput = Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  teamIds?: readonly string[];
  resourceId?: string;
  resourceIds?: readonly string[];
  requireAccountShares?: boolean;
  onDiscoveryFailures?: (failures: readonly TeamCredentialResourceDiscoveryPageV1['failures'][number][]) => void;
  applications: readonly TeamCredentialProviderApplicationQueryV1[];
  executionMachineId?: string;
  signal?: AbortSignal;
  includeAccountShares?: boolean;
}> & Pick<TeamCredentialResourceDiscoverInputV1, 'brokerModel' | 'sessionId' | 'includeOwnBrokeredTeamShares'>;

async function readDiscoveredSessionTeamCredentialResources(
  input: CatalogInput, teamIds: readonly string[], resourceIds?: readonly string[],
): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  const pages: TeamCredentialResourceCatalogEntryV1[][] = [];
  const selectedIds = resourceIds ? new Set(resourceIds) : null;
  let includeAccountShares = input.includeAccountShares ?? (!resourceIds || teamIds.length === 0);
  let includeOwnBrokeredTeamShares = input.includeOwnBrokeredTeamShares;
  let cursor: string | null = null;
  do {
    input.signal?.throwIfAborted();
    const read = (): Promise<unknown> => readCatalogPage({ ...input, phase: 'resource_catalog', request: {
      actionId: 'teams.credentials.entitled.list', input: {
        teamIds, ...(resourceIds ? { resourceIds } : {}), ...(includeAccountShares ? { includeAccountShares: true } : {}),
        ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares } : {}),
        ...(input.applications.length === 1 ? { application: input.applications[0] }
          : input.applications.length > 1 ? { applications: input.applications } : {}),
        ...(input.brokerModel && input.applications.length ? { brokerModel: input.brokerModel } : {}),
        ...(input.executionMachineId ? { executionMachineId: input.executionMachineId } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(cursor ? { cursor } : {}),
      },
      context: { surface: 'cli' }, ...(input.signal ? { signal: input.signal } : {}),
    }, ...(!cursor && (includeOwnBrokeredTeamShares || includeAccountShares && !input.requireAccountShares) ? { onUnsupported: async () => {
      if (includeOwnBrokeredTeamShares) {
        includeOwnBrokeredTeamShares = undefined;
        return await read();
      }
      // Preserve the exact batch and its typed refusals on a Home predating this opt-in.
      includeAccountShares = false;
      return await read();
    } } : {}) });
    const raw = await read();
    const parsed = TeamCredentialResourceDiscoveryPageV1Schema.safeParse(raw);
    if (!parsed.success || (input.applications.length > 1
      && (parsed.data.applicationPages?.length !== input.applications.length
        || parsed.data.applicationPages.some(page => page.nextCursor !== parsed.data.nextCursor)))) {
      throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'resource_catalog');
    }
    const refusal = parsed.data.failures.find(failure => failure.error === 'model_not_allowed') ?? parsed.data.failures[0];
    if (input.onDiscoveryFailures) {
      input.onDiscoveryFailures(parsed.data.failures);
    } else if (refusal) {
      if (refusal.error === 'model_not_allowed') throw new SessionTeamCredentialBindingRejectedError(refusal.error);
      if (refusal.error === 'not_found_or_not_visible') throw new SessionTeamCredentialBindingRejectedError('access_removed');
      const phase = 'resource_catalog';
      const code = readTeamCredentialLaunchFailureCode(refusal.error) ?? 'provider_catalog_unavailable';
      const cause = createTeamCredentialLaunchFailureCause(code, phase);
      throw new SessionTeamCredentialLaunchUnavailableError(code, phase, {
        failureCause: { ...cause, actionCause: { ...cause.actionCause, errorCode: refusal.error } },
      });
    }
    for (const [index, page] of (parsed.data.applicationPages ?? [parsed.data]).entries()) {
      (pages[index] ??= []).push(...(selectedIds ? page.resources.filter(row => selectedIds.has(row.id)) : page.resources));
    }
    cursor = parsed.data.nextCursor;
  } while (cursor);
  return [...mergeTeamCredentialCatalogResourcesV1(pages, null, { requireProviderModels: input.applications.length > 0 }).values()];
}

/** Observe only the exact Direct share from the recipient’s retained Session binding. */
export async function readDirectCredentialWithdrawal(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  resourceId: string;
  teamId?: string | null;
  executionMachineId: string;
  signal?: AbortSignal;
}>): Promise<boolean> {
  try {
    const rows = await readSessionTeamCredentialResourceCatalog({
      homeDomainAction: input.homeDomainAction,
      resourceIds: [input.resourceId],
      teamIds: input.teamId ? [input.teamId] : [],
      requireAccountShares: !input.teamId,
      applications: [],
      executionMachineId: input.executionMachineId,
      signal: input.signal,
    });
    return isDirectCredentialResourceWithdrawn(rows.find(row => row.id === input.resourceId));
  } catch (error) {
    input.signal?.throwIfAborted();
    return error instanceof SessionTeamCredentialBindingRejectedError && error.reason === 'access_removed';
  }
}

/** One recipient lookup for the requested applications, scoped to a selection when supplied. */
export async function readSessionTeamCredentialResourceCatalog(input: CatalogInput): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  const exactOffer = input.teamIds?.length === 1 && input.applications.length > 0 ? input.resourceId : undefined;
  const exactBatchId = input.applications.length > 1 ? exactOffer : undefined;
  const resourceIds = input.resourceIds?.length ? [...new Set(input.resourceIds)] : exactBatchId ? [exactBatchId] : undefined;
  const teamIds = input.teamIds ?? (resourceIds ? [] : await readSessionMemberTeamIds(input));
  const unspecifiedTeamScope = input.teamIds === undefined && !input.resourceId && !input.resourceIds?.length;
  const exactResourceIds = input.resourceId && teamIds.length !== 1 ? [input.resourceId] : resourceIds;
  const resources = unspecifiedTeamScope
    ? await readDiscoveredSessionTeamCredentialResources({ ...input, includeAccountShares: true }, teamIds, exactResourceIds)
    : exactResourceIds || teamIds.length !== 1
      ? await readDiscoveredSessionTeamCredentialResources({
        ...input, includeAccountShares: teamIds.length === 0,
      }, teamIds, exactResourceIds)
      : await readSessionTeamCredentialApplicationPages({ ...input, teamIds });

  // The merged catalog retains visible offers even when no application exposes a usable model.
  const selectedOffer = (!input.resourceIds?.length ? exactOffer : undefined)
    ?? (input.applications.length ? input.brokerModel?.resourceId : undefined);
  if (selectedOffer && !resources.some(row => row.id === selectedOffer)) {
    throw new SessionTeamCredentialBindingRejectedError('access_removed');
  }
  return resources;
}

async function readSessionTeamCredentialApplicationPages(input: CatalogInput): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  const teamIds = input.teamIds ?? await readSessionMemberTeamIds(input);
  const exactId = input.resourceId;
  const brokerModel = input.brokerModel?.resourceId === exactId ? input.brokerModel : undefined;
  const applications = input.applications.length > 0 ? input.applications : [undefined];
  const readApplication = (application: TeamCredentialProviderApplicationQueryV1 | undefined) =>
    readSpawnConnectedServicesTeamResources({
      homeDomainAction: input.homeDomainAction, teamIds, ...(application ? { application } : {}),
      ...(exactId ? { resourceId: exactId } : {}),
      ...(brokerModel && application ? { brokerModelId: brokerModel.modelId } : {}),
      ...(input.executionMachineId ? { executionMachineId: input.executionMachineId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  // Reads across independent applications can execute concurrently while
  // observing every rejection immediately and admitting pages in declaration order.
  const applicationReads = applications.length > 1
    ? applications.map(application => readApplication(application).then(
      resources => ({ ok: true as const, resources }),
      (error: unknown) => ({ ok: false as const, error }),
    ))
    : null;
  const resourcesById = new Map<string, TeamCredentialResourceCatalogEntryV1>();
  const pages: (readonly TeamCredentialResourceCatalogEntryV1[])[] = [];
  for (const [index, application] of applications.entries()) {
    const result = await applicationReads?.[index];
    if (result?.ok === false) throw result.error;
    const resources = result?.resources ?? await readApplication(application);
    pages.push(resources);
    for (const resource of resources) {
      const prior = resourcesById.get(resource.id);
      if (prior && (prior.teamId !== resource.teamId || prior.resourceRevision !== resource.resourceRevision)) {
        throw new SessionTeamCredentialLaunchUnavailableError('resource_changed', 'catalog_revision');
      }
      resourcesById.set(resource.id, resource);
    }
  }
  return [...mergeTeamCredentialCatalogResourcesV1(pages, null, { requireProviderModels: input.applications.length > 0 }).values()];
}
