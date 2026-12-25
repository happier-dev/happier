import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

it('lists a scoped requester’s own Session Runs without an installed Account snapshot', async () => {
    await withTempDir('happier-protected-run-observation-', async (directory) => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        reloadConfiguration();
        const accountId = 'requester-account';
        const machineId = 'custodian-machine';
        const homeId = 'requester-home';
        const serverUrl = 'http://127.0.0.1:1';
        const sessionId = 'requester-session';
        const runId = 'requester-run';
        const metadata = createTestMetadata({ path: directory, machineId });
        // Only a guest whose own sign-in is here can have Runs; without it their Session refuses to start one.
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const rpc = new RpcHandlerManager({
            scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain',
            authorizeRequest: createSessionRpcAuthorization({
                sessionId, localMachineId: machineId, serverUrl,
                isClosed: () => false, readHomeServerIdentityId: () => homeId,
            }),
            logger: () => {},
        });
        const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
        const environment = { ...process.env };
        const registration = hostedSessionScope.run({
            sessionId, environment, termination: undefined, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
            protectedRequesterLaunch: { projection: { accountId, sessionId, serverId: homeId, versionFloor: 0 } },
        }, () => registerSessionClientRuntimeHandlers({
            rpcHandlerManager: rpc, sessionId, token, runtimePrincipalAccountId: accountId, serverId: homeId, serverUrl,
            localMachineId: machineId, metadata, metadataPath: directory, getSessionMetadata: () => metadata,
            // A restricted native runner has the admitted Session's review policy and no Account credentials.
            readOwnerAccountCredentials: async () => null,
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
            enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
            enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
            sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
            getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
            persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        }));
        try {
            await retainExecutionRunState({
                runId, callId: 'requester-call', sidechainId: 'requester-sidechain', sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Requester-owned work', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                requesterWorkAttributionV1: { serverId: homeId, accountId, machineId, installationId: 'custodian-installation' },
            });
            // The test replaces the authenticated Home Socket.IO delivery. The receiver still checks the exact
            // Session and executes the real Action, governance, and Run recovery from the production store.
            // Another person's Run in the same Session, retained by the same custodian daemon.
            await retainExecutionRunState({
                runId: 'other-run', callId: 'other-call', sidechainId: 'other-sidechain', sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Other person work', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                requesterWorkAttributionV1: { serverId: homeId, accountId: 'other-account', machineId, installationId: 'custodian-installation' },
            });
            const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
            const { installationId } = await readOrCreateInstallationIdentity();
            // The Home-admitted requester is the real producer of the caller identity: a grantee whose Account is
            // not the custodian's installed Account.
            const listAs = async (actorAccountId: string) => await rpc.handleRequest({
                method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: {}, callerAuthority: 'present_user',
                authorization: { kind: 'session.write', sessionId },
                machineAdmission: { actorAccountId, custodianAccountId: 'custodian-account', machineId, installationId,
                    role: 'use', encryptionMode: 'plain' },
            }, undefined, 'authenticated_home_socket');
            expect(await listAs(accountId)).toMatchObject({ runs: [{ runId }] });
            expect((await listAs(accountId) as { runs: unknown[] }).runs).toHaveLength(1);
            // A different person sees their own Run only.
            expect(await listAs('other-account')).toMatchObject({ runs: [{ runId: 'other-run' }] });
            expect((await listAs('other-account') as { runs: unknown[] }).runs).toHaveLength(1);
            // The Session owner lists only their own Account's Runs; a legacy Run with no requester is hidden, as for Get.
            await retainExecutionRunState({
                runId: 'owner-run', callId: 'owner-call', sidechainId: 'owner-sidechain', sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Owner work', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                requesterWorkAttributionV1: { serverId: homeId, accountId: 'custodian-account', machineId, installationId: 'custodian-installation' },
            });
            await retainExecutionRunState({
                runId: 'legacy-run', callId: 'legacy-call', sidechainId: 'legacy-sidechain', sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Unattributed work', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
            });
            expect(await listAs('custodian-account')).toMatchObject({ runs: [{ runId: 'owner-run' }] });
            expect((await listAs('custodian-account') as { runs: unknown[] }).runs).toHaveLength(1);
            // The person this Session runs for asks from their own App, which names no computer. A Run that failed stays listed with its reason.
            await retainExecutionRunState({
                runId: 'failed-run', callId: 'failed-call', sidechainId: 'failed-sidechain', sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Requester-owned work', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', status: 'failed', startedAtMs: 3, finishedAtMs: 4,
                error: { code: 'provider_connection_not_found', message: 'provider_connection_not_found' },
                requesterWorkAttributionV1: { serverId: homeId, accountId, machineId, installationId: 'custodian-installation' },
            });
            const own = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: {},
                callerAuthority: 'present_user',
                authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, sessionId)!,
            }, undefined, 'authenticated_home_socket') as { runs: unknown[] };
            expect(own.runs).toHaveLength(2);
            expect(own.runs).toEqual(expect.arrayContaining([expect.objectContaining({ runId }), expect.objectContaining({
                runId: 'failed-run', status: 'failed', error: expect.objectContaining({ code: 'provider_connection_not_found' }) })]));
            // Nobody else sees it: not another person in the Session, not the computer's owner.
            expect((await listAs('other-account') as { runs: unknown[] }).runs).toHaveLength(1);
            expect((await listAs('custodian-account') as { runs: unknown[] }).runs).toHaveLength(1);
        } finally {
            await registration.dispose();
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
});
