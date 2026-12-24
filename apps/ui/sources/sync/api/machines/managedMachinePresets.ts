import {
    MachinePresetWireInputSchemasV1,
    MachinePresetWireOutputSchemasV1,
    machinePresetActionEndpointPathV1,
    type MachinePresetHttpActionIdV1,
    type MachinePresetWireInputV1,
    type MachinePresetWireOutputV1,
} from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import type { ServerFetch } from '@/sync/http/client';

export class MachinePresetActionError extends Error {
    get errorCode(): string {
        if (this.serverErrorCode) return this.serverErrorCode;
        if (this.status === 401) return 'not_authenticated';
        if (this.status === 403) return 'forbidden';
        return [404, 405, 501].includes(this.status) ? 'unsupported_action' : 'machine_preset_request_failed';
    }

    constructor(public readonly status: number, public readonly serverErrorCode?: string) {
        super(serverErrorCode ?? `machine_preset_request_failed_${status}`);
        this.name = 'MachinePresetActionError';
        Object.setPrototypeOf(this, MachinePresetActionError.prototype);
    }
}

export type MachinePresetActionClient = Readonly<{
    execute<TActionId extends MachinePresetHttpActionIdV1>(
        actionId: TActionId,
        input: MachinePresetWireInputV1<TActionId>,
        options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<MachinePresetWireOutputV1<TActionId>>;
}>;

/** The Action caller supplies its captured exact-Home request, including Account custody. */
export function createMachinePresetActionClient(params: Readonly<{ request: ServerFetch }>): MachinePresetActionClient {
    return Object.freeze({
        execute: async <TActionId extends MachinePresetHttpActionIdV1>(
            actionId: TActionId,
            input: MachinePresetWireInputV1<TActionId>,
            options?: Readonly<{ signal?: AbortSignal }>,
        ): Promise<MachinePresetWireOutputV1<TActionId>> => {
            const body = MachinePresetWireInputSchemasV1[actionId].parse(input);
            const response = await params.request(machinePresetActionEndpointPathV1(actionId), {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                ...(options?.signal ? { signal: options.signal } : {}),
            }, { includeAuth: true });
            const payload: unknown = await response.json();
            const output = MachinePresetWireOutputSchemasV1[actionId].safeParse(payload);
            if (!output.success) {
                if (!response.ok) {
                    const obj = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
                    const serverCode = typeof obj?.errorCode === 'string' && obj.errorCode.trim()
                        ? obj.errorCode.trim()
                        : typeof obj?.error === 'string' && obj.error.trim()
                            ? obj.error.trim()
                            : undefined;
                    // A Home without this route answers a bare not-found: that is an older Home, not a Preset's refusal.
                    if (response.status === 404 && serverCode && /^not[ _]found$/i.test(serverCode)) {
                        throw new MachinePresetActionError(response.status);
                    }
                    throw new MachinePresetActionError(response.status, serverCode);
                }
                throw output.error;
            }
            if (!response.ok && output.data.kind !== 'conflict' && output.data.kind !== 'refused') {
                throw new MachinePresetActionError(response.status);
            }
            return output.data as MachinePresetWireOutputV1<TActionId>;
        },
    });
}
