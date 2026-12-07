import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createSystemTasksCapability, createProtocolSystemTasksRunnerAdapter } from '@/capabilities/registry/toolSystemTasks';
import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '../rpc/types';
import { registerMachineCliUpdateRpcHandler } from './rpcHandlers.cliUpdate';

it('runs the exact daemon task for a Manage Agent request and preserves the updater refusal', async () => {
    const actionId = MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const executor = createActionExecutor(createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'plain',
        ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://updates-home.test' }));
    const settings = setActionApprovalOverride({ settings: normalizeActionsSettingsV1({}), actionId, surface: 'agent', approvalRequired: false });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, serverId: 'home',
        externalActionTarget: { kind: 'machine' as const, machineId: 'target' }, actionsSettings: settings };
    const admission = { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: 'target',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' } as const;
    let ingress: RpcHandlerContext = { callerAuthority: 'account_automation', signal: new AbortController().signal,
        machineAdmission: admission, verifyMachineAdmissionCurrent: async () => true };
    const manager = new RpcHandlerManager({ scopePrefix: 'target', encryptionMode: 'plain',
        // The network fixture supplies Home's already-admitted Machine context.
        authorizeRequest: async () => ({ ok: true }),
    });
    // The System Task runner is the boundary for launching the detached updater.
    const start = vi.fn(async ({ taskId }: { taskId: string }) => ({ taskId }));
    let terminalResult: { ok: true; data: { started: true } } | { ok: false; error: { code: string; message: string } } =
        { ok: true, data: { started: true } };
    const capability = createSystemTasksCapability(createProtocolSystemTasksRunnerAdapter({
        start, wait: async ({ taskId }) => ({ protocolVersion: 1, taskId, ...terminalResult }),
        poll: async () => undefined, respond: async () => undefined,
    }, { createTaskId: () => 'remote-cli-task' }));
    registerMachineCliUpdateRpcHandler(manager, request => capability.invoke!(request));
    const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
        expect(request.machineId).toBe('target');
        expect(request.method).toBe(RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE);
        return manager.invokeLocal(request.method, request.request, { rpcContext: ingress });
    });
    try {
        const run = () => executor.execute(actionId, { serverId: 'home', machineId: 'target' }, context);
        const accepted = await run();
        expect(accepted, accepted.ok ? undefined : JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(start).toHaveBeenLastCalledWith({ taskId: 'remote-cli-task', kind: 'cli.update.v1', params: {} });
        terminalResult = { ok: false, error: { code: 'cli_update_in_progress', message: 'Another update owns the install locks' } };
        await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'cli_update_in_progress' });

        start.mockClear();
        ingress = { ...ingress, machineAdmission: { ...admission, role: 'use' } };
        await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'machine_access_denied' });
        ingress = { ...ingress, machineAdmission: { ...admission, machineId: 'other' } };
        await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'machine_target_mismatch' });
        expect(start).not.toHaveBeenCalled();
    } finally {
        transport.mockRestore();
    }
});
