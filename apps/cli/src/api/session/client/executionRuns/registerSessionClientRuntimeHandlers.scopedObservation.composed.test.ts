import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { buildRestrictedSessionRuntime, readRestrictedSessionLaunchPrincipal } from '@/agent/runtime/sessionAttachPayload';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createSessionAttachFile } from '@/daemon/sessionAttachFile';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

afterEach(() => { vi.restoreAllMocks(); });

const machineId = 'custodian-machine';
const homeId = 'requester-home';
const serverUrl = 'http://127.0.0.1:1';
const custodianToken = `header.${Buffer.from(JSON.stringify({ sub: 'custodian-account' })).toString('base64url')}.signature`;
const proof = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'root', [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
  [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'proof', [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'target' } as const;

/** Register the Session's real handlers with what its client derives from the launch, then list as each actor. */
async function listSessionRuns(input: Readonly<{
    directory: string; sessionId: string; scopedRequester?: string;
    retained: readonly Readonly<{ runId: string; accountId?: string }>[];
    actors: readonly string[];
}>) {
    const metadata = createTestMetadata({ path: input.directory, machineId });
    let principal: ReturnType<typeof readRestrictedSessionLaunchPrincipal> = { token: custodianToken };
    if (input.scopedRequester) {
        // The scoped-Start admission's runtime, carried by the attach file into the Session process.
        const restrictedSessionRuntime = buildRestrictedSessionRuntime({
            sessionId: input.sessionId,
            binding: { machineId, accountId: input.scopedRequester, serverIdentityId: 'home-identity' },
            projection: { serverId: homeId, serverHttpBaseUrl: serverUrl },
            machineBearer: custodianToken, proof, detailProof: { ...proof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'detail-proof' },
        });
        const { filePath } = await createSessionAttachFile({ happySessionId: input.sessionId, payload: {
            v: 2, encryptionMode: 'plain', restrictedSessionRuntime,
            snapshot: { metadataLayoutVersion: 1, metadata: { v: 1 }, metadataVersion: 1, agentState: null, agentStateVersion: 1 },
        } });
        const session = await createBaseSessionForAttach({ existingSessionId: input.sessionId, metadata,
            sessionAttachFilePath: filePath, state: { controlledByUser: false } });
        principal = readRestrictedSessionLaunchPrincipal(session, custodianToken);
    }
    const rpc = new RpcHandlerManager({
        scopePrefix: input.sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain',
        authorizeRequest: createSessionRpcAuthorization({
            sessionId: input.sessionId, localMachineId: machineId, serverUrl,
            isClosed: () => false, readHomeServerIdentityId: () => homeId,
        }),
        logger: () => {},
    });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const environment = { ...process.env };
    const registration = hostedSessionScope.run({
        sessionId: input.sessionId, environment, termination: undefined, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
    }, () => registerSessionClientRuntimeHandlers({
        rpcHandlerManager: rpc, sessionId: input.sessionId, token: principal.token,
        ...(principal.runtimePrincipalAccountId ? { runtimePrincipalAccountId: principal.runtimePrincipalAccountId } : {}),
        serverId: homeId, serverUrl, localMachineId: machineId, metadata, metadataPath: input.directory, getSessionMetadata: () => metadata,
        // A scoped runner holds no Account credentials; the installed Account's runner holds its own sign-in.
        readOwnerAccountCredentials: async () => input.scopedRequester ? null : { token: custodianToken, encryption: null },
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
        enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
        enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
        sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
        getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
        persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    }));
    try {
        for (const run of input.retained) {
            await retainExecutionRunState({
                runId: run.runId, callId: `${run.runId}-call`, sidechainId: `${run.runId}-sidechain`, sessionId: input.sessionId, depth: 0,
                intent: 'delegate', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                instructions: 'Work', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                ...(run.accountId ? { requesterWorkAttributionV1: { serverId: homeId, accountId: run.accountId, machineId, installationId: 'custodian-installation' } } : {}),
            });
        }
        const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
        const { installationId } = await readOrCreateInstallationIdentity();
        const listed: Record<string, string[]> = {};
        for (const actorAccountId of input.actors) {
            const result = await rpc.handleRequest({
                method: `${input.sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: {}, callerAuthority: 'present_user',
                authorization: { kind: 'session.write', sessionId: input.sessionId },
                machineAdmission: { actorAccountId, custodianAccountId: 'custodian-account', machineId, installationId,
                    role: 'use', encryptionMode: 'plain' },
            }, undefined, 'authenticated_home_socket') as { runs?: { runId: string }[] };
            listed[actorAccountId] = (result.runs ?? []).map(run => run.runId);
        }
        return listed;
    } finally {
        await registration.dispose();
    }
}

async function withHome<T>(run: (directory: string) => Promise<T>): Promise<T> {
    return await withTempDir('happier-scoped-run-observation-', async (directory) => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        reloadConfiguration();
        try { return await run(directory); } finally { vi.unstubAllEnvs(); reloadConfiguration(); }
    });
}

it('lists a scoped Session’s own requester Runs, never through the custodian Account settings', async () => {
    await withHome(async (directory) => {
        const listed = await listSessionRuns({
            directory, sessionId: 'scoped-session', scopedRequester: 'requester-account', actors: ['requester-account', 'other-account'],
            retained: [{ runId: 'requester-run', accountId: 'requester-account' }, { runId: 'other-run', accountId: 'other-account' },
                { runId: 'legacy-run' }],
        });
        // Each person sees only their own Run; the Run with no recorded requester stays hidden from both.
        expect(listed).toEqual({ 'requester-account': ['requester-run'], 'other-account': ['other-run'] });
    });
});

it('still lists the installed Account’s own Session Runs through its settings', async () => {
    await withHome(async (directory) => {
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (new URL(String(url)).pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
            return { status: 404, data: null };
        });
        const listed = await listSessionRuns({
            directory, sessionId: 'installed-session', actors: ['custodian-account'],
            retained: [{ runId: 'owner-run', accountId: 'custodian-account' }],
        });
        expect(listed['custodian-account']).toContain('owner-run');
    });
});
