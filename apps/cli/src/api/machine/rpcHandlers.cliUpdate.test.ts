import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SYSTEM_TASK_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createProtocolSystemTasksRunnerAdapter } from '@/capabilities/registry/toolSystemTasks';
import * as liveSystemTasksRunner from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '../rpc/types';
import { registerMachineCliUpdateRpcHandler } from './rpcHandlers.cliUpdate';

it('enforces Manage at the capability owner for both machines.cli.updateRemote and capabilities.invoke cli.update.v1', async () => {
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
    const runnerAdapter = createProtocolSystemTasksRunnerAdapter({
        start, wait: async ({ taskId }) => ({ protocolVersion: 1, taskId, ...terminalResult }),
        poll: async () => ({ events: [], nextCursor: 0, pendingPrompt: null, result: null }),
        respond: async () => undefined,
    }, { createTaskId: () => 'remote-cli-task' });
    const liveRunnerSpy = vi.spyOn(liveSystemTasksRunner, 'getLiveSystemTasksRunnerAdapter')
        .mockReturnValue(runnerAdapter as ReturnType<typeof liveSystemTasksRunner.getLiveSystemTasksRunnerAdapter>);
    // Exercise the real capabilities.invoke + effect classification path. Default
    // filesystemEffectAdmission refuses non-custodian requester IO, so Manage
    // cli.update.v1 succeeds only when classified as machine_install.
    const hostCapabilities = registerCapabilitiesHandlers(manager, {
        filesystemEffectAdmission: createFilesystemEffectAdmission(),
    });
    registerMachineCliUpdateRpcHandler(manager, hostCapabilities.invokeRpc);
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
        const useIngress: RpcHandlerContext = { ...ingress, machineAdmission: { ...admission, role: 'use' } };
        const daemonPlacedUseIngress: RpcHandlerContext = {
            ...ingress,
            machineAdmission: { ...admission, actorAccountId: admission.custodianAccountId, role: 'use' },
        };
        for (const candidateIngress of [useIngress, daemonPlacedUseIngress]) {
            const directUseStart = await manager.invokeLocal(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'tool.systemTasks',
                method: 'start',
                params: { spec: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, kind: 'cli.update.v1', params: {} } },
            }, { rpcContext: candidateIngress });
            expect(directUseStart).toMatchObject({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN } });
            const directUseWait = await manager.invokeLocal(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'tool.systemTasks',
                method: 'wait',
                params: { taskId: 'remote-cli-task' },
            }, { rpcContext: candidateIngress });
            expect(directUseWait).toMatchObject({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN } });
        }

        ingress = useIngress;
        await expect(run()).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        ingress = { ...ingress, machineAdmission: { ...admission, machineId: 'other' } };
        await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'machine_target_mismatch' });
        expect(start).not.toHaveBeenCalled();
    } finally {
        transport.mockRestore();
        liveRunnerSpy.mockRestore();
    }
});
