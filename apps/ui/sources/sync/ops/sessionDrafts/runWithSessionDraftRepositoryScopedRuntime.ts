import { lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createApiSessionDraftsTransport } from '@/sync/api/account/apiSessionDrafts';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { isAccountOwnedDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { resolveRuntimeFeatureDecisionOrThrow } from '@/sync/domains/features/featureDecisionInputs';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createSessionDraftCipher, type SessionDraftContext } from '@/sync/encryption/sessionDraftEncryption';
import { resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { fetchSessionByIdWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope';
import {
    runWithServerRequestAuthorityForServerAccountScope,
    type ServerAccountRequestOptions,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

import {
    ensureSessionDraftRepositoryHydrated,
    flushSessionDraft,
    flushSessionDraftLocally,
    materializeExactSessionDraftWithScopedRuntime,
    type SessionDraftRepositoryScopedRuntime,
} from './sessionDraftRepository';
import { SessionDraftContextUnavailableError } from './sessionDraftCipherError';
import { readSessionDraftContext } from './readSessionDraftContext';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

type ScopedDraftSession = Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session'];

type ActiveRequest = (
    path: string,
    init?: RequestInit,
    options?: ServerAccountRequestOptions,
) => Promise<Response>;

/**
 * Composes one exact inactive-Home draft invocation from the canonical request,
 * Account-mode and draft-cipher owners. The binding, not the focused Sync,
 * decides whether the invocation may still publish a result.
 */
export async function runWithSessionDraftRepositoryScopedRuntime<TResult>(params: Readonly<{
    binding: Pick<ServerCredentialAccountScopeBinding, 'scope' | 'isCurrent'>;
    activeRequest: ActiveRequest;
    sessionId?: string;
    sessionContextId?: string;
    onSyncDisabled?: () => Promise<TResult>;
    operation: (input: Readonly<{
        scope: ServerAccountScope;
        runtime: SessionDraftRepositoryScopedRuntime;
        isCurrent: () => boolean;
        session: ScopedDraftSession | null;
        syncEnabled: boolean;
    }>) => Promise<TResult>;
}>): Promise<TResult | null> {
    if (!params.binding.isCurrent()) return null;
    return await runWithServerRequestAuthorityForServerAccountScope({
        scope: params.binding.scope,
        activeRequest: params.activeRequest,
    }, async (authority) => {
        const isCurrent = () => params.binding.isCurrent()
            && areServerAccountScopesEqual(authority.scope, params.binding.scope);
        if (!isCurrent()) return null;
        const credentials = authority.context.credentials;
        if (!credentials) return null;
        const request: ActiveRequest = lendAccountEncryptionObservation(async (path, init, options) => {
            if (!isCurrent()) throw new Error('Session draft Account authority retired');
            const response = await authority.request(path, init, options);
            if (!isCurrent()) throw new Error('Session draft Account authority retired');
            return response;
        }, authority.request);
        const featureDecision = await resolveRuntimeFeatureDecisionOrThrow({
            featureId: 'sessions.drafts',
            serverId: authority.scope.serverId,
        });
        if (!isCurrent()) return null;
        const syncEnabled = featureDecision.state === 'enabled';
        // Existing Session drafts retain their device-local owner when this Home
        // disables synchronization; saved Account drafts still require its server.
        if (!syncEnabled) {
            if (params.onSyncDisabled) return params.onSyncDisabled();
            if (!params.sessionId) return null;
        }
        const [mode, snapshot] = await Promise.all([
            fetchAccountEncryptionMode(credentials, { usage: 'identity', request, readTransport: authority.readTransport }),
            params.sessionId ? readSessionSnapshotForAuthority({ authority: { ...authority, request },
                sessionId: params.sessionId, isCurrent, includeTurns: false }) : null,
        ]);
        if (!isCurrent()) return null;
        const transport = createApiSessionDraftsTransport({ request });
        const sessionEncryption = resolveSessionContentReader(authority.context.encryption, authority.scope.serverId);
        let requestedContext: Promise<SessionDraftContext> | undefined;
        const readContext = async (sessionId: string): Promise<SessionDraftContext> => {
            const context = readSessionDraftContext(authority.scope, sessionId, sessionEncryption);
            if (context && (context.mode === 'plain' || context.encryption)) return context;
            const result = await fetchSessionByIdWithServerScope({
                authority: { ...authority, request },
                serverId: authority.scope.serverId,
                sessionId,
                contentDemand: 'encryption-context',
                activeCredentials: credentials,
                activeRequest: request,
                sessionDataKeys: new Map(),
                applySessions: () => {},
                log: { log: () => {} },
                isCurrent,
            });
            return isCurrent() && result.ok
                ? readSessionDraftContext(authority.scope, sessionId, sessionEncryption, result.encryptionMode) : null;
        };
        return await params.operation({
            scope: authority.scope,
            isCurrent,
            session: snapshot?.session ?? null,
            syncEnabled,
            runtime: {
                transport: { ...transport, mutate: async mutation => {
                    if (!isCurrent()) throw new SessionDraftContextUnavailableError();
                    // Account content has already acquired fresh authority while sealing.
                    if (!mutation.content || !isAccountOwnedDraftAddressV2(mutation.address)) {
                        const current = await fetchAccountEncryptionMode(credentials, { usage: 'fresh-authority', request, readTransport: authority.readTransport });
                        if (!isCurrent() || current.mode !== mode.mode) throw new Error('Session draft Account mode changed');
                    }
                    return transport.mutate(mutation);
                } },
                cipher: createSessionDraftCipher({
                    accountStorage: async usage => {
                        if (!isCurrent()) throw new SessionDraftContextUnavailableError();
                        const account = await resolveAccountScopedStorageContext(credentials, {
                            usage, request, readTransport: authority.readTransport,
                            serverId: authority.scope.serverId, encryption: authority.context.encryption,
                        });
                        if (!isCurrent() || account.mode !== mode.mode) throw new SessionDraftContextUnavailableError();
                        return account;
                    },
                    getSessionContext: sessionId => {
                        if (!isCurrent()) return null;
                        if (sessionId === params.sessionContextId) return requestedContext ??= readContext(sessionId);
                        if (!snapshot || sessionId !== params.sessionId) return null;
                        return snapshot.session.encryptionMode === 'plain' ? { mode: 'plain' }
                            : { mode: 'e2ee', encryption: authority.context.encryption?.getSessionEncryption(sessionId) ?? null };
                    },
                    randomBytes: getRandomBytes,
                }),
            },
        });
    });
}

/** Materialize, apply and save an existing Session draft on its exact inactive Home. */
export async function mutateInactiveSessionDraft<TResult extends { status: string }>(params: Readonly<{
    binding: Pick<ServerCredentialAccountScopeBinding, 'scope' | 'isCurrent'>;
    activeRequest: ActiveRequest;
    sessionId: string;
    apply: (binding: Readonly<{ scope: ServerAccountScope; session: NonNullable<ScopedDraftSession>; isCurrent: () => boolean }>) => Promise<TResult>;
}>): Promise<TResult | null> {
    return await runWithSessionDraftRepositoryScopedRuntime({
        binding: params.binding,
        activeRequest: params.activeRequest,
        sessionId: params.sessionId,
        operation: async ({ scope, runtime, isCurrent, session, syncEnabled }) => {
            if (!session) return null;
            const address = { kind: 'session' as const, sessionId: params.sessionId };
            if (syncEnabled) await materializeExactSessionDraftWithScopedRuntime({ scope, address, runtime, isCurrent });
            else await ensureSessionDraftRepositoryHydrated(scope);
            if (!isCurrent()) return null;

            const result = await params.apply({ scope, session, isCurrent });
            if (result.status === 'applied') {
                if (syncEnabled) await flushSessionDraft({ scope, address, scoped: { runtime, isCurrent } });
                else await flushSessionDraftLocally({ scope });
            }
            return result;
        },
    });
}
