import { SessionTeamCredentialBindingMutationRejectionV1AnswerSchema } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import type { ManagedConnectionSupervisor } from '@happier-dev/connection-supervisor';
import { exchangeAfterHomeReconnect, retryHomeOperation, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { runSupervisedRequest } from '@/api/connection/requestSupervision/runSupervisedRequest';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { requestOriginHeaders } from '@/api/client/requestOrigin';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { UsageSessionTimingV1, UsageTimingBoundsV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import axios from '@/api/client/credentialAxios';
import { type AxiosResponse } from 'axios';
import { readActionCredentialScopeDeniedHttpFailureV1, type ActionCredentialScopeDeniedFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { classifyHomeDomainHttpMutationFailureV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { createExternalActionAuthorizedRequestHeaders } from '@/api/externalActionRequestHeaders';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import type { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { z } from 'zod/mini';
import { agentEventLocalIdAttentionImpact } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { SessionMessageAttentionImpact, SessionStoredMessageContent, V2SessionByIdResponse, V2SessionListResponse, SessionLookupByTagsResponseV2, SessionMetadataInactiveModelIntentExpectationV1, SessionMetadataInactiveModelIntentOwnerPatchV1, SessionMetadataInactiveModelIntentPatchV1, SessionMetadataTuplePatchV1, SessionOrganizationPlacementV1, SessionTurnsProjectionV1, SessionListQueryV1, SessionListQueryResponseV1, SessionListUnavailableQueryV1, SessionManagerSetActionInputV1, SessionManagerSetResultV1 } from '@happier-dev/protocol';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { readSessionArchiveAccessRefusalCode, SessionStopOutcomeSchema, type SessionStopOutcome } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_HISTORICAL_TRANSCRIPT_IMPORT_MAX_ITEMS, SessionTranscriptSurfaceItemReferenceInputV1Schema, type SessionTranscriptSurfaceItemReferenceInputV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { SESSION_DETAIL_FINISHED_TURN_PROJECTION, SESSION_DETAIL_MANAGED_CAPACITY_HEADER, SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, SessionExternalIdentityClaimConflictV1Schema, SessionExternalIdentityClaimRequestV1Schema, SessionExternalIdentityClaimResponseV1Schema, SessionLookupByTagsRequestV2Schema, SessionLookupByTagsResponseV2Schema, V2SessionByIdResponseSchema, V2SessionListResponseSchema, V2SessionMessageResponseSchema, type SessionExternalIdentityClaimConflictV1, type SessionExternalIdentityClaimResponseV1 } from '@happier-dev/protocol/sessions/control/contract';
import {
  AdmittedSessionBrowserPolicyV1Schema,
  SESSION_BROWSER_POLICY_PROJECTION,
  type AdmittedSessionBrowserPolicyV1,
} from '@happier-dev/protocol/sessions/access/sessionBrowserAccessV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SessionMetadataActiveConflictV1Reader, SessionMetadataInactiveModelIntentPatchSuccessV1Reader, SessionMetadataInactiveModelIntentVersionConflictV1Reader, SessionMetadataTuplePatchSuccessV1Reader, SessionMetadataVersionConflictV1Reader } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionMetadataPublisherPreconditionV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionAgentTransitionDividerPayload } from '@/session/agentTransition/sessionAgentTransitionCutoverPayload';
import { buildSessionOrganizationAssignmentSnapshotHttpRequestV1, SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { normalizeSessionCreationOrganizationPlacementV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SessionListQueryResponseV1Schema, SessionCurrentProjectionRecordV1Schema,
  SessionRuntimeManagedSubtreeListResponseV1Schema, SessionRuntimeManagedSubtreeSnapshotRecordV1Schema,
  type SessionRuntimeManagedSubtreeListResponseV1 } from '@happier-dev/protocol/sessions/listing/response';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema,
  type SessionReadBatchResponseV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { OperationUpdateRequiredV1AnswerSchema, type OperationUpdateRequiredV1 } from '@happier-dev/protocol/compat/operationUpdateRequiredV1';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { SessionListUnavailableQueryV1AnswerSchema, buildSessionListServerQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import { readSessionOrganizationBatchResponseV1, type SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { listSessionFollowSourcesAnswer, SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { SessionManagerSetActionInputV1Schema, SessionManagerSetResultV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { SessionTeamCredentialBindingIntentListV1, SessionTeamCredentialBindingMetadataPatchV1, SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams';

import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createAuthenticationHttpStatusError, createHttpStatusError, HttpStatusError, isAuthenticationStatus, readHomeGatewayPageError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import {
  buildCurrentAccountStoredContentCompatibilityHttpHeaders,
  readCliClientUpgradeRequired,
} from '@/api/clientCompatibility/cliClientCompatibility';
import {
  resolveSessionSnapshotRequestPurpose,
  resolveSessionSnapshotRequestCoalescingReason,
  type SessionSnapshotRefreshReason,
} from '@/api/session/sessionSnapshotRefreshReason';
import { configuration } from '@/configuration';
import type { SessionDirectTeamModelCommitV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectTeamModelGrantV1';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { SessionDetailInvalidResponseError } from './sessionDetailInvalidResponse';

export type RawSessionRecord = V2SessionByIdResponse['session'];

/**
 * Personal organization writes (pin, attention standing) use the Account HTTP owner, without waking
 * a Session host. The Action row's transport binds the one batch route; each Session keeps its own
 * result, so only route-level refusals become a failure here.
 */
export async function applySessionOrganizationBatch(params: Readonly<{
  token: string;
  actionId: 'session.organization.pin.set' | 'session.attention.set';
  input: Readonly<Record<string, unknown>> & Readonly<{ sessionIds: readonly string[] }>;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: string; path: string; body: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<SessionOrganizationBatchResponseV1 | ActionCredentialScopeDeniedFailureV1 | Readonly<{
  ok: false; errorCode: 'unsupported_action'; error: string;
}>> {
  const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
  const spec = getActionSpec(params.actionId);
  const { method, path, body } = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input: params.input });
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method, path, body })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.request({ method, url: `${resolveServerHttpBaseUrl()}${path}`, data: body,
    headers: { ...authorizationHeaders, 'Content-Type': 'application/json' },
    ...(params.signal ? { signal: params.signal } : {}),
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, response.data);
  if (scopeDenial) return scopeDenial;
  if (response.status === 404) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
  const result = readSessionOrganizationBatchResponseV1(params.input.sessionIds, response.data);
  if (!result) throw new Error('Unexpected Session organization batch response shape');
  return result;
}

/** The level on a Session's link to its lead, or null when this Home doesn't give one. */
export async function readSessionManagerPolicy(params: Readonly<{ token: string; sessionId: string }>): Promise<FollowPolicyV1 | null> {
  const path = SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.followers.replace(':sourceSessionId', encodeSessionIdPathSegment(params.sessionId));
  const response = await axios.get(`${resolveServerHttpBaseUrl()}${path}`, {
    headers: { Authorization: `Bearer ${params.token}` },
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  const sources = response.status === 200
    ? listSessionFollowSourcesAnswer.safeParse(response.data) : null;
  return sources?.data?.sources.find(link => link.relation === 'manager')?.policy ?? null;
}

export async function setSessionManager(params: SessionManagerSetActionInputV1 & Readonly<{
  token: string;
  setByAnotherPerson?: true;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'POST'; path: string; body: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<SessionManagerSetResultV1 | ActionCredentialScopeDeniedFailureV1> {
  const request = SessionManagerSetActionInputV1Schema.parse({
    sessionId: params.sessionId, managerSessionId: params.managerSessionId, expectedManagerSessionId: params.expectedManagerSessionId,
  });
  const path = `/v1/sessions/${encodeSessionIdPathSegment(request.sessionId)}/manager`;
  const body = { managerSessionId: request.managerSessionId, expectedManagerSessionId: request.expectedManagerSessionId,
    ...(params.setByAnotherPerson ? { setByAnotherPerson: true } : {}) };
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method: 'POST', path, body })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.post(`${resolveServerHttpBaseUrl()}${path}`, body, {
    headers: { ...authorizationHeaders, 'Content-Type': 'application/json' },
    ...(params.signal ? { signal: params.signal } : {}),
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, response.data);
  if (scopeDenial) return scopeDenial;
  const result = answerReader(SessionManagerSetResultV1Schema).safeParse(response.data);
  if (result.success) {
    const expectedStatus = result.data.ok ? 200 : result.data.error === 'manager_cycle' ? 400
      : result.data.error === 'manager_cas_conflict' ? 409 : 403;
    if (response.status !== expectedStatus) throwUnexpectedStatusError(path, response.status);
    if (result.data.ok && (result.data.sessionId !== request.sessionId || result.data.managerSessionId !== request.managerSessionId)) {
      throw new Error('Unexpected manager attachment response');
    }
    return result.data;
  }
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
  throw new Error('Unexpected manager response shape');
}
/** Opened-list consumers require full snapshots; compact wire rows have a separate type. */
export type RawSessionListRow = RawSessionRecord;
export type RawCompactSessionListRow = V2SessionListResponse['sessions'][number];
export type SessionLookupByTagsHttpResult =
  | Readonly<{
      state: 'available';
      tags: readonly string[];
      sessions: SessionLookupByTagsResponseV2['sessions'];
      /** Present when the lookup asked to match recorded external identities. */
      externalIdentities?: NonNullable<SessionLookupByTagsResponseV2['externalIdentities']>;
    }>
  | Readonly<{ state: 'unavailable' }>;

export async function fetchSessionTurnsProjection(params: Readonly<{
  token: string;
  sessionId: string;
  projection?: 'externalShareableV1';
  recentCommittedTurns?: number;
  turnIds?: readonly string[];
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'GET'; path: string }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>): Promise<SessionTurnsProjectionV1 | null> {
  const resourcePath = `/v1/sessions/${encodeSessionIdPathSegment(params.sessionId)}/turns`;
  const query = new URLSearchParams();
  if (params.projection) query.set('projection', params.projection);
  if (params.recentCommittedTurns !== undefined) query.set('recentCommittedTurns', String(params.recentCommittedTurns));
  for (const turnId of params.turnIds ?? []) query.append('turnIds', turnId);
  const search = query.toString();
  const path = search ? `${resourcePath}?${search}` : resourcePath;
  const authorizationHeaders = await params.resolveAuthorizationHeaders?.({ method: 'GET', path })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.get(`${resolveServerHttpBaseUrl()}${path}`, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      ...authorizationHeaders,
      'Content-Type': 'application/json',
    },
    ...(params.signal ? { signal: params.signal } : {}),
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  if (response.status === 404) return null;
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status < 200 || response.status >= 300) {
    throwUnexpectedStatusError(resourcePath, response.status, response.data);
  }
  const parsed = answerReader(SessionTurnsProjectionV1Schema).safeParse(response.data);
  return parsed.success && parsed.data.sessionId === params.sessionId ? parsed.data : null;
}

function parseOrThrow<T>(schema: { safeParse: (value: unknown) => { success: boolean; data?: T } }, payload: unknown, message: string): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success || !parsed.data) {
    throw new Error(message);
  }
  return parsed.data;
}

/** Reads what the Home answers; `parseOrThrow` alone is for what this client sends. */
function parseAnswerOrThrow<T extends z.ZodMiniType>(schema: T, payload: unknown, message: string): z.output<T> {
  return parseOrThrow<z.output<T>>(answerReader(schema), payload, message);
}

function encodeSessionIdPathSegment(sessionId: string): string {
  return encodeURIComponent(String(sessionId ?? ''));
}

/** The one Session detail GET path: the reader requests it and callers that sign before reading sign it. */
export function sessionDetailRequestPath(sessionId: string, accessProjectionVersion: 1 | undefined,
  projection?: typeof SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION | typeof SESSION_DETAIL_FINISHED_TURN_PROJECTION,
  peerWakeVersion?: 1, finishedPerson?: true): string {
  const queryParams = [
    ...(accessProjectionVersion === 1 ? ['accessProjectionVersion=1'] : []),
    ...(projection ? [`projection=${projection}`] : []),
    ...(peerWakeVersion === 1 ? ['peerWake=1'] : []),
    ...(finishedPerson ? ['finishedPerson=1'] : []),
  ];
  const query = queryParams.length > 0 ? `?${queryParams.join('&')}` : '';
  return `/v2/sessions/${encodeSessionIdPathSegment(sessionId)}${query}`;
}

export async function fetchAdmittedSessionBrowserPolicy(params: Readonly<{
  token: string;
  sessionId: string;
  serverHttpBaseUrl: string;
  signal: AbortSignal;
}>): Promise<AdmittedSessionBrowserPolicyV1 | null> {
  const path = `/v2/sessions/${encodeSessionIdPathSegment(params.sessionId)}`;
  const response = await axios.get<unknown>(`${normalizeServerHttpBaseUrl(params.serverHttpBaseUrl)}${path}`, {
    headers: { Authorization: `Bearer ${params.token}` },
    params: { projection: SESSION_BROWSER_POLICY_PROJECTION },
    signal: params.signal,
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status === 404) return null;
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
  const projected = AdmittedSessionBrowserPolicyV1Schema.safeParse(response.data);
  return projected.success && projected.data.sessionId === params.sessionId ? projected.data : null;
}

function throwAuthenticationStatusError(status: 401 | 403, body: unknown): never {
  throw createAuthenticationHttpStatusError(status, `Unauthorized (${status})`, body);
}

function throwUnexpectedStatusError(path: string, status: number, body?: unknown, retryAfterMs?: number): never {
  const error = createHttpStatusError(status, `Unexpected status from ${path}: ${status}`, readServerRefusalCode(body) ?? undefined);
  throw retryAfterMs === undefined ? error : Object.assign(error, { retryAfterMs });
}

class SessionListQueryHttpError extends HttpStatusError {
  readonly retryable = false;

  constructor(
    readonly code: SessionListUnavailableQueryV1['code'],
    readonly details: SessionListUnavailableQueryV1,
  ) {
    super(404, code);
    this.name = 'SessionListQueryHttpError';
  }
}

type SessionByIdHttpResponse = AxiosResponse<unknown>;

const CurrentSessionByIdResponseSchema = lazyZodSchema(() => z.safeExtend(V2SessionByIdResponseSchema, {
  session: SessionCurrentProjectionRecordV1Schema,
}));

function parseSessionDetailSchema<T>(schema: z.ZodMiniType<T>, payload: unknown, schemaName: SessionDetailInvalidResponseError['schema']): T {
  const parsed = answerReader(schema).safeParse(payload);
  if (!parsed.success) {
    throw new SessionDetailInvalidResponseError(schemaName, parsed.error.issues);
  }
  return parsed.data;
}

function throwSessionDetailProjectionUnavailable(): never {
  throw createHttpStatusError(
    404,
    'The server does not provide the requested /v2/sessions current detail projection',
    'session_detail_projection_unavailable',
  );
}

function parseSessionByIdResponse(
  payload: unknown,
  expectedSessionId: string,
  accessProjectionVersion: 1 | undefined,
): V2SessionByIdResponse {
  const current = accessProjectionVersion === 1 ? answerReader(CurrentSessionByIdResponseSchema).safeParse(payload) : undefined;
  const result = current?.success
    ? current.data
    : parseSessionDetailSchema(V2SessionByIdResponseSchema, payload, 'v2_session_detail');
  if (result.session.id !== expectedSessionId) {
    throw new SessionDetailInvalidResponseError('v2_session_detail', [{
      code: 'custom', path: ['session', 'id'], message: 'Session identity does not match request',
    }]);
  }
  if (current?.success === false) {
    // The released envelope passed, so only projection-specific issues remain.
    throw new SessionDetailInvalidResponseError(
      'current_access_projection_v1',
      current.error.issues.map(issue => ({ ...issue, path: issue.path.slice(1) })),
    );
  }
  return result;
}

/**
 * Selects the current detail projection only from the feature snapshot already bound to the
 * request's exact Home. Missing, malformed and unsupported snapshots retain the released bare
 * owner/direct request; this helper never probes or consults ambient active-Home state.
 */
export function resolveSessionDetailAccessProjectionVersion(params: Readonly<{
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  env?: NodeJS.ProcessEnv;
}>): 1 | undefined {
  if (!params.serverFeaturesSnapshot) return undefined;
  return resolveCliFeatureDecision({
    featureId: 'sharing.session',
    env: params.env,
    serverSnapshot: params.serverFeaturesSnapshot,
  }).state === 'enabled'
    ? 1
    : undefined;
}

function resolveRequestedSessionDetailAccessProjectionVersion(params: Readonly<{
  accessProjectionVersion?: 1;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>): 1 | undefined {
  return params.accessProjectionVersion
    ?? resolveSessionDetailAccessProjectionVersion({
      ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
    });
}

const REQUEST_ORIGIN = {
  owner: 'session-detail', purpose: 'read-session-detail',
  callSite: 'session/transport/http/sessionsHttp.ts#getSessionByIdResponse',
} satisfies RequestOriginDeclaration;

// Share only outstanding requests, never a completed Session snapshot.
const sessionByIdInFlightRequests = new AsyncTtlCache<never>({ successTtlMs: 0, errorTtlMs: 0 });

function sessionLookupCancelled(): Error {
  const error = new Error('Session lookup was cancelled');
  error.name = 'AbortError';
  return error;
}

function buildSessionByIdInFlightKey(params: Readonly<{
  serverUrl: string;
  token: string;
  /** The Session detail path with its query (access projection version and record projection): each selects a different body. */
  requestPath: string;
  requestPurpose: string;
  includeManagedSessionCapacity?: true;
  timeoutMs: number;
}>): string {
  return [
    params.serverUrl,
    params.token,
    params.requestPath,
    params.requestPurpose,
    params.includeManagedSessionCapacity ? 'managed-session-capacity' : '',
    String(params.timeoutMs),
  ].join('\u0000');
}

async function getSessionByIdResponse(params: Readonly<{
  token: string;
  authorizationHeaders?: Readonly<Record<string, string>>;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET'; path: string;
  }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  sessionId: string;
  serverUrl?: string;
  reason: SessionSnapshotRefreshReason;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  accessProjectionVersion: 1 | undefined;
  requireFreshRead?: boolean;
  projection?: typeof SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION | typeof SESSION_DETAIL_FINISHED_TURN_PROJECTION;
  peerWakeVersion?: 1;
  finishedPerson?: true;
  includeManagedSessionCapacity?: true;
}>): Promise<SessionByIdHttpResponse> {
  const serverUrl = params.serverUrl ?? resolveServerHttpBaseUrl();
  const requestPath = sessionDetailRequestPath(params.sessionId, params.accessProjectionVersion, params.projection, params.peerWakeVersion, params.finishedPerson);
  const sessionDetailUrl = `${serverUrl}${requestPath}`;
  // Scoped runners reuse a proof for the exact detail URL signed at attach.
  const projectionHeaders = params.includeManagedSessionCapacity ? { [SESSION_DETAIL_MANAGED_CAPACITY_HEADER]: '1' } : {};
  const resolvedAuthorizationHeaders = await params.resolveAuthorizationHeaders?.({ method: 'GET', path: requestPath })
    ?? (params.resolveAuthorizationHeaders ? null : params.authorizationHeaders);
  if (params.resolveAuthorizationHeaders && !resolvedAuthorizationHeaders) {
    throw createExternalActionHeaderRefusalError();
  }
  const requestPurpose = resolveSessionSnapshotRequestPurpose(params.reason);
  const deadlineRemainingMs = params.deadlineAtMs === undefined
    ? null
    : Math.floor(params.deadlineAtMs - Date.now());
  if (params.signal?.aborted || (deadlineRemainingMs !== null && deadlineRemainingMs <= 0)) {
    throw sessionLookupCancelled();
  }
  if (resolvedAuthorizationHeaders || deadlineRemainingMs !== null || params.requireFreshRead) {
    return await axios.get(sessionDetailUrl, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...(resolvedAuthorizationHeaders ?? { Authorization: `Bearer ${params.token}` }),
        ...projectionHeaders,
        'Content-Type': 'application/json',
        'X-Happier-Request-Purpose': requestPurpose,
        ...requestOriginHeaders({ ...REQUEST_ORIGIN, purpose: requestPurpose }),
      },
      ...(params.signal ? { signal: params.signal } : {}),
      timeout: deadlineRemainingMs
        ?? configuration.sessionControlHttpTimeoutMs,
      validateStatus: () => true,
    });
  }
  const timeoutMs = configuration.sessionControlHttpTimeoutMs;
  const key = buildSessionByIdInFlightKey({
    serverUrl,
    token: params.token,
    requestPath,
    requestPurpose: resolveSessionSnapshotRequestPurpose(resolveSessionSnapshotRequestCoalescingReason(params.reason)),
    includeManagedSessionCapacity: params.includeManagedSessionCapacity,
    timeoutMs,
  });
  return await sessionByIdInFlightRequests.runDedupe<SessionByIdHttpResponse>(key, ({ signal }) => axios.get(sessionDetailUrl, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.token}`,
      ...projectionHeaders,
      'Content-Type': 'application/json',
      'X-Happier-Request-Purpose': requestPurpose,
      ...requestOriginHeaders({ ...REQUEST_ORIGIN, purpose: requestPurpose }),
    },
    signal,
    timeout: timeoutMs,
    validateStatus: () => true,
  }), { signal: params.signal }).catch((error: unknown) => {
    if (params.signal?.aborted && error === params.signal.reason) throw sessionLookupCancelled();
    throw error;
  });
}

type SessionByIdRequest = Readonly<{
  token: string;
  authorizationHeaders?: Readonly<Record<string, string>>;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET'; path: string;
  }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  sessionId: string;
  serverUrl?: string;
  reason: SessionSnapshotRefreshReason;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  supervisor?: ManagedConnectionSupervisor | null;
  /** Opt in to waiting for a Home Retry-After within this caller lifetime. */
  waitForRateLimit?: AbortSignal;
  /** Acquire the caller's concurrency slot for one request attempt. */
  runAttempt?: <T>(attempt: () => Promise<T>) => Promise<T>;
  /** Existing connection cadence for the current publisher's startup detail read. */
  publisherOutagePollIntervalMs?: number;
  /** Start this request even when a detail read from before the caller's observation is in flight. */
  requireFreshRead?: boolean;
  /** Require the complete current projection; unsupported Homes fail rather than falling back. */
  accessProjectionVersion?: 1;
  /** Exact Home snapshot already owned by the caller's runtime/connection; never fetched here. */
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  /** The Session runner's snapshot reads only shared Session state. */
  projection?: typeof SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION | typeof SESSION_DETAIL_FINISHED_TURN_PROJECTION;
  peerWakeVersion?: 1;
  finishedPerson?: true;
  includeManagedSessionCapacity?: true;
  /** Another person's Session running here: its start signed this exact read, which returns the runner's snapshot. */
  sessionDetailProof?: Readonly<Record<string, string>>;
}>;

async function readSessionByIdPayloadOnce(params: SessionByIdRequest, onHttpRefusal?: (status: number) => void) {
  const accessProjectionVersion = resolveRequestedSessionDetailAccessProjectionVersion(params);
  const response = await getSessionByIdResponse({ ...params, accessProjectionVersion });
  if (response.status !== 200) onHttpRefusal?.(response.status);

  if (response.status === 404) {
    if (
      accessProjectionVersion === 1
      && looksLikeMissingV2SessionRoute404(response.data, params.sessionId)
    ) {
      throwSessionDetailProjectionUnavailable();
    }
    return null;
  }
  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status === 426) {
    const upgradeRequired = readCliClientUpgradeRequired(response.data);
    if (
      upgradeRequired?.requirement
      && 'kind' in upgradeRequired.requirement
      && upgradeRequired.requirement.kind === 'account-stored-content'
    ) {
      throw Object.assign(
        new Error('Session access requires a stored-content-compatible server'),
        {
          code: 'client-upgrade-required' as const,
          retryable: false as const,
          requirement: upgradeRequired.requirement,
        },
      );
    }
  }
  if (response.status !== 200) {
    const gateway = readHomeGatewayPageError(response.status, response.data);
    const retryAfterMs = gateway || response.status === 429 || params.publisherOutagePollIntervalMs !== undefined
      ? classifyServerEndpointError({ response }).retryAfterMs
      : undefined;
    if (gateway) throw retryAfterMs === undefined ? gateway : Object.assign(gateway, { retryAfterMs });
    throwUnexpectedStatusError(`/v2/sessions/${params.sessionId}`, response.status, response.data, retryAfterMs);
  }

  return parseSessionByIdResponse(response.data, params.sessionId, accessProjectionVersion);
}

async function readSessionByIdPayload(params: SessionByIdRequest, onHttpRefusal?: (status: number) => void) {
  const signal = params.waitForRateLimit ?? params.signal;
  const request = () => readSessionByIdPayloadOnce({ ...params, signal }, onHttpRefusal);
  const supervisedAttempt = () => params.supervisor
    ? runSupervisedRequest({ supervisor: params.supervisor, requireOnline: false, request })
    : request();
  const attempt = () => params.runAttempt ? params.runAttempt(supervisedAttempt) : supervisedAttempt();
  if (!signal || (!params.waitForRateLimit && params.publisherOutagePollIntervalMs === undefined)) return await attempt();
  return await retryHomeOperation({
    signal,
    deadlineMs: params.deadlineAtMs,
    pollIntervalMs: params.publisherOutagePollIntervalMs,
    shouldRetry: failure => failure.kind === 'rate_limited'
      ? params.waitForRateLimit !== undefined && failure.retryAfterMs !== undefined
      : params.publisherOutagePollIntervalMs !== undefined
        && (failure.statusCode === 503 || failure.kind === 'network' || failure.kind === 'timeout'),
  }, attempt);
}

export async function fetchSessionById(params: SessionByIdRequest): Promise<RawSessionRecord | null> {
  const { sessionDetailProof, token, sessionId, reason, signal, deadlineAtMs, supervisor, runAttempt, waitForRateLimit, includeManagedSessionCapacity } = params;
  if (!sessionDetailProof) return (await readSessionByIdPayload(params))?.session ?? null;
  const result = await fetchRestrictedSessionAttachDetail({ token, sessionId, reason, signal, deadlineAtMs, supervisor, runAttempt, waitForRateLimit,
    includeManagedSessionCapacity, resolveAuthorizationHeaders: () => sessionDetailProof });
  return result?.session ?? null;
}

/** Read the exact Session and installation envelope under the installed Restricted bearer. */
export async function fetchRestrictedSessionAttachDetail(params: Pick<SessionByIdRequest,
  'token' | 'sessionId' | 'reason' | 'resolveAuthorizationHeaders' | 'signal' | 'deadlineAtMs' | 'supervisor' | 'runAttempt' | 'waitForRateLimit' | 'includeManagedSessionCapacity'> & Readonly<{
  onHttpRefusal?: (status: number) => void;
}>): Promise<Readonly<{
  session: RawSessionRecord;
  machineEnvelope: NonNullable<V2SessionByIdResponse['accessKey']>['machineEnvelope'];
  runtimeAdmitted: boolean;
  /** The person's role on this Machine now, told for a stopped Session. */
  machineRole?: MachineAccessRoleV1;
}> | null> {
  const { resolveAuthorizationHeaders, onHttpRefusal, ...request } = params;
  const result = await readSessionByIdPayload({
    ...request,
    ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: async (target) => {
      const proof = await resolveAuthorizationHeaders(target);
      return proof ? { ...proof, Authorization: `Bearer ${params.token}` } : null;
    } } : {}),
  }, onHttpRefusal);
  if (!result) return null;
  if (!result.accessKey || result.session.dataEncryptionKey !== null) {
    throw new SessionDetailInvalidResponseError('v2_session_detail', [{
      code: 'custom',
      path: result.accessKey ? ['session', 'dataEncryptionKey'] : ['accessKey'],
      message: 'Restricted Session detail must carry only the installation envelope',
    }]);
  }
  const admission = result.restrictedRuntimeAdmission;
  const runtimeAdmitted = Boolean(resolveAuthorizationHeaders && admission && typeof admission === 'object'
    && 'v' in admission && admission.v === 1);
  // An admitted runtime read omits the binding when the Home records no Team model.
  const session = runtimeAdmitted && result.session.acceptedTeamCredentialBinding === undefined
    ? { ...result.session, acceptedTeamCredentialBinding: null }
    : result.session;
  return { session, machineEnvelope: result.accessKey.machineEnvelope, runtimeAdmitted,
    ...(runtimeAdmitted && admission?.machineRole ? { machineRole: admission.machineRole } : {}) };
}

export async function lookupSessionsByTags(params: Readonly<{
  token: string;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'POST'; path: string; body: unknown;
  }>) => Readonly<Record<string, string>> | null;
  tags: readonly string[];
  /** Also match recorded external identities (0.3 servers); rows then carry `externalIdentities`. */
  matchExternalIdentity?: true;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  homeReadConnection?: HomeReadConnection;
}>): Promise<SessionLookupByTagsHttpResult> {
  const request = parseOrThrow(
    SessionLookupByTagsRequestV2Schema,
    { tags: [...params.tags], ...(params.matchExternalIdentity ? { matchExternalIdentity: true } : {}) },
    'Invalid /v2/sessions/lookup-by-tags request',
  );
  const remainingMs = params.deadlineAtMs === undefined
    ? configuration.sessionControlHttpTimeoutMs
    : Math.floor(params.deadlineAtMs - Date.now());
  if (params.signal?.aborted || remainingMs <= 0) {
    const error = new Error('Session lookup by tags was cancelled');
    error.name = 'AbortError';
    throw error;
  }

  const path = '/v2/sessions/lookup-by-tags';
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({
    method: 'POST', path, body: request,
  }) ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, async () => {
    const answer = await axios.post(
      `${resolveServerHttpBaseUrl()}${path}`,
      request,
      {
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          ...authorizationHeaders,
          'Content-Type': 'application/json',
        },
        ...(params.signal ? { signal: params.signal } : {}),
        timeout: remainingMs,
        validateStatus: () => true,
      },
    );
    if (answer.status === 404 && looksLikeMissingSessionLookupByTagsRoute404(answer.data)) return answer;
    if (isAuthenticationStatus(answer.status)) throwAuthenticationStatusError(answer.status, answer.data);
    if (answer.status !== 200) throwUnexpectedStatusError(path, answer.status, answer.data);
    return answer;
  });
  if (response.status === 404) return { state: 'unavailable' };
  const parsed = parseAnswerOrThrow(
    SessionLookupByTagsResponseV2Schema,
    response.data,
    'Unexpected /v2/sessions/lookup-by-tags response shape',
  );
  // Absent means a tag-only answer (rows matched by creation tag, no recorded
  // identity known); present must describe exactly the returned rows.
  if (
    parsed.externalIdentities
    && (
      parsed.externalIdentities.length !== parsed.sessions.length
      || parsed.externalIdentities.some((identity, index) => identity.sessionId !== parsed.sessions[index]!.id)
    )
  ) {
    throw new Error('Unexpected /v2/sessions/lookup-by-tags external identity projection');
  }
  return {
    state: 'available',
    tags: request.tags,
    sessions: parsed.sessions,
    ...(parsed.externalIdentities ? { externalIdentities: parsed.externalIdentities } : {}),
  };
}

export type SessionExternalIdentityClaimHttpResult =
  | Readonly<{ status: SessionExternalIdentityClaimResponseV1['externalIdentity']; externalIdentityTag: string }>
  | Readonly<{ status: 'conflict'; reason: SessionExternalIdentityClaimConflictV1['reason'] }>;

/**
 * Records a Session's external identity through the Session PATCH owner. The
 * server answers a typed conflict instead of taking another Session's
 * identity, and with `keepExisting` returns the identity this Session holds.
 */
export async function claimSessionExternalIdentity(params: Readonly<{
  token: string;
  sessionId: string;
  externalIdentityTag: string;
  keepExisting?: true;
  signal?: AbortSignal;
}>): Promise<SessionExternalIdentityClaimHttpResult> {
  const body = parseOrThrow(
    SessionExternalIdentityClaimRequestV1Schema,
    { externalIdentityTag: params.externalIdentityTag, ...(params.keepExisting ? { keepExisting: true } : {}) },
    'Invalid Session external identity claim',
  );
  const path = `/v2/sessions/${encodeSessionIdPathSegment(params.sessionId)}`;
  const response = await axios.patch(`${resolveServerHttpBaseUrl()}${path}`, body, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    timeout: configuration.sessionControlHttpTimeoutMs,
    ...(params.signal ? { signal: params.signal } : {}),
    validateStatus: () => true,
  });
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status === 409) {
    const conflict = SessionExternalIdentityClaimConflictV1Schema.safeParse(response.data);
    if (conflict.success) return { status: 'conflict', reason: conflict.data.reason };
  }
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
  const claimed = parseAnswerOrThrow(
    SessionExternalIdentityClaimResponseV1Schema,
    response.data,
    'Unexpected Session external identity claim response',
  );
  return { status: claimed.externalIdentity, externalIdentityTag: claimed.externalIdentityTag };
}

/**
 * Reads the mutable presentation placement for an already-created Session.
 * Immutable creation correspondence is deliberately not consulted here:
 * organization edits remain valid after a create-or-rejoin winner is chosen.
 */
export async function fetchSessionOrganizationPlacement(params: Readonly<{
  token: string;
  sessionId: string;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  resolveAuthorizationHeaders?: SessionOrganizationPlacementsHttpParams['resolveAuthorizationHeaders'];
}>): Promise<SessionOrganizationPlacementV1> {
  const sessionId = params.sessionId.trim();
  if (!sessionId) {
    throw new Error('Session organization placement requires a Session id');
  }
  const placements = await fetchSessionOrganizationPlacements({ ...params, sessionIds: [sessionId] });
  return placements.get(sessionId)!;
}

type SessionOrganizationPlacementsHttpParams = Readonly<{
  token: string;
  sessionIds: readonly string[];
  signal?: AbortSignal;
  deadlineAtMs?: number;
  serverHttpBaseUrl?: string;
  resolveAuthorizationHeaders?: (request: ReturnType<typeof buildSessionOrganizationAssignmentSnapshotHttpRequestV1>) => Readonly<Record<string, string>> | null;
}>;

type SessionOrganizationPlacementBatch =
  | Readonly<{ ok: true; placements: ReadonlyMap<string, SessionOrganizationPlacementV1> }>
  | Readonly<{ ok: false; error: unknown }>;

/** One assignment transport; optional list facts retain successful batches when another is unavailable. */
export async function* fetchSessionOrganizationPlacementBatches(
  params: SessionOrganizationPlacementsHttpParams,
): AsyncGenerator<SessionOrganizationPlacementBatch> {
  const sessionIds = [...new Set(params.sessionIds.map(id => id.trim()).filter(Boolean))];
  for (let offset = 0; offset < sessionIds.length; offset += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
    const remainingMs = params.deadlineAtMs === undefined
      ? configuration.sessionControlHttpTimeoutMs
      : Math.floor(params.deadlineAtMs - Date.now());
    if (params.signal?.aborted || remainingMs <= 0) {
      const error = new Error('Session organization placement lookup was cancelled');
      error.name = 'AbortError';
      throw error;
    }
    try {
      const ids = sessionIds.slice(offset, offset + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS);
      const request = buildSessionOrganizationAssignmentSnapshotHttpRequestV1(ids);
      const authorizationHeaders = params.resolveAuthorizationHeaders
        ? params.resolveAuthorizationHeaders(request) : { Authorization: `Bearer ${params.token}` };
      if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
      const response = await axios.get(`${params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${request.path}`, {
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          ...authorizationHeaders,
          'Content-Type': 'application/json',
        },
        ...(params.signal ? { signal: params.signal } : {}),
        timeout: remainingMs,
        validateStatus: () => true,
      });
      if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
      if (response.status !== 200) throwUnexpectedStatusError(request.path, response.status);
      const snapshot = parseAnswerOrThrow(SessionOrganizationSnapshotResponseSchema, response.data,
        'Unexpected /v2/session-organization response shape').snapshot;
      const folders = new Map<string, string>();
      for (const assignment of snapshot.folderAssignments) {
        if (folders.has(assignment.sessionId)) throw new Error('Unexpected duplicate Session organization placement assignments');
        folders.set(assignment.sessionId, assignment.folderId);
      }
      const tags = new Map<string, string[]>();
      for (const assignment of snapshot.tagAssignments) {
        if (tags.has(assignment.sessionId)) throw new Error('Unexpected duplicate Session organization placement assignments');
        tags.set(assignment.sessionId, assignment.tagIds);
      }
      yield { ok: true, placements: new Map(ids.map(sessionId => [sessionId, normalizeSessionCreationOrganizationPlacementV1({
        folderId: folders.get(sessionId) ?? null, tagIds: tags.get(sessionId) ?? [],
      })])) };
    } catch (error) {
      params.signal?.throwIfAborted();
      yield { ok: false, error };
    }
  }
}

/** The Account's active Folder definitions, still sealed; the caller opens them with its display host. */
export async function fetchSessionOrganizationFolders(params: Readonly<{ token: string; signal?: AbortSignal }>) {
  const path = '/v2/session-organization?includeTags=false&includeLabels=false';
  const response = await axios.get(`${resolveServerHttpBaseUrl()}${path}`, {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${params.token}` },
    ...(params.signal ? { signal: params.signal } : {}),
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
  return parseAnswerOrThrow(SessionOrganizationSnapshotResponseSchema, response.data,
    'Unexpected /v2/session-organization response shape').snapshot.folders;
}

/** Strict reads require every requested assignment batch to be available. */
export async function fetchSessionOrganizationPlacements(
  params: SessionOrganizationPlacementsHttpParams,
): Promise<ReadonlyMap<string, SessionOrganizationPlacementV1>> {
  const placements = new Map<string, SessionOrganizationPlacementV1>();
  for await (const batch of fetchSessionOrganizationPlacementBatches(params)) {
    if (!batch.ok) throw batch.error;
    for (const [sessionId, placement] of batch.placements) placements.set(sessionId, placement);
  }
  return placements;
}

function looksLikeMissingSessionLookupByTagsRoute404(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  const statusCode = record.statusCode;
  const error = record.error;
  const message = typeof record.message === 'string' ? record.message : '';
  return statusCode === 404
    && error === 'Not Found'
    && message === 'Route POST:/v2/sessions/lookup-by-tags not found';
}

function looksLikeMissingV2SessionRoute404(data: unknown, sessionId: string): boolean {
  if (!data || typeof data !== 'object') return false;
  const anyData = data as any;
  const error = typeof anyData.error === 'string' ? anyData.error : '';
  const path = typeof anyData.path === 'string' ? anyData.path : '';
  const message = typeof anyData.message === 'string' ? anyData.message : '';
  if (error !== 'Not found') return false;
  const rawNeedle = `/v2/sessions/${sessionId}`;
  const encodedNeedle = `/v2/sessions/${encodeSessionIdPathSegment(sessionId)}`;
  return (
    (path && (path.includes(rawNeedle) || path.includes(encodedNeedle)))
    || (message && (message.includes(rawNeedle) || message.includes(encodedNeedle)))
  );
}

export { fetchSessionById as fetchSessionByIdCompat };

export async function patchSessionMetadata(params: Readonly<{
  token: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'PATCH'; path: string; body: unknown;
  }>) => Readonly<Record<string, string>> | null;
  sessionId: string;
  ciphertext: string;
  expectedVersion: number;
  sessionExpectation?: SessionMetadataInactiveModelIntentExpectationV1;
}>): Promise<
  | Readonly<{ success: true; version: number }>
  | Readonly<{ success: false; error: 'session_active' }>
  | Readonly<{ success: false; error: 'version-mismatch'; current: { version: number; value: string | null } }>
> {
  const serverUrl = resolveServerHttpBaseUrl();
  const encodedSessionId = encodeSessionIdPathSegment(params.sessionId);
  const metadata = {
    ciphertext: params.ciphertext,
    expectedVersion: params.expectedVersion,
  };
  const requestBody = params.sessionExpectation
    ? {
        inactiveModelIntent: {
          metadata,
          sessionExpectation: params.sessionExpectation,
        },
      } satisfies SessionMetadataInactiveModelIntentPatchV1
    : { metadata };
  const path = `/v2/sessions/${encodedSessionId}`;
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({
    method: 'PATCH', path, body: requestBody,
  }) ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.patch(
    `${serverUrl}${path}`,
    requestBody,
    {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        'Content-Type': 'application/json',
      },
      // The metadata mutation/currentness owner governs this operation, including
      // Stop intent and retirement. A transport cutoff cannot shorten its lifetime.
      timeout: 0,
      ...(params.signal ? { signal: params.signal } : {}),
      validateStatus: () => true,
    },
  );

  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status === 404) {
    const error = new Error('Session not found');
    (error as { code?: string }).code = 'session_not_found';
    throw error;
  }
  if (response.status === 400 && params.sessionExpectation) {
    throw Object.assign(
      new Error(
        'Inactive Session model intent requires a compatible server',
      ),
      {
        code: 'metadata_privacy_upgrade_required' as const,
        retryable: false as const,
      },
    );
  }
  if (response.status === 409) {
    const activeConflict =
      SessionMetadataActiveConflictV1Reader.safeParse(response.data);
    if (activeConflict.success) {
      return {
        success: false,
        error: 'session_active',
      };
    }
    throwUnexpectedStatusError(`/v2/sessions/${params.sessionId}`, 409);
  }
  if (response.status !== 200) {
    throwUnexpectedStatusError(`/v2/sessions/${params.sessionId}`, response.status);
  }

  const data = response.data;
  if (params.sessionExpectation) {
    const success =
      SessionMetadataInactiveModelIntentPatchSuccessV1Reader.safeParse(data);
    if (success.success) {
      return {
        success: true,
        version: success.data.metadata.version,
      };
    }
    const conflict =
      SessionMetadataInactiveModelIntentVersionConflictV1Reader.safeParse(
        data,
      );
    if (conflict.success) {
      return {
        success: false,
        error: 'version-mismatch',
        current: conflict.data.metadata,
      };
    }
    throw new Error(
      `Unexpected /v2/sessions/${params.sessionId} conditioned patch response shape`,
    );
  }
  if (data && typeof data === 'object') {
    const body = data as {
      success?: unknown;
      error?: unknown;
      metadata?: { version?: unknown; value?: unknown };
    };
    if (body.success === true && typeof body.metadata?.version === 'number' && Number.isFinite(body.metadata.version)) {
      return { success: true, version: body.metadata.version };
    }
    if (
      body.success === false
      && body.error === 'version-mismatch'
      && typeof body.metadata?.version === 'number'
      && Number.isFinite(body.metadata.version)
      && (typeof body.metadata.value === 'string' || body.metadata.value === null)
    ) {
      return {
        success: false,
        error: 'version-mismatch',
        current: {
          version: body.metadata.version,
          value: body.metadata.value,
        },
      };
    }
  }

  throw new Error(`Unexpected /v2/sessions/${params.sessionId} patch response shape`);
}

export type PatchSessionMetadataEnvelopeTupleResult =
  | Readonly<{
      success: true;
      metadataLayoutVersion: 1;
      sharedMetadata: Readonly<{ version: number }>;
      agentState?: Readonly<{ version: number }>;
    }>
  | Readonly<{
      success: false;
      error: 'session_active';
    }>
  | Readonly<{
      success: false;
      error: 'session_publisher_authority_lost';
    }>
  | Readonly<{
      success: false;
      error: 'session_team_credential_binding_rejected';
      reason: SessionTeamCredentialBindingRejectionV1;
    }>
  | Readonly<{
      success: false;
      error: 'session_metadata_version_conflict';
      metadataLayoutVersion: 1;
      sharedMetadata: Readonly<{ version: number }>;
      agentState?: Readonly<{ version: number }>;
    }>;

/**
 * The single HTTP transport adapter for layout-v1 owner tuple mutations.
 *
 * It deliberately does not retry and does not translate transport ambiguity
 * into a legacy metadata/socket write. The mutation owner decides whether an
 * explicit 409 can be retried after an authoritative owner by-id refetch.
 */
export async function patchSessionMetadataEnvelopeTuple(params: Readonly<{
  token: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'PATCH'; path: string; body: unknown;
  }>) => Readonly<Record<string, string>> | null;
  sessionId: string;
  commitDirectTeamModel?: SessionDirectTeamModelCommitV1;
  deferInvalidParametersFallback?: true;
  patch:
    | SessionMetadataTuplePatchV1
    | SessionMetadataInactiveModelIntentOwnerPatchV1
    | SessionTeamCredentialBindingMetadataPatchV1;
}>): Promise<PatchSessionMetadataEnvelopeTupleResult> {
  const serverUrl = resolveServerHttpBaseUrl();
  const encodedSessionId = encodeSessionIdPathSegment(params.sessionId);
  const path = `/v2/sessions/${encodedSessionId}`;
  const send = async (patch: typeof params.patch): Promise<Readonly<{ status: number; data: unknown }>> => {
    if (patch.mode === 'owner_team_credential_binding' && params.commitDirectTeamModel) {
      const result = await params.commitDirectTeamModel(patch);
      return { status: result.status, data: result.body };
    }
    const authorizationHeaders = params.resolveAuthorizationHeaders?.({
      method: 'PATCH', path, body: patch,
    }) ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
    if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
    return await axios.patch(`${serverUrl}${path}`, patch, {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        'Content-Type': 'application/json',
      },
      timeout: 0,
      ...(params.signal ? { signal: params.signal } : {}),
      validateStatus: () => true,
    });
  };
  let response = await send(params.patch);
  if (!params.deferInvalidParametersFallback && response.status === 400 && response.data && typeof response.data === 'object'
    && 'error' in response.data && response.data.error === 'Invalid parameters'
    && params.patch.mode === 'owner' && params.patch.usageLimitWaitV1) {
    // Older layout-1 Homes reject the additional closed-schema field before
    // touching the tuple. Preserve their existing owner-metadata write.
    const { usageLimitWaitV1: _unsupportedProjection, ...predecessorPatch } = params.patch;
    response = await send(predecessorPatch);
  }

  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status === 404) {
    const error = Object.assign(new Error('Session not found'), {
      code: 'session_not_found' as const,
    });
    throw error;
  }
  if (response.status === 400) {
    // Exact released v0.2.1 behavior: its legacy PATCH schema strips the
    // layout-v1 tuple fields, then rejects the empty body with 400. At this
    // tuple-only boundary that response is an unsupported-peer result, never
    // authority to retry through the layout-0 socket/metadata path.
    throw Object.assign(
      new Error('This Home could not accept the Session metadata. Update the Home and try again.', {
        cause: { status: response.status, body: response.data },
      }),
      {
        code: 'metadata_privacy_upgrade_required' as const,
        retryable: false as const,
      },
    );
  }

  const body = response.data && typeof response.data === 'object'
    && !Array.isArray(response.data)
      ? response.data as Record<string, unknown>
      : null;
  if (params.patch.mode === 'owner_migration') {
    if (
      response.status === 409
      && body
      && body.error === 'Session metadata privacy upgrade required'
      && body?.code === 'metadata_privacy_upgrade_required'
    ) {
      throw Object.assign(
        new Error('Session metadata requires a privacy-compatible client'),
        {
          code: 'metadata_privacy_upgrade_required' as const,
          retryable: false as const,
        },
      );
    }
    if (
      response.status === 409
      && body?.code === 'metadata_privacy_upgrade_required'
    ) {
      throw new Error(
        `Unexpected /v2/sessions/${params.sessionId} owner-migration refusal response shape`,
      );
    }
  }
  if (response.status === 409) {
    const bindingRejection =
      SessionTeamCredentialBindingMutationRejectionV1AnswerSchema.safeParse(body);
    if (bindingRejection.success) {
      return {
        success: false,
        error: 'session_team_credential_binding_rejected',
        reason: bindingRejection.data.reason,
      };
    }
    if (body?.code === 'session_publisher_authority_lost') {
      return {
        success: false,
        error: 'session_publisher_authority_lost',
      };
    }
    const activeConflict =
      SessionMetadataActiveConflictV1Reader.safeParse(body);
    if (activeConflict.success) {
      return {
        success: false,
        error: 'session_active',
      };
    }
    if (body?.code === 'metadata_privacy_upgrade_required') {
      throw Object.assign(
        new Error('Session metadata requires a privacy-compatible client'),
        {
          code: 'metadata_privacy_upgrade_required' as const,
          retryable: false as const,
        },
      );
    }
    if (body?.code !== 'session_metadata_version_conflict') {
      throwUnexpectedStatusError(`/v2/sessions/${params.sessionId}`, 409);
    }
    const current =
      SessionMetadataVersionConflictV1Reader.safeParse(body);
    if (!current.success) {
      throw new SessionDetailInvalidResponseError(
        'session_metadata_version_conflict_v1', current.error.issues,
      );
    }
    return {
      success: false,
      error: 'session_metadata_version_conflict',
      metadataLayoutVersion: 1,
      sharedMetadata: current.data.sharedMetadata,
      ...(current.data.agentState
        ? { agentState: current.data.agentState }
        : {}),
    };
  }
  if (response.status !== 200) {
    throwUnexpectedStatusError(`/v2/sessions/${params.sessionId}`, response.status);
  }

  const success = SessionMetadataTuplePatchSuccessV1Reader.safeParse(body);
  if (!success.success) {
    throw new SessionDetailInvalidResponseError(
      'session_metadata_tuple_patch_success_v1', success.error.issues,
    );
  }
  return {
    ...success.data,
  };
}

/**
 * The sealed target current view committed by the Agent-transition cutover.
 *
 * Layout 0 carries the legacy metadata CAS tuple; layout 1 reuses the shipped
 * `owner_inactive_model_intent` owner patch, which already requires and
 * re-checks `active = false` inside the server transaction.
 */
export type SessionAgentTransitionCurrentViewWriteV1 =
  | Readonly<{
      kind: 'legacy_v0';
      usageTimingV1?: UsageSessionTimingV1;
      expectedMetadataVersion: number;
      metadataCiphertext: string;
      expectedAgentStateVersion: number;
      agentStateCiphertext: null;
    }>
  | Readonly<{
      kind: 'envelope_tuple_v1';
      ownerPatch: SessionMetadataInactiveModelIntentOwnerPatchV1;
    }>;

/**
 * The partial-effect discriminator is load-bearing: a caller that cannot tell a
 * no-effect rejection from a committed-but-incomplete cutover will offer an
 * unsafe recovery action. `effect: 'unknown'` is reserved for transport
 * ambiguity, where the daemon cannot establish whether the write landed.
 */
export type ApplySessionAgentTransitionCutoverHttpResult =
  | Readonly<{ ok: true; dividerSeq: number }>
  | Readonly<{
      ok: false;
      effect: 'none';
      error: 'session_team_credential_binding_rejected';
      reason: SessionTeamCredentialBindingRejectionV1;
    }>
  | Readonly<{
      ok: false;
      effect: 'none';
      failure?: SignedHomeAuthorizationHttpError;
      error:
        | 'invalid-params'
        | 'forbidden'
        | 'session-not-found'
        | 'archived'
        | 'session-active'
        | 'version-mismatch'
        | 'internal';
    }>
  | Readonly<{
      ok: false;
      effect: 'current_view_committed';
      error: 'divider-conflict' | 'divider-rejected' | 'internal';
    }>
  | Readonly<{ ok: false; effect: 'unknown'; error: 'transport' }>;

const SessionAgentTransitionCutoverSuccessSchema = lazyZodSchema(() => z.object({
  success: z.literal(true),
  dividerSeq: z.number().check(z.int(), z.minimum(0)),
}));

const SessionAgentTransitionCutoverNoEffectErrorSchema = lazyZodSchema(() => z.enum([
  'invalid-params',
  'forbidden',
  'session-not-found',
  'archived',
  'session-active',
  'version-mismatch',
  'internal',
]));

const SessionAgentTransitionCutoverCommittedErrorSchema = lazyZodSchema(() => z.enum([
  'divider-conflict',
  'divider-rejected',
  'internal',
]));

const SessionAgentTransitionCutoverConflictSchema = lazyZodSchema(() => z.discriminatedUnion('effect', [
  z.looseObject({
    effect: z.literal('none'),
    error: SessionAgentTransitionCutoverNoEffectErrorSchema,
  }),
  z.looseObject({
    effect: z.literal('current_view_committed'),
    error: SessionAgentTransitionCutoverCommittedErrorSchema,
  }),
]));

/** Check the target's Team delivery while the source Session is still running. */
export async function validateSessionAgentTransitionTeamBindings(params: Readonly<{
  token: string;
  sessionId: string;
  bindings: SessionTeamCredentialBindingIntentListV1;
  signal?: AbortSignal;
  externalAction?: Parameters<typeof callMachineRpc>[0]['externalAction'];
}>): Promise<{ ok: true } | { ok: false; reason: SessionTeamCredentialBindingRejectionV1 | 'resource_unavailable' }> {
  const path = `/v2/sessions/${encodeSessionIdPathSegment(params.sessionId)}/agent-transition/team-bindings/validate`;
  const body = { v: 1, bindings: params.bindings };
  const externalAction = params.externalAction;
  const authorization = externalAction?.context.externalActionExecutionAuthorization;
  const target = externalAction?.context.externalActionTarget;
  if (externalAction && (!authorization || !target)) return { ok: false, reason: 'authentication_required' };
  const response = await axios.post<unknown>(`${resolveServerHttpBaseUrl()}${path}`, body, {
    headers: externalAction && authorization && target
      ? createExternalActionAuthorizedRequestHeaders({ ...externalAction, authorization, target, method: 'POST', path, body })
      : { Authorization: `Bearer ${params.token}` },
    timeout: configuration.sessionControlHttpTimeoutMs,
    signal: params.signal,
    validateStatus: () => true,
  });
  const result = response.data;
  if (response.status === 200 && result && typeof result === 'object' && 'ok' in result && result.ok === true) {
    return { ok: true };
  }
  const rejected = SessionTeamCredentialBindingMutationRejectionV1AnswerSchema.safeParse(result);
  return { ok: false, reason: rejected.success ? rejected.data.reason : 'resource_unavailable' };
}

/**
 * The daemon-facing transport for ordered current-view-then-divider cutover.
 * Ambiguous transport outcomes return `effect: 'unknown'` for reconciliation.
 */
export async function applySessionAgentTransitionCutover(params: Readonly<{
  token: string;
  sessionId: string;
  currentView: SessionAgentTransitionCurrentViewWriteV1;
  /** Sealed or plaintext `SessionStoredMessageContent` divider envelope. */
  divider: Readonly<{ localId: string; content: unknown; usageTimingV1?: UsageTimingBoundsV1 | null }>;
  /**
   * The target Agent's Team slot bindings, written by the Home in the same
   * transaction as the target current view (lane 10 child 01 principle 3).
   */
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  externalAction?: Parameters<typeof callMachineRpc>[0]['externalAction'];
}>): Promise<ApplySessionAgentTransitionCutoverHttpResult> {
  const serverUrl = resolveServerHttpBaseUrl();
  const encodedSessionId = encodeSessionIdPathSegment(params.sessionId);
  const path = `/v2/sessions/${encodedSessionId}/agent-transition/cutover`;
  const currentView = { ...params.currentView };
  const divider = { ...params.divider };
  // The 0.2 cutover accepts only legacy_v0 and rejects unknown fields in both
  // objects. Keep that wire shape until its support ends; envelope tuples use
  // the current metadata owner patch, including its timing projection.
  if (currentView.kind === 'legacy_v0') {
    Reflect.deleteProperty(currentView, 'usageTimingV1');
    Reflect.deleteProperty(divider, 'usageTimingV1');
  }
  const body = {
    v: 1,
    currentView,
    divider,
    ...(params.teamCredentialBindings && params.teamCredentialBindings.length > 0
      ? { teamCredentialBindings: params.teamCredentialBindings } : {}),
  };
  const externalAction = params.externalAction;
  const authorization = externalAction?.context.externalActionExecutionAuthorization;
  const target = externalAction?.context.externalActionTarget;
  if (externalAction && (!authorization || !target)) {
    return { ok: false, effect: 'none', error: 'forbidden' };
  }
  let response: AxiosResponse<unknown>;
  try {
    response = await axios.post(
      `${serverUrl}${path}`,
      body,
      {
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          ...(externalAction && authorization && target
            ? createExternalActionAuthorizedRequestHeaders({
                ...externalAction, authorization, target, method: 'POST', path, body,
              })
            : { Authorization: `Bearer ${params.token}` }),
          'Content-Type': 'application/json',
        },
        timeout: configuration.sessionControlHttpTimeoutMs,
        validateStatus: () => true,
      },
    );
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError) {
      return { ok: false, effect: 'none', error: 'forbidden', failure: error };
    }
    return { ok: false, effect: 'unknown', error: 'transport' };
  }

  if (response.status === 200) {
    const success = SessionAgentTransitionCutoverSuccessSchema.safeParse(response.data);
    return success.success
      ? {
          ok: true,
          dividerSeq: success.data.dividerSeq,
        }
      : { ok: false, effect: 'unknown', error: 'transport' };
  }
  if (response.status === 403 || response.status === 409) {
    const refusal = SessionTeamCredentialBindingMutationRejectionV1AnswerSchema.safeParse(response.data);
    if (refusal.success) {
      return { ok: false, effect: 'none', error: refusal.data.code, reason: refusal.data.reason };
    }
  }
  // 409 carries the explicit partial-effect discriminator; a 500 may also carry
  // it when the failure is attributable to a known depth. An unparseable body
  // is ambiguous and must not be collapsed into a definite effect.
  if (response.status === 409 || response.status >= 500) {
    const conflict = SessionAgentTransitionCutoverConflictSchema.safeParse(response.data);
    return conflict.success
      ? conflict.data.effect === 'none'
        ? { ok: false, effect: 'none', error: conflict.data.error }
        : { ok: false, effect: 'current_view_committed', error: conflict.data.error }
      : { ok: false, effect: 'unknown', error: 'transport' };
  }
  if (response.status === 400) {
    return { ok: false, effect: 'none', error: 'invalid-params' };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, effect: 'none', error: 'forbidden' };
  }
  if (response.status === 404) {
    return { ok: false, effect: 'none', error: 'session-not-found' };
  }
  return { ok: false, effect: 'unknown', error: 'transport' };
}

/** Publishes a same-Agent boundary through the running Session's cutover owner. */
export async function publishSessionRouteModelTransitionDivider(params: Readonly<{
  serverUrl: string;
  token: string;
  sessionId: string;
  publisher: SessionMetadataPublisherPreconditionV1;
  divider: SessionAgentTransitionDividerPayload;
  signal: AbortSignal;
}>): Promise<'written' | 'unsupported'> {
  const sessionId = encodeSessionIdPathSegment(params.sessionId);
  const response = await axios.post<unknown>(
    `${params.serverUrl}/v2/sessions/${sessionId}/agent-transition/cutover/route-model`,
    { v: 2, publisher: params.publisher, divider: params.divider },
    {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${params.token}`,
      },
      timeout: configuration.sessionControlHttpTimeoutMs,
      signal: params.signal,
      validateStatus: () => true,
    },
  );
  if (response.status === 200 && SessionAgentTransitionCutoverSuccessSchema.safeParse(response.data).success) {
    return 'written';
  }
  const body = response.data;
  const code = body && typeof body === 'object' && 'error' in body ? body.error : null;
  // Fastify's missing-route response on a released Home predating this arm.
  if (response.status === 404 && code === 'Not Found') return 'unsupported';
  throw Object.assign(new Error('Session route/model divider could not be committed'), {
    code: typeof code === 'string' ? code : 'session_transition_divider_unavailable',
  });
}

/** Scalar-only inventory read. Omitted documents are never full-snapshot replacements. */
/**
 * Optional content-free observation of one session-list or read-batch HTTP exchange:
 * request start to parsed response, plus the wire size the server declared (null when absent).
 */
export type SessionReadHttpObserver = (exchange: Readonly<{
  kind: 'list' | 'readBatch';
  ms: number;
  bytes: number | null;
}>) => void;

function readDeclaredResponseBytes(headers: unknown): number | null {
  const raw = headers && typeof headers === 'object' ? (headers as Record<string, unknown>)['content-length'] : undefined;
  const bytes = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

const SESSION_LIST_ORIGIN = {
  owner: 'session-list', purpose: 'read-page',
  callSite: 'session/transport/http/sessionsHttp.ts#fetchSessionListPage',
} satisfies RequestOriginDeclaration;

const SESSION_BATCH_ORIGIN = {
  owner: 'session-detail', purpose: 'read-batch',
  callSite: 'session/transport/http/sessionsHttp.ts#fetchSessionSnapshotsBatch',
} satisfies RequestOriginDeclaration;

type SessionListPageFacts = Readonly<{
  nextCursor: string | null;
  hasNext: boolean;
  metadataUpgradeRequiredCount?: number;
}> & (
  | SessionListAttentionContinuationV1
  | Readonly<{ attentionNextCursor?: never; attentionHasNext?: never }>
);

export async function fetchSessionListPage(params: Readonly<{
  token: string;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET'; path: string;
  }>) => Readonly<Record<string, string>> | null;
  cursor?: string;
  limit?: number;
  activeOnly?: boolean;
  archivedOnly?: boolean;
  includePinned?: boolean;
  pendingActivation?: 'waiting';
  signal?: AbortSignal;
  observeHttp?: SessionReadHttpObserver;
  requestOrigin?: RequestOriginDeclaration;
}>): Promise<SessionListPageFacts & Readonly<{ sessions: RawCompactSessionListRow[] }>> {
  if (params.signal?.aborted) {
    const error = new Error('Session list was cancelled');
    error.name = 'AbortError';
    throw error;
  }
  const serverUrl = resolveServerHttpBaseUrl();
  const limit = typeof params.limit === 'number' && Number.isFinite(params.limit) ? params.limit : undefined;

  if (params.activeOnly && params.archivedOnly) {
    throw new Error('Cannot combine activeOnly and archivedOnly');
  }

  if (params.pendingActivation && (params.activeOnly || params.archivedOnly)) {
    throw new Error('Pending activation requires ordinary Session pagination');
  }

  const path = params.activeOnly ? '/v2/sessions/active' : params.archivedOnly ? '/v2/sessions/archived' : '/v2/sessions';
  const query = new URLSearchParams();
  if (params.activeOnly) {
    if (limit) query.set('limit', String(limit));
  } else {
    if (params.cursor) query.set('cursor', params.cursor);
    if (!params.archivedOnly && params.includePinned === false) query.set('includePinned', 'false');
    if (params.pendingActivation) query.set('pendingActivation', params.pendingActivation);
    if (limit) query.set('limit', String(limit));
  }
  const queryString = query.toString();
  const requestPath = queryString ? `${path}?${queryString}` : path;
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method: 'GET', path: requestPath })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const listStartedAtMs = performance.now();
  const response = await axios.get(`${serverUrl}${requestPath}`, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      ...authorizationHeaders,
      ...requestOriginHeaders(params.requestOrigin ?? SESSION_LIST_ORIGIN),
      'Content-Type': 'application/json',
    },
    ...(params.signal ? { signal: params.signal } : {}),
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });

  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status !== 200) {
    throwUnexpectedStatusError(path, response.status);
  }

  const parsed: V2SessionListResponse = parseAnswerOrThrow(
    V2SessionListResponseSchema,
    response.data,
    `Unexpected ${path} response shape`,
  );

  if (!Array.isArray(parsed.sessions)) {
    throw new Error(`Unexpected ${path} response shape`);
  }
  params.observeHttp?.({ kind: 'list', ms: performance.now() - listStartedAtMs, bytes: readDeclaredResponseBytes(response.headers) });

  const attentionContinuation = readSessionListAttentionContinuation(parsed);

  const page = {
    sessions: parsed.sessions,
    nextCursor: typeof parsed.nextCursor === 'string' ? parsed.nextCursor : null,
    hasNext: Boolean(parsed.hasNext),
    ...(parsed.metadataUpgradeRequiredCount === undefined
      ? {}
      : { metadataUpgradeRequiredCount: parsed.metadataUpgradeRequiredCount }),
  };
  return attentionContinuation === null
    ? page
    : { ...page, ...attentionContinuation };
}

export type CompactSessionListPageV1 = Awaited<ReturnType<typeof fetchSessionListPage>>;

type SessionListDocumentAuthorization = (request: Readonly<{
  method: 'GET' | 'POST'; path: string; body?: unknown;
}>) => Readonly<Record<string, string>> | null;

type SessionSnapshotBatchParams = Readonly<{
  token: string;
  serverUrl?: string;
  sessionIds: readonly string[];
  reason?: SessionSnapshotRefreshReason;
  projection?: typeof SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION;
  underSessionId?: string;
  accessProjectionVersion?: 1;
  includeTurns?: boolean;
  includeMessages?: boolean;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: SessionListDocumentAuthorization;
  observeHttp?: SessionReadHttpObserver;
}>;

type SessionReadBatchPart = SessionReadBatchResponseV1['results'][number];

const SESSION_READ_BATCH_UNSUPPORTED = 'session_read_batch_unsupported';

export function isSessionReadBatchUnsupported(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('details' in error)) return false;
  const details = OperationUpdateRequiredV1AnswerSchema.safeParse(error.details);
  return details.success && details.data.operation === 'session.detail'
    && details.data.component === 'server' && details.data.reason === SESSION_READ_BATCH_UNSUPPORTED;
}

function invalidSessionReadBatchResponse(): Error & { code: string } {
  return Object.assign(new Error('Invalid Session batch response'), { code: 'session_read_batch_invalid_response' });
}

/** Existing read-batch transport; one request per real HTTP-body-budget chunk. */
export async function fetchSessionSnapshotsBatch(params: SessionSnapshotBatchParams): Promise<ReadonlyMap<string, SessionReadBatchPart>> {
  params.signal?.throwIfAborted();
  const serverUrl = params.serverUrl ?? resolveServerHttpBaseUrl();
  const emptyBody = SessionReadBatchRequestV1Schema.parse({ sessionIds: [], includeSnapshot: true,
    includeTurns: params.includeTurns ?? false, includeMessages: params.includeMessages ?? false,
    ...(params.accessProjectionVersion === undefined ? {} : { accessProjectionVersion: params.accessProjectionVersion }),
    ...(params.underSessionId === undefined ? {} : { underSessionId: params.underSessionId }) });
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
  for (const id of new Set(params.sessionIds)) {
    if (!budget.tryAdmit(id)) {
      if (!chunk.length) throw new Error('Session id exceeds the HTTP request body limit');
      chunks.push(chunk);
      chunk = [];
      budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
      if (!budget.tryAdmit(id)) throw new Error('Session id exceeds the HTTP request body limit');
    }
    chunk.push(id);
  }
  if (chunk.length) chunks.push(chunk);
  const parts = new Map<string, SessionReadBatchPart>();
  const path = params.projection ? `/v2/sessions/read-batch?projection=${params.projection}` : '/v2/sessions/read-batch';
  for (const sessionIds of chunks) {
    params.signal?.throwIfAborted();
    const body = SessionReadBatchRequestV1Schema.parse({ ...emptyBody, sessionIds });
    const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method: 'POST', path, body })
      ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
    if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
    const batchStartedAtMs = performance.now();
    const response = await axios.post<unknown>(`${serverUrl}${path}`, body, {
      headers: { ...requestOriginHeaders(SESSION_BATCH_ORIGIN),
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authorizationHeaders,
        ...(params.reason ? { 'X-Happier-Request-Purpose': `session-detail:${params.reason}` } : {}),
        'Content-Type': 'application/json' },
      ...(params.signal ? { signal: params.signal } : {}),
      timeout: configuration.sessionControlHttpTimeoutMs,
      validateStatus: () => true,
    });
    const expected = new Set(sessionIds);
    const acceptPart = (part: SessionReadBatchPart) => {
      if (!expected.delete(part.sessionId) || !part.detail
        || (part.detail.status === 200 && part.detail.body.session.id !== part.sessionId)) {
        throw invalidSessionReadBatchResponse();
      }
      parts.set(part.sessionId, part);
    };
    params.signal?.throwIfAborted();
    if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
    if (response.status === 404) {
      const details: OperationUpdateRequiredV1 = { kind: 'update_required', operation: 'session.detail',
        component: 'server', reason: SESSION_READ_BATCH_UNSUPPORTED };
      throw Object.assign(createHttpStatusError(response.status, 'Session batch read requires a newer server', 'update_required'),
        { retryable: false, details });
    }
    if (response.status !== 200) throwUnexpectedStatusError(path, response.status);
    const parsed = answerReader(SessionReadBatchResponseV1Schema).safeParse(response.data);
    if (!parsed.success) throw invalidSessionReadBatchResponse();
    for (const part of parsed.data.results) acceptPart(part);
    if (expected.size) throw invalidSessionReadBatchResponse();
    params.observeHttp?.({ kind: 'readBatch', ms: performance.now() - batchStartedAtMs, bytes: readDeclaredResponseBytes(response.headers) });
  }
  return parts;
}

async function readSessionListDocuments(params: Omit<SessionSnapshotBatchParams, 'sessionIds'> & Readonly<{
  rows: readonly RawCompactSessionListRow[];
  includeUnderSessionRoot?: boolean;
}>): Promise<RawSessionRecord[]> {
  const sessionIds = params.rows.map(row => row.id);
  // Around also needs its lead when the active partition omits the subtree root.
  const root = params.includeUnderSessionRoot ? params.underSessionId : undefined;
  const extraRoot = root && !sessionIds.includes(root) ? root : undefined;
  if (extraRoot) sessionIds.push(extraRoot);
  const parts = await fetchSessionSnapshotsBatch({ ...params, sessionIds });
  return sessionIds.flatMap(id => {
    const part = parts.get(id);
    return id === extraRoot && part?.detail?.status === 404 ? [] : [readSessionDocumentPart(id, part)];
  });
}

function readSessionDocumentPart(sessionId: string, part: SessionReadBatchPart | undefined): RawSessionRecord {
  const detail = part?.detail;
  if (!detail) throw invalidSessionReadBatchResponse();
  if (detail.status !== 200) {
    const code = 'code' in detail.body && typeof detail.body.code === 'string' ? detail.body.code
      : 'error' in detail.body ? detail.body.error : detail.body.kind;
    throw Object.assign(createHttpStatusError(detail.status, 'Session document read unavailable', code),
      { sessionId, part: 'detail', failure: detail.body });
  }
  return detail.body.session;
}

/**
 * Batch counterpart of `fetchSessionById` for callers that observe changed ids: one read-batch
 * request per HTTP-body chunk; a Session the caller can no longer read (404) maps to null.
 */
export async function fetchSessionRecordsBatch(params: Omit<SessionSnapshotBatchParams, 'accessProjectionVersion'> & Readonly<{
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>): Promise<ReadonlyMap<string, RawSessionRecord | null>> {
  const { serverFeaturesSnapshot, ...request } = params;
  const accessProjectionVersion = resolveRequestedSessionDetailAccessProjectionVersion({
    ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}) });
  const parts = await fetchSessionSnapshotsBatch({ ...request,
    ...(accessProjectionVersion === undefined ? {} : { accessProjectionVersion }) });
  return new Map(params.sessionIds.map(id => {
    const part = parts.get(id);
    return [id, part?.detail?.status === 404 ? null : readSessionDocumentPart(id, part)] as const;
  }));
}

/**
 * Full-document list facade for CLI display, attach, private locality and daemon recovery.
 * These consumers have no admitted display document yet, so gather their genuine demand once.
 * Scalar-only readers use fetchSessionListPage instead.
 */
export async function fetchSessionsPage(params: Omit<Parameters<typeof fetchSessionListPage>[0], 'resolveAuthorizationHeaders'> & Readonly<{
  resolveAuthorizationHeaders?: SessionListDocumentAuthorization;
}>): Promise<SessionListPageFacts & Readonly<{ sessions: RawSessionRecord[] }>> {
  const serverUrl = resolveServerHttpBaseUrl();
  const page = await fetchSessionListPage(params);
  const sessions = await readSessionListDocuments({ ...params, serverUrl, rows: page.sessions });
  return { ...page, sessions };
}

export type SessionListPageV1 = Awaited<ReturnType<typeof fetchSessionsPage>>;

/**
 * The filtered listing's second continuation frontier, kept separate from the ordinary cursor.
 *
 * Current ordinary GET and strict query responses may produce it, while predecessor GET responses
 * omit it. Callers that accept either page shape read it through
 * `readSessionListAttentionContinuation`: the two fields travel together, and a caller must not
 * end up carrying a cursor without its flag.
 */
export type SessionListAttentionContinuationV1 = Readonly<{
  attentionNextCursor: string | null;
  attentionHasNext: boolean;
}>;

/** Strict filtered-listing transport. Query failures never broaden into legacy GET semantics. */
type SessionListQueryHttpParams = Readonly<{
  token: string;
  query: SessionListQueryV1;
  resolveAuthorizationHeaders?: SessionListDocumentAuthorization;
  signal?: AbortSignal;
  requestOrigin?: RequestOriginDeclaration;
}>;

const SESSION_QUERY_ORIGIN = {
  owner: 'session-list', purpose: 'query-page',
  callSite: 'session/transport/http/sessionsHttp.ts#fetchSessionsQueryPagePayload',
} satisfies RequestOriginDeclaration;

async function fetchSessionsQueryPagePayload(params: SessionListQueryHttpParams): Promise<unknown> {
  if (params.signal?.aborted) {
    const error = new Error('Session list was cancelled');
    error.name = 'AbortError';
    throw error;
  }
  const path = '/v2/sessions/query';
  const query = buildSessionListServerQueryV1(params.query);
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({
    method: 'POST', path, body: query,
  }) ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.post(
    `${resolveServerHttpBaseUrl()}${path}`,
    query,
    {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        ...requestOriginHeaders(params.requestOrigin ?? SESSION_QUERY_ORIGIN),
        'Content-Type': 'application/json',
      },
      ...(params.signal ? { signal: params.signal } : {}),
      timeout: configuration.sessionControlHttpTimeoutMs,
      validateStatus: () => true,
    },
  );
  if (isAuthenticationStatus(response.status)) throwAuthenticationStatusError(response.status, response.data);
  if (response.status === 404) {
    const unavailable = SessionListUnavailableQueryV1AnswerSchema.safeParse(response.data);
    if (unavailable.success) {
      throw new SessionListQueryHttpError(unavailable.data.code, unavailable.data);
    }
    throwUnexpectedStatusError(path, response.status);
  }
  if (response.status !== 200) throwUnexpectedStatusError(path, response.status);

  return response.data;
}

export async function fetchSessionListQueryPage(params: SessionListQueryHttpParams): Promise<SessionListQueryResponseV1> {
  return parseAnswerOrThrow(SessionListQueryResponseV1Schema, await fetchSessionsQueryPagePayload(params),
    'Unexpected /v2/sessions/query response shape');
}

export type FullSessionListQueryPageV1 = Omit<SessionListQueryResponseV1, 'sessions'> & Readonly<{ sessions: RawSessionRecord[] }>;

/** Full-document query facade; preserve both independent continuation frontiers. */
type SessionListDocumentQueryHttpParams = SessionListQueryHttpParams & Readonly<{ includeUnderSessionRoot?: boolean }>;

export async function fetchSessionsQueryPage(params: SessionListDocumentQueryHttpParams): Promise<FullSessionListQueryPageV1> {
  const serverUrl = resolveServerHttpBaseUrl();
  const page = await fetchSessionListQueryPage(params);
  const sessions = await readSessionListDocuments({ ...params, serverUrl, rows: page.sessions, accessProjectionVersion: 1,
    ...(params.query.underSessionId === undefined ? {} : { underSessionId: params.query.underSessionId }) });
  return { ...page, sessions };
}

/** Restricted runtimes cannot substitute their hosting Account's required viewer projection. */
export async function fetchSessionRuntimeManagedSubtreeQueryPage(params: SessionListDocumentQueryHttpParams): Promise<
  Omit<SessionRuntimeManagedSubtreeListResponseV1, 'sessions'> & Readonly<{ sessions: RawSessionRecord[] }>
> {
  const serverUrl = resolveServerHttpBaseUrl();
  const page = parseAnswerOrThrow(SessionRuntimeManagedSubtreeListResponseV1Schema, await fetchSessionsQueryPagePayload(params),
    'Unexpected restricted /v2/sessions/query response shape');
  const fullSessions = await readSessionListDocuments({ ...params, serverUrl, rows: page.sessions, accessProjectionVersion: 1,
    ...(params.query.underSessionId === undefined ? {} : { underSessionId: params.query.underSessionId }) });
  const sessions = fullSessions.map(session => {
    const parsed = SessionRuntimeManagedSubtreeSnapshotRecordV1Schema.safeParse(session);
    if (!parsed.success) throw invalidSessionReadBatchResponse();
    return parsed.data;
  });
  return { ...page, sessions };
}

export type SessionListQueryPageV1 = Awaited<ReturnType<typeof fetchSessionsQueryPage>>;

/** Returns the attention continuation frontier, or `null` for a page shape that has none. */
export function readSessionListAttentionContinuation(
  page: Readonly<{
    attentionNextCursor?: string | null;
    attentionHasNext?: boolean;
  }>,
): SessionListAttentionContinuationV1 | null {
  const attentionNextCursor = page.attentionNextCursor;
  const attentionHasNext = page.attentionHasNext;
  const hasAttentionNextCursor = attentionNextCursor !== undefined;
  const hasAttentionHasNext = attentionHasNext !== undefined;
  if (hasAttentionNextCursor !== hasAttentionHasNext) {
    throw new Error('Session list response included a partial attention continuation');
  }
  if (attentionNextCursor === undefined || attentionHasNext === undefined) return null;
  return { attentionNextCursor, attentionHasNext };
}

export async function commitSessionEncryptedMessage(params: Readonly<{
  token: string;
  sessionId: string;
  ciphertext: string;
  localId: string;
}>): Promise<{ didWrite: boolean; messageId: string; localId: string | null; seq: number; createdAt: number }> {
  return await commitSessionStoredMessage({
    token: params.token,
    sessionId: params.sessionId,
    content: { t: 'encrypted', c: params.ciphertext },
    localId: params.localId,
  });
}

export async function commitSessionStoredMessage(params: Readonly<{
  token: string;
  sessionId: string;
  content: SessionStoredMessageContent;
  localId: string;
  messageRole?: 'user' | 'agent' | 'event' | 'unknown';
  attentionImpact?: SessionMessageAttentionImpact;
}>): Promise<{ didWrite: boolean; messageId: string; localId: string | null; seq: number; createdAt: number }> {
  const serverUrl = resolveServerHttpBaseUrl();
  const encodedSessionId = encodeSessionIdPathSegment(params.sessionId);
  const attentionImpact = params.attentionImpact ?? agentEventLocalIdAttentionImpact(params.localId);
  const response = await axios.post(`${serverUrl}/v2/sessions/${encodedSessionId}/messages`, {
    content: params.content,
    localId: params.localId,
    ...(params.messageRole ? { messageRole: params.messageRole } : {}),
    ...(attentionImpact ? { attentionImpact } : {}),
  }, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': params.localId,
    },
    timeout: 20_000,
    validateStatus: () => true,
  });

  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status === 404) {
    throw createHttpStatusError(404, 'Session not found', 'session_not_found');
  }
  if (response.status !== 200) {
    throw new Error(`Unexpected status from /v2/sessions/${params.sessionId}/messages: ${response.status}`);
  }

  const parsed = parseAnswerOrThrow(
    V2SessionMessageResponseSchema,
    response.data,
    `Unexpected /v2/sessions/${params.sessionId}/messages response shape`,
  );

  return {
    didWrite: parsed.didWrite,
    messageId: String(parsed.message?.id ?? ''),
    localId: parsed.message.localId,
    seq: Number(parsed.message?.seq ?? 0),
    createdAt: Number(parsed.message?.createdAt ?? 0),
  };
}

const V2HistoricalTranscriptImportResponseSchema = lazyZodSchema(() => z.strictObject({
  imported: z.number().check(z.int(), z.minimum(0)),
  cursor: z.nullable(z.number().check(z.int(), z.minimum(0))),
}));

/**
 * Single HTTP adapter for transcript.import. Validate all rows before writing, then preserve their
 * order within the server's existing per-request batch boundary. Each server batch is atomic;
 * a later failure leaves earlier admitted rows intact for the canonical stable-localId retry.
 */
export async function importHistoricalSessionTranscript(params: Readonly<{
  token: string;
  sessionId: string;
  items: readonly Readonly<{
    id: string;
    content?: unknown;
    surfaceItemReference?: SessionTranscriptSurfaceItemReferenceInputV1;
  }>[];
}>): Promise<{ imported: number; cursor: string | null }> {
  const items = params.items.map((item) => {
    const localId = item.id.trim();
    const content = SessionStoredMessageContentSchema.safeParse(item.content);
    if (!localId || !content.success) {
      throw new Error('Invalid transcript import item');
    }
    const surfaceItemReference = item.surfaceItemReference === undefined ? undefined
      : SessionTranscriptSurfaceItemReferenceInputV1Schema.parse(item.surfaceItemReference);
    return { localId, content: content.data, ...(surfaceItemReference ? { surfaceItemReference } : {}) };
  });
  if (items.length === 0) {
    return { imported: 0, cursor: null };
  }

  const serverUrl = resolveServerHttpBaseUrl();
  const encodedSessionId = encodeSessionIdPathSegment(params.sessionId);
  let path = `/v${items.some((item) => item.surfaceItemReference) ? 3 : 2}/sessions/${encodedSessionId}/transcript/import`;
  const config = {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    timeout: 20_000,
    validateStatus: () => true,
  };
  let imported = 0;
  let cursor: number | null = null;
  for (let offset = 0; offset < items.length; offset += SESSION_HISTORICAL_TRANSCRIPT_IMPORT_MAX_ITEMS) {
    const batch = items.slice(offset, offset + SESSION_HISTORICAL_TRANSCRIPT_IMPORT_MAX_ITEMS);
    const withoutReferences = () => batch.map(({ surfaceItemReference: _reference, ...item }) => item);
    let response = await axios.post(`${serverUrl}${path}`, {
      items: path.startsWith('/v3/') ? batch : withoutReferences(),
    }, config);
    if (path.startsWith('/v3/') && response.status === 404
      && !(response.data && typeof response.data === 'object' && response.data.error === 'Session not found')) {
      // Supported older Homes preserve the transcript, never a false association. Keep the
      // negotiated fallback for the remaining batches in this one import operation.
      path = `/v2/sessions/${encodedSessionId}/transcript/import`;
      response = await axios.post(`${serverUrl}${path}`, { items: withoutReferences() }, config);
    }

    if (isAuthenticationStatus(response.status)) {
      throwAuthenticationStatusError(response.status, response.data);
    }
    if (response.status === 404) {
      const currentServerSessionMiss = response.data !== null
        && typeof response.data === 'object'
        && !Array.isArray(response.data)
        && (response.data as { error?: unknown }).error === 'Session not found';
      if (currentServerSessionMiss) {
        throw createHttpStatusError(404, 'Session not found', 'session_not_found');
      }
      throw createHttpStatusError(
        404,
        'Server upgrade required before transcript import.',
        'upgrade_required',
      );
    }
    if (response.status !== 200) {
      throw new Error(`Unexpected status from ${path}: ${response.status}`);
    }

    const parsed = parseAnswerOrThrow(
      V2HistoricalTranscriptImportResponseSchema,
      response.data,
      `Unexpected ${path} response shape`,
    );
    imported += parsed.imported;
    if (parsed.cursor !== null) cursor = Math.max(cursor ?? 0, parsed.cursor);
  }
  return {
    imported,
    cursor: cursor === null ? null : String(cursor),
  };
}

export { postSessionCreationRequest, getOrCreateSessionByTag } from './sessionCreation';

async function postArchiveMutation(params: Readonly<{
  token: string;
  sessionId: string;
  op: 'archive' | 'unarchive';
  originRunId?: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'POST'; path: string; body: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<{ archivedAt: number | null; stopOutcome?: SessionStopOutcome }> {
  params.signal?.throwIfAborted();
  const serverUrl = resolveServerHttpBaseUrl();
  const path = `/v2/sessions/${encodeSessionIdPathSegment(params.sessionId)}/${params.op}`;
  const body = params.op === 'archive' && params.originRunId !== undefined ? { originRunId: params.originRunId } : {};
  const publisherHeader = params.op === 'archive' && params.originRunId !== undefined
    ? await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body }) : null;
  if (params.op === 'archive' && params.originRunId !== undefined && !publisherHeader) {
    throw new Error('Session archive origin publisher unavailable');
  }
  params.signal?.throwIfAborted();
  const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method: 'POST', path, body })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.token}` });
  if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
  const response = await axios.post(
    `${serverUrl}${path}`,
    body,
    {
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        ...(publisherHeader ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader } : {}),
        'Content-Type': 'application/json',
      },
      // Archive can wait on the Home's transaction. The containing invocation
      // owns cancellation; the generic read/control cutoff cannot settle it.
      timeout: 0,
      ...(params.signal ? { signal: params.signal } : {}),
      validateStatus: () => true,
    },
  ).catch((cause: unknown) => {
    if (cause instanceof SignedHomeAuthorizationHttpError) throw cause;
    const disposition = classifyHomeDomainHttpMutationFailureV1({ error: cause, issued: true, aborted: params.signal?.aborted === true });
    throw Object.assign(new Error('Session archive mutation transport failed'), {
      code: disposition === 'not_dispatched' ? 'server_unreachable' : 'outcome_unknown', cause,
    });
  });

  const refusal = readServerRefusalCode(response.data);
  const accessRefusal = readSessionArchiveAccessRefusalCode(response.status, refusal);
  if (accessRefusal) {
    const error = 'Permission denied';
    throw Object.assign(createHttpStatusError(response.status, error, accessRefusal), projectActionExecuteFailure({
      ok: false,
      errorCode: accessRefusal,
      error,
      effectAttempted: false,
      failureCause: { phase: 'session_archive.http', errorClass: 'HttpStatusError', errorCode: accessRefusal, httpStatus: response.status },
    }));
  }
  if (isAuthenticationStatus(response.status)) {
    throwAuthenticationStatusError(response.status, response.data);
  }
  if (response.status === 404) {
    throw createHttpStatusError(404, 'Session not found', 'session_not_found');
  }
  if (response.status === 409 && params.op === 'archive') {
    const err = new Error('Cannot archive an active session');
    (err as any).code = 'session_active';
    throw err;
  }
  if (response.status >= 500 && refusal !== 'team_authentication_unavailable') {
    throw Object.assign(new Error('Session archive mutation outcome is unknown'), { code: 'outcome_unknown' });
  }
  if (response.status !== 200) {
    throwUnexpectedStatusError(path, response.status, response.data);
  }

  const data: unknown = response.data;
  if (!data || typeof data !== 'object' || !('success' in data) || data.success !== true || !('archivedAt' in data)) {
    throw new Error(`Unexpected /v2/sessions/${params.sessionId}/${params.op} response shape`);
  }

  const archivedAt = data.archivedAt;
  if (archivedAt === null) return { archivedAt: null };
  if (typeof archivedAt === 'number' && Number.isFinite(archivedAt) && archivedAt >= 0) {
    const stopOutcome = params.op === 'archive' && 'stopOutcome' in data
      ? SessionStopOutcomeSchema.safeParse(data.stopOutcome).data : undefined;
    return { archivedAt, ...(stopOutcome ? { stopOutcome } : {}) };
  }
  throw new Error(`Unexpected /v2/sessions/${params.sessionId}/${params.op} response shape`);
}

export async function archiveSession(params: Readonly<{
  token: string; sessionId: string;
  originRunId?: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: Parameters<typeof postArchiveMutation>[0]['resolveAuthorizationHeaders'];
}>): Promise<{ archivedAt: number; stopOutcome?: SessionStopOutcome }> {
  const res = await postArchiveMutation({ ...params, op: 'archive' });
  if (typeof res.archivedAt !== 'number') {
    throw new Error('Unexpected archive response (archivedAt is null)');
  }
  return { ...res, archivedAt: res.archivedAt };
}

export async function unarchiveSession(params: Readonly<{
  token: string; sessionId: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: Parameters<typeof postArchiveMutation>[0]['resolveAuthorizationHeaders'];
}>): Promise<{ archivedAt: null }> {
  const res = await postArchiveMutation({ ...params, op: 'unarchive' });
  if (res.archivedAt !== null) {
    throw new Error('Unexpected unarchive response (archivedAt is not null)');
  }
  return { archivedAt: null };
}
