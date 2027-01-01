import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import axios, { AxiosError } from 'axios';
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAccountMachineKeyFromRecoverySecret, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionMachineRpcExecutionV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema, openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions';
import { SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { writeDaemonState } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { reconcileExternalActionTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createCurrentSessionProjectionRecordFixture, createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { decryptSessionPayload, encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { createCliActionDeps } from './createCliActionDeps';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createSessionTranscriptFollowLeaseRegistry } from '@/api/session/followSessionTranscript';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { SESSION_SEND_PRESENTATION } from '@/cli/commands/session/sendPresentation';
import { createSettledTranscriptHistoryFollow } from '@/api/session/createServerBackedSessionTranscriptStore';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client/rpc/socketRpcCodec';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { authorizedDispatch, testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { buildChildExitBeforeWebhookFailure } from '@/daemon/spawn/childStderrDiagnostic';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionRpcAuthorization } from '@/api/session/client/sessionRpcAuthorization';
import * as installationStore from '@/daemon/identity/store';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';

/** Home names the withdrawal to the Session's own person. */
const accessRemoved = { phase: 'session.input.committed_machine_binding', errorClass: 'HttpStatusError', errorCode: 'access_removed', httpStatus: 403 };

const network = vi.hoisted(() => ({ observe: undefined as
    ((auth: Record<string, unknown>) => ReturnType<typeof createApiSessionSocketStub>) | undefined }));
vi.mock('socket.io-client', async importOriginal => {
    const socketIo = await importOriginal<typeof import('socket.io-client')>();
    return { ...socketIo, io: (url: string, options: Parameters<typeof socketIo.io>[1]) =>
        network.observe ? network.observe(options?.auth as Record<string, unknown>) : socketIo.io(url, options) };
});

describe('original CLI Session Action delivery', () => {
    afterEach(() => { network.observe = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
    it('preserves the Home’s offline refusal of a daemon-hosted plugin’s Session input', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-plugin-input-offline-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: null };
            const sessionId = 'c123456789012345678901234';
            const machineId = 'repair-machine';
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', share: null,
                machineId, metadata: JSON.stringify({ machineId, host: 'repair-host', path: '/repo', flavor: 'claude' }) });
            const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
            const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
            const machine = { id: machineId, active: true, activeAt: Date.now(), kind: 'persistent', storageMode: 'plain',
                revokedAt: null, replacedByMachineId: null, managedMachineRef: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                installationId: 'repair-installation', installationPublicKey: Buffer.from(installation.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
                access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
                if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine } };
                if (path === '/v1/machines') return { status: 200, data: [machine] };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const authorize = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                expect(new URL(url).pathname).toBe('/v1/actions/session.message.send/execution-authorization');
                expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope.target)
                    .toMatchObject({ kind: 'machine', machineId });
                return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', diagnostic } };
            });
            const deps = createCliActionDeps({ credentials, token, sessionId: 'plugin-runtime-global', mode: 'plain', ctx: null, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.test' });
            const actionCaller = { kind: 'plugin', pluginId: 'happier.design', contributionLocalId: 'mix/handoff',
                mountedInvocationKind: 'mountedPluginSurface', pluginVersion: '0.0.0', occurrenceId: '["@happier-dev/plugins-design","happier.design","0.0.0"]',
                sourceCustody: { kind: 'development', registeredRootId: 'design-test-root' } } as const;
            const authoredInput = { sessionId, message: 'Repair this page', reply: 'none', idempotencyKey: 'repair-offline' } as const;
            const sessionInputEnqueue = (await import('@happier-dev/protocol/actions/executor/session/inputHandoff')).sessionInputEnqueue;
            const context = { [sessionInputEnqueue]: 'handoff', surface: 'plugin', authority: 'account_automation',
                actionCaller, serverId: configuration.activeServerId } as const;
            const result = await deps.sessionSendMessage({ ...authoredInput, authoredInput, requestedAction: { v: 1, kind: 'enqueue' }, actionCaller, callerSurface: 'plugin', context });
            expect(authorize).toHaveBeenCalled();
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false, details: diagnostic });
        });
    });

    it.each([
        ['plain', 'resume', 'pi'], ['e2ee', 'resume', 'pi'], ['plain', 'send', 'pi'], ['e2ee', 'send', 'pi'],
        ['plain', 'resume', 'acp:review-bot'],
    ] as const)('reports the replacement’s native refusal for a %s Account on %s with %s', async (mode, action, flavor) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-replacement-resume-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
            const ctx = { encryptionKey: secret, encryptionVariant: 'legacy' as const };
            const sessionId = 'c123456789012345678901234';
            const predecessorMachineId = 'previous-machine';
            const machineId = 'rebuilt-machine';
            const installationId = 'rebuilt-installation';
            const missingHistory = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
            const metadata = { machineId: predecessorMachineId, host: 'previous-host', path: '/workspaces/rebuild', flavor };
            const session = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: mode, share: null,
                machineId: predecessorMachineId,
                metadata: mode === 'e2ee' ? encryptSessionPayload({ ctx, payload: metadata }) : JSON.stringify(metadata),
                replacementContinuation: { status: 'resume', predecessorMachineId, machineId, installationId } });
            const refusal = { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable', effectAttempted: false,
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'RpcError', errorCode: 'machine_unavailable', httpStatus: null },
                details: { reason: 'machine_replaced', requiredFact: 'current_machine', remedy: 'select_current_machine' } };
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
                if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
                if (path === `/v2/sessions/${sessionId}/messages/reply-capability`) return { status: 200, data: { v: 1, protocolVersions: [1] } };
                if (path === `/v1/machines/${predecessorMachineId}` || path === `/v1/machines/${machineId}`) {
                    const predecessor = path.endsWith(predecessorMachineId);
                    return { status: 200, data: { machine: { id: predecessor ? predecessorMachineId : machineId,
                        active: !predecessor, kind: 'persistent', storageMode: mode, revokedAt: null,
                        replacedByMachineId: predecessor ? machineId : null,
                        installationId: predecessor ? 'previous-installation' : installationId,
                        dataEncryptionKey: mode === 'plain' ? MACHINE_PLAIN_DATA_KEY_MARKER : null,
                        access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: mode, accessState: 'ready' },
                    } } };
                }
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                expect(new URL(url).pathname).toBe('/v1/actions/session.open');
                const request = ExternalActionRequestEnvelopeSchema.parse(body);
                return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                    actionId: 'session.open', requestId: request.requestId, execution: refusal }) };
            });
            vi.stubGlobal('fetch', async input => {
                if (String(input).endsWith('/v1/features/authenticated')) {
                    return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
                }
                throw new Error(`Unexpected Home request: ${String(input)}`);
            });
            const reached: string[] = [];
            const content: SocketRpcContent = mode === 'plain' ? { mode } : { mode, cipher: {
                encryptRaw: async value => encryptSessionPayload({ ctx, payload: value }),
                decryptRaw: async ciphertextBase64 => decryptSessionPayload({ ctx, ciphertextBase64 }),
            } };
            network.observe = () => createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
                if (event !== 'rpc-call' || !payload || typeof payload !== 'object'
                    || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
                    throw new Error(`Unexpected socket request: ${event}`);
                }
                const { method, params } = payload;
                if (method === `${predecessorMachineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`) {
                    return { ok: false, error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN,
                        effectAttempted: false, failureCause: refusal.failureCause, machineAvailabilityDiagnostic: refusal.details };
                }
                reached.push(method);
                const request = await socketRpcCodec.decodeRequestParams(content, params, method);
                expect(request.params).toMatchObject({ type: 'resume-session', sessionId,
                    ...(flavor === 'acp:review-bot'
                        ? { backendTarget: { kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot', sourceKind: 'configured' } }
                        : {}) });
                const failure = buildChildExitBeforeWebhookFailure({ pid: 123, code: 1, signal: null,
                    failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', code: missingHistory } });
                return { ok: true, result: await socketRpcCodec.encodeResponse(content, failure, request.callId) };
            } });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            if (action === 'resume') {
                const status = await executor.execute('session.status.get', { sessionId }, { surface: 'cli' });
                expect(status, JSON.stringify(status)).toMatchObject({ ok: true,
                    result: { session: { id: sessionId, active: false, machineId }, awareness: { workspace: { machineId } } } });
                if (status.ok) expect(status.result).not.toMatchObject({ session: { host: metadata.host } });
            }
            const result = action === 'resume'
                ? await executor.execute('session.open', { sessionId, intent: 'resume' }, { surface: 'cli' })
                : await executor.execute('session.message.send', { sessionId, message: 'Next prompt', reply: 'wait' }, { surface: 'cli' });
            expect(result, JSON.stringify(result)).toMatchObject(action === 'resume' ? { ok: false, errorCode: missingHistory }
                : { ok: true, result: { status: 'rejected', code: 'session_input_target_unavailable', failureCause: { errorCode: missingHistory } } });
            expect(reached).toEqual([`${machineId}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`]);
        });
    });

    it('delivers session.stop to the Home that hosts a Session without a Machine', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-home-stop-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
                share: null, runtimePlacement: { kind: 'home' } });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async input => {
                if (String(input).endsWith('/v1/features/authenticated')) {
                    return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
                }
                throw new Error(`Unexpected Home request: ${String(input)}`);
            });
            const actionId = 'session.stop';
            const execution = { ok: true, result: { stopped: true } };
            const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                expect(new URL(url).pathname).toBe(`/v1/actions/${actionId}`);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                const request = ExternalActionRequestEnvelopeSchema.parse(body);
                expect(request).toMatchObject({ v: 1, input: { sessionId }, target: { kind: 'session', sessionId } });
                return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({
                    v: 1, actionId, requestId: request.requestId, execution,
                }) };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            expect(await executor.execute(actionId, { sessionId }, { surface: 'cli' })).toMatchObject(execution);
            expect(post).toHaveBeenCalledOnce();
        });
    });

    it('delivers an original foreign model change to the exact Session without lending credentials', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-retained-model-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const machineId = 'foreign-worker';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', share: null,
                metadata: JSON.stringify({ machineId, path: '/workspace', flavor: 'codex' }) });
            const reads: string[] = [];
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                reads.push(new URL(url).pathname);
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
                    id: machineId, active: true, revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
                    installationId: 'foreign-installation',
                    installationPublicKey: Buffer.alloc(32, 7).toString('base64'),
                    access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use',
                        resourceMode: 'plain', accessState: 'ready' },
                } } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async input => {
                if (String(input).endsWith('/v1/features/authenticated')) {
                    return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
                }
                throw new Error(`Unexpected Home request: ${String(input)}`);
            });
            const actionId = 'session.model.set';
            const input = { sessionId, modelId: 'selected-model', providerConnectionId: null };
            const execution = { ok: true, result: { ok: true, status: 'applied', sessionId, modelId: input.modelId,
                activeSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: input.modelId, providerConnectionId: null } } };
            const delivered: Array<{ path: string; body: unknown }> = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                delivered.push({ path: new URL(url).pathname, body });
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                if (url.endsWith(`/v1/actions/${actionId}`)) {
                    return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                        requestId: ExternalActionRequestEnvelopeSchema.parse(body).requestId, execution }) };
                }
                return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable' } };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = await executor.execute(actionId, input, { surface: 'cli' });
            expect(delivered, JSON.stringify(result)).toEqual([{ path: `/v1/actions/${actionId}`, body: {
                v: 1, requestId: expect.any(String), input, target: { kind: 'session', sessionId },
            } }]);
            expect(result).toMatchObject(execution);
            expect(reads).not.toContain('/v2/account/settings');
        });
    });

    it.each([
        ['session.turn.cancel', {}, 'person'],
        ['session.turn.cancel', {}, 'leading Session'],
        ['session.turn.cancel', {}, 'foreign Session'],
        ['session.control.switch', { to: 'remote' }, 'person'],
    ] as const)('delivers %s %j to the one Session it names (%s)', async (actionId, fields, caller) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-session-control-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const lead = 'c223456789012345678901234';
            const machineId = 'session-worker';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const session = (id: string) => createSessionRecordFixture({ id, active: true, encryptionMode: 'plain', share: null,
                metadata: JSON.stringify({ machineId, path: '/workspace', flavor: 'codex' }) });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                for (const id of [sessionId, lead]) {
                    if (url.endsWith(`/v2/sessions/${id}`)) return { status: 200, data: { session: session(id) } };
                }
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
                    id: machineId, active: true, revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
                    installationId: 'worker-installation', installationPublicKey: Buffer.alloc(32, 7).toString('base64'),
                    access: { custodian: { accountId: 'requester', displayName: 'Requester' }, role: 'manage',
                        resourceMode: 'plain', accessState: 'ready' },
                } } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async (input: string | URL | Request) => {
                if (String(input).endsWith('/v1/features/authenticated')) {
                    return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
                }
                throw new Error(`Unexpected Home request: ${String(input)}`);
            });
            const execution = { ok: true, result: { ok: true } };
            const signed: unknown[] = [];
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                if (!url.endsWith(`/v1/actions/${actionId}`)) throw new Error(`Unexpected Home write: ${url}`);
                const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
                signed.push(envelope.target);
                return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                    requestId: envelope.requestId, execution }) };
            });
            // Home owns whether a Session may reach another one; this is its answer on the Session socket.
            const routed: string[] = [];
            const answer = async (event: string, payload: unknown) => {
                if (event !== 'rpc-call' || !payload || typeof payload !== 'object') return { ok: true };
                routed.push(String(Reflect.get(payload, 'method')));
                return caller === 'foreign Session' ? { ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' }
                    : { ok: true };
            };
            network.observe = () => createApiSessionSocketStub({ emitWithAck: answer, emit: (event, [payload, callback]) => {
                if (typeof callback === 'function') void answer(event, payload).then(value => callback(value));
            } });
            const executor = createCliActionExecutorFromCredentials({ externalActionClient: true,
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
                    approvalWaivedSurfaces: { [actionId]: ['cli', 'agent'] } }) } });
            const result = await executor.execute(actionId, { sessionId, ...fields }, caller === 'person' ? { surface: 'cli' } : {
                surface: 'agent', authority: 'account_automation', defaultSessionId: lead, actionRequestId: 'session-stop',
                actionCaller: { kind: 'session', sessionId: lead, starterDepth: 0, turnDepth: 1 },
                sessionInputSource: { sourceSessionId: lead, sourceTurnId: 'turn-one', via: 'action' },
            });
            if (caller === 'person') {
                expect(signed, JSON.stringify(result)).toEqual([{ kind: 'session', sessionId }]);
                expect(result).toMatchObject(execution);
                return;
            }
            expect(signed).toEqual([]);
            expect(routed, JSON.stringify(result)).toEqual([`${sessionId}:abort`]);
            expect(result, JSON.stringify(result)).toMatchObject(caller === 'leading Session' ? { ok: true } : { ok: false, errorCode: 'RPC_FORBIDDEN' });
        });
    });

    it('follows a Direct transcript at the live Session that owns its content', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-direct-follow-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
                currentStorageState: 'machine_only', share: null,
                metadata: JSON.stringify({ machineId: 'live-worker', path: '/workspace', flavor: 'opencode' }) });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
                    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async () => Response.json({ features: { sessions: { enabled: true } }, capabilities: {} }));
            const result = { ok: true, leaseId: 'direct', items: [{ text: 'answer from the computer' }],
                nextCursor: 'native-tail', truncated: false };
            const methods: unknown[] = [];
            const reply = (event: string, packet: unknown) => {
                if (event !== 'rpc-call') return { ok: true };
                if (packet && typeof packet === 'object' && 'method' in packet) methods.push(packet.method);
                return { ok: true, result };
            };
            network.observe = () => createApiSessionSocketStub({
                emitWithAck: async (event, packet) => reply(event, packet),
                emit: (event, [packet, callback]) => { if (typeof callback === 'function') callback(reply(event, packet)); },
            });
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                settledHistoryFollow: createSettledTranscriptHistoryFollow(),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            const answer = await executor.execute('transcript.follow',
                { sessionId, cursor: 'tail', waitForChanges: true, leaseId: 'direct' }, { surface: 'cli' });
            expect(methods, JSON.stringify(answer)).toEqual([`${sessionId}:${RPC_METHODS.TRANSCRIPT_FOLLOW}`]);
            expect(answer).toMatchObject({ ok: true, result });
        });
    });

    it.each([true, false])('uses the linked native transcript when there is no Session runner (Machine online=%s)', async (online) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-linked-follow-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const machineId = 'native-owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const session = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'plain',
                currentStorageState: 'machine_only', share: null,
                metadata: JSON.stringify({ machineId, externalSessionV1: { v: 1, agentId: 'opencode', machineId,
                    remoteSessionId: 'native-conversation', source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' },
                    linkedAtMs: 1 } }) });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
                    data: createAccountEncryptionCurrentnessFixture() };
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: { id: machineId,
                    active: online, presenceProtocolVersion: 1, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.stubGlobal('fetch', async () => Response.json({ features: { sessions: { enabled: true } }, capabilities: {} }));
            const methods: unknown[] = [];
            const sockets: ReturnType<typeof createApiSessionSocketStub>[] = [];
            const tail = 'happier_external_cursor_v1:tail';
            const baseline = Promise.withResolvers<void>();
            let reads = 0;
            const sendMachineWake = () => sockets.forEach(socket => socket.trigger('ephemeral', {
                v: 1, type: 'external-session-transcript-invalidated',
                binding: { v: 1, machineId, sessionId, link: { generation: 'link-1', remoteSessionId: 'native-conversation' },
                    source: { qualifiedIdentity: { v: 1, agent: { pluginId: 'happier.opencode', localId: 'opencode' },
                        source: { kind: 'opencodeServer', contractVersion: 1 } }, generation: 'source-1' },
                    sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
                    cursorIdentity: `external_session_cursor_binding_v1:${'a'.repeat(64)}` },
            }));
            const reply = (event: string, packet: unknown) => {
                if (event !== 'rpc-call') return { ok: true };
                const method = Reflect.get(Object(packet), 'method');
                methods.push(method);
                if (method === `${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE}`) {
                    return { ok: true, result: { ok: true, items: [], tailCursor: tail, hasMore: false } };
                }
                if (method === `${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH}`) {
                    return { ok: true, result: { ok: true, leaseId: 'machine-lease', expiresAtMs: Date.now() + 45_000, acceptedTailCursor: tail } };
                }
                if (method === `${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER}`) {
                    reads += 1;
                    if (reads === 1) {
                        baseline.resolve();
                        return { ok: true, result: { ok: true, items: [], nextCursor: tail, truncated: false } };
                    }
                    return { ok: true, result: { ok: true,
                        items: [{ id: 'outside-answer', createdAtMs: 42, raw: { role: 'agent', content: { type: 'text', text: 'a linked reply' } } }],
                        nextCursor: 'happier_external_cursor_v1:after', truncated: false } };
                }
                if (method === `${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH}`) {
                    return { ok: true, result: { ok: true, detached: true } };
                }
                return { ok: false, error: 'target_unavailable' };
            };
            network.observe = () => {
                const socket = createApiSessionSocketStub({
                    emitWithAck: reply,
                    emit: (event, [packet, callback]) => { if (typeof callback === 'function') callback(reply(event, packet)); },
                });
                sockets.push(socket);
                return socket;
            };
            const executor = createCliActionExecutorFromCredentials({
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                settledHistoryFollow: createSettledTranscriptHistoryFollow(),
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
            });
            const following = executor.execute('transcript.follow',
                { sessionId, cursor: 'tail', waitForChanges: true, leaseId: 'native-link' }, { surface: 'cli' });
            if (online) {
                await Promise.race([baseline.promise, following.then(result => {
                    throw new Error(`Follow ended before reading the native tail: ${JSON.stringify(result)}`);
                })]);
                expect(reads).toBe(1);
                sendMachineWake();
                const answer = await following;
                expect(reads).toBe(2);
                expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: {
                    items: [{ id: 'outside-answer', text: 'a linked reply' }], nextCursor: 'happier_external_cursor_v1:after',
                } });
                await executor.execute('transcript.unfollow', { sessionId, leaseId: 'native-link' }, { surface: 'cli' });
                expect(methods).toContain(`${machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH}`);
                return;
            }
            expect(await following).toMatchObject({
                ok: false, errorCode: 'machine_offline', error: expect.stringMatching(/computer.*offline/i),
            });
        });
    });

    it('follows encrypted transcript rows only with the admitted Session key', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-token-follow-' }, async () => {
            const sessionId = 'c123456789012345678901234';
            const anotherSessionId = 'c223456789012345678901234';
            const accountId = 'requester';
            const serverIdentityId = 'srv_home';
            const actionId = 'transcript.follow';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
            const key = new Uint8Array(32).fill(35);
            const ctx = { encryptionKey: key, encryptionVariant: 'dataKey' as const };
            const ownerKey = new Uint8Array(32).fill(22);
            const recipient = nacl.box.keyPair.fromSecretKey(ownerKey).publicKey;
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'e2ee', share: null,
                metadataLayoutVersion: 1,
                metadata: encryptSessionPayload({ ctx, payload: { v: 1 } }),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'dataKey', machineKey: ownerKey, publicKey: recipient },
                    ownerMetadata: { v: 1 }, randomBytes: length => new Uint8Array(length).fill(24),
                }),
                agentState: encryptSessionPayload({ ctx, payload: { controlledByUser: false } }), agentStateVersion: 2,
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                    dataKey: key, recipientPublicKey: recipient, randomBytes: length => new Uint8Array(length).fill(23) })).toString('base64') });
            const row = { id: 'answer', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
                content: { t: 'encrypted', c: encryptSessionPayload({ ctx, payload: {
                    role: 'agent', content: { type: 'text', text: 'answer from the encrypted Session' },
                } }) } };
            const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
                targets: { sessions: [sessionId], machines: [] } };
            const authorize = (target: string) => ({
                ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token, binding: {
                    accountId, principalId: accountId, serverIdentityId, accountEncryptionMode: 'e2ee',
                    credentialId: '11111111-1111-4111-8111-111111111111', grant, actionId, requestId: 'follow-request',
                    machineId: 'token-machine', installationId: 'token-installation', custodianAccountId: accountId,
                    requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId: target },
                } }),
                requesterHttpProjection: { accountId, serverId: serverIdentityId, serverIdentityId,
                    serverHttpBaseUrl: 'https://home.test', accountEncryptionMode: 'e2ee' as const,
                    isCurrent: async () => true, createRequestHeaders: async () => ({ authorization: `Bearer ${token}` }) },
            });
            vi.stubGlobal('fetch', async () => Response.json({ features: { sessions: { enabled: true } }, capabilities: {} }));
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                    mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                } };
                if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
                if (path === `/v2/sessions/${anotherSessionId}`) return { status: 200, data: { session: { ...session, id: anotherSessionId } } };
                if (path === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: {
                    messages: [row], hasMore: false, nextBeforeSeq: null, nextAfterSeq: 1,
                } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            network.observe = () => createApiSessionSocketStub();
            const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 60_000 });
            const executor = createCliActionExecutorFromCredentials({ credentials: { token, encryption: null }, transcriptFollowLeaseRegistry: registry,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const follow = (authorization: ReturnType<typeof authorize>, id = sessionId) => executor.execute(actionId,
                { sessionId: id, cursor: '0', leaseId: 'token-follow', projection: 'openedMessagesV1',
                    agentStateVersion: -1, sharedMetadataVersion: -1 }, { surface: 'rpc', externalActionExecutionAuthorization: authorization });
            const authorization = authorize(sessionId);
            const custody = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true, exactSessionKey: key });
            try {
                const bearerOnly = await follow(authorize(sessionId));
                expect(bearerOnly).toMatchObject({ ok: false, errorCode: 'client_required' });
                expect(await follow(authorization, anotherSessionId)).toMatchObject({ ok: false, errorCode: 'client_required' });
                const answer = await follow(authorization);
                expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true,
                    result: { projection: 'openedMessagesV1', nextCursor: '1',
                        agentState: { version: 2, value: { controlledByUser: false } },
                        sharedMetadata: { version: 1, value: { v: 1 } },
                        items: [{ id: row.id, seq: row.seq,
                        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'answer from the encrypted Session' } } },
                    }] } });
                expect(await follow(authorize(sessionId))).toMatchObject({ ok: false, errorCode: 'client_required' });
                expect(await follow(authorization, anotherSessionId)).toMatchObject({ ok: false, errorCode: 'client_required' });
            } finally {
                custody?.dispose();
                await registry.dispose();
            }
        });
    });

    it.each([
        { actionId: SESSION_PERMISSION_RESPOND_ACTION_ID_V1, requestKind: 'permission' },
        { actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, requestKind: 'question' },
    ] as const)('applies a scoped token $requestKind response on the encrypted Session host', async ({ actionId, requestKind }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-token-permission-' }, async () => {
            const requestId = `${requestKind}-request`;
            const answerText = 'fixture-answer';
            const sessionId = 'c123456789012345678901234';
            const otherSessionId = 'c223456789012345678901234';
            const target = { kind: 'session' as const, sessionId };
            const accountId = 'token-approver';
            const custodianAccountId = 'session-custodian';
            const credentialId = '11111111-1111-4111-8111-111111111111';
            const serverIdentityId = 'srv_home';
            const machineId = 'session-machine';
            const installationId = 'session-installation';
            const installation = installationKeyPairFixture(new Uint8Array(32).fill(48));
            const key = new Uint8Array(32).fill(35);
            const ctx = { encryptionKey: key, encryptionVariant: 'dataKey' as const };
            const ownerKey = new Uint8Array(32).fill(22);
            const recipient = nacl.box.keyPair.fromSecretKey(ownerKey).publicKey;
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'e2ee', share: null,
                metadataLayoutVersion: 1, metadata: encryptSessionPayload({ ctx, payload: { v: 1 } }),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'dataKey', machineKey: ownerKey, publicKey: recipient },
                    ownerMetadata: { v: 1 }, randomBytes: length => new Uint8Array(length).fill(24),
                }),
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                    dataKey: key, recipientPublicKey: recipient, randomBytes: length => new Uint8Array(length).fill(23) })).toString('base64') });
            const otherKey = new Uint8Array(32).fill(36);
            const otherSession = { ...session, id: otherSessionId,
                metadata: encryptSessionPayload({ ctx: { ...ctx, encryptionKey: otherKey }, payload: { v: 1 } }),
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
                    dataKey: otherKey, recipientPublicKey: recipient, randomBytes: length => new Uint8Array(length).fill(25) })).toString('base64') };
            const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
                targets: { sessions: [sessionId], machines: [] }, approve: requestKind === 'permission' };
            const authorize = () => Object.defineProperty(
                ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-token', binding: {
                    accountId, principalId: accountId, custodianAccountId, serverIdentityId, accountEncryptionMode: 'e2ee',
                    credentialId, grant, actionId, requestId, machineId, installationId, target,
                    requestEnvelopeDigest: 'a'.repeat(43),
                } }), 'requesterHttpProjection', { value: { accountId, serverId: serverIdentityId, serverIdentityId,
                    serverHttpBaseUrl: 'https://home.test', accountEncryptionMode: 'e2ee' as const,
                    isCurrent: async () => true, createRequestHeaders: async () => ({ authorization: 'Bearer admitted-token' }) } },
            );
            vi.stubGlobal('fetch', async () => Response.json({ features: { sessions: { enabled: true } },
                capabilities: { serverIdentity: { serverIdentityId } } }));
            const authorization = authorize();
            vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
                version: 1, installationId, createdAt: 1,
                publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'),
                privateKey: Buffer.from(installation.secretKey).toString('base64url'),
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                expect(new URL(url).pathname).toBe(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId));
                expect(body.binding).toEqual(authorization.binding);
                return { status: 200, data: { ok: true } };
            });
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                    mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                } };
                if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
                if (path === `/v2/sessions/${otherSessionId}`) return { status: 200, data: { session: otherSession } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const rpcHandlerManager = createRpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId,
                localMachineId: machineId, encryptionMode: 'e2ee', ...ctx, logger: () => {},
                authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId,
                    serverUrl: 'https://home.test', isClosed: () => false, readHomeServerIdentityId: () => serverIdentityId }) });
            const questionInput = { questions: [{ id: 'ordinary', question: 'Which value?', selection: 'text' }] };
            const host = createMutableApiSessionClientFixture({
                sessionId,
                overrides: { rpcHandlerManager },
                ...(requestKind === 'question' ? { agentState: { requests: { [requestId]: {
                    tool: 'AskUserQuestion', arguments: questionInput, createdAt: Date.now(), kind: 'user_action',
                    questionV1: { mode: 'wait', type: 'decision', lasting: false }, questionKind: 'wording',
                    currentHandler: { kind: 'person' },
                } } } } : {}),
            });
            class PermissionHost extends BasePermissionHandler {
                protected getLogPrefix(): string { return '[Token permission test]'; }
                request(id: string) {
                    return requestKind === 'permission'
                        ? this.requestPermissionDecision(id, 'Edit', { file_path: '/fixture.txt' })
                        : this.requestPermissionDecision(id, 'AskUserQuestion', questionInput);
                }
            }
            const permissionHost = new PermissionHost(host);
            const pending = permissionHost.request(requestId);
            const settled = Promise.allSettled([pending]);
            const custody = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true, exactSessionKey: key });
            try {
                expect(custody).not.toBeNull();
                await expect.poll(() => host.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined();
                // The socket boundary verifies the admitted token's machine-signed request and delivers it to the real Session host.
                const relay = vi.fn(async (event: string, value: unknown) => {
                    expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
                    const packet = value as SocketRpcRequestPayload;
                    const { externalActionExecution, ...request } = packet;
                    const execution = ExternalActionMachineRpcExecutionV1Schema.parse(externalActionExecution);
                    expect(execution.authorization.binding).toMatchObject({ accountId, credentialId, target });
                    if (!packet.requestId) throw new Error('Missing signed RPC request ID');
                    expect(verifyExternalActionMachineRpcRequestV1({
                        publicKey: installation.publicKey, signature: execution.machineSignature,
                        authorizationToken: execution.authorization.token, effectActionId: actionId, target,
                        installationId, event, method: packet.method, requestId: packet.requestId, params: packet.params,
                    })).toBe(true);
                    const result = await rpcHandlerManager.handleRequest({
                        ...request, requestId: `rpc_${packet.requestId}`, callerAuthority: 'account_automation',
                        ...(requestKind === 'permission' ? {
                            authorization: { kind: SESSION_PERMISSION_RESPOND_ACTION_ID_V1, sessionId,
                                actor: { kind: 'accountUser', accountId, relationship: 'sharedApprover' } },
                        } : {
                            // Home relays the unchanged authorization with its own correlation ID.
                            callerInputAuthorization: execution.authorization,
                        }),
                    }, undefined, 'authenticated_home_socket');
                    return { ok: true, result };
                });
                network.observe = () => createApiSessionSocketStub({ emitWithAck: relay });
                const deps = createCliActionDeps({
                    token: 'custodian-token',
                    sessionId,
                    credentials: { token: 'custodian-token', encryption: null, encryptionUnavailable: apiTokenEncryptionAccessRequired() },
                    serverIdentityId,
                    externalActionMachineInstallationId: installationId,
                    externalActionMachineRequestPrivateKey: installation.secretKey,
                    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
                });
                const respond = (authorization: ReturnType<typeof authorize>, id = sessionId) => {
                    const args = { sessionId: id, requestId, context: { surface: 'rpc' as const, authority: 'account_automation' as const,
                        externalActionTarget: target, externalActionExecutionAuthorization: authorization } };
                    return requestKind === 'permission'
                        ? deps.sessionPermissionRespond({ ...args, decision: 'deny' })
                        : deps.sessionUserActionAnswer({ ...args, answers: [{ question: 'ordinary', values: [answerText] }] });
                };
                await expect(respond(authorize())).rejects.toMatchObject({ errorCode: 'client_required' });
                await expect(respond(authorization, otherSessionId)).rejects.toMatchObject({ errorCode: 'client_required' });
                expect(relay).not.toHaveBeenCalled();
                expect(host.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined();
                const result = await respond(authorization);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
                const completed = host.getAgentStateSnapshot()?.completedRequests?.[requestId];
                if (requestKind === 'permission') {
                    await expect(pending).resolves.toMatchObject({ decision: 'denied' });
                    expect(completed).toMatchObject({ status: 'denied', permissionDecisionActorV1: { kind: 'automation', accountId } });
                } else {
                    await expect(pending).resolves.toMatchObject({ decision: 'approved', answers: { ordinary: [answerText] } });
                    expect(completed).toMatchObject({ structuredAnswersV1: { ordinary: [answerText] } });
                }
            } finally {
                custody?.dispose();
                await permissionHost.abortPendingRequestsAndFlush();
                await settled;
                await host.close();
            }
        });
    });

    it('preserves a Home Session refusal when following an opened transcript', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-transcript-refusal-' }, async () => {
            const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
            const token = 'requester-token';
            vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
                if (String(input).endsWith('/v1/features/authenticated')) {
                    return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
                }
                throw new Error(`Unexpected Home request: ${String(input)}`);
            }));
            vi.spyOn(axios, 'get').mockImplementation(async (url) => {
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption/currentness') {
                    return { status: 200, data: { mode: 'plain', version: 1,
                        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                }
                if (path === `/v2/sessions/${sessionId}`) {
                    return { status: 404, data: { error: 'session-not-found' } };
                }
                if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
                    return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
                }
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url) => {
                if (url.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
                throw new Error(`Unexpected Home write: ${url}`);
            });
            const executor = createCliActionExecutorFromCredentials({ credentials: { token, encryption: null } });
            const result = await executor.execute('transcript.follow', {
                sessionId, cursor: 'tail', leaseId: 'refused-transcript', projection: 'openedMessagesV1', sharedMetadataVersion: -1,
            }, { surface: 'cli' });
            expect(result).toMatchObject({ ok: false, errorCode: 'session_not_found' });
            expect(result).not.toHaveProperty('result');
        });
    });

    it.each(['editor', 'inactive editor', 'viewer', 'outsider', 'archived editor', 'owner',
        'standalone MCP owner with recovered Home identity',
        'terminal owner after Machine use withdrawal',
        'terminal owner reply-wait after Machine use withdrawal'] as const)(
        'sends to a live shared encrypted Session with the correct admission route for %s', async role => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-shared-send-' }, async () => {
            const replyWait = role === 'terminal owner reply-wait after Machine use withdrawal';
            const withdrawn = role === 'terminal owner after Machine use withdrawal' || replyWait;
            const standaloneMcp = role === 'standalone MCP owner with recovered Home identity';
            const owner = role === 'owner' || standaloneMcp || withdrawn;
            const accountId = owner ? 'alice' : 'bob';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: withdrawn ? { v: 1, kind: 'terminal', authority: 'account_automation' }
                    : { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const machineKey = new Uint8Array(32).fill(17);
            const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: { type: 'dataKey' as const, machineKey, publicKey } };
            const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
            const sessionKey = new Uint8Array(32).fill(21);
            const session = createSessionRecordFixture({ id: sessionId, active: role !== 'inactive editor' && role !== 'archived editor', encryptionMode: 'e2ee',
                ...(role === 'archived editor' ? { archivedAt: 42 } : {}),
                metadataLayoutVersion: 1,
                metadata: encryptSessionPayload({ ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' }, payload: { v: 1 } }),
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey, recipientPublicKey: publicKey,
                    randomBytes: length => new Uint8Array(length).fill(22) })).toString('base64'),
                ...(owner ? { share: null, machineId: 'alice-machine',
                    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        material: credentials.encryption, ownerMetadata: { v: 1 },
                        randomBytes: length => new Uint8Array(length).fill(23),
                    }) }
                    : { share: { accessLevel: role === 'viewer' ? 'view' : 'edit', canApprovePermissions: false } }) });
            const actionId = 'session.message.send';
            const input = { sessionId, message: 'Shared Bot request',
                reply: replyWait ? 'wait' : 'none', localId: 'shared-input',
                ...(replyWait ? {} : { requestedAction: { v: 1, kind: standaloneMcp ? 'steer_now' : 'enqueue' } }) };
            const unarchiveUrl = `https://home.test/v2/sessions/${sessionId}/unarchive`;
            const restoredInputPath = `/v2/sessions/${sessionId}/messages/by-local-id/restored-input`;
            const replyProgress = { v: 1, mode: 'wait', disposition: 'observing', outcome: { kind: 'pass' } };
            const reads = vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (standaloneMcp && url.endsWith('/v1/machines/alice-machine')) {
                    return { status: 200, data: { machine: { id: 'alice-machine', active: true, activeAt: Date.now(),
                        revokedAt: null, replacedByMachineId: null, managedMachineRef: null, installationId: 'owner-installation',
                        installationPublicKey: Buffer.from(publicKey).toString('base64'),
                        access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage',
                            resourceMode: 'e2ee', accessState: 'ready' } } } };
                }
                if (url.endsWith(`/v2/sessions/${sessionId}`)) {
                    if (role === 'outsider') return { status: 404, data: { error: 'session-not-found' } };
                    return { status: 200, data: { session } };
                }
                if (role === 'outsider' && /\/v2\/sessions(?:\/archived)?\?/.test(url)) {
                    return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
                }
                if (standaloneMcp && url.endsWith('/v1/account/encryption/currentness')) {
                    return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
                        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) }) };
                }
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (replyWait && url.endsWith(`/v2/sessions/${sessionId}/messages/reply-capability`)) {
                    return { status: 200, data: { v: 1, protocolVersions: [1] } };
                }
                if (replyWait && url.endsWith(restoredInputPath)) return { status: 404, data: { error: 'message-not-found' } };
                if (replyWait && new URL(url).pathname === `${restoredInputPath}/reply`) {
                    return { status: 200, data: { v: 1, status: 'available', progress: replyProgress } };
                }
                throw new Error(`Unexpected Home read: ${url}`);
            });
            let machineUseWithdrawn = withdrawn;
            const delivered = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
                if (role === 'outsider' && url.endsWith('/lookup-by-tags')) {
                    return { status: 200, data: { sessions: [] } };
                }
                // Taking a Session out of the archive needs more than edit access.
                if (role === 'archived editor' && url === unarchiveUrl) return { status: 403, data: { error: 'Forbidden' } };
                if (withdrawn && url === `https://home.test/v1/actions/${actionId}`) {
                    return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable' } };
                }
                if (replyWait && url.endsWith(`${restoredInputPath}/reply`)) {
                    expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
                    expect(body).toEqual({ kind: 'inline' });
                    return { status: 200, data: { v: 1, ok: true, progress: { ...replyProgress, disposition: 'inline' } } };
                }
                if (standaloneMcp && url.endsWith(`/v1/actions/${actionId}/execution-authorization`)) {
                    expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
                    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const { envelope } = request;
                    if (envelope.v !== 2) throw new Error('Expected encrypted Machine admission');
                    const target = { kind: 'machine' as const, machineId: 'alice-machine' };
                    expect(envelope.target).toEqual(target);
                    const binding = { serverIdentityId: 'srv_home', accountId,
                        authentication: { kind: 'account' as const, tokenEpoch: 4 }, actionId, requestId: envelope.requestId, target };
                    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                        envelope, binding, material: { type: 'dataKey', machineKey } })?.input).toEqual(input);
                    return { status: 403, data: { error: 'credential_scope_denied' } };
                }
                expect(url).toBe(`https://home.test/v2/sessions/${sessionId}/pending`);
                expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
                if (machineUseWithdrawn) throw Object.assign(new Error('Publisher binding unavailable'), { response: {
                    status: 403, data: { error: 'forbidden', code: 'session_input_machine_binding_unavailable', failureCause: accessRemoved },
                } });
                if (role === 'viewer') throw Object.assign(new Error('Forbidden'), { response: { status: 403, data: { error: 'forbidden' } } });
                expect(body).toMatchObject({ localId: withdrawn ? 'restored-input' : input.localId,
                    requestedAction: { v: 1, kind: replyWait ? 'steer_if_active' : 'enqueue' } });
                if (replyWait) expect(body).toHaveProperty('reply.mode', 'wait');
                expect(body).not.toHaveProperty('e2eeTag');
                // Home picks the computer the Session runs on at the write; it can move after our read.
                expect(body).not.toHaveProperty('targetMachineId');
                const opened = decryptSessionPayload({ ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' },
                    ciphertextBase64: body.ciphertext });
                expect(opened).toMatchObject({ content: { text: input.message } });
                expect(opened).not.toHaveProperty('meta.happierInputRequestV1.actionRequestAttributionV1');
                return { status: 200, data: { didWrite: true, terminal: false } };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({
                    v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] },
                }) } });
            if (standaloneMcp) {
                vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
                    if (String(url).endsWith('/v1/features/authenticated')) {
                        return Response.json({ features: { sessions: { enabled: true } },
                            capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } });
                    }
                    throw new Error(`Unexpected Home request: ${String(url)}`);
                }));
                const { mcp } = runWithServerHttpBaseUrl('https://home.test', () => createExternalMcpServer({
                    credentials, machineId: 'alice-machine', defaultSessionId: sessionId,
                    serverFeaturesSnapshot: { status: 'error', reason: 'network' }, daemonControlTarget: null,
                }));
                const [server, transport] = InMemoryTransport.createLinkedPair();
                const client = new Client({ name: 'standalone-encrypted-steer', version: '1' });
                await mcp.connect(server);
                await client.connect(transport);
                try {
                    const response = await client.callTool({ name: 'session_message_send', arguments: input });
                    const receipt = response.content[0];
                    if (receipt?.type !== 'text') throw new Error('Missing MCP receipt');
                    expect(JSON.parse(receipt.text)).toMatchObject({ errorCode: 'credential_scope_denied', effectAttempted: false });
                    expect(delivered).toHaveBeenCalledOnce();
                    return;
                } finally {
                    await client.close();
                    await mcp.close();
                }
            }
            const result = await executor.execute(actionId, input, { surface: 'cli' });
            if (withdrawn) {
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
                    result: { status: 'rejected', code: 'session_input_machine_binding_unavailable', failureCause: accessRemoved } });
                expect(SESSION_SEND_PRESENTATION.classifyResult?.(result.ok ? result.result : null, { actionId })?.errorMessage)
                    .toBe('Your access to this machine was withdrawn, so your message was not sent. Continue in a new session on a machine you can use.');
                expect(delivered.mock.calls.map(([url]) => url)).toEqual([`https://home.test/v2/sessions/${sessionId}/pending`]);
                expect(reads.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/v1/machines'))).toEqual([]);
                machineUseWithdrawn = false;
                expect(await executor.execute(actionId, { ...input, localId: 'restored-input' }, { surface: 'cli' }))
                    .toMatchObject({ ok: true, result: replyWait ? { status: 'replied', localId: 'restored-input', outcome: { kind: 'pass' } }
                        : { status: 'accepted', localId: 'restored-input' } });
                return;
            }
            if (role === 'archived editor') {
                expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
                expect(delivered.mock.calls.map(([url]) => url)).toEqual([unarchiveUrl]);
                return;
            }
            if (role === 'outsider') {
                expect(result).toEqual({ ok: true, result: { status: 'rejected', code: 'session_input_target_unavailable',
                    failureCause: expect.objectContaining({ phase: 'session.message.target_lookup', errorCode: 'session_input_target_unavailable', httpStatus: null }),
                } });
                expect(delivered.mock.calls.filter(([url]) => !url.endsWith('/lookup-by-tags'))).toEqual([]);
                return;
            }
            if (role === 'viewer') {
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
                    result: { status: 'rejected', code: 'session_input_unauthorized' } });
                expect(delivered).toHaveBeenCalledOnce();
                return;
            }
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
                result: { status: 'accepted', localId: input.localId } });
            expect(delivered).toHaveBeenCalledOnce();
        });
    });
    it.each([
        ['session.status.get', false], ['session.activity.get', false],
        ['session.status.get', true], ['session.activity.get', true],
    ] as const)(
        'reads archived shared Session status without the owner publisher metadata or worker (%s, external client %s)', async (actionId, externalActionClient) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-shared-status-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'recipient', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
            const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
            // Shared detail intentionally excludes owner-only Machine/workspace metadata.
            const session = createSessionRecordFixture({ id: sessionId, active: false, archivedAt: 123,
                encryptionMode: 'plain', metadata: JSON.stringify({}),
                share: { accessLevel: 'view', canApprovePermissions: false } });
            const reads: string[] = [];
            vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                reads.push(url);
                expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const dispatch = vi.spyOn(axios, 'post').mockRejectedValue(new Error('unexpected worker admission'));
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const input = actionId === 'session.status.get' ? { sessionId, live: false } : { sessionId, view: 'awareness' };
            const result = await executor.execute(actionId, input, { surface: 'cli' });
            expect(result, JSON.stringify(result))
                .toMatchObject({ ok: true, result: actionId === 'session.status.get'
                    ? { session: { id: sessionId, archivedAt: 123 } } : { sessionId } });
            expect(dispatch).not.toHaveBeenCalled();
            expect(reads.filter(url => /\/v1\/(?:machines|actions)(?:\/|$)/.test(url))).toEqual([]);
        });
    });
    it.each([
        { actionId: 'session.archive', mode: 'plain' },
        { actionId: 'session.archive', mode: 'e2ee' },
        { actionId: 'session.unarchive', mode: 'plain' },
        { actionId: 'session.unarchive', mode: 'e2ee' },
    ] as const)('changes its own inactive record without worker admission ($actionId, $mode)', async ({ actionId, mode }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-archive-withdrawn-worker-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'recipient', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
            const sessionId = 'c123456789012345678901234';
            const machineId = 'withdrawn-foreign-worker';
            const metadata = { machineId, path: '/workspace', flavor: 'claude' };
            const session = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: mode, share: null,
                metadata: mode === 'e2ee' ? encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: metadata })
                    : JSON.stringify(metadata) });
            const requests: string[] = [];
            // Only HTTP is substituted. Real CLI routing, policy, Session resolution,
            // archive service and transport must reach Home without the withdrawn worker.
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                requests.push(url);
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode, version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
                if (url.endsWith('/v1/machines')) return { status: 200, data: [] };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            let archivedAt: number | null = actionId === 'session.archive' ? null : 123;
            vi.spyOn(axios, 'post').mockImplementation(async url => {
                requests.push(url);
                if (url.endsWith(`/v2/sessions/${sessionId}/${actionId === 'session.archive' ? 'archive' : 'unarchive'}`)) {
                    archivedAt = actionId === 'session.archive' ? 456 : null;
                    return { status: 200, data: { success: true, archivedAt } };
                }
                return { status: 503, data: { error: 'admission_unavailable' } };
            });
            const daemonRequests: string[] = [];
            vi.stubGlobal('fetch', async (url: string | URL | Request, options?: RequestInit) => {
                if (String(url) === 'https://home.test/v1/features/authenticated') {
                    expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                    return Response.json({ features: {}, capabilities: {} });
                }
                daemonRequests.push(String(url));
                return Response.json({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', externalActionClient: true,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
            const result = await executor.execute(actionId, { sessionId }, { surface: 'cli' });
            expect(result, JSON.stringify(result))
                .toMatchObject({ ok: true, result: { sessionId, archivedAt: actionId === 'session.archive' ? 456 : null } });
            expect(archivedAt).toBe(actionId === 'session.archive' ? 456 : null);
            expect(daemonRequests).toEqual([]);
            expect(requests.filter(url => /\/v1\/(?:machines|actions)(?:\/|$)/.test(url))).toEqual([]);
        });
    });

    it.each([
        { mode: 'e2ee', method: 'execute', offline: false, selector: 'id' },
        { mode: 'plain', method: 'prepare', offline: false, selector: 'tag' },
        { mode: 'plain', method: 'execute', offline: true, selector: 'id' },
        { mode: 'plain', method: 'execute', offline: false, selector: 'default' },
    ] as const)('delivers a remote visual through its owning Machine ($mode, $method, $selector, offline=$offline)', async ({ mode, method, offline, selector }) => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-session-target-' }, async () => {
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
            const sessionId = 'c123456789012345678901234';
            const machineId = 'machine-b';
            const metadata = { machineId, path: '/workspace', flavor: 'claude' };
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: mode, share: null,
                metadata: mode === 'e2ee' ? encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: metadata })
                    : JSON.stringify(metadata) });
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'machine-a', accountId: 'owner' });
            const actionId = 'session.board.item.upsert';
            const input = { sessionId, itemId: 'remote-visual', expectedItemRevision: null, destination: 'transcript',
                item: { v: 1, title: 'Remote visual', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
                    source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'On Machine B' } } } } };
            const { sessionId: _sessionId, ...withoutSession } = input;
            const invokedInput = selector === 'default' ? withoutSession : selector === 'tag' ? { ...input, sessionId: 'remote-board' } : input;
            const context = { surface: 'cli' as const, ...(selector === 'default' ? { defaultSessionId: sessionId } : {}),
                ...(selector === 'id' ? { externalActionTarget: { kind: 'machine' as const, machineId } } : {}) };
            expect(getActionSpec(actionId).inputSchema.safeParse(input).success).toBe(true);
            const execution = { ok: true as const, result: getActionSpec(actionId).outputSchema!.parse({
                v: 1, serverId: 'srv_home', sessionId, destination: null, itemDestination: 'transcript',
                result: { operation: 'upsert_item', itemId: input.itemId, outcome: 'created', itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' },
            }) };
            const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
            const delivered: Array<ReturnType<typeof ExternalActionRequestEnvelopeSchema.parse>> = [];
            const exactTarget = { kind: 'session' as const, sessionId };
            // Substitute HTTP only: keep credentials, Session opening, origin routing,
            // encrypted envelope production and receiver reconciliation real.
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith('/v2/sessions/remote-board')) return { status: 404, data: { error: 'not_found' } };
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
                if (url === `https://home.test/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, active: !offline,
                    kind: 'persistent', revokedAt: null, replacedByMachineId: null,
                    managedMachineRef: null,
                    access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: mode, accessState: 'ready' } } } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [session] } };
                expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
                expect(envelope).not.toHaveProperty('machineRuntimeDemand');
                delivered.push(envelope);
                if (offline) return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                    requestId: envelope.requestId, execution: { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' } }) };
                const binding = { serverIdentityId: 'srv_home', accountId: 'owner', authentication: { kind: 'account' as const, tokenEpoch: 4 },
                    actionId, requestId: envelope.requestId!, target: exactTarget };
                const decoded = envelope.v === 2 ? openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })?.input : envelope.input;
                expect(decoded).toEqual(input);
                expect(reconcileExternalActionTarget({ actionId, rawInput: decoded, target: exactTarget, currentMachineId: machineId }))
                    .toMatchObject({ kind: 'ready', target: exactTarget });
                return { status: 200, data: envelope.v === 2
                    ? prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: machineId,
                        randomBytes: length => new Uint8Array(length).fill(6), execution }).response
                    : ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId, execution }) };
            });
            vi.stubGlobal('fetch', async () => Response.json({ ok: false, errorCode: 'target_not_local', error: 'target_not_local' }));
            const options = { credentials, serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                externalActionClient: true as const,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } };
            const executor = createCliActionExecutorFromCredentials(options);
            const result = method === 'execute' ? await executor.execute(actionId, invokedInput, context)
                : await executor.prepare(actionId, invokedInput, context).then(prepared => prepared.kind === 'ready'
                    ? prepared.invocation.run() : prepared.result);
            expect(delivered.map(envelope => envelope.target)).toEqual([exactTarget]);
            expect(result).toEqual(offline ? { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable',
                requestId: delivered[0]?.requestId } : execution);
            expect(await executor.execute(actionId, input, { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'machine-a' } }))
                .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            expect(await createCliActionExecutorFromCredentials({ ...options, machineId: 'machine-a' }).execute(actionId, input, { surface: 'cli' }))
                .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            expect(delivered).toHaveLength(1);
        });
    });

    it.each(['machine-a', 'machine-b'])('addresses Browser recordings on the Session computer %s with only --session-id', async machineId => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-browser-session-' }, async () => {
            vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
            const previousExitCode = process.exitCode;
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: null };
            const sessionId = 'c123456789012345678901234';
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', share: null,
                machineId, metadata: JSON.stringify({ machineId, path: '/workspace', flavor: 'claude' }) });
            const origin = 'https://catalog.test';
            const calls = [
                { actionId: 'browser.har.record.start', input: { browserSessionId: sessionId, origins: [origin] }, result: { ok: true } },
                { actionId: 'browser.har.record.stop', input: {}, result: { entries: [], partial: false } },
                { actionId: 'browser.har.record.save', input: { recordingFile: 'answers.har' },
                    result: { recordingFile: 'answers.har', hash: 'fixture-hash' } },
                { actionId: 'browser.requestRules.set', input: { browserSessionId: sessionId, rules: { v: 1, services: [
                    { id: 'catalog', name: 'Catalog', mode: 'answers', origins: [origin], recordingFile: 'answers.har' },
                ] } }, result: { ok: true } },
            ] as const;
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const fetchLocal = globalThis.fetch;
            vi.stubGlobal('fetch', (url: string | URL | Request, options?: RequestInit) =>
                String(url).endsWith('/v1/features/authenticated') ? Promise.resolve(Response.json({ features: {}, capabilities: {} }))
                    : fetchLocal(url, options));
            const received: Array<{ machineId: string; actionId: string; sessionId: string | undefined }> = [];
            const homeRefusals: string[] = [];
            const executorFor = (receiver: string): NonNullable<Parameters<typeof createDaemonControlApp>[0]['externalActionApi']>['executor'] => ({
                execute: async (actionId, input, context) => {
                    const call = calls.find(candidate => candidate.actionId === actionId);
                    if (!call) throw new Error(`Unexpected daemon Action: ${actionId}`);
                    expect(input).toEqual(call.input);
                    received.push({ machineId: receiver, actionId, sessionId: context?.defaultSessionId });
                    return { ok: true, result: call.result };
                },
            });
            const resolveTarget = createDaemonExternalActionTargetResolver({ credentials });
            const app = createDaemonControlApp({ machineId: 'machine-a', controlToken: 'fixture-control-token', getChildren: () => [],
                stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => { throw new Error('Unexpected spawn'); },
                requestShutdown() {}, onHappySessionWebhook() {},
                externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: 'srv_home', currentAccountId: 'owner',
                    resolveTarget, executor: executorFor('machine-a'), verifyPat: async () => { throw new Error('Unexpected PAT'); },
                    executeOriginalAccountAction: request => dispatchOriginalAccountAction({
                        ...request, credentials, serverHttpBaseUrl: 'https://home.test', serverIdentityId: 'srv_home',
                        requestId: request.actionRequestId!, target: request.target!,
                    }) } });
            // The Home network boundary admits the Session's computer and forwards to real daemon ingress.
            vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                const actionId = calls.find(call => new URL(url).pathname === '/v1/actions/' + call.actionId)?.actionId;
                if (!actionId) throw new Error(`Unexpected Home POST: ${url}`);
                const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
                expect(envelope.target).toEqual({ kind: 'session', sessionId });
                const request = authorizedDispatch({ actionId,
                    envelope, placement: { machineId, target: { kind: 'machine', machineId } },
                    principal: { accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 4 }, authority: 'account_automation' },
                });
                const outcome = await executeExternalAction({ ...request,
                    receivingCustody: testAccountActionCustody, currentMachineId: machineId, currentAccountId: 'owner',
                    currentServerId: request.executionAuthorization.binding.serverIdentityId,
                    currentInstallationId: request.executionAuthorization.binding.installationId,
                    externalActionMachineRequestPrivateKey: nacl.box.keyPair().secretKey,
                    verifyExecutionAuthorization: async () => true, resolveTarget, executor: executorFor(machineId) });
                if (outcome.kind !== 'response') {
                    homeRefusals.push(JSON.stringify(outcome));
                    throw new Error('Daemon ingress refused the Home envelope');
                }
                return { status: 200, data: outcome.response };
            });
            try {
                await app.listen({ host: '127.0.0.1', port: 0 });
                const address = app.server.address();
                if (!address || typeof address === 'string') throw new Error('Missing local daemon address');
                writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test',
                    controlToken: 'fixture-control-token', machineId: 'machine-a', accountId: 'owner' });
                for (const { actionId, input, result } of calls) {
                    const stdout = captureStdoutJsonOutput<unknown>();
                    try {
                        await handleActionsCommand(['invoke', actionId, '--session-id', sessionId, '--input-json', JSON.stringify(input), '--json'], {
                            readCredentialsFn: async () => credentials,
                            createExecutorFn: options => createCliActionExecutorFromCredentials({ ...options, serverId: configuration.activeServerId,
                                serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', externalActionClient: true,
                                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } }),
                        });
                        expect(stdout.json(), [actionId, ...stdout.chunks, ...homeRefusals].join(' ')).toMatchObject({ ok: true, data: result });
                    } finally {
                        stdout.restore();
                    }
                }
                expect(received).toEqual(calls.map(({ actionId }) => ({ machineId, actionId, sessionId })));
            } finally {
                process.exitCode = previousExitCode;
                vi.unstubAllEnvs();
                await app.close();
            }
        });
    });

    it('delivers an attached CLI Review to the Session publisher', async () => {
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-review-target-' }, async () => {
            const accountId = 'owner';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
            const secret = new Uint8Array(32).fill(17);
            const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: { type: 'legacy' as const, secret } };
            const sessionId = 'c123456789012345678901234';
            const machineId = 'machine-b';
            const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'e2ee', share: null,
                metadata: encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' },
                    payload: { machineId, path: '/workspace', flavor: 'codex' } }) });
            writeDaemonState({ pid: process.pid, httpPort: 43123, startedAt: Date.now(), startedWithCliVersion: 'test',
                controlToken: 'fixture-control-token', machineId: 'machine-a', accountId });
            const actionId = 'review.start';
            const input = getActionSpec(actionId).inputSchema.parse({ sessionId, scope: 'repository', instructions: 'Review this checkout.',
                reviewers: [{ kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'muse', modelId: 'spark1.3' }] });
            const run = { id: 'review-workflow', sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null,
                attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null,
                finishedAt: null, origin: { kind: 'direct' }, state: 'running', revision: 1, machineId, workflowCustodyState: 'pending',
                originDeliveryAckRevision: null,
                availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
                createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
            const execution = { ok: true as const, result: { run, admission: 'created', reviewRound: { reviewId: 'review', roundOrdinal: 1 } } };
            const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
            // Substitute network I/O, keeping Session resolution, routing and the encrypted Action carrier real.
            network.observe = () => createApiSessionSocketStub();
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                if (url.endsWith('/v1/account/encryption/currentness')) return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
                if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: { id: machineId, active: true,
                    kind: 'persistent', revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
                    access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } } };
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const deliver = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
                expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
                if (envelope.v !== 2) throw new Error('Expected encrypted Machine delivery');
                const target = { kind: 'machine' as const, machineId };
                expect(envelope.target).toEqual(target);
                const binding = { serverIdentityId: 'srv_home', accountId, authentication: { kind: 'terminal' as const, tokenEpoch: 4 },
                    actionId, requestId: envelope.requestId, target };
                const decoded = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    envelope, binding, material })?.input;
                expect(decoded).toEqual(input);
                expect(reconcileExternalActionTarget({ actionId, rawInput: decoded, target, currentMachineId: machineId }))
                    .toMatchObject({ kind: 'ready', target: { kind: 'session', sessionId } });
                return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material,
                    executedMachineId: machineId, randomBytes: length => new Uint8Array(length).fill(6), execution }).response };
            });
            vi.stubGlobal('fetch', async () => Response.json({ ok: false, errorCode: 'target_not_local', error: 'target_not_local' }));
            const executor = createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId,
                serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test', externalActionClient: true,
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({
                    v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] },
                }) } });
            const result = await executor.execute(actionId, input, { surface: 'cli', defaultSessionId: sessionId });
            expect(deliver, JSON.stringify(result)).toHaveBeenCalledExactlyOnceWith(
                `https://home.test/v1/actions/${actionId}`, expect.anything(), expect.anything());
            expect(result).toEqual(execution);
        });
    });

    it.each([
        { login: 'account login with an explicit Machine', terminal: false, reply: 'none' },
        { login: 'ordinary terminal login', terminal: true, reply: 'none' },
        { login: 'ordinary terminal reply-wait', terminal: true, reply: 'wait' },
        { login: 'ordinary terminal reply-wait with a finite deadline', terminal: true, reply: 'wait', timeoutSeconds: 1 },
        { login: 'ordinary terminal reply-wait when the computer goes offline', terminal: true, reply: 'wait', losesPublisher: true },
    ] as const)('opens Team-only E2EE detail and sends as the authenticated member with $login', async testCase => {
        const { terminal, reply } = testCase;
        const timeoutSeconds = 'timeoutSeconds' in testCase ? testCase.timeoutSeconds : undefined;
        await withConfiguredDaemonTestHome({ prefix: 'happier-cli-team-send-' }, async () => {
            const accountId = 'team-member';
            const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4,
                provenance: terminal ? { v: 1, kind: 'terminal', authority: 'account_automation' }
                    : { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const machineKey = new Uint8Array(32).fill(34);
            const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
            const credentials = { token, credentialProvenance: 'stored_session' as const,
                encryption: { type: 'dataKey' as const, machineKey, publicKey } };
            const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
            const ctx = { encryptionKey: new Uint8Array(32).fill(35), encryptionVariant: 'dataKey' as const };
            const session = createCurrentSessionProjectionRecordFixture({
                id: sessionId, active: true, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                metadata: encryptSessionPayload({ ctx, payload: { v: 1 } }),
                dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: ctx.encryptionKey,
                    recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(36) })).toString('base64'),
                effectiveAccess: { v: 1, level: 'edit', sources: [{ kind: 'team', teamId: 'team', requiredByTeamPolicy: false }],
                    capabilities: projectSessionAccessCapabilitiesV1({ owner: false,
                        grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) },
            });
            vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
                if (url !== 'https://home.test/v1/features/authenticated') return new Response(null, { status: 404 });
                expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                return Response.json({ features: { sharing: { session: { enabled: true } } }, capabilities: {} });
            });
            const localId = 'team-input';
            const inputPath = `/v2/sessions/${sessionId}/messages/by-local-id/${localId}`;
            const replyPath = `${inputPath}/reply`;
            const answerId = 'original-answer';
            const turnId = 'accepted-turn';
            let pending = false;
            let answered = false;
            let publisherLost = false;
            let readUnansweredTurn = false;
            let disposition = 'observing';
            const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
                code: 'session_host_lost', occurredAt: 1234 };
            const sockets = new Set<ReturnType<typeof createApiSessionSocketStub>>();
            if (reply === 'wait') network.observe = auth => {
                expect(auth.token).toBe(token);
                const socket = createApiSessionSocketStub();
                // Home #182 refused this Team editor's Session handshake and admitted its Account socket.
                if (auth.clientType === 'session-scoped') socket.connect.mockImplementation(() => {
                    socket.trigger('connect_error', Object.assign(new Error('invalid-session'), { data: { statusCode: 403, code: 'invalid-session' } }));
                    return socket;
                });
                else sockets.add(socket);
                return socket;
            };
            const replyProgress = () => ({ v: 1, mode: 'wait', disposition, ...(pending ? {} : { acceptedTurnId: turnId }),
                ...(answered ? { outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } } : {}) });
            const row = (id: string, seq: number, payload: object, messageLocalId: string | null = null) => ({
                id, seq, localId: messageLocalId, createdAt: Date.now(), updatedAt: Date.now(),
                content: { t: 'encrypted', c: encryptSessionPayload({ ctx, payload }) },
            });
            vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                const { pathname, searchParams } = new URL(url);
                if (pathname === `/v2/sessions/${sessionId}`) {
                    expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                    return searchParams.get('accessProjectionVersion') === '1'
                        ? { status: 200, data: { session } }
                        : { status: 404, data: { error: 'session-not-found' } };
                }
                if (reply === 'wait') {
                    if (reply === 'wait' && pathname === `/v2/sessions/${sessionId}/messages/reply-capability`) {
                        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                        return { status: 200, data: { v: 1, protocolVersions: [1] } };
                    }
                    if (pathname === inputPath) {
                        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                        if (pending) throw Object.assign(new AxiosError('Message not found'), {
                            response: { status: 404, data: { error: 'Message not found' } },
                        });
                        return { status: 200, data: { message: row('original-input', 1,
                            { role: 'user', content: { type: 'text', text: 'Team-only input' } }, localId) } };
                    }
                    if (pathname === replyPath) {
                        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                        const progress = replyProgress();
                        const observingLoss = searchParams.get('observe') === 'publisher-loss';
                        return { status: 200, data: { v: 1, status: 'available', progress: publisherLost && observingLoss
                            ? { ...progress, outcome: { kind: 'failed', runtimeIssueV1 } } : progress } };
                    }
                    if (pathname === `/v2/sessions/${sessionId}/pending`) {
                        return { status: 200, data: { pending: pending ? [{ localId, deliveryStatus: { status: 'queued' } }] : [] } };
                    }
                    if (pathname === `/v1/sessions/${sessionId}/messages`) {
                        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                        // The wait reads the accepted turn's tool events, then keeps listening for its answer.
                        if (searchParams.get('role') === 'event') {
                            readUnansweredTurn = true;
                            return { status: 200, data: { hasMore: false, messages: [] } };
                        }
                        const assistant = (id: string, seq: number, text: string) => row(id, seq, {
                            role: 'agent', content: { type: 'text', text },
                        });
                        if (searchParams.get('messageId') === answerId) {
                            return { status: 200, data: { hasMore: false, messages: [assistant(answerId, 2, 'Exact Muse reply')] } };
                        }
                        return { status: 200, data: { hasMore: false, messages: [
                            ...(answered ? [assistant(answerId, 2, 'Exact Muse reply')] : []),
                            assistant('unrelated-answer', 3, 'Unrelated assistant text'),
                        ] } };
                    }
                }
                if (pathname === '/v1/account/encryption/currentness') return createAccountEncryptionCurrentnessRequestFixture(credentials)();
                if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
                if (pathname === '/v2/sessions' || pathname === '/v2/sessions/archived') {
                    return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
                }
                throw new Error(`Unexpected Home read: ${url}`);
            });
            const machineId = 'team-session-publisher';
            const actionId = 'session.message.send';
            const input = { sessionId, message: 'Team-only input', reply, localId,
                ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
                requestedAction: { v: 1, kind: 'enqueue' } };
            const delivered = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
                if (url.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                if (reply === 'wait' && url === `https://home.test${replyPath}`) {
                    if (publisherLost && body.kind === 'inline') return { status: 200, data: { v: 1, ok: false, error: 'conflict' } };
                    disposition = body.kind === 'inline' ? 'inline' : 'released';
                    return { status: 200, data: { v: 1, ok: true, progress: replyProgress() } };
                }
                if (terminal) {
                    expect(url).toBe(`https://home.test/v2/sessions/${sessionId}/pending`);
                    expect(body).toMatchObject({ localId: input.localId, requestedAction: input.requestedAction });
                    if (reply === 'wait') expect(body).toHaveProperty('reply.mode', 'wait');
                        pending = true;
                    expect(body).not.toHaveProperty('targetMachineId');
                    const opened = decryptSessionPayload({ ctx, ciphertextBase64: body.ciphertext });
                    expect(opened).toMatchObject({ content: { text: input.message } });
                    expect(opened).not.toHaveProperty('meta.happierInputRequestV1.actionRequestAttributionV1');
                    return { status: 200, data: { didWrite: true, terminal: false } };
                }
                expect(url).toBe(`https://home.test/v1/actions/${actionId}`);
                const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
                if (envelope.v !== 2) throw new Error('Expected encrypted Session delivery');
                const target = { kind: 'session' as const, sessionId };
                expect(envelope.target).toEqual(target);
                const binding = { serverIdentityId: 'srv_home', accountId,
                    authentication: { kind: 'account' as const, tokenEpoch: 4 }, actionId, requestId: envelope.requestId, target };
                const material = { type: 'dataKey' as const, machineKey };
                expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    envelope, binding, material })?.input).toEqual(input);
                return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material,
                    executedMachineId: machineId, randomBytes: length => new Uint8Array(length).fill(37),
                    execution: { ok: true, result: { status: 'accepted', localId: input.localId } } }).response };
            });
            const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
                ...(terminal ? {} : { machineId }),
                serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
                actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({
                    v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] },
                }) } });
            const status = await executor.execute('session.status.get', { sessionId, live: false }, { surface: 'cli' });
            expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { session: { id: sessionId } } });
            if (reply === 'none') {
                const sent = await executor.execute(actionId, input, { surface: 'cli' });
                expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
                expect(delivered.mock.calls.filter(([url]) => !url.endsWith('/lookup-by-tags'))).toHaveLength(1);
                return;
            }
            const lifetime = new AbortController();
            let completed = false;
            const result = executor.execute(actionId, input, { surface: 'cli', signal: lifetime.signal }).then(value => {
                completed = true;
                return value;
            });
            const wake = () => {
                for (const socket of sockets) socket.trigger('ephemeral', {
                    type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId,
                });
            };
            try {
                await vi.waitFor(() => expect(pending).toBe(true));
                // Provider accepted the input and Pending retired. Muse is still working.
                pending = false;
                wake();
                await vi.waitFor(() => expect(readUnansweredTurn || completed).toBe(true));
                if ('losesPublisher' in testCase) {
                    expect(completed).toBe(false);
                    publisherLost = true;
                    for (const socket of sockets) socket.trigger('update', {
                        id: 'expired-publisher', seq: 10, createdAt: 1234,
                        body: { t: 'update-session', id: sessionId, active: false, activeAt: 1234 },
                    });
                    await vi.waitFor(() => expect(completed).toBe(true));
                    await expect(result).resolves.toMatchObject({ ok: true, result: {
                        status: 'failed', localId, code: 'session_input_turn_failed', runtimeIssueV1,
                    } });
                    expect(disposition).toBe('released');
                } else if (timeoutSeconds !== undefined) {
                    await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'session_reply_timeout' });
                    // The wait's own time is over, so it makes no further request; the message stays accepted.
                    expect(disposition).toBe('observing');
                } else {
                    expect(completed).toBe(false);
                    expect(disposition).toBe('observing');
                    answered = true;
                    wake();
                    await vi.waitFor(() => expect(completed).toBe(true));
                    await expect(result).resolves.toMatchObject({ ok: true, result: { status: 'replied', localId,
                        outcome: { kind: 'answer', text: 'Exact Muse reply', messageRef: { messageId: answerId } } } });
                    expect(disposition).toBe('inline');
                }
            } finally {
                lifetime.abort();
                await result;
            }
        });
    });
});
