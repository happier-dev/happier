import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, EMBED_SESSION_BINDING_REQUIRED_ERROR, AccountApiTokensCreateHttpInputV1Schema, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListActionInputV1Schema, AccountApiTokensListActionOutputV1Schema, AccountApiTokensReapplyProfileHttpInputV1Schema, AccountApiTokensReapplyProfileHttpOutputV1Schema, AccountApiTokensRevokeActionInputV1Schema, AccountApiTokensRevokeActionOutputV1Schema, AccountApiTokensRevokeAllActionInputV1Schema, AccountApiTokensRevokeAllActionOutputV1Schema, AccountApiTokensServerErrorV1Schema, AccountApiTokensUpdateHttpInputV1Schema, AccountApiTokensUpdateActionOutputV1Schema, type AccountApiTokenSummaryV1, type AccountApiTokensCreateHttpInputV1, type AccountApiTokensCreateActionOutputV1, type AccountApiTokensListActionInputV1, type AccountApiTokensListActionOutputV1, type AccountApiTokensReapplyProfileHttpInputV1, type AccountApiTokensReapplyProfileHttpOutputV1, type AccountApiTokensRevokeActionInputV1, type AccountApiTokensRevokeActionOutputV1, type AccountApiTokensRevokeAllActionInputV1, type AccountApiTokensRevokeAllActionOutputV1, type AccountApiTokensUpdateHttpInputV1, type AccountApiTokensUpdateActionOutputV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { resealEmbedSessionRecipientBindingV1, verifyEmbedSessionRecipientBindingV1 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV1';
import { isApiTokenStatementCurrentV2, readChosenApiTokenGrantV2, renewEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { resolveApiTokenDeploymentGrantV1, resolveOwnApiTokenGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createRemoteAssistantConsentProofV2, verifyRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { z } from 'zod/mini';

import { resolveTerminalProvisioningMaterial } from '@/auth/terminal/resolveProvisioningMaterial';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { readOwnApiTokenComputers } from '@/sync/ops/account/readOwnApiTokenComputers';
import { fetchAccountEncryptionCurrentness } from './apiAccountEncryptionMode';

import { demoUnavailableResult, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { apiSocket } from '@/sync/api/session/apiSocket';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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

export const API_TOKEN_RETRY_NEEDS_ACCESS_SAVE = 'api_token_retry_needs_access_save';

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
        await releaseCompletedServerRequest(authority);
        options?.signal?.removeEventListener('abort', abort);
        retirement.dispose();
    }
}

/** A new Embed key or scope can already have Sessions waiting for it. */
function deliverToProvenEmbed({ apiToken }: Readonly<{ apiToken: AccountApiTokenSummaryV1 }>, lifetime: ActiveServerAccountScopeLifetime): void {
    if (!apiToken.embedSessionRecipient?.binding) return;
    fireAndForget(import('@/sync/syncEngine').then(({ sync }) => sync.onEmbedScopeCommitted(lifetime)), {
        tag: 'deliver due Session envelopes after an Embed key or scope save',
    });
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
        deliverToProvenEmbed,
    );
}

export async function listCurrentAccountApiTokens(
    input: AccountApiTokensListActionInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensListActionOutputV1>> {
    return await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
        input,
        AccountApiTokensListActionInputV1Schema,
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

type CurrentAccountContentRootOptions = Readonly<{
    lifetime?: Pick<ActiveServerAccountScopeLifetime, 'scope' | 'isCurrent' | 'onRetire'>;
    signal?: AbortSignal;
}>;

/** Lends this Account's current content root for one proof only the person's own device can make or check. */
async function withCurrentAccountContentRoot<T>(
    options: CurrentAccountContentRootOptions | undefined,
    use: (root: Readonly<{ contentRoot: Uint8Array; serverIdentityId: string; accountId: string;
        scope: ServerAccountScope; request: ServerAccountRequestAuthority['request']; signal: AbortSignal }>) => T | Promise<T>,
    plain?: (context: Readonly<{ scope: ServerAccountScope; signal: AbortSignal }>) => T | Promise<T>,
): Promise<T> {
    const lifetime = options?.lifetime ?? captureActiveAccountApiTokens()?.lifetime;
    if (!lifetime?.isCurrent()) return unavailable();
    const scope = lifetime.scope;
    const serverIdentityId = resolvePortableServerIdentityForRoutingId(scope.serverId);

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
        signal.throwIfAborted();
        if (!lifetime.isCurrent()) return unavailable();
        if (currentness.mode === 'plain' && plain) return await plain({ scope, signal });
        if (!serverIdentityId) return unavailable();
        const proofMaterialUnavailable: ActionExecuteFailure = {
            ok: false, errorCode: 'api_token_encryption_not_ready', error: 'api_token_encryption_not_ready',
        };
        const material = await resolveTerminalProvisioningMaterial(credentials, currentness).catch(() => {
            throw createActionExecuteFailureError(proofMaterialUnavailable);
        });
        if (material.type !== 'dataKey' && material.type !== 'rotatedContent') {
            throw createActionExecuteFailureError(proofMaterialUnavailable);
        }
        try {
            signal.throwIfAborted();
            if (!lifetime.isCurrent()) return unavailable();
            return await use({ contentRoot: material.contentRoot, serverIdentityId, accountId: scope.accountId, scope, request: authority.request, signal });
        } finally {
            material.contentRoot.fill(0);
            if (material.type === 'dataKey') material.key.fill(0);
        }
    } finally {
        retirement.dispose();
        fireAndForget(authority?.release(), { tag: 'release API token proof authority', logError: false });
    }
}

/** Prove the rules of one connection on an encrypted Account. Plain Accounts have no content root. */
export async function createCurrentAccountApiTokenEncryptedContentProof(
    tokenId: string,
    grant: ApiTokenGrantV1 | undefined,
    options?: CurrentAccountContentRootOptions,
): Promise<string | null> {
    return await withCurrentAccountContentRoot<string | null>(options, ({ contentRoot, serverIdentityId, accountId }) => {
        if (!grant?.oauth) return unavailable();
        return createRemoteAssistantConsentProofV2({ accountContentRoot: contentRoot, serverIdentityId, accountId, tokenId, grant });
    }, () => null);
}

/** Whether the connection's rules are still the ones signed with the current Account key. */
export async function isCurrentAccountRemoteAssistantGrantProven(
    { tokenId, grant }: Pick<AccountApiTokenSummaryV1, 'tokenId' | 'grant'>,
    options?: CurrentAccountContentRootOptions,
): Promise<boolean> {
    return await withCurrentAccountContentRoot(options, ({ contentRoot, serverIdentityId, accountId }) =>
        verifyRemoteAssistantConsentProofV2({ accountContentRoot: contentRoot, serverIdentityId, accountId, tokenId,
            grant, proof: grant.oauth?.encryptedContentProof }), () => true);
}

type EmbedKeyFacts = Pick<AccountApiTokenSummaryV1, 'tokenId' | 'grant' | 'embedSessionRecipient'> & Partial<Pick<AccountApiTokenSummaryV1, 'embedConfig'>>;

/** Whether this Account still proves the Embed's key and scope, so its App keeps delivering Session keys to it. */
export async function isCurrentAccountEmbedSessionRecipientProven(
    embed: EmbedKeyFacts,
    options?: CurrentAccountContentRootOptions,
): Promise<boolean> {
    const recipient = embed.embedSessionRecipient;
    if (!recipient?.binding) return false;
    return await withCurrentAccountContentRoot(options, ({ contentRoot, serverIdentityId: homeId, accountId }) => {
        const stated = verifyEmbedSessionRecipientBindingV2({ binding: recipient.binding, contentRoot, expected: { homeId, accountId, tokenId: embed.tokenId } });
        if (stated) return stated.recipientPublicKey === recipient.publicKey && isApiTokenStatementCurrentV2(embed);
        return verifyEmbedSessionRecipientBindingV1({ binding: recipient.binding, contentRoot, expected: { homeId,
            accountId, embedTokenId: embed.tokenId, recipientPublicKey: recipient.publicKey, targets: embed.grant.targets } });
    });
}

/** The rules with an approval profile's part taken from the person's own opened profile. */
async function resolveOwnGrant(grant: ApiTokenGrantV1, { serverId, accountId }: ServerAccountScope, signal: AbortSignal): Promise<ApiTokenGrantV1> {
    if (!grant.approvalProfile) return grant;
    const [{ captureLazyActionAccountContext }, { prepareConnectionProfile }] = await Promise.all([
        import('@/sync/ops/actions/actionAccountContext'), import('@/sync/engine/settings/approvalProfileConnections')]);
    const account = await captureLazyActionAccountContext(serverId, signal, undefined, { serverId, accountId });
    try {
        return await resolveOwnApiTokenGrantV1(grant, async profileId => {
            const prepared = await prepareConnectionProfile(account, profileId, 'retry', signal);
            if (!prepared.ok) throw createActionExecuteFailureError(prepared);
            return prepared;
        }) ?? unavailable();
    } finally { account.dispose(); }
}

/** Resolve an assistant's named rules from the Account before sending and, on E2EE, signing them. */
export async function prepareCurrentAccountRemoteAssistantGrant(
    tokenId: string,
    grant: ApiTokenGrantV1,
    options?: CurrentAccountContentRootOptions,
    deployment?: AccountApiTokensUpdateHttpInputV1['deployment'],
): Promise<Readonly<{ grant: ApiTokenGrantV1; proof: string | null }>> {
    const resolve = async (scope: ServerAccountScope, signal: AbortSignal) => {
        const own = await resolveOwnGrant(grant, scope, signal);
        // Home checks this connection's stored OAuth fields on an access edit.
        return resolveApiTokenDeploymentGrantV1(grant.oauth ? { ...own, oauth: grant.oauth } : own, deployment);
    };
    return await withCurrentAccountContentRoot<Readonly<{ grant: ApiTokenGrantV1; proof: string | null }>>(options,
        async ({ scope, signal, contentRoot, serverIdentityId, accountId }) => {
            if (!grant.oauth) return unavailable();
            const resolved = await resolve(scope, signal);
            return { grant: resolved, proof: createRemoteAssistantConsentProofV2({
                accountContentRoot: contentRoot, serverIdentityId, accountId, tokenId, grant: resolved,
            }) };
        }, async ({ scope, signal }) => ({ grant: await resolve(scope, signal), proof: null }));
}

/**
 * A limited token's rules as its person last signed them, with the current rules of its approval profile. An edit starts
 * from these, not from the Home's row. Null when the statement no longer counts for this Account.
 */
export async function readCurrentAccountApiTokenOwnGrant(
    token: EmbedKeyFacts,
    options?: CurrentAccountContentRootOptions,
): Promise<ApiTokenGrantV1 | null> {
    const binding = token.embedSessionRecipient?.binding;
    if (!binding) return null;
    return await withCurrentAccountContentRoot(options, async ({ contentRoot, serverIdentityId: homeId, accountId, scope, signal }) => {
        const stated = verifyEmbedSessionRecipientBindingV2({ binding, contentRoot, expected: { homeId, accountId, tokenId: token.tokenId } });
        return stated && await resolveOwnGrant(readChosenApiTokenGrantV2(stated), scope, signal);
    });
}

/** Prepare the proofs for an already opened profile with the Account whose connections it edits. */
async function prepareAccountApiTokenProfileProofs(
    profileUpdate: NonNullable<AccountApiTokensUpdateHttpInputV1['profileUpdate']>,
    options?: CurrentAccountApiTokensOptionsV1,
    tokenId?: string,
): Promise<Readonly<{ proofs: NonNullable<AccountApiTokensReapplyProfileHttpInputV1['proofs']>; waitingCount: number; connectionProofUnavailable: boolean }>> {
    return await withCurrentAccountContentRoot({
        lifetime: options?.accountContext?.accountLifetime, signal: options?.signal,
    }, async ({ contentRoot, serverIdentityId: homeId, accountId, request, signal }) => {
        const listed = await listCurrentAccountApiTokens(tokenId ? { tokenId } : {}, options);
        if (!('tokens' in listed)) return unavailable();
        const { renewRemoteAssistantProfileProofV2 } = await import('@happier-dev/protocol/crypto/remoteAssistantConsentProof');
        const proofs: NonNullable<AccountApiTokensReapplyProfileHttpInputV1['proofs']> = [];
        let computers: Promise<Awaited<ReturnType<typeof readOwnApiTokenComputers>> | null> | undefined;
        let connectionProofUnavailable = false;
        const waiting = tokenId ? listed.tokens : listed.tokens.filter(token =>
            token.grant.approvalProfileUpdating && token.grant.approvalProfile?.profileId === profileUpdate.binding.profileId);
        for (const token of waiting) {
            const subject = { accountContentRoot: contentRoot, serverIdentityId: homeId, accountId, tokenId: token.tokenId, grant: token.grant };
            const oauthEncryptedContentProof = await renewRemoteAssistantProfileProofV2(subject, profileUpdate);
            if (oauthEncryptedContentProof) {
                proofs.push({ tokenId: token.tokenId, oauthEncryptedContentProof });
                continue;
            }
            if (tokenId === token.tokenId && token.grant.oauth) connectionProofUnavailable = true;
            const binding = token.embedSessionRecipient?.binding;
            const expected = { homeId, accountId, tokenId: token.tokenId };
            const stated = verifyEmbedSessionRecipientBindingV2({ binding, contentRoot, expected });
            if (!stated) continue;
            const grant = await resolveOwnApiTokenGrantV1({ ...readChosenApiTokenGrantV2(stated), approvalProfile: profileUpdate.binding },
                async () => ({ ok: true, update: profileUpdate }));
            if (!grant) continue;
            computers ??= readOwnApiTokenComputers({ request, homeId, accountId, contentRoot, signal }).catch(() => null);
            const ownedComputers = await computers;
            if (!ownedComputers) continue;
            const embedSessionRecipientBinding = renewEmbedSessionRecipientBindingV2({ binding, expected, contentRoot, grant, computers: ownedComputers });
            if (embedSessionRecipientBinding) proofs.push({ tokenId: token.tokenId, embedSessionRecipientBinding });
        }
        return { proofs, waitingCount: waiting.length, connectionProofUnavailable };
    }, () => ({ proofs: [], waitingCount: 0, connectionProofUnavailable: false }));
}

/** Prove changed rules, or an older Embed's changed targets, or drop a proof this Account can no longer renew. */
async function prepareEmbedSessionRecipientBinding(
    { tokenId, grant: chosen }: AccountApiTokensUpdateHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<Pick<AccountApiTokensUpdateHttpInputV1, 'grant' | 'embedSessionRecipientBinding'>> {
    const listed = await listCurrentAccountApiTokens({ tokenId }, options);
    const embed = 'tokens' in listed ? listed.tokens.find(token => token.tokenId === tokenId) : undefined;
    if (!embed?.embedSessionRecipient) return unavailable();
    const recipient = embed.embedSessionRecipient;
    return await withCurrentAccountContentRoot({
        ...(options?.accountContext ? { lifetime: options.accountContext.accountLifetime } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
    }, async ({ contentRoot, serverIdentityId: homeId, accountId, scope, request, signal }) => {
        if (embed.embedConfig && !recipient.binding?.startsWith('v2.')) return { grant: chosen, embedSessionRecipientBinding: resealEmbedSessionRecipientBindingV1({
            recipient, current: { homeId, accountId, embedTokenId: tokenId, targets: embed.grant.targets },
            targets: (chosen ?? embed.grant).targets, contentRoot, randomBytes: getRandomBytes,
        }) };
        const expected = { homeId, accountId, tokenId };
        const grant = await resolveOwnGrant(chosen ?? unavailable(), scope, signal);
        return { grant, embedSessionRecipientBinding: renewEmbedSessionRecipientBindingV2({ binding: recipient.binding, expected, contentRoot, grant,
            ...(chosen ? { editedFrom: embed } : {}),
            computers: await readOwnApiTokenComputers({ request, homeId, accountId, contentRoot, signal }) }) };
    });
}

export async function updateCurrentAccountApiToken(
    input: AccountApiTokensUpdateHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensUpdateActionOutputV1>> {
    const send = (request: AccountApiTokensUpdateHttpInputV1) => requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
        request,
        AccountApiTokensUpdateHttpInputV1Schema,
        AccountApiTokensUpdateActionOutputV1Schema,
        options,
        'write',
        request.grant === undefined ? undefined : deliverToProvenEmbed,
    );
    if (input.profileUpdate) {
        const { proofs: [proof], connectionProofUnavailable } = await prepareAccountApiTokenProfileProofs(input.profileUpdate, options, input.tokenId)
            .catch(() => ({ proofs: [], connectionProofUnavailable: false }));
        const result = await send(proof ? { ...input, ...proof } : input);
        // Scope denied alone is broad. Advise saving access only when Retry opened the grant and could not renew its proof.
        if (input.profileUpdate.kind === 'retry' && connectionProofUnavailable
            && 'errorCode' in result && result.errorCode === 'credential_scope_denied') {
            return { ...result, details: { reason: API_TOKEN_RETRY_NEEDS_ACCESS_SAVE } };
        }
        return result;
    }
    let proofRequest = input;
    if (input.grant?.oauth && input.oauthEncryptedContentProof === undefined) {
        const lifetime = options?.accountContext?.accountLifetime ?? captureActiveAccountApiTokens()?.lifetime;
        let prepared: Awaited<ReturnType<typeof prepareCurrentAccountRemoteAssistantGrant>>;
        try {
            if (!lifetime) return { ok: false, errorCode: 'api_token_encryption_not_ready', error: 'api_token_encryption_not_ready' };
            prepared = await prepareCurrentAccountRemoteAssistantGrant(input.tokenId, input.grant,
                { lifetime, signal: options?.signal }, input.deployment);
        } catch (error) {
            return parseActionExecuteFailure(error)
                ?? { ok: false, errorCode: 'api_token_encryption_not_ready', error: 'api_token_encryption_not_ready' };
        }
        if (!lifetime.isCurrent()) return { ok: false, errorCode: 'account_changed', error: 'account_changed' };
        proofRequest = { ...input, grant: prepared.grant, ...(prepared.proof === null ? {} : { oauthEncryptedContentProof: prepared.proof }) };
    }
    const result = await send(proofRequest);
    // An Embed or limited token whose rules change is refused without a new proof.
    if (!input.grant || ('errorCode' in result
        ? result.errorCode !== EMBED_SESSION_BINDING_REQUIRED_ERROR : isApiTokenStatementCurrentV2(result.apiToken))) return result;
    let proof: Awaited<ReturnType<typeof prepareEmbedSessionRecipientBinding>>;
    try {
        proof = await prepareEmbedSessionRecipientBinding(input, options);
    } catch {
        // This device can't prove the change, so the first answer and its reason stand.
        return result;
    }
    return await send({ ...input, ...proof });
}

/** Apply a saved profile and its renewed connection proofs together. */
export async function reapplyCurrentAccountApiTokensProfile(
    input: AccountApiTokensReapplyProfileHttpInputV1,
    options?: CurrentAccountApiTokensOptionsV1,
): Promise<CurrentAccountApiTokensResult<AccountApiTokensReapplyProfileHttpOutputV1 & { notUpdatedCount: number }>> {
    const { proofs, waitingCount } = await prepareAccountApiTokenProfileProofs(input.profileUpdate, options);
    const result = await requestCurrentAccountApiTokens(
        ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
        proofs.length ? { ...input, proofs } : input,
        AccountApiTokensReapplyProfileHttpInputV1Schema,
        AccountApiTokensReapplyProfileHttpOutputV1Schema,
        options,
        'write',
    );
    return 'ok' in result ? result : { ...result, notUpdatedCount: Math.max(0, waitingCount - result.updatedCount) };
}
