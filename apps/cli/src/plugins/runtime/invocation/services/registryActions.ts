import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';

import type { PluginActionsHostExecutor } from './actions';

type Invocation = Parameters<NonNullable<PluginActionsHostExecutor['bindInvocation']>>;
type Executor = ReturnType<typeof createCliActionExecutorFromCredentials>;

/** Capture Home, Machine and requester custody at registry creation. Build the executor
 * once at the first asynchronous Action boundary, preserving invocation-local bindings. */
export function createRegistryActions(options: Parameters<typeof createCliActionExecutorFromCredentials>[0]) {
    async function create() {
        const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
        const { createRequesterActionsHostExecutor } = await import('./requesterActions');
        const own = createCliActionExecutorFromCredentials(options);
        return { own, host: createRequesterActionsHostExecutor(options, own) };
    }
    let pending: ReturnType<typeof create> | undefined;
    const load = () => pending ??= create();

    function bindInvocation(...invocation: Invocation): PluginActionsHostExecutor {
        let bound: PluginActionsHostExecutor | undefined;
        return connect(async () => {
            const { host } = await load();
            return bound ??= host.bindInvocation!(...invocation);
        });
    }

    function connect(read: () => Promise<PluginActionsHostExecutor>): PluginActionsHostExecutor {
        return {
            bindInvocation,
            async execute(...args) { return (await read()).execute(...args); },
            async readApprovalScope(...args) { return (await read()).readApprovalScope!(...args); },
        };
    }

    return {
        load,
        host: connect(async () => (await load()).host),
        async admitContributedSessionReadSet(...args: Parameters<Executor['admitContributedSessionReadSet']>) {
            return (await load()).own.admitContributedSessionReadSet(...args);
        },
    };
}
