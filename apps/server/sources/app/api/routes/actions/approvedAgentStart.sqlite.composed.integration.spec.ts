import { installationXWingPublicKeyFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import nacl from 'tweetnacl';
import { expect, it, beforeEach, vi } from 'vitest';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, SessionAgentSpawnPolicyV1Schema,
    signMachineInstallationProof } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionActionRpcOriginV1Schema, SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import { startSocket } from '@/app/api/socket';
import { currentAccountStoredContentCompatibilitySocketAuth } from '@/app/api/testkit/accountStoredContentCompatibility';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { accountRoutes } from '../account/accountRoutes';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { automationRoutes } from '../automations/automationRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { machinesRoutes } from '../machines/machinesRoutes';
import { sessionRoutes } from '../session/sessionRoutes';
import { fetchAccountProfile } from '../../../../../../cli/src/api/accountProfile';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorization, verifyExternalActionExecutionAuthorizationCurrent } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '../../../../../../cli/src/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '../../../../../../cli/src/api/rpc/RpcHandlerManager';
import type { RpcHandlerRegistrar } from '../../../../../../cli/src/api/rpc/types';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '../../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { admitRequesterAccountActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { getResolvedContributionRegistryForPlugin } from '../../../../../../cli/src/plugins/projection/registry/builtIn/snapshot';
import { buildPluginProjectionV2 } from '../../../../../../cli/src/plugins/projection/registry/projection/v2';
import { createCliApprovalsArtifactStore } from '../../../../../../cli/src/session/actions/approvals/artifactStore';
import { createCliActionDeps } from '../../../../../../cli/src/session/actions/createCliActionDeps';
import { registerSessionCreationTargetPreparationRpc } from '../../../../../../cli/src/session/creation/registerSessionCreationTargetPreparationRpc';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { callExactMachineRpc } from '../../../../../../cli/src/session/transport/rpc/machineRpc';
import { bootstrapAccountSettingsContext } from '../../../../../../cli/src/settings/accountSettings/bootstrapAccountSettingsContext';
import { createTestMetadata } from '../../../../../../cli/src/testkit/backends/sessionMetadata';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
const preflight = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
const describe = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;

/** An Agent asks through its own request for a new Session, and its person approves it. Starting the Agent program is the boundary. */
it.each(['their own computer', "another person's computer"] as const)('starts the Session an Agent asked for once its person approves it, on %s', async place => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-approved-agent-start-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SESSION_SPAWN_FETCH_TIMEOUT_MS: '500' } });
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableErrorHandlers(app);
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'happier-approved-agent-start-')));
    let computer: ReturnType<typeof connectSocket> | undefined;
    try {
        const createAccount = () => db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const person = await createAccount();
        const owner = place === 'their own computer' ? person : await createAccount();
        const keys = nacl.sign.keyPair();
        const installationId = randomUUID();
        const machineMetadata = { host: 'agent-host', platform: 'linux', happyCliVersion: 'test', homeDir: directory, happyHomeDir: join(directory, '.happier') };
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent(machineMetadata),
            metadataVersion: 1, daemonStateVersion: 0, installationId, installationPublicKey: keys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), } });
        if (owner !== person) {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                principal: { kind: 'account', accountId: person.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        }
        const metadata = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
            credentials: { token: '', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
            metadata: createTestMetadata({ machineId: machine.id, path: directory }) });
        const asker = await db.session.create({ data: { accountId: person.id, tag: randomUUID(), encryptionMode: 'plain', active: true, lastActiveAt: new Date(),
            metadataLayoutVersion: metadata.metadataLayoutVersion, metadata: metadata.sharedMetadata.ciphertext,
            ownerMetadata: JSON.stringify(metadata.ownerMetadata), agentState: metadata.agentState } });
        await db.accessKey.create({ data: { accountId: person.id, machineId: machine.id, sessionId: asker.id, data: 'source' } });
        const installed = await db.accountSignIn.create({ data: { accountId: owner.id, kind: 'terminal', method: 'approval' } });
        await db.machine.update({ where: { id: machine.id }, data: { signInId: installed.id } });
        const daemonToken = await auth.createToken(owner.id, undefined,
            { signIn: { existing: installed.id }, kind: 'terminal', authority: 'account_automation' });
        const token = owner === person ? daemonToken : await auth.createToken(person.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' });
        const homeId = await getOrCreateServerIdentityId();
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
        accountRoutes(app);
        artifactsRoutes(app);
        automationRoutes(app);
        sessionRoutes(app);
        featuresRoutes(app);
        machinesRoutes(app);
        startSocket(app);
        // The asking Agent's process is a boundary: Home sees where its Session runs.
        app.resolveCurrentSessionMachine = async ({ sessionId }) => sessionId === asker.id ? machine.id : null;
        const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

        const received: Array<Readonly<{ method: string; actor?: string; authority?: string }>> = [];
        const rpc = new RpcHandlerManager({ scopePrefix: machine.id, localMachineId: machine.id, encryptionMode: 'plain', logger: () => {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: machine.id,
                resolveHomeServerIdentityId: async () => homeId, resolveInstallationId: () => installationId,
                resolveCustodianAccountId: async () => owner.id,
                verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: keys.secretKey, daemonToken, serverHttpBaseUrl }) }, source) });
        const rpcHandlerManager: RpcHandlerRegistrar = { registerHandler: (method, handler) => {
            rpc.registerHandler(method, async (request: Parameters<typeof handler>[0], context) => {
                received.push({ method, actor: context?.machineAdmission?.actorAccountId, authority: context?.callerAuthority });
                return await handler(request, context);
            });
        } };
        registerSessionCreationTargetPreparationRpc({ rpcHandlerManager });
        rpcHandlerManager.registerHandler(describe, async () => ({ protocolVersion: 1,
            projection: buildPluginProjectionV2({ registry: getResolvedContributionRegistryForPlugin('happier.agent.claude'), generation: 1 }) }));
        // Which programs are installed is a boundary: the start itself finds out.
        rpcHandlerManager.registerHandler(RPC_METHODS.CAPABILITIES_DETECT, async () => ({ protocolVersion: 1,
            results: { 'cli.claude': { ok: false, error: { code: 'unknown-capability' } } } }));
        const socket = computer = connectSocket(serverHttpBaseUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
            auth: { token: daemonToken, clientType: 'machine-scoped', machineId: machine.id, installationId,
                installationPublicKey: encodeBase64(keys.publicKey, 'base64url'),
                installationProof: signMachineInstallationProof({ payload: { version: 1, machineId: machine.id, installationId, accountId: owner.id },
                    privateKey: keys.secretKey }), ...currentAccountStoredContentCompatibilitySocketAuth } });
        socket.on(SOCKET_RPC_EVENTS.REQUEST, (request, acknowledge) => { void rpc.handleRequest(request, undefined, 'authenticated_home_socket').then(acknowledge); });
        socket.on('connect', () => rpc.onSocketConnect(socket));
        await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); socket.connect(); });
        expect(await rpc.waitForRegisteredHandlers([preflight], { timeoutMs: 10_000 })).toEqual({ status: 'ready' });

        // A connecting computer tells Home again what it can do.
        await db.machine.update({ where: { id: machine.id }, data: { operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                requesterExecutionIsolation: { protocolVersions: [1] } } } });

        await runWithServerHttpBaseUrl({ serverId: homeId, serverApiUrl: serverHttpBaseUrl }, async () => {
            const credentials = { token, encryption: null };
            const serverId = homeId;
            const target = { kind: 'machine' as const, machineId: machine.id };
            const actionArgs = { executionTarget: { serverId, machineId: machine.id }, directory: { kind: 'path', path: directory },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                connectedServices: { v: 2, bindingsByServiceId: {} } };
            const input = { actionId, actionArgs, summary: 'Start a helper', createdBy: { surface: 'session_agent', sessionId: asker.id } };
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: randomUUID(), sourceTurnId: 'asking-turn',
                callerPermissionMode: 'default', caller: { kind: 'session', sessionId: asker.id, starterDepth: 0, turnDepth: 0 } });
            const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId: 'approval.request.create', input,
                requestId: origin.requestId, target, machineId: machine.id, sourceMachineId: machine.id, accountId: person.id,
                accountEncryptionMode: 'plain', tokenEpochHint: person.tokenEpoch, token, serverId, serverIdentityId: homeId,
                serverHttpBaseUrl, installationId, privateKey: keys.secretKey, sessionActionOrigin: origin, isCurrent: async () => true });
            if (!authorization) throw new Error("Expected the Agent's signed request");
            expect(authorization.binding).toMatchObject({ actionId: 'approval.request.create', accountId: person.id, custodianAccountId: owner.id });
            const reasons: string[] = [];
            const current = createDaemonApprovalExecutionOriginCurrentness({ accountId: person.id, machineId: machine.id, serverId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: homeId }),
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: serverHttpBaseUrl }),
                isAccountCurrent: async () => (await fetchAccountProfile({ token })).id === person.id,
                listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
                isSessionCallerCurrent: async ({ caller }) => caller.sessionId === asker.id,
                resolveCurrentPermissionMode: async () => 'default',
                resolveCurrentSessionAgentSpawnPolicyV1: async () => SessionAgentSpawnPolicyV1Schema.parse({}),
                verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
                    privateKey: keys.secretKey, installationId, serverHttpBaseUrl }) });
            const artifacts = createCliApprovalsArtifactStore({ credentials, serverId });
            await bootstrapAccountSettingsContext({ credentials, mode: 'blocking' });
            const started: string[] = [];
            const deps = createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null, serverId,
                serverIdentityId: homeId, serverHttpBaseUrl, runtimeActionMachineId: machine.id,
                externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: installationId,
                sessionSpawnDirectTargetTransport: { machineId: machine.id, readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: machineMetadata, metadataVersion: 1 }),
                    prepare: async () => { throw new Error('The folder check already prepared this target'); },
                    spawnedSession: { spawn: async request => { started.push(request.directory); return { type: 'success', sessionId: 'started-session',
                            sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }; },
                        resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } } });
            const probes: Record<string, unknown> = {};
            const executor = createActionExecutor({ ...deps, ...artifacts,
                isApprovalExecutionOriginCurrent: args => current({ ...args, reportStale: (reason, cause) => {
                    reasons.push(reason); args.reportStale?.(reason, cause); } }),
                prepareApprovalExecutionAuthorization: async ({ authorization: retained }) => {
                    const requester = await admitRequesterAccountActionContext({ authorization: retained, credentials,
                        serverId, serverIdentityId: homeId, serverHttpBaseUrl, isCurrent: async () => true });
                    return requester ? { authorization: requester.authorization, dispose: requester.dispose } : null;
                },
                sessionSpawnNew: async args => {
                    const context = args.context;
                    if (!context) throw new Error('Expected the approved context');
                    const result = await deps.sessionSpawnNew(args);
                    const send = async (changed: ActionExecutorContext, effectActionId: string = actionId) => {
                        const before = received.length;
                        // This computer's own sign-in never carries the requester's work.
                        const answer = await callExactMachineRpc({ credentials: { token: daemonToken, encryption: null }, serverUrl: serverHttpBaseUrl,
                            machineId: machine.id, method: preflight, request: { directory: { kind: 'path', path: directory }, prepareAgentIsolationMember: true },
                            externalAction: { context: changed, effectActionId, installationId, privateKey: keys.secretKey } })
                            .then(() => 'answered', () => 'refused');
                        return { answer, calls: received.splice(before) };
                    };
                    probes.approved = await send(context);
                    probes.notApproved = await send({ ...context, presentUserApproval: undefined });
                    probes.withoutReplay = await send({ ...context, approvedActionReplay: undefined });
                    probes.anotherAction = await send(context, 'daemon.filesystem.write_file');
                    return result;
                } });
            const asked = await executor.execute('approval.request.create', input, { surface: 'agent', authority: 'account_automation',
                serverId, serverIdentityId: homeId, runtimeAccountId: person.id, defaultSessionId: asker.id,
                defaultSessionMachineId: machine.id, actionCaller: origin.caller, actionRequestId: origin.requestId,
                callerPermissionMode: origin.callerPermissionMode, externalActionTarget: target,
                sessionInputSource: { sourceSessionId: asker.id, sourceTurnId: origin.sourceTurnId, via: 'action' },
                externalActionExecutionAuthorization: authorization,
                signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ ...args,
                    authorizationToken: args.authorization.token, privateKey: keys.secretKey }) });
            expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true });
            const artifactId = (await artifacts.approvalsList({ serverId })).items[0]?.artifactId;
            if (!artifactId) throw new Error("Expected the Agent's stored request");
            expect(started).toEqual([]);

            const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'ui',
                authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId: homeId, runtimeAccountId: person.id });
            const stored = ApprovalRequestV2Schema.parse(await artifacts.approvalsGet({ artifactId, serverId }));
            const seen = JSON.stringify({ decided, execution: stored.execution, reasons, received });
            const asRequester = (method: string) => ({ method, actor: person.id, authority: 'account_automation' });
            // The folder check, then the steps that see whether the Agent is ready there.
            expect(received, seen).toEqual([preflight, describe, RPC_METHODS.CAPABILITIES_DETECT].map(asRequester));
            expect(started, seen).toEqual([directory]);
            expect(stored, seen).toMatchObject({ status: 'executed', execution: { ok: true } });
            // It carries this approved Action and nothing else, always as the requester's Agent.
            const refused = { answer: 'refused', calls: [] };
            expect(probes).toEqual({ approved: { answer: 'answered', calls: [asRequester(preflight)] }, notApproved: refused, withoutReplay: refused, anotherAction: refused });
        });
    } finally {
        computer?.close();
        if (app.machineDaemonPresence instanceof Server) await app.machineDaemonPresence.close();
        await app.close();
        await harness.close();
        await rm(directory, { recursive: true, force: true });
    }
}, 300_000);
