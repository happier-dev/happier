import fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

// The native OS peer check is the boundary; local routing, caller admission,
// contributed Actions and the Session RPC handler all use their real owners.
vi.mock('@/subprocess/supervision/processCustody', async original => ({
    ...await original<typeof import('@/subprocess/supervision/processCustody')>(),
    resolveProcessCustodyPeerIdentityExecutable: () => '/fixture/peer-identity',
    observeLocalIpcPeerIdentity: async () => ({ pid: process.pid, uid: process.getuid?.() ?? null }),
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function runWorkflowReplayExecutionRunStart(scenario: Readonly<{
    actorAccountId: string;
    custodianAccountId: string;
    allowNativeAccountCredentials: boolean;
    registerSessionTarget: boolean;
    /** A stopped Session has no local host until its Resume spawns one. */
    sessionActive?: boolean;
    /** The approval profile the Workflow step runs with, chosen by a Team. */
    teamProfileId?: string;
}>) {
    const home = fastify();
    const homeUrl = 'http://workflow-replay-run-home.test';
    const sessionId = 'cmx33byei04oinjmcifdv4fr5';
    const machineId = 'workflow-replay-machine';
    const runId = 'd41e1c65-8488-40ba-aa2c-4de282ba0c76';
    const token = `h.${Buffer.from(JSON.stringify({ sub: 'owner', extras: { provenance: {
        v: 1, kind: 'terminal', authority: 'account_automation',
    } } })).toString('base64url')}.s`;
    const credentials = { token, encryption: null } as const;
    const session = createSessionRecordFixture({ id: sessionId, machineId, active: scenario.sessionActive ?? true, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId, path: '/repo', permissionMode: 'default' }) });
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    home.get(`/v2/sessions/${sessionId}`, async () => ({ session }));
    home.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, kind: 'persistent',
        managedMachineRef: null, active: true, revokedAt: null, replacedByMachineId: null } }));
    const artifacts = registerPlainArtifactRoutes(home, 'owner');
    if (scenario.teamProfileId) {
        const profile = { kind: 'approval-profile.v1' as const, profile: { name: 'Team', actions: { 'deployments.deploy': { enabled: false } } } };
        artifacts.seed(scenario.teamProfileId, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
            encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }));
    }
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ features: {}, capabilities: {} }), { status: 200 }));

    const plugin = definePlugin({
        id: 'example.workflow-review-launch',
        version: '1.0.0',
        entrypoints: { daemon: './daemon.mjs' },
        actions: {
            start: {
                title: 'Start workflow review',
                surfaces: ['agent', 'cli', 'plugin'],
                dangerLevel: 'safe',
                inputSchema: defineProtocolObject({}, { policy: 'closed' }),
                run: async (_input, context) => context.services.actions.execute('execution.run.start', {
                    sessionId,
                    intent: 'review',
                    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
                    instructions: 'Review the pinned PR',
                    permissionMode: 'read_only',
                    retentionPolicy: 'resumable',
                    runClass: 'bounded',
                    ioMode: 'streaming',
                }),
            },
        },
    });
    const capabilities = createCapabilitiesService({
        capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('No capability probes during start'); },
    });
    const admittedContexts: Array<Record<string, unknown> | undefined> = [];
    const requests: unknown[] = [];
    const runtime = await runWithServerHttpBaseUrl(homeUrl, () => createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        runtimeOptions: {
            scopedActionRuntime: {
                credentials,
                actionsSettingsProvider: createActionSettingsProvider({
                    getAccountSettings: () => ({ actionsSettingsV1: { v: 1, actions: {},
                        approvalWaivedSurfaces: { 'execution.run.start': ['plugin'] } } }),
                    allowEnvironmentOverride: false,
                }),
            },
            resolveCurrentMachineId: () => machineId,
            machineActionDirectTargetTransport: {
                machineId,
                invoke: async (method) => {
                    if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
                    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return null;
                    throw new Error(`Unexpected Machine method ${method}`);
                },
            },
        },
    }));
    const environment = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    environment.patch({ HAPPIER_HOME_DIR: runtime.happyHomeDir });
    reloadConfiguration();
    enableLocalSessionRpcCalls();
    const manager = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
        encryptionMode: 'plain', logger: () => {} });
    manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START, async (request, context) => {
        requests.push(request);
        admittedContexts.push(context?.localActionContext as Record<string, unknown> | undefined);
        return { runId: 'review-run-1', callId: 'review-call-1', sidechainId: 'review-call-1' };
    });
    const birth = await captureProcessBirthWitness(process.pid);
    const retire = scenario.registerSessionTarget
        ? await registerLocalSessionRpcTarget({
            sessionId,
            credentialToken: token,
            handleRequest: (request, context) => manager.handleRequest(request, undefined, 'local_session_channel', context),
            cancelRequest: requestId => manager.cancelTransportRequest(requestId),
            readTrustedCaller: async () => birth,
        })
        : async () => {};
    try {
        const action = { pluginId: plugin.manifest.id, localId: 'start' };
        const machineAdmission = {
            actorAccountId: scenario.actorAccountId,
            custodianAccountId: scenario.custodianAccountId,
            machineId,
            installationId: 'installation',
            role: 'manage' as const,
            encryptionMode: 'plain' as const,
        };
        const attribution = {
            serverId: 'home',
            accountId: scenario.actorAccountId,
            machineId,
            installationId: 'installation',
        };
        // Exact replay context shape produced by createDaemonExternalActionContributedApprovalReplay
        // + acquireWorkflowApprovalRequester for a Workflow Run read-only approval replay.
        const replayContext: RpcActionExecutorContext = {
            surface: 'agent',
            authority: 'account_automation',
            runtimeAccountId: scenario.actorAccountId,
            serverId: 'home',
            serverIdentityId: 'home',
            executionRunWorkflowRunId: runId,
            actionRequestId: `${runId}/step/0`,
            actionCaller: {
                kind: 'workflowRun',
                runId,
                authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
            },
            callerPermissionMode: 'read-only',
            ...(scenario.teamProfileId ? { approvalProfileId: scenario.teamProfileId, approvalProfileTeamOrGroupDerived: true } : {}),
            machineAdmission,
            admittedHostWorkflowRequester: machineAdmission,
            requesterWorkAttributionV1: attribution,
            requesterSessionBootstrap: {
                credentials: { token: `h.${Buffer.from(JSON.stringify({ sub: scenario.actorAccountId })).toString('base64url')}.private-requester-secret-token`, encryption: null },
                allowNativeAccountCredentials: scenario.allowNativeAccountCredentials,
                attribution,
            } as unknown as NonNullable<RpcActionExecutorContext['requesterSessionBootstrap']>,
            verifyMachineAdmissionCurrent: async () => true,
        };
        const approvalContext: ActionExecutorContext = {
            ...replayContext,
            hostReviewedChild: createHostReviewedChildPortV1({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action, input: {} },
                context: replayContext,
                reviewAdmitted: true,
            }),
        };
        const result = await runWithServerHttpBaseUrl(homeUrl, () => runtime.registry.targetActionInvocations!.invoke({
            ...action,
            input: {},
            surface: 'agent',
            invocationSurface: 'agent',
            initiatingActionCaller: replayContext.actionCaller,
            approvalContext,
        }));
        return { result, admittedContexts, requests };
    } finally {
        await retire();
        environment.restore();
        reloadConfiguration();
        try { await runtime.dispose(); } finally { restoreHttp(); await home.close(); }
    }
}

it('dispatches direct local execution.run.start for a same-Machine active Session under a Workflow read-only approval replay without leaking private requester context over IPC', async () => {
    const { result, admittedContexts } = await runWorkflowReplayExecutionRunStart({
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        allowNativeAccountCredentials: true,
        registerSessionTarget: true,
    });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'executed', value: { runId: 'review-run-1' } });
    expect(admittedContexts).toHaveLength(1);
    expect(admittedContexts[0]).toMatchObject({
        callerPermissionMode: 'read-only',
        authority: 'account_automation',
    });
    // Private in-process reviewedChildActionContext / requesterSessionBootstrap must never cross IPC.
    expect(admittedContexts[0]).not.toHaveProperty('reviewedChildActionContext');
    expect(JSON.stringify(admittedContexts[0])).not.toContain('private-requester-secret-token');
});

it('fails closed with execution_run_target_unavailable when the target Session local RPC route is genuinely unavailable', async () => {
    const { result, admittedContexts } = await runWorkflowReplayExecutionRunStart({
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        allowNativeAccountCredentials: true,
        registerSessionTarget: false,
    });
    expect(result).toMatchObject({
        status: 'failed',
        code: 'execution_run_target_unavailable',
        data: { details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } },
    });
    expect(admittedContexts).toEqual([]);
});

it('refuses a guest\'s Workflow replay that brought no sign-in of the guest', async () => {
    const { result, admittedContexts } = await runWorkflowReplayExecutionRunStart({
        actorAccountId: 'guest',
        custodianAccountId: 'owner',
        allowNativeAccountCredentials: false,
        registerSessionTarget: true,
    });
    expect(result).toMatchObject({
        status: 'failed',
        code: 'requester_account_material_unavailable',
        data: { details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } },
    });
    expect(admittedContexts).toEqual([]);
});

it('resumes a stopped Session before it asks for that Session\'s local route', async () => {
    const { result, admittedContexts } = await runWorkflowReplayExecutionRunStart({
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        allowNativeAccountCredentials: true,
        registerSessionTarget: false,
        sessionActive: false,
    });
    // The route exists only once Resume has spawned the Session's host, so Resume decides first.
    expect(result, JSON.stringify(result)).toMatchObject({
        status: 'failed',
        code: 'execution_run_target_unavailable',
        data: { details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, reason: 'session_resume_failed' } },
    });
    expect(admittedContexts).toEqual([]);
});

it('hands an attached Session the profile its Workflow step inherited, and who chose it, outside the request', async () => {
    const { result, admittedContexts, requests } = await runWorkflowReplayExecutionRunStart({
        actorAccountId: 'owner',
        custodianAccountId: 'owner',
        allowNativeAccountCredentials: true,
        registerSessionTarget: true,
        teamProfileId: 'team-profile',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'executed', value: { runId: 'review-run-1' } });
    expect(admittedContexts).toEqual([expect.objectContaining({
        approvalProfileId: 'team-profile', approvalProfileTeamOrGroupDerived: true,
        // The Session's host must not ask again for a Start that is already decided.
        bypassApprovals: true,
    })]);
    // Inside the request it would read as the step's own choice.
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty('approvalProfileId');
});
