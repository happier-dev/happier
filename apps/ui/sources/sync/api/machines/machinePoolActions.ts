import { MachinePoolWireInputSchemasV1, MachinePoolWireOutputSchemasV1, machinePoolActionEndpointPathV1, type MachinePoolActionIdV1, type MachinePoolWireInputV1, type MachinePoolWireOutputV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { MachinePoolListOutputV1Schema, MachinePoolErrorV1Schema, type MachinePoolErrorV1, type MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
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
            const send = async (body: unknown): Promise<unknown> => {
                const response = await params.request(machinePoolActionEndpointPathV1(actionId), { method: 'POST',
                    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                    ...(options.signal ? { signal: options.signal } : {}),
                }, {
                    includeAuth: true,
                    recoveryRead: actionId === 'machines.pools.list' || actionId === 'machines.pools.get' ? 'unbounded' : false,
                });
                const payload: unknown = await response.json();
                if (!response.ok) {
                    const parsedError = MachinePoolErrorV1Schema.safeParse(payload);
                    throw new MachinePoolActionError(response.status, parsedError.success ? parsedError.data : null);
                }
                return payload;
            };
            let payload: unknown;
            try {
                payload = await send(parsedInput);
            } catch (error) {
                if (actionId !== 'machines.pools.list' || !('projection' in parsedInput) || parsedInput.projection !== 'eligibility'
                    || !(error instanceof MachinePoolActionError) || error.status !== 400 || error.detail?.code !== 'invalid_request') throw error;
                // Older Homes reject the optional projection. Keep the same Account transport and drop their accompanying Pool views.
                const { projection: _projection, ...legacyInput } = parsedInput;
                const legacy = MachinePoolListOutputV1Schema.parse(await send({ ...legacyInput, memberMachineIds: legacyInput.memberMachineIds ?? [] }));
                payload = { pools: [], memberEligibility: legacy.memberEligibility };
            }
            return MachinePoolWireOutputSchemasV1[actionId].parse(payload) as MachinePoolWireOutputV1<TActionId>;
        },
    });
}
