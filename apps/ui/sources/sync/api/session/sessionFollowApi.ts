import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { parseSessionFollowActionResponse, resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionFollowErrorCodeV1Schema, type SessionFollowErrorCodeV1, type SetSessionFollowRequest, GetSessionFollowResponseSchema, SetSessionFollowResponseSchema, RemoveSessionFollowResponseSchema, SessionAutoFollowPreferencesResponseSchema, ReplaceSessionVoiceInclusionsResponseSchema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';
import { SessionFollowSourcesErrorCodeV1Schema, type SessionFollowSourcesErrorCodeV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { EXPLICIT_SESSION_UNFOLLOW_STATE_V1, projectSessionFollowFactsV1, type SessionAutoFollowPreferencesPatchV1, type SessionFollowFactsV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveSessionEffectiveNotificationV1 } from '@happier-dev/protocol/sessions/personal/eventEligibility';
import type { SessionFollowActionIdV1, SessionFollowActionOutputV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { FollowPreviewActionInputV1Schema, FollowRuleSetActionInputV1Schema, SessionFollowActionInputSchemasV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { equalFollowRuleReceiverV1, GetSessionFollowRuleResponseV1Schema, SetSessionFollowRuleResponseV1Schema,
    SessionFollowRuleDefinitionV1Schema, SessionFollowRuleErrorResponseV1Schema, SESSION_FOLLOW_RULE_CIPHER_KIND_V1,
    type SessionFollowRuleFailureV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { openSessionFollowRuleContentV1, sealSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import { ListAccountSessionFollowsResponseV1Schema, type ListAccountSessionFollowsResponseV1 } from '@happier-dev/protocol/sessions/follow/api';
import { ListSessionFollowSourcesResponseSchema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { openAccountScopedStoredContentWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    assertSessionFollowRulesScope,
    cloneConditionalJsonValue,
    readSessionFollowRuleCensus,
    resolveSessionFollowConditionalScope,
    type SessionFollowReadInputs,
    type SessionFollowRulesSnapshot,
} from './sessionFollowRulesApi';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { followListIncludesRulesV1, type FollowListRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowListV1';
import { FollowReceiverRefV1Schema, FollowSourceRefV1Schema, type FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';

const accountDeliveryMuteReads = createScopedResolutionSingleFlight<readonly FollowDeliveryMuteScopeV1[] | null>();
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { createServerRequestForResolvedServerScope, runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { isHomeKnownUnreachable, resolveServerAccountRequestContext, ServerScopedTransportUnavailableError } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionEffectResult } from '@/sync/domains/scope/actionAccountScopeError';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readServerUnreachableFetchCode, SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';

type PersonalFollowActionExecute = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
const executePersonalFollowAction = createFrontDoorActionExecute();

type SessionFollowApiError = SessionFollowSourcesErrorCodeV1 | SessionFollowRuleFailureV1;

export type SessionFollowApiResult<T, TError extends SessionFollowApiError = SessionFollowApiError> =
    | Readonly<{ kind: 'ok'; value: T }>
    | Readonly<{ kind: 'failed'; error: TError | 'credential_scope_denied' | 'unavailable' | typeof SERVER_UNREACHABLE_ERROR_CODE;
        actionFailure?: ActionExecuteFailure }>;

const UNAVAILABLE = Object.freeze({ kind: 'failed', error: 'unavailable' } as const);
const HOME_UNREACHABLE = Object.freeze({ kind: 'failed', error: SERVER_UNREACHABLE_ERROR_CODE } as const);
type FollowRequestFailure = typeof UNAVAILABLE | typeof HOME_UNREACHABLE;

type ResolvedFollowRequestContext = Awaited<ReturnType<typeof resolveServerAccountRequestContext>>;
type ScopedFollowRequestContext = Extract<ResolvedFollowRequestContext, { scope: 'scoped' }>;

/**
 * One currentness/credential guard for every exact-Home Follow request. Human
 * controls, Actions, and the Voice inclusion replacement all use this seam so
 * a credential rotation cannot be handled by one path and missed by another.
 */
async function withCurrentFollowRequest<T>(params: Readonly<{
    serverId: string;
    expectedAccountId?: string;
    signal?: AbortSignal;
    operation: (request: Readonly<{
        context: ScopedFollowRequestContext;
        signal: AbortSignal;
        isCurrent: () => boolean;
    }>) => Promise<T>;
}>): Promise<T | FollowRequestFailure> {
    if (!params.serverId.trim() || params.signal?.aborted) return UNAVAILABLE;
    return runWithServerAccountScopeRequestGuard<T | FollowRequestFailure>({
        scope: { serverId: params.serverId }, signal: params.signal,
        staleError: () => new Error('Follow request retired'),
    }, async ({ activeScope, signal, isCurrent, check }) => {
        if (!activeScope || !isCurrent()) return UNAVAILABLE;
        let context: ResolvedFollowRequestContext | undefined;
        try {
            context = await resolveServerAccountRequestContext({ serverId: params.serverId, preferScoped: true });
            check();
            if (context.scope !== 'scoped') return UNAVAILABLE;
            if (params.expectedAccountId !== undefined && context.targetAccountId !== params.expectedAccountId) return UNAVAILABLE;
            if (areServerProfileIdentifiersEquivalent(context.targetServerId, activeScope.serverId)
                && context.targetAccountId !== activeScope.accountId) return UNAVAILABLE;
            return await params.operation({ context, signal, isCurrent });
        } catch (error) {
            if (isCurrent() && (readServerUnreachableFetchCode(error)
                || (error instanceof ServerScopedTransportUnavailableError && isHomeKnownUnreachable(params.serverId)))) {
                return HOME_UNREACHABLE;
            }
            return UNAVAILABLE;
        } finally {
            if (context?.scope === 'scoped') await releaseCompletedServerRequest(context);
        }
    });
}

/** Shared physical transport and refusal mapping for Follow Actions and narrow relation reads. */
async function sendFollowRequest(params: Readonly<{
    send(path: string, init?: RequestInit): Promise<Response>;
    request: ReturnType<typeof resolveSessionFollowActionRequest>;
    conditionalScope: ResolvedHttpConditionalScope | null;
    signal: AbortSignal;
    isCurrent(): boolean;
    ruleTarget?: boolean;
}>): Promise<SessionFollowApiResult<unknown>> {
    const mapFailure = (status: number, payload: unknown): SessionFollowApiResult<unknown> => {
        const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(status, payload);
        if (scopeDenial) return { kind: 'failed', error: scopeDenial.errorCode };
        if (params.ruleTarget) {
            const error = SessionFollowRuleErrorResponseV1Schema.safeParse(payload);
            return error.success ? { kind: 'failed', error: error.data.error } : UNAVAILABLE;
        }
        const record = typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {};
        const error = SessionFollowSourcesErrorCodeV1Schema.safeParse(record.error);
        return error.success ? { kind: 'failed', error: error.data } : UNAVAILABLE;
    };

    const isConditionalGet = params.request.method === 'GET' && params.request.body === undefined;
    const scope = params.conditionalScope;
    if (!isConditionalGet || !scope) {
        if (!isConditionalGet && scope) {
            invalidateConditionalHttpCacheForScope(scope);
        }
        let response: Response;
        try {
            response = await params.send(params.request.path, {
                method: params.request.method,
                ...(params.request.body === undefined ? {} : {
                    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params.request.body),
                }),
                signal: params.signal,
            });
        } finally {
            if (!isConditionalGet && scope) {
                invalidateConditionalHttpCacheForScope(scope);
            }
        }
        if (!params.isCurrent()) return UNAVAILABLE;
        if (!response.ok && scope && (response.status === 401 || response.status === 403)) {
            invalidateConditionalHttpCacheForScope(scope);
        }
        const payload: unknown = await response.json();
        if (!params.isCurrent()) return UNAVAILABLE;
        if (!response.ok) return mapFailure(response.status, payload);
        return { kind: 'ok', value: payload };
    }

    const cacheKey = buildHttpConditionalCacheKey(scope, params.request.path);
    const result = await runCoalescedConditionalHttpRequest<SessionFollowApiResult<unknown>>(
        cacheKey,
        async (sharedSignal, isRequestCurrent) => {
            const cached = readConditionalHttpCache<unknown>(cacheKey);
            const response = await params.send(params.request.path, {
                method: 'GET',
                ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                signal: sharedSignal,
            });
            if (response.status === 304) {
                if (!cached) {
                    deleteConditionalHttpCacheEntry(cacheKey);
                    return UNAVAILABLE;
                }
                const refreshedEtag = response.headers?.get?.('etag')?.trim();
                if (isRequestCurrent() && !sharedSignal.aborted && refreshedEtag && refreshedEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: refreshedEtag, value: cached.value });
                }
                return { kind: 'ok', value: cached.value };
            }
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                    invalidateConditionalHttpCacheForScope(scope);
                } else if (isRequestCurrent() && response.status === 404) {
                    deleteConditionalHttpCacheEntry(cacheKey);
                }
                const payload: unknown = await response.json();
                return mapFailure(response.status, payload);
            }
            const payload: unknown = await response.json();
            if (isRequestCurrent() && !sharedSignal.aborted) {
                const responseEtag = response.headers?.get?.('etag')?.trim();
                writeConditionalHttpCache(
                    scope,
                    cacheKey,
                    responseEtag ? { etag: responseEtag, value: cloneConditionalJsonValue(payload) } : null,
                );
            }
            return { kind: 'ok', value: payload };
        },
        params.signal,
    );
    if (!params.isCurrent()) return UNAVAILABLE;
    return result.kind === 'ok' ? { kind: 'ok', value: cloneConditionalJsonValue(result.value) } : result;
}

/** Explicit private Account relations only; this does not claim a rule census. */
export async function readAccountSessionFollowRelations(scope: ServerAccountScope, page?: FollowListRequestV1, signal?: AbortSignal
): Promise<SessionFollowApiResult<ListAccountSessionFollowsResponseV1>> {
    return await withCurrentFollowRequest({
        serverId: scope.serverId, expectedAccountId: scope.accountId, signal,
        operation: async ({ context, signal, isCurrent }) => {
            const send = createServerRequestForResolvedServerScope({ context,
                activeRequest: async () => { throw new Error('Follow requires an explicit Home'); } });
            const conditionalScope = resolveSessionFollowConditionalScope({
                serverId: context.targetServerId,
                accountId: context.targetAccountId,
                token: context.token,
                credentials: context.credentials,
                endpointUrl: context.targetServerUrl,
                request: send,
            });
            const response = await sendFollowRequest({ send, conditionalScope, signal, isCurrent,
                request: resolveSessionFollowActionRequest('follow.list', { direction: 'following', receiver: { kind: 'account' }, ...page }) });
            return response.kind === 'failed' ? response : { kind: 'ok' as const, value: ListAccountSessionFollowsResponseV1Schema.parse(response.value) };
        },
    });
}

/** Reconcile the admitted server echo into the existing Session viewer carrier. */
function publishPersonalFollowSettlement(address: SessionAddress, facts: SessionFollowFactsV1): void {
    const state = getStorage().getState();
    const { serverId, sessionId } = address;
    const session = selectHomeQualifiedSession(state, sessionId, serverId, state.sessionLocalStateScope?.serverId);
    const projectViewer = (row: Pick<Session, 'viewer' | 'access' | 'accessLevel'>) => {
        const viewer = row.viewer;
        if (!viewer) return undefined;
        const defaultRelationships = viewer.follow.defaultRelationships;
        const follow = retainDeep(viewer.follow, { ...facts, ...(defaultRelationships ? { defaultRelationships } : {}) });
        if (follow === viewer.follow) return undefined;
        return { ...viewer, follow, notification: resolveSessionEffectiveNotificationV1({
            facts: follow, isSessionOwner: isSessionAccessOwner(row.access, row.accessLevel),
        }) };
    };
    if (session) {
        const viewer = projectViewer(session);
        if (viewer) state.applySessions([{ ...session, viewer }], 'projection');
        return;
    }
    state.applyServerScopedSessionListRowPatches(serverId, [{ sessionId, patch: row => {
        const viewer = projectViewer(row);
        return viewer ? { viewer } : null;
    } }]);
}

/** Shared Follow operation for the Action port and already scoped UI reads. */
export async function executeSessionFollowAction<TActionId extends SessionFollowActionIdV1>(
    { actionId, input, serverId, signal, expectedAccountId, sourceSessionId, readInputs, previewPurpose }: Readonly<{
        actionId: TActionId;
        input: unknown;
        serverId: string;
        signal?: AbortSignal;
        expectedAccountId?: string;
        sourceSessionId?: string;
        readInputs?: SessionFollowReadInputs;
        previewPurpose?: 'selection';
    }>,
): Promise<SessionFollowApiResult<SessionFollowActionOutputV1[TActionId]>> {
    if (signal?.aborted) return UNAVAILABLE;
    return await withCurrentFollowRequest({
        serverId,
        // Admission already checked the caller's intent. A started write keeps its
        // Account transport until settlement; closing its editor cannot undo it.
        // Reads still withdraw demand with the caller, and credentials revoke both.
        signal: isActionEffectResult(getActionSpec(actionId).sideEffectClass) ? undefined : signal,
        ...(expectedAccountId !== undefined ? { expectedAccountId } : {}),
        operation: async ({ context, signal: requestSignal, isCurrent }) => {
            const actionInput = SessionFollowActionInputSchemasV1[actionId].parse(input);
            const send = createServerRequestForResolvedServerScope({
                context,
                // preferScoped must never fall back to the focused Home transport.
                activeRequest: async () => { throw new Error('Follow requires an explicit Home'); },
            });
            const conditionalScope = resolveSessionFollowConditionalScope({
                serverId: context.targetServerId,
                accountId: context.targetAccountId,
                token: context.token,
                credentials: context.credentials,
                endpointUrl: context.targetServerUrl,
                request: send,
            });
            const parsedSource = FollowSourceRefV1Schema.safeParse('source' in actionInput ? actionInput.source : undefined);
            const ruleTarget = parsedSource.success && parsedSource.data.kind === 'rule' && 'receiver' in actionInput
                ? { ruleId: parsedSource.data.ruleId, receiver: FollowReceiverRefV1Schema.parse(actionInput.receiver) } : null;
            const readStorage = async (usage: AccountEncryptionReadUsage = 'fresh-authority') => {
                if (!context.credentials) throw new Error('encryption-material-unavailable');
                const account = await resolveAccountScopedStorageContext(context.credentials, {
                    encryption: context.encryption, request: send, usage, serverId: context.targetServerId, signal: requestSignal,
                });
                if (!isCurrent()) throw new Error('scope-retired');
                return account;
            };
            const readRules = async () => {
                if (readInputs?.rules.status === 'unavailable') throw new Error(readInputs.rules.reason);
                const admitted = await readStorage('identity');
                if (readInputs) {
                    if (!context.credentials) throw new Error('encryption-material-unavailable');
                    assertSessionFollowRulesScope(readInputs.rules, { serverId: context.targetServerId,
                        accountId: context.targetAccountId, mode: admitted.mode,
                        credentialScopeKey: resolveAuthCredentialsScopeKey(context.credentials) });
                    return { mode: admitted.mode, rules: readInputs.rules.rules };
                }
                const rules = await readSessionFollowRuleCensus({ ...admitted, request: send, conditionalScope, signal: requestSignal,
                    assertCurrent: () => { if (!isCurrent()) throw new Error('scope-retired'); } });
                return { mode: admitted.mode, rules };
            };
            if (actionId === 'follow.preview') {
                let rules: SessionFollowRulesSnapshot;
                let census: Awaited<ReturnType<typeof readRules>> | undefined;
                try {
                    census = await readRules();
                    rules = {
                        status: 'ready',
                        accountId: context.targetAccountId,
                        rules: previewPurpose === 'selection' ? [] : census.rules,
                    };
                } catch (error) {
                    if (!isCurrent()) return UNAVAILABLE;
                    rules = { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, requestSignal) };
                }
                const { previewSessionFollowRule } = await import('./sessionFollowRulePreview');
                const sourceSession = sourceSessionId ? (await runWithServerRequestAuthorityForServerAccountScope({
                    scope: { serverId: context.targetServerId, accountId: context.targetAccountId }, activeRequest: send,
                }, authority => readSessionSnapshotForAuthority({ authority, sessionId: sourceSessionId,
                    signal: requestSignal, isCurrent }))).session : undefined;
                const payload = await previewSessionFollowRule({ serverId: context.targetServerId,
                    accountId: context.targetAccountId, request: FollowPreviewActionInputV1Schema.parse(input), rules,
                    ...(sourceSession ? { sourceSession } : {}),
                    signal: requestSignal,
                    assertCurrent: () => { if (!isCurrent()) throw new Error('scope-retired'); },
                });
                if (census) {
                    // Same-Account disclosure borrows the held observation (P03 R3 amendment b).
                    const current = await readStorage('identity');
                    if (current.mode !== census.mode) return UNAVAILABLE;
                }
                return { kind: 'ok', value: parseSessionFollowActionResponse(actionId, input, payload) };
            }
            // Only follow.set seals: it keeps a fresh read until P03 R2; get/list/preview borrow.
            const sealUsage = actionId === 'follow.set' ? 'fresh-authority' : 'identity';
            const account = ruleTarget && actionId !== 'follow.remove' ? await readStorage(sealUsage) : null;
            const authored = ruleTarget && actionId === 'follow.set' ? FollowRuleSetActionInputV1Schema.parse(input) : null;
            const ruleContent = authored && account && ruleTarget ? sealSessionFollowRuleContentV1({ ruleId: authored.source.ruleId,
                receiver: ruleTarget.receiver, definition: SessionFollowRuleDefinitionV1Schema.parse({ ...authored.ruleDefinition, policy: authored.policy }),
                mode: account.mode, material: account.material, writePolicy: account.writePolicy }) : undefined;
            const request = resolveSessionFollowActionRequest(actionId, input, { ...(ruleContent ? { ruleContent } : {}) });
            const response = await sendFollowRequest({ send, request, conditionalScope, signal: requestSignal, isCurrent, ruleTarget: Boolean(ruleTarget) });
            if (response.kind === 'failed') return response;
            const payload = response.value;
            if (ruleTarget && account && (actionId === 'follow.get' || actionId === 'follow.set')) {
                const rule = actionId === 'follow.get' ? GetSessionFollowRuleResponseV1Schema.parse(payload).rule
                    : SetSessionFollowRuleResponseV1Schema.parse(payload).rule;
                if (rule && (rule.ruleId !== ruleTarget.ruleId || !equalFollowRuleReceiverV1(rule.receiver, ruleTarget.receiver))) return UNAVAILABLE;
                const current = await readStorage(sealUsage);
                if (current.mode !== account.mode) return UNAVAILABLE;
                const opened = rule ? await openAccountScopedStoredContentWithHistory({ ...current, kind: SESSION_FOLLOW_RULE_CIPHER_KIND_V1, content: rule.content },
                    predecessorHistory => openSessionFollowRuleContentV1({ ...rule, mode: current.mode, material: current.material, predecessorHistory })) : null;
                if (!isCurrent()) return UNAVAILABLE;
                if (opened && opened.status !== 'opened') return UNAVAILABLE;
                return { kind: 'ok', value: parseSessionFollowActionResponse(actionId, input, {
                    rule: rule && opened?.status === 'opened' ? { ruleId: rule.ruleId, receiver: rule.receiver,
                        version: rule.version, definition: opened.definition } : null,
                }) };
            }
            if (actionId === 'follow.list') {
                const list = SessionFollowActionInputSchemasV1['follow.list'].parse(input);
                if (list.direction === 'followers') return { kind: 'ok', value: parseSessionFollowActionResponse(actionId, input, payload) };
                const receiver = FollowReceiverRefV1Schema.parse(list.receiver);
                const census = followListIncludesRulesV1(list) ? await readRules() : null;
                if (census) {
                    // Same-Account disclosure borrows the held observation (P03 R3 amendment b).
                    const current = await readStorage('identity');
                    if (current.mode !== census.mode) return UNAVAILABLE;
                }
                const rows = receiver.kind === 'account'
                    ? { ...ListAccountSessionFollowsResponseV1Schema.parse(payload), sources: [] }
                    : { follows: [], ...ListSessionFollowSourcesResponseSchema.parse(payload) };
                return { kind: 'ok', value: parseSessionFollowActionResponse(actionId, input, { ...rows,
                    rules: census?.rules.filter(rule => equalFollowRuleReceiverV1(rule.receiver, receiver)) ?? [],
                    coverage: rows.continuation ? 'partial' : 'complete',
                }) };
            }
            const value = parseSessionFollowActionResponse(actionId, input, payload);
            if ((actionId === 'session.delivery.mute.set' || actionId === 'session.delivery.mute.remove')
                && 'receiver' in actionInput && actionInput.receiver.kind === 'account' && isCurrent()) {
                publishHomeAccountChange(context.targetServerId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] });
            }
            if ('receiver' in actionInput && actionInput.receiver.kind === 'account'
                && parsedSource.success && parsedSource.data.kind === 'session') {
                const address = { serverId: context.targetServerId, sessionId: parsedSource.data.sessionId };
                if (actionId === 'follow.set' && 'follow' in value && value.follow && 'sessionId' in value.follow) {
                    publishPersonalFollowSettlement(address, projectSessionFollowFactsV1(value.follow));
                } else if (actionId === 'follow.remove') {
                    publishPersonalFollowSettlement(address, projectSessionFollowFactsV1(EXPLICIT_SESSION_UNFOLLOW_STATE_V1));
                }
            }
            return { kind: 'ok', value };
        },
    });
}

/** Private receiver scopes for this exact Home/Account; null never means unmuted. */
export async function readAccountSessionDeliveryMutedScopes(
    scope: ServerAccountScope,
    signal?: AbortSignal,
): Promise<readonly FollowDeliveryMuteScopeV1[] | null> {
    if (!scope.accountId.trim()) return null;
    const serverScopeId = resolveServerProfileScopeIdForIdentifier(scope.serverId) || scope.serverId;
    const key = JSON.stringify([
        'account-delivery-mutes-v1',
        serverScopeId,
        scope.accountId,
        readHomeAccountReadRevision(scope.serverId),
    ]);
    try {
        return await accountDeliveryMuteReads.run(key, async (sharedSignal) => {
            try {
                const result = await executeSessionFollowAction({
                    actionId: 'session.delivery.mute.list',
                    input: { receiver: { kind: 'account' } },
                    serverId: scope.serverId,
                    signal: sharedSignal,
                    expectedAccountId: scope.accountId,
                });
                return result.kind === 'ok' ? result.value.scopes : null;
            } catch {
                return null;
            }
        }, { scope: 'account-delivery-mutes', signal });
    } catch {
        return null;
    }
}

export const sessionFollowAction = async (args: Parameters<NonNullable<ActionExecutorDeps['sessionFollowAction']>>[0]
    & Readonly<{ sourceSessionId?: string; previewPurpose?: 'selection' }>, readInputs?: SessionFollowReadInputs) => {
    const result = await executeSessionFollowAction({ actionId: args.actionId, input: args.input, serverId: args.serverId ?? '',
        signal: args.signal, sourceSessionId: args.sourceSessionId, readInputs, previewPurpose: args.previewPurpose });
    return result.kind === 'ok' ? result.value : {
        ok: false,
        errorCode: result.error === 'unavailable' ? 'network_error' : result.error,
        error: result.error,
    };
};

// These inputs select the closed personal parser below, never the source/rule error arms.
export function executeUiSessionFollowAction<TValue>(
    actionId: 'follow.get' | 'follow.set' | 'follow.remove',
    input: Readonly<{ receiver: Readonly<{ kind: 'account' }>; source: Readonly<{ kind: 'session'; sessionId: string }> }>,
    serverId: string,
    parse: (value: unknown) => TValue,
    execute?: PersonalFollowActionExecute,
    signal?: AbortSignal,
): Promise<SessionFollowApiResult<TValue, SessionFollowErrorCodeV1>>;
export function executeUiSessionFollowAction<TActionId extends SessionFollowActionIdV1, TValue>(
    actionId: TActionId,
    input: unknown,
    serverId: string,
    parse: (value: unknown) => TValue,
    execute?: PersonalFollowActionExecute,
    signal?: AbortSignal,
): Promise<SessionFollowApiResult<TValue>>;
export async function executeUiSessionFollowAction<TActionId extends SessionFollowActionIdV1, TValue>(
    actionId: TActionId,
    input: unknown,
    serverId: string,
    parse: (value: unknown) => TValue,
    execute?: PersonalFollowActionExecute,
    signal?: AbortSignal,
): Promise<SessionFollowApiResult<TValue>> {
    try {
        const result = execute ? await execute(actionId, input)
            : await executePersonalFollowAction(actionId, input, { surface: 'ui', authority: 'present_user',
                actionCaller: { kind: 'host' }, serverId, ...(signal ? { signal } : {}) });
        requireActionSuccess(result);
        return { kind: 'ok' as const, value: parse(result.result) };
    } catch (failure) {
        const code = failure instanceof HappyError ? failure.code : undefined;
        if (code === SERVER_UNREACHABLE_ERROR_CODE || readServerUnreachableFetchCode(failure)) return HOME_UNREACHABLE;
        if (code === 'credential_scope_denied') return { kind: 'failed' as const, error: code };
        const actionInput = SessionFollowActionInputSchemasV1[actionId].safeParse(input);
        if (actionInput.success && 'source' in actionInput.data && actionInput.data.source?.kind === 'rule') {
            const ruleError = SessionFollowRuleErrorResponseV1Schema.safeParse({ error: code });
            if (ruleError.success) return { kind: 'failed', error: ruleError.data.error };
        }
        if (actionInput.success && 'receiver' in actionInput.data && actionInput.data.receiver.kind === 'session') {
            const sourceError = SessionFollowSourcesErrorCodeV1Schema.safeParse(code);
            if (sourceError.success) return { kind: 'failed', error: sourceError.data };
        }
        const error = SessionFollowErrorCodeV1Schema.safeParse(code);
        return { kind: 'failed', error: error.success ? error.data : 'unavailable',
            ...(!error.success && code && failure instanceof HappyError ? { actionFailure: {
                ok: false as const, errorCode: code, error: failure.message,
                ...(failure.details !== undefined ? { details: failure.details } : {}),
            } } : {}),
        };
    }
}

export function sessionFollowGet(address: SessionAddress, execute?: PersonalFollowActionExecute) {
    return executeUiSessionFollowAction('follow.get', { receiver: { kind: 'account' }, source: { kind: 'session', sessionId: address.sessionId } }, address.serverId, GetSessionFollowResponseSchema.parse, execute);
}

export function sessionFollowSet(address: SessionAddress, preferences: Pick<SetSessionFollowRequest, 'policy' | 'once'>, execute?: PersonalFollowActionExecute) {
    return executeUiSessionFollowAction('follow.set', { receiver: { kind: 'account' }, source: { kind: 'session', sessionId: address.sessionId }, ...preferences }, address.serverId, SetSessionFollowResponseSchema.parse, execute);
}

export function sessionFollowRemove(address: SessionAddress, execute?: PersonalFollowActionExecute) {
    return executeUiSessionFollowAction('follow.remove', { receiver: { kind: 'account' }, source: { kind: 'session', sessionId: address.sessionId } }, address.serverId, RemoveSessionFollowResponseSchema.parse, execute);
}

export async function replaceSessionVoiceInclusions(
    serverId: string,
    sessionIds: readonly string[],
    options?: Readonly<{ expectedAccountId?: string; signal?: AbortSignal }>,
): Promise<SessionFollowApiResult<Readonly<{ changed: boolean; sessionIds: string[] }>>> {
    return await withCurrentFollowRequest({
        serverId,
        expectedAccountId: options?.expectedAccountId,
        signal: options?.signal,
        operation: async ({ context, signal, isCurrent }) => {
            const send = createServerRequestForResolvedServerScope({
                context,
                activeRequest: async () => { throw new Error('Follow requires an explicit Home'); },
            });
            const conditionalScope = resolveSessionFollowConditionalScope({
                serverId: context.targetServerId,
                accountId: context.targetAccountId,
                token: context.token,
                credentials: context.credentials,
                endpointUrl: context.targetServerUrl,
                request: send,
            });
            if (conditionalScope) invalidateConditionalHttpCacheForScope(conditionalScope);
            let response: Response;
            try {
                response = await send(SESSION_FOLLOW_HTTP_PATHS_V1.voiceInclusions, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionIds: [...sessionIds] }),
                    signal,
                });
            } finally {
                if (conditionalScope) invalidateConditionalHttpCacheForScope(conditionalScope);
            }
            if (!isCurrent()) return UNAVAILABLE;
            const payload: unknown = await response.json();
            if (!isCurrent()) return UNAVAILABLE;
            if (!response.ok) {
                const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, payload);
                if (scopeDenial) return { kind: 'failed', error: scopeDenial.errorCode };
                const record = typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : {};
                const error = SessionFollowErrorCodeV1Schema.safeParse(record.error);
                return error.success ? { kind: 'failed', error: error.data } : UNAVAILABLE;
            }
            return { kind: 'ok', value: ReplaceSessionVoiceInclusionsResponseSchema.parse(payload) };
        },
    });
}

export function sessionAutoFollowPreferencesGet(serverId: string) {
    return executeUiSessionFollowAction('follow.preferences.get', {}, serverId, SessionAutoFollowPreferencesResponseSchema.parse);
}

export function sessionAutoFollowPreferencesSet(serverId: string, preferences: SessionAutoFollowPreferencesPatchV1) {
    return executeUiSessionFollowAction('follow.preferences.set', preferences, serverId, SessionAutoFollowPreferencesResponseSchema.parse);
}
