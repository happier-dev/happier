import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { MachineProcessesAnswerV1Schema, MachineProcessesListInputV1Schema, MachineProcessesWatchInputV1Schema,
    MachineProcessesWatchResultV1Schema, MachineProcessesScopedWatchInputV1Schema, MachineProcessesScopedWatchResultV1Schema,
    type MachineProcessesAnswerV1, type MachineProcessesWatchResultV1, type MachineProcessesScopedWatchInputV1,
    type MachineProcessesScopedWatchResultV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError, isRpcMethodNotFoundResult } from '@happier-dev/protocol/rpcErrors';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { projectMachineDaemonRpcFailure, type MachineDaemonRpcFailure } from '../machineDaemonRpcErrors';

export type MachineProcessesKey = Readonly<{ serverId?: string | null; machineId: string; scope: 'happier' | 'all'; view: 'tree' | 'owners'; detailToken?: string;
    /** Captured credential/cache scope; never caller authority or an RPC payload field. */
    accountId?: string }>;
export type MachineProcessesReadInput = MachineProcessesKey & Readonly<{ signal?: AbortSignal }>;
type ScopedSelector<T> = T extends MachineProcessesScopedWatchInputV1 ? Omit<T, 'serverId' | 'machineId' | 'cursor'> : never;
export type MachineProcessesScopedKey = Pick<MachineProcessesKey, 'machineId' | 'serverId' | 'accountId'> &
    Readonly<{ selector: ScopedSelector<MachineProcessesScopedWatchInputV1> }>;
export type MachineProcessesScopedReadInput = MachineProcessesScopedKey & Readonly<{ cursor?: string; signal?: AbortSignal }>;
export type MachineProcessesWatchInput = MachineProcessesReadInput & Readonly<{ since?: number; historySince?: number }>;
export type MachineProcessesRpcResult<T> = Readonly<{ ok: true; value: T }> | MachineDaemonRpcFailure;

let actionExecute: FrontDoorActionExecute | undefined;
async function read<T>(input: Pick<MachineProcessesReadInput, 'signal'>, request: () => Promise<unknown>,
    parse: (raw: unknown) => { success: true; data: T } | { success: false }): Promise<MachineProcessesRpcResult<T>> {
    if (input.signal?.aborted) return { ok: false, reason: 'request_failed' };
    try {
        const raw = await request();
        if (input.signal?.aborted) return { ok: false, reason: 'request_failed' };
        if (isRpcMethodNotFoundResult(raw)) return { ok: false, reason: 'older_happier' };
        const parsed = parse(raw);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'invalid_response' };
    } catch (error) {
        return projectMachineDaemonRpcFailure(error);
    }
}
export function fetchMachineProcessesViaMachineRpc(input: MachineProcessesReadInput): Promise<MachineProcessesRpcResult<MachineProcessesAnswerV1>> {
    // Detail demand is part of the watch; a plain read never samples or invents history.
    const payload = MachineProcessesListInputV1Schema.parse({ machineId: input.machineId, scope: input.scope, view: input.view });
    return read(input, async () => {
        if (!actionExecute) actionExecute = (await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')).createFrontDoorActionExecute();
        const outcome = await actionExecute('machines.processes.list', { ...payload, ...(input.serverId ? { serverId: input.serverId } : {}) }, {
            surface: 'ui', ...(input.serverId ? { serverId: input.serverId } : {}),
            ...(input.accountId ? { expectedAccountId: input.accountId } : {}), ...(input.signal ? { signal: input.signal } : {}),
        });
        if (!outcome.ok) throw createRpcCallError({ error: outcome.error, errorCode: outcome.errorCode, failureCause: outcome.failureCause });
        return outcome.result;
    }, raw => answerReader(MachineProcessesAnswerV1Schema).safeParse(raw));
}
export function watchMachineProcessesViaMachineRpc(input: MachineProcessesScopedReadInput): Promise<MachineProcessesRpcResult<MachineProcessesScopedWatchResultV1>>;
export function watchMachineProcessesViaMachineRpc(input: MachineProcessesWatchInput): Promise<MachineProcessesRpcResult<MachineProcessesWatchResultV1>>;
export function watchMachineProcessesViaMachineRpc(input: MachineProcessesWatchInput | MachineProcessesScopedReadInput) {
    if ('selector' in input) {
        const payload = MachineProcessesScopedWatchInputV1Schema.parse({ machineId: input.machineId, ...input.selector,
            ...(input.serverId ? { serverId: input.serverId } : {}), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
        return read(input, () => machineRpcWithServerScope({ machineId: input.machineId, serverId: input.serverId,
            accountId: input.accountId, method: RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1, payload,
            ...(input.cursor === undefined ? {} : { operationTimeoutMs: null }), signal: input.signal }),
        raw => {
            const parsed = answerReader(MachineProcessesScopedWatchResultV1Schema).safeParse(raw);
            if (!parsed.success || !parsed.data.changed) return parsed;
            const answer = parsed.data.answer;
            const matches = payload.kind === 'detail'
                ? answer.kind === 'detail' && answer.sessionId === payload.sessionId
                    && (answer.state !== 'live' || !answer.process || answer.process.row.ref === payload.process?.ref)
                : answer.kind === 'summary' && answer.sessions.length === payload.sessionIds.length
                    && answer.sessions.every(({ sessionId }, index) => sessionId === payload.sessionIds[index]);
            return matches ? parsed : { success: false };
        });
    }
    const payload = MachineProcessesWatchInputV1Schema.parse({ machineId: input.machineId, scope: input.scope, view: input.view,
        ...(input.since === undefined ? {} : { since: input.since }), ...(input.historySince === undefined ? {} : { historySince: input.historySince }), ...(input.detailToken ? { detailToken: input.detailToken } : {}) });
    return read(input, () => machineRpcWithServerScope({ machineId: input.machineId, serverId: input.serverId,
        accountId: input.accountId, method: RPC_METHODS.DAEMON_PROCESSES_WATCH, payload,
        ...(input.signal ? { signal: input.signal } : {}) }),
    raw => answerReader(MachineProcessesWatchResultV1Schema).safeParse(raw));
}
