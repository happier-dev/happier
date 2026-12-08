import {
    ManagedGetBatchInputV1Schema, ManagedGetBatchOutputV1Schema, type ManagedGetBatchInputV1, type ManagedGetBatchOutputV1,
    isCurrentManagedSandboxOnControllerV1, ManagedErrorV1Schema, ManagedListOutputV1Schema, ManagedMachineActionInputSchemasV1,
    ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1,
    managedMachineActionEndpointPathV1, type ManagedMachineActionInputV1, type ManagedMachineActionOutputV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ServerFetch } from '@/sync/http/client';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
export { invokeManagedInstallationResponse } from './managedInstallationTransport';

export type ManagedMachineHttpActionId = 'machines.managed.list' | 'machines.managed.get' | 'machines.managed.birth.get' | 'machines.managed.cancel' | 'machines.managed.setup.skip';

export class ManagedMachineActionError extends Error {
    constructor(public readonly status: number, public readonly code: string) {
        super(code);
        this.name = 'ManagedMachineActionError';
    }
}

export interface ManagedMachineActionClient {
    getExactBatch(input: ManagedGetBatchInputV1, signal?: AbortSignal): Promise<Map<string, ManagedGetBatchOutputV1['items'][number]>>;
    execute<T extends ManagedMachineHttpActionId>(
        actionId: T,
        input: ManagedMachineActionInputV1<T>,
        options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<ManagedMachineActionOutputV1<T>>;
}

/** Public row reads, cancellation and setup skip. Native effects retain their signed target owner. */
export function createManagedMachineActionClient(params: Readonly<{ request: ServerFetch }>): Readonly<ManagedMachineActionClient> {
    const send = async (actionId: ManagedMachineHttpActionId, body: unknown, signal?: AbortSignal): Promise<{ response: Response; payload: unknown }> => {
        const response = await params.request(managedMachineActionEndpointPathV1(actionId), {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
        }, {
            includeAuth: true,
            // These POSTs only read Home rows. Keep silent peers and response
            // bodies under the same read lifetime as the other census sources.
            recoveryRead: getActionSpec(actionId).sideEffectClass === 'read' ? 'unbounded' : false,
        }).catch((error: unknown) => {
            if (error instanceof Error && error.name === 'AbortError') throw new ManagedMachineActionError(0, 'cancelled');
            if (error instanceof TypeError) throw new ManagedMachineActionError(0, 'managed_request_failed');
            throw error;
        });
        let payload: unknown;
        try { payload = await response.json(); } catch {
            throw new ManagedMachineActionError(response.status, !response.ok && [404, 405, 501].includes(response.status)
                ? 'unsupported_action' : response.ok ? 'managed_response_invalid' : 'managed_request_failed');
        }
        return { response, payload };
    };
    return Object.freeze({
        async getExactBatch(input: ManagedGetBatchInputV1, signal?: AbortSignal) {
            const { response, payload } = await send(MANAGED_GET_ACTION_ID_V1, ManagedGetBatchInputV1Schema.parse(input), signal);
            requireSuccess(response, payload);
            const result = ManagedGetBatchOutputV1Schema.safeParse(payload);
            if (!result.success) throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
            const items = new Map(result.data.items.map(item => [item.managedId, item]));
            if (items.size !== result.data.items.length || items.size !== input.managedIds.length
                || input.managedIds.some(id => !items.has(id))) {
                throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
            }
            return items;
        },
        async execute<T extends ManagedMachineHttpActionId>(actionId: T, input: ManagedMachineActionInputV1<T>, options?: Readonly<{ signal?: AbortSignal }>): Promise<ManagedMachineActionOutputV1<T>> {
            const inputBody = ManagedMachineActionInputSchemasV1[actionId].parse(input);
            let { response, payload } = await send(actionId, inputBody, options?.signal);
            if (actionId === 'machines.managed.list' && 'sandboxController' in inputBody && inputBody.sandboxController
                && response.status === 400 && typeof payload === 'object' && payload !== null
                && (Reflect.get(payload, 'error') === 'invalid-params' || Reflect.get(payload, 'code') === 'FST_ERR_VALIDATION')) {
                // Retry the existing Account read only for an older Home's schema refusal.
                const { sandboxController, ...legacyInput } = inputBody;
                ({ response, payload } = await send(actionId, { ...legacyInput, archived: false }, options?.signal));
                if (response.ok) {
                    const legacy = ManagedListOutputV1Schema.safeParse(payload);
                    if (!legacy.success) throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
                    return { machines: legacy.data.machines.filter(row =>
                        isCurrentManagedSandboxOnControllerV1(unwrapManagedMachineReadV1(row), sandboxController)) } as ManagedMachineActionOutputV1<T>;
                }
            }
            requireSuccess(response, payload);
            const result = ManagedMachineActionOutputSchemasV1[actionId].safeParse(payload);
            if (!result.success) throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
            return result.data as ManagedMachineActionOutputV1<T>;
        },
    });
}

function requireSuccess(response: Response, payload: unknown): void {
    if (response.ok) return;
    const refusal = ManagedErrorV1Schema.safeParse(payload);
    throw new ManagedMachineActionError(response.status, refusal.success ? refusal.data.code
        : [404, 405, 501].includes(response.status) ? 'unsupported_action' : 'managed_request_failed');
}

export type ManagedMachineGetBatchMember = (client: Readonly<ManagedMachineActionClient>) => Promise<ManagedMachineActionOutputV1<'machines.managed.get'>>;

/** One refresh owns this batch. Each exact Action joins only after admission at its usual executor. */
export function createManagedMachineGetBatch(homeId: string, ids: readonly string[], signal: AbortSignal) {
    let finish!: () => void;
    const ready = new Promise<void>(resolve => { finish = resolve; });
    signal.addEventListener('abort', finish, { once: true });
    let pending = ids.length;
    const admitted = new Set<string>();
    let request: ReturnType<ManagedMachineActionClient['getExactBatch']> | undefined;
    const arrive = () => {
        if (--pending !== 0) return;
        signal.removeEventListener('abort', finish);
        finish();
    };
    return ids.map(managedId => {
        let settled = false;
        const settle = () => {
            if (settled) return;
            settled = true;
            arrive();
        };
        const execute: ManagedMachineGetBatchMember = async client => {
            admitted.add(managedId);
            settle();
            await ready;
            signal.throwIfAborted();
            const items = await (request ??= client.getExactBatch({ homeId, managedIds: ids.filter(id => admitted.has(id)) }, signal));
            const item = items.get(managedId);
            if (!item) throw new ManagedMachineActionError(200, 'managed_response_invalid');
            if ('code' in item) throw new ManagedMachineActionError(item.code === 'permission_denied' ? 403 : 404, item.code);
            return item.read;
        };
        return { execute, settle };
    });
}
