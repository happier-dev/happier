import * as React from 'react';

import { supportsEditableSessionGoals, type AgentLookupId } from '@/agents/registry/registryUiBehavior';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { Session } from '@/sync/domains/state/storageTypes';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

export function useSessionGoalEditing(params: Readonly<{
    session: Session | null;
    agentId: AgentLookupId | null;
    daemonGoalControlsSupported: boolean;
    blocksNewOperation: boolean;
}>): Readonly<{ providerSupportsEditableSessionGoals: boolean; canEditSessionGoals: boolean }> {
    const { session, agentId, daemonGoalControlsSupported, blocksNewOperation } = params;
    const goalsFeatureEnabled = useFeatureEnabled(session ? 'agents.goals' : null);
    const providerSupportsEditableSessionGoals = React.useMemo(
        () => agentId && session ? supportsEditableSessionGoals({ agentId, session, daemonGoalControlsSupported }) : false,
        [agentId, daemonGoalControlsSupported, session],
    );
    return {
        providerSupportsEditableSessionGoals,
        canEditSessionGoals: !blocksNewOperation && isSessionGoalEditingAvailable({
            providerSupportsEditableGoals: providerSupportsEditableSessionGoals,
            goalsFeatureEnabled,
            hasWriteAccess: session !== null && hasSessionAgentInputAccess(session),
        }),
    };
}

export function isSessionGoalEditingAvailable(params: Readonly<{
    providerSupportsEditableGoals: boolean;
    goalsFeatureEnabled: boolean;
    /**
     * Whether the viewer can write to this session (owner, edit, or admin access). View-only
     * (`accessLevel === 'view'`) sessions may DISPLAY goal/work-state but must never expose enabled
     * goal mutation controls, so goal editability requires write access (G5/D4). The single
     * `canEditSessionGoals` gate computed from this drives both the above-input work-state badge
     * popover and the AgentInput goal chip, so read-only sessions cannot mutate goals via either.
     */
    hasWriteAccess: boolean;
}>): boolean {
    return params.providerSupportsEditableGoals
        && params.goalsFeatureEnabled
        && params.hasWriteAccess;
}
