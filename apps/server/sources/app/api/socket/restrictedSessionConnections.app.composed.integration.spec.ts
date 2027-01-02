import { randomBytes, randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import { type Socket } from "socket.io";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { RPC_METHODS } from "@happier-dev/protocol/rpc";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";

import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { db } from "@/storage/db";
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from "../testkit/socketHarness";
import { rpcHandler } from "./rpcHandler";
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { machinesRoutes } from '../routes/machines/machinesRoutes';
import { registerSessionReadBatchRoute } from '../routes/session/registerSessionReadBatchRoute';
import { registerSessionListingRoutes } from '../routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '../testkit/sqliteFastify';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';

import { buildCommittedLaunchMetadata, buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { setSessionCapabilityV1 } from '@happier-dev/protocol/actions/executor/sessionCapabilities';
import { SessionCapabilitiesGetOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import { encodeBase64, encrypt } from '../../../../../cli/src/api/encryption';
import { applySessionOwnerRuntimeFacts } from '../../../../../cli/src/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { describeCapabilityNoticeReason, readCapabilityNoticeReason } from '../../../../../ui/sources/components/capabilities/status/capabilityNoticeReason';
import { buildConfiguredAcpBackendSessionMetadata } from '../../../../../cli/src/agent/acp/catalog/configured/sessionMetadata';
import { createSessionStartToolServersReader, registerMachineSessionStartToolServersRpcHandler } from '../../../../../cli/src/api/machine/rpcHandlers.sessionStartToolServers';
import { registerMachineMcpServersRpcHandlers } from '../../../../../cli/src/api/machine/rpcHandlers.mcpServers';
import { authorizeMachineRpcRequest } from '../../../../../cli/src/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '../../../../../cli/src/api/rpc/RpcHandlerManager';
import { mintSessionTrackingKey } from '../../../../../cli/src/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '../../../../../cli/src/daemon/types';
import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { installSessionOpsNetworkBoundary } from '../../../../../ui/sources/dev/testkit/harness/sessionOpsNetworkBoundary';
import { buildSessionCapabilitiesModel } from '../../../../../ui/sources/components/sessions/capabilities/sessionCapabilitiesModel';
import { t } from '../../../../../ui/sources/text';
import { installationKeyFingerprintsFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

function createTarget(id: string) {
    const emitWithAck = vi.fn();
    return { socket: { id, timeout: () => ({ emitWithAck }) }, emitWithAck };
}

describe('Restricted Session Connections', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'restricted-session-connections-',
            initAuth: false, initEncrypt: false, initFiles: false,
        });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it("opens Connections for the configured Agent in a Restricted guest's own Session", async () => {
        harness.resetEnv();
        const secret = randomBytes(32);
        const accountContentKey = nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey;
        const { id: accountId } = await db.account.create({ data: {
            ...createSignedAccountContentBinding(accountContentKey, nacl.sign.keyPair.fromSeed(secret)),
            encryptionMode: 'e2ee',
        } });
        const { id: ownerId } = await db.account.create({ data: { publicKey: `owner-${randomUUID()}`, encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: '{}' } });
        const boundary = await installSessionOpsNetworkBoundary();
        const { loadSyncSingletonForTests } = await import('../../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
        const bridge = await loadSyncSingletonForTests();
        const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
        const { createUiSessionCapabilityActionDeps } = await import('../../../../../ui/sources/sync/ops/actions/sessionCapabilityActionDeps');
        const { serverScopedRpcSocketPool } = await import('../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        const { resetServerReachabilitySupervisors } = await import('../../../../../ui/sources/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const installationId = randomUUID();
        const installationKeys = installationKeyPairFixture();
        const installationFingerprints = installationKeyFingerprintsFixture(installationKeys.publicKey);
        const homeId = await getOrCreateServerIdentityId();
        const homeUrl = 'https://connections-home.example.test';
        const contentRoot = deriveAccountContentRootV2(secret);
        const token = createAccountTokenForTests(accountId);
        try {
            await db.machine.update({ where: { id: machineId }, data: { accountId: ownerId, active: true, installationId,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
                metadata: encodePlainMachineStoredContent({ host: 'runner', platform: 'linux', happyCliVersion: '0.3.0',
                    homeDir: '/home/runner', happyHomeDir: '/home/runner/.happier', ...installationFingerprints }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: ownerId, machineId,
                principal: { kind: 'account', accountId }, level: 'view', accessClass: 'restricted' })))
                .toMatchObject({ kind: 'saved', readiness: 'ready' });

            const configuredAgent = { id: 'guest-tools', title: 'Guest tools Agent', updatedAt: 1 };
            const selection = buildConfiguredAcpAgentSelectionV1(configuredAgent.id);
            const directory = { kind: 'path', path: '/work/guest' } as const;
            const birth = buildScopedSessionBirthMetadata(machineId, { directory, configuredAgent });
            const installedAgentMetadata = buildConfiguredAcpBackendSessionMetadata({
                backendId: configuredAgent.id, title: configuredAgent.title,
            });
            const launch = (targetMachineId: string) => ({
                ...buildCommittedLaunchMetadata({ options: { machineId: targetMachineId, runtimeDescriptorV1: selection.runtimeDescriptorV1 },
                    directory: directory.path, host: 'runner' }),
                flavor: selection.flavor,
                ...installedAgentMetadata,
            });
            const ownMachine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
            const ownSession = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' } });
            const persist = async (id: string, dataKey: Uint8Array, ownerFields: unknown, runtimeFields: unknown,
                scopedInstallation?: { machineId: string } & typeof installationFingerprints) => {
                const owner = createSessionOwnerMetadataV1({ metadata: ownerFields });
                if (!owner.ok) throw new Error(`Invalid owner metadata: ${owner.unsupportedFields.join(', ')}`);
                const sealedOwner = sealSessionOwnerMetadataEnvelopeV1({
                    ownerMetadata: { ...owner.ownerMetadata, ...nameSessionInOwnerMetadataV1(id, dataKey), ...(scopedInstallation ? { scopedInstallation } : {}) },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'legacy', secret, contentRoot }, randomBytes,
                });
                const agentState = { controlledByUser: false };
                const shared = projectSessionSharedMetadataV1({ metadata: runtimeFields, agentState });
                await db.session.update({ where: { id }, data: { active: true, metadataLayoutVersion: 1,
                    metadata: encodeBase64(encrypt(dataKey, 'dataKey', shared)),
                    agentState: encodeBase64(encrypt(dataKey, 'dataKey', agentState)),
                    ownerMetadata: JSON.stringify(sealedOwner) } });
                await db.sessionDataKeyEnvelope.create({ data: { sessionId: id, recipientAccountId: accountId,
                    encryptedDataKey: sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', contentRoot, dataKey, randomBytes }) } });
            };
            // The Restricted runner carries the App's sealed private birth and only publishes shared runtime metadata.
            await persist(sessionId, randomBytes(32), birth, launch(machineId), { machineId, ...installationFingerprints });
            // The requester-owned runner also writes its private runtime descriptor and capability facts.
            const ownRuntime = applySessionOwnerRuntimeFacts({ ...createTestMetadata(), ...launch(ownMachine.id) }, {
                capabilitySelection: { vendorResume: 'unsupported', skillsLiveReload: 'unsupported' },
            });
            await persist(ownSession.id, randomBytes(32), ownRuntime, ownRuntime);

            const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid,
                startedBy: 'daemon', happySessionId: sessionId, scopedSessionRequester: {
                    homeServerIdentityId: homeId,
                    start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new',
                        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
                        accountId, custodianAccountId: ownerId, serverIdentityId: homeId, machineId, installationId,
                        requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
                        target: { kind: 'machine', machineId }, restrictedTarget: true } },
                    attribution: { serverId: homeId, accountId, machineId, installationId },
                    startValues: { mcp: { servers: [{ id: 'mcp-guest', name: 'guest-tool' }] } },
                } };
            const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
                encryptionMode: 'plain', logger: () => undefined,
                authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
                    machineId, resolveCustodianAccountId: async () => ownerId, resolveInstallationId: () => installationId,
                    resolveHomeServerIdentityId: async () => homeId,
                    async verifyMachineAdmission() { throw new Error('Expected authenticated Home admission'); },
                    readAgentIsolation: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1' }),
                }, source) });
            registerMachineMcpServersRpcHandlers({ rpcHandlerManager: manager, deps: { hostHomeServerIdentityId: homeId } });
            registerMachineSessionStartToolServersRpcHandler({
                rpcHandlerManager: manager,
                read: createSessionStartToolServersReader({ machineId, serverId: homeId,
                    findTrackedSession: id => id === sessionId ? tracked : null,
                    async withSessionAccountContext() { throw new Error('This start brought no sign-in'); } }),
            });
            const previewMethod = RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW;
            const readMethod = RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ;
            const preview = createTarget('machine-preview');
            const reader = createTarget('session-tool-servers');
            const compatibility = evaluateAccountStoredContentCompatibility({ status: 'valid',
                declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
            const daemonReplies: unknown[] = [];
            for (const { socket, emitWithAck } of [preview, reader]) {
                Object.assign(socket, { data: { clientType: 'machine-scoped', machineId,
                    verifiedMachineInstallationId: installationId, accountStoredContentCompatibility: compatibility } });
                emitWithAck.mockImplementation(async (_event, packet) => {
                    const reply = await manager.handleRequest(packet, undefined, 'authenticated_home_socket');
                    daemonReplies.push(reply);
                    return reply;
                });
            }
            const rooms = new Map([
                [`rpc:${ownerId}:${machineId}:${previewMethod}`, [preview.socket]],
                [`rpc:${ownerId}:${machineId}:${readMethod}`, [reader.socket]],
                [preview.socket.id, [preview.socket]],
                [reader.socket.id, [reader.socket]],
            ]);
            const io = createSocketRoomDiscoveryHarness(async room => rooms.get(room) ?? []);
            const caller = createAuthenticatedFakeSocket({ data: { accountStoredContentCompatibility: compatibility } });
            rpcHandler(accountId, caller as unknown as Socket, { io });
            const calls: unknown[] = [];
            boundary.setSocketConfigurator(({ socket }) => {
                const emit = socket.emitWithAck.getMockImplementation()!;
                socket.emitWithAck.mockImplementation(async (event, packet) => {
                    if (event !== SOCKET_RPC_EVENTS.CALL) return emit(event, packet);
                    calls.push(packet && typeof packet === 'object' && 'method' in packet ? packet.method : undefined);
                    let ack: unknown;
                    await getSocketHandler(caller, event)(packet, (value: unknown) => { ack = value; });
                    return ack;
                });
            });
            const home = await boundary.addHome(homeUrl, accountId, { serverIdentityId: homeId, encryptionMode: 'e2ee',
                credentials: { token, secret: secret.toString('base64url') } });
            await withAuthenticatedTestApp(app => {
                registerSessionListingRoutes(app);
                registerSessionReadBatchRoute(app);
                machinesRoutes(app);
            }, async app => {
                const snapshotStatuses: number[] = [];
                boundary.setHttpResponder(async (input, init) => {
                    const url = new URL(input instanceof Request ? input.url : String(input));
                    const isSession = url.pathname.startsWith('/v2/sessions/');
                    if (!isSession && !url.pathname.startsWith('/v1/machines/')) return null;
                    const request = new Request(input instanceof Request ? input : url, init as RequestInit | undefined);
                    const payload = request.body ? await request.text() : undefined;
                    const response = await app.inject({ method: request.method === 'POST' ? 'POST' : 'GET', url: url.pathname + url.search,
                        payload, headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': accountId } });
                    if (isSession) snapshotStatuses.push(response.statusCode);
                    return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
                });
                const account = await captureLazyActionAccountContext(home.id);
                try {
                    const deps = createUiSessionCapabilityActionDeps(account);
                    const context = { surface: 'ui' as const, serverId: home.id };
                    const port = deps.sessionCapabilities!;
                    const readSession = (id: string) => port.readSession({ sessionId: id }, context);
                    const own = await readSession(ownSession.id);
                    expect(own).toMatchObject({ metadata: { machineId: ownMachine.id, runtimeDescriptorV1: selection.runtimeDescriptorV1 },
                        agent: { vendorResume: 'unsupported', skillsLiveReload: 'unsupported' } });
                    expect(resolveAgentIdFromSessionMetadata(own?.metadata)).toBe(selection.agentId);
                    const session = await readSession(sessionId);
                    expect(session).toMatchObject({ metadata: { machineId, acpConfiguredBackendV1: { backendId: configuredAgent.id } },
                        sessionRunning: true, agent: { vendorResume: 'unsupported', skillsLiveReload: 'unsupported' } });
                    expect(resolveAgentIdFromSessionMetadata(session?.metadata)).toBeNull();
                    await expect(setSessionCapabilityV1({ port, context,
                        request: { sessionId, kind: 'mcp_server', id: 'mcp-guest', state: 'off' } }))
                        .resolves.toEqual({ ok: false, code: 'applies_to_new_sessions_only' });
                    snapshotStatuses.length = 0;
                    const result = await deps.sessionCapabilitiesGet!({ sessionId }, context);
                    expect(snapshotStatuses[0]).toBe(200);
                    expect(result, JSON.stringify({ result, calls })).toMatchObject({ ok: true,
                        mcp: { items: [{ id: 'mcp-guest', name: 'guest-tool' }],
                            notice: { items: [{ itemId: 'mcp-guest', code: 'session_on_others_machine' }] } },
                        applyTiming: { mcp: { t: 'new_sessions_only' }, skills: { t: 'new_sessions_only' } } });
                    expect(calls).toEqual([`${machineId}:${previewMethod}`, `${machineId}:${readMethod}`]);
                    expect(preview.emitWithAck).toHaveBeenCalledOnce();
                    expect(JSON.stringify(daemonReplies[0])).toContain('agent_isolation_unavailable');
                    expect(reader.emitWithAck).toHaveBeenCalledOnce();
                    const view = SessionCapabilitiesGetOutputV1Schema.parse(result);
                    if (!view.ok) throw new Error('Expected the guest Session tool servers');
                    const model = buildSessionCapabilitiesModel({ view, state: 'ready', readOnly: false, rules: () => null,
                        names: { machineName: () => 'T', projectName: () => '', agentName: () => '', agentNames: () => [], folderLabel: () => '' },
                        skillStatus: () => [],
                        mcpStatus: id => {
                            const notice = view.mcp.notice?.items.find(item => item.itemId === id);
                            const reason = notice ? readCapabilityNoticeReason(notice) : null;
                            return reason ? [{ kind: 'error', machineName: 'T', detail: describeCapabilityNoticeReason(reason) }] : [];
                        },
                    });
                    expect(model.groups.find(group => group.kind === 'mcp')?.rows).toMatchObject([{ title: 'guest-tool',
                        line2: { kind: 'status', status: { kind: 'error', detail: t('errors.sessionOnOthersMachineUnavailable') } } }]);
                } finally {
                    account.dispose();
                }
            });
        } finally {
            await serverScopedRpcSocketPool.stopAll();
            await resetServerReachabilitySupervisors();
            await boundary.dispose();
            bridge.dispose();
        }
    }, 120_000);
});
