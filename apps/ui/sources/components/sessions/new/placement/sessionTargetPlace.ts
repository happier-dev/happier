import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { proposeMachineIsolationOutcome } from '@/sync/domains/machines/machineIsolationPolicy';
import { t } from '@/text';
import { readSessionPathName } from '@/utils/sessions/formatPathRelativeToHome';

import type { RemoteWorkspaceOutcomeProps } from './remoteWorkspacePlacementPresentation';

/** The sandbox or server folder a new Session's Agent would run in; null while it runs on the computer itself. */
export type SessionTargetPlace = Readonly<{ kind: 'sandbox' } | { kind: 'workspace'; name: string }>;

type Isolation = NonNullable<ReturnType<typeof proposeMachineIsolationOutcome>>;

export function resolveSessionTargetPlace(input: Readonly<{
    /** A new computer or the cloud: the Agent isn't delivered from this computer. */
    startsElsewhere: boolean;
    remoteWorkspace: Pick<RemoteWorkspaceOutcomeProps, 'placement' | 'agent' | 'workspaceName' | 'rootPath'> | null;
    isolation: Readonly<{ status: Isolation['status']; choice?: Readonly<{ kind: 'directly' | 'sandbox' }> }> | null;
}>): SessionTargetPlace | null {
    if (input.startsElsewhere) return null;
    const workspace = input.remoteWorkspace;
    if (workspace) return workspace.placement === 'in_place' && workspace.agent === 'workspace'
        ? { kind: 'workspace', name: workspace.workspaceName?.trim() || readSessionPathName(workspace.rootPath) || workspace.rootPath }
        : null;
    return input.isolation?.choice?.kind === 'sandbox' ? { kind: 'sandbox' } : null;
}

/** Why this Agent can't start in the chosen place. The computer says it; an unset answer leaves it to the start. */
export function describeAgentPlaceRefusal(
    agent: Pick<MachineAgent, 'title' | 'runsInSessionTarget'> | null | undefined,
    place: SessionTargetPlace | null,
): string | null {
    if (!place || agent?.runsInSessionTarget !== false) return null;
    return place.kind === 'sandbox' ? t('machineAgents.cannotRunInSandbox', { agent: agent.title })
        : t('machineAgents.cannotRunInPlace', { agent: agent.title, place: place.name });
}
