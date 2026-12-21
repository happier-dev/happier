import type { z } from 'zod/v4';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { AutomationSavedHealthWatchersRequestV1Schema, AutomationSavedHealthWatchersResponseV1Schema,
    AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema,
    type AutomationTriggerEventDeclarationsRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSchedulePreviewResultSchema } from '@happier-dev/protocol/automations/automationSchedule';
import { serverFetch } from '@/sync/http/client';
import { automationOccurrenceRequest, type AutomationOccurrenceActionId, type AutomationOccurrenceInput } from '@happier-dev/protocol/automations/occurrenceActions';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import {
    AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY,
    AutomationAssignmentUpdateRequestSchema,
    AutomationV3ClearRunHistoryResponseSchema,
    AutomationDeleteResponseSchema,
    AutomationDefinitionDetailSchema,
    AutomationDefinitionListResponseSchema,
    AutomationDefinitionListRequestSchema,
    AutomationDefinitionDetailsRequestSchema,
    AutomationDefinitionDetailsResponseSchema,
    AutomationDefinitionCreateRequestSchema,
    AutomationDefinitionPatchRequestSchema,
    AutomationDefinitionReconcileRequestSchema,
    AutomationTriggerDeleteRequestSchema,
    AutomationTriggerPatchRequestSchema,
    AutomationTriggerWithdrawalResponseSchema,
    AutomationV3RunDetailSchema,
    AutomationV3RunMutationResponseSchema,
    AutomationV3HostedEscrowSettingSchema,
    AutomationV3SettingsSchema,
    AutomationV3SettingsUpdateRequestSchema,
    type AutomationV3ClearRunHistoryResponse,
    type AutomationDeleteResponse,
    type AutomationDefinitionDetail,
    type AutomationDefinitionListRequest,
    type AutomationDefinitionListResponse,
    type AutomationDefinitionDetailsResponse,
    type AutomationDefinitionCreateRequest,
    type AutomationDefinitionPatchRequest,
    type AutomationDefinitionReconcileRequest,
    type AutomationV3HostedEscrowSetting,
    type AutomationV3RunDetail,
    type AutomationV3RunListItem,
    type AutomationV3RunMutationResponse,
    type AutomationV3Settings,
    type AutomationV3SettingsUpdateRequest,
} from '@happier-dev/protocol/automations/automationApiV3';

import {
    AutomationApiError,
    getAutomationAuthHeaders,
    readAutomationJsonOrThrow,
    readAutomationApiJson,
    invalidateAutomationReadAcquisitions,
    type AutomationRequestContext,
    captureNativeAutomationRequestContext,
} from './apiAutomationHttp';

export { AutomationApiError, isAutomationApiErrorCode } from './apiAutomationHttp';
export type { AutomationRequestContext } from './apiAutomationHttp';

const hostedWorkflowSiteQuery = `?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;

export type AutomationAssignmentInput = Readonly<{
    machineId: string;
    enabled?: boolean;
    priority?: number;
}>;

/** Read only the installed watcher operands admitted by the Environment owner. */
export async function listEnvironmentSavedHealthWatchers(
    credentials: AuthCredentials,
    query: z.input<typeof AutomationSavedHealthWatchersRequestV1Schema>,
    context: AutomationRequestContext,
    signal?: AbortSignal,
) {
    return AutomationSavedHealthWatchersResponseV1Schema.parse(await readAutomationApiJson('/v3/automations/query', {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(AutomationSavedHealthWatchersRequestV1Schema.parse(query)), signal,
    }, { includeAuth: false }, context, context.request, credentials));
}

/** Read-only evaluation at the saved schedule's server owner. */
export async function previewAutomationSchedule(credentials: AuthCredentials, proposedSchedule: unknown, context: AutomationRequestContext, signal?: AbortSignal) {
    return AutomationSchedulePreviewResultSchema.parse(await readAutomationApiJson('/v3/automations/query', {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify({ proposedSchedule }), signal,
    }, { includeAuth: false }, context, context.request, credentials));
}

function requestAutomation(
    credentials: AuthCredentials,
    context: AutomationRequestContext | undefined,
    path: string,
    init?: RequestInit,
): Promise<Response> {
    context ??= captureNativeAutomationRequestContext(credentials);
    const mutation = init?.method !== undefined && !['GET', 'HEAD'].includes(init.method.toUpperCase());
    if (mutation) invalidateAutomationReadAcquisitions(context);
    return (context?.request ?? serverFetch)(path, init, { includeAuth: false }).finally(() => {
        if (mutation) invalidateAutomationReadAcquisitions(context);
    });
}

/** Once sent, a missing or invalid write acknowledgement cannot prove rollback. */
async function readAutomationMutationReceipt<T>(response: Promise<Response>, parse: (raw: unknown) => T): Promise<T> {
    const received = await response.catch((cause: unknown) => {
        throw Object.assign(new Error('workflow_outcome_unresolved', { cause }), { code: 'workflow_outcome_unresolved' });
    });
    if (received.status === 503) {
        const rollback = readHomeDomainConfirmedRollbackV1(received.status, await received.clone().json().catch(() => null));
        if (rollback) throw Object.assign(new Error(rollback.code), rollback);
    }
    try {
        return parse(await readAutomationJsonOrThrow(received));
    } catch (cause) {
        if (cause instanceof AutomationApiError && cause.status !== undefined && cause.status < 500) throw cause;
        throw Object.assign(new Error('workflow_outcome_unresolved', { cause }), { code: 'workflow_outcome_unresolved' });
    }
}

/** Withdraw exactly the addressed peer attachment through the existing V3 route. */
export function withdrawEnvironmentAutomationSchedule(
    credentials: AuthCredentials,
    context: AutomationRequestContext,
    input: Readonly<{ automationId: string; triggerId: string; expectedRevision: number; operation: 'pause' | 'remove' }>,
) {
    const { automationId, triggerId, expectedRevision, operation } = input;
    const exact = { triggerId, expectedRevision };
    const body = operation === 'pause' ? AutomationTriggerPatchRequestSchema.parse({ ...exact, enabled: false })
        : AutomationTriggerDeleteRequestSchema.parse(exact);
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/triggers`, {
        method: operation === 'pause' ? 'PATCH' : 'DELETE',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    }), raw => AutomationTriggerWithdrawalResponseSchema.parse(raw));
}

// Coalesced in-flight callers receive the exact same parsed JSON object from readAutomationApiJson;
// cache the validated schema projection per raw payload identity so N concurrent callers parse once.
const parsedAutomationListResponses = new WeakMap<object, AutomationDefinitionListResponse>();

function parseAutomationDefinitionListResponse(raw: unknown): AutomationDefinitionListResponse {
    if (raw !== null && typeof raw === 'object') {
        const cached = parsedAutomationListResponses.get(raw);
        if (cached) {
            return { ...cached, automations: [...cached.automations] };
        }
        const parsed = AutomationDefinitionListResponseSchema.parse(raw);
        parsedAutomationListResponses.set(raw, parsed);
        return { ...parsed, automations: [...parsed.automations] };
    }
    return AutomationDefinitionListResponseSchema.parse(raw);
}

/**
 * Current list items deliberately exclude private definition and recipe
 * content. Consumers that need those bytes must read the exact definition.
 */
export async function listAutomationDefinitions(
    credentials: AuthCredentials,
    params: Readonly<Partial<AutomationDefinitionListRequest>> = {},
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionListResponse> {
    const query = AutomationDefinitionListRequestSchema.parse(params);
    const search = new URLSearchParams({ limit: String(query.limit) });
    if (query.cursor) search.set('cursor', query.cursor);
    // The server's indexed filters serve trigger-set lookups without an Account-wide scan.
    if (query.workflowDefinitionId !== undefined) search.set('workflowDefinitionId', query.workflowDefinitionId);
    if (query.scopeSessionId !== undefined) search.set('scopeSessionId', query.scopeSessionId);
    if (query.scope !== undefined) search.set('scope', query.scope);
    const selectedPage = query.automationIds !== undefined || query.healthCheckSources !== undefined || query.subject !== undefined || query.actionId !== undefined || query.workflowDefinitionIds !== undefined || query.workflowSummaries === true || query.managedTarget !== undefined
        || query.managedTargetUnindexed !== undefined || query.hostedDataViewArtifactId !== undefined;
    const raw = await readAutomationApiJson(selectedPage ? '/v3/automations/query' : `/v3/automations?${search.toString()}`, {
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: selectedPage }),
        ...(selectedPage ? { method: 'POST', body: JSON.stringify(query) } : {}),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return parseAutomationDefinitionListResponse(raw);
}

/** One demanded private definition page, with the same selection and cursor owner as summaries. */
export async function readAutomationTriggerEventDeclarations(credentials: AuthCredentials,
    input: AutomationTriggerEventDeclarationsRequest, context?: AutomationRequestContext) {
    const raw = await readAutomationApiJson('/v3/automations/query', {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(AutomationTriggerEventDeclarationsRequestSchema.parse(input)),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return AutomationTriggerEventDeclarationsResponseSchema.parse(raw);
}

export async function listAutomationDefinitionDetails(
    credentials: AuthCredentials,
    params: Readonly<Partial<AutomationDefinitionListRequest>> = {},
    context?: AutomationRequestContext,
    options?: Readonly<{ hostedWorkflowSite?: true }>,
): Promise<AutomationDefinitionDetailsResponse> {
    const query = AutomationDefinitionDetailsRequestSchema.parse({ ...params, details: true });
    const raw = await readAutomationApiJson(`/v3/automations/query${options?.hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`, {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(query),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return AutomationDefinitionDetailsResponseSchema.parse(raw);
}

/** Account-scoped settings are read through their strict owner, never inferred from definitions or runs. */
export async function getAutomationSettings(
    credentials: AuthCredentials,
    context?: AutomationRequestContext,
): Promise<AutomationV3Settings> {
    const raw = await readAutomationApiJson('/v3/automations/settings', {
        headers: getAutomationAuthHeaders(credentials),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return AutomationV3SettingsSchema.parse(raw);
}

/** The person's choice to let this Home hold encrypted Workflows. One attempt: a failed read is not a yes. */
export async function getAutomationHostedEscrowSetting(
    credentials: AuthCredentials,
    context: AutomationRequestContext,
    signal?: AbortSignal,
): Promise<AutomationV3HostedEscrowSetting> {
    const raw = await readAutomationApiJson('/v3/automations/settings/hosted-escrow', {
        headers: getAutomationAuthHeaders(credentials), ...(signal ? { signal } : {}),
    }, { includeAuth: false, recoveryRead: false }, context, context.request, credentials);
    return AutomationV3HostedEscrowSettingSchema.parse(raw);
}

/** Turning it off also deletes every copy this Home holds. The answer is the stored choice. */
export async function setAutomationHostedEscrowSetting(
    credentials: AuthCredentials,
    setting: AutomationV3HostedEscrowSetting,
    context: AutomationRequestContext,
    signal?: AbortSignal,
): Promise<AutomationV3HostedEscrowSetting> {
    const response = await requestAutomation(credentials, context, '/v3/automations/settings/hosted-escrow', {
        method: setting.enabled ? 'PUT' : 'DELETE',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: setting.enabled }),
        ...(setting.enabled ? { body: JSON.stringify(setting) } : {}),
        ...(signal ? { signal } : {}),
    });
    if (!setting.enabled && response.status === 204) return { enabled: false };
    return AutomationV3HostedEscrowSettingSchema.parse(await readAutomationJsonOrThrow(response));
}

/** A complete strict record replaces the server-owned Automation settings projection. */
export async function updateAutomationSettings(
    credentials: AuthCredentials,
    input: AutomationV3SettingsUpdateRequest,
    context?: AutomationRequestContext,
): Promise<AutomationV3Settings> {
    const body = AutomationV3SettingsUpdateRequestSchema.parse(input);
    const response = await requestAutomation(credentials, context, '/v3/automations/settings', {
        method: 'PUT',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    });
    const raw = await readAutomationJsonOrThrow(response);
    return AutomationV3SettingsSchema.parse(raw);
}

/** Direct authenticated definition read; this is the only UI API that returns private Event authoring content. */
export async function getAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
    options?: Readonly<{ dataViewReview?: true; hostedWorkflowSite?: true }>,
): Promise<AutomationDefinitionDetail> {
    const search = new URLSearchParams();
    if (options?.dataViewReview) search.set('dataViewReview', '1');
    if (options?.hostedWorkflowSite) search.set(AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY, '1');
    const encoded = search.toString();
    const query = encoded ? `?${encoded}` : '';
    const raw = await readAutomationApiJson(`/v3/automations/${encodeURIComponent(automationId)}${query}`, {
        headers: getAutomationAuthHeaders(credentials),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return AutomationDefinitionDetailSchema.parse(raw);
}

export async function createAutomationDefinition(
    credentials: AuthCredentials,
    input: AutomationDefinitionCreateRequest,
    context?: AutomationRequestContext,
    options?: Readonly<{ hostedWorkflowSite?: true }>,
): Promise<AutomationDefinitionDetail> {
    const body = AutomationDefinitionCreateRequestSchema.parse(input);
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations${options?.hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

export async function updateAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    input: AutomationDefinitionPatchRequest,
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionDetail> {
    const body = AutomationDefinitionPatchRequestSchema.parse(input);
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}`, {
        method: 'PATCH',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

/** One visible full-editor Save, committed by the canonical server owner. */
export async function reconcileAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    input: AutomationDefinitionReconcileRequest,
    context?: AutomationRequestContext,
    options?: Readonly<{ hostedWorkflowSite?: true }>,
): Promise<AutomationDefinitionDetail> {
    const body = AutomationDefinitionReconcileRequestSchema.parse(input);
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}${options?.hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`, {
        method: 'PUT',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

/** Lifecycle mutations remain on the definition owner for Event Automations. */
export async function pauseAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionDetail> {
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/pause`, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

export async function resumeAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionDetail> {
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/resume`, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

export async function replaceAutomationDefinitionAssignments(
    credentials: AuthCredentials,
    automationId: string,
    assignments: ReadonlyArray<AutomationAssignmentInput>,
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionDetail> {
    const body = AutomationAssignmentUpdateRequestSchema.parse({ assignments });
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/assignments`, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body),
    }), raw => AutomationDefinitionDetailSchema.parse(raw));
}

/**
 * Admits one occurrence and returns the whole receipt.
 *
 * The receipt's optional `workflowRun` is the server's explicit statement that
 * this admitted Run is a managed workflow, and the Protocol schema already
 * proves its id is the returned Run's id. Keeping it here is what lets a caller
 * open the exact managed Run instead of guessing from a recipe shape or
 * reaching for the newest history row. A legacy receipt simply omits it, and
 * callers must not synthesize one.
 */
export async function runAutomationDefinitionNow(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
    options?: Readonly<{ idempotencyKey?: string; scheduledSocialPostId?: string }>,
): Promise<AutomationV3RunMutationResponse> {
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/run-now`, {
        method: 'POST',
        headers: { ...getAutomationAuthHeaders(credentials), ...(options?.idempotencyKey === undefined
            ? {} : { 'Idempotency-Key': options.idempotencyKey }),
            ...(options?.scheduledSocialPostId ? { 'Content-Type': 'application/json' } : {}) },
        ...(options?.scheduledSocialPostId ? { body: JSON.stringify({ scheduledSocialPostId: options.scheduledSocialPostId }) } : {}),
    }), raw => AutomationV3RunMutationResponseSchema.parse(raw)).catch((cause: unknown) => {
        if (cause instanceof AutomationApiError && (cause.status === 401 || cause.status === 403)) {
            throw Object.assign(cause, { code: 'not_authenticated' });
        }
        throw cause;
    });
}

/** Direct Run detail stays route-owned; the bounded Run list never carries these private envelopes. */
export async function getAutomationRunDetail(
    credentials: AuthCredentials,
    automationId: string,
    runId: string,
    context?: AutomationRequestContext,
): Promise<AutomationV3RunDetail> {
    const raw = await readAutomationApiJson(
        `/v3/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}`,
        { headers: getAutomationAuthHeaders(credentials) },
        { includeAuth: false }, context, context?.request ?? serverFetch, credentials,
    );
    return AutomationV3RunDetailSchema.parse(raw);
}

/** Removes only server-eligible terminal Run history for one Automation. */
export async function clearAutomationRunHistory(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
): Promise<AutomationV3ClearRunHistoryResponse> {
    const response = await requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/runs/clear-history`, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials),
    });
    const raw = await readAutomationJsonOrThrow(response);
    return AutomationV3ClearRunHistoryResponseSchema.parse(raw);
}

/** Cancellation remains one Run mutation; callers receive the refreshed bounded Run projection. */
export async function mutateAutomationOccurrence(
    credentials: AuthCredentials,
    actionId: AutomationOccurrenceActionId,
    input: AutomationOccurrenceInput,
    context?: AutomationRequestContext,
): Promise<AutomationV3RunListItem> {
    const { path, body } = automationOccurrenceRequest(actionId, input);
    const response = await requestAutomation(credentials, context, path, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: body !== undefined }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await readAutomationJsonOrThrow(response);
    return AutomationV3RunMutationResponseSchema.parse(raw).run;
}

export async function deleteAutomationDefinition(
    credentials: AuthCredentials,
    automationId: string,
    context?: AutomationRequestContext,
): Promise<AutomationDeleteResponse> {
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}`, {
        method: 'DELETE',
        headers: getAutomationAuthHeaders(credentials),
    }), raw => AutomationDeleteResponseSchema.parse(raw));
}
