import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import type { MachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { parkWatch } from '@/daemon/lifecycle/parkWatch';
import type { MachineResourceAttentionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { projectMachineVitalsSample, projectMachineVitalsSnapshot } from '@/daemon/vitals/projectMachineVitalsRead';
import {
    MachineVitalsGetInputV1Schema, MachineVitalsHistoryGetInputV1Schema, MachineVitalsWatchInputV1Schema,
    type MachineVitalsWatchResultV1,
} from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineVitalsActionIdsV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { registerActionSpecRpcHandlers } from './registerActionSpecRpcHandlers';
import { bindMachineResourceRpcAdmission, type MachineResourceRpcAdmission, type MachineResourceRpcTarget } from './machineResourceRpcAdmission';

export type DaemonMachineVitalsRoutes = Readonly<{
    sampler: MachineVitalsSampler;
    target: () => MachineResourceRpcTarget | null;
    canReadServiceHistory?: (serviceId: string, admitted: MachineResourceRpcAdmission) => Promise<boolean>;
    readAttention?: () => MachineResourceAttentionV1 | undefined;
}>;

export function registerDaemonMachineVitalsRpcHandlers(
    rpc: RpcHandlerRegistrar,
    options: DaemonMachineVitalsRoutes & Readonly<{ machineId: string }>,
): void {
    const readVitals = async (raw: unknown, context?: RpcHandlerContext) => {
        const request = MachineVitalsGetInputV1Schema.parse(raw);
        bindMachineResourceRpcAdmission({ request, context, readTarget: options.target });
        return projectMachineVitalsSnapshot(options.sampler, request.view ?? 'summary', options.readAttention?.());
    };
    const readHistory = async (raw: unknown, context?: RpcHandlerContext) => {
        const request = MachineVitalsHistoryGetInputV1Schema.parse(raw);
        const admitted = bindMachineResourceRpcAdmission({ request, context, readTarget: options.target });
        if (request.serviceId !== undefined) {
            if (!await options.canReadServiceHistory?.(request.serviceId, admitted)) {
                throw new RpcError('Service access denied', RPC_ERROR_CODES.FORBIDDEN);
            }
            await admitted.assertCurrent();
        }
        await options.sampler.minuteStored();
        const history = options.sampler.history(request.range, request.serviceId, request.replica);
        if (request.serviceId === undefined || admitted.isCustodian) return history;
        const { range, bucketMs, service } = history;
        if (!service) throw new RpcError('Service history unavailable', RPC_ERROR_CODES.FORBIDDEN);
        return { range, bucketMs, service };
    };
    registerActionSpecRpcHandlers({
        rpcHandlerManager: rpc,
        methods: [RPC_METHODS.MACHINES_VITALS_GET, RPC_METHODS.MACHINES_VITALS_HISTORY_GET],
        targetMachineId: options.machineId,
        defaultMachineTarget: true,
        resolveActionExecutor: ({ ingress }) => ({
            execute: async (actionId, input) => ({ ok: true, result: actionId === MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1
                ? await readHistory(input, ingress)
                : await readVitals(input, ingress) }),
        }),
    });
    rpc.registerHandler(RPC_METHODS.DAEMON_VITALS_WATCH, async (raw: unknown, context) => {
        const request = MachineVitalsWatchInputV1Schema.parse(raw);
        const admitted = bindMachineResourceRpcAdmission({ request, context, readTarget: options.target });
        const { sampler } = options;
        const cursor = request.sinceSampledAt ?? sampler.latest()?.sampledAt ?? 0;
        let evaluated: Readonly<{
            point: ReturnType<MachineVitalsSampler['latest']>;
            samples: ReturnType<MachineVitalsSampler['samplesSince']>;
        }> | undefined;
        const newer = () => {
            const point = sampler.latest();
            // A wall-clock step can repeat a timestamp while publishing a different ring state.
            if (!evaluated || evaluated.point !== point) {
                evaluated = { point, samples: sampler.samplesSince(cursor, request.view) };
            }
            return evaluated.samples;
        };
        let release: ((rearming: boolean) => void) | undefined;
        let rearming = false;
        try {
            const parked = await parkWatch({
                isNewer: () => sampler.isMonitoringOff() || newer().length > 0,
                read: () => sampler.isMonitoringOff() ? [] : newer().map(sample => projectMachineVitalsSample(sampler, sample, request.view)),
                subscribe(listener) {
                    const unsubscribe = sampler.subscribe(() => { if (newer().length) listener(); });
                    const stopSampling = sampler.subscribeSampling(() => { if (sampler.isMonitoringOff()) listener(); });
                    release = sampler.demandWatch(request.view, cursor);
                    return () => { unsubscribe(); stopSampling(); };
                },
                signal: context?.signal,
            });
            await admitted.assertCurrent();
            if (sampler.isMonitoringOff()) return { changed: false, reason: 'monitoring_off' } satisfies MachineVitalsWatchResultV1;
            rearming = parked.changed;
            return (parked.changed
                ? { changed: true, samples: parked.snapshot } : { changed: false }) satisfies MachineVitalsWatchResultV1;
        } finally {
            release?.(rearming);
        }
    });
}
