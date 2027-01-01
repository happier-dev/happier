import * as React from 'react';
import type { WorkflowInvocationListResultV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { isMorningDigestWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/morningDigest';
import { readMorningDigestV1, type MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';

type Read = Readonly<{ of: string; brief: MorningDigestV1 | null; problem: string | null }>;

/** The brief one ended Run holds. `opened` is the Run where a page already has it; otherwise it is opened here. */
export function useMorningBrief(input: Readonly<{
    runId: string | null;
    opened?: WorkflowRunGetResultV1 | null;
    lifetime: ServerAccountScopeLifetime | null;
}>): Readonly<{ brief: MorningDigestV1 | null; problem: string | null; retry: () => void }> {
    const { runId, lifetime } = input;
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => setAttempt(count => count + 1), []);
    const [read, setRead] = React.useState<Read | null>(null);
    const held = input.opened;
    const latest = React.useRef(held);
    latest.current = held;
    // A Run that has ended doesn't change: its page's later reads of it are the same brief.
    const readable = runId !== null && lifetime !== null
        && (held === undefined || held !== null && isMorningDigestWorkflowV1(held.definition) && isTerminalWorkflowRunState(held.run.state));
    React.useEffect(() => {
        if (!readable || runId === null) return;
        const asking = new AbortController();
        const { signal } = asking;
        const actions = createWorkflowRunDetailActions({ accountLifetime: lifetime });
        void (async () => {
            const opened = latest.current ?? await actions.getRun(runId, signal, { includeUsage: false });
            const root = opened.checkpoint?.rootRecordId;
            if (root === undefined || !isMorningDigestWorkflowV1(opened.definition)) return null;
            const details: NonNullable<WorkflowInvocationListResultV1['invocationDetails']>[number][] = [];
            let cursor: string | undefined;
            do {
                const page = await actions.listInvocations({ runId, parentRecordId: root, includeContent: true, ...(cursor === undefined ? {} : { cursor }) }, signal);
                details.push(...(page.invocationDetails ?? []));
                cursor = page.nextCursor ?? undefined;
            } while (cursor !== undefined);
            return readMorningDigestV1(opened, details);
        })().then(
            brief => { if (!signal.aborted) setRead({ of: runId, brief, problem: null }); },
            error => { if (!signal.aborted) setRead({ of: runId, brief: null, problem: resolveWorkflowProblemPresentation(error).message }); });
        return () => asking.abort();
    }, [attempt, lifetime, readable, runId]);
    const current = readable && read?.of === runId ? read : null;
    return { brief: current?.brief ?? null, problem: current?.problem ?? null, retry };
}
