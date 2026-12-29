import { MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1, MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1, MachinePoolWireInputSchemasV1, MachinePoolWireOutputSchemasV1, machinePoolActionEndpointPathV1, type MachinePoolActionIdV1, type MachinePoolWireInputV1, type MachinePoolWireOutputV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import {
    MACHINE_POOL_CREATE_ACTION_ID_V1, MACHINE_POOL_GET_ACTION_ID_V1, MACHINE_POOL_LIST_ACTION_ID_V1, MACHINE_POOL_RESOLVE_ACTION_ID_V1,
    MACHINE_POOL_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/machines/pools/actionIdsV1';
import { MachinePoolErrorV1Schema, type MachinePoolErrorV1, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { ServerFetch } from '@/sync/http/client';

export class MachinePoolActionError extends Error {
    constructor(public readonly status: number, public readonly detail: MachinePoolErrorV1 | null, public readonly currentView?: MachinePoolViewV1) {
        super(detail?.code ?? `machine_pool_request_failed_${status}`);
        this.name = 'MachinePoolActionError';
        Object.setPrototypeOf(this, MachinePoolActionError.prototype);
    }
}

export type MachinePoolActionClient = Readonly<{
    execute<TActionId extends MachinePoolActionIdV1>(actionId: TActionId, input: MachinePoolWireInputV1<TActionId>, options: Readonly<{ serverId: string; signal?: AbortSignal }>): Promise<MachinePoolWireOutputV1<TActionId>>;
}>;

export function createMachinePoolActionClient(params: Readonly<{
    request: ServerFetch;
}>): MachinePoolActionClient {
    return Object.freeze({
        execute: async <TActionId extends MachinePoolActionIdV1>(actionId: TActionId, input: MachinePoolWireInputV1<TActionId>, options: Readonly<{ serverId: string; signal?: AbortSignal }>): Promise<MachinePoolWireOutputV1<TActionId>> => {
            const parsedInput = MachinePoolWireInputSchemasV1[actionId].parse(input);
            const readsDefinition = actionId === MACHINE_POOL_LIST_ACTION_ID_V1 || actionId === MACHINE_POOL_GET_ACTION_ID_V1;
            const writesDefinition = actionId === MACHINE_POOL_CREATE_ACTION_ID_V1 || actionId === MACHINE_POOL_UPDATE_ACTION_ID_V1;
            const accept = readsDefinition || writesDefinition ? MACHINE_POOL_LOAD_LIMITS_HTTP_PROJECTION_V1
                : actionId === MACHINE_POOL_RESOLVE_ACTION_ID_V1 ? MACHINE_POOL_COMPUTE_REFUSALS_HTTP_PROJECTION_V1 : undefined;
            const response = await params.request(machinePoolActionEndpointPathV1(actionId), { method: 'POST',
                headers: { 'Content-Type': 'application/json',
                    ...(accept ? { Accept: accept } : {}),
                }, body: JSON.stringify(parsedInput),
                ...(options.signal ? { signal: options.signal } : {}),
            }, {
                includeAuth: true,
                recoveryRead: readsDefinition ? 'unbounded' : false,
            });
            const payload: unknown = await response.json();
            if (!response.ok) {
                const parsedError = MachinePoolErrorV1Schema.safeParse(payload);
                throw new MachinePoolActionError(response.status, parsedError.success ? parsedError.data : null);
            }
            return MachinePoolWireOutputSchemasV1[actionId].parse(payload) as MachinePoolWireOutputV1<TActionId>;
        },
    });
}
