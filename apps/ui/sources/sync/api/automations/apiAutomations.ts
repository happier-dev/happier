import {
    HOME_AUTOMATION_HISTORY_GAP_RESET_PATH_V1,
    PluginEventAutomationHistoryGapResetActionResultV1Schema,
    type PluginEventAutomationHistoryGapResetActionInputV1,
} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import {
    startHomeViewCheckResponsePathV1, StartHomeViewCheckResponseInputV1Schema, StartHomeViewCheckResponseResultV1Schema,
    type StartHomeViewCheckResponseInputV1, type StartHomeViewCheckResponseResultV1,
} from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import type { z } from 'zod/v4';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { AUTOMATION_SHARED_CHART_CHECKS_PATH_V1, AutomationSharedChartChecksResponseV1AnswerSchema,
    AutomationSavedHealthWatchersRequestV1Schema, AutomationSavedHealthWatchersResponseV1Schema,
    AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema,
    isUnsupportedAutomationRunNowBodyV1, type AutomationRunNowBodyV1, type AutomationTriggerEventDeclarationsRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2, AutomationSchedulePreviewResultV2Schema } from '@happier-dev/protocol/automations/automationSchedule';
import {
    WorkflowScheduleSpendingAmountV1Schema, type WorkflowScheduleSpendingAmountV1, type WorkSpendingLimitV1,
} from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { serverFetch } from '@/sync/http/client';
import { automationOccurrenceRequest, type AutomationOccurrenceActionId, type AutomationOccurrenceInput } from '@happier-dev/protocol/automations/occurrenceActions';
import {
    AutomationTriggerSuccessorRequestSchema, AutomationTriggerSuccessorResponseAnswerSchema, type AutomationTriggerReferenceV1,
} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    sharedChartCheckConsentPathV1,
    SharedChartCheckConsentMutationV1Schema,
    SharedChartCheckConsentRefusalV1Schema,
    SharedChartCheckConsentSuccessV1AnswerSchema,
    type SharedChartCheckConsentMutationV1,
    type SharedChartCheckConsentResultV1,
} from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import {
    AUTOMATION_V3_SCHEDULE_SPENDING_USAGE_PATH,
    AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY,
    AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY,
    AutomationAssignmentUpdateRequestSchema,
    AutomationV3ClearRunHistoryResponseSchema,
    AutomationDeleteResponseSchema,
    AutomationDefinitionDetailAnswerSchema,
    AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS,
    AutomationDefinitionListItemAnswerSchema,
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
    AutomationV3RunDetailAnswerSchema,
    AutomationV3RunMutationResponseSchema,
    AutomationV3HostedEscrowSettingAnswerSchema,
    AutomationV3SettingsAnswerSchema,
    AutomationV3SettingsUpdateRequestSchema,
    type AutomationV3ClearRunHistoryResponse,
    type AutomationDeleteResponse,
    type AutomationDefinitionDetail,
    type AutomationDefinitionListRequest,
    type AutomationDefinitionDetailsRequest,
    type AutomationDefinitionListResponse,
    type AutomationDefinitionDetailsResponse,
    type AutomationDefinitionCreateRequest,
    type AutomationDefinitionPatchRequest,
    type AutomationDefinitionReconcileRequest,
    type AutomationTriggerPatchRequest,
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
import type { AutomationDefinitionUnavailableRow } from '@/sync/domains/automations/automationTypes';

export { AutomationApiError, isAutomationApiErrorCode } from './apiAutomationHttp';
export type { AutomationRequestContext } from './apiAutomationHttp';

const hostedWorkflowSiteQuery = `?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;

export type AutomationAssignmentInput = Readonly<{
    machineId: string;
    enabled?: boolean;
    priority?: number;
}>;

export async function listSharedChartChecks(
    credentials: AuthCredentials,
    artifactId: string,
    context: AutomationRequestContext,
    signal?: AbortSignal,
) {
    return AutomationSharedChartChecksResponseV1AnswerSchema.parse(await readAutomationApiJson(
        `${AUTOMATION_SHARED_CHART_CHECKS_PATH_V1}?artifactId=${encodeURIComponent(artifactId)}`, {
            headers: getAutomationAuthHeaders(credentials), signal,
        }, { includeAuth: false }, context, context.request, credentials,
    )).checks;
}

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
    return AutomationSchedulePreviewResultV2Schema.parse(await readAutomationApiJson(`/v3/automations/query?${AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2}=1`, {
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

export function updateAutomationSchedulePolicy(
    credentials: AuthCredentials,
    automationId: string,
    input: AutomationTriggerPatchRequest,
    context: AutomationRequestContext,
    signal?: AbortSignal,
): Promise<AutomationDefinitionDetail> {
    const body = AutomationTriggerPatchRequestSchema.parse(input);
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/triggers`, {
        method: 'PATCH',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(body), signal,
    }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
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

/** A definition page as read: its readable rows, plus each stored row this client could not read. */
type AutomationRowsPage<P> = P & Readonly<{ unavailableAutomations?: readonly AutomationDefinitionUnavailableRow[] }>;
export type AutomationDefinitionListPage = AutomationRowsPage<AutomationDefinitionListResponse>;
export type AutomationDefinitionDetailsPage = AutomationRowsPage<AutomationDefinitionDetailsResponse>;

type SafeParse<T> = (value: unknown) => Readonly<{ success: true; data: T }> | Readonly<{ success: false; error: Error }>;

/**
 * The one reader for Automation definition pages. One stored row this client cannot read (a trigger
 * filter on a field the schema does not declare) must not blank the Account's whole list, so each row
 * is read on its own while the page's own fields stay strict. A page that cannot be read at all is a
 * settled, non-retryable failure: the same bytes answer every retry.
 */
function parseAutomationRowsPage<P extends { automations: unknown[] }>(
    raw: unknown,
    readPage: SafeParse<P>,
    readRow: SafeParse<P['automations'][number]>,
): AutomationRowsPage<P> {
    const rows: unknown = raw !== null && typeof raw === 'object' ? Reflect.get(raw, 'automations') : undefined;
    const page = Array.isArray(rows) && rows.length <= AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS
        ? readPage({ ...(raw as Record<string, unknown>), automations: [] }) : readPage(raw);
    if (!page.success) {
        // The schema error stays the error (Action hosts map it to their own unavailable refusal); it
        // carries the Home's stored-content cause and settles the read instead of retrying it.
        throw Object.assign(page.error, { code: 'contentInvalid', retryable: false });
    }
    const automations: P['automations'][number][] = [];
    const unavailableAutomations: AutomationDefinitionUnavailableRow[] = [];
    for (const row of rows as unknown[]) {
        const parsed = readRow(row);
        if (parsed.success) {
            automations.push(parsed.data);
            continue;
        }
        const id = row !== null && typeof row === 'object' ? Reflect.get(row, 'id') : undefined;
        unavailableAutomations.push({ id: typeof id === 'string' ? id : null, reason: 'contentInvalid' });
    }
    return unavailableAutomations.length > 0
        ? { ...page.data, automations, unavailableAutomations }
        : { ...page.data, automations };
}

/**
 * For readers that must account for every stored row (cleanup over all of an Artifact's Automations, a
 * Machine's reference census): an unreadable row refuses with the same settled cause instead of being skipped.
 */
export function requireEveryAutomationRow<P extends Readonly<{ unavailableAutomations?: readonly AutomationDefinitionUnavailableRow[] }>>(page: P): P {
    if (page.unavailableAutomations?.length) {
        throw Object.assign(new Error('An Automation on this page could not be read'), { code: 'contentInvalid', retryable: false });
    }
    return page;
}

// Coalesced in-flight callers receive the exact same parsed JSON object from readAutomationApiJson;
// cache the validated schema projection per raw payload identity so N concurrent callers parse once.
const parsedAutomationListResponses = new WeakMap<object, AutomationDefinitionListPage>();

function parseAutomationDefinitionListResponse(raw: unknown): AutomationDefinitionListPage {
    const cached = raw !== null && typeof raw === 'object' ? parsedAutomationListResponses.get(raw) : undefined;
    const parsed = cached ?? parseAutomationRowsPage<AutomationDefinitionListResponse>(raw,
        value => AutomationDefinitionListResponseSchema.safeParse(value),
        value => AutomationDefinitionListItemAnswerSchema.safeParse(value));
    if (!cached && raw !== null && typeof raw === 'object') parsedAutomationListResponses.set(raw, parsed);
    return { ...parsed, automations: [...parsed.automations] };
}

/**
 * Current list items deliberately exclude private definition and recipe
 * content. Consumers that need those bytes must read the exact definition.
 */
export async function listAutomationDefinitions(
    credentials: AuthCredentials,
    params: Readonly<Partial<AutomationDefinitionListRequest>> = {},
    context?: AutomationRequestContext,
): Promise<AutomationDefinitionListPage> {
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

export async function readAutomationTriggerSuccessor(credentials: AuthCredentials, successorTriggerId: string,
    context: AutomationRequestContext, signal?: AbortSignal) {
    const raw = await readAutomationApiJson('/v3/automations/query', {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }), signal,
        body: JSON.stringify(AutomationTriggerSuccessorRequestSchema.parse({ successorTriggerId })),
    }, { includeAuth: false }, context, context.request ?? serverFetch, credentials);
    return AutomationTriggerSuccessorResponseAnswerSchema.parse(raw).triggerId;
}

export async function listAutomationDefinitionDetails(
    credentials: AuthCredentials,
    params: Readonly<Partial<Omit<AutomationDefinitionDetailsRequest, 'details'>>> = {},
    context?: AutomationRequestContext,
    options?: Readonly<{ hostedWorkflowSite?: true }>,
): Promise<AutomationDefinitionDetailsPage> {
    const query = AutomationDefinitionDetailsRequestSchema.parse({ ...params, details: true });
    const raw = await readAutomationApiJson(`/v3/automations/query${options?.hostedWorkflowSite ? hostedWorkflowSiteQuery : ''}`, {
        method: 'POST', headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(query),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return parseAutomationRowsPage<AutomationDefinitionDetailsResponse>(raw,
        value => AutomationDefinitionDetailsResponseSchema.safeParse(value),
        value => AutomationDefinitionDetailAnswerSchema.safeParse(value));
}

/** Account-scoped settings are read through their strict owner, never inferred from definitions or runs. */
export async function getAutomationSettings(
    credentials: AuthCredentials,
    context?: AutomationRequestContext,
): Promise<AutomationV3Settings> {
    const raw = await readAutomationApiJson('/v3/automations/settings', {
        headers: getAutomationAuthHeaders(credentials),
    }, { includeAuth: false }, context, context?.request ?? serverFetch, credentials);
    return AutomationV3SettingsAnswerSchema.parse(raw);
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
    return AutomationV3HostedEscrowSettingAnswerSchema.parse(raw);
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
    return AutomationV3HostedEscrowSettingAnswerSchema.parse(await readAutomationJsonOrThrow(response));
}

/** Changes the named Automation settings on the server and returns the whole record. */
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
    return AutomationV3SettingsAnswerSchema.parse(raw);
}

export type ScheduleSpendingUsageRequest = Readonly<{
    automationId: string;
    triggerId: string;
    basis: WorkSpendingLimitV1['basis'];
    timeZoneOffsetMinutes: number;
}>;

export async function getAutomationScheduleSpendingUsage(
    credentials: AuthCredentials,
    input: ScheduleSpendingUsageRequest,
    context: AutomationRequestContext,
    signal?: AbortSignal,
): Promise<WorkflowScheduleSpendingAmountV1> {
    const path = AUTOMATION_V3_SCHEDULE_SPENDING_USAGE_PATH
        .replace(':id', encodeURIComponent(input.automationId))
        .replace(':triggerId', encodeURIComponent(input.triggerId));
    const query = new URLSearchParams({ basis: input.basis, timeZoneOffsetMinutes: String(input.timeZoneOffsetMinutes) });
    const raw = await readAutomationApiJson(`${path}?${query}`, {
        headers: getAutomationAuthHeaders(credentials), signal,
    }, { includeAuth: false }, context, context.request, credentials);
    return WorkflowScheduleSpendingAmountV1Schema.parse(raw);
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
    return AutomationDefinitionDetailAnswerSchema.parse(raw);
}

export type SharedChartCheckConsentOutcome = SharedChartCheckConsentResultV1
    | { ok: false; error: 'present_user_required' };

function readSharedChartCheckConsentRefusal(error: unknown): SharedChartCheckConsentOutcome {
    if (error instanceof AutomationApiError) {
        if (error.code === 'present_user_required') return { ok: false, error: error.code };
        const refusal = SharedChartCheckConsentRefusalV1Schema.safeParse({ ok: false, error: error.code });
        if (refusal.success) return refusal.data;
    }
    throw error;
}

export async function readSharedChartCheckConsent(
    credentials: AuthCredentials,
    checkRef: AutomationTriggerReferenceV1,
    context: AutomationRequestContext,
    signal?: AbortSignal,
): Promise<SharedChartCheckConsentOutcome> {
    try {
        const raw = await readAutomationApiJson(sharedChartCheckConsentPathV1(checkRef), {
            headers: getAutomationAuthHeaders(credentials), signal,
        }, { includeAuth: false }, context, context.request, credentials);
        return SharedChartCheckConsentSuccessV1AnswerSchema.parse(raw);
    } catch (error) {
        return readSharedChartCheckConsentRefusal(error);
    }
}

export async function resetHomeAutomationHistoryGap(
    credentials: AuthCredentials,
    input: PluginEventAutomationHistoryGapResetActionInputV1,
    context: AutomationRequestContext,
    signal: AbortSignal,
) {
    return readAutomationMutationReceipt(requestAutomation(credentials, context, HOME_AUTOMATION_HISTORY_GAP_RESET_PATH_V1, {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(input),
        signal,
    }), raw => PluginEventAutomationHistoryGapResetActionResultV1Schema.parse(raw));
}

export async function startHomeViewCheckResponse(
    credentials: AuthCredentials,
    trigger: AutomationTriggerReferenceV1,
    input: StartHomeViewCheckResponseInputV1,
    context: AutomationRequestContext,
): Promise<StartHomeViewCheckResponseResultV1> {
    context.assertCurrent?.();
    return readAutomationMutationReceipt(requestAutomation(credentials, context, startHomeViewCheckResponsePathV1(trigger), {
        method: 'POST',
        headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
        body: JSON.stringify(StartHomeViewCheckResponseInputV1Schema.parse(input)),
    }), raw => StartHomeViewCheckResponseResultV1Schema.parse(raw));
}

export async function updateSharedChartCheckConsent(
    credentials: AuthCredentials,
    checkRef: AutomationTriggerReferenceV1,
    mutation: SharedChartCheckConsentMutationV1,
    context: AutomationRequestContext,
): Promise<SharedChartCheckConsentOutcome> {
    const body = SharedChartCheckConsentMutationV1Schema.parse(mutation);
    context.assertCurrent?.();
    try {
        return await readAutomationMutationReceipt(requestAutomation(credentials, context, sharedChartCheckConsentPathV1(checkRef), {
            method: 'POST',
            headers: getAutomationAuthHeaders(credentials, { includeJsonContentType: true }),
            body: JSON.stringify(body),
        }), raw => SharedChartCheckConsentSuccessV1AnswerSchema.parse(raw));
    } catch (error) {
        return readSharedChartCheckConsentRefusal(error);
    }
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
    }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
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
    }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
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
    }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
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
    }), raw => AutomationDefinitionDetailAnswerSchema.parse(raw));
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
    options?: Readonly<AutomationRunNowBodyV1 & { idempotencyKey?: string; authorityCeiling?: 'account_automation' }>,
): Promise<AutomationV3RunMutationResponse> {
    const { checkTriggerId, hostedCheckPress, brokerRental, privateProvisionPress, scheduledSocialDraftRevision, socialBrokerPress, workflowDefinition } = options ?? {};
    const scheduledSocialPostId = options?.scheduledSocialPostId || undefined;
    const body = checkTriggerId === undefined && hostedCheckPress === undefined && scheduledSocialPostId === undefined && privateProvisionPress === undefined
        && scheduledSocialDraftRevision === undefined && socialBrokerPress === undefined && brokerRental === undefined && workflowDefinition === undefined
        ? undefined : JSON.stringify({ checkTriggerId, hostedCheckPress, scheduledSocialPostId, scheduledSocialDraftRevision,
            privateProvisionPress, socialBrokerPress, brokerRental, workflowDefinition });
    return readAutomationMutationReceipt(requestAutomation(credentials, context, `/v3/automations/${encodeURIComponent(automationId)}/run-now`, {
        method: 'POST',
        headers: { ...getAutomationAuthHeaders(credentials), ...(options?.idempotencyKey === undefined
            ? {} : { 'Idempotency-Key': options.idempotencyKey }),
            // Not the person themselves: the Home must not take this for their press.
            ...(options?.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: options.authorityCeiling } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body }),
    }), raw => AutomationV3RunMutationResponseSchema.parse(raw)).catch((cause: unknown) => {
        if (privateProvisionPress && cause instanceof AutomationApiError && cause.status !== undefined
            && isUnsupportedAutomationRunNowBodyV1(cause.status, cause.code)) {
            throw new AutomationApiError({ code: 'automation_rearm_required', status: 409 });
        }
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
        `/v3/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`,
        { headers: getAutomationAuthHeaders(credentials) },
        { includeAuth: false }, context, context?.request ?? serverFetch, credentials,
    );
    return AutomationV3RunDetailAnswerSchema.parse(raw);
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
