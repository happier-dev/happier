import * as React from 'react';
import { useSessionAgentStartOpener } from '@/components/sessions/agents/launch/useSessionAgentStartOpener';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { isRunQaReviewInput } from '@/components/reviews/start/reviewTryItDraft';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { openGlobalReviewExecutionRunDraft } from './openGlobalReviewExecutionRunDraft';
import { prepareExecutionRunLauncherDraft, prepareSessionRunQaDraft, type ExecutionRunLauncherDraftSeed } from './prepareExecutionRunLauncherDraft';

/** Opens the shared Run authoring body in its Session pane or, for Run QA and a global Review, its existing modal. */
export function useOpenExecutionRunLauncherDraft(): (seed: ExecutionRunLauncherDraftSeed) => Promise<void> {
    const openStart = useSessionAgentStartOpener();
    const instanceKey = useDestinationInstanceKey();
    const commandBridge = useCurrentUiContextCommandBridge({ foregroundLocalCommands: true });
    return React.useCallback(async (seed: ExecutionRunLauncherDraftSeed) => {
        const runQaInput = seed.sessionId !== null && seed.actionId === 'review.start' && seed.input && isRunQaReviewInput(seed.input)
            ? seed.input : null;
        if (seed.sessionId === null || runQaInput) {
            if (seed.sessionId !== null && runQaInput) prepareSessionRunQaDraft({ ...seed, input: runQaInput });
            const active = captureActiveServerAccountScopeLifetime();
            // A Session or Project of another connected Home starts with that Home's own Account.
            const lifetime = active && areServerAccountScopesEqual(active.scope, seed.scope) ? active
                : readCurrentServerCredentialAccountScopeLifetime(seed.scope.serverId);
            if (lifetime) await openGlobalReviewExecutionRunDraft(seed, lifetime, commandBridge);
            return;
        }
        const tab = prepareExecutionRunLauncherDraft(seed);
        openStart(createSessionPaneScopeId(seed.sessionId, seed.scope.serverId, instanceKey), tab);
    }, [commandBridge, instanceKey, openStart]);
}
