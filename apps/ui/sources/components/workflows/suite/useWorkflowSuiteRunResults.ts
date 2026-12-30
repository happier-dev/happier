import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowSuiteRunsMemberResults } from '@/sync/domains/workflows/workflowRunListActions';

export type WorkflowSuiteRunResults = ReadonlyMap<string, readonly WorkflowSuiteMemberResultV1[]>;
const NOTHING_READ: WorkflowSuiteRunResults = new Map();

/**
 * What the tests of these finished Runs came to. A finished Run doesn't change, so each is asked for once; one whose
 * answer didn't arrive keeps its Run's own word.
 */
export function useWorkflowSuiteRunResults(params: Readonly<{
    finishedRunIds: readonly string[];
    accountLifetime: ServerAccountScopeLifetime | null;
}>): WorkflowSuiteRunResults {
    const { accountLifetime } = params;
    const [held, setHeld] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime | null; results: WorkflowSuiteRunResults }>>(
        { lifetime: accountLifetime, results: NOTHING_READ });
    const results = held.lifetime === accountLifetime ? held.results : NOTHING_READ;
    const missing = params.finishedRunIds.filter((id) => !results.has(id)).join(' ');
    React.useEffect(() => {
        if (missing === '' || accountLifetime === null) return;
        const controller = new AbortController();
        void readWorkflowSuiteRunsMemberResults({ runIds: missing.split(' '), signal: controller.signal, accountLifetime }).then((read) => {
            if (controller.signal.aborted) return;
            setHeld((current) => ({ lifetime: accountLifetime,
                results: new Map([...(current.lifetime === accountLifetime ? current.results : NOTHING_READ), ...read]) }));
        }, () => undefined);
        return () => controller.abort();
    }, [accountLifetime, missing]);
    return results;
}
