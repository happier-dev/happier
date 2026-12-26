import { expect, onTestFinished, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Socket } from 'socket.io';
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    DEFAULT_ATTENTION_DELIVERY_POLICY_V1,
    deriveAccountRemoteAlertPolicyV1,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { callSocketRpc } from '@happier-dev/sync-client';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { AgentState } from '@/api/types';
import { createSessionDataKeyCipher, encodeBase64 } from '@/api/encryption';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcRequest } from '@/api/rpc/types';

import { registerSocketRpcHandlers } from '../../../../server/sources/app/api/socket/rpc/registerSocketRpcHandlers';
import { evaluateAccountStoredContentSocketCompatibility } from '../../../../server/sources/app/clientCompatibility/accountStoredContentCompatibility';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '../../../../server/sources/app/api/testkit/socketHarness';
import { createSessionPublisherPresence } from '../../../../server/sources/app/presence/sessionPublisherPresence';
import { updateSessionMetadataEnvelopeTuple } from '../../../../server/sources/app/session/sessionWriteService';
import { db } from '../../../../server/sources/storage/db';
import { decodeSessionStoredContent } from '../../../../server/sources/storage/sessionMachineStoredContent';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { installLocalStorageMock } from '../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers';

const BROKER_PERMISSION_APP_URL = 'https://broker-step-session.test';

export async function enrollBrokerPermissionAlerts(accountId: string, token: string) {
    const policy = deriveAccountRemoteAlertPolicyV1({
        sessionRemoteAlertsEnabled: true,
        attentionDeliveryPolicyV1: DEFAULT_ATTENTION_DELIVERY_POLICY_V1,
    });
    const { settingsVersion } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { settingsVersion: true } });
    await db.account.update({ where: { id: accountId }, data: { remoteAlertPolicy: { settingsVersion, policy } } });
    await db.accountPushToken.create({ data: { accountId, token, remoteAlerts: {
        v: 1, enabled: true, nativeConsumer: 'ios_service_extension_v1',
        quietHoursOverride: { mode: 'account' }, foregroundBehavior: 'account', previewCeiling: 'title_only', soundVolume: 1,
    } } });
}

export async function openBrokerAgentPermission(input: Readonly<{
    app: Pick<FastifyInstance, 'inject'>;
    homeId: string;
    accountId: string;
    machineId: string;
    sessionId: string;
    turnId: string;
    personToken: string;
    contentRoot: Uint8Array;
    recoveryLocator: Uint8Array;
    sessionKey: Uint8Array;
}>) {
    const { accountId, machineId, sessionId, turnId, personToken } = input;
    await db.accountSessionFollow.create({ data: { sessionId, accountId, following: true, followPolicy: JSON.stringify({ preset: 'everything' }) } });
    const cipher = createSessionDataKeyCipher(input.sessionKey);
    const manager = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'e2ee',
        encryptionKey: input.sessionKey, encryptionVariant: 'dataKey', logger: () => {} });
    let state: AgentState = { requests: {}, completedRequests: {} };
    let writes = Promise.resolve();
    const persist = (update: (previous: AgentState) => AgentState) => {
        writes = writes.then(async () => {
            const next = update(state);
            const row = decodeSessionStoredContent(await db.session.findUniqueOrThrow({ where: { id: sessionId } }));
            const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(typeof row.ownerMetadata === 'string'
                ? JSON.parse(row.ownerMetadata) : row.ownerMetadata);
            const { newUserActionRequiredOccurrences, ...counts } = deriveActivitySummaryFromAgentState(next, state);
            const written = await updateSessionMetadataEnvelopeTuple({ actorUserId: accountId, sessionId, mode: 'owner', metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: row.metadata, expectedVersion: row.metadataVersion },
                expectedOwnerMetadata: ownerMetadata, ownerMetadata,
                agentState: { ciphertext: await cipher.seal(next), expectedVersion: row.agentStateVersion },
                activitySummaryV1: { ...counts, newUserActionRequiredOccurrences: [...newUserActionRequiredOccurrences] },
            });
            if (!written.ok) throw new Error(`Permission Agent state write failed: ${written.error}`);
            state = next;
        });
        return writes;
    };
    const session = { sessionId, rpcHandlerManager: manager, getAgentStateSnapshot: () => state,
        getMetadataSnapshot: () => null, updateAgentState: persist, updateAgentStateRequestSettlement: persist };
    const handler = new ProviderEnforcedPermissionHandler(session as unknown as ApiSessionClient, { logPrefix: '[Agent permission]', getWorkspaceWrites: () => 'allow' });
    const requestId = 'agent-file-permission';
    const filePath = '/fixture/private-write.txt';
    const pending = handler.handleToolCall(requestId, 'Edit', { file_path: filePath, old_string: 'before', new_string: 'after' },
        { turnId, requireExplicitApproval: true,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
    const premature = pending.then(() => { throw new Error('Permission settled before it was answered'); });
    await Promise.race([premature, vi.waitFor(async () => {
        await writes;
        expect(state.requests?.[requestId]).toMatchObject({ turnId });
    })]);

    const [{ pushRuntimeFetchOverlay }, { setServerProfileIdentityForUrl, upsertServerProfile }, { TokenStorage },
        { runWithServerRequestAuthorityForServerAccountScope }, { readPendingNavigationDetails }, { answerSessionPermission }] = await Promise.all([
        import('../../../../ui/sources/utils/system/runtimeFetch'),
        import('../../../../ui/sources/sync/domains/server/serverProfiles'),
        import('../../../../ui/sources/auth/storage/tokenStorage'),
        import('../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope'),
        import('../../../../ui/sources/sync/ops/sessionPendingNavigationDetails'),
        import('../../../../ui/sources/sync/ops/sessionPermissionAnswers'),
    ]);
    const requests: string[] = [];
    const restoreTransport = pushRuntimeFetchOverlay(next => async (url, init) => {
        const { origin, pathname, search } = new URL(String(url));
        if (origin !== BROKER_PERMISSION_APP_URL) return next(url, init);
        const method = init?.method === 'POST' || init?.method === 'PATCH' ? init.method : 'GET';
        const response = await input.app.inject({ method, url: `${pathname}${search}`,
            headers: Object.fromEntries(new Headers(init?.headers)), payload: typeof init?.body === 'string' ? init.body : undefined });
        requests.push(`${method} ${pathname} ${response.statusCode}`);
        return new Response(response.statusCode === 204 || response.statusCode === 304 ? null : response.payload, {
            status: response.statusCode, headers: response.headers as Record<string, string>,
        });
    });
    onTestFinished(restoreTransport);
    const serverUrl = BROKER_PERMISSION_APP_URL;
    await upsertServerProfile({ serverUrl, name: 'Broker Agent permission' });
    const profile = await setServerProfileIdentityForUrl(serverUrl, input.homeId);
    if (!profile) throw new Error('Expected the App to know the Home identity');
    const credentials = { token: personToken, rotatedContent: { contentRoot: encodeBase64(input.contentRoot),
        recoveryLocator: encodeBase64(input.recoveryLocator) } };
    const localStorage = installLocalStorageMock();
    onTestFinished(() => localStorage.restore());
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profile.id }, credentials)).toBe(true);
    return async () => {
        const unexpectedActiveRequest = async () => { throw new Error('Expected the App to use scoped Home credentials'); };
        const scope = await runWithServerRequestAuthorityForServerAccountScope({
            serverId: profile.id, activeRequest: unexpectedActiveRequest,
        }, async (authority) => authority.scope);
        expect(scope.accountId).toBe(accountId);
        const read = () => readPendingNavigationDetails({ serverId: scope.serverId, sessionId }, scope);
        const before = await read();
        expect(before.kind === 'available' ? before.requests : before, requests.join('\n')).toMatchObject([
            { kind: 'permission', id: requestId, turnId, tool: 'Edit', arguments: { file_path: filePath } },
        ]);

        const presence = createSessionPublisherPresence();
        const current = await presence.registerPublisher({ socket: {}, binding: { accountId, machineId, sessionId },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
        if (current.status !== 'registered') throw new Error('Expected admitted Session publisher');
        const publisherAuthority = { v: 1, accountId, machineId, sessionId,
            committedFenceMs: current.committedFence.getTime(), publisherGeneration: String(current.publisherGeneration) };
        const owner = Object.assign(createAuthenticatedFakeSocket({ data: { clientType: 'user-scoped', userId: accountId,
            accountStoredContentCompatibility: evaluateAccountStoredContentSocketCompatibility(
                buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation,
        } }), { handshake: { auth: { token: personToken } } });
        const publisher = { id: 'agent-permission-publisher', data: { clientType: 'session-scoped', sessionPublisherAuthority: publisherAuthority },
            timeout: () => ({ emitWithAck: (_event: string, request: RpcRequest) => manager.handleRequest(request) }) };
        registerSocketRpcHandlers({ userId: accountId, socket: owner as unknown as Socket, sessionPublisherPresence: presence,
            io: createSocketRoomDiscoveryHarness(async room => room === publisher.id || room.startsWith('rpc:')
                || room === `session:${sessionId}:${accountId}` ? [publisher] : []) });
        const codec = await runWithServerRequestAuthorityForServerAccountScope({ scope,
            activeRequest: unexpectedActiveRequest,
        }, async ({ context }) => context.encryption?.getSessionEncryption(sessionId));
        if (!codec) throw new Error('App Session key missing');
        await answerSessionPermission({ requestId, turnId, toolName: 'Edit', answer: 'allowOnce',
            policy: { protocol: 'standard', usePermissionUpdates: false },
            respondToPermission: async params => {
                await callSocketRpc({ socket: { connected: true, emit: () => undefined,
                    emitWithAck: (event, payload) => new Promise((resolve, reject) => {
                        Promise.resolve(getSocketHandler(owner, event)(payload, resolve)).catch(reject);
                    }) }, target: { kind: 'session', id: sessionId }, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                    params, content: { mode: 'e2ee', cipher: codec } });
            },
        });
        await expect(pending).resolves.toMatchObject({ decision: 'approved' });
        expect(state.completedRequests?.[requestId]).toMatchObject({
            status: 'approved', permissionDecisionActorV1: { kind: 'accountUser', accountId },
        });
        expect(await read()).toMatchObject({ kind: 'available', requests: [] });
    };
}
