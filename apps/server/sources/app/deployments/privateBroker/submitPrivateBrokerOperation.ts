import { Dispatcher1Wrapper, getGlobalDispatcher } from 'undici/index.js';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isNodeTlsCertificateErrorCode } from '@happier-dev/protocol/connectivity/nodeTlsCertificateErrorCode';
import type { BROKER_OPERATOR_APPS_PATH } from './privateBrokerOperatorAppFacts';
import type { BROKER_STREAM_PATH } from './privateBrokerStream';
import type { BROKER_SESSIONS_PATH } from './privateBrokerSessionContract';
import type { BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1 } from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, BrokerEntrySuccessV1Schema,
    type BrokerScopedEntryWithdrawalV1, type BROKER_JOBS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BrokerSignInCompletedV1Schema, BrokerSignInStartedV1Schema, type BrokerSignInReadV1, type BrokerSignInStartV1,
} from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1,
    type SignedPrivateBrokerOperationV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    type PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1, type SignedPrivateBrokerEffectV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, type SignedPrivateBrokerDataViewArmV1,
    type SignedPrivateBrokerDataViewCancelV1Schema,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 }
    from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import type { DeploymentCredentialCustodyV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import type { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import type { z } from 'zod/mini';

export function readPrivateDeploymentBrokerOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
    return env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN?.trim() || undefined;
}

function readPrivateDeploymentBrokerSubmission(env: NodeJS.ProcessEnv) {
    const origin = readPrivateDeploymentBrokerOrigin(env);
    const token = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN?.trim();
    if (!origin || !token) return null;
    try {
        const url = new URL(origin);
        return url.protocol === 'https:' && url.origin === origin ? { url, token } : null;
    } catch {
        return null;
    }
}

export function hasPrivateDeploymentBrokerSubmission(env: NodeJS.ProcessEnv = process.env): boolean {
    return readPrivateDeploymentBrokerSubmission(env) !== null;
}

export function readDeploymentCredentialCustody(env: NodeJS.ProcessEnv = process.env): DeploymentCredentialCustodyV1 {
    return isHappierCloudCredentialDeployment(env)
        ? 'broker'
        : readServerConfig(env, SERVER_CONFIG.HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY);
}

export function isPrivateDeploymentBrokerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    return readDeploymentCredentialCustody(env) === 'broker' || Boolean(readPrivateDeploymentBrokerOrigin(env));
}

const unavailable = { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } as const;
const uncertain = { ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' } as const;

function failedToConnect(error: unknown): boolean {
    if (error instanceof AggregateError) {
        return error.errors.length > 0 && error.errors.every(failedToConnect);
    }
    if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return false;
    if (error.code === 'UND_ERR_CONNECT_TIMEOUT' || isNodeTlsCertificateErrorCode(error.code)) return true;
    if ('syscall' in error) return error.syscall === 'connect' || error.syscall === 'getaddrinfo';
    // Bun reports these DNS and TCP-open failures on the fetch error itself, without a syscall.
    return error.code === 'ECONNREFUSED' || error.code === 'ENETUNREACH' || error.code === 'EHOSTUNREACH'
        || error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN';
}

class BrokerRequestBodyReadError extends Error {}

type BrokerRequestBodyReader = Pick<ReadableStreamDefaultReader<Uint8Array>, 'read' | 'cancel' | 'releaseLock'>;
type BrokerRequestBodySource = {
    getReader(): BrokerRequestBodyReader;
    cancel: ReadableStream<Uint8Array>['cancel'];
};

function brokerRequestBody(source: BrokerRequestBodySource): ReadableStream<Uint8Array> {
    let reader: BrokerRequestBodyReader | undefined;
    return new ReadableStream({
        async pull(controller) {
            const current = reader ??= source.getReader();
            try {
                const next = await current.read();
                if (!next.done) {
                    controller.enqueue(next.value);
                    return;
                }
                current.releaseLock();
                controller.close();
            } catch (cause) {
                current.releaseLock();
                // An upstream reader can fail with the same system codes as the Broker connection.
                throw new BrokerRequestBodyReadError('Broker request body read failed', { cause });
            }
        },
        async cancel(reason) {
            if (!reader) return await source.cancel(reason);
            try { await reader.cancel(reason); }
            finally { reader.releaseLock(); }
        },
    }, { highWaterMark: 0 });
}

// Reuse the native fetch transport and its TCP keepalive for a quiet response.
const streamingFetchOptions = () => process.versions.bun ? { timeout: false } : {
    // Older Node fetch uses the legacy Undici dispatch handler.
    dispatcher: new Dispatcher1Wrapper(getGlobalDispatcher().compose(dispatch => (options, handler) =>
        dispatch({ ...options, bodyTimeout: 0 }, handler))),
};

/** This process authenticates only to the private transport. The worker decides broker authority. */
export async function submitPrivateBrokerOperation<T extends z.ZodMiniType>(
    signed: z.infer<typeof SignedPrivateBrokerOperationV1Schema> | SignedPrivateBrokerEffectV1 | SignedPrivateBrokerDataViewArmV1
        | z.output<typeof SignedPrivateBrokerDataViewCancelV1Schema>,
    resultSchema: T,
    signal: AbortSignal,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    if (!('operation' in signed.request)) {
        return submitPrivateBrokerRequest(PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, signed, resultSchema, signal);
    }
    const operation = signed.request.operation;
    const path = operation === 'vercel.inspect' ? DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1
        : operation === 'vercel.deploy' || operation === 'vercel.rollback' ? DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1
            : operation.startsWith('dataView.') ? PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1
                : DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1;
    return submitPrivateBrokerRequest(path, signed, resultSchema, signal);
}

type PrivateBrokerBodyPath = typeof import('./privateBrokerSocialMedia').BROKER_SOCIAL_MEDIA_PATH
    | typeof import('./privateBrokerSessionContract').BROKER_SESSIONS_PATH;

type PrivateBrokerPath = typeof DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1 | typeof DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1
    | typeof import('./privateBrokerRentalWire').BROKER_RENTAL_HOME_PATH_V1
    | typeof import('./privateBrokerRentalWire').BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1
    | typeof import('@happier-dev/protocol/broker/brokerRentalCloseV1').BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1
    | typeof PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1 | typeof PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1
    | typeof PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1 | typeof DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1
    | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1
    | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1 | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1
    | typeof PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 | typeof PRIVATE_WEBHOOK_VERIFICATION_PATH_V1
    | typeof import('./privateBrokerTeamStartPermissionWire').BROKER_TEAM_COMPUTE_PERMISSIONS_PATH
    | typeof BROKER_PERMISSIONS_PATH_V1 | typeof BROKER_WITHDRAW_PERMISSION_PATH_V1
    | typeof import('@happier-dev/protocol/broker/brokerMachineRepairV1').BROKER_MACHINE_REPAIR_SETUP_PATH_V1
    | typeof import('@happier-dev/protocol/broker/brokerMachineRepairV1').BROKER_MACHINE_REPAIR_RESTART_PATH_V1
    | typeof BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1
    | typeof import('@happier-dev/protocol/broker/brokerRentalManualCompletionV1').BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1
    | typeof BROKER_ENTRIES_PATH_V1 | typeof BROKER_JOBS_PATH_V1 | typeof BROKER_WITHDRAW_ENTRY_PATH_V1
    | typeof BROKER_OPERATOR_APPS_PATH | typeof BROKER_STREAM_PATH
    | typeof BROKER_SESSIONS_PATH;

/** Fixed private broker routes share origin pinning and typed transport outcomes. */
export async function submitPrivateBrokerRequest<T extends z.ZodMiniType>(
    path: PrivateBrokerPath, input: unknown, resultSchema: T, signal: AbortSignal,
    env: NodeJS.ProcessEnv = process.env,
    query?: URLSearchParams,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    const response = await submitPrivateBrokerRequestWithStatus(path, input, resultSchema, signal, env, query);
    return response.body;
}

/** End a scoped credential after the Home has authorized the owning mutation. */
export async function withdrawHomeBrokerCredential(input: BrokerScopedEntryWithdrawalV1, signal: AbortSignal) {
    const { v, homeId, brokerId, owner, entryDigest } = input;
    const answer = await submitPrivateBrokerRequest(
        BROKER_WITHDRAW_ENTRY_PATH_V1, { v, homeId, brokerId, owner, entryDigest }, BrokerEntrySuccessV1Schema, signal,
    );
    return answer.ok ? answer.entryDigest === entryDigest : answer.errorCode === 'broker_credential_withdrawn';
}

export function startHomeBrokerSignIn(input: BrokerSignInStartV1, signal: AbortSignal) {
    return submitPrivateBrokerRequestWithStatus(BROKER_ENTRIES_PATH_V1, input, BrokerSignInStartedV1Schema, signal);
}

export function readHomeBrokerSignIn(input: BrokerSignInReadV1, signal: AbortSignal) {
    return submitPrivateBrokerRequestWithStatus(BROKER_ENTRIES_PATH_V1, input, BrokerSignInCompletedV1Schema, signal);
}

type PrivateBrokerAnswer<T> = {
    status: number;
    body: T | z.output<typeof ActionExecuteFailureSchema>;
    cacheControl?: 'no-store';
};

/** A public relay keeps the status and no-store directive attached to the Broker's typed answer. */
export async function submitPrivateBrokerRequestWithStatus<T extends z.ZodMiniType>(
    path: PrivateBrokerPath, input: unknown, resultSchema: T, signal: AbortSignal,
    env: NodeJS.ProcessEnv = process.env,
    query?: URLSearchParams,
): Promise<PrivateBrokerAnswer<z.output<T>>> {
    const submitted = await openPinnedBrokerResponse(path, input, signal, env, query);
    return decodePrivateBrokerResponse(submitted, resultSchema);
}

export async function submitPrivateBrokerStreamBody<T extends z.ZodMiniType>(
    path: PrivateBrokerBodyPath, body: BrokerRequestBodySource, resultSchema: T, signal: AbortSignal,
    env: NodeJS.ProcessEnv,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    return (await submitPrivateBrokerStreamBodyWithStatus(path, body, resultSchema, signal, env)).body;
}

export async function submitPrivateBrokerStreamBodyWithStatus<T extends z.ZodMiniType>(
    path: PrivateBrokerBodyPath, body: BrokerRequestBodySource, resultSchema: T, signal: AbortSignal,
    env: NodeJS.ProcessEnv,
): Promise<PrivateBrokerAnswer<z.output<T>>> {
    const submitted = await openPinnedBrokerResponse(path, undefined, signal, env, undefined, streamingFetchOptions(), body);
    return decodePrivateBrokerResponse(submitted, resultSchema);
}

async function decodePrivateBrokerResponse<T extends z.ZodMiniType>(
    submitted: Awaited<ReturnType<typeof openPinnedBrokerResponse>>, resultSchema: T,
): Promise<PrivateBrokerAnswer<z.output<T>>> {
    if (!submitted.ok) return { status: submitted.status, body: submitted.body };
    const { response } = submitted;
    const metadata = {
        status: response.status,
        ...(response.headers.get('cache-control') === 'no-store' ? { cacheControl: 'no-store' as const } : {}),
    };
    try {
        const body: unknown = await response.json();
        const parsed = resultSchema.safeParse(body);
        if (parsed.success) return { ...metadata, body: parsed.data as z.output<T> };
        const failure = ActionExecuteFailureSchema.safeParse(body);
        if (failure.success) return { ...metadata, body: failure.data };
    } catch {
        return { status: 409, body: uncertain };
    }
    return { status: 409, body: uncertain };
}

/** Open the same pinned transport for a caller that consumes the reply incrementally. */
export function openPrivateBrokerResponse(
    path: PrivateBrokerPath, input: unknown, signal: AbortSignal,
    env: NodeJS.ProcessEnv = process.env,
    query?: URLSearchParams,
    stream?: BrokerRequestBodySource,
) {
    return openPinnedBrokerResponse(path, input, signal, env, query, streamingFetchOptions(), stream);
}

async function openPinnedBrokerResponse(
    path: PrivateBrokerPath | PrivateBrokerBodyPath, input: unknown, signal: AbortSignal,
    env: NodeJS.ProcessEnv, query?: URLSearchParams, options?: ReturnType<typeof streamingFetchOptions>,
    stream?: BrokerRequestBodySource,
): Promise<{ ok: true; response: Response } | { ok: false; status: number; body: typeof unavailable | typeof uncertain }> {
    const configuration = readPrivateDeploymentBrokerSubmission(env);
    if (!configuration || signal.aborted) return { ok: false, status: 503, body: unavailable };
    const { url, token } = configuration;
    url.pathname = path;
    if (query) url.search = query.toString();
    try {
        // Native fetch also consumes the runtime-specific streaming options spread into this request.
        const init: Omit<RequestInit, 'dispatcher'> & { duplex?: 'half' } = {
            ...options, method: 'POST', redirect: 'error', signal,
            headers: { authorization: `Bearer ${token}`, 'content-type': stream ? 'application/octet-stream' : 'application/json' },
            ...(stream ? { body: brokerRequestBody(stream), duplex: 'half' as const } : { body: JSON.stringify(input) }),
        };
        const response = await fetch(url, init);
        return { ok: true, response };
    } catch (error) {
        if (!signal.aborted && error instanceof Error && !(error instanceof BrokerRequestBodyReadError)
            && failedToConnect(error.cause ?? error)) {
            return { ok: false, status: 503, body: unavailable };
        }
        return { ok: false, status: 409, body: uncertain };
    }
}
