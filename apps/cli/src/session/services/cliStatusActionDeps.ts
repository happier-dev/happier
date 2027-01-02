import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { readProjectAccountRows, ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import type { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { getSessionStatus } from '@/session/services/getSessionStatus';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { fetchAccountProfile } from '@/api/accountProfile';
import { readSessionOperationCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { ConnectedAccountUiProjectionEntryV1Schema, matchesQualifiedConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { TeamCredentialResourceEntitledPageV1Schema, type TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { createCliConnectedAccountCatalogStore } from '@/settings/connectedAccounts/connectedAccountCatalogStore';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { CliProjectAdmission } from '@/session/actions/cliActionDeps/projectAdmission';
import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
import type { createCliMachineInventoryActionDeps } from '@/session/actions/cliActionDeps/machineInventory';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { readProvenLimitedApiToken, readRequesterApiTokenExactSessionMaterial } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_STATUS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

/** Only explains a timeout that already happened: without an answer from the Home, the timeout stands as it is. */
async function readOpenRequestCount(target: Omit<Parameters<typeof resolveSessionTransportContext>[0], 'reason'>): Promise<number | null> {
  try {
    const [{ resolveSessionTransportContext }, { readSessionProjectedPendingRequestCount }] = await Promise.all([
      import('@/session/services/resolveSessionTransportContext'), import('@/session/query/detectSessionTurnInFlight'),
    ]);
    const session = await resolveSessionTransportContext({ ...target, reason: 'session-control' });
    return session.ok ? readSessionProjectedPendingRequestCount(session.rawSession) : null;
  } catch {
    return null;
  }
}

type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionStatusGet' | 'sessionWorkStateGet' | 'sessionWaitIdle'>;
export function createCliSessionStatusActionDeps(
  params: CliActionDepsParams,
  { assertProjectRequesterCurrent, callMachineAction, callResolvedSessionRpc, executionRunActionFailure, homeAccountId, isSameActionHomeId, projectAccountAdmission, projectHomeId, projectRowsAuthority, readServerFeaturesSnapshot, resolveProjectHomeIdentity, resolveServerRequestHeaders, withProjectHome, machinesAgentsList, readHomeDomainAction }: Readonly<{
    assertProjectRequesterCurrent: CliProjectAdmission['assertProjectRequesterCurrent'];
    callMachineAction: CliMachineActionCall;
    callResolvedSessionRpc: (sessionId: string, method: string, request: unknown, signal?: AbortSignal) => Promise<unknown>;
    executionRunActionFailure: (code: string, message?: string, details?: unknown) => Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;
    homeAccountId: string | null;
    isSameActionHomeId: (serverId: string) => boolean;
    projectAccountAdmission: CliProjectAdmission['projectAccountAdmission'];
    projectHomeId: string;
    projectRowsAuthority: CliProjectAdmission['projectRowsAuthority'];
    readServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined>;
    resolveProjectHomeIdentity: CliProjectAdmission['resolveProjectHomeIdentity'];
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    withProjectHome: CliProjectAdmission['withProjectHome'];
    machinesAgentsList: ReturnType<typeof createCliMachineInventoryActionDeps>['machinesAgentsList'];
    readHomeDomainAction: () => ActionExecutorDeps['homeDomainAction'];
  }>,
): FamilyActionDeps {
  // The admitted token can open only the Session for which it proved the key.
  const provenSessionKey = (context: ActionExecutorContext | undefined, sessionId: string) => {
    const exactSessionMaterial = readRequesterApiTokenExactSessionMaterial(context?.externalActionExecutionAuthorization, sessionId);
    return exactSessionMaterial ? { exactSessionMaterial } : {};
  };
  return {

    sessionStatusGet: async ({ sessionId, pendingRequest, includePendingRequestPresentation, live, readiness, includeAcceptedWorkspace, operation, credentialPurpose, credentialTeamSelection, context, signal, serverId }) => {
      const operationSignal = signal ?? context?.signal;
      operationSignal?.throwIfAborted();
      if (!params.credentials) {
        return { ok: false, code: 'not_authenticated' };
      }
      // A Session read is addressed by the captured Home identity, exactly as the widget Session validator
      // decides it; the saved profile's exact binding still proves a Home id this process was not given.
      const sessionHome = async (id?: string | null) => {
        const { isServerProfileHomeIdentity } = await import("@/server/serverProfiles");
        return !id || isSameActionHomeId(id) || await isServerProfileHomeIdentity(projectHomeId, id.trim());
      };
      if (!await sessionHome(serverId) || !await sessionHome(context?.serverId)) return executionRunActionFailure('server_scope_mismatch');
      const limitedToken = readProvenLimitedApiToken(context?.externalActionExecutionAuthorization);
      if (limitedToken?.keylessStatusSessionId) {
        if (limitedToken.keylessStatusSessionId !== sessionId
          || (context?.expectedSessionAddress && context.expectedSessionAddress.sessionId !== sessionId)) {
          return executionRunActionFailure('session_not_found');
        }
        const { getKeylessSessionStatus } = await import("@/session/services/getSessionStatus");
        return withProjectHome(() => getKeylessSessionStatus({
          sessionId, serverUrl: params.serverHttpBaseUrl, signal: operationSignal,
          resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, SESSION_STATUS_GET_ACTION_ID_V1, request),
        }));
      }
      const credentials = params.credentials;
      const effectActionId = context?.externalActionExecutionAuthorization?.binding.actionId ?? SESSION_STATUS_GET_ACTION_ID_V1;
      // Only the existing admitted host authority may use the ordinary Account
      // transport. Preserve signed/custom credentials and automation ceilings;
      // a different read token must never borrow the content credential to write.
      const ordinaryAccountRead = context !== undefined && isPresentUserHostInvocation(context)
        && params.token === credentials.token;
      const serverFeaturesSnapshot = await readServerFeaturesSnapshot();
      const { getSessionStatus } = await import("@/session/services/getSessionStatus");
      const { exactSessionMaterial } = provenSessionKey(context, sessionId);
      const openRequesterSessionHere = (context as RpcActionExecutorContext | undefined)?.openRequesterSessionHere;
      const readProjectFromSessionStart = includeAcceptedWorkspace === true && !live && !readiness;
      const scopedSession = !exactSessionMaterial && (readProjectFromSessionStart || !credentials.encryption)
        && !limitedToken
        ? await openRequesterSessionHere?.(sessionId, operationSignal)
        : undefined;
      const read = () => getSessionStatus({
        credentials, idOrPrefix: sessionId, live: live === true,
        captureSessionAutomaticFixRounds: context?.captureSessionAutomaticFixRounds,
        captureReviewSessionStartSettings: context?.captureReviewSessionStartSettings,
        exactSessionMaterial: scopedSession ? { sessionId, material: scopedSession.material } : exactSessionMaterial,
        ...(readProjectFromSessionStart && scopedSession ? { acceptedWorkspaceFromSessionStart: true as const } : {}),
        ...(context?.expectedSessionAddress ? { expectedSessionAddress: context.expectedSessionAddress } : {}),
        ...(context?.workflowAutomationCause ? { workflowAutomationCause: context.workflowAutomationCause } : {}),
        ...(pendingRequest ? { pendingRequest } : {}),
        ...(includePendingRequestPresentation ? { includePendingRequestPresentation } : {}),
        ...(includeAcceptedWorkspace === true ? { includeAcceptedWorkspace: true, readAcceptedWorkspaceContext: async (metadata: unknown, resolvedSessionId: string) => {
          const unavailable = { projectContextSource: { kind: 'unavailable' as const } };
          try {
            const [{ resolveSessionProjectKeyV1, projectSessionAcceptedWorkspaceV2 }, { resolveSessionProjectContextSourceV1 }] = await Promise.all([
              import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1'),
              import('@happier-dev/protocol/projects/projectListProjectionV1'),
            ]);
            const projectWorkspace = (resolved: ReturnType<typeof resolveSessionProjectKeyV1>, workspaceRefs: NonNullable<Parameters<typeof resolveSessionProjectKeyV1>[2]>) => {
              return { projectContextSource: resolveSessionProjectContextSourceV1({ resolution: resolved, workspaceRefs }),
                ...(resolved.kind === 'resolved' && resolved.ref ? { acceptedWorkspace: projectSessionAcceptedWorkspaceV2(resolved.ref),
                  acceptedProject: resolved.projectKey } : {}) };
            };
            // The kept start opens only the Project brought to this Session on this installation.
            if (readProjectFromSessionStart && scopedSession) {
              const { resolution, rows } = await scopedSession.readProjectWorkspace();
              return projectWorkspace(resolution, rows.workspaceRefs);
            }
            if (await projectAccountAdmission(serverId ?? undefined, context)) return unavailable;
            await assertProjectRequesterCurrent(context);
            const { readProjectAccountRows } = await import('@/workspaces/projectAccountRows');
            const homeId = await resolveProjectHomeIdentity();
            const accountId = readAccountIdFromToken(credentials.token);
            if (!context?.externalActionExecutionAuthorization && !accountId) return unavailable;
            if (params.savedSecretOperationContext && (params.savedSecretOperationContext.credentials.token !== credentials.token
              || params.savedSecretOperationContext.serverHttpBaseUrl.replace(/\/+$/, '')
                !== (params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, ''))) return unavailable;
            const authority: ProjectAccountRowsInput = context?.externalActionExecutionAuthorization
              ? projectRowsAuthority(context, effectActionId, operationSignal)
              : { credentials, serverId: projectHomeId, ...(operationSignal ? { signal: operationSignal } : {}),
                sessionCustody: { serverId: projectHomeId, accountId: accountId!,
                  serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
                  isCurrent: async () => !await projectAccountAdmission(serverId ?? undefined, context)
                    && (await params.savedSecretOperationContext?.isCurrent(operationSignal) ?? true) } };
            const { waitForPendingAcceptedSessionWorkspace } = await import('@/daemon/sessions/registerAcceptedSessionWorkspace');
            const pendingRegistration = waitForPendingAcceptedSessionWorkspace(resolvedSessionId, operationSignal);
            if (pendingRegistration) await pendingRegistration;
            // Source association belongs to the accepted Project, including its sibling checkouts.
            const rows = await readProjectAccountRows({ ...authority,
              selection: { kinds: ['workspace-ref'], serverId: homeId } });
            await assertProjectRequesterCurrent(context);
            if (await projectAccountAdmission(serverId ?? undefined, context)) return unavailable;
            operationSignal?.throwIfAborted();
            return projectWorkspace(resolveSessionProjectKeyV1(metadata, homeId, rows.workspaceRefs), rows.workspaceRefs);
          } catch (error) {
            operationSignal?.throwIfAborted();
            // Unavailable or inadmissible private rows do not turn into a guessed checkout.
            return { projectContextSource: { kind: 'unavailable' as const,
              failureCause: projectActionFailureCauseV1(error, 'session.accepted_workspace') } };
          }
        } } : {}),
        ...(operation ? { operation } : {}), ...(credentialPurpose ? { credentialPurpose } : {}),
        ...(credentialTeamSelection ? { credentialTeamSelection } : {}),
        readiness: readiness === true, ...(operationSignal ? { signal: operationSignal } : {}),
        ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
        ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
        resolveAuthorizationHeaders: ordinaryAccountRead ? undefined
          : request => resolveServerRequestHeaders(context, effectActionId, request),
        ...(context?.externalActionExecutionAuthorization ? { authorization: context.externalActionExecutionAuthorization } : {}),
        // A credential-only external root has no requester Machine projection. Never use host custody instead.
        ...(!context?.externalActionCredential || context.externalActionExecutionAuthorization ? {
          readReadinessInventory: (input, providerIsolation) =>
            machinesAgentsList(input, context ?? { surface: 'cli' }, undefined, providerIsolation),
          readReadinessTeamProviderResources: async ({ teamId, resourceId }) => {
            const homeDomainAction = readHomeDomainAction();
            if (!homeDomainAction) return [];
            const { readSessionTeamCredentialResourceCatalog, readSpawnConnectedServicesTeamResources } = await import('./sessionTeamCredentialCatalog');
            const readResource: Parameters<typeof readSessionTeamCredentialResourceCatalog>[0]['homeDomainAction'] = request =>
              homeDomainAction({ ...request, context: context ?? request.context });
            return teamId === null ? readSessionTeamCredentialResourceCatalog({
              homeDomainAction: readResource, resourceIds: [resourceId], applications: [], signal: operationSignal,
            }) : readSpawnConnectedServicesTeamResources({
              homeDomainAction: readResource, teamIds: [teamId], resourceId, serverId: serverId ?? undefined, signal: operationSignal,
            });
          },
          readReadinessCredential: async ({ machineId, purpose, machineAccess, teamSelection }) => {
            const currentContext = context ?? { surface: 'cli' as const };
            const authorizeRequest = (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
              resolveServerRequestHeaders(currentContext, effectActionId, request);
            const describePromise = callMachineAction({
              machineId, method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
              request: { machineId, selection: 'connectedAccountAdmission' },
              context: currentContext, effectActionId: 'session.status.get', exactMachine: true,
              ...(operationSignal ? { signal: operationSignal } : {}),
            }).then(raw => DaemonContributionRegistryProjectionDescribeResponseSchema.parse(raw));
            const homeDomainAction = readHomeDomainAction();
            const readTeamResource = async (): Promise<TeamCredentialResourceCatalogEntryV1 | null> => {
              if (!teamSelection || !homeDomainAction) return null;
              let cursor: string | null = null;
              let found: TeamCredentialResourceCatalogEntryV1 | null = null;
              do {
                const page = TeamCredentialResourceEntitledPageV1Schema.parse(await homeDomainAction({
                  actionId: 'teams.credentials.entitled.list',
                  input: {
                    teamId: teamSelection.teamId,
                    resourceId: teamSelection.selection.resourceId,
                    ...(cursor ? { cursor } : {}),
                  },
                  context: currentContext,
                  ...(operationSignal ? { signal: operationSignal } : {}),
                }));
                found = page.resources.find(candidate => candidate.id === teamSelection.selection.resourceId) ?? null;
                cursor = page.nextCursor;
              } while (!found && cursor);
              return found;
            };
            const readPersonalContext = async () => {
              if (teamSelection) return { store: null, catalog: null, profile: null };
              const [{ createCliConnectedAccountCatalogStore }, { fetchAccountProfile }] = await Promise.all([
                import("@/settings/connectedAccounts/connectedAccountCatalogStore"),
                import("@/api/accountProfile"),
              ]);
              const store = createCliConnectedAccountCatalogStore({
                credentials,
                operationContext: params.savedSecretOperationContext,
                authorizeRequest,
                ...(operationSignal ? { signal: operationSignal } : {}),
              });
              const [catalog, profile] = await Promise.all([
                store.readAdmittedCatalog('purposes'),
                fetchAccountProfile({
                  token: credentials.token,
                  projection: 'connected-accounts',
                  authorizeRequest,
                  ...(operationSignal ? { signal: operationSignal } : {}),
                }),
              ]);
              return { store, catalog, profile };
            };
            const [described, { store, catalog, profile }, resource] = await Promise.all([
              describePromise,
              readPersonalContext(),
              readTeamResource(),
            ]);
            if (!teamSelection && (!catalog || catalog.status !== 'ready' || catalog.record.key !== 'purposes')) return { kind: 'unknown' as const };
            store?.assertCurrent();
            if (profile && homeAccountId && profile.id !== homeAccountId) return { kind: 'unknown' as const };
            const descriptors = Object.values(described.projection.familiesById.connectedAccounts?.entriesById ?? {}).flatMap(entry => {
              const parsed = ConnectedAccountUiProjectionEntryV1Schema.safeParse(entry);
              return parsed.success && parsed.data.availability.state === 'available' ? [parsed.data] : [];
            });
            return readSessionOperationCredentialReadinessV1({ purpose, machineId, machineAccess, executionAccountId: profile?.id ?? homeAccountId,
              repairAccess: resolveMachineRpcRoutePolicy(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD).sharedMachineAccess,
              bindings: catalog?.status === 'ready' && catalog.record.key === 'purposes' ? catalog.record.value : { v: 1, bindings: [] },
              ...(teamSelection ? { teamSelection } : {}),
              projection: described.projection,
              machineProvisionersById: described.projection.familiesById.machineProvisioners?.entriesById ?? {},
              accounts: profile?.connectedAccountsV4 ?? [], groups: profile?.connectedAccountGroupsV4 ?? [],
              now: Date.now(), teamResource: resource, readAuthentication: service => {
                const matching = descriptors.filter(descriptor => matchesQualifiedConnectedAccountDescriptorV1(descriptor, service));
                return matching.length === 1 ? matching[0]!.authentication : null;
              } });
          },
        } : {}),
      });
      try {
        return await withProjectHome(read);
      } finally {
        if (scopedSession?.material.mode === 'e2ee') scopedSession.material.dataEncryptionKey.fill(0);
      }
    },

    sessionWorkStateGet: async ({ sessionId }) => {
      return await callResolvedSessionRpc(sessionId, SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, {});
    },

	    sessionWaitIdle: async ({ sessionId, timeoutSeconds, context, signal }) => {
	      if (!params.credentials) {
	        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
	      }
	      const [{ waitForSessionIdle }, { resolveSessionIdleWaitDurationMs }] = await Promise.all([
          import("@/session/services/waitForSessionIdle"), import('@happier-dev/session-core/transcript'),
        ]);
      const target = {
	        credentials: params.credentials,
	        idOrPrefix: sessionId,
	        ...provenSessionKey(context, sessionId),
	        serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
	        ...(signal ? { signal } : {}),
	      };
      const waited = await waitForSessionIdle({ ...target, timeoutMs: resolveSessionIdleWaitDurationMs(timeoutSeconds) });
      if (waited.ok || waited.code !== 'timeout') return waited;
      // A Session with an open question isn't finished. Say that this is why the time ran out.
      const pendingRequestsCount = await readOpenRequestCount(target);
      return pendingRequestsCount ? { ok: false, errorCode: waited.code, details: { ...waited, pendingRequestsCount },
        error: "The time ran out. This Session isn't finished: it is waiting for a person's answer or approval." } : waited;
	    },
  };
}
