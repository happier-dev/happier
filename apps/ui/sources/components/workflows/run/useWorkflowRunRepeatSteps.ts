import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { prepareWorkflowRunStartV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';

type RepeatSource = Readonly<{
    runId: string;
    steps: 'last' | 'first';
    /** The Run as it is shown; the reader answers with the chosen steps instead. */
    definition: WorkflowDefinitionV1;
    inputs: Readonly<Record<string, JsonValue>>;
    machineId: string;
}>;

export type WorkflowRunRepeatSteps =
    | Readonly<{ kind: 'ready'; definition: WorkflowDefinitionV1 }>
    | Readonly<{ kind: 'refused'; problem: WorkflowProblemPresentation }>;

/** The steps a repeat of a changed Run starts with, from the reader its start uses too. `null`: nothing read yet. */
export function useWorkflowRunRepeatSteps(serverId: string | null | undefined, source: RepeatSource | null): WorkflowRunRepeatSteps | null {
    const { binding } = useServerCredentialAccountScopeBinding(source ? serverId : null);
    const [read, setRead] = React.useState<Readonly<{ source: RepeatSource; answer: WorkflowRunRepeatSteps }> | null>(null);
    React.useEffect(() => {
        if (!binding || !source) return;
        const abort = new AbortController();
        const { signal } = abort;
        const settle = (answer: WorkflowRunRepeatSteps) => { if (!signal.aborted) setRead({ source, answer }); };
        void (async () => {
            const { prepareAccountWorkflowReplaySource, readRunStartChoicesContentRoot } = await import('@/sync/api/externalActionAccountTransport');
            const account = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
            try {
                const contentRoot = await account.resolveAccountMode(signal) === 'e2ee' ? await readRunStartChoicesContentRoot(account, signal) : undefined;
                const { definition, inputs, runId, steps, machineId } = source;
                const prepared = await prepareAccountWorkflowReplaySource(account,
                    prepareWorkflowRunStartV1({ definition, inputs, replay: { runId, steps } }), machineId, contentRoot, signal);
                const selected = prepared?.selectedRepeat;
                if (!selected) throw new Error('workflow_repeat_steps_unavailable');
                settle({ kind: 'ready', definition: selected.source.definition });
            } finally {
                account.dispose();
            }
        })().catch(error => {
            const failure = parseActionExecuteFailure(error);
            settle({ kind: 'refused', problem: resolveWorkflowProblemPresentation(failure
                ? new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure: WorkflowActionFailureV1Schema.safeParse(failure).data, actionFailure: failure }) : error) });
        });
        return () => abort.abort();
    }, [binding, source]);
    return read && read.source === source ? read.answer : null;
}
