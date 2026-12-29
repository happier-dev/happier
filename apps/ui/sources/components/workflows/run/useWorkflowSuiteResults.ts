import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { isTerminalWorkflowInvocationLifecycle } from '@/components/work/status/resolveWorkStatusTone';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowSuiteMemberResults } from '@/sync/domains/workflows/workflowRunListActions';

import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';

/** What the outcome owner says about a suite's tests. An older answer stays while a newer one is read. */
export type WorkflowSuiteResultsRead = Readonly<{
    results: readonly WorkflowSuiteMemberResultV1[] | null;
    /** The latest read failed; the retry reads again. */
    retry?: () => void;
}>;

type Held = Readonly<{ runId: string; results: readonly WorkflowSuiteMemberResultV1[] | null; failed: boolean }>;

/**
 * Reads a suite's test outcomes when its Run opens and again whenever a test of its own settles, one read at a time.
 * `null` for a Run that is not a suite, or whose content this device can't open.
 */
export function useWorkflowSuiteResults(params: Readonly<{
    run: Readonly<{ id: string; state: string }> | null;
    definition: WorkflowDefinitionV1 | null;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    enabled: boolean;
}>): WorkflowSuiteResultsRead | null {
    const suite = params.definition?.purpose === 'suite';
    const runId = suite ? params.run?.id ?? null : null;
    const settled = React.useMemo(() => !suite ? '' : params.invocations.flatMap((row) => {
        const path = params.structure.get(row.id)?.invocationPath;
        return path && !path.scope.some((marker) => marker.kind === 'workflow') && isTerminalWorkflowInvocationLifecycle(row.lifecycle)
            ? [`${row.id}:${row.lifecycle}`] : [];
    }).sort().join(' '), [params.invocations, params.structure, suite]);
    const [held, setHeld] = React.useState<Held | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const wanted = `${params.run?.state ?? ''} ${settled} ${attempt}`;
    const wantedRef = React.useRef(wanted);
    wantedRef.current = wanted;
    const reading = React.useRef<AbortController | null>(null);
    const { accountLifetime, enabled } = params;
    React.useEffect(() => () => { reading.current?.abort(); reading.current = null; }, [runId, accountLifetime, enabled]);
    React.useEffect(() => {
        if (runId === null || !enabled || accountLifetime === null || reading.current !== null) return;
        const controller = new AbortController();
        reading.current = controller;
        void (async () => {
            for (;;) {
                const read = wantedRef.current;
                try {
                    const results = await readWorkflowSuiteMemberResults({ runId, signal: controller.signal, accountLifetime });
                    if (controller.signal.aborted) return;
                    setHeld({ runId, results, failed: false });
                } catch {
                    if (controller.signal.aborted) return;
                    setHeld((previous) => ({ runId, results: previous?.runId === runId ? previous.results : null, failed: true }));
                }
                // Tests that settled meanwhile ask for one more read, never one each.
                if (wantedRef.current === read) break;
            }
            if (reading.current === controller) reading.current = null;
        })();
    }, [runId, enabled, accountLifetime, wanted]);
    const retry = React.useCallback(() => setAttempt((count) => count + 1), []);
    return React.useMemo(() => runId === null ? null
        : held?.runId !== runId ? { results: null } : { results: held.results, ...(held.failed ? { retry } : {}) }, [held, retry, runId]);
}
