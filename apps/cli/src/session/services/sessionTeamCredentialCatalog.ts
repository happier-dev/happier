import type { ActionExecutorDeps, ProviderBrokerApplicationBindingV1, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';
import { TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourcePageV1Schema,
  type TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { mergeTeamCredentialCatalogResourcesV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { projectTeamCredentialLaunchFailure, readTeamCredentialLaunchFailureCode,
  SessionTeamCredentialLaunchUnavailableError, type TeamCredentialLaunchFailurePhase } from './sessionTeamCredentialLaunchError';

async function readCatalogPage(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  request: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0];
  phase: TeamCredentialLaunchFailurePhase;
  resourceId?: string;
  signal?: AbortSignal;
}>): Promise<unknown> {
  let raw: unknown;
  try { raw = await input.homeDomainAction(input.request); }
  catch (error) {
    input.signal?.throwIfAborted();
    throw projectTeamCredentialLaunchFailure(error, input.phase, 'provider_catalog_unavailable');
  }
  if (raw && typeof raw === 'object' && (('ok' in raw && raw.ok === false) || 'error' in raw)) {
    const homeCode = parseActionExecuteFailure(raw)?.errorCode ?? readHomeDomainActionErrorV1(raw)?.code;
    // A caller-supplied selection cannot distinguish a missing Team from a
    // lost grant. Both refuse acquisition with the same closed reason.
    if (input.resourceId && homeCode === 'not_found_or_not_visible') {
      throw new SessionTeamCredentialBindingRejectedError('access_removed');
    }
    throw new SessionTeamCredentialLaunchUnavailableError(
      readTeamCredentialLaunchFailureCode(raw) ?? 'provider_catalog_unavailable', input.phase,
    );
  }
  return raw;
}

/** Authenticated custodian selection shares the recipient catalog transport;
 * the Home, not a daemon-wide Team census, selects the affected sources. */
export async function readCustodianTeamCredentialDirectResources(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  signal?: AbortSignal;
}>): Promise<readonly TeamCredentialResourceSummaryV1[]> {
  const resources: TeamCredentialResourceSummaryV1[] = [];
  let cursor: string | null = null;
  do {
    input.signal?.throwIfAborted();
    const raw = await readCatalogPage({ ...input, phase: 'resource_catalog', request: {
      actionId: 'teams.credentials.list', input: { scope: 'custodian', filter: 'direct', ...(cursor ? { cursor } : {}) },
      context: { surface: 'cli' }, ...(input.signal ? { signal: input.signal } : {}),
    } });
    const parsed = createStoredReadSchema(TeamCredentialResourcePageV1Schema).safeParse(raw);
    if (!parsed.success) throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'resource_catalog');
    resources.push(...parsed.data.resources);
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
  application?: ProviderBrokerApplicationBindingV1;
  signal?: AbortSignal;
}>): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  const resources: TeamCredentialResourceCatalogEntryV1[] = [];
  for (const teamId of params.teamIds) {
    let cursor: string | null = null;
    do {
      params.signal?.throwIfAborted();
      const raw = await readCatalogPage({ ...params, phase: 'resource_catalog', request: {
        actionId: 'teams.credentials.entitled.list', input: { teamId, ...(cursor ? { cursor } : {}),
          ...(params.resourceId ? { resourceId: params.resourceId } : {}),
          ...(params.executionMachineId ? { executionMachineId: params.executionMachineId } : {}),
          ...(params.application ? { application: params.application } : {}) },
        context: { surface: 'cli', ...(params.serverId ? { serverId: params.serverId } : {}) },
        ...(params.signal ? { signal: params.signal } : {}),
      } });
      const parsed = TeamCredentialResourceEntitledPageV1Schema.safeParse(raw);
      if (!parsed.success) throw new SessionTeamCredentialLaunchUnavailableError('provider_rpc_response_invalid', 'resource_catalog');
      resources.push(...parsed.data.resources);
      cursor = parsed.data.nextCursor ?? null;
    } while (cursor);
  }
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

/** Reads each admitted application through the same recipient catalog authority. */
export async function readSessionTeamCredentialResourceCatalog(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  applications: readonly ProviderBrokerApplicationBindingV1[];
  teamIds?: readonly string[];
  resourceId?: string;
  executionMachineId?: string;
  signal?: AbortSignal;
}>): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
  const teamIds = input.teamIds ?? await readSessionMemberTeamIds(input);
  const applications = input.applications.length > 0 ? input.applications : [undefined];
  const readApplication = (application: ProviderBrokerApplicationBindingV1 | undefined) =>
    readSpawnConnectedServicesTeamResources({
      homeDomainAction: input.homeDomainAction, teamIds, ...(application ? { application } : {}),
      ...(input.resourceId ? { resourceId: input.resourceId } : {}),
      ...(input.executionMachineId ? { executionMachineId: input.executionMachineId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  // Reads of one exact offer are independent across applications. Observe every
  // rejection when the reads start, and admit pages in declaration order.
  const exactOfferReads = input.resourceId && teamIds.length === 1 && applications.length > 1
    ? applications.map(application => readApplication(application).then(
      resources => ({ ok: true as const, resources }),
      (error: unknown) => ({ ok: false as const, error }),
    ))
    : null;
  const resourcesById = new Map<string, TeamCredentialResourceCatalogEntryV1>();
  const pages: (readonly TeamCredentialResourceCatalogEntryV1[])[] = [];
  for (const [index, application] of applications.entries()) {
    const result = await exactOfferReads?.[index];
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
  // A Team can be visible while the exact Provider offer has no recipient row.
  // Check the Home's rows before model filtering so a visible, incompatible
  // offer keeps its model-selection failure.
  if (input.resourceId && input.teamIds?.length === 1 && input.applications.length > 0 && !resourcesById.has(input.resourceId)) {
    throw new SessionTeamCredentialBindingRejectedError('access_removed');
  }
  return [...mergeTeamCredentialCatalogResourcesV1(pages, null, { requireProviderModels: input.applications.length > 0 }).values()];
}
