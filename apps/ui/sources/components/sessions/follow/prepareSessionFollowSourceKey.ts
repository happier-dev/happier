import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import {
    SessionFollowSourceKeyPrepareResponseV1Schema,
    buildSessionFollowSourceKeyPrepareRequestV1,
    prepareSessionFollowGuestSourceKeyV1,
    resolveSessionFollowSourceKeyPreparationFailureV1,
    type SessionFollowGuestSourceKeyRequestV1,
    type SessionFollowSourceKeyPrepareAuthorizationV1,
    type SessionFollowSourceKeyPrepareRequestV1,
    type SessionFollowSourceKeyPreparationResultV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { supportsMachineSessionFollowContextV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';

import { encodeBase64 } from '@/encryption/base64';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { createServerRequestForResolvedServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { sessionDataKeyAgreesWithServedOwnerMetadata } from '@/sync/api/session/refreshOwnSessionDataKey';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import {
    resolveScopedSessionCryptoContext,
    type ScopedSessionCryptoContext,
} from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';
import { resolveServerAccountRequestContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';
import { isMachineReplaced } from '@/sync/domains/machines/identity/machineIdentityTypes';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import type { Machine } from '@/sync/domains/state/storageTypes';

export type SessionFollowSourceKeyPreparationResult = SessionFollowSourceKeyPreparationResultV1;

// Only a standalone `e2ee` DEK is transferable; the owner-only historical reader
// (`legacy_fallback`) and `unknown` both leave the source key unavailable.
type SourceCryptoContext = ScopedSessionCryptoContext;

type PreparationContext = Readonly<{
    scope: 'scoped';
    serverId: string;
    accountId: string;
    homeId?: string;
    requestGuest: (request: SessionFollowGuestSourceKeyRequestV1) => Promise<unknown>;
    resolveSourceCrypto: (sessionId: string, requireOwnBoundKey?: true) => Promise<SourceCryptoContext>;
    release: () => Promise<void>;
}>;

type DestinationMachine = Readonly<{
    machineId: string;
    machine: Readonly<Pick<Machine, 'kind' | 'access'> & {
        active: boolean;
        activeAt?: number | null;
        revokedAt?: number | null;
        replacedByMachineId?: string | null;
        replacedAt?: unknown;
        availability?: Readonly<{ kind: string }>;
        operationProtocolCapabilities?: unknown;
    }>;
}>;

export type PrepareSessionFollowSourceKeyDeps = Readonly<{
    resolveContext: (serverId: string, options?: Readonly<{ intent?: 'retry'; signal?: AbortSignal }>) => Promise<PreparationContext>;
    resolveDestination: (input: Readonly<{
        serverId: string;
        accountId: string;
        sessionId: string;
    }>) => DestinationMachine | null;
    callMachine: (input: Readonly<{
        serverId: string;
        accountId: string;
        machineId: string;
        request: SessionFollowSourceKeyPrepareRequestV1;
        authorization: SessionFollowSourceKeyPrepareAuthorizationV1;
        signal?: AbortSignal;
    }>) => Promise<unknown>;
}>;

const defaultDeps: PrepareSessionFollowSourceKeyDeps = {
    resolveContext: async (serverId, options) => {
        const context = await resolveServerAccountRequestContext({ serverId, preferScoped: true, signal: options?.signal });
        if (context.scope !== 'scoped') throw new Error('Expected scoped Follow preparation context');
        const { encryption } = context;
        const homeId = resolvePortableServerIdentityForRoutingId(context.targetServerId);
        const request = createServerRequestForResolvedServerScope({
            context,
            activeRequest: async () => { throw new Error('Follow requires an explicit Home'); },
        });
        return {
            scope: 'scoped',
            serverId: context.targetServerId,
            accountId: context.targetAccountId,
            ...(homeId ? { homeId } : {}),
            requestGuest: (guestRequest) => request(guestRequest.path, {
                method: guestRequest.method,
                signal: options?.signal,
                ...(guestRequest.method === 'PUT' ? {
                    body: JSON.stringify(guestRequest.body),
                    headers: { 'Content-Type': 'application/json' },
                } : {}),
            }, options?.intent === 'retry' ? { retry: 'none' } : undefined, async response => {
                if (!response.ok && (response.status < 400 || response.status >= 500)) {
                    throw new Error('Guest Follow key request failed');
                }
                try {
                    return await response.json();
                } catch (error) {
                    if (response.status === 404) return null;
                    throw error;
                }
            }),
            resolveSourceCrypto: async (sessionId, requireOwnBoundKey) => {
                const crypto = await resolveScopedSessionCryptoContext({
                    serverId: context.targetServerId,
                    serverUrl: context.targetServerUrl,
                    ...homeTransportFields(context),
                    token: context.token,
                    sessionId,
                    ...(requireOwnBoundKey ? { requireOwnBoundKey, credentials: context.credentials } : {}),
                    timeoutMs: context.timeoutMs,
                    readTransport: context.readTransport,
                    encryption,
                    ...(options?.signal ? { signal: options.signal } : {}),
                    ...(options?.intent === 'retry' ? { explicitRetry: true } : {}),
                    ...(encryption ? {
                        // Follow can transfer the key to a Runner. Keep historical openings local.
                        decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, {
                            ...scope, serverId: context.targetServerId, accountId: context.targetAccountId,
                            signal: options?.signal, currentDataKeyOnly: true,
                        }),
                    } : {}),
                });
                if (!requireOwnBoundKey && crypto.encryptionMode === 'e2ee' && !await sessionDataKeyAgreesWithServedOwnerMetadata({
                    envelope: crypto.ownerMetadata, credentials: context.credentials, encryption,
                    sessionId, dataKey: crypto.sessionDataKey, signal: options?.signal,
                    metadataLayoutVersion: crypto.metadataLayoutVersion, authoredBy: crypto.authoredBy,
                })) {
                    crypto.sessionDataKey.fill(0);
                    return { encryptionMode: 'unknown', sessionDataKey: null };
                }
                return crypto;
            },
            release: async () => { await context.release?.(); },
        };
    },
    resolveDestination: ({ serverId, accountId, sessionId }) => {
        const state = storage.getState();
        const scopedRow = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        const directSession = state.sessions[sessionId];
        const exactMachineId = resolveSessionMachineId(
            scopedRow?.metadata
            ?? (
                directSession && areServerProfileIdentifiersEquivalent(directSession.serverId, serverId)
                    ? readSessionOwnerMetadataView(directSession)
                    : null
            ),
        );
        if (!exactMachineId) return null;
        const machine = resolveServerScopedMachine(state, serverId, exactMachineId);
        if (!machine) return null;
        // Guest preparation goes through Home and needs no directory on the
        // host. The ordinary Machine route still requires its exact control target.
        if (readForeignMachineRole(machine, accountId) === undefined
            && readMachineControlTargetForSession({ serverId, accountId, sessionId })?.machineId !== exactMachineId) return null;
        return { machineId: exactMachineId, machine };
    },
    callMachine: async ({ serverId, accountId, machineId, request, authorization, signal }) => (
        await machineRpcWithServerScope({
            serverId,
            accountId,
            machineId,
            method: RPC_METHODS.DAEMON_SESSION_FOLLOW_SOURCE_KEY_PREPARE,
            payload: request,
            authorization,
            // Server admission for this operation is part of the exact route; never
            // bypass it through a direct peer decision made only by the client.
            preferScoped: true,
            ...(signal ? { signal } : {}),
        })
    ),
};

/**
 * Prepares one already-committed Follow edge for a guest installation or an E2EE
 * ephemeral Runner. The Home admits the exact recipient before a key is sent.
 */
export async function prepareSessionFollowSourceKey(
    input: Readonly<{ serverId: string; sourceSessionId: string; destinationSessionId: string; relation?: 'manager'; intent?: 'retry'; signal?: AbortSignal }>,
    deps: PrepareSessionFollowSourceKeyDeps = defaultDeps,
): Promise<SessionFollowSourceKeyPreparationResult> {
    let context: PreparationContext;
    try {
        input.signal?.throwIfAborted();
        context = await deps.resolveContext(input.serverId, input.intent || input.signal ? {
            ...(input.intent ? { intent: input.intent } : {}), ...(input.signal ? { signal: input.signal } : {}),
        } : undefined);
    } catch {
        return { kind: 'waiting', reason: 'runner_unreachable' };
    }

    try {
        input.signal?.throwIfAborted();
        let sourceCrypto: SourceCryptoContext;
        try {
            sourceCrypto = await context.resolveSourceCrypto(input.sourceSessionId);
        } catch (error) {
            if (error instanceof AccountModeDowngradeUnverifiedError) return { kind: 'waiting', reason: 'source_key_unavailable' };
            throw error;
        }
        input.signal?.throwIfAborted();
        if (sourceCrypto.encryptionMode === 'plain') return { kind: 'not_needed' };

        // UI has store evidence; apps/cli/src/agent/runtime/session/follow/prepareSessionFollowSourceKey.ts defers key requirements to exact-Machine transport admission.
        const destination = deps.resolveDestination({
            serverId: context.serverId,
            accountId: context.accountId,
            sessionId: input.destinationSessionId,
        });
        if (!destination) return { kind: 'waiting', reason: 'runner_unreachable' };
        if ((typeof destination.machine.revokedAt === 'number' && destination.machine.revokedAt > 0)
            || isMachineReplaced(destination.machine)) return { kind: 'waiting', reason: 'runner_unreachable' };
        if (readForeignMachineRole(destination.machine, context.accountId) !== undefined) {
            if (sourceCrypto.encryptionMode !== 'e2ee' || sourceCrypto.viewerRole !== 'owner') {
                return { kind: 'waiting', reason: 'source_key_unavailable' };
            }
            try {
                return await prepareSessionFollowGuestSourceKeyV1({
                    sourceSessionId: input.sourceSessionId,
                    destinationSessionId: input.destinationSessionId,
                    relation: input.relation,
                    sourceDataKey: sourceCrypto.sessionDataKey,
                    openDestinationDataKey: async () => (await context.resolveSourceCrypto(input.destinationSessionId, true)).sessionDataKey,
                    createSessionCipher: createSessionDataKeyCipher,
                    requesterAccountId: context.accountId,
                    homeId: context.homeId,
                    machineId: destination.machineId,
                    randomBytes: getRandomBytes,
                    request: context.requestGuest,
                });
            } catch {
                input.signal?.throwIfAborted();
                return { kind: 'waiting', reason: 'runner_unreachable' };
            }
        }
        if (destination.machine.availability?.kind === 'locked') return { kind: 'waiting', reason: 'runner_unreachable' };
        if (isPersistentMachine(destination.machine)) return { kind: 'not_needed' };
        if (sourceCrypto.encryptionMode !== 'e2ee') {
            return { kind: 'waiting', reason: 'source_key_unavailable' };
        }
        if (!supportsMachineSessionFollowContextV1(destination.machine.operationProtocolCapabilities)) {
            return { kind: 'waiting', reason: 'unsupported' };
        }

        const { authorization, request } = buildSessionFollowSourceKeyPrepareRequestV1({
            sourceSessionId: input.sourceSessionId,
            destinationSessionId: input.destinationSessionId,
            sourceDataEncryptionKeyBase64: encodeBase64(sourceCrypto.sessionDataKey),
        });
        try {
            const response = await deps.callMachine({
                serverId: context.serverId,
                accountId: context.accountId,
                machineId: destination.machineId,
                request,
                authorization,
                ...(input.signal ? { signal: input.signal } : {}),
            });
            SessionFollowSourceKeyPrepareResponseV1Schema.parse(response);
            return { kind: 'prepared' };
        } catch (error) {
            return resolveSessionFollowSourceKeyPreparationFailureV1(error);
        }
    } finally {
        await releaseCompletedServerRequest(context);
    }
}
