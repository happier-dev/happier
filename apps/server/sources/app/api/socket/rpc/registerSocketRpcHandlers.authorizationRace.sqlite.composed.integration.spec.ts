import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Socket } from "socket.io";

import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from "@happier-dev/protocol/rpc";
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, MACHINE_PLAIN_DATA_KEY_MARKER,
    buildAccountStoredContentCompatibilitySocketAuthV1, decodeBase64, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import tweetnacl from 'tweetnacl';
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/socketRpc';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';

import { db } from "@/storage/db";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { auth } from '@/app/auth/auth';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';

import { createAuthenticatedFakeSocket, createFakeSocket, createSocketRoomDiscoveryHarness, triggerSocketHandler } from "../../testkit/socketHarness";
import { registerSocketRpcHandlers } from "./registerSocketRpcHandlers";
import { dispatchMachineAccessLossCustody } from '@/app/machines/machineAccessCustody';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { inTx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { forwardRpcCall } from './forwardRpcCall';
import { createServerRpcForwarder } from '../serverRpcForwarder';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { ACTION_OPERATION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/operations/v1';
import { resolveMachineAdmission } from '@/app/machines/machineAccess';
import { createActionOperationStore } from '../../../../../../cli/src/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '../../../../../../cli/src/daemon/actionOperations/actionOperationRunner';
import { createActionOperationRpcHandlers } from '../../../../../../cli/src/daemon/actionOperations/actionOperationRpcHandlers';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createTestGitRpcManager } from '../../../../../../cli/src/scm/rpc/__tests__/testRpcHarness';
import { ScmBranchListResponseSchema } from '@happier-dev/protocol/scm';
import { callSocketRpc } from '../../../../../../../packages/sync-client/src/rpc/callSocketRpc';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { isMachineRequestReachabilityFailureV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { createCliSessionHandoffActionDeps } from '../../../../../../cli/src/session/handoff/cliActionDeps';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readMachineRecipientCensusInTx, commitMachineRecipientKeyEnvelopesInTx } from '@/app/machines/machineAccess';
import { encodeBase64, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { encryptWithDataKey, decryptWithDataKey } from '../../../../../../cli/src/api/encryption';
import { authorizeMachineRpcRequest } from '../../../../../../cli/src/api/machine/machineRpcAuthorization';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ProjectWorkerActionInputSchemasV1, ProjectWorkerStatusResultV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { AGENT_SIGN_IN_STATUS_RPC_METHOD } from '@happier-dev/protocol/daemon/agentSignIn';
import { RpcHandlerManager } from '../../../../../../cli/src/api/rpc/RpcHandlerManager';
import { registerExecutionRunRpcHandlers } from '../../../../../../cli/src/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { retainExecutionRunState } from '../../../../../../cli/src/daemon/executionRunRegistry';
import { reloadConfiguration } from '../../../../../../cli/src/configuration';
import type { ExecutionRunState } from '../../../../../../cli/src/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ExecutionRunHostBridge } from '../../../../../../cli/src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';

// These fake transport peers advertise the same declaration as current clients;
// Plain Machine routing must retain its real compatibility admission underneath.
const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
    buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
).evaluation;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

describe("Session RPC final access admission on SQLite", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-dev-session-rpc-access-race-",
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);
    beforeEach(() => harness.resetEnv());
    afterAll(async () => { if (harness) await harness.close(); });

    it.each([
        SESSION_RPC_METHODS.EXECUTION_RUN_GET, SESSION_RPC_METHODS.EXECUTION_RUN_LIST,
        SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, SESSION_RPC_METHODS.EXECUTION_RUN_SEND,
        SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
    ])('admits requester-owned detached %s through real Account admission without exposing foreign Runs', async rpcMethod => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const third = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'run-worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: guest.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const directory = await mkdtemp(join(tmpdir(), 'happier-run-route-'));
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        reloadConfiguration();
        const rpc = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain' });
        let manager: ExecutionRunHostBridge | undefined;
        const registration = registerExecutionRunRpcHandlers(rpc, { sessionId: null, serverId: 'home',
            cwd: directory, runtimeAccountId: owner.id, parentProvider: 'daemon.executionRuns', sendAcp: async () => {},
            onManagerCreated: created => { manager = created; } });
        try {
            for (const account of [owner, guest, third]) {
                const run: ExecutionRunState = { runId: account.id, callId: randomUUID(), sidechainId: randomUUID(), sessionId: null,
                    depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
                    instructions: 'Private child result', permissionMode: 'read_only', retentionPolicy: 'resumable',
                    runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                    requesterWorkAttributionV1: { serverId: 'home', accountId: account.id, machineId: machine.id,
                        installationId: machine.installationId! } };
                await retainExecutionRunState(run);
            }
            if (rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
                await manager!.recoverRetainedRuns();
                for (const account of [owner, guest]) {
                    const run = manager!.get(account.id)!;
                    run.status = 'running';
                    await retainExecutionRunState(run);
                }
            }
            // Only Socket.IO is substituted. Real token issuance, SQLite grants,
            // Home admission, daemon registration and retained store remain composed.
            const target = { id: 'run-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
                machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
                timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) =>
                    rpc.invokeLocal(rpcMethod, request.params, { rpcContext: { signal: new AbortController().signal,
                        callerAuthority: request.callerAuthority, machineAdmission: request.machineAdmission } }) }) };
            const method = `${machine.id}:${rpcMethod}`;
            const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : []);
            const call = async (accountId: string, runId: string) => {
                const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
                const caller = Object.assign(createAuthenticatedFakeSocket({ id: `run-${randomUUID()}`, data: {
                    clientType: 'user-scoped', accountStoredContentCompatibility,
                } }), { handshake: { auth: { token } } });
                registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket, io });
                const callback = vi.fn();
                await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: {
                    sessionId: null,
                    ...(rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_LIST ? {} : { runId }),
                    ...(rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_SEND ? { message: 'Continue', localInputId: randomUUID() } : {}),
                } }, callback);
                expect(callback).toHaveBeenCalledOnce();
                return callback.mock.calls[0]![0];
            };
            const own = await call(guest.id, guest.id);
            expect(own).toMatchObject({ ok: true });
            if (rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) {
                expect(own.result.runs).toMatchObject([{ runId: guest.id }]);
                expect(own.result.runs).toHaveLength(1);
                expect((await call(owner.id, owner.id)).result.runs).toMatchObject([{ runId: owner.id }]);
            } else {
                // A completed Run rejects new input through its normal lifecycle,
                // proving own Send reached the owner without inventing an Agent runtime.
                expect(own.result, JSON.stringify(own.result)).toMatchObject(rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_SEND
                    ? { ok: false, errorCode: 'execution_run_not_allowed' }
                    : rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_STOP ? { ok: true }
                    : rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT ? { ok: true, status: 'succeeded', result: { run: { runId: guest.id } } }
                    : { run: { runId: guest.id } });
                const missing = await call(guest.id, 'missing-run');
                expect(missing).toMatchObject({ ok: true, result: { ok: false, errorCode: 'execution_run_not_found' } });
                expect(await call(guest.id, owner.id)).toEqual(missing);
                expect(await call(guest.id, third.id)).toEqual(missing);
                expect(await call(owner.id, guest.id)).toEqual(missing);
                expect((await call(owner.id, owner.id)).result).not.toMatchObject({ errorCode: 'execution_run_not_found' });
            }
        } finally {
            await registration.dispose();
            await manager?.dispose();
            vi.unstubAllEnvs();
            reloadConfiguration();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE,
        RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1,
        // L12 READY218: a SOURCE daemon's raw target bootstrap on another person's Machine.
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
        ...Object.values(SESSION_RPC_METHODS).filter(method =>
            resolveSocketRpcSessionAuthorization(method)?.machineScope === true
            && resolveMachineRpcRoutePolicy(method).sharedMachineAccess === 'custodian_only',
        ),
    ])('refuses a Use caller on custodian-only %s through real Home admission', async rpcMethod => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'private-worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: guest.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const token = await createAccountTokenForTests(guest.id, { kind: 'account', authority: 'present_user' });
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: 'refused-run-client', data: {
            clientType: 'user-scoped', accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        registerSocketRpcHandlers({ userId: guest.id, socket: caller as unknown as Socket,
            io: createSocketRoomDiscoveryHarness(async () => []) });
        const callback = vi.fn();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method: `${machine.id}:${rpcMethod}`, params: {},
        }, callback);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
        // Keep the ordinary admission's detailed cause contract. Server-origin
        // Run methods may instead be refused before ordinary Machine admission.
        if (rpcMethod === RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE
            || rpcMethod === RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1
            || rpcMethod === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE) {
            // Refused before forwarding: the caller can settle it as a pre-effect typed refusal.
            expect(callback).toHaveBeenCalledWith(expect.objectContaining({ effectAttempted: false,
                failureCause: expect.objectContaining({ phase: 'rpc.admission.machine', errorCode: 'custodian_only' }),
            }));
        }
    });

    // RU2 FRESH-COPY-REMOVE-OFFLINE (cut 45): removing a Fresh copy reads its other Machine's
    // dependencies. With that Machine's daemon stopped, a caller Home would admit gets an
    // availability verdict; a caller Home refuses gets the same refusal whether it runs or not.
    it.each(['stopped', 'running-flag-without-socket'] as const)('answers a dependency read on a Machine with no live daemon by grant first (%s)', async state => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: state !== 'stopped',
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'fresh-copy-target', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        // Shared with Manage, as READY221's B2: Manage is not custody of a custodian_only method.
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: manager.id,
            accessLevel: 'admin', createdByAccountId: owner.id } });
        const call = async (accountId: string) => {
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const caller = Object.assign(createAuthenticatedFakeSocket({ id: `dependency-reader-${accountId}`, data: {
                clientType: 'user-scoped', accountStoredContentCompatibility,
            } }), { handshake: { auth: { token } } });
            // No daemon socket exists for this Machine anywhere in the room census.
            registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket,
                io: createSocketRoomDiscoveryHarness(async () => []) });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method: `${machine.id}:${RPC_METHODS.DAEMON_PROJECT_WORKER_DEPENDENCIES}`,
                params: { serverId: 'home', machineId: machine.id, workspaceRefId: 'fresh-copy', relationshipId: 'fresh-copy-link' },
            }, callback);
            const answer = callback.mock.calls[0]?.[0];
            // The requester daemon decodes Home's answer with the real sync-client codec.
            const error = await socketRpcCodec.decodeResult({ mode: 'plain' }, answer, 'dependency-read').then(() => null, failure => failure);
            return { answer, error, unreachable: isMachineRequestReachabilityFailureV1(error) };
        };

        const custodian = await call(owner.id);
        expect(custodian.answer, JSON.stringify(custodian.answer)).toMatchObject(state === 'stopped'
            ? { ok: false, errorCode: 'target_unavailable', effectAttempted: false,
                failureCause: { phase: 'rpc.admission.machine', errorCode: 'machine_unavailable', httpStatus: null } }
            : { ok: false, errorCode: 'target_unavailable' });
        expect(custodian.unreachable).toBe(true);

        const shared = await call(manager.id);
        expect(shared.answer, JSON.stringify(shared.answer)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
            effectAttempted: false, failureCause: { phase: 'rpc.admission.machine', errorCode: 'custodian_only', httpStatus: 403 } });
        expect(shared.unreachable).toBe(false);
    });

    it.each(['plain', 'e2ee'] as const)('admits an admin worker-copy destination through the native Action preflight and preserves next-request refusals (%s)', async mode => {
        const ownerKeys = tweetnacl.box.keyPair();
        const actorKeys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(ownerKeys.publicKey) : {}) } });
        const actor = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(actorKeys.publicKey) : {}) } });
        // Another person's Machine key is sealed to their current post-quantum recipient, never the classical one.
        if (mode === 'e2ee') await createRotatedE2eeAccount({ existingAccountId: actor.id });
        const dataKey = tweetnacl.randomBytes(32);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), metadata: mode === 'plain' ? encodePlainMachineStoredContent({ host: 'worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }) : 'encrypted-metadata',
            dataEncryptionKey: mode === 'plain' ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')
                : sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }) } });
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: actor.id,
            accessLevel: 'admin', createdByAccountId: owner.id } });
        if (mode === 'e2ee') {
            const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: owner.id, machineId: machine.id }));
            if ('kind' in census) throw new Error(census.code);
            const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [actor.id]))).get(actor.id);
            if (!current) throw new Error('Expected the signed current recipient');
            const envelope = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey,
                recipient: { kind: 'other', recipient: current.recipient }, randomBytes: tweetnacl.randomBytes });
            expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
                expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!, expectedMetadataVersion: census.content.metadataVersion,
                expectedDaemonStateVersion: census.content.daemonStateVersion, recipientKeyEnvelopes: [envelope] }))).toMatchObject({ appliedRecipientAccountIds: [actor.id] });
        }
        const content: SocketRpcContent = mode === 'plain' ? { mode } : { mode, cipher: {
            encryptRaw: async value => encodeBase64(encryptWithDataKey(value, dataKey)),
            decryptRaw: async value => decryptWithDataKey(decodeBase64(value, 'base64'), dataKey),
        } };
        const token = await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' });
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: 'worker-copy-client', data: {
            clientType: 'user-scoped', accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`;
        const received: SocketRpcRequestPayload[] = [];
        // Substitute the remote daemon's network response, keeping the real
        // Action, native preflight adapter, bearer issuer and Home/SQLite admission.
        const target = { id: 'worker-copy-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => {
                received.push(request);
                const decoded = await socketRpcCodec.decodeRequestParams(content, request.params, method);
                const authorized = await authorizeMachineRpcRequest({ ...request, params: decoded.params }, {
                    machineId: machine.id, resolveInstallationId: () => machine.installationId,
                    resolveCustodianAccountId: async () => owner.id, resolveHomeServerIdentityId: async () => 'worker-home',
                    verifyMachineAdmission: async () => { throw new Error('Authenticated Home admission must be consumed once'); },
                }, 'authenticated_home_socket');
                if (!authorized.ok) return socketRpcCodec.encodeResponse(content, authorized, decoded.callId);
                return socketRpcCodec.encodeResponse(content, { type: 'approval_required', approval: { v: 1, serverId: 'worker-home', machineId: machine.id,
                    canonicalRoot: '/worker/clean-copy', rootFingerprint: 'a'.repeat(64), operationId: 'worker-copy',
                    consequences: ['replace_nonempty_workspace_target', 'delete_target_only_files_during_exact_mirror'] } }, decoded.callId);
            } }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : []);
        registerSocketRpcHandlers({ userId: actor.id, socket: caller as unknown as Socket, io });
        const responses: unknown[] = [];
        const handoffDeps = createCliSessionHandoffActionDeps({ token, credentials: { token, encryption: null } }, {
            callMachineAction: async input => callSocketRpc({ socket: {
                emitWithAck: async (event, payload) => {
                    const callback = vi.fn();
                    await triggerSocketHandler(caller, event, payload, callback);
                    responses.push(callback.mock.calls[0]?.[0]);
                    return callback.mock.calls[0]?.[0];
                }, emit: () => {},
            }, target: { kind: 'machine', id: input.machineId }, method: input.method,
                content, params: input.request }),
            notSupported: () => { throw new Error('Unexpected Session transport'); },
            resolveTransportForSession: async () => { throw new Error('Worker copy has no Session'); },
        });
        const approvals: unknown[] = [];
        const executor = createActionExecutor({ ...handoffDeps,
            // Artifact persistence is a boundary; no relationship may run before consent.
            approvalsCreate: async input => { approvals.push(input); return { artifactId: 'worker-approval' }; },
        });
        const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const input = { v: 1, sourceWorkspaceRefId: 'actor-source-workspace', targetMachineId: machine.id,
            targetPath: '/worker/clean-copy', mode: 'mirror_exactly', destinationIntent: 'materialize_from_source_workspace',
            purpose: 'worker_clean_copy', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } };
        const execute = () => executor.execute('workspace.sync.relationship.create', input, {
            surface: 'mcp', authority: 'present_user', serverId: 'worker-home', actionRequestId: 'worker-copy',
        });
        const outcome = await execute();
        expect(outcome, JSON.stringify({ outcome, response: responses[0] })).toMatchObject({ ok: true,
            result: { kind: 'approval_request_created', artifactId: 'worker-approval' } });
        expect(approvals).toMatchObject([{ request: { actionId: 'workspace.sync.relationship.create', actionArgs: input } }]);
        expect(received).toHaveLength(1);
        expect(received[0]?.machineAdmission).toMatchObject({ actorAccountId: actor.id, custodianAccountId: owner.id,
            machineId: machine.id, installationId: machine.installationId, role: 'manage' });
        // The grant never authorizes a stale installation or a new request after downgrade.
        target.data.verifiedMachineInstallationId = randomUUID();
        expect(await execute()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        target.data.verifiedMachineInstallationId = machine.installationId;
        await db.machineGrant.update({ where: { principalKind: 'account', machineId_accountId: { machineId: machine.id, accountId: actor.id } }, data: { accessLevel: 'view' } });
        expect(await execute()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        await db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: machine.id, accountId: actor.id } } });
        expect(await execute()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(received).toHaveLength(1);
        expect(approvals).toHaveLength(1);
    });

    it('admits shared Machine sign-in status with the granted role and refuses an unrelated Account', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), metadata: encodePlainMachineStoredContent({ host: 'sign-in-worker',
                platform: 'linux', happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.machineGrant.createMany({ data: [
            { principalKind: 'account' as const, machineId: machine.id, accountId: guest.id, accessLevel: 'view', createdByAccountId: owner.id },
            { principalKind: 'account' as const, machineId: machine.id, accountId: manager.id, accessLevel: 'admin', createdByAccountId: owner.id },
        ] });
        const method = `${machine.id}:${AGENT_SIGN_IN_STATUS_RPC_METHOD}`;
        // Only Socket.IO is substituted: token issuance, grant reads, admission
        // and relay use their production owners. The daemon consumes this stamp.
        const received: SocketRpcRequestPayload[] = [];
        const target = { id: 'sign-in-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => {
                received.push(request);
                return { status: 'signedIn' };
            } }) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : []);
        for (const [account, role] of [[guest, 'use'], [manager, 'manage'], [owner, 'manage'], [stranger, null]] as const) {
            const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
            const caller = Object.assign(createAuthenticatedFakeSocket({ id: `sign-in-${account.id}`, data: {
                clientType: 'user-scoped', accountStoredContentCompatibility,
            } }), { handshake: { auth: { token } } });
            registerSocketRpcHandlers({ userId: account.id, socket: caller as unknown as Socket, io });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: { agentId: 'cursor' } }, callback);
            if (role) {
                expect(callback).toHaveBeenCalledWith({ ok: true, result: { status: 'signedIn' } });
                expect(received.at(-1)?.machineAdmission).toMatchObject({ actorAccountId: account.id,
                    custodianAccountId: owner.id, role, machineId: machine.id, installationId: machine.installationId });
            } else {
                expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            }
        }
        expect(received).toHaveLength(3);
    });

    it.each(['plain', 'e2ee'] as const)('reserves Run follow-frontier for Home reads and refuses direct custodian calls (%s)', async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encryptionMode === 'plain' ? encodePlainMachineStoredContent({ host: 'follow-worker', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/worker', happyHomeDir: '/worker/.happier' }) : '{}',
            ...(encryptionMode === 'plain' ? { dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } : {}) } });
        const method = `${machine.id}:${SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER}`;
        const repositoryMethod = `${machine.id}:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`;
        const request = { machineId: machine.id, runId: randomUUID() };
        const frontier = { machineId: machine.id, sessionId: null, runId: request.runId, status: 'running', terminalEventId: null };
        // Only the Socket.IO peer is substituted. Home routing, credential
        // verification and Machine admission use their real production owners.
        const effect = vi.fn(async () => frontier);
        const target = { id: 'follow-frontier-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: effect }) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === target.id || room === `rpc:${owner.id}:${method}` || room === `rpc:${owner.id}:${repositoryMethod}` ? [target] : []);
        const join = vi.fn(async () => undefined);
        const daemon = Object.assign(createAuthenticatedFakeSocket({ id: target.id, data: target.data }), {
            join, leave: vi.fn(async () => undefined),
        });
        registerSocketRpcHandlers({ userId: owner.id, socket: daemon as unknown as Socket, io });
        await triggerSocketHandler(daemon, SOCKET_RPC_EVENTS.REGISTER, { method });
        expect(join).toHaveBeenCalledWith(`rpc:${owner.id}:${method}`);
        const forward = createServerRpcForwarder({ io });
        expect(await forward({ userId: owner.id, method, params: request })).toEqual({ ok: true, result: frontier });
        expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({ method, params: request,
            authorization: { kind: 'machine.read.serverOrigin', accountId: owner.id, machineId: machine.id } }));
        const repositoryRequest = { machineId: machine.id, managedId: 'requester-resource', requesterAccountId: owner.id,
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/example' } };
        expect(await forward({ userId: owner.id, method: repositoryMethod, params: repositoryRequest }))
            .toEqual({ ok: true, result: frontier });
        expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            method: repositoryMethod, params: repositoryRequest,
            authorization: { kind: 'machine.read.serverOrigin', accountId: owner.id, machineId: machine.id },
        }));
        effect.mockClear();
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: 'custodian-client', data: {
            clientType: 'user-scoped', accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        registerSocketRpcHandlers({ userId: owner.id, socket: caller as unknown as Socket, io });
        for (const directMethod of [method, SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER,
            `${machine.id}:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`, MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1]) {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method: directMethod, params: request }, callback);
            expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
        }
        expect(effect).not.toHaveBeenCalled();
        // The legitimate Home read remains usable after refused client traffic.
        expect(await forward({ userId: owner.id, method, params: request })).toEqual({ ok: true, result: frontier });
    });

    it.each(['skills.read', 'session.user_action.answer'] as const)('admits a paired terminal daemon Session %s and rechecks credential, installation and Session binding', async (rpcMethod) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'skill-worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
            encryptionMode: 'plain', metadata: JSON.stringify({ t: 'plain', v: {} }) } });
        await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId: session.id, data: 'opaque' } });
        const presence = createSessionPublisherPresence();
        const publisher = {};
        const registered = await presence.registerPublisher({ socket: publisher,
            binding: { accountId: owner.id, machineId: machine.id, sessionId: session.id },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
        if (registered.status !== 'registered') throw new Error('Expected current Session publisher');
        const publisherAuthority = { v: 1, accountId: owner.id, sessionId: session.id, machineId: machine.id,
            committedFenceMs: registered.committedFence.getTime(), publisherGeneration: String(registered.publisherGeneration) };
        const token = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
        const source = Object.assign(createAuthenticatedFakeSocket({ id: 'paired-daemon', data: {
            clientType: 'machine-scoped', machineId: machine.id, authTokenKind: 'terminal', authAuthority: 'account_automation',
            verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        const method = `${session.id}:${rpcMethod}`;
        // The receiving Session is the transport boundary. The Home token,
        // Machine/Session rows, publisher proof and relay all remain real.
        const effect = vi.fn(async () => ({ sourceAdmitted: true }));
        const target = { id: 'skill-session', data: { clientType: 'session-scoped', sessionPublisherAuthority: publisherAuthority },
            timeout: () => ({ emitWithAck: effect }) };
        let sourceBindingReads = 0;
        let invalidateAtTargetDiscovery: (() => Promise<unknown>) | undefined;
        const peers = async (room: string) => {
            if (room === `session:${session.id}:${owner.id}`) {
                sourceBindingReads += 1;
                return [{ data: { sessionPublisherAuthority: publisherAuthority } }];
            }
            if (room === `rpc:${owner.id}:${method}`) {
                const invalidate = invalidateAtTargetDiscovery;
                invalidateAtTargetDiscovery = undefined;
                await invalidate?.();
                return [target];
            }
            return room === target.id ? [target] : [];
        };
        const io = createSocketRoomDiscoveryHarness(peers);
        registerSocketRpcHandlers({ userId: owner.id, socket: source as unknown as Socket, io, sessionPublisherPresence: presence });
        // Credential revocation closes the Account's live sockets through the event router's eviction owner.
        const connection = { connectionType: 'machine-scoped' as const, userId: owner.id, machineId: machine.id,
            socket: Object.assign(source, { disconnect: () => { source.connected = false; } }) as unknown as Socket };
        eventRouter.addConnection(owner.id, connection);
        onTestFinished(() => eventRouter.removeConnection(owner.id, connection));
        const revokeSignIn = async () => {
            await auth.signOutEverywhere(owner.id);
            eventRouter.disconnectAccountSockets(owner.id);
        };
        const signInAgain = async () => {
            source.handshake.auth.token = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
            source.connected = true;
        };
        const origin = { v: 1 as const, caller: { kind: 'session' as const, sessionId: session.id, starterDepth: 0, turnDepth: 1 },
            sourceTurnId: 'admitted-turn', requestId: 'skill-read', callerPermissionMode: 'read-only' as const,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const } };
        const read = () => callSocketRpc({ socket: { connected: true, emit: () => undefined,
            emitWithAck: (event, payload) => new Promise((resolve, reject) => {
                triggerSocketHandler(source, event, payload, resolve).catch(reject);
            }) }, target: { kind: 'session', id: session.id }, method: rpcMethod,
            params: rpcMethod === 'skills.read' ? { name: 'own-skill', sessionId: session.id }
                : { id: 'question-one', answers: { branch: ['dev'] }, approved: true }, content: { mode: 'plain' },
            authorization: { kind: 'session.action', sessionId: session.id, origin } });
        expect(await read()).toEqual({ sourceAdmitted: true });
        expect(effect).toHaveBeenLastCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            callerAuthority: 'account_automation', sessionActionOrigin: origin,
            authorization: rpcMethod === 'skills.read' ? { kind: 'session.write', sessionId: session.id }
                : { kind: 'session.permission.respond', sessionId: session.id,
                    actor: { kind: 'accountUser', accountId: owner.id, relationship: 'owner' } },
        }));
        await revokeSignIn();
        expect(readRpcErrorCode(await read().catch((error: unknown) => error))).toBe(RPC_ERROR_CODES.FORBIDDEN);
        await signInAgain();
        await db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } });
        expect(readRpcErrorCode(await read().catch((error: unknown) => error))).toBe(RPC_ERROR_CODES.FORBIDDEN);
        await db.machine.update({ where: { id: machine.id }, data: { installationId: machine.installationId } });
        expect(await read()).toEqual({ sourceAdmitted: true });
        // Authority withdrawn during target discovery must be visible to the
        // existing final source guard before it admits the effect.
        for (const invalidate of [
            revokeSignIn,
            () => db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } }),
            () => db.accessKey.deleteMany({ where: { accountId: owner.id, sessionId: session.id, machineId: machine.id } }),
        ]) {
            sourceBindingReads = 0;
            const withdraw = vi.fn(invalidate);
            invalidateAtTargetDiscovery = withdraw;
            expect(readRpcErrorCode(await read().catch((error: unknown) => error))).toBe(RPC_ERROR_CODES.FORBIDDEN);
            expect(withdraw).toHaveBeenCalledOnce();
            expect(sourceBindingReads).toBe(1);
            await signInAgain();
            await db.machine.update({ where: { id: machine.id }, data: { installationId: machine.installationId } });
        }
        expect(effect).toHaveBeenCalledTimes(2);
    });

    it.each(['skills.read', 'session.user_action.answer'] as const)('admits a member Session %s carried by the host Machine socket as the member, only for that admitted Session', async (rpcMethod) => {
        // diag-member-skills-forbidden-1115: a Can-use member's Session runs on
        // the owner's Machine, so its Session RPCs arrive on the owner's socket.
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'shared-worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const grant = await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id,
            accountId: member.id, accessLevel: 'view', createdByAccountId: owner.id } });
        // Another Can-use member's fully hosted Session stays out of reach.
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id,
            accountId: stranger.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const createSession = (accountId: string) => db.session.create({ data: { accountId, tag: randomUUID(),
            encryptionMode: 'plain', metadata: JSON.stringify({ t: 'plain', v: {} }) } });
        const hosted = await createSession(member.id);
        const sibling = await createSession(member.id);
        const unhosted = await createSession(member.id);
        const foreign = await createSession(stranger.id);
        for (const session of [hosted, sibling]) {
            await db.accessKey.create({ data: { accountId: member.id, machineId: machine.id, sessionId: session.id, data: 'opaque' } });
        }
        await db.accessKey.create({ data: { accountId: stranger.id, machineId: machine.id, sessionId: foreign.id, data: 'opaque' } });
        const presence = createSessionPublisherPresence();
        const authorities = new Map<string, unknown>();
        for (const [accountId, session] of [[member.id, hosted], [member.id, sibling], [stranger.id, foreign]] as const) {
            const registered = await presence.registerPublisher({ socket: {},
                binding: { accountId, machineId: machine.id, sessionId: session.id },
                completeActivitySnapshot: { state: 'active', activeCount: 1 } });
            if (registered.status !== 'registered') throw new Error('Expected current Session publisher');
            authorities.set(`session:${session.id}:${accountId}`, { v: 1, accountId, sessionId: session.id, machineId: machine.id,
                committedFenceMs: registered.committedFence.getTime(), publisherGeneration: String(registered.publisherGeneration) });
        }
        const token = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
        const source = Object.assign(createAuthenticatedFakeSocket({ id: 'host-daemon', data: {
            clientType: 'machine-scoped', machineId: machine.id, authTokenKind: 'terminal', authAuthority: 'account_automation',
            verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility,
        } }), { handshake: { auth: { token } } });
        // The receiving Session runner is the transport boundary; rows, token,
        // publisher presence and relay stay real.
        const effect = vi.fn(async () => ({ sourceAdmitted: true }));
        const target = { id: 'member-session', data: { clientType: 'session-scoped' }, timeout: () => ({ emitWithAck: effect }) };
        const peers = async (room: string) => {
            const authority = authorities.get(room);
            if (authority) return [{ data: { sessionPublisherAuthority: authority } }];
            return room === target.id || room.startsWith('rpc:') ? [target] : [];
        };
        registerSocketRpcHandlers({ userId: owner.id, socket: source as unknown as Socket,
            io: createSocketRoomDiscoveryHarness(peers), sessionPublisherPresence: presence });
        const call = (callerSessionId: string, targetSessionId: string) => callSocketRpc({ socket: { connected: true, emit: () => undefined,
            emitWithAck: (event, payload) => new Promise((resolve, reject) => {
                triggerSocketHandler(source, event, payload, resolve).catch(reject);
            }) }, target: { kind: 'session', id: targetSessionId }, method: rpcMethod,
            params: rpcMethod === 'skills.read' ? { name: 'own-skill', sessionId: targetSessionId }
                : { id: 'question-one', answers: { branch: ['dev'] }, approved: true }, content: { mode: 'plain' },
            authorization: { kind: 'session.action', sessionId: targetSessionId, origin: { v: 1 as const,
                caller: { kind: 'session' as const, sessionId: callerSessionId, starterDepth: 0, turnDepth: 1 },
                sourceTurnId: 'admitted-turn', requestId: 'member-read', callerPermissionMode: 'read-only' as const,
                causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const } } } });
        const refused = async (callerSessionId: string, targetSessionId: string) =>
            readRpcErrorCode(await call(callerSessionId, targetSessionId).catch((error: unknown) => error));

        expect(await call(hosted.id, hosted.id)).toEqual({ sourceAdmitted: true });
        expect(effect).toHaveBeenLastCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            authorization: rpcMethod === 'skills.read' ? { kind: 'session.write', sessionId: hosted.id }
                : { kind: 'session.permission.respond', sessionId: hosted.id,
                    actor: { kind: 'accountUser', accountId: member.id, relationship: 'owner' } },
        }));
        // The host carries only the member's own admitted Session: never another
        // of the member's Sessions, one not hosted here, or another Account's.
        expect(await refused(hosted.id, sibling.id)).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(await refused(unhosted.id, unhosted.id)).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(await refused(hosted.id, foreign.id)).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(effect).toHaveBeenCalledTimes(1);
        // Revoking the member's Use grant takes effect at the next request.
        await db.machineGrant.delete({ where: { id: grant.id } });
        expect(await refused(hosted.id, hosted.id)).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(effect).toHaveBeenCalledTimes(1);
    });

    it('retains exact Work Session proof from Home admission through the real SCM ingress', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const machineId = `machine-${randomUUID()}`;
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" } });
        const stranger = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const foreign = await db.session.create({ data: { accountId: stranger.id, tag: randomUUID(), metadata: "{}" } });
        // No repository: an admitted read reaches NOT_REPOSITORY. Lost proof instead
        // fails INVALID_REQUEST before the backend. Both internal owners remain real.
        const scm = createTestGitRpcManager({ workingDirectory: harness.baseDir });
        const request = { cwd: harness.baseDir, workEvidence: { sessionId: session.id } };
        const effect = vi.fn(async (_event: string, forwarded: SocketRpcRequestPayload) =>
            scm.call(RPC_METHODS.SCM_BRANCH_LIST, request, forwarded.authorization));
        const method = `${machineId}:${RPC_METHODS.SCM_BRANCH_LIST}`;
        const target = { id: "work-daemon", data: { clientType: "machine-scoped", machineId },
            timeout: () => ({ emitWithAck: effect }) };
        // Socket.IO is the transport boundary; SQLite authorization, server stamp,
        // encrypted CLI codec, registration and SCM scope admission execute in process.
        const io = createSocketRoomDiscoveryHarness(async () => [target]);
        const caller = createFakeSocket({ data: { clientType: "user-scoped", authAuthority: "present_user",
            authTokenAuthenticationEvidence: [] } });
        registerSocketRpcHandlers({ userId: owner.id, socket: caller as unknown as Socket, io });
        const callback = vi.fn();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: "sealed-work-request",
            authorization: { kind: "session.write", sessionId: foreign.id } }, callback);
        expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
        expect(effect).not.toHaveBeenCalled();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: "sealed-work-request",
            authorization: { kind: "session.write", sessionId: session.id } }, callback);
        expect(callback).toHaveBeenLastCalledWith({ ok: true, result: expect.objectContaining({ success: false, errorCode: 'NOT_REPOSITORY' }) });
        const result = await effect.mock.results[0]!.value;
        expect(ScmBranchListResponseSchema.parse(result)).toMatchObject({ success: false, errorCode: 'NOT_REPOSITORY' });
    });

    /** Starting agent work needs the Session's committed host and its owner's access to that Machine. */
    async function seedSessionHost(accountId: string, sessionId: string) {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'session-host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId, data: 'opaque' } });
        await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
            homeId: await getOrCreateServerIdentityId(), accountId, sessionId, machineId: machine.id,
            installationId: machine.installationId!,
        } } });
    }

    async function seedDirectEditor() {
        const owner = await db.account.create({
            data: { publicKey: `owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const editor = await db.account.create({
            data: { publicKey: `editor-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `session-${randomUUID()}`,
                metadata: JSON.stringify({ t: "plain", v: {} }),
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: editor.id,
                accessLevel: "edit",
                canApprovePermissions: false,
            },
        });
        await seedSessionHost(owner.id, session.id);
        return { owner, editor, session };
    }

    async function seedRestrictedTeamEditor() {
        const owner = await db.account.create({
            data: { publicKey: `owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        // The editor qualifies with native Key-Challenge evidence, and that route
        // is only available to a keyed Account (`key_challenge` is a keyed-mode
        // action), so this Account is e2ee exactly like the sibling qualification
        // fixtures in `resolveTeamAuthenticationPolicy.sqlite.integration.spec.ts`.
        const editor = await db.account.create({
            data: { publicKey: `editor-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `session-${randomUUID()}`,
                metadata: JSON.stringify({ t: "plain", v: {} }),
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: `Team ${randomUUID()}` }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: editor.id, role: "member" } });
        await db.sessionGrant.create({
            data: { principalKind: 'team',
                sessionId: session.id,
                teamId: team.id,
                accessLevel: "edit",
                canApprovePermissions: false,
                effectiveAt: new Date(0),
            },
        });
        await seedSessionHost(owner.id, session.id);
        return { owner, editor, session, team };
    }

    function createCaller(
        evidence: readonly Readonly<{ kind: "home_method"; methodId: string }>[] = [],
    ) {
        return createAuthenticatedFakeSocket({
            id: `caller-${randomUUID()}`,
            data: { clientType: "user-scoped", authTokenAuthenticationEvidence: evidence, accountStoredContentCompatibility },
        });
    }

    it('classifies an offline worker through shared RPC transport and recovers without changing access authority', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: false,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/worker', happyHomeDir: '/worker/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const actionId = 'projects.worker.status';
        const rpcMethod = getActionSpec(actionId).bindings!.rpcMethod!;
        const request = ProjectWorkerActionInputSchemasV1[actionId].parse({ workspace: { serverId: 'home', refId: 'source' },
            destination: { kind: 'machine', machineId: machine.id }, purpose: 'finite' });
        const result = ProjectWorkerStatusResultV1Schema.parse({ eligible: false, candidate: null,
            load: { kind: 'unknown' }, explanation: 'unsupported' });
        const effect = vi.fn(async () => result);
        const target = { id: 'worker-status-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: effect }) };
        let connected = false;
        const io = createSocketRoomDiscoveryHarness(async () => connected ? [target] : []);
        const read = (accountId: string) => {
            const caller = createCaller();
            registerSocketRpcHandlers({ userId: accountId, socket: caller as unknown as Socket, io });
            // Socket.IO is the only substituted boundary. Both App and CLI use
            // this real client codec and the registered server admission/forwarder.
            return callSocketRpc({ socket: { connected: true, emit: () => undefined,
                emitWithAck: (event, payload) => new Promise((resolve, reject) => {
                    triggerSocketHandler(caller, event, payload, resolve).catch(reject);
                }) }, target: { kind: 'machine', id: machine.id }, method: rpcMethod,
                params: request, content: { mode: 'plain' } });
        };
        const offline = await read(owner.id).catch((error: unknown) => error);
        expect(readRpcErrorCode(offline)).toBe('target_unavailable');
        expect(readRpcErrorCode(await read(outsider.id).catch((error: unknown) => error))).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(effect).not.toHaveBeenCalled();
        await db.machine.update({ where: { id: machine.id }, data: { active: true } });
        connected = true;
        expect(ProjectWorkerStatusResultV1Schema.parse(await read(owner.id))).toEqual(result);
        // A current authenticated socket is reachability evidence even when its
        // persisted presence bit lags; a passive read does not wake the Machine.
        await db.machine.update({ where: { id: machine.id }, data: { active: false } });
        expect(ProjectWorkerStatusResultV1Schema.parse(await read(owner.id))).toEqual(result);
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        expect(readRpcErrorCode(await read(owner.id).catch((error: unknown) => error))).toBe(RPC_ERROR_CODES.FORBIDDEN);
        expect(effect).toHaveBeenCalledTimes(2);
    });

    it('cancels only the admitted requester operation on a shared Machine through real socket admission and operation custody', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test', homeDir: '/shared', happyHomeDir: '/shared/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: actor.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const store = createActionOperationStore();
        const scope = { accountId: actor.id, machineId: machine.id };
        for (const accountId of [owner.id, stranger.id]) store.create({ operationId: accountId, actionId: 'projects.script.run',
            title: 'Private operation', scope: { accountId, machineId: machine.id }, cancellation: 'unsupported', inputIdentity: '{}' });
        const runner = createActionOperationRunner({ store, generateOperationId: () => 'own-script', resolveAction: actionId => ({
            actionId, title: 'Script', operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } } }) });
        let cancelled = false;
        await runner.observe({ actionId: 'projects.script.run', scope, cancellation: 'supported', execute: async context => {
            context.publishOwnerUpdate({ domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'home',
                machineId: machine.id, workspaceRefId: 'workspace', cwd: '/project' } });
            await new Promise<void>(resolve => context.signal.addEventListener('abort', () => { cancelled = true; resolve(); }, { once: true }));
            return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        } });
        const handlers = createActionOperationRpcHandlers({ store, runner, machineId: machine.id, resolveAccountId: async () => owner.id });
        const method = `${machine.id}:${ACTION_OPERATION_RPC_METHODS_V1.cancel}`;
        const effect = vi.fn(async (_event: string, raw: unknown) => {
            const payload = raw as SocketRpcRequestPayload;
            const admission = payload.machineAdmission;
            return handlers.cancel(payload.params, { machineAdmission: admission, verifyMachineAdmissionCurrent: async () => {
                const current = await resolveMachineAdmission({ actorAccountId: admission!.actorAccountId, machineId: machine.id, rpcMethod: ACTION_OPERATION_RPC_METHODS_V1.cancel });
                return current.kind === 'admitted' && current.installationId === admission!.installationId;
            } });
        });
        const daemon = { id: 'fx14-operation-daemon', data: { clientType: 'machine-scoped', userId: owner.id, machineId: machine.id,
            verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility }, timeout: () => ({ emitWithAck: effect }) };
        const read = (room: string) => room === daemon.id || room === `rpc:${owner.id}:${method}` ? [daemon] : [];
        const io = createSocketRoomDiscoveryHarness(async room => read(room));
        const caller = createCaller();
        registerSocketRpcHandlers({ userId: actor.id, socket: caller as unknown as Socket, io });
        const call = async (operationId: string) => {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: { operationId } }, callback);
            return callback;
        };
        try {
            for (const id of [owner.id, stranger.id, 'guessed']) expect(await call(id)).toHaveBeenCalledWith({ ok: true, result: { kind: 'not_found' } });
            expect(cancelled).toBe(false);
            expect(await call('own-script')).toHaveBeenCalledWith({ ok: true, result: { kind: 'requested' } });
            expect(cancelled).toBe(true);
            await runner.waitForTerminal(scope, 'own-script');
            await db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: machine.id, accountId: actor.id } } });
            effect.mockClear();
            expect(await call('own-script')).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
            expect(effect).not.toHaveBeenCalled();
        } finally { runner.cancel(scope, 'own-script'); await runner.waitForTerminal(scope, 'own-script'); }
    });

    it("refuses a caller-minted Machine admission instead of forwarding it as trusted context", async () => {
        const owner = await db.account.create({ data: { publicKey: `machine-owner-${randomUUID()}`, encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            active: true, installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS}`;
        const effect = vi.fn(async () => ({ status: "ready" }));
        const target = { id: "owner-machine-daemon", data: { clientType: "machine-scoped", userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: vi.fn(() => ({ emitWithAck: effect })) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === `rpc:${owner.id}:${method}` || room === target.id ? [target] : []);
        const caller = createCaller();
        registerSocketRpcHandlers({ userId: owner.id, socket: caller as unknown as Socket, io });
        const callback = vi.fn();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: {}, machineAdmission: {
            actorAccountId: randomUUID(), custodianAccountId: owner.id, machineId: machine.id,
            installationId: machine.installationId, role: "manage", encryptionMode: "plain",
        } }, callback);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).not.toHaveBeenCalled();
    });

    it("routes an admitted shared actor once and applies grant withdrawal at the next request", async () => {
        const owner = await db.account.create({ data: { publicKey: `machine-owner-${randomUUID()}`, encryptionMode: "plain" } });
        const actor = await db.account.create({ data: { publicKey: `machine-actor-${randomUUID()}`, encryptionMode: "plain" } });
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
            active: true, installationId, installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const grant = { machineId: machine.id, accountId: actor.id, accessLevel: "view", createdByAccountId: owner.id };
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' as const } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS}`;
        const effect = vi.fn(async () => ({ status: "ready" }));
        const target = { id: "custodian-machine-daemon", data: { clientType: "machine-scoped", userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: installationId, accountStoredContentCompatibility },
            timeout: vi.fn(() => ({ emitWithAck: effect })) };
        let duringDiscovery: (() => Promise<void>) | undefined;
        let duringLatestTarget: (() => Promise<void>) | undefined;
        const readTargets = async (room: string) => {
            if (duringDiscovery) { const current = duringDiscovery; duringDiscovery = undefined; await current(); }
            if (room === target.id && duringLatestTarget) {
                const current = duringLatestTarget; duringLatestTarget = undefined; await current();
            }
            return room === `rpc:${owner.id}:${method}` || room === target.id ? [target] : [];
        };
        const io = createSocketRoomDiscoveryHarness(readTargets);
        const caller = createCaller();
        registerSocketRpcHandlers({ userId: actor.id, socket: caller as unknown as Socket, io });
        const call = async () => {
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: {} }, callback);
            return callback;
        };
        expect(await call()).toHaveBeenCalledWith({ ok: true, result: { status: "ready" } });
        expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
            machineAdmission: { actorAccountId: actor.id, custodianAccountId: owner.id, machineId: machine.id,
                installationId, role: "use", encryptionMode: "plain" },
        }));
        effect.mockClear();
        duringDiscovery = () => db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: {
            machineId: machine.id, accountId: actor.id,
        } } }).then(() => undefined);
        expect(await call()).toHaveBeenCalledWith({ ok: true, result: { status: "ready" } });
        expect(await call()).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).toHaveBeenCalledOnce();
        effect.mockClear();
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' as const } });
        duringLatestTarget = () => db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: {
            machineId: machine.id, accountId: actor.id,
        } } }).then(() => undefined);
        expect(await call()).toHaveBeenCalledWith({ ok: true, result: { status: "ready" } });
        expect(await call()).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).toHaveBeenCalledOnce();
        effect.mockClear();
        await db.machineGrant.create({ data: { ...grant, principalKind: 'account' as const } });
        // A different receiving installation is a different target, rather than
        // a reason to re-evaluate the admitted actor's grant.
        duringDiscovery = async () => { target.data.verifiedMachineInstallationId = randomUUID(); };
        expect(await call()).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
        expect(effect).not.toHaveBeenCalled();
    });

    it('finishes admitted custody cleanup without final rechecks and refuses the next replaced-installation request', async () => {
        const owner = await db.account.create({ data: { publicKey: `cleanup-owner-${randomUUID()}`, encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { publicKey: `cleanup-actor-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }), active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        const effect = vi.fn(async () => ({ kind: 'settled' }));
        const target = { id: 'custody-cleanup-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility },
            timeout: () => ({ emitWithAck: effect }) };
        let duringDiscovery: (() => Promise<void>) | undefined;
        const latestTargetRead = vi.fn();
        const read = async (room: string) => {
            if (room === target.id) latestTargetRead();
            if (room === `rpc:${owner.id}:${method}` && duringDiscovery) {
                const mutation = duringDiscovery; duringDiscovery = undefined; await mutation();
            }
            return room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : [];
        };
        const io = createSocketRoomDiscoveryHarness(read);
        eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        const input = { machineId: machine.id, subjectAccountId: actor.id,
            expectedCustodianAccountId: owner.id, expectedInstallationId: machine.installationId! };
        try {
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'settled' });
            expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
                authorization: { kind: 'machine.accessLoss.serverOrigin' }, params: { v: 1, subjectAccountId: actor.id },
                machineAdmission: expect.objectContaining({ actorAccountId: owner.id, custodianAccountId: owner.id }),
            }));
            effect.mockClear();
            duringDiscovery = () => db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: machine.id, accountId: actor.id,
                accessLevel: 'view', createdByAccountId: owner.id } }).then(() => undefined);
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'settled' });
            expect(effect).toHaveBeenCalledOnce();
            expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
                params: { v: 1, subjectAccountId: actor.id },
            }));
            effect.mockClear();
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'settled' });
            expect(effect).toHaveBeenCalledOnce();
            expect(effect).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REQUEST, expect.objectContaining({
                params: { v: 1, subjectAccountId: actor.id, remainingRole: 'use' },
            }));
            effect.mockClear();
            await db.machineGrant.delete({ where: { principalKind: 'account', machineId_accountId: { machineId: machine.id, accountId: actor.id } } });
            duringDiscovery = () => db.machine.update({ where: { id: machine.id }, data: { installationId: randomUUID() } }).then(() => undefined);
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'settled' });
            expect(effect).toHaveBeenCalledOnce();
            effect.mockClear();
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'incomplete', reason: 'installation_mismatch' });
            expect(effect).not.toHaveBeenCalled();
            expect(latestTargetRead).not.toHaveBeenCalled();
        } finally { eventRouter.clearIo(); }
    });

    it('recovers offline requester cleanup with surviving Use access and refuses the next request after withdrawal', async () => {
        const owner = await db.account.create({ data: { publicKey: `reconnect-owner-${randomUUID()}`, encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { publicKey: `reconnect-actor-${randomUUID()}`, encryptionMode: 'plain' } });
        const survivor = await db.account.create({ data: { publicKey: `reconnect-survivor-${randomUUID()}`, encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }), active: true,
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        const history = await db.session.create({ data: { accountId: actor.id, tag: randomUUID(),
            metadata: JSON.stringify({ t: 'plain', v: { retained: true } }), encryptionMode: 'plain' } });
        for (const accountId of [actor.id, survivor.id]) await db.machineGrant.create({ data: { principalKind: 'account' as const,
            machineId: machine.id, accountId, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const team = await db.team.create({ data: { name: `Independent ${randomUUID()}` } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: survivor.id, role: 'member' } });
        await db.machineGrant.create({ data: { principalKind: 'team' as const, machineId: machine.id, teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        let online = false;
        const cleaned = new Map<string, string | undefined>();
        const effect = vi.fn(async (_event: string, request: { params: { kind?: string; subjectAccountId?: string; remainingRole?: string } }) => {
            // Genuine daemon transport boundary: the receiver's real inventory/native cleanup is covered in its owner suite.
            if (request.params.kind === 'requesters') return { kind: 'requesters', accountIds: [actor.id, survivor.id], coverage: 'complete' };
            if (request.params.subjectAccountId) {
                cleaned.set(request.params.subjectAccountId, request.params.remainingRole);
                return { kind: 'settled' };
            }
            return { status: 'ready' };
        });
        const target = { id: 'reconnect-custody-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId, accountStoredContentCompatibility }, timeout: () => ({ emitWithAck: effect }) };
        const statusMethod = `${machine.id}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS}`;
        const read = async (room: string) => online && (room === target.id || room === `rpc:${owner.id}:${method}`
            || room === `rpc:${owner.id}:${statusMethod}`) ? [target] : [];
        const io = createSocketRoomDiscoveryHarness(read);
        eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        const custody = { machineId: machine.id, expectedCustodianAccountId: owner.id, expectedInstallationId: machine.installationId! };
        try {
            for (const accountId of [actor.id, survivor.id]) expect(await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id, machineId: machine.id, principal: { kind: 'account', accountId },
            }))).toMatchObject({ kind: 'removed' });
            expect(await dispatchMachineAccessLossCustody({ ...custody, subjectAccountId: actor.id })).toEqual({ kind: 'incomplete', reason: 'target_not_found' });
            expect(await db.accessKey.count({ where: { machineId: machine.id } })).toBe(0);
            online = true;
            const publisher = { ...createAuthenticatedFakeSocket({ id: target.id, data: target.data }), join: async () => {} };
            registerSocketRpcHandlers({ userId: owner.id, socket: publisher as unknown as Socket, io });
            await triggerSocketHandler(publisher, SOCKET_RPC_EVENTS.REGISTER, { method });
            expect(publisher.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REGISTERED, { method });
            expect([...cleaned]).toEqual([[actor.id, undefined], [survivor.id, 'use']]);
            expect(await db.session.findUnique({ where: { id: history.id } })).toEqual(history);
            const caller = createCaller();
            registerSocketRpcHandlers({ userId: survivor.id, socket: caller as unknown as Socket, io });
            const call = async () => {
                const callback = vi.fn();
                await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method: statusMethod, params: {} }, callback);
                return callback;
            };
            expect(await call()).toHaveBeenCalledWith({ ok: true, result: { status: 'ready' } });
            effect.mockClear();
            await db.machineGrant.delete({ where: { principalKind: 'team', machineId_teamId: { machineId: machine.id, teamId: team.id } } });
            expect(await call()).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN }));
            expect(effect).not.toHaveBeenCalled();
        } finally { eventRouter.clearIo(); }
    });

    it("answers an unqualified restricted-Team editor with the typed authentication requirement", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const { owner, editor, session, team } = await seedRestrictedTeamEditor();
        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });
        const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`;
        const targetEffect = vi.fn(async () => ({ ok: true, status: "applied" }));
        const target = {
            id: "owner-daemon",
            data: { clientType: "session-scoped" },
            timeout: vi.fn(() => ({ emitWithAck: targetEffect })),
        };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === `rpc:${owner.id}:${method}` || room === target.id ? [target] : []);

        const unqualified = createCaller();
        const refusal = vi.fn();
        registerSocketRpcHandlers({ userId: editor.id, socket: unqualified as unknown as Socket, io });
        await triggerSocketHandler(unqualified, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: { v: 1, goal: "do the work" },
        }, refusal);

        expect(targetEffect).not.toHaveBeenCalled();
        expect(refusal).toHaveBeenCalledWith({
            ok: false,
            error: "Team authentication required",
            errorCode: RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED,
        });

        const qualified = createCaller([{ kind: "home_method", methodId: "key_challenge" }]);
        const accepted = vi.fn();
        registerSocketRpcHandlers({ userId: editor.id, socket: qualified as unknown as Socket, io });
        await triggerSocketHandler(qualified, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: { v: 1, goal: "do the work" },
        }, accepted);

        expect(targetEffect).toHaveBeenCalledOnce();
        expect(accepted).toHaveBeenCalledWith({ ok: true, result: { ok: true, status: "applied" } });
    });

    it("finishes admitted Team work and applies changed authentication policy at the next request", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1" });
        const { owner, editor, session, team } = await seedRestrictedTeamEditor();
        const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`;
        const targetEffect = vi.fn(async () => ({ ok: true }));
        const target = {
            id: "owner-daemon",
            data: { clientType: "session-scoped" },
            timeout: vi.fn(() => ({ emitWithAck: targetEffect })),
        };
        const discoveryStarted = deferred<void>();
        const resumeDiscovery = deferred<void>();
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (room === `rpc:${owner.id}:${method}`) {
                discoveryStarted.resolve();
                await resumeDiscovery.promise;
                return [target];
            }
            return room === target.id ? [target] : [];
        });
        const caller = createCaller();
        const callback = vi.fn();

        registerSocketRpcHandlers({ userId: editor.id, socket: caller as unknown as Socket, io });
        const call = triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: { v: 1, goal: "do the work" },
        }, callback);

        await discoveryStarted.promise;
        await db.team.update({
            where: { id: team.id },
            data: {
                authenticationPolicy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            },
        });
        resumeDiscovery.resolve();
        await call;

        expect(targetEffect).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        callback.mockClear();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: { v: 1, goal: "do the work" } }, callback);
        expect(callback).toHaveBeenCalledWith({
            ok: false,
            error: "Team authentication required",
            errorCode: RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED,
        });
    });

    it('passes the sender of attached Run input through Home admission to the Session process', async () => {
        const { owner, editor, session } = await seedDirectEditor();
        const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: session.id, encryptionMode: 'plain' });
        const runSend = SESSION_RPC_METHODS.EXECUTION_RUN_SEND;
        rpc.registerHandler(runSend, async (_params, context) => ({ sender: context?.actingAccountId ?? null }));
        const method = `${session.id}:${runSend}`;
        const target = {
            id: 'run-session',
            data: { clientType: 'session-scoped' },
            timeout: () => ({ emitWithAck: (_event: string, request: Parameters<typeof rpc.handleRequest>[0]) =>
                rpc.handleRequest(request, undefined, 'authenticated_home_socket') }),
        };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === `rpc:${owner.id}:${method}` || room === target.id ? [target] : []);
        for (const sender of [editor, owner]) {
            const caller = createCaller();
            registerSocketRpcHandlers({ userId: sender.id, socket: caller as unknown as Socket, io });
            const callback = vi.fn();
            await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
                method, params: { runId: 'run', message: 'Continue.' }, actingAccountId: 'untrusted',
            }, callback);
            expect(callback).toHaveBeenCalledWith({ ok: true, result: { sender: sender.id } });
        }
    });

    it("finishes admitted Session work and applies access revocation at the next request", async () => {
        const { owner, editor, session } = await seedDirectEditor();
        const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`;
        const targetEffect = vi.fn(async () => ({ ok: true }));
        const target = {
            id: "owner-daemon",
            data: { clientType: "session-scoped" },
            timeout: vi.fn(() => ({ emitWithAck: targetEffect })),
        };
        const discoveryStarted = deferred<void>();
        const resumeDiscovery = deferred<void>();
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (room === `rpc:${owner.id}:${method}`) {
                discoveryStarted.resolve();
                await resumeDiscovery.promise;
                return [target];
            }
            return room === target.id ? [target] : [];
        });
        const caller = createCaller();
        const callback = vi.fn();

        registerSocketRpcHandlers({
            userId: editor.id,
            socket: caller as unknown as Socket,
            io,
        });
        const call = triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: { v: 1, goal: "do the work" },
        }, callback);

        await discoveryStarted.promise;
        await db.sessionGrant.delete({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: session.id,
                    accountId: editor.id,
                },
            },
        });
        resumeDiscovery.resolve();
        await call;

        expect(targetEffect).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { ok: true } });
        callback.mockClear();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params: { v: 1, goal: "do the work" } }, callback);
        expect(callback).toHaveBeenCalledWith({
            ok: false,
            error: "Forbidden",
            errorCode: RPC_ERROR_CODES.FORBIDDEN,
        });
    });

    it("allows an already-dispatched Session RPC to finish when access is revoked after emission starts", async () => {
        const { owner, editor, session } = await seedDirectEditor();
        const method = `${session.id}:${SESSION_RPC_METHODS.SESSION_GOAL_SET}`;
        const emissionStarted = deferred<void>();
        const finishEmission = deferred<void>();
        const targetEffect = vi.fn(async () => {
            emissionStarted.resolve();
            await finishEmission.promise;
            return { ok: true, status: "applied" };
        });
        const target = {
            id: "owner-daemon",
            data: { clientType: "session-scoped" },
            timeout: vi.fn(() => ({ emitWithAck: targetEffect })),
        };
        const io = createSocketRoomDiscoveryHarness(async () => [target]);
        const caller = createCaller();
        const callback = vi.fn();

        registerSocketRpcHandlers({
            userId: editor.id,
            socket: caller as unknown as Socket,
            io,
        });
        const call = triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, {
            method,
            params: { v: 1, goal: "do the work" },
        }, callback);

        await emissionStarted.promise;
        await db.sessionGrant.delete({
            where: { principalKind: 'account',
                sessionId_accountId: {
                    sessionId: session.id,
                    accountId: editor.id,
                },
            },
        });
        finishEmission.resolve();
        await call;

        expect(targetEffect).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledWith({
            ok: true,
            result: { ok: true, status: "applied" },
        });
    });
});
