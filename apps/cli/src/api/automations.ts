import { randomBytes } from 'node:crypto';

import axios from '@/api/client/credentialAxios';
import { AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema, AutomationV3RunListResponseSchema,
  type AutomationTriggerEventDeclarationsRequest } from '@happier-dev/protocol/automations/automationApiV3';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { WorkflowHttpErrorDetailsV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionDetailSchema, AutomationDefinitionCreateRequestSchema, AutomationDefinitionPatchRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationDeleteResponseSchema, AutomationV3RunMutationResponseSchema, type AutomationV3RunMutationResponse, type AutomationDeleteResponse, type AutomationDefinitionDetailsResponse } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationDefinitionListResponse, AutomationDefinitionListRequest, AutomationDefinitionDetail, AutomationDefinitionCreateRequest, AutomationDefinitionPatchRequest, AutomationDefinitionReconcileRequest } from '@happier-dev/protocol';
import { sealTeamControllerArmedWorkflowGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { parseCapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities/invokeResponse';
import { TEAM_CONTROLLER_ARMING_KEY_METHOD_V1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { callSocketRpc } from '@happier-dev/sync-client';

import {
  createAuthenticationHttpStatusError,
  createHttpStatusError,
  isAuthenticationStatus,
} from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { cliRequestOrigin } from '@/api/client/requestOrigin';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { withUserScopedRpcSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';
import { resolveSessionControlSocketConnectTimeoutMs } from '@/session/transport/shared/sessionTimeouts';

// The incumbent Automation HTTP owner budget applies to every definition operation.
export const AUTOMATION_HTTP_TIMEOUT_MS = 15_000;

function unresolvedMutationReceipt(cause: unknown): never {
  throw Object.assign(new Error('workflow_outcome_unresolved', { cause }), { code: 'workflow_outcome_unresolved' });
}

function parseMutationReceipt<T>(raw: unknown, parse: (raw: unknown) => T): T {
  try { return parse(raw); } catch (cause) { return unresolvedMutationReceipt(cause); }
}

/** All Account Automation transports retain only closed, content-free server refusals. */
function automationHttpError(status: number, body: unknown) {
  const record = body !== null && typeof body === 'object' ? body : {};
  const codeSchema = WorkflowHttpErrorDetailsV1Schema.shape.code;
  const nativeCode = ['code', 'errorCode', 'error'].map(key => codeSchema.safeParse(Reflect.get(record, key)))
    .find(parsed => parsed.success && parsed.data !== undefined);
  const code = nativeCode?.success ? nativeCode.data : undefined;
  if (isAuthenticationStatus(status) && code === undefined) {
    return createAuthenticationHttpStatusError(status, 'Authentication failed while accessing automation');
  }
  const message = `Workflow request failed (HTTP ${status}${code ? `; ${code}` : ''})`;
  // The family already owns these semantic aliases; retain its native input.
  if (code === 'automation_disabled' || code === 'automation_not_found') return createHttpStatusError(status, message, code);
  const semanticFailure = code ? normalizeWorkflowActionThrownError(Object.assign(new Error(message), { code })) : null;
  if (semanticFailure && (semanticFailure.errorCode !== 'storage_unavailable' || code === 'storage_unavailable')) {
    // Keep the validated refusal for the Action diagnostic alongside the HTTP status.
    return Object.assign(createHttpStatusError(status, message, semanticFailure.errorCode), {
      cause: semanticFailure,
      ...('details' in semanticFailure ? { details: semanticFailure.details } : {}),
    });
  }
  return Object.assign(createHttpStatusError(status, message, 'workflow_http_error'), {
    details: WorkflowHttpErrorDetailsV1Schema.parse({ status, ...(code ? { code } : {}) }),
  });
}

function throwAutomationMutationHttpError(status: number, body: unknown): never {
  const rollback = readHomeDomainConfirmedRollbackV1(status, body);
  if (rollback) throw Object.assign(new Error(rollback.code), rollback);
  const error = automationHttpError(status, body);
  if (status >= 500) return unresolvedMutationReceipt(error);
  throw error;
}

export async function listAutomationAttentionRuns({ token, cursor, signal }: Readonly<{
  token: string; cursor?: string; signal?: AbortSignal;
}>) {
  const search = new URLSearchParams({ attention: 'required' });
  if (cursor !== undefined) search.set('cursor', cursor);
  const response = await axios.get(`${resolveServerHttpBaseUrl()}/v3/automations/runs?${search.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }, signal,
    timeout: AUTOMATION_HTTP_TIMEOUT_MS,
    validateStatus: () => true,
  });
  if (response.status < 200 || response.status >= 300) throw automationHttpError(response.status, response.data);
  return AutomationV3RunListResponseSchema.parse(response.data);
}

export async function listAutomationDefinitions(params: Readonly<Partial<AutomationDefinitionListRequest> & {
  token: string;
  signal?: AbortSignal;
}>): Promise<AutomationDefinitionListResponse> {
  const { token, signal, ...input } = params;
  const query = AutomationDefinitionListRequestSchema.parse(input);
  const search = new URLSearchParams({ limit: String(query.limit) });
  if (query.cursor) search.set('cursor', query.cursor);
  if (query.workflowDefinitionId) search.set('workflowDefinitionId', query.workflowDefinitionId);
  if (query.scopeSessionId) search.set('scopeSessionId', query.scopeSessionId);
  if (query.scope) search.set('scope', query.scope);
  const options = {
    headers: { Authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
    timeout: AUTOMATION_HTTP_TIMEOUT_MS,
    validateStatus: () => true,
  };
  const response = query.healthCheckSources !== undefined || query.subject !== undefined || query.actionId !== undefined || query.workflowDefinitionIds !== undefined || query.workflowSummaries === true || query.managedTarget !== undefined || query.managedTargetUnindexed !== undefined
    ? await axios.post(`${resolveServerHttpBaseUrl()}/v3/automations/query`, query, options)
    : await axios.get(
    `${resolveServerHttpBaseUrl()}/v3/automations?${search.toString()}`,
    options,
  );

  if (response.status < 200 || response.status >= 300) {
    throw automationHttpError(response.status, response.data);
  }
  return AutomationDefinitionListResponseSchema.parse(response.data);
}

/** Trigger-set readers consume admitted detail pages instead of hydrating summaries one by one. */
export async function readAutomationTriggerEventDeclarations(params: Readonly<{
  token: string; input: AutomationTriggerEventDeclarationsRequest; signal?: AbortSignal;
}>) {
  const response = await axios.post(`${resolveServerHttpBaseUrl()}/v3/automations/query`,
    AutomationTriggerEventDeclarationsRequestSchema.parse(params.input), {
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${params.token}` },
      ...(params.signal === undefined ? {} : { signal: params.signal }),
      timeout: AUTOMATION_HTTP_TIMEOUT_MS, validateStatus: () => true,
    });
  if (response.status < 200 || response.status >= 300) throw automationHttpError(response.status, response.data);
  return AutomationTriggerEventDeclarationsResponseSchema.parse(response.data);
}

export async function listAutomationDefinitionDetails(params: Readonly<Partial<AutomationDefinitionListRequest> & {
  token: string;
  signal?: AbortSignal;
}>): Promise<AutomationDefinitionDetailsResponse> {
  const { token, signal, ...input } = params;
  const query = AutomationDefinitionDetailsRequestSchema.parse({ ...input, details: true });
  const response = await axios.post(`${resolveServerHttpBaseUrl()}/v3/automations/query`, query, {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
    timeout: AUTOMATION_HTTP_TIMEOUT_MS,
    validateStatus: () => true,
  });
  if (response.status < 200 || response.status >= 300) {
    throw automationHttpError(response.status, response.data);
  }
  return AutomationDefinitionDetailsResponseSchema.parse(response.data);
}

/** Admission preserves the explicit Workflow correspondence supplied by the saved Automation owner. */
export async function runAutomationNowReceipt(params: Readonly<{
  token: string;
  automationId: string;
  idempotencyKey?: string | null;
  authorization?: ExternalActionExecutionAuthorizationV1;
  requiresRequesterCustody?: boolean;
  signal?: AbortSignal;
}>): Promise<AutomationV3RunMutationResponse> {
  const path = `/v3/automations/${encodeURIComponent(params.automationId)}/run-now`;
  const root = params.authorization?.binding;
  const requester = params.authorization?.requesterHttpProjection;
  if ((params.requiresRequesterCustody && !root) || root && (root.actionId !== 'workflow.trigger.run_now'
    || (root.automationId !== undefined && root.automationId !== params.automationId)
    || root.idempotencyKey !== (params.idempotencyKey ?? undefined)
    || !requester || requester.accountId !== root.accountId)) {
    throw Object.assign(new Error('credential_scope_denied'), { code: 'credential_scope_denied' });
  }
  const headers = root && requester ? await requester.createRequestHeaders({
    effectActionId: root.actionId, method: 'POST', path, ...(params.signal ? { signal: params.signal } : {}),
  }) : { Authorization: `Bearer ${params.token}`,
    ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}) };
  if (!headers) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
  const response = await axios.post(
    `${requester?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${path}`,
    undefined,
    {
      // Axios POST otherwise invents a form content type for this bodyless route.
      headers: { ...headers, 'Content-Type': false },
      ...(params.signal ? { signal: params.signal } : {}),
      timeout: AUTOMATION_HTTP_TIMEOUT_MS,
      validateStatus: () => true,
    },
  ).catch((cause: unknown) => {
    throw Object.assign(new Error('workflow_outcome_unresolved', { cause }), { code: 'workflow_outcome_unresolved' });
  });

  if (response.status < 200 || response.status >= 300) {
    return throwAutomationMutationHttpError(response.status, response.data);
  }
  try {
    return AutomationV3RunMutationResponseSchema.parse(response.data);
  } catch (cause) {
    throw Object.assign(new Error('workflow_outcome_unresolved', { cause }), { code: 'workflow_outcome_unresolved' });
  }
}

/** Account trigger writes use the current Automation owner, never a daemon-private store. */
async function requestAutomationDefinition(params: Readonly<{
  token: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; automationId?: string; body?: unknown; signal?: AbortSignal;
}>): Promise<unknown | null> {
  const response = await axios.request({
    method: params.method,
    url: `${resolveServerHttpBaseUrl()}/v3/automations${params.automationId ? `/${encodeURIComponent(params.automationId)}` : ''}`,
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${params.token}`,
      ...(params.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(params.body === undefined ? {} : { data: params.body }), timeout: AUTOMATION_HTTP_TIMEOUT_MS, validateStatus: () => true,
    ...(params.signal === undefined ? {} : { signal: params.signal }),
  }).catch((cause: unknown) => {
    if (params.method === 'GET') throw cause;
    return unresolvedMutationReceipt(cause);
  });
  if (response.status === 404 && params.method === 'GET') return null;
  if (response.status < 200 || response.status >= 300) {
    if (params.method !== 'GET') return throwAutomationMutationHttpError(response.status, response.data);
    throw automationHttpError(response.status, response.data);
  }
  return response.data;
}

export async function getAutomationDefinition(params: Readonly<{ token: string; automationId: string; signal?: AbortSignal }>): Promise<AutomationDefinitionDetail | null> {
  const raw = await requestAutomationDefinition({ ...params, method: 'GET' });
  return raw === null ? null : AutomationDefinitionDetailSchema.parse(raw);
}
export async function createAutomationDefinition(params: Readonly<{ token: string; input: AutomationDefinitionCreateRequest; signal?: AbortSignal }>): Promise<AutomationDefinitionDetail> {
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token,
    method: 'POST', signal: params.signal, body: AutomationDefinitionCreateRequestSchema.parse(params.input) }), raw => AutomationDefinitionDetailSchema.parse(raw));
}
type TeamControllerArmingDevice = Readonly<{
  credentials: StoredCredentials;
  readAuthoringFacts: (signal?: AbortSignal) => Promise<Omit<Parameters<typeof sealTeamControllerArmedWorkflowGrantV1>[0],
    'nowMs' | 'recoverySecret' | 'randomBytes' | 'requestAttestation'>>;
}>;

/** Prepare an explicitly requested arm on the device before the incumbent definition write. */
export async function updateAutomationDefinition(params: Readonly<{ token: string; automationId: string;
  input: AutomationDefinitionPatchRequest; signal?: AbortSignal; teamControllerArm?: TeamControllerArmingDevice;
}>): Promise<AutomationDefinitionDetail> {
  let body = AutomationDefinitionPatchRequestSchema.parse(params.input);
  const { teamControllerArm, signal, token } = params;
  if (teamControllerArm) {
    const rearm = () => createHttpStatusError(409, 'Automation rearm required', 'automation_rearm_required');
    const { credentials } = teamControllerArm;
    if (credentials.token !== token || credentials.encryption?.type !== 'legacy'
      || readAccountE2eeCustody(credentials) !== 'active' || body.restrictedArmingGrant !== undefined) throw rearm();
    signal?.throwIfAborted();
    const authoring = await teamControllerArm.readAuthoringFacts(signal);
    const { scope } = authoring.material;
    if (scope.accountId !== readAccountIdFromToken(token) || scope.automationId !== params.automationId
      || scope.templateVersion !== body.expectedTemplateVersion + 1) throw rearm();
    const grant = await sealTeamControllerArmedWorkflowGrantV1({ ...authoring, nowMs: Date.now(),
      recoverySecret: credentials.encryption.secret, randomBytes,
      requestAttestation: async requested => withUserScopedRpcSocket({ token, serverUrl: resolveServerHttpBaseUrl(), signal,
        connectTimeoutMs: resolveSessionControlSocketConnectTimeoutMs(),
      }, async (socket, connect, requestSignal) => {
        await connect();
        const reply = parseCapabilitiesInvokeResponse(await callSocketRpc({
          socket, target: { kind: 'machine', id: requested.delegate.machineId }, method: RPC_METHODS.CAPABILITIES_INVOKE,
          params: { id: 'tool.systemTasks', method: TEAM_CONTROLLER_ARMING_KEY_METHOD_V1, params: requested },
          content: { mode: 'plain' }, signal: requestSignal,
          origin: cliRequestOrigin({ owner: 'workflows', purpose: 'arm-team-controller', callSite: 'api/automations.ts#updateAutomationDefinition' }),
        }));
        return reply?.ok ? reply.result : null;
      }),
    });
    if (!grant) throw rearm();
    signal?.throwIfAborted();
    body = { ...body, restrictedArmingGrant: grant };
  }
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token, automationId: params.automationId,
    signal, method: 'PATCH', body }), raw => AutomationDefinitionDetailSchema.parse(raw));
}
export async function reconcileAutomationDefinition(params: Readonly<{ token: string; automationId: string; input: AutomationDefinitionReconcileRequest; signal?: AbortSignal }>): Promise<AutomationDefinitionDetail> {
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token, automationId: params.automationId,
    signal: params.signal, method: 'PUT', body: AutomationDefinitionReconcileRequestSchema.parse(params.input) }), raw => AutomationDefinitionDetailSchema.parse(raw));
}
export async function deleteAutomationDefinition(params: Readonly<{ token: string; automationId: string }>): Promise<AutomationDeleteResponse> {
  return parseMutationReceipt(await requestAutomationDefinition({ ...params, method: 'DELETE' }), raw => AutomationDeleteResponseSchema.parse(raw));
}
