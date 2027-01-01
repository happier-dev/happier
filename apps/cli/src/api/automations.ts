
import axios from '@/api/client/credentialAxios';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY, AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema, AutomationTriggerPatchRequestSchema, AutomationV3RunListResponseSchema,
  type AutomationTriggerPatchRequest, type AutomationTriggerEventDeclarationsRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { isUnsupportedAutomationRunNowBodyV1, type AutomationRunNowBodyV1, type AutomationRunNowSocialTarget } from '@happier-dev/protocol/automations/automationApiV3';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { WorkflowHttpErrorDetailsV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionDetailAnswerSchema, AutomationDefinitionCreateRequestSchema, AutomationDefinitionPatchRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationDeleteResponseSchema, AutomationV3RunMutationResponseSchema, type AutomationV3RunMutationResponse, type AutomationDeleteResponse, type AutomationDefinitionDetailsResponse } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationDefinitionListResponse, AutomationDefinitionListRequest, AutomationDefinitionDetail, AutomationDefinitionCreateRequest, AutomationDefinitionPatchRequest, AutomationDefinitionReconcileRequest } from '@happier-dev/protocol';

import {
  createAuthenticationHttpStatusError,
  createHttpStatusError,
  isAuthenticationStatus,
} from '@/api/client/httpStatusError';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { withUserScopedRpcSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';

// The incumbent Automation HTTP owner budget applies to every definition operation.
export const AUTOMATION_HTTP_TIMEOUT_MS = 15_000;

const hostedWorkflowSiteQuery = `?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;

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
    // Let the Workflow presenter explain a conflict while keeping its typed HTTP evidence.
    const semanticMessage = semanticFailure.errorCode === 'currentness_conflict' ? semanticFailure.errorCode : message;
    return Object.assign(createHttpStatusError(status, semanticMessage, semanticFailure.errorCode), {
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
  hostedWorkflowSite?: true;
}>): Promise<AutomationDefinitionDetailsResponse> {
  const { token, signal, hostedWorkflowSite, ...input } = params;
  const query = AutomationDefinitionDetailsRequestSchema.parse({ ...input, details: true });
  const response = await axios.post(`${resolveServerHttpBaseUrl()}/v3/automations/query${hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`, query, {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
    timeout: AUTOMATION_HTTP_TIMEOUT_MS,
    validateStatus: () => true,
  }).catch((cause: unknown) => {
    const { kind } = classifyServerEndpointError(cause, { allowMessageHeuristics: false });
    if (kind !== 'network' && kind !== 'timeout') throw cause;
    throw createActionExecuteFailureError({
      ok: false,
      errorCode: 'server_unreachable',
      error: 'server_unreachable',
      failureCause: projectActionFailureCauseV1(cause, 'automation.query'),
    });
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
  checkTriggerId?: AutomationRunNowBodyV1['checkTriggerId'];
  workflowDefinition?: AutomationRunNowBodyV1['workflowDefinition'];
  scheduledSocialPostId?: AutomationRunNowSocialTarget['scheduledSocialPostId'];
  scheduledSocialDraftRevision?: AutomationRunNowSocialTarget['scheduledSocialDraftRevision'];
  privateProvisionPress?: AutomationRunNowBodyV1['privateProvisionPress'];
  authorization?: ExternalActionExecutionAuthorizationV1;
  requiresRequesterCustody?: boolean;
  mountedHostedUiEffect?: true;
  /** Not the person themselves: the Home must not take this for their press. A signed request says so on its own. */
  authorityCeiling?: 'account_automation';
  signal?: AbortSignal;
}>): Promise<AutomationV3RunMutationResponse> {
  const path = `/v3/automations/${encodeURIComponent(params.automationId)}/run-now`;
  const { checkTriggerId, scheduledSocialPostId, scheduledSocialDraftRevision, privateProvisionPress, workflowDefinition } = params;
  const body = checkTriggerId === undefined && scheduledSocialPostId === undefined
    && scheduledSocialDraftRevision === undefined && privateProvisionPress === undefined && workflowDefinition === undefined
    ? undefined : {
        ...(checkTriggerId === undefined ? {} : { checkTriggerId }),
        ...(scheduledSocialPostId === undefined ? {} : { scheduledSocialPostId }),
        ...(scheduledSocialDraftRevision === undefined ? {} : { scheduledSocialDraftRevision }),
        ...(privateProvisionPress === undefined ? {} : { privateProvisionPress }),
        ...(workflowDefinition === undefined ? {} : { workflowDefinition }),
    };
  const root = params.authorization?.binding;
  const requester = params.authorization?.requesterHttpProjection;
  // The host stamp admits this child. Home checks the saved Social target under the requester's Account.
  const mountedCloudSocialChild = params.mountedHostedUiEffect === true && root?.actionId === ACTION_INVOKE_ACTION_ID_V1
    && scheduledSocialPostId !== undefined && privateProvisionPress === undefined;
  if ((params.requiresRequesterCustody && !root) || root && (
    !requester || requester.accountId !== root.accountId || !mountedCloudSocialChild && (
      root.actionId !== WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID
      || (root.automationId !== undefined && root.automationId !== params.automationId)
      || root.idempotencyKey !== (params.idempotencyKey ?? undefined)
      || root.scheduledSocialPostId !== scheduledSocialPostId
      || root.scheduledSocialDraftRevision !== scheduledSocialDraftRevision))) {
    throw Object.assign(new Error('credential_scope_denied'), { code: 'credential_scope_denied' });
  }
  const headers = root && requester ? await requester.createRequestHeaders({
    effectActionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, method: 'POST', path, ...(body ? { body } : {}), ...(params.signal ? { signal: params.signal } : {}),
  }) : { Authorization: `Bearer ${params.token}`,
    ...(params.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: params.authorityCeiling } : {}),
    ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}) };
  if (!headers) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
  const response = await axios.post(
    `${requester?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${path}`,
    body,
    {
      // Axios POST otherwise invents a form content type for a bodyless request.
      headers: {
        ...headers,
        ...(mountedCloudSocialChild && params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}),
        'Content-Type': body ? 'application/json' : false,
      },
      ...(params.signal ? { signal: params.signal } : {}),
      timeout: AUTOMATION_HTTP_TIMEOUT_MS,
      validateStatus: () => true,
    },
  ).catch((cause: unknown) => {
    if (cause instanceof SignedHomeAuthorizationHttpError) throw cause;
    return unresolvedMutationReceipt(cause);
  });

  if (response.status < 200 || response.status >= 300) {
    if (privateProvisionPress && isUnsupportedAutomationRunNowBodyV1(response.status, response.data?.error)) {
      throw createHttpStatusError(409, 'automation_rearm_required', 'automation_rearm_required');
    }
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
  hostedWorkflowSite?: true;
  triggerPatch?: true;
}>): Promise<unknown | null> {
  const response = await axios.request({
    method: params.method,
    url: `${resolveServerHttpBaseUrl()}/v3/automations${params.automationId ? `/${encodeURIComponent(params.automationId)}` : ''}${params.triggerPatch ? '/triggers' : ''}${params.hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`,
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

export async function getAutomationDefinition(params: Readonly<{ token: string; automationId: string; signal?: AbortSignal; hostedWorkflowSite?: true }>): Promise<AutomationDefinitionDetail | null> {
  const raw = await requestAutomationDefinition({ ...params, method: 'GET' });
  return raw === null ? null : AutomationDefinitionDetailAnswerSchema.parse(raw);
}
export async function createAutomationDefinition(params: Readonly<{ token: string; input: AutomationDefinitionCreateRequest; signal?: AbortSignal; hostedWorkflowSite?: true }>): Promise<AutomationDefinitionDetail> {
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token,
    method: 'POST', signal: params.signal, hostedWorkflowSite: params.hostedWorkflowSite, body: AutomationDefinitionCreateRequestSchema.parse(params.input) }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
}
export async function updateAutomationDefinition(params: Readonly<{ token: string; automationId: string;
  input: AutomationDefinitionPatchRequest; signal?: AbortSignal;
}>): Promise<AutomationDefinitionDetail> {
  const body = AutomationDefinitionPatchRequestSchema.parse(params.input);
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token, automationId: params.automationId,
    signal: params.signal, method: 'PATCH', body }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
}
export async function updateAutomationSchedulePolicy(params: Readonly<{ token: string; automationId: string;
  input: AutomationTriggerPatchRequest; signal?: AbortSignal;
}>): Promise<AutomationDefinitionDetail> {
  const body = AutomationTriggerPatchRequestSchema.parse(params.input);
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token, automationId: params.automationId,
    signal: params.signal, method: 'PATCH', triggerPatch: true, body }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
}
export async function reconcileAutomationDefinition(params: Readonly<{ token: string; automationId: string; input: AutomationDefinitionReconcileRequest; signal?: AbortSignal; hostedWorkflowSite?: true }>): Promise<AutomationDefinitionDetail> {
  return parseMutationReceipt(await requestAutomationDefinition({ token: params.token, automationId: params.automationId,
    signal: params.signal, hostedWorkflowSite: params.hostedWorkflowSite, method: 'PUT', body: AutomationDefinitionReconcileRequestSchema.parse(params.input) }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
}
export async function deleteAutomationDefinition(params: Readonly<{ token: string; automationId: string }>): Promise<AutomationDeleteResponse> {
  return parseMutationReceipt(await requestAutomationDefinition({ ...params, method: 'DELETE' }), raw => AutomationDeleteResponseSchema.parse(raw));
}
