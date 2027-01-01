import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE, HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER,
    parseHostedTermsOptInContextsHeader } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { WorkflowRecipientKeyUnavailableDetailsV1Schema, WorkflowResultRecipientEncryptionRequiredDetailsV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { AutomationApiError } from './automationApiError';
import { createServerFetchForActiveServer, StaleServerGenerationError, type ServerFetch, type ServerFetchOptions } from '@/sync/http/client';
import { createCapturedServerReadTransport, type CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveActiveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

export { AutomationApiError, isAutomationApiErrorCode, type AutomationApiErrorPayload } from './automationApiError';

export type AutomationRequestContext = Readonly<{
    request: ServerFetch;
    serverId: string;
    readTransport?: CapturedServerReadTransport;
    accountLifetime?: ServerAccountScopeLifetime;
    invocationSignal?: AbortSignal;
    assertCurrent?: () => void;
}>;

// JSON acquisition only. Strict family parsing and per-invocation admission stay
// in the Automation/Workflow owners; no opened definition or Run is retained.
const automationReads = createScopedResolutionSingleFlight<unknown>();

/** The native HTTP owner has already captured this active generation; no profile/auth recapture. */
export function captureNativeAutomationRequestContext(credentials?: AuthCredentials): AutomationRequestContext {
    const snapshot = getActiveServerSnapshot();
    const homeCarrier = getActiveServerHomeCarrier();
    const request = createServerFetchForActiveServer(snapshot);
    return { serverId: snapshot.serverId, request,
        readTransport: credentials ? createCapturedServerReadTransport({ serverId: snapshot.serverId, credentials,
            prepared: { endpointUrl: snapshot.serverUrl, runtimeOrigin: resolveActiveServerRuntimeOrigin(snapshot),
                homeCarrier, generation: snapshot.generation, request } })
            : apiSocket.createReadTransportForActiveServer({ endpoint: snapshot.serverUrl,
                serverId: snapshot.serverId, generation: snapshot.generation }),
        assertCurrent: () => {
            const current = getActiveServerSnapshot();
            if (current.serverId !== snapshot.serverId || current.generation !== snapshot.generation) throw new StaleServerGenerationError();
        } };
}

export async function readAutomationApiJson(path: string, init: RequestInit, options: ServerFetchOptions,
    context: AutomationRequestContext | undefined, fallback: ServerFetch, credentials?: AuthCredentials): Promise<unknown> {
    options = { recoveryRead: 'unbounded', ...options };
    context ??= captureNativeAutomationRequestContext(credentials);
    context?.assertCurrent?.();
    const method = (init.method ?? 'GET').toUpperCase();
    const abort = new AbortController();
    const retirement = context.accountLifetime?.onRetire(() => abort.abort());
    const cancellation = mergeAbortSignals([init.signal ?? undefined, context.invocationSignal, abort.signal]);
    if (!context?.readTransport) {
        const requestFn = context?.request ?? fallback;
        try {
            const result = await automationReads.run(
                JSON.stringify([context?.serverId ?? '', path, method, init.body ?? null]),
                signal => requestFn(path, { ...init, signal }, options).then(readAutomationJsonOrThrow),
                { scope: [requestFn, context?.serverId ?? ''], signal: cancellation.signal },
            );
            context?.assertCurrent?.();
            return result;
        } finally { cancellation.dispose(); retirement?.dispose(); }
    }
    const transport = context.readTransport;
    const bindingKey = transport.key;
    const scope = transport.scope ?? bindingKey;
    try {
        const result = await automationReads.run(JSON.stringify([bindingKey, path, method, init.body ?? null]),
            signal => transport.read(path, { ...init, signal }, options, readAutomationJsonOrThrow),
            { scope, signal: cancellation.signal });
        context.assertCurrent?.();
        return result;
    } finally { cancellation.dispose(); retirement?.dispose(); }
}

/** Local mutations also fence direct API readers that have no mounted Action. */
export function invalidateAutomationReadAcquisitions(context?: AutomationRequestContext): void {
    const transport = context?.readTransport;
    if (transport) automationReads.invalidate(transport.scope ?? transport.key);
    else if (context?.request) automationReads.invalidate([context.request, context.serverId]);
}

export async function readAutomationJsonOrThrow(response: Response): Promise<unknown> {
    if (!response.ok) {
        let message = `Automation API request failed: ${response.status}`;
        let code = 'automation_api_request_failed';
        let failureCause: ActionFailureCauseV1 | undefined;
        let details: AutomationApiError['details'];
        try {
            const error = await response.json();
            const record = error && typeof error === 'object'
                ? error as Record<string, unknown>
                : null;
            if (typeof record?.error === 'string') {
                message = record.error;
                code = message;
            }
            if (code === 'recipient_key_unavailable') {
                details = WorkflowRecipientKeyUnavailableDetailsV1Schema.safeParse({ reason: record?.reason }).data;
            }
            if (code === 'content_unavailable') {
                details = WorkflowResultRecipientEncryptionRequiredDetailsV1Schema.safeParse(record?.details).data;
            }
            const targetDetails = record?.details;
            // Why the computer or cloud preset can't take it, a missing checkout with its own sentence.
            if (code === 'target_unavailable' && targetDetails && typeof targetDetails === 'object'
                && 'reason' in targetDetails && typeof targetDetails.reason === 'string') {
                details = { reason: targetDetails.reason };
                if (targetDetails.reason === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 && typeof record?.message === 'string') message = record.message;
            }
            const parsedCause = ActionFailureCauseV1AnswerSchema.safeParse(record?.failureCause);
            if (parsedCause.success) failureCause = parsedCause.data;
        } catch {
            // ignore
        }
        if (code === 'terms_acceptance_required') {
            throw new AutomationApiError({ code, status: response.status, message: HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE,
                hostedTermsContexts: parseHostedTermsOptInContextsHeader(response.headers.get(HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER)),
                ...(failureCause === undefined ? {} : { failureCause }) });
        }
        throw new AutomationApiError({ code, status: response.status, message, details,
            ...(failureCause === undefined ? {} : { failureCause }) });
    }
    return await response.json();
}

export function getAutomationAuthHeaders(
    credentials: AuthCredentials,
    options: Readonly<{ includeJsonContentType?: boolean }> = {},
): Record<string, string> {
    const headers: Record<string, string> = {
        Authorization: `Bearer ${credentials.token}`,
    };
    if (options.includeJsonContentType) {
        headers['Content-Type'] = 'application/json';
    }
    return headers;
}
