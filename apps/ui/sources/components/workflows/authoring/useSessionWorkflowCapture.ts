import { useMemo } from 'react';
import { captureWorkflowSessionDefinition, listWorkflowSessionCaptureSources,
    type WorkflowSessionCaptureSelection } from '@/sync/domains/workflows/workflowDefinitionActions';
import { prepareWorkflowCaptureEditorEntry } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** Use the panel's presentation signal to retire reads and its pending editor entry on close or retarget. */
export function useSessionWorkflowCapture({ session, accountLifetime }: Readonly<{
    session: WorkflowSessionCaptureSelection['session'];
    accountLifetime: ServerAccountScopeLifetime;
}>) {
    const { sessionId, serverId } = session;
    return useMemo(() => {
        const address = { sessionId, serverId };
        return {
            loadSources(signal?: AbortSignal) {
                return listWorkflowSessionCaptureSources(address, accountLifetime, signal);
            },
            async capture(selection: Omit<WorkflowSessionCaptureSelection, 'kind' | 'session'>, signal?: AbortSignal) {
                const draft = await captureWorkflowSessionDefinition({ ...selection, kind: 'session', session: address }, accountLifetime, signal);
                if (signal?.aborted || !accountLifetime.isCurrent()) return null;
                return {
                    draft,
                    prepareEditorEntry() {
                        return signal?.aborted ? null : prepareWorkflowCaptureEditorEntry(draft, accountLifetime);
                    },
                };
            },
        };
    }, [accountLifetime, serverId, sessionId]);
}
