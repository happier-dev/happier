import { projectSessionAroundRows } from '@/session/services/projectSessionAroundRows';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { buildSessionAwarenessListResultV1, markSessionListQueryResultV1 } from '@happier-dev/protocol/sessions/awareness/action';
import type { AccountSettings, ActionExecutorDeps } from '@happier-dev/protocol';
import { matchSessionBotFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import type { resolveExternalActionServerRequestHeaders, ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import type { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import type { listSessions, resolveAdmittedSessionListQueryAdmission, SessionListAdmittedQueryUnsupportedError } from '@/session/services/listSessions';
import type { fetchSessionById, fetchSessionRuntimeManagedSubtreeQueryPage } from '@/session/transport/http/sessionsHttp';
import type { buildCliSessionRowModel } from '@/cli/output/session/buildCliSessionRowModel';
import type { summarizeSessionRecord } from '@/cli/output/session/sessionSummary';
import type { SessionTransportEncryptionMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import type { QualifiedProjectKeyV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { CliActionDepsParams } from './cliActionDeps/types';
import { createSessionFollowPreview } from './followPreview';
import type { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { readRequesterHomeWithinActionLifetime } from '@/daemon/sessionEncryption/requesterCurrentness';
import type { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { resolveSessionListContributionRegistry } from '@/session/services/sessionListContributionRegistry';

type RestrictedSessionListPage = Awaited<ReturnType<typeof fetchSessionRuntimeManagedSubtreeQueryPage>>;

/** The one typed answer for a query arm an admitted one-Session corpus cannot serve. */
function unsupportedSessionListQueryArmsResult(arms: readonly string[]) {
  return {
    ok: false as const,
    errorCode: 'unsupported_action' as const,
    error: 'unsupported_action:session.list',
    details: { unsupportedQueryArms: arms },
  };
}

/**
 * The restricted runtime reads its exact Session or a server-proved Under-self
 * page. Account listing, private query facets, settings and encryption
 * currentness remain unreachable.
 */
export function createRestrictedCurrentSessionListActionDependency(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  serverId: string;
  serverHttpBaseUrl: string;
  material: SessionTransportEncryptionMaterial;
  /** The scoped launch signed only the exact Session detail read. */
  sessionDetailProof?: Readonly<Record<string, string>>;
  contributionRegistry?: Parameters<typeof listSessions>[0]['contributionRegistry'];
}>): NonNullable<ActionExecutorDeps['sessionList']> {
  return async (input) => {
    if (input.project) return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
    const underSelf = input.query?.underSessionId === params.sessionId;
    if (input.query?.underSessionId !== undefined && !underSelf) {
      return unsupportedSessionListQueryArmsResult(['underSessionId']);
    }
    const [
      { runWithServerHttpBaseUrl }, { resolveAdmittedSessionListQueryAdmission },
      { fetchSessionRuntimeManagedSubtreeQueryPage, fetchSessionById }, { buildCliSessionRowModel },
      { summarizeSessionRowWithMetadata }, { isServerProfileHomeIdentity }, { readSessionPresentationContentFromMaterial },
    ] = await Promise.all([
      import("@/api/client/serverHttpBaseUrl"), import("@/session/services/listSessions"),
      import("@/session/transport/http/sessionsHttp"), import("@/cli/output/session/buildCliSessionRowModel"),
      import("@/cli/output/session/sessionSummary"), import("@/server/serverProfiles"),
      import("@/session/transport/encryption/sessionEncryptionContext"),
    ]);
    if (
      input.context.serverId != null
      && !await isServerProfileHomeIdentity(params.serverId, input.context.serverId)
    ) {
      return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
    }
    if (
      input.context.sessionListAccess !== 'current_session'
      || input.context.defaultSessionId !== params.sessionId
    ) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
    }
    if (input.activeOnly === true && input.archivedOnly === true) {
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    }
    if (!underSelf && input.cursor != null && input.cursor.length > 0) {
      if (input.view === 'awareness') {
        return buildSessionAwarenessListResultV1({
          sessions: [],
          nextCursor: null,
          hasNext: false,
        });
      }
      return {
        sessions: [],
        nextCursor: null,
        hasNext: false,
        ...(input.includeRows === true ? { rows: [] } : {}),
      };
    }

    const query = input.query;
    const useSubtree = underSelf && !params.sessionDetailProof;
    const readSubtreePage = (query: NonNullable<typeof input.query>, includeUnderSessionRoot?: boolean): Promise<RestrictedSessionListPage> =>
      runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => fetchSessionRuntimeManagedSubtreeQueryPage({
        token: params.credentials.token, query, includeUnderSessionRoot, ...(input.signal ? { signal: input.signal } : {}),
      }));
    const page = useSubtree && query
      ? await readSubtreePage(query, input.aroundRows !== undefined && !input.aroundRows.includeFinished)
      : null;
    const subtreeRows = page?.sessions.slice() ?? [];
    if (page && query && input.aroundRows) {
      // Both partitions use the same Home-proved Under-self scope.
      const storage = input.aroundRows.includeFinished ? ['active', 'archived'] as const : ['active'] as const;
      for (const partition of storage) {
        let current: RestrictedSessionListPage = partition === query.storage ? page : await readSubtreePage({ ...query, storage: partition });
        if (current !== page) subtreeRows.push(...current.sessions);
        const seen = new Set<string>();
        for (;;) {
          if (current.metadataUpgradeRequiredCount) return unsupportedSessionListQueryArmsResult(['around']);
          if (!current.hasNext) break;
          const cursor = current.nextCursor;
          if (!cursor || seen.has(cursor)) return unsupportedSessionListQueryArmsResult(['around']);
          seen.add(cursor);
          current = await readSubtreePage({ ...query, storage: partition, cursor });
          subtreeRows.push(...current.sessions);
        }
      }
    }
    const detail = page ? null : await runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => fetchSessionById({
      reason: 'session-action',
      token: params.credentials.token,
      sessionId: params.sessionId,
      serverUrl: params.serverHttpBaseUrl,
      sessionDetailProof: params.sessionDetailProof,
      ...(input.signal ? { signal: input.signal } : {}),
    }));
    // Admission may add Under-self for another person's work. The exact proof
    // supplies that root row alone, so apply the remaining filters to it.
    const detailQuery = underSelf && query ? { ...query, underSessionId: undefined } : query;
    const admission = !useSubtree && detailQuery && detail
      ? resolveAdmittedSessionListQueryAdmission(detailQuery, detail)
      : null;
    if (admission?.kind === 'unsupported') {
      return unsupportedSessionListQueryArmsResult(admission.arms);
    }
    const queryMatches = admission === null || admission.kind === 'match';
    const hasRows = page ? subtreeRows.length > 0 : detail !== null;
    const contributionRegistry = queryMatches && hasRows
      ? await resolveSessionListContributionRegistry({ ...input, contributionRegistry: params.contributionRegistry }, null)
      : null;
    const accountEncryptionMode = params.material.mode;
    const botFilter = query?.bot;
    let botFilterUnavailableCount = 0;
    const entries = (queryMatches ? (page ? subtreeRows : detail ? [detail] : []) : []).flatMap(rawSession => {
      // The current Session key is never a worker's key. Encrypted workers stay
      // locked unless their own material is admitted by the existing key owner.
      const isCurrentSession = rawSession.id === params.sessionId;
      const credentials = isCurrentSession ? params.credentials
        : { token: params.credentials.token, encryption: null };
      const plain = rawSession.encryptionMode === 'plain';
      const presentation = plain || isCurrentSession
        ? readSessionPresentationContentFromMaterial({
            rawSession, material: plain ? { mode: 'plain' } : params.material,
          })
        : null;
      const row = buildCliSessionRowModel({
        credentials,
        rawSession,
        accountEncryptionMode,
        accountSettings: null,
        contributionRegistry,
        presentationMetadata: presentation?.metadata ?? null,
      });
      const presentationMatches = (input.includeSystem === true || row.isSystem !== true)
        && (input.activeOnly !== true || row.active === true)
        && (input.archivedOnly !== true || row.archivedAt !== null)
        && (input.resumableOnly !== true || (
          row.vendorResume.eligible === true
          && row.archivedAt === null
          && row.active !== true
        ));
      if (!presentationMatches) return [];

      const match = matchSessionBotFilterV1(presentation?.metadata, botFilter);
      if (match === 'unavailable') botFilterUnavailableCount += 1;
      return match === 'match' ? [{ rawSession, row, credentials, presentation }] : [];
    });
    const continuation = {
      ...(page ? { nextCursor: page.nextCursor, hasNext: page.hasNext,
        attentionNextCursor: page.attentionNextCursor, attentionHasNext: page.attentionHasNext,
        ...(page.metadataUpgradeRequiredCount !== undefined ? { metadataUpgradeRequiredCount: page.metadataUpgradeRequiredCount } : {}) }
        : { nextCursor: null, hasNext: false }),
      ...(botFilterUnavailableCount > 0 ? { botFilterUnavailableCount } : {}),
    };

    if (input.view === 'awareness' || input.aroundRows) {
      const { projectCliSessionAwarenessFromPresentationV1, projectCliSessionAwarenessUnavailableMaterialV1 } = await import("@/cli/output/session/sessionAwareness");
      const nowMs = Date.now();
      const awarenessRows = entries.map(({ rawSession, presentation }) => {
        const projection = { row: rawSession, nowMs };
        const awareness = presentation
          ? projectCliSessionAwarenessFromPresentationV1(projection, presentation)
          : projectCliSessionAwarenessUnavailableMaterialV1(projection);
        return { raw: rawSession, awareness };
      });
      if (input.aroundRows) return projectSessionAroundRows(awarenessRows, params.sessionId);
      const awarenessPage = { sessions: awarenessRows.map(row => row.awareness), ...continuation };
      return input.query
        ? buildSessionAwarenessListResultV1({
            ...awarenessPage,
            attentionNextCursor: page?.attentionNextCursor ?? null,
            attentionHasNext: page?.attentionHasNext ?? false,
          })
        : buildSessionAwarenessListResultV1(awarenessPage);
    }

    const result = {
      sessions: entries.map(({ rawSession, row, credentials, presentation }) => ({
        ...summarizeSessionRowWithMetadata({ credentials, row: rawSession, metadata: presentation?.metadata ?? null }),
        agentId: row.agentId,
        vendorResumeEligible: row.vendorResume.eligible,
        ...(row.vendorResume.eligible ? {} : { vendorResumeReasonCode: row.vendorResume.reasonCode }),
      })),
      ...continuation,
      ...(input.includeRows === true ? { rows: entries.map(entry => entry.row) } : {}),
    };
    return input.query
      ? markSessionListQueryResultV1({
          ...result,
          attentionNextCursor: page?.attentionNextCursor ?? null,
          attentionHasNext: page?.attentionHasNext ?? false,
        })
      : result;
  };
}

/** One CLI/daemon adapter from the shared Action contract to Session listing. */
export function createSessionListActionDeps(params: Readonly<{
  readWorkspaceRefs?: (input: Readonly<{ project?: QualifiedProjectKeyV1; context: Parameters<NonNullable<ActionExecutorDeps['sessionList']>>[0]['context']; signal?: AbortSignal }>) => Promise<readonly WorkspaceRefV1[]>;
  credentials: StoredCredentials;
  happyHomeDir?: string;
  includeResumeStatus?: boolean;
  contributionRegistry?: Parameters<typeof listSessions>[0]['contributionRegistry'];
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  resolveAccountSettings?: () => AccountSettings | null;
  /** This computer has no key to the person's Settings: the list uses the ones it already holds. */
  settingsWithheld?: boolean;
  resolveServerFeaturesSnapshot?: CliActionDepsParams['resolveServerFeaturesSnapshot'];
  openRequesterSessionHere?: CliActionDepsParams['openRequesterSessionHere'];
  serverHttpBaseUrl?: string;
}> & ExternalActionHomeBinding): Pick<ActionExecutorDeps, 'sessionFollowPreview'> & Required<Pick<ActionExecutorDeps, 'sessionList' | 'sessionRead'>> {
  const serverId = params.serverId ?? configuration.activeServerId;
  const read = async ({
    project,
    context,
    serverId: requestedServerId,
    query,
    aroundRows,
    view,
    limit,
    cursor,
    activeOnly,
    archivedOnly,
    includeSystem,
    resumableOnly,
    includeRows,
    includeLastMessagePreview,
    signal,
  }: Parameters<NonNullable<ActionExecutorDeps['sessionList']>>[0], filterCandidates?: Parameters<typeof listSessions>[0]['filterCandidates'],
  workspaceRefs?: readonly WorkspaceRefV1[], sourceSessionId?: string,
  exactRead?: Parameters<NonNullable<ActionExecutorDeps['sessionRead']>>[0]) => {
    const normalizedActiveOnly = activeOnly === true;
    const normalizedArchivedOnly = archivedOnly === true;
    const [{ resolveExternalActionServerRequestHeaders }, { readRequesterAccountActionContext, readRequesterAccountActionTransportContext }, { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId }] = await Promise.all([import("@/api/externalActionExecutionAuthorization"), import("@/daemon/sessionEncryption/requesterAccountActionContext"), import("@/server/serverProfiles")]);
    if ((requestedServerId && !await isServerProfileHomeIdentity(serverId, requestedServerId))
      || (context?.serverId && !await isServerProfileHomeIdentity(serverId, context.serverId))) {
      return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
    }
    const namedProject = project === 'current' ? undefined : project;
    if (namedProject && !await isServerProfileHomeIdentity(serverId, namedProject.serverId)) return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
    const projectHome = project ? await resolveServerProfileHomeIdentityId(serverId) ?? serverId : undefined;
    const qualifiedProject = namedProject && projectHome ? { ...namedProject, serverId: projectHome } : undefined;
    const currentProject = project === 'current' && projectHome && context.actionCaller?.kind === 'session'
      ? { serverId: projectHome, sessionId: context.actionCaller.sessionId } : undefined;
    if (project === 'current' && (!currentProject || !params.readWorkspaceRefs)) {
      return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
    }
    if (normalizedActiveOnly && normalizedArchivedOnly) {
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    }
    const requestedRoot = exactRead?.underSessionId ?? query?.underSessionId;
    if (context.sessionListAccess === 'current_session' && requestedRoot !== undefined
      && requestedRoot !== context.defaultSessionId) {
      return unsupportedSessionListQueryArmsResult(['underSessionId']);
    }
    const allowedSessionIds = sourceSessionId ? context?.sessionListAccess === 'current_session'
      && context.defaultSessionId !== sourceSessionId ? [] : [sourceSessionId] : context?.sessionListAccess === 'current_session'
      && typeof context?.defaultSessionId === 'string'
      && context.defaultSessionId.trim().length > 0
      && query?.underSessionId !== context.defaultSessionId
      ? [context.defaultSessionId.trim()]
      : undefined;
    const resolveAuthorizationHeaders = (request: Readonly<{
      method: 'GET' | 'POST';
      path: string;
      body?: unknown;
    }>) => {
      const resolved = resolveExternalActionServerRequestHeaders({
        context,
        // Scope/start admission observes the caller's subtree under the
        // original Action. It does not originate a second session.list root.
        effectActionId: context?.externalActionExecutionAuthorization?.binding.actionId ?? 'session.list',
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
        daemonToken: params.credentials.token,
        serverIdentityId: params.serverIdentityId,
        ...(params.externalActionMachineRequestPrivateKey
          ? { privateKey: params.externalActionMachineRequestPrivateKey }
          : {}),
        ...(params.externalActionMachineInstallationId
          ? { installationId: params.externalActionMachineInstallationId }
          : {}),
      });
      return requireExternalActionHeaders(resolved);
    };
    if (!resolveAuthorizationHeaders({
      method: 'GET',
      path: '/v1/account/encryption/currentness',
    })) {
      return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
    }
    const externalActionAccountSettings = (params.settingsWithheld || context?.externalActionExecutionAuthorization)
      && params.resolveAccountSettings
      ? params.resolveAccountSettings()
      : undefined;
    const requester = filterCandidates ? readRequesterAccountActionContext(context.externalActionExecutionAuthorization)
      : currentProject || qualifiedProject ? readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization) : null;
    if (filterCandidates && context.externalActionExecutionAuthorization && (!requester || !await requester.isCurrent())) {
      return { ok: false as const, errorCode: 'follow_rule_account_scope_unavailable', error: 'follow_rule_account_scope_unavailable' };
    }
    if (currentProject && context.externalActionExecutionAuthorization && !requester) {
      return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
    }
    const run = async () => {
      if (exactRead) {
        const { fetchSessionSnapshotsBatch } = await import('@/session/transport/http/sessionsHttp');
        const parts = await fetchSessionSnapshotsBatch({ token: params.credentials.token,
          sessionIds: exactRead.sessionIds, underSessionId: exactRead.underSessionId,
          accessProjectionVersion: 1, includeTurns: false, includeMessages: false,
          resolveAuthorizationHeaders, ...(signal ? { signal } : {}) });
        return { results: [...parts.values()] };
      }
      const { listSessions } = await import("@/session/services/listSessions");
      const { openRequesterSessionHere } = params;
      const callerSessionId = context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : undefined;
      return await listSessions({
      // Only the Session that asks: the person's other encrypted Sessions stay without a title.
      ...(openRequesterSessionHere && callerSessionId && !params.credentials.encryption
        ? { callerSession: { sessionId: callerSessionId, open: () => openRequesterSessionHere(callerSessionId, signal) } } : {}),
      ...(qualifiedProject || currentProject ? { project: qualifiedProject, currentProject,
        workspaceRefs: await params.readWorkspaceRefs?.({ context, project: qualifiedProject, signal }) } : {}),
      ...(filterCandidates ? { filterCandidates, workspaceRefs, accountSettings: params.resolveAccountSettings?.() ?? null } : {}),
      credentials: requester?.credentials ?? params.credentials,
      happyHomeDir: params.happyHomeDir,
      contributionAccountCredentials: context.externalActionExecutionAuthorization ? null : params.credentials,
      contributionRegistry: params.contributionRegistry,
      includeResumeStatus: filterCandidates ? false : params.includeResumeStatus,
      serverFeaturesSnapshot: allowedSessionIds && !requester
        ? await params.resolveServerFeaturesSnapshot?.() : undefined,
      resolveAuthorizationHeaders,
      ...(externalActionAccountSettings !== undefined
        ? { accountSettings: externalActionAccountSettings }
        : {}),
      ...(view ? { view } : {}),
      ...(aroundRows ? { aroundRows } : {}),
      ...(query ? { query } : {}),
      ...(!query
        ? {
            activeOnly: normalizedActiveOnly,
            archivedOnly: normalizedArchivedOnly,
            ...(typeof limit === 'number' ? { limit } : {}),
            ...(typeof cursor === 'string' && cursor.trim().length > 0 ? { cursor: cursor.trim() } : {}),
          }
        : {}),
      includeSystem: includeSystem === true,
      resumableOnly: resumableOnly === true,
      includeRows: includeRows === true,
      includeLastMessagePreview: includeLastMessagePreview === true,
      ...(signal ? { signal } : {}),
      ...(allowedSessionIds ? { allowedSessionIds } : {}),
    });
    };
    try {
      // Scope observation is a preparation read, not the Action effect. Retain
      // its admitted lifetime through transient Home failures before the scope
      // guard classifies an unavailable observation as an unsupported corpus.
      const [{ runWithServerHttpBaseUrl }, { readRequesterHomeWithinActionLifetime }] = await Promise.all([import("@/api/client/serverHttpBaseUrl"), import("@/daemon/sessionEncryption/requesterCurrentness")]);
      return await readRequesterHomeWithinActionLifetime(() => params.serverHttpBaseUrl
        ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, run)
        : run(),
        // A person at a terminal is told at once and tries again; nothing admitted has to outlive the outage.
        context.surface === 'cli' && !context.externalActionExecutionAuthorization ? undefined : signal);
    } catch (error) {
      // The admitted one-Session corpus cannot answer every query arm; that is a
      // typed contract answer, not a transport failure.
      const { SessionListAdmittedQueryUnsupportedError } = await import("@/session/services/listSessions");
      if (error instanceof SessionListAdmittedQueryUnsupportedError) {
        return unsupportedSessionListQueryArmsResult(error.arms);
      }
      const { readHomeTransportFailure } = await import('@/api/client/homeTransportFailureMessage');
      const { resolveServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      const failure = readHomeTransportFailure(error, params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl());
      if (failure?.kind === 'saved') throw failure.error;
      if (failure && context.surface === 'cli' && !context.externalActionExecutionAuthorization && !signal?.aborted) {
        const { createActionExecuteFailureError, projectActionFailureCauseV1 } =
          await import('@happier-dev/protocol/actions/actionExecutionResult');
        throw createActionExecuteFailureError({
          ok: false, errorCode: 'server_unreachable', error: failure.message,
          failureCause: projectActionFailureCauseV1(error, 'session.list'),
        });
      }
      throw error;
    }
  };
  return {
    sessionList: async input => {
      const target = input.context.externalActionTarget;
      const authorization = input.context.externalActionExecutionAuthorization;
      if (target?.kind !== 'session' || !authorization) return read(input);
      const { readProvenLimitedApiToken, readRequesterApiTokenExactSessionMaterial } =
        await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
      if (!readProvenLimitedApiToken(authorization)) return read(input);
      if (input.project === 'current') {
        return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
      }
      const exactSessionMaterial = readRequesterApiTokenExactSessionMaterial(authorization, target.sessionId);
      if (!exactSessionMaterial) {
        return { ok: false, errorCode: 'encryption_material_unavailable', error: 'encryption_material_unavailable' };
      }

      const unsupportedArms = Object.entries({
        project: input.project, view: input.view, around: input.aroundRows, includeRows: input.includeRows,
        includeLastMessagePreview: input.includeLastMessagePreview, resumableOnly: input.resumableOnly,
      }).filter(([, value]) => value).map(([name]) => name);
      if (unsupportedArms.length) return unsupportedSessionListQueryArmsResult(unsupportedArms);
      const [
        { resolveSessionTransportContext }, { runWithServerHttpBaseUrl }, { resolveExternalActionServerRequestHeaders },
        { summarizeSessionRowWithMetadata }, { resolveAdmittedSessionListQueryAdmission }, { readEncryptedSessionSharedMetadata },
      ] = await Promise.all([
        import('@/session/services/resolveSessionTransportContext'), import('@/api/client/serverHttpBaseUrl'),
        import('@/api/externalActionExecutionAuthorization'), import('@/cli/output/session/sessionSummary'),
        import('@/session/services/listSessions'), import('@/session/transport/encryption/sessionEncryptionContext'),
      ]);
      const readExact = () => resolveSessionTransportContext({
        reason: 'session-query', usage: 'owner-read', credentials: params.credentials,
        idOrPrefix: target.sessionId, exactSessionMaterial, signal: input.signal,
        expectedSessionAddress: input.context.expectedSessionAddress,
        resolveAuthorizationHeaders: request => requireExternalActionHeaders(resolveExternalActionServerRequestHeaders({
          context: input.context,
          effectActionId: authorization.binding.actionId,
          ...request,
          daemonToken: params.credentials.token,
          serverIdentityId: params.serverIdentityId,
          privateKey: params.externalActionMachineRequestPrivateKey,
          installationId: params.externalActionMachineInstallationId,
        })),
      });
      const session = params.serverHttpBaseUrl
        ? await runWithServerHttpBaseUrl(params.serverHttpBaseUrl, readExact)
        : await readExact();
      if (!session.ok) return { ok: false, errorCode: session.code, error: session.code };

      if (session.mode !== 'e2ee') {
        return { ok: false, errorCode: 'encryption_material_unavailable', error: 'encryption_material_unavailable' };
      }
      const row = session.rawSession;
      const query = input.query;
      // This list has no attention page. Here includeInactive only filters the exact row's state.
      const admission = query && resolveAdmittedSessionListQueryAdmission({ ...query, includeInactive: true }, row);
      if (admission?.kind === 'unsupported') return unsupportedSessionListQueryArmsResult(admission.arms);
      const { metadata } = readEncryptedSessionSharedMetadata({ rawSession: row, ctx: session.ctx });
      const summary = summarizeSessionRowWithMetadata({ credentials: params.credentials, row, metadata });
      const visible = admission?.kind !== 'miss'
        && (!(query?.includeInactive === false || input.activeOnly) || row.active)
        && (!input.archivedOnly || row.archivedAt != null)
        && !input.cursor
        && (input.includeSystem || !summary.isSystem)
        && matchSessionBotFilterV1(metadata, query?.bot) === 'match';
      // Describe only the granted Session. Relationships may name other Sessions.
      const { id, title, createdAt, updatedAt, active, activeAt, archivedAt, encryptionMode } = summary;
      const result = {
        sessions: visible ? [{ id, title, createdAt, updatedAt, active, activeAt, archivedAt, encryptionMode,
          encryption: { type: 'dataKey' as const } }] : [],
        nextCursor: null, hasNext: false,
      };
      return query ? markSessionListQueryResultV1({ ...result, attentionNextCursor: null, attentionHasNext: false }) : result;
    },
    sessionRead: args => read({ context: args.context, serverId: args.serverId, signal: args.signal },
      undefined, undefined, undefined, args),
    sessionFollowPreview: createSessionFollowPreview({ ...params, serverId, read }),
  };
}
