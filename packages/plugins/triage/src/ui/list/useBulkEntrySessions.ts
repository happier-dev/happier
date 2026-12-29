import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { projectPluginActionControlExecutionV1 } from '@happier-dev/plugin-ui/hostApi';
import { usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { createTriageBulkEntrySessionsController, type TriageBulkHostV1, type TriageBulkSessionsOptionsV1, type TriageBulkSessionsControllerV1 } from '../../sessions/bulkEntrySessionsController.js';
export * from '../../sessions/bulkEntrySessionsController.js';

export type TriageBulkSessionsUiControllerV1 = Omit<TriageBulkSessionsControllerV1, 'settleAction'> & Readonly<{ settleAction: PluginUiActionControlController['onSettled'] }>;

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
    const settleAction = React.useCallback<PluginUiActionControlController['onSettled']>(execution => {
        owner.getSnapshot().settleAction(projectPluginActionControlExecutionV1(execution, text));
    }, [owner, text]);
    return React.useMemo(() => ({ ...snapshot, settleAction, cancel, reset }), [snapshot, settleAction, cancel, reset]);
}
