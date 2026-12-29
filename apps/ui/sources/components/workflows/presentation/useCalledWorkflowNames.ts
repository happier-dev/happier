import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useWorkflowReferenceTitles } from './workflowReferenceOptions';

const NO_CALLS: readonly Readonly<{ blockId: string; ref: string }>[] = Object.freeze([]);

/**
 * The names of the workflows a definition calls without naming the step itself, by block: "Checkout" instead of
 * "Run a workflow". A Run keeps no title of a called workflow, so this is the name it has now.
 */
export function useCalledWorkflowNames(
    definition: Pick<WorkflowDefinitionV1, 'blocks' | 'onRunFailure' | 'alwaysAtEnd'> | null,
    accountLifetime?: ServerAccountScopeLifetime | null,
): Readonly<Record<string, string>> {
    const calls = React.useMemo(() => {
        const unnamed = definition === null ? [] : walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
            .flatMap((block) => block.kind === 'workflow' && !block.name?.trim() ? [{ blockId: block.id, ref: block.workflowRef }] : []);
        return unnamed.length === 0 ? NO_CALLS : unnamed;
    }, [definition]);
    const refs = React.useMemo(() => [...new Set(calls.map((call) => call.ref))], [calls]);
    const title = useWorkflowReferenceTitles(refs, refs.length > 0, accountLifetime);
    return React.useMemo(() => Object.fromEntries(calls.flatMap(({ blockId, ref }) => {
        const parsed = parseWorkflowDefinitionRefV1(ref);
        const name = parsed?.kind === 'repo' ? parsed.path.slice(parsed.path.lastIndexOf('/') + 1).replace(/\.ya?ml$/, '') : title(ref);
        return name ? [[blockId, name] as const] : [];
    })), [calls, title]);
}
