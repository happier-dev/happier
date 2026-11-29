import {
    isCurrentManagedSandboxOnControllerV1, ManagedErrorV1Schema, ManagedListOutputV1Schema, ManagedMachineActionInputSchemasV1,
    ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1,
    managedMachineActionEndpointPathV1, type ManagedMachineActionInputV1, type ManagedMachineActionOutputV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ServerFetch } from '@/sync/http/client';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
export { invokeManagedInstallationResponse } from './managedInstallationTransport';

export type ManagedMachineHttpActionId = 'machines.managed.list' | 'machines.managed.get' | 'machines.managed.birth.get' | 'machines.managed.cancel' | 'machines.managed.setup.skip';

export class ManagedMachineActionError extends Error {
    constructor(public readonly status: number, public readonly code: string) {
        super(code);
        this.name = 'ManagedMachineActionError';
    }
}

/** Public row reads, cancellation and setup skip. Native effects retain their signed target owner. */
export function createManagedMachineActionClient(params: Readonly<{ request: ServerFetch }>) {
    return Object.freeze({
        async execute<T extends ManagedMachineHttpActionId>(actionId: T, input: ManagedMachineActionInputV1<T>, options?: Readonly<{ signal?: AbortSignal }>): Promise<ManagedMachineActionOutputV1<T>> {
            const inputBody = ManagedMachineActionInputSchemasV1[actionId].parse(input);
            const send = async (body: unknown): Promise<{ response: Response; payload: unknown }> => {
                const response = await params.request(managedMachineActionEndpointPathV1(actionId), {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                    ...(options?.signal ? { signal: options.signal } : {}),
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
            let { response, payload } = await send(inputBody);
            if (actionId === 'machines.managed.list' && 'sandboxController' in inputBody && inputBody.sandboxController
                && response.status === 400 && typeof payload === 'object' && payload !== null
                && (Reflect.get(payload, 'error') === 'invalid-params' || Reflect.get(payload, 'code') === 'FST_ERR_VALIDATION')) {
                // Retry the existing Account read only for an older Home's schema refusal.
                const { sandboxController, ...legacyInput } = inputBody;
                ({ response, payload } = await send({ ...legacyInput, archived: false }));
                if (response.ok) {
                    const legacy = ManagedListOutputV1Schema.safeParse(payload);
                    if (!legacy.success) throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
                    return { machines: legacy.data.machines.filter(row =>
                        isCurrentManagedSandboxOnControllerV1(unwrapManagedMachineReadV1(row), sandboxController)) } as ManagedMachineActionOutputV1<T>;
                }
            }
            if (!response.ok) {
                const refusal = ManagedErrorV1Schema.safeParse(payload);
                throw new ManagedMachineActionError(response.status, refusal.success ? refusal.data.code
                    : [404, 405, 501].includes(response.status) ? 'unsupported_action' : 'managed_request_failed');
            }
            const result = ManagedMachineActionOutputSchemasV1[actionId].safeParse(payload);
            if (!result.success) throw new ManagedMachineActionError(response.status, 'managed_response_invalid');
            return result.data as ManagedMachineActionOutputV1<T>;
        },
    });
}
