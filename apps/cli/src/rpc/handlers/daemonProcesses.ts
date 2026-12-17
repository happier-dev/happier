import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import type { MachineProcessesView } from '@/daemon/processes/view/createMachineProcessesView';
import { MachineProcessesListInputV1Schema, MachineProcessesGetInputV1Schema,
    MachineProcessesCheckInputV1Schema, MachineProcessesWatchInputV1Schema, MachineProcessesScopedWatchInputV1Schema,
    MachineProcessesKillInputV1Schema, MachineProcessesStopInputV1Schema, MachineProcessesCleanUpInputV1Schema,
    MachineProcessesStartAgainInputV1Schema, type MachineProcessesKillInputV1, type MachineProcessesStopInputV1,
    type MachineProcessesCleanUpInputV1, type MachineProcessesStartAgainInputV1, type MachineProcessesActionResultV1,
    type MachineProcessesCleanUpResultV1, type MachineProcessesStartAgainResultV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readMachineTargetedActionRpcInputV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { buildActionExecutorContextForRpc } from './_actionDispatchAdapter';
import { bindMachineResourceRpcAdmission, type MachineResourceRpcTarget } from './machineResourceRpcAdmission';

export type DaemonProcessActionRequester = Readonly<{ accountId: string; isCustodian: boolean }>;
export type DaemonProcessActionExecution = Readonly<{ signal?: AbortSignal;
    rpcContext?: RpcHandlerContext; actionContext?: ReturnType<typeof buildActionExecutorContextForRpc> }>;
export type DaemonProcessActions = Readonly<{
    executeKill(input: MachineProcessesKillInputV1, requester: DaemonProcessActionRequester, execution: DaemonProcessActionExecution): Promise<MachineProcessesActionResultV1>;
    executeStop(input: MachineProcessesStopInputV1, requester: DaemonProcessActionRequester, execution: DaemonProcessActionExecution): Promise<MachineProcessesActionResultV1>;
    cleanUp(input: MachineProcessesCleanUpInputV1, requester: DaemonProcessActionRequester, execution: DaemonProcessActionExecution): Promise<MachineProcessesCleanUpResultV1>;
    startAgain(input: MachineProcessesStartAgainInputV1, requester: DaemonProcessActionRequester, execution: DaemonProcessActionExecution): Promise<MachineProcessesStartAgainResultV1>;
}>;
export type DaemonProcessesRoutes = Readonly<{
    view: MachineProcessesView;
    target(): MachineResourceRpcTarget | null;
    actions?: DaemonProcessActions;
    readEnvironment?(target: Readonly<{ serverId: string; environmentId: string }>, context: RpcHandlerContext): Promise<boolean>;
}>;

/** Action RPC admission owns approval. These endpoints consume its admitted identity and never add approval policy. */
export function registerDaemonProcessesRpcHandlers(rpc: RpcHandlerRegistrar, options: DaemonProcessesRoutes): void {
    const bindAdmission = (request: Readonly<{ machineId: string; serverId?: string }>, context?: RpcHandlerContext) => {
        const admitted = bindMachineResourceRpcAdmission({ request, context, readTarget: options.target });
        return {
            accountId: admitted.accountId,
            serverId: admitted.target.serverId,
            custodianAccountId: admitted.custodianAccountId,
            isCustodian: admitted.isCustodian,
            assertCurrent: admitted.assertCurrent,
            async canReadEnvironment(environment: Readonly<{ serverId: string; environmentId: string }>) {
                await admitted.assertCurrent();
                const capturedRead = admitted.context.localActionContext?.processEnvironmentRead;
                const allowed = capturedRead ? await capturedRead(environment) : await options.readEnvironment?.(environment, admitted.context) ?? false;
                await admitted.assertCurrent();
                return allowed;
            },
        };
    };
    // Each finite request consumes dispatcher admission; native effects keep
    // their exact identity/ownership checks and local cancellation below.
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_LIST, async (raw: unknown, context) => {
        const input = MachineProcessesListInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const requester = bindAdmission(input, context);
        const result = input.view === 'session-summary'
            ? await options.view.listSessionSummary({ ...input, serverId: requester.serverId }, requester, context?.signal)
            : await options.view.list(input, requester);
        await requester.assertCurrent();
        return result;
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_GET, async (raw: unknown, context) => {
        const input = MachineProcessesGetInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const requester = bindAdmission(input, context);
        const result = await options.view.get(input, requester);
        await requester.assertCurrent();
        return result;
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_CHECK, async (raw: unknown, context) => {
        const input = MachineProcessesCheckInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const requester = bindAdmission(input, context);
        const result = await options.view.check(input, requester);
        await requester.assertCurrent();
        return result;
    });
    rpc.registerHandler(RPC_METHODS.DAEMON_PROCESSES_WATCH, async (raw: unknown, context) => {
        const input = MachineProcessesWatchInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const requester = bindAdmission(input, context);
        const result = await options.view.watch(input, requester, context?.signal);
        await requester.assertCurrent();
        return result;
    });
    rpc.registerHandler(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1, async (raw: unknown, context) => {
        const input = MachineProcessesScopedWatchInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw));
        const requester = bindAdmission(input, context);
        const result = await options.view.watchScoped(input, requester, context?.signal);
        await requester.assertCurrent();
        return result;
    });
    if (!options.actions) return;
    const actions = options.actions;
    const execution = (input: Readonly<{ machineId: string; serverId?: string }>, context?: RpcHandlerContext): DaemonProcessActionExecution => ({
        signal: context?.signal, rpcContext: context,
        actionContext: buildActionExecutorContextForRpc({ ...context, serverId: input.serverId,
            externalActionTarget: { kind: 'machine', machineId: input.machineId } }),
    });
    const requester = (identity: ReturnType<typeof bindAdmission>): DaemonProcessActionRequester => ({
        accountId: identity.accountId, isCustodian: identity.isCustodian,
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_KILL, async (raw: unknown, context) => {
        const input = MachineProcessesKillInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const actor = bindAdmission(input, context);
        return await actions.executeKill(input, requester(actor), execution(input, context));
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_STOP, async (raw: unknown, context) => {
        const input = MachineProcessesStopInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const actor = bindAdmission(input, context);
        return await actions.executeStop(input, requester(actor), execution(input, context));
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_LEFT_BEHIND_CLEAN_UP, async (raw: unknown, context) => {
        const input = MachineProcessesCleanUpInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const actor = bindAdmission(input, context);
        return await actions.cleanUp(input, requester(actor), execution(input, context));
    });
    rpc.registerHandler(RPC_METHODS.MACHINES_PROCESSES_START_AGAIN, async (raw: unknown, context) => {
        const input = MachineProcessesStartAgainInputV1Schema.parse(readMachineTargetedActionRpcInputV1(raw)); const actor = bindAdmission(input, context);
        return await actions.startAgain(input, requester(actor), execution(input, context));
    });
}
