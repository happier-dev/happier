import { readdir } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { projectRequesterRolesV1, RequesterRolesV1Schema } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import type { RunnerAdmittedFacts, RunnerAdmittedFactsDemand } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { readAdmittedRoleOverrides } from '@/daemon/agentRuntime/readAdmittedRoleOverrides';
import { readAdmittedRoleSources } from '@/daemon/agentRuntime/readAdmittedRoleSources';
import { createRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV, requesterSessionReviewKeyDirectory } from '@/daemon/sessionEncryption/requesterSessionCustody';
import { withRunStartHandoverForSession } from '@/daemon/sessionEncryption/reviewRunKeyHandover';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createAdmittedRoleOverridesSource } from '@/session/roles/admittedRoleOverrides';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

afterEach(() => { vi.unstubAllEnvs(); reloadConfiguration(); });

// The runner of a guest's Session can't open their Account; the background program there answers from what their start brought.
async function withGuestRunner(overrides: AccountRoleOverridesReadV1,
    use: (runner: Readonly<{ rpc: RpcHandlerManager; sessionId: string; staged: unknown[]; custodyPath?: string }>) => Promise<void>,
    runningTurn?: Readonly<{ turnId: string; workDepth: number }>, handover = false): Promise<void> {
    await withTempDir('happier-guest-role-', async (directory) => {
        vi.stubEnv('HAPPIER_HOME_DIR', directory);
        vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
        reloadConfiguration();
        const [accountId, machineId, homeId, sessionId] = ['guest-account', 'owner-machine', 'home', 'guest-session'];
        const serverUrl = 'http://127.0.0.1:1';
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        const backendTarget = { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const;
        const staged: unknown[] = [];
        const metadata = createTestMetadata({ path: directory, machineId, flavor: 'codex' });
        const settings = accountSettingsParse(runningTurn ? { workDepthLimit: 4 } : {});
        const startRoles = RequesterRolesV1Schema.parse(JSON.parse(JSON.stringify(projectRequesterRolesV1({ overrides,
            inventory: { status: 'ready', diagnostics: [], entries: [{ roleId: 'own-scout', shared: false, viewOnly: false, migratedFromV0_2: false,
                role: RoleArtifactV1Schema.parse({ ...BUILT_IN_ROLES_V1.scout, name: 'Own Scout' }) },
            { roleId: 'own-guide', shared: false, viewOnly: false, migratedFromV0_2: false, role: RoleArtifactV1Schema.parse({ ...BUILT_IN_ROLES_V1.scout,
                name: 'Own Guide', instructions: [{ kind: 'reference', id: 'guide', scope: 'user_prompt', enabled: true,
                    ref: { kind: 'doc', artifactId: 'library-document' } }] }) }] } }))));
        // The computer's background program is another process. Its Role answer is the real one.
        const authority = await createSessionDaemonAuthorityFixture({ sessionId, dispatchService: async ({ operation }) =>
            operation.kind === 'agent_start.policy.read'
                ? { ok: true, result: { kind: 'agent_start.policy', policy: projectRequesterAgentStartPolicyV1(settings) } }
                : { ok: false, error: { code: 'no_agents_installed', message: operation.kind } },
            execute: async () => { throw new Error('Unexpected Action'); } });
        const readAdmittedFacts = async (demand: RunnerAdmittedFactsDemand): Promise<RunnerAdmittedFacts> => {
            if (demand.kind === 'execution_run_settings') return { kind: demand.kind,
                settings: projectProtectedSessionRunSettings({ settings, settingsWithheld: true, rolesLeftOut: startRoles.leftOut }) };
            const input = { sessionId, startRoles, isCurrent: async () => true, bootstrap: {
                attribution: { accountId }, settingsWithheld: true, isCurrent: async () => true } as never };
            if (demand.kind !== 'role_overrides' && demand.kind !== 'role_sources') throw new Error(`Unexpected demand ${demand.kind}`);
            const answer = demand.kind === 'role_overrides' ? await readAdmittedRoleOverrides(input)
                : await readAdmittedRoleSources({ ...input, roleIds: demand.roleIds });
            if (!answer.ok || answer.result.kind !== 'admitted_facts') throw new Error('Missing Role answer');
            return answer.result.facts;
        };
        const roles = createAdmittedRoleOverridesSource(readAdmittedFacts, accountId);
        const readAppliedChildSelection = async () => ({ status: 'applied', backendTarget, modelId: 'gpt-6.1-terra', connectedServices: null }) as const;
        const roleContext = createSessionRoleContext({ readMetadata: () => metadata, readOrganization: async () => ({}),
            readRoleSources: createRoleSourceReader({ readAdmittedAccountSources: async (_signal, options) => {
                const facts = await readAdmittedFacts({ kind: 'role_sources', ...(options?.roleIds ? { roleIds: [...options.roleIds] } : {}) });
                if (facts.kind !== 'role_sources') throw new Error('Missing Role sources');
                return facts.inventory;
            } }), readOperationContext: () => undefined,
            readAccountRoleOverrides: roles.read, prepareAccountRoleOverrides: roles.prepare,
            readDefaultEngine: () => ({ agentTargetKey: buildBackendTargetKeyV2(backendTarget) }), readAppliedChildSelection });
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
        const custody = handover ? await createRequesterSessionCredentialCustody({
            happyHomeDir: directory, sessionId, attribution: { serverId: homeId, accountId, machineId, installationId: 'installation' }, credentials,
        }) : undefined;
        const environment = { ...process.env, ...(custody ? {
            [REQUESTER_SESSION_CREDENTIAL_FILE_ENV]: custody.path, [REQUESTER_SESSION_ID_ENV]: sessionId,
        } : {}) };
        const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain',
            authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId, serverUrl,
                isClosed: () => false, readHomeServerIdentityId: () => homeId }), logger: () => {} });
        const { parent, registration } = hostedSessionScope.run({
            sessionId, environment, termination: undefined, runtimeConfiguration: new SessionRuntimeConfiguration(environment),
            protectedRequesterLaunch: { projection: { accountId, sessionId, serverId: homeId, versionFloor: 0 } },
        }, () => {
            const socket = createApiSessionSocketStub();
            const parent = new ApiSessionClient(credentials.token, createPlainSessionFixture({ id: sessionId, metadata, workDepth: 0 }), {
                metadataAuthority: { kind: 'owner', credentials }, transport: { serverId: homeId, serverUrl,
                    createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) } });
            return { parent, registration: registerSessionClientRuntimeHandlers({
                rpcHandlerManager: rpc, sessionId, serverId: homeId, serverUrl, localMachineId: machineId, token: credentials.token,
                session: applyRunnerMcpSessionContext(parent, { getSessionRoleContext: () => roleContext, getBackendTarget: () => backendTarget,
                    ...(runningTurn ? { getActiveTurnPermissionWitness: () => runningTurn } : {}) }),
                metadata, metadataPath: directory, getSessionMetadata: () => metadata, readOwnerAccountCredentials: async () => credentials,
                sessionRuntimeControls: { readAppliedChildSelection, resolveAccountSettingsSnapshot: Object.assign(unexpected, { readAdmittedFacts }) as never },
                enqueueRegisteredSessionStateFieldMutation: async (mutation: unknown) => { staged.push(mutation); },
                enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
                enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
                sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
                getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
                persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
            }) };
        });
        try { await use({ rpc, sessionId, staged, custodyPath: custody?.path }); }
        finally {
            await registration.dispose();
            await parent.close();
            await authority.close();
        }
    });
}

const delegate = { intent: 'delegate', instructions: 'Look around.' } as const;
const review = { intent: 'review', instructions: 'Read it.' } as const;
it.each([
    { asks: 'the built-in Scout of a guest who never changed a Role', start: { ...delegate, roleId: 'scout' },
        overrides: { status: 'ready', overrides: {} }, reaches: 'no_agents_installed' },
    { asks: 'a Role the guest made', start: { ...delegate, roleId: 'own-scout' }, overrides: { status: 'ready', overrides: {} }, reaches: 'no_agents_installed' },
    { asks: 'a Review by a Reviewer the guest changed', start: { ...review, roleId: 'reviewer' },
        overrides: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer', workspaceWrites: 'deny' } } }, reaches: 'no_agents_installed' },
    { asks: 'a Role when the start could not read the guest’s', start: { ...delegate, roleId: 'scout' },
        overrides: { status: 'unavailable', reason: 'unreachable' }, reaches: 'target_unavailable' },
] satisfies ReadonlyArray<{ asks: string; start: object; overrides: AccountRoleOverridesReadV1; reaches: string }>)(
'starts a Run with a Role in a guest’s Session: $asks', async ({ start, overrides, reaches }) => {
    await withGuestRunner(overrides, async ({ rpc, sessionId }) => {
        // Past Role preparation the start reaches the Run host, which has no installed Agents here.
        const params = { ...start, backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } as const;
        const request = { method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, params,
            authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } } as const;
        expect(await rpc.handleRequest({ ...request, callerAuthority: 'present_user' }, undefined, 'authenticated_home_socket'))
            .toMatchObject({ ok: false, errorCode: reaches });
        // The computer's background program hands over what the guest's App or command line asked it for. No turn runs here meanwhile.
        for (const surface of ['ui', 'cli'] as const) {
            expect(await rpc.handleRequest({ ...request, callerAuthority: 'account_automation' }, undefined, 'local_session_channel',
                { surface, authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true }))
                .toMatchObject({ ok: false, errorCode: reaches });
        }
    });
});

// The App starts with the second method when the start names a model.
it.each([SESSION_RPC_METHODS.EXECUTION_RUN_START, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1])(
'says which Role of the guest stayed behind, and why: %s', async (method) => {
    await withGuestRunner({ status: 'ready', overrides: {} }, async ({ rpc, sessionId }) => {
        const start = { ...delegate, roleId: 'own-guide', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } as const;
        const answer = await rpc.handleRequest({ method: `${sessionId}:${method}`,
            params: method === SESSION_RPC_METHODS.EXECUTION_RUN_START ? start : { runId: null, resume: false, start },
            authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' }, callerAuthority: 'present_user',
        }, undefined, 'authenticated_home_socket');
        expect(answer).toMatchObject({ ok: false, errorCode: 'role_target_unavailable',
            details: { executionRunStart: { runCreation: 'noRunCreated' },
                roleLeftOut: { roleId: 'own-guide', name: 'Own Guide', reason: 'library_document' } } });
    });
});

// An Agent can run the same command in its shell. Nothing in the request tells it from the person's, so the running turn decides.
it.each(['ui', 'cli', 'rpc'] as const)('counts a start handed over from %s during a turn as that turn’s work', async (surface) => {
    await withGuestRunner({ status: 'ready', overrides: {} }, async ({ rpc, sessionId }) => {
        const answer = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
            params: { ...delegate, roleId: 'scout', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
            authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' }, callerAuthority: 'account_automation',
        }, undefined, 'local_session_channel', { surface, authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true });
        expect(answer).toMatchObject({ ok: false, errorCode: 'work_depth_exceeded' });
    }, { turnId: 'deep-turn', workDepth: 50 });
});

it('leaves the person’s start environment for their request when the Session Agent starts a Run', async () => {
    await withGuestRunner({ status: 'ready', overrides: {} }, async ({ rpc, sessionId, custodyPath }) => {
        if (!custodyPath) throw new Error('Missing Session custody');
        const requestId = 'person-start';
        const handoverDirectory = requesterSessionReviewKeyDirectory(custodyPath, sessionId);
        await withRunStartHandoverForSession({ serverId: 'home', sessionId, requesterAccountId: 'guest-account', requestId,
            startEnvironment: { selection: { profileId: 'own-preset' }, values: { AGENT_KEY: 'guest-test-value' } },
        }, async () => {
            const files = await readdir(handoverDirectory);
            expect(files).toHaveLength(1);
            const request = { method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
                params: { ...delegate, roleId: 'scout', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
                authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
            } as const;
            const answer = await rpc.handleRequest({ ...request, callerAuthority: 'account_automation' },
                undefined, 'local_session_channel', { surface: 'agent', authority: 'account_automation', actionRequestId: requestId });
            expect(answer).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            expect(await readdir(handoverDirectory)).toEqual(files);
            await rpc.handleRequest({ ...request, callerAuthority: 'account_automation' }, undefined, 'local_session_channel',
                { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' },
                    bypassApprovals: true, actionRequestId: requestId });
            expect(await readdir(handoverDirectory)).toEqual([]);
        });
    }, undefined, true);
});

// Home says who pressed. The sign-in their start lent this Session doesn't.
it.each([
    { who: 'the guest', callerAuthority: 'present_user', answers: { updated: true }, saves: 1 },
    { who: 'an unnamed caller', callerAuthority: 'account_automation', answers: { ok: false }, saves: 0 },
] as const)('changes the Role of a guest’s running Session for $who', async ({ callerAuthority, answers, saves }) => {
    await withGuestRunner({ status: 'ready', overrides: {} }, async ({ rpc, sessionId, staged }) => {
        expect(await rpc.handleRequest({
            method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_ROLE_SET}`, callerAuthority, params: { sessionId, roleId: 'builder' },
            authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
        }, undefined, 'authenticated_home_socket')).toMatchObject(answers);
        expect(staged).toHaveLength(saves);
        if (saves) expect(staged[0]).toMatchObject({ fieldId: 'intent.role', op: { kind: 'set', value: 'builder' }, source: 'ui' });
    });
});

// Nothing forbids this Session to write, so a program working for the guest may choose a Role that writes too.
it('lets the guest’s own automation choose a Role that writes', async () => {
    await withGuestRunner({ status: 'ready', overrides: {} }, async ({ rpc, sessionId, staged }) => {
        expect(await rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_ROLE_SET, { sessionId, roleId: 'builder' }, {
            localActionContext: { authority: 'account_automation', actionCaller: { kind: 'host' } },
        })).toMatchObject({ updated: true });
        expect(staged).toMatchObject([{ fieldId: 'intent.role', source: 'runtime' }]);
    });
});
