import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import type { PluginUiHostApi, SelectActionInputResult } from '@happier-dev/plugin-sdk/ui';
import type { TriageActionV1 } from '../settings/actions.js';
import { readTriageInvestigationAgentV1 } from './agentTarget.js';
import { readTriageActionProfileV1, type TriageActionResolutionHostV1 } from './actionResolution.js';
import type { TriageForgeIdentityV1 } from './launchPlacement.js';
import { readTriageExistingSessionWorkspaceQueryV1, type TriageOwnedTaskProjectV1 } from './existingSessionEligibility.js';

export type TriageEntrySessionStartChoicesHostV1 = TriageActionResolutionHostV1;

export type TriageEntrySessionStartTargetV1 =
    | Readonly<{ status: 'idle' | 'loading' | 'unavailable' }>
    | Readonly<{
        status: 'ready';
        agent: Readonly<{ targetKey: string; label: string; agentTarget: AgentExecutionTargetV1 }> | null;
    }>;

/** Presentation reads the selected profile and its Agent inventory. */
export async function readTriageEntrySessionStartTargetV1(
    host: TriageEntrySessionStartChoicesHostV1,
    profileId: TriageActionV1['profileId'],
    options?: PluginCancellationOptions & Readonly<{ preferredAgentTargetKey?: string }>,
): Promise<TriageEntrySessionStartTargetV1> {
    try {
        const profile = profileId === null ? null : await readTriageActionProfileV1(host, profileId, options);
        if (profile !== null && profile.status !== 'read') return { status: 'unavailable' };
        const inventory = await readTriageInvestigationAgentV1(host, profile?.preferredAgentTargetKey ?? options?.preferredAgentTargetKey, options);
        if (inventory.selection.status === 'unavailable') return { status: 'unavailable' };
        return {
            status: 'ready',
            agent: inventory.selection.status === 'resolved' && inventory.selected !== undefined
                ? { ...inventory.selected, agentTarget: inventory.selection.agentTarget } : null,
        };
    } catch { return { status: 'unavailable' }; }
}

export async function selectTriageSendRecipientV1(
    host: Pick<PluginUiHostApi, 'selectActionInput'>,
    eligibility: Readonly<{
        action: Pick<TriageActionV1, 'workspaceMode'> | null;
        repository?: TriageForgeIdentityV1;
        ownedTaskProject?: TriageOwnedTaskProjectV1;
    }>,
    options?: PluginCancellationOptions,
): Promise<SelectActionInputResult> {
    if (options?.signal?.aborted || eligibility.action === null) return { kind: 'cancelled' };
    return await host.selectActionInput({
        hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
        sessionCandidateQuery: readTriageExistingSessionWorkspaceQueryV1(
            eligibility.action.workspaceMode, eligibility.repository, eligibility.ownedTaskProject,
        ),
    }, options);
}
