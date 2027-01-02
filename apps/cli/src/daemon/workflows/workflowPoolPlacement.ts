import type { MachinePoolCapacityWaitV1, MachinePoolWorkflowPlacementChoiceV1 } from '@happier-dev/protocol/machines/pools/v1';

type Choice = MachinePoolWorkflowPlacementChoiceV1;
type PlacementRequest = Readonly<{
    key: string;
    signal: AbortSignal;
    resolve: (choice: Choice) => void;
    reject: (error: unknown) => void;
}>;

/** Collect ready placements for a Run's pool and share each outstanding capacity observation. */
export function createWorkflowPoolPlacement(deps: Readonly<{
    select: (keys: string[], signal: AbortSignal) => Promise<readonly Choice[]>;
    wait: (blockers: MachinePoolCapacityWaitV1, signal: AbortSignal, machineId?: string) => Promise<void>;
}>) {
    let queue: PlacementRequest[] = [];
    let draining = false;
    const waits = new Map<string, { controller: AbortController; shared: Promise<void>; listeners: number }>();

    const flush = async () => {
        try {
            while (queue.length) {
                const requests = queue.filter(request => !request.signal.aborted);
                queue = [];
                if (requests.length === 0) continue;
                // All selections in this snapshot belong to the same Run and pool.
                const abandoned = new AbortController();
                const cancel = () => {
                    if (requests.every(request => request.signal.aborted)) abandoned.abort();
                };
                for (const { signal } of requests) signal.addEventListener('abort', cancel, { once: true });
                try {
                    const choices = await deps.select(requests.map(request => request.key), abandoned.signal);
                    const last = choices.at(-1);
                    if (!last || (last.kind === 'resolved' && choices.length !== requests.length)) {
                        throw new Error('workflow_pool_placement_response_invalid');
                    }
                    // The selector stops at its first wait or refusal. Every remaining request observes that same outcome.
                    requests.forEach((request, index) => request.resolve(choices[index] ?? last));
                } catch (error) {
                    requests.forEach(request => request.reject(error));
                } finally {
                    for (const { signal } of requests) signal.removeEventListener('abort', cancel);
                }
            }
        } finally {
            draining = false;
        }
    };

    return {
        select(key: string, signal: AbortSignal): Promise<Choice> {
            signal.throwIfAborted();
            return new Promise((resolve, reject) => {
                const abort = () => reject(signal.reason);
                const settle = () => signal.removeEventListener('abort', abort);
                signal.addEventListener('abort', abort, { once: true });
                queue.push({ key, signal, resolve: choice => { settle(); resolve(choice); }, reject: error => { settle(); reject(error); } });
                if (!draining) {
                    draining = true;
                    setImmediate(() => void flush());
                }
            });
        },

        async wait(blockers: MachinePoolCapacityWaitV1, signal: AbortSignal, machineId?: string): Promise<void> {
            signal.throwIfAborted();
            const key = JSON.stringify([blockers.poolId, machineId, blockers.blockers.map(blocker => [blocker.machineId, blocker.reason]).sort()]);
            let entry = waits.get(key);
            if (!entry) {
                const controller = new AbortController();
                const shared = deps.wait(blockers, controller.signal, machineId).finally(() => {
                    if (waits.get(key)?.controller === controller) waits.delete(key);
                });
                entry = { controller, shared, listeners: 0 };
                waits.set(key, entry);
            }
            entry.listeners++;
            const cancelled = Promise.withResolvers<never>();
            const abort = () => cancelled.reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            try {
                return await Promise.race([entry.shared, cancelled.promise]);
            } finally {
                signal.removeEventListener('abort', abort);
                if (--entry.listeners === 0 && waits.get(key) === entry) {
                    waits.delete(key);
                    entry.controller.abort();
                }
            }
        },
    };
}
