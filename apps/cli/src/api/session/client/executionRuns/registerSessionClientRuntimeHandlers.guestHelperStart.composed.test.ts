import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { AdmittedRestrictedSessionRunStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

const [accountId, machineId, homeId, sessionId] = ['guest-account', 'owner-machine', 'home', 'guest-session'];
const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
const admittedRestrictedSessionRunStart = {
    sessionId, accountId, targetKey: readBackendTargetKeyV2(backendTarget)!,
    agentStartAdmission: { workDepth: 1, workspaceWrites: 'deny' },
} as const satisfies AdmittedRestrictedSessionRunStartV1;

/** A guest's Session as it runs on somebody's computer: the computer's sign-in, no sign-in and no settings of the guest. */
async function startHelper(
    answer: (request: AgentRuntimeDaemonServiceRequestV1) => unknown,
    childSelection?: 'agentDefault',
): Promise<unknown> {
    return await withTempDir('happier-guest-helper-start-', async (directory) => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        reloadConfiguration();
        // The background program holds what the guest brought along; that process is the boundary.
        const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
            execute: async () => { throw new Error('Unexpected daemon Action'); },
            dispatchService: async request => answer(request) });
        const metadata = createTestMetadata({ path: directory, machineId });
        const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
            encryptionMode: 'plain', logger: () => {} });
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
        const environment = { ...process.env };
        const registration = hostedSessionScope.run({ sessionId, environment, termination: undefined,
            runtimeConfiguration: new SessionRuntimeConfiguration(environment),
        }, () => registerSessionClientRuntimeHandlers({
            rpcHandlerManager: rpc, sessionId, serverId: homeId, serverUrl: 'http://127.0.0.1:1', localMachineId: machineId,
            token: `header.${Buffer.from(JSON.stringify({ sub: 'owner-account' })).toString('base64url')}.signature`,
            runtimePrincipalAccountId: accountId,
            session: { sessionId, getServerIdentityId: () => homeId, setExecutionRunWorkerUpdateSource: () => {} } as never,
            metadata, metadataPath: directory, getSessionMetadata: () => metadata,
            readOwnerAccountCredentials: async () => null,
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }) },
            enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
            enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
            sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
            getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
            persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        }));
        try {
            return await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
                sessionId, intent: 'delegate', backendTarget, childSelection, instructions: 'Do this',
                permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            }, { localActionContext: {
                surface: 'agent', authority: 'account_automation', actionRequestId: 'helper-request',
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                admittedRestrictedSessionRunStart, agentStartWorkDepth: 0, agentStartWorkspaceWrites: 'allow',
            } });
        } finally {
            await registration.disposeExecutionRuns();
            await registration.dispose();
            await daemon.close();
            vi.unstubAllEnvs();
            reloadConfiguration();
        }
    });
}

it.each([undefined, 'agentDefault'] as const)('asks for a choice when a guest has no lent default (%s)', async (selection) => {
    const demands: unknown[] = [];
    const started = await startHelper((request) => {
        if (request.operation.kind === 'admitted_facts.read') demands.push(request.operation.demand);
        // The guest brought no AI account for this Agent, so the answer shows that their own choices decided.
        return { ok: true, result: { kind: 'admitted_facts', facts: { kind: 'execution_run_settings',
            settings: projectProtectedSessionRunSettings({ settings: accountSettingsParse({}), settingsWithheld: true }) } } };
    }, selection);
    expect(started).toMatchObject({ ok: false, errorCode: 'execution_run_child_choice_required' });
    expect(demands).toEqual([{ kind: 'execution_run_settings', admittedRestrictedSessionRunStart }]);
});

it('says why when this computer no longer lets the guest’s Session start one', async () => {
    const started = await startHelper(() => ({ ok: false,
        error: { code: 'guest_helper_not_admitted', message: 'The Session was replaced', retryable: false } }));
    expect(started).toMatchObject({ ok: false, errorCode: 'guest_helper_not_admitted' });
});
