import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { enrichWorkspaceRefV1, projectWorkspaceRefV1, resolveSessionProjectKeyV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { readProjectAccountRows, readProjectAccountRowsObservation, type ProjectAccountRowsObservation, type ProjectAccountRowsReadInput, type ProjectAccountRowsSelection } from './projectAccountRows';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { inspectWorkspaceLocationOutcome } from '@/scm/workspace/workspaceLocationInspection';
import { classifyHomeReadPreparationError } from '@/agent/prompts/library/homeReadPreparationError';

export type SessionProjectPromptStackInput = Readonly<{
  credentials: StoredCredentials; metadata: unknown; signal?: AbortSignal; machineId: string; directory?: string; serverId?: string;
  operationContext?: SavedSecretOperationContextV1;
  /** Home's accepted Session association. Undefined still needs classification. */
  admittedProjectKey?: string | null;
}>;
export type SessionProjectKeyResolution = Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'resolved'; projectKey: string; workspaceRef: WorkspaceRefV1 }>
  | Readonly<{ kind: 'pending'; reason: 'project_association_unavailable' }>;
export type SessionProjectAccountRowsReader = (input: ProjectAccountRowsReadInput & Readonly<{ selection: ProjectAccountRowsSelection }>)
  => ReturnType<typeof readProjectAccountRows>;

/** Every selected Session read keeps the same captured Account custody. */
export async function readSessionProjectAccountRows(input: SessionProjectPromptStackInput,
  selection: ProjectAccountRowsSelection,
  readRows: SessionProjectAccountRowsReader = readProjectAccountRows): Promise<Awaited<ReturnType<typeof readProjectAccountRows>>> {
  input.signal?.throwIfAborted();
  const serverId = input.serverId ?? input.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const accountId = input.operationContext ? readAccountIdFromToken(input.credentials.token) : null;
  if (input.operationContext && (!accountId || input.operationContext.credentials.token !== input.credentials.token)) {
    throw Object.assign(new Error('project_requester_authority_unavailable'), { code: 'project_requester_authority_unavailable' });
  }
  return await readRows({ credentials: input.credentials, serverId, signal: input.signal, selection,
    ...(input.operationContext && accountId ? { sessionCustody: { serverId, accountId,
      serverHttpBaseUrl: input.operationContext.serverHttpBaseUrl, isCurrent: input.operationContext.isCurrent } } : {}) });
}

/** Account association selects an exact checkout; filesystem containment does not select a Project. */
export async function resolveSessionProjectKey(input: SessionProjectPromptStackInput,
  readRows: SessionProjectAccountRowsReader = readProjectAccountRows): Promise<SessionProjectKeyResolution> {
  input.signal?.throwIfAborted();
  if (input.admittedProjectKey === null) return { kind: 'none' };
  const pending = { kind: 'pending', reason: 'project_association_unavailable' } as const;
  const serverId = input.serverId ?? input.credentials.requesterSessionCredentialScope?.serverId ?? configuration.activeServerId;
  const metadata = input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
    ? { ...input.metadata, machineId: input.machineId, ...(input.directory !== undefined ? { path: input.directory } : {}) }
    : null;
  const directory: unknown = metadata && Reflect.get(metadata, 'path');
  if ((typeof directory !== 'string' || !directory.trim())
    && resolveSessionProjectKeyV1(metadata, serverId, []).kind === 'none') return { kind: 'none' };
  const homeId = await resolveServerProfileHomeIdentityId(serverId) ?? serverId;
  const admittedProjectKey = input.admittedProjectKey;
  const workspaceId = metadata && Reflect.get(metadata, 'workspaceId');
  const checkoutSelection = admittedProjectKey && typeof workspaceId === 'string' && workspaceId.trim()
    ? { key: { kind: 'workspace-ref', serverId: homeId, id: workspaceId } } as const
    : null;
  let snapshot: Awaited<ReturnType<typeof readProjectAccountRows>>;
  try {
    snapshot = await readSessionProjectAccountRows(input,
      checkoutSelection ?? { kinds: ['workspace-ref'], serverId: homeId }, readRows);
  }
  catch (error) {
    input.signal?.throwIfAborted();
    // A failed Home read says nothing about the association. Keep the shared
    // preparation disposition so startup respawn and pre-turn custody can recover.
    const preparationError = classifyHomeReadPreparationError(error);
    if (preparationError !== error) throw preparationError;
    return pending;
  }
  input.signal?.throwIfAborted();
  if (checkoutSelection) {
    const ref = snapshot.workspaceRefs.find(candidate => candidate.id === checkoutSelection.key.id
      && candidate.serverId === homeId && projectWorkspaceRefV1(candidate).projectKey === admittedProjectKey);
    if (ref && admittedProjectKey) return { kind: 'resolved', projectKey: admittedProjectKey, workspaceRef: ref };
    return pending;
  }
  const resolved = resolveSessionProjectKeyV1(metadata, homeId, snapshot.workspaceRefs);
  if (resolved.kind === 'none') return resolved;
  // Home stamps the checkout together with its key, and a start in another folder drops that stamp. A key without
  // one still names the folder the Session left, so the folder it starts in decides.
  if (resolved.kind !== 'resolved' || !resolved.ref) return pending;
  const project = resolved.projectKey;
  return { kind: 'resolved', projectKey: project.projectKey, workspaceRef: resolved.ref };
}

export type SessionBirthProjectPlacement =
  | Readonly<{ projectKey: null }>
  | Readonly<{ projectKey: string; workspaceId: string; projectSourceId?: string }>;

/** Plugin admission and birth consume the same exact checkout observation per launch path. */
export function createSessionBirthProjectLookup(input: Pick<SessionProjectPromptStackInput,
  'credentials' | 'operationContext' | 'serverId' | 'signal' | 'machineId'>) {
  let retained: Readonly<{ directory: string; read: Promise<Readonly<{
    association: SessionProjectKeyResolution;
    observation?: ProjectAccountRowsObservation;
    homeId?: string;
  }>> }> | undefined;
  const read = (directory: string) => {
    if (retained?.directory === directory) return retained.read;
    const pending = (async () => {
      let observation: ProjectAccountRowsObservation | undefined;
      let homeId: string | undefined;
      const association = await resolveSessionProjectKey({ ...input, directory, metadata: { path: directory } }, async rowsInput => {
        const { selection } = rowsInput;
        homeId = 'kinds' in selection ? selection.serverId : undefined;
        observation = await readProjectAccountRowsObservation(rowsInput);
        return observation.snapshot;
      });
      return { association, observation, homeId };
    })();
    retained = { directory, read: pending };
    return pending;
  };
  return {
    async readAssociation(directory: string) {
      const result = await read(directory);
      if (result.observation && !await result.observation.isCurrent()) {
        if (retained?.directory === directory) retained = undefined;
        return { kind: 'pending', reason: 'project_association_unavailable' } as const;
      }
      return result.association;
    },
    /** The checkouts the association was decided from; no second read. */
    async readWorkspaceRefs(directory: string) {
      return (await read(directory)).observation?.snapshot.workspaceRefs;
    },
    async readPlacement(directory: string, inspect = inspectWorkspaceLocationOutcome): Promise<SessionBirthProjectPlacement | undefined> {
      const { operationContext, credentials, signal, machineId } = input;
      const scope = credentials.requesterSessionCredentialScope;
      const observed = retained?.directory === directory ? retained.read : undefined;
      if (!observed || !operationContext || !scope || operationContext.credentials.token !== credentials.token
        || normalizeServerHttpBaseUrl(operationContext.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(scope.serverHttpBaseUrl)
        || input.serverId && !await isServerProfileHomeIdentity(scope.serverId, input.serverId)
        || !await operationContext.isCurrent(signal)) return undefined;
      const { association, observation, homeId } = await observed;
      if (!observation || association.kind === 'pending') return undefined;
      // Without any checkout the folder's repository cannot name a Project.
      if (association.kind === 'none' && observation.snapshot.workspaceRefs.length === 0) {
        return await observation.isCurrent() ? { projectKey: null } : undefined;
      }
      const scm = await inspect({ candidatePath: directory, includeRepositoryIdentity: true, signal });
      if (scm.kind === 'undetermined' || !await observation.isCurrent()) return undefined;
      if (scm.kind === 'not_a_repository') return association.kind === 'none'
        ? { projectKey: null } : { projectKey: association.projectKey, workspaceId: association.workspaceRef.id,
          projectSourceId: association.workspaceRef.source?.sourceId };
      if (scm.kind !== 'inspected' || !homeId) return undefined;
      const workspaceRefs = observation.snapshot.workspaceRefs;
      const { inspection, repositoryIdentity } = scm.location;
      const resolved = resolveWorkspaceRefV1(workspaceRefs, { serverId: homeId, machineId, rootPath: inspection.rootPath });
      if (resolved.kind === 'missing' && association.kind === 'none') return { projectKey: null };
      if (resolved.kind !== 'resolved' || (association.kind === 'resolved' && association.workspaceRef !== resolved.ref)) return undefined;
      const { projectKey } = projectWorkspaceRefV1(resolved.ref);
      // Registration owns any enrichment that would change the accepted Project.
      if (enrichWorkspaceRefV1(resolved.ref, { repositoryIdentity }, workspaceRefs).projectKey !== projectKey) return undefined;
      return { projectKey, workspaceId: resolved.ref.id, projectSourceId: resolved.ref.source?.sourceId };
    },
  };
}
