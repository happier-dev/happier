import * as React from 'react';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { readWorkflowRunLaunchSelectionsV1, readWorkflowRunSignInNeedsV1, readWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';

import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

type RunStart = Readonly<{
    request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides'>;
    machineId: string;
    directory?: string | null;
}>;

/** What this start names, as text: typing in an input that chooses none of it reads nothing again. */
function readChoicesKey({ request, machineId, directory }: RunStart): string {
    const sources = { request, savedSources: [] };
    const { providerConnectionIds, roleIds, startAgentTargets } = readWorkflowRunSignInNeedsV1(sources);
    return stableJsonStringify([machineId, directory ?? null, request.source, request.roleOverrides ?? null, [...providerConnectionIds], [...roleIds],
        readWorkflowRunLaunchSelectionsV1(sources),
        readWorkflowStartContentProbesV1({ ...sources, agentTargets: startAgentTargets.values(), cwd: directory ?? undefined })]);
}

/** What goes along with a start on somebody else's computer. `null` start: nothing to say. */
export function useWorkflowRunSignInPurposes(serverId: string | null | undefined, start: RunStart | null): readonly string[] | undefined {
    const { binding } = useServerCredentialAccountScopeBinding(start ? serverId : null);
    const key = React.useMemo(() => start ? readChoicesKey(start) : null, [start]);
    const startRef = React.useRef(start);
    startRef.current = start;
    const [read, setRead] = React.useState<Readonly<{ key: string; purposes: readonly string[] }> | null>(null);
    React.useEffect(() => {
        const current = startRef.current;
        if (!binding || key === null || !current) return;
        const abort = new AbortController();
        void (async () => {
            const { readWorkflowRunSignInPurposes } = await import('@/sync/ops/actions/readWorkflowRunSignInPurposes');
            const account = await captureLazyActionAccountContext(binding.scope.serverId, abort.signal, undefined, binding.scope);
            try {
                const purposes = await readWorkflowRunSignInPurposes(account, current.request, current, abort.signal);
                if (!abort.signal.aborted) setRead({ key, purposes });
            } finally {
                account.dispose();
            }
            // The start reads the same and refuses with the reason; an unread choice only stays unnamed here.
        })().catch(() => {});
        return () => abort.abort();
    }, [binding, key]);
    return read && read.key === key ? read.purposes : undefined;
}
