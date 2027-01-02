import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { projectPluginActionControlExecutionV1 } from '@happier-dev/plugin-ui/hostApi';
import { usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import type { TriageMountedActionsV1 } from '../actions/useTriageActions.js';
import { createTriageBulkEntrySessionsController, type TriageBulkHostV1, type TriageBulkSessionsOptionsV1, type TriageBulkSessionsControllerV1, type TriageBulkSessionsRequestV1 } from '../../sessions/bulkEntrySessionsController.js';
export * from '../../sessions/bulkEntrySessionsController.js';

export type TriageBulkSessionsUiControllerV1 = Omit<TriageBulkSessionsControllerV1, 'settleAction'> & Readonly<{ settleAction: PluginUiActionControlController['onSettled'] }>;
type BulkSelection = Pick<TriageBulkSessionsRequestV1, 'entries' | 'unavailableKeys' | 'selectedMachine'>;

export function readTriageBulkWorkflowSubjectsV1(entries: BulkSelection['entries']) {
    return [...new Set(entries.flatMap(({ workflowSubject }) => workflowSubject === null ? [] : [workflowSubject]))];
}

/** Revalidate the configured Action and read the selected rows again immediately before dispatch. */
export async function runTriageConfiguredBulkStartV1(input: Readonly<{
    configuredActions: Pick<TriageMountedActionsV1, 'resolveForExecution'>;
    bulk: Pick<TriageBulkSessionsUiControllerV1, 'run'>;
    action: TriageBulkSessionsRequestV1['action'];
    destination: TriageBulkSessionsRequestV1['destination'];
    subjects: ReturnType<typeof readTriageBulkWorkflowSubjectsV1>;
    readSelection(): BulkSelection | null;
}>): Promise<'resolved' | 'missing' | 'unavailable' | 'cancelled'> {
    const executable = await input.configuredActions.resolveForExecution(input.action.actionId, input.subjects);
    if (executable.status !== 'resolved') return executable.status;
    const selected = input.readSelection();
    if (selected === null) return 'cancelled';
    input.bulk.run({ ...selected, action: executable.action, destination: input.destination });
    return 'resolved';
}

export function useTriageBulkEntrySessions(options?: TriageBulkSessionsOptionsV1): TriageBulkSessionsUiControllerV1 {
    const host = usePluginHostApi();
    const text = usePluginTranslation();
    const owner = React.useMemo(() => createTriageBulkEntrySessionsController(host as unknown as TriageBulkHostV1, options), [host, options?.mintCreationKey]);
    React.useEffect(() => { owner.activate(); return () => owner.dispose(); }, [owner]);
    const snapshot = React.useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
    const failure = snapshot.phase.kind === 'unavailable' || snapshot.phase.kind === 'settled' ? snapshot.phase.failure : undefined;
    React.useEffect(() => {
        // The bar says it in words where the press was made; the codes go to the diagnostics log.
        for (const code of failure?.codes ?? []) host.diagnostic({ code, severity: 'error' });
    }, [failure, host]);
    const cancel = React.useCallback(async () => {
        try { await owner.getSnapshot().cancel(); }
        catch (error) { await presentTriageMountedUiActionFailure(host, error, text); }
    }, [owner, host, text]);
    const reset = React.useCallback(async () => {
        try { await owner.getSnapshot().reset(); }
        catch (error) { await presentTriageMountedUiActionFailure(host, error, text); }
    }, [owner, host, text]);
    const run = React.useCallback<TriageBulkSessionsUiControllerV1['run']>(request => {
        owner.getSnapshot().run({ ...request, text });
    }, [owner, text]);
    const settleAction = React.useCallback<PluginUiActionControlController['onSettled']>(execution => {
        owner.getSnapshot().settleAction(projectPluginActionControlExecutionV1(execution, text));
    }, [owner, text]);
    return React.useMemo(() => ({ ...snapshot, run, settleAction, cancel, reset }), [snapshot, run, settleAction, cancel, reset]);
}
