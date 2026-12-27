import {
    SESSION_FOLLOW_RULES_ROUTE_V1, SESSION_FOLLOW_RULE_CIPHER_KIND_V1,
    ListSessionFollowRulesResponseV1Schema,
    type ListSessionFollowRulesResponseV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { openSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import type { OpenedSessionFollowRuleV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { createAccountScopedStoredContentHistoryReader, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { SESSION_FOLLOW_HTTP_PATHS_V1, SessionAutoFollowPreferencesResponseSchema } from '@happier-dev/protocol/sessions/follow/api';
import type { SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';

const followRulesReads = createScopedResolutionSingleFlight<SessionFollowRulesReadResult>();
const followRuleCensusReads = createScopedResolutionSingleFlight<readonly OpenedSessionFollowRule[]>();

export const SESSION_FOLLOW_HTTP_CONDITIONAL_NAMESPACE = 'session-follow';

export function cloneConditionalJsonValue<T>(value: T): T {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T;
}

export function resolveSessionFollowConditionalScope(params: Readonly<{
    serverId: string;
    accountId: string;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
    request?: object;
}>): ResolvedHttpConditionalScope | null {
    const token = params.token ?? params.credentials?.token;
    if (!token && !params.accountId.trim()) return null;
    const normalizedServerId = resolveServerProfileScopeIdForIdentifier(params.serverId) || params.serverId;
    const profile = getServerProfileById(params.serverId) ?? getServerProfileById(normalizedServerId);
    const endpointUrl = params.endpointUrl ?? profile?.canonicalServerUrl ?? profile?.serverUrl;
    return resolveHttpConditionalScope({
        namespace: SESSION_FOLLOW_HTTP_CONDITIONAL_NAMESPACE,
        serverId: normalizedServerId,
        accountId: params.accountId,
        token,
        credentials: params.credentials,
        ...(endpointUrl ? { endpointUrl } : {}),
        request: params.request,
    });
}

export type OpenedSessionFollowRule = OpenedSessionFollowRuleV1;
export type SessionFollowRulesSnapshot = Readonly<{ status: 'ready'; accountId?: string; rules: readonly OpenedSessionFollowRule[];
    defaultPreferences?: SessionAutoFollowPreferencesV1 }>
    | Readonly<{ status: 'unavailable'; reason: string }>;

/** One screen's acquired private census; provenance is checked before reuse. */
export type AcquiredSessionFollowRulesSnapshot = Readonly<{
    status: 'ready';
    serverId: string;
    accountId: string;
    mode: 'plain' | 'e2ee';
    credentialScopeKey: string;
    rules: readonly OpenedSessionFollowRule[];
    defaultPreferences?: SessionAutoFollowPreferencesV1;
}>;
export type SessionFollowRulesReadResult = AcquiredSessionFollowRulesSnapshot
    | Extract<SessionFollowRulesSnapshot, { status: 'unavailable' }>;
export type SessionFollowReadInputs = Readonly<{ rules: SessionFollowRulesReadResult }>;

/** Reuse admitted content only within its exact Home, Account, credential and mode. */
export function assertSessionFollowRulesScope(snapshot: SessionFollowRulesReadResult, current: Readonly<{
    serverId: string; accountId: string; mode: 'plain' | 'e2ee'; credentialScopeKey: string;
}>): asserts snapshot is AcquiredSessionFollowRulesSnapshot {
    if (snapshot.status !== 'ready') throw new Error(snapshot.reason);
    if (!areServerProfileIdentifiersEquivalent(snapshot.serverId, current.serverId)
        || snapshot.accountId !== current.accountId || snapshot.credentialScopeKey !== current.credentialScopeKey) {
        throw new Error('scope-retired');
    }
    if (snapshot.mode !== current.mode) throw new Error('account-mode-mismatch');
}

/** Complete private census: an unreadable neighbor cannot become an empty rule set. */
export async function readSessionFollowRuleCensus(params: Readonly<{
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
    request(path: string, init?: RequestInit): Promise<Response>;
    conditionalScope?: ResolvedHttpConditionalScope | null;
    inventory?: ListSessionFollowRulesResponseV1;
    assertCurrent(): void;
    signal?: AbortSignal;
}>): Promise<readonly OpenedSessionFollowRule[]> {
    params.assertCurrent();
    const scope = params.conditionalScope ?? null;
    let value: ListSessionFollowRulesResponseV1;
    if (params.inventory) {
        value = params.inventory;
    } else if (!scope) {
        const response = await params.request(SESSION_FOLLOW_RULES_ROUTE_V1, { method: 'GET', signal: params.signal });
        params.assertCurrent();
        if (!response.ok) throw new Error(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
            : response.status === 404 ? 'unsupported' : 'unreachable');
        value = ListSessionFollowRulesResponseV1Schema.parse(await response.json());
        params.assertCurrent();
    } else {
        const cacheKey = buildHttpConditionalCacheKey(scope, SESSION_FOLLOW_RULES_ROUTE_V1);
        const wireValue = await runCoalescedConditionalHttpRequest<ListSessionFollowRulesResponseV1>(
            cacheKey,
            async (sharedSignal, isRequestCurrent) => {
                const cached = readConditionalHttpCache<ListSessionFollowRulesResponseV1>(cacheKey);
                const response = await params.request(SESSION_FOLLOW_RULES_ROUTE_V1, {
                    method: 'GET',
                    ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                    signal: sharedSignal,
                });
                if (response.status === 304) {
                    if (!cached) {
                        deleteConditionalHttpCacheEntry(cacheKey);
                        throw new Error('unreachable');
                    }
                    const refreshedEtag = response.headers?.get?.('etag')?.trim();
                    if (isRequestCurrent() && !sharedSignal.aborted && refreshedEtag && refreshedEtag !== cached.etag) {
                        writeConditionalHttpCache(scope, cacheKey, { etag: refreshedEtag, value: cached.value });
                    }
                    return cached.value;
                }
                if (!response.ok) {
                    if (response.status === 401 || response.status === 403) {
                        invalidateConditionalHttpCacheForScope(scope);
                    } else if (isRequestCurrent() && response.status === 404) {
                        deleteConditionalHttpCacheEntry(cacheKey);
                    }
                    throw new Error(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
                        : response.status === 404 ? 'unsupported' : 'unreachable');
                }
                const parsed = ListSessionFollowRulesResponseV1Schema.parse(await response.json());
                if (isRequestCurrent() && !sharedSignal.aborted) {
                    const responseEtag = response.headers?.get?.('etag')?.trim();
                    writeConditionalHttpCache(
                        scope,
                        cacheKey,
                        responseEtag ? { etag: responseEtag, value: cloneConditionalJsonValue(parsed) } : null,
                    );
                }
                return parsed;
            },
            params.signal,
        );
        params.assertCurrent();
        value = cloneConditionalJsonValue(wireValue);
    }
    const history = createAccountScopedStoredContentHistoryReader(params.readPredecessorHistory);
    try {
        const rules: OpenedSessionFollowRule[] = [];
        for (const { content, ...rule } of value.rules) {
            const opened = await history.open({ ...params, kind: SESSION_FOLLOW_RULE_CIPHER_KIND_V1, content },
                predecessorHistory => openSessionFollowRuleContentV1({ ...rule, content, mode: params.mode, material: params.material, predecessorHistory }));
            params.signal?.throwIfAborted();
            params.assertCurrent();
            if (opened.status !== 'opened') throw new Error(opened.reason);
            rules.push({ ...rule, definition: opened.definition });
        }
        return rules;
    } finally {
        history.dispose();
    }
}

type SessionFollowRuleReadOptions = Readonly<{
    expectedAccountId?: string; rules?: SessionFollowRulesReadResult;
}>;

/** The ordinary captured Action context owns both private-rule projections. */
async function acquireSessionFollowRules(serverId: string, signal: AbortSignal | undefined,
    options: SessionFollowRuleReadOptions | undefined, includeDefaultPreferences: boolean,
): Promise<SessionFollowRulesReadResult> {
    if (options?.rules?.status === 'unavailable') return options.rules;
    if (isEmbedWindowContext()) return { status: 'unavailable', reason: 'unreachable' };
    if (!options?.rules) {
        const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
        const readKey = JSON.stringify([
            'session-follow-rules-v1',
            scopeServerId,
            options?.expectedAccountId ?? null,
            readHomeAccountReadRevision(serverId),
            includeDefaultPreferences,
        ]);
        try {
            return await followRulesReads.run(
                readKey,
                (sharedSignal) => runAcquireSessionFollowRules(serverId, sharedSignal, options, includeDefaultPreferences),
                { scope: 'session-follow-rules', signal },
            );
        } catch (error) {
            return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
        }
    }
    return await runAcquireSessionFollowRules(serverId, signal, options, includeDefaultPreferences);
}

async function runAcquireSessionFollowRules(serverId: string, signal: AbortSignal | undefined,
    options: SessionFollowRuleReadOptions | undefined, includeDefaultPreferences: boolean,
): Promise<SessionFollowRulesReadResult> {
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(serverId, signal);
        try {
            context.assertCurrent();
            if (options?.expectedAccountId !== undefined && context.accountId !== options.expectedAccountId) throw new Error('scope-retired');
            const readAdmission = async (phase: 'initial' | 'disclosure') => {
                const { encryption, identity } = await context.resolveAccountEncryption(signal);
                return resolveAccountScopedStorageContext(context.credentials, {
                    encryption, request: context.request, serverId: context.serverId, signal, usage: 'identity',
                    readIdentity: () => phase === 'initial' && identity
                        ? Promise.resolve(identity)
                        : context.readBorrowedAccountEncryptionCurrentness(signal),
                });
            };
            const account = await readAdmission('initial');
            context.assertCurrent();
            const provenance = { serverId: context.serverId, accountId: context.accountId, mode: account.mode,
                credentialScopeKey: resolveAuthCredentialsScopeKey(context.credentials) };
            const conditionalScope = resolveSessionFollowConditionalScope({
                serverId: context.serverId,
                accountId: context.accountId,
                token: context.credentials.token,
                credentials: context.credentials,
                endpointUrl: context.endpointUrl,
                request: context.request,
            });
            if (options?.rules) assertSessionFollowRulesScope(options.rules, provenance);
            const readDefaults = async () => {
                if (!includeDefaultPreferences) return undefined;
                if (options?.rules?.status === 'ready' && options.rules.defaultPreferences) return options.rules.defaultPreferences;
                if (!conditionalScope) {
                    const response = await context.request(SESSION_FOLLOW_HTTP_PATHS_V1.preferences, { method: 'GET', signal });
                    context.assertCurrent();
                    if (!response.ok) throw new Error(response.status === 401 ? 'unauthorized'
                        : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
                    return SessionAutoFollowPreferencesResponseSchema.parse(await response.json());
                }
                const prefsCacheKey = buildHttpConditionalCacheKey(conditionalScope, SESSION_FOLLOW_HTTP_PATHS_V1.preferences);
                const wirePrefs = await runCoalescedConditionalHttpRequest<unknown>(
                    prefsCacheKey,
                    async (sharedSignal, isRequestCurrent) => {
                        const cachedPrefs = readConditionalHttpCache<unknown>(prefsCacheKey);
                        const response = await context.request(SESSION_FOLLOW_HTTP_PATHS_V1.preferences, {
                            method: 'GET',
                            ...(cachedPrefs ? { headers: { 'If-None-Match': cachedPrefs.etag } } : {}),
                            signal: sharedSignal,
                        });
                        if (response.status === 304) {
                            if (!cachedPrefs) {
                                deleteConditionalHttpCacheEntry(prefsCacheKey);
                                throw new Error('unreachable');
                            }
                            const refreshedEtag = response.headers?.get?.('etag')?.trim();
                            if (isRequestCurrent() && !sharedSignal.aborted && refreshedEtag && refreshedEtag !== cachedPrefs.etag) {
                                writeConditionalHttpCache(conditionalScope, prefsCacheKey, { etag: refreshedEtag, value: cachedPrefs.value });
                            }
                            return cachedPrefs.value;
                        }
                        if (!response.ok) {
                            if (response.status === 401 || response.status === 403) {
                                invalidateConditionalHttpCacheForScope(conditionalScope);
                            } else if (isRequestCurrent() && response.status === 404) {
                                deleteConditionalHttpCacheEntry(prefsCacheKey);
                            }
                            throw new Error(response.status === 401 ? 'unauthorized'
                                : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
                        }
                        const payload: unknown = await response.json();
                        SessionAutoFollowPreferencesResponseSchema.parse(payload);
                        if (isRequestCurrent() && !sharedSignal.aborted) {
                            const responseEtag = response.headers?.get?.('etag')?.trim();
                            writeConditionalHttpCache(
                                conditionalScope,
                                prefsCacheKey,
                                responseEtag ? { etag: responseEtag, value: cloneConditionalJsonValue(payload) } : null,
                            );
                        }
                        return payload;
                    },
                    signal,
                );
                context.assertCurrent();
                return SessionAutoFollowPreferencesResponseSchema.parse(cloneConditionalJsonValue(wirePrefs));
            };
            const censusScopeKey = JSON.stringify([
                'session-follow-rule-census-v1',
                resolveServerProfileScopeIdForIdentifier(context.serverId) || context.serverId,
                context.accountId,
                provenance.credentialScopeKey,
                account.mode,
                readHomeAccountReadRevision(context.serverId),
            ]);
            const [rules, defaultPreferences] = await Promise.all([options?.rules?.status === 'ready'
                ? options.rules.rules
                : followRuleCensusReads.run(censusScopeKey, (sharedSignal) => readSessionFollowRuleCensus({
                    mode: account.mode,
                    material: account.material,
                    readPredecessorHistory: account.mode === 'e2ee' ? account.readPredecessorHistory : undefined,
                    request: context.request, conditionalScope, assertCurrent: context.assertCurrent, signal: sharedSignal,
                }), { scope: 'session-follow-rule-census', signal }), readDefaults()]);
            context.assertCurrent();
            const current = await readAdmission('disclosure');
            context.assertCurrent();
            if (current.mode !== account.mode) return { status: 'unavailable', reason: 'account-mode-mismatch' };
            if (options?.rules?.status === 'ready' && (!includeDefaultPreferences || options.rules.defaultPreferences)) return options.rules;
            return { status: 'ready', ...provenance, rules, ...(defaultPreferences ? { defaultPreferences } : {}) };
        } finally { context.dispose(); }
    } catch (error) {
        return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
    }
}

/** Rule previews and Following need the private census, independent of Activity defaults. */
export function readSessionFollowRuleInputs(serverId: string, signal?: AbortSignal, options?: SessionFollowRuleReadOptions
): Promise<SessionFollowRulesReadResult> {
    return acquireSessionFollowRules(serverId, signal, options, false);
}

/** Activity also needs the operational preferences that normalize into personal default rules. */
export function readSessionFollowRules(serverId: string, signal?: AbortSignal, options?: SessionFollowRuleReadOptions
): Promise<SessionFollowRulesReadResult> {
    return acquireSessionFollowRules(serverId, signal, options, true);
}
