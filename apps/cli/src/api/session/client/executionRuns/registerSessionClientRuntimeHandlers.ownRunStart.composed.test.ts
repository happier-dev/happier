import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { ProtectedSessionRunSettingsSchema, projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

async function withProtectedSession(useSession: (fixture: {
    rpc: RpcHandlerManager;
    sessionId: string;
    accountId: string;
    homeId: string;
    machineId: string;
    readAdmittedFacts: ReturnType<typeof vi.fn>;
    getActionsSettings: ReturnType<typeof vi.fn>;
}) => Promise<void>): Promise<void> {
    await withTempDir('happier-own-run-start-', async (directory) => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        reloadConfiguration();
        const [accountId, machineId, homeId, sessionId] = ['guest-account', 'owner-machine', 'home', 'guest-session'];
        const serverUrl = 'http://127.0.0.1:1';
        const metadata = createTestMetadata({ path: directory, machineId });
        const rpc = new RpcHandlerManager({
            scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain',
            authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId, serverUrl,
                isClosed: () => false, readHomeServerIdentityId: () => homeId }),
            logger: () => {},
        });
        // The background program answers with what the guest's sign-in was admitted with; that process is the boundary.
        const readAdmittedFacts = vi.fn(async () => ({ kind: 'execution_run_settings', settings: projectProtectedSessionRunSettings({
            settings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: { 'execution.run.start': { enabled: false } } } }) }) }));
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
        const getActionsSettings = vi.fn(() => normalizeActionsSettingsV1({ v: 1, actions: {
            'execution.run.stop': { enabled: false },
            'execution.run.cancel_turn': { enabled: false },
        } }));
        const environment = { ...process.env };
        const registration = hostedSessionScope.run({
            sessionId, environment, termination: undefined, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
            protectedRequesterLaunch: { projection: { accountId, sessionId, serverId: homeId, versionFloor: 0 } },
        }, () => registerSessionClientRuntimeHandlers({
            rpcHandlerManager: rpc, sessionId, serverId: homeId, serverUrl, localMachineId: machineId,
            // The Session runs with the sign-in the guest made for this computer.
            token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            metadata, metadataPath: directory, getSessionMetadata: () => metadata,
            sessionRuntimeControls: { resolveAccountSettingsSnapshot: Object.assign(unexpected, { readAdmittedFacts }) as never },
            readOwnerAccountCredentials: async () => null,
            actionsSettingsProvider: { getActionsSettings },
            enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
            enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
            sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
            getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
            persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        }));
        try {
            getActionsSettings.mockClear();
            await useSession({ rpc, sessionId, accountId, homeId, machineId, readAdmittedFacts, getActionsSettings });
        } finally {
            await registration.disposeExecutionRuns();
            await registration.dispose();
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
}

it('carries Together into the Run starter from the requester’s available Settings', () => {
    const settings = accountSettingsParse({ sessionPendingQueueDrainMode: 'drain_all' });
    const readDrainMode = (settingsWithheld?: true) => ProtectedSessionRunSettingsSchema.parse(
        projectProtectedSessionRunSettings({ settings, settingsWithheld }),
    ).sessionPendingQueueDrainMode;
    expect(readDrainMode()).toBe('drain_all');
    expect(readDrainMode(true)).toBeUndefined();
});

// The guest switched starting background Agents off, so the answer shows whose Settings decided.
it.each([
    { asks: 'the guest in their own App', receipt: { authority: 'sessionOwner' as const }, answer: { errorCode: 'action_disabled' }, readsGuestSettings: true },
    { asks: 'somebody who may only write in it', receipt: {}, answer: { errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE }, readsGuestSettings: false },
])('starts a Run in a guest’s Session on their own Settings only when the guest asks: $asks', async ({ receipt, answer, readsGuestSettings }) => {
    await withProtectedSession(async ({ rpc, sessionId, readAdmittedFacts }) => {
        const started = await rpc.handleRequest({
            method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, callerAuthority: 'present_user',
            params: { intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Do this',
                permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
            // The Home adds this receipt; it names the owner's own request.
            authorization: { kind: 'session.write', sessionId, ...receipt },
        }, undefined, 'authenticated_home_socket');
        expect(started).toMatchObject({ ok: false, ...answer });
        expect(readAdmittedFacts.mock.calls.length > 0).toBe(readsGuestSettings);
    });
});

it.each([
    { who: 'the Session owner who asked', intent: 'side_question', method: SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
        owner: true, answer: { ok: false, errorCode: 'execution_run_not_current' } },
    { who: 'an editor', intent: 'delegate', method: SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
        owner: false, answer: { ok: false, errorCode: 'execution_run_not_current' } },
    { who: 'an editor', intent: 'delegate', method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
        owner: false, answer: { ok: true, status: 'succeeded', outcome: 'already_finished' } },
] as const)('controls a protected Session Run without settings: $method by $who',
async ({ intent, method, owner, answer }) => {
    await withProtectedSession(async ({ rpc, sessionId, accountId, homeId, machineId, readAdmittedFacts, getActionsSettings }) => {
        const runId = 'retained-session-run';
        await retainExecutionRunState({
            runId, callId: 'original-call', sidechainId: 'original-sidechain', sessionId, depth: 0,
            intent, backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            instructions: 'Previous work', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
            requesterWorkAttributionV1: { serverId: homeId, accountId, machineId, installationId: 'owner-installation' },
        });
        // The local channel uses this producer for the same-Account receipt. A Home-admitted editor
        // arrives with the generic write receipt and no Machine authority.
        const authorization = owner
            ? resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId)!
            : { kind: 'session.write' as const, sessionId };
        const params = method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP ? { runId }
            : { runId, occurrenceId: 'previous-occurrence', turnId: 'previous-turn' };
        const result = await rpc.handleRequest({ method: `${sessionId}:${method}`,
            callerAuthority: 'present_user', params, authorization }, undefined, 'authenticated_home_socket');
        expect.soft(result).toMatchObject(answer);
        expect(readAdmittedFacts).not.toHaveBeenCalled();
        expect(getActionsSettings).not.toHaveBeenCalled();
    });
});
