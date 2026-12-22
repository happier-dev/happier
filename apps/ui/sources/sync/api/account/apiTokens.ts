import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensCreateHttpInputV1Schema, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListHttpInputV1Schema, AccountApiTokensListActionOutputV1Schema, AccountApiTokensRevokeActionInputV1Schema, AccountApiTokensRevokeActionOutputV1Schema, AccountApiTokensRevokeAllActionInputV1Schema, AccountApiTokensRevokeAllActionOutputV1Schema, AccountApiTokensServerErrorV1Schema, AccountApiTokensUpdateHttpInputV1Schema, AccountApiTokensUpdateActionOutputV1Schema, type AccountApiTokensCreateHttpInputV1, type AccountApiTokensCreateActionOutputV1, type AccountApiTokensListHttpInputV1, type AccountApiTokensListActionOutputV1, type AccountApiTokensRevokeActionInputV1, type AccountApiTokensRevokeActionOutputV1, type AccountApiTokensRevokeAllActionInputV1, type AccountApiTokensRevokeAllActionOutputV1, type AccountApiTokensUpdateHttpInputV1, type AccountApiTokensUpdateActionOutputV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createRemoteAssistantConsentProofV1 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { z } from 'zod/mini';

import { resolveTerminalProvisioningMaterial } from '@/auth/terminal/resolveProvisioningMaterial';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { fetchAccountEncryptionCurrentness } from './apiAccountEncryptionMode';

import { demoUnavailableResult, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { apiSocket } from '@/sync/api/session/apiSocket';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type CurrentAccountApiTokensOptionsV1 = Readonly<{
    /** The host Action can abandon its pending request without changing Account scope. */
    signal?: AbortSignal;
    /** An Action retains its admitted Home even while another Home is focused. */
    accountContext?: Pick<LazyActionAccountContext, 'accountLifetime' | 'request'>;
}>;

type CapturedActiveAccountApiTokens = Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    serverSnapshot: ReturnType<typeof getActiveServerSnapshot>;
}>;

const UNAVAILABLE_MESSAGE = 'account_api_tokens_unavailable';

type CurrentAccountApiTokensResult<T> = T | ActionExecuteFailure;

function unavailable(): never {
    throw new Error(UNAVAILABLE_MESSAGE);
}

function networkFailure(): ActionExecuteFailure {
    return { ok: false, errorCode: 'network_error', error: 'network_error' };
}

function outcomeUnknown(): ActionExecuteFailure {
    return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
}

function invalidResponse(): ActionExecuteFailure {
    return { ok: false, errorCode: 'invalid_response', error: 'invalid_response' };
}

type CapturedAccountApiTokens = CapturedActiveAccountApiTokens | NonNullable<CurrentAccountApiTokensOptionsV1['accountContext']>;

function isCurrent(captured: CapturedAccountApiTokens): boolean {
    if ('accountLifetime' in captured) return captured.accountLifetime.isCurrent();
    const current = getActiveServerSnapshot();
    return captured.lifetime.isCurrent()
        && current.serverId === captured.serverSnapshot.serverId
        && current.generation === captured.serverSnapshot.generation;
}

function captureActiveAccountApiTokens(): CapturedActiveAccountApiTokens | null {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !lifetime.isCurrent()) return null;
    const serverSnapshot = getActiveServerSnapshot();
    if (serverSnapshot.serverId !== lifetime.scope.serverId) return null;
    return { lifetime, serverSnapshot };
}

async function requestCurrentAccountApiTokens<
    TInputSchema extends z.ZodMiniType,
    TOutputSchema extends z.ZodMiniType,
>(
    path: string,
    input: z.input<TInputSchema>,
    inputSchema: TInputSchema,
    outputSchema: TOutputSchema,
    options?: CurrentAccountApiTokensOptionsV1,
    effect: 'read' | 'write' = 'read',
    onCommitted?: (output: z.output<TOutputSchema>, lifetime: ActiveServerAccountScopeLifetime) => void,
): Promise<CurrentAccountApiTokensResult<z.output<TOutputSchema>>> {
    const request = inputSchema.parse(input);
    if (options?.signal?.aborted) return unavailable();

    const captured = options?.accountContext ?? captureActiveAccountApiTokens();
    if (!captured || !isCurrent(captured)) return unavailable();
    const lifetime = 'accountLifetime' in captured ? captured.accountLifetime : captured.lifetime;

    const controller = new AbortController();
    const abort = () => controller.abort();
    const retirement = lifetime.onRetire(abort);
    options?.signal?.addEventListener('abort', abort, { once: true });
    if (options?.signal?.aborted) abort();
    let authority: (Pick<ServerAccountRequestAuthority, 'request'> & Partial<Pick<ServerAccountRequestAuthority, 'release'>>) | null = null;
    let issued = false;

    const transportFailure = (): ActionExecuteFailure =>
        effect === 'write' && issued ? outcomeUnknown() : networkFailure();

    try {
        if (controller.signal.aborted || !isCurrent(captured)) return unavailable();
        authority = 'accountLifetime' in captured ? captured : await captureServerRequestAuthorityForServerAccountScope({
            scope: captured.lifetime.scope,
            activeRequest: (requestPath, init) => apiSocket.request(requestPath, init),
        });
        if (controller.signal.aborted || !isCurrent(captured)) return unavailable();

        let response: Response;
        try {
            response = await authority.request(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request),
                signal: controller.signal,
            }, { onIssued: () => { issued = true; } });
        } catch {
            if ((controller.signal.aborted || !isCurrent(captured)) && !issued) return unavailable();
            return transportFailure();
        }
        if (controller.signal.aborted || !isCurrent(captured)) {
            return effect === 'write' && issued ? outcomeUnknown() : unavailable();
        }
        if (response.status === 404 || response.status === 405 || response.status === 501) {
            return { ok: false, errorCode: 'unsupported', error: 'unsupported' };
        }

        let body: unknown;
        try {
            body = await response.json();
        } catch {
            return effect === 'write' && response.ok ? outcomeUnknown() : invalidResponse();
        }
        if (controller.signal.aborted || !isCurrent(captured)) {
            return effect === 'write' && issued ? outcomeUnknown() : unavailable();
        }
        if (!response.ok) {
            if (isDemoUnavailable(body)) return demoUnavailableResult();
            const parsedError = AccountApiTokensServerErrorV1Schema.safeParse(body);
            if (!parsedError.success) return invalidResponse();
            return {
                ok: false,
                errorCode: parsedError.data.error,
                error: parsedError.data.error,
            };
        }
        const parsed = outputSchema.safeParse(body);
        if (controller.signal.aborted || !isCurrent(captured)) {
            return effect === 'write' && issued ? outcomeUnknown() : unavailable();
        }
        if (!parsed.success) return effect === 'write' ? outcomeUnknown() : invalidResponse();
        onCommitted?.(parsed.data, lifetime);
        return parsed.data;
    } catch {
        if ((controller.signal.aborted || !isCurrent(captured)) && !issued) return unavailable();
        return transportFailure();
    } finally {
        await authority?.release?.();
        options?.signal?.removeEventListener('abort', abort);
        retirement.dispose();
    }
}

/**
 * One Action transport for a host-captured Account or the active Account.
 * The Account is never accepted as an input or URL part.
 */
export async function createCurrentAccountApiToken(
    input: AccountApiTokensCreateHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensCreateActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
        input,
        AccountApiTokensCreateHttpInputV1Schema,
        AccountApiTokensCreateActionOutputV1Schema,
        options,
        'write',
    );
}

export async function listCurrentAccountApiTokens(
    input: AccountApiTokensListHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensListActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
        input,
        AccountApiTokensListHttpInputV1Schema,
        AccountApiTokensListActionOutputV1Schema,
        options,
    );
}

export async function revokeCurrentAccountApiToken(
    input: AccountApiTokensRevokeActionInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensRevokeActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
        input,
        AccountApiTokensRevokeActionInputV1Schema,
        AccountApiTokensRevokeActionOutputV1Schema,
        options,
        'write',
    );
}

export async function revokeAllCurrentAccountApiTokens(
    input: AccountApiTokensRevokeAllActionInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensRevokeAllActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
        input,
        AccountApiTokensRevokeAllActionInputV1Schema,
        AccountApiTokensRevokeAllActionOutputV1Schema,
        options,
        'write',
    );
}

/** Write the person's encrypted-content consent for one OAuth token using this Account's current content root. */
export async function createCurrentAccountApiTokenEncryptedContentProof(
    tokenId: string,
    options?: Readonly<{ lifetime?: ActiveServerAccountScopeLifetime; signal?: AbortSignal }>,
): Promise<string> {
    const lifetime = options?.lifetime ?? captureActiveAccountApiTokens()?.lifetime;
    if (!lifetime?.isCurrent()) return unavailable();
    const scope = lifetime.scope;
    const serverIdentityId = resolvePortableServerIdentityForRoutingId(scope.serverId);
    if (!serverIdentityId) return unavailable();

    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    const signal = options?.signal ? AbortSignal.any([retired.signal, options.signal]) : retired.signal;
    let authority: ServerAccountRequestAuthority | undefined;
    try {
        signal.throwIfAborted();
        authority = await captureServerRequestAuthorityForServerAccountScope({
            scope,
            signal,
            activeRequest: (path, init) => apiSocket.request(path, init),
        });
        const credentials = authority.context.credentials;
        if (!credentials) return unavailable();
        const currentness = await fetchAccountEncryptionCurrentness(credentials, { request: authority.request, signal });
        const material = await resolveTerminalProvisioningMaterial(credentials, currentness);
        if (material.type !== 'dataKey' && material.type !== 'rotatedContent') return unavailable();
        try {
            signal.throwIfAborted();
            if (!lifetime.isCurrent()) return unavailable();
            return createRemoteAssistantConsentProofV1({
                accountContentRoot: material.contentRoot,
                serverIdentityId,
                accountId: scope.accountId,
                tokenId,
            });
        } finally {
            material.contentRoot.fill(0);
            if (material.type === 'dataKey') material.key.fill(0);
        }
    } finally {
        retirement.dispose();
        fireAndForget(authority?.release(), { tag: 'release API token consent authority', logError: false });
    }
}

export async function updateCurrentAccountApiToken(
    input: AccountApiTokensUpdateHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensUpdateActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
        input,
        AccountApiTokensUpdateHttpInputV1Schema,
        AccountApiTokensUpdateActionOutputV1Schema,
        options,
        'write',
        ({ apiToken }, lifetime) => {
            if (input.grant === undefined || !apiToken.embedConfig) return;
            fireAndForget(import('@/sync/syncEngine').then(({ sync }) => sync.onEmbedScopeCommitted(lifetime)), {
                tag: 'deliver due Session envelopes after an Embed scope save',
            });
        },
    );
}
