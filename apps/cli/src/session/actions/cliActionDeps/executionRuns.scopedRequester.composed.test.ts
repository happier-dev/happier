import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import axios from 'axios';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, EXECUTION_RUN_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { readRunRequesterAuthorization, retainScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createDeferred } from '@/testkit/async/deferred';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>()));

let vendor: ReturnType<typeof createTestExecutionRunHostRuntime> | undefined;
vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
    createExecutionRunBridgeRuntime: () => {
        if (!vendor) throw new Error('The saved Run should not start a vendor process');
        return vendor;
    },
}));

it('reads the scoped requester’s saved Run without Account keys and refuses somebody else’s Run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-scoped-detached-run-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const serverId = 'home';
    const machineId = 'machine';
    const installationId = 'installation';
    const manager = new ExecutionRunHostBridge({ parentProvider: 'daemon.executionRuns', cwd: directory,
        sendAcp: async () => {}, runtimeAccountId: 'owner', machineId });
    try {
        for (const accountId of ['owner', 'guest']) {
            await retainExecutionRunState({
                runId: `${accountId}-run`, callId: `${accountId}-call`, sidechainId: `${accountId}-sidechain`, sessionId: null,
                depth: 0, intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                instructions: 'Draft a reply.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
                ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                requesterWorkAttributionV1: { serverId, accountId, machineId, installationId },
            });
        }
        // Home has already verified the physical-Machine invocation. Account content custody is withheld.
        const signed = retainVerifiedExternalActionRequester({ isCurrent: async () => true,
            authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-invocation', binding: {
                actionId: EXECUTION_RUN_GET_ACTION_ID_V1, authentication: { kind: 'account', tokenEpoch: 0 },
                accountEncryptionMode: 'e2ee', accountId: 'guest', custodianAccountId: 'owner', restrictedTarget: true,
                serverIdentityId: 'srv_home', machineId, installationId, admittedMachineRole: 'use',
                requestId: 'scoped-read', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
            } }) });
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain' });
        registerExecutionRunActionRpcHandlers(rpc, { executor: createExecutionRunRpcActionExecutor({ manager,
            context: { sessionId: null, cwd: directory, serverId, runtimeAccountId: 'owner' },
            policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true }),
            defaultSessionId: null, machineId, serverId, runtimeAccountId: 'owner' });
        const token = 'guest';
        const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
            encryptionUnavailable: { ok: false, errorCode: 'client_required', error: 'Account keys are withheld from this call' } },
            sessionId: '', mode: 'plain', ctx: null, serverId, externalActionMachineInstallationId: installationId,
            machineActionDirectTargetTransport: {
                machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options),
            } });
        const get = (runId: string) => deps.executionRunGet!(null, { runId }, { serverId,
            targetMachineId: machineId, authority: 'present_user', externalActionExecutionAuthorization: signed });
        await expect(get('guest-run')).resolves.toMatchObject({ run: { runId: 'guest-run', status: 'succeeded' } });
        await expect(get('owner-run')).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    } finally {
        await manager.dispose();
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
    }
});

it.each(['plain', 'e2ee'] as const)('uses the Team defaults and keeps Start, Send, and Stop in the scoped requester’s custody (%s)', async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-scoped-detached-live-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const serverId = 'home';
    const machineId = 'machine';
    const installationId = 'installation';
    const [accountId, custodianAccountId] = ['guest', 'machine-owner'];
    const attribution = { serverId, machineId, installationId, accountId };
    const registry = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    const laterInput = createDeferred<string>();
    const manager = new ExecutionRunHostBridge({ parentProvider: 'daemon.executionRuns', cwd: directory,
        sendAcp: async () => {}, runtimeAccountId: custodianAccountId, machineId,
        resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId }),
    });
    vendor = createTestExecutionRunHostRuntime({
        onSendPrompt: (_runtimeId, prompt) => {
            if (prompt.includes('Retain these details')) laterInput.resolve(prompt);
            if (prompt.includes('Name the colour')) vendor!.emitMessage({ type: 'model-output', fullText: '{"answer":"The colour is blue."}' });
        },
    });
    // Home refuses such a Run every read that prepares a Session.
    const homeReads: string[] = [];
    const refuse = async (url: string) => {
        homeReads.push(url);
        throw new axios.AxiosError('Refused', undefined, undefined, undefined, { status: 401, data: {} } as never);
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(refuse);
    const post = vi.spyOn(axios, 'post').mockImplementation(refuse);
    try {
        const signal = new AbortController().signal;
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain' });
        registerExecutionRunActionRpcHandlers(rpc, { executor: createExecutionRunRpcActionExecutor({ manager,
            context: { sessionId: null, cwd: directory, serverId, machineId, runtimeAccountId: custodianAccountId,
                resolveProjectLaunchContext: async context => {
                    const requester = readRunRequesterAuthorization({
                        callerInputAuthorization: context.callerInputAuthorization, localActionContext: context,
                    });
                    return requester ? {
                        ingress: { signal, callerInputAuthorization: requester },
                        isCurrent: () => !signal.aborted,
                        resolveRuntime: async () => { throw new Error('The vendor boundary must own the process'); },
                    } : null;
                },
            },
            policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true }),
            defaultSessionId: null, machineId, serverId, runtimeAccountId: custodianAccountId });
        const deps = createCliActionDeps({ token: 'requester', sessionId: '', mode: 'plain', ctx: null, serverId,
            externalActionMachineInstallationId: installationId,
            machineActionDirectTargetTransport: {
                machineId, invoke: (method, request, options) => rpc.invokeLocal(method, request, options),
            } });
        const options = (actionId: string) => {
            const actionRequestId = `signed-${actionId}`;
            const authorization = retainVerifiedExternalActionRequester({ isCurrent: async () => true,
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-invocation', binding: {
                    actionId, authentication: { kind: 'account', tokenEpoch: 0 },
                    accountEncryptionMode: mode, accountId, custodianAccountId, restrictedTarget: true,
                    serverIdentityId: 'srv_home', machineId, installationId, admittedMachineRole: 'use',
                    requestId: actionRequestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
                } }) });
            return { signal, serverId, targetMachineId: machineId, actionRequestId, authority: 'present_user' as const,
                externalActionExecutionAuthorization: authorization };
        };
        const start = options(EXECUTION_RUN_START_ACTION_ID_V1);
        const selectedAccount = { v: 2 as const, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'requested-profile' },
        } };
        const signIns = { defaultsByAgentTargetKey: { 'agent:happier.agent.codex/codex': selectedAccount }, accounts: [{
            account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'requested-profile' },
            content: { kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: `csr_${'a'.repeat(22)}`,
                payload: { v: 1 as const, values: { accessToken: 'fixture-sign-in' } } },
        }] };
        const agentKey = 'agent:happier.agent.codex/codex';
        const defaults = {
            primaryTeamId: 'team',
            teamDefaults: { team: {
                approvalProfileId: 'builtin:read_only',
                modelByAgentTargetKey: { [agentKey]: { v: 1 as const, updatedAt: 1,
                    ref: { agentTargetKey: agentKey, providerConnectionId: null, modelId: 'team-model' } } },
            }, groups: {} },
        };
        const preparedStart = { ...signIns, managedDefaults: defaults };
        retainScopedRunSignIns(start.externalActionExecutionAuthorization, preparedStart);
        const result = await deps.executionRunStart(null, {
            intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            instructions: 'Draft a reply.', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'streaming',
        }, start);
        expect(result).toMatchObject({ runId: expect.any(String) });
        const { runId } = result as { runId: string };
        expect(manager.get(runId)).toMatchObject({ approvalProfileId: 'builtin:read_only', approvalProfileTeamOrGroupDerived: true,
            permissionMode: 'read_only', launch: { connectedServicesSelection: selectedAccount, modelId: 'team-model' } });
        const requester = await manager.captureRequester(runId);
        expect(requester).toMatchObject({ attribution, runSignIns: signIns });
        expect(requester?.bootstrap).toBeUndefined();
        await expect(deps.detachedExecutionRunSend(null, {
            sessionId: null, runId, message: 'Retain these details.',
        }, options(EXECUTION_RUN_SEND_ACTION_ID_V1))).resolves.toMatchObject({ ok: true });
        await expect(laterInput.promise).resolves.toContain('Retain these details.');
        await expect(deps.executionRunStop!(null, { runId }, options(EXECUTION_RUN_STOP_ACTION_ID_V1)))
            .resolves.toMatchObject({ ok: true, status: 'cancelled' });
        await expect(manager.captureRequester(runId)).resolves.toBeNull();

        const question = options(EXECUTION_RUN_START_ACTION_ID_V1);
        retainScopedRunSignIns(question.externalActionExecutionAuthorization, preparedStart);
        const asked = await deps.executionRunStart(null, { intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            instructions: 'Name the colour.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        }, question) as { runId: string };
        expect(asked, JSON.stringify(asked)).toMatchObject({ runId: expect.any(String) });
        await manager.waitForTerminal(asked.runId);
        const answered = await deps.executionRunGet!(null, { runId: asked.runId, includeStructured: true }, options(EXECUTION_RUN_GET_ACTION_ID_V1));
        expect(answered).toMatchObject({ run: { runId: asked.runId, status: 'succeeded' } });
        expect(JSON.stringify(answered)).toContain('The colour is blue.');
        expect(homeReads.filter(url => url.includes('/v2/sessions'))).toEqual([]);
    } finally {
        get.mockRestore();
        post.mockRestore();
        await manager.dispose();
        await registry.dispose();
        vendor = undefined;
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
    }
});
