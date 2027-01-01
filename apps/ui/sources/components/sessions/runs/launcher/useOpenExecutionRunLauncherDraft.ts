import * as React from 'react';
import { useSessionAgentStartOpener } from '@/components/sessions/agents/launch/useSessionAgentStartOpener';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { openGlobalReviewExecutionRunDraft } from './openGlobalReviewExecutionRunDraft';
import { prepareExecutionRunLauncherDraft, type ExecutionRunLauncherDraftSeed } from './prepareExecutionRunLauncherDraft';

/** Opens the shared Run authoring body in its Session pane or, for a global Review, its existing modal. */
export function useOpenExecutionRunLauncherDraft(): (seed: ExecutionRunLauncherDraftSeed) => Promise<void> {
    const openStart = useSessionAgentStartOpener();
    const instanceKey = useDestinationInstanceKey();
    const commandBridge = useCurrentUiContextCommandBridge({ foregroundLocalCommands: true });
    return React.useCallback(async (seed: ExecutionRunLauncherDraftSeed) => {
        if (seed.sessionId === null) {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (lifetime) await openGlobalReviewExecutionRunDraft(seed, lifetime, commandBridge);
            return;
        }
        const tab = prepareExecutionRunLauncherDraft(seed);
        openStart(createSessionPaneScopeId(seed.sessionId, seed.scope.serverId, instanceKey), tab);
    }, [commandBridge, instanceKey, openStart]);
}
