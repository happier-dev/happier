import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MachineWorkSummaryGetInputV1Schema, type MachineWorkSummaryGetResultV1 } from '@happier-dev/protocol/machines/machineWorkSummaryV1';
import { WorkerLoadObservationV1Schema, type WorkerLoadObservationV1 } from '@happier-dev/protocol/workspaces/projectWorkerExecutionV1';

import type { ManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { prepareMachineWorkSummary } from '@/daemon/machines/machineWorkSummary';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { doesMachineRpcTargetMatchAdmission } from './machineRpcAuthorization';
import { projectMachineRequesterDisplayIdentities } from './machineRequesterDisplayIdentities';

export type MachineWorkSummaryRpcOwner = Readonly<{
    target: Omit<RequesterWorkAttributionV1, 'accountId'>;
    custodianAccountId: string;
    activity: Pick<ManagedActivityInventory, 'read'>;
    /** Local machine work only; excludes requester-session reads that require another Account's context. */
    summaryActivity?: Pick<ManagedActivityInventory, 'read'>;
    /** Access projection bound to this Home and custodian credential. */
    readAccess(signal: AbortSignal, requesterAccountIds: readonly string[]): Promise<unknown>;
    /** Pure observation of the same Project admission; never pumps accepted work. */
    readFiniteLoad?: () => Promise<WorkerLoadObservationV1>;
}>;

export function registerMachineWorkSummaryRpcHandlers(params: MachineWorkSummaryRpcOwner & Readonly<{
    rpcHandlerManager: RpcHandlerRegistrar;
}>): void {
    const refused = (): MachineWorkSummaryGetResultV1 => ({ kind: 'refused', code: 'access_denied' });
    const current = async (context: RpcHandlerContext | undefined): Promise<boolean> => {
        const admission = context?.machineAdmission;
        if (!context || !admission || context.signal.aborted || !context.verifyMachineAdmissionCurrent
            || !doesMachineRpcTargetMatchAdmission(undefined, admission, { ...params.target, custodianAccountId: params.custodianAccountId })
            || (admission.actorAccountId !== admission.custodianAccountId && admission.role !== 'manage')) return false;
        try { return await context.verifyMachineAdmissionCurrent() && !context.signal.aborted; }
        catch { return false; }
    };
    params.rpcHandlerManager.registerHandler(RPC_METHODS.MACHINES_WORK_SUMMARY_GET, async (raw: unknown, context): Promise<MachineWorkSummaryGetResultV1> => {
        const input = MachineWorkSummaryGetInputV1Schema.safeParse(raw);
        // `serverId` is the caller's own profile id for this Home (it selected the connection on the caller's
        // device) and need not equal this daemon's; the Home is the one this request arrived through, and the
        // server-admitted machine admission below is what names this machine and its custodian.
        if (!input.success || !doesMachineRpcTargetMatchAdmission(input.data, context?.machineAdmission,
            { ...params.target, custodianAccountId: params.custodianAccountId })
            || !await current(context) || !context) return refused();
        try {
            const inventory = await (params.summaryActivity ?? params.activity).read();
            if (context.signal.aborted) return refused();
            const target = { ...params.target, custodianAccountId: params.custodianAccountId };
            const prepared = prepareMachineWorkSummary({ inventory, target, custodianAccountId: params.custodianAccountId });
            const requesterAccountIds = prepared?.requesterAccountIds ?? [];
            const access = projectMachineRequesterDisplayIdentities(await params.readAccess(context.signal, requesterAccountIds), target,
                requesterAccountIds);
            if (context.signal.aborted) return refused();
            if (!access) return { kind: 'unavailable' };
            const summary = prepared?.project(access.identities ?? new Map()) ?? { kind: 'unavailable' as const };
            let finiteLoad: WorkerLoadObservationV1 = { kind: 'unknown' };
            try {
                const parsed = WorkerLoadObservationV1Schema.safeParse(await params.readFiniteLoad?.());
                if (parsed.success) finiteLoad = parsed.data;
            } catch { /* A missing observation cannot manufacture zero or weaken access. */ }
            if (context.signal.aborted) return refused();
            return { ...summary, finiteLoad };
        } catch {
            return context.signal.aborted ? refused() : { kind: 'unavailable' };
        }
    });
}
