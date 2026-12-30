import * as React from 'react';
import { readRoleStartKindRefusalV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { DiscussionCrewParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

import { readCrewRowStartSetupV1 } from '@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';

import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import { projectNewParticipantPlace, resolveNewParticipantLaunchMachines, resolveNewParticipantPlace } from '@/sync/domains/discussions/resolveNewParticipantPlace';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewRoleProblem, crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { useCrewCollection, useCrewDetail, useCrewChanges, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { useCrewRowEngines } from '@/components/settings/crews/useCrewRowEngines';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { findInvitedCrewRows, readCrewDraftLaunch, type QueuedDiscussionAgent } from './draftDiscussionAgents';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';

export type DiscussionCrewUnavailableReason =
    | 'setup_is_a_crew' | 'background' | 'no_setup' | 'role_target_unavailable'
    | 'role_runs_as_mismatch' | 'target_unavailable' | 'agent_workspace_write_denial_unavailable'
    | 'crew_row_unavailable';

export type DiscussionCrewPickerMember = Readonly<{
    crewRowId: string; name: string; job: string; agentId: string | null; modelLabel?: string;
}> & (
    | Readonly<{ state: 'ready'; launch: DiscussionCrewParticipantLaunchV1; machineId: string | null }>
    | Readonly<{ state: 'invited' }>
    | Readonly<{ state: 'cannotAnswer'; reason: DiscussionCrewUnavailableReason }>
);

export function useDiscussionCrewPicker(input: Readonly<{
    scope: ServerAccountScope;
    open: boolean;
    crewId: string | null;
    roster?: DiscussionParticipantRoster | null;
    draftAgents?: readonly QueuedDiscussionAgent[];
}>) {
    const { api, binding, ready } = useScopedCrewActions(input.scope.serverId, input.open);
    const enabled = input.open && ready && binding?.scope.accountId === input.scope.accountId
        && binding.scope.serverId === input.scope.serverId;
    const collection = useCrewCollection(api, enabled);
    useCrewChanges({ binding, ready: enabled }, collection.refresh);
    const detail = useCrewDetail(api, input.crewId, enabled, binding);
    const roles = useRoleCatalog(input.scope.serverId, binding ?? undefined, enabled && input.crewId !== null);
    const readingMembers = enabled && input.crewId !== null;
    const engines = useCrewRowEngines({ scope: input.scope, roleEntries: roles.entries, enabled: readingMembers });
    const machines = useMachineListForServer(input.scope.serverId, readingMembers, true, 'launch');
    const { read: defaults } = useManagedSessionDefaults({ serverId: input.scope.serverId, teamId: null,
        agentTargetKey: '', enabled: readingMembers });
    const retry = React.useCallback(() => {
        collection.refresh();
        if (input.crewId !== null) detail.retry();
    }, [collection.refresh, detail.retry, input.crewId]);
    const opened = detail.result?.ok ? detail.result.value.crew : null;
    const errorCode = collection.failure?.errorCode ?? (detail.result?.ok === false ? detail.result.errorCode : null);
    const crews = React.useMemo(() => collection.items.filter(crew => crew.marks.length > 0), [collection.items]);
    const members: readonly DiscussionCrewPickerMember[] = !enabled || !opened || input.crewId === null || roles.status === 'loading' ? [] : (() => {
        const crewId = input.crewId;
        const invited = findInvitedCrewRows(input.roster, crewId);
        for (const draft of input.draftAgents ?? []) {
            const launch = readCrewDraftLaunch(draft);
            if (launch?.crewId === crewId) invited.set(launch.crewRowId, draft.participantSlotId);
        }
        const place = resolveNewParticipantPlace({ scope: input.scope, launchMachines: resolveNewParticipantLaunchMachines(input.scope, machines) });
        const fallback = place && { ...projectNewParticipantPlace(place), serverId: input.scope.serverId };
        const byRole = new Map(roles.entries.map(role => [role.roleId, role]));
        return [...(opened.lead ? [opened.lead] : []), ...opened.members].filter(row => row.parentRowId === undefined).map(row => {
            const role = row.roleId ? byRole.get(row.roleId) : undefined;
            const name = crewRowTitle(row, role, roles.status);
            const modelLabel = engines.engineLabelForRow(row);
            const facts = { crewRowId: row.rowId, name, job: row.job,
                agentId: engines.agentIdForRow(row) ?? null, ...(modelLabel ? { modelLabel } : {}) };
            if (invited.has(row.rowId)) return { ...facts, state: 'invited' };
            const problem = engines.setupProblemForRow(row);
            const identity = engines.startIdentityForRow(row);
            const reason: DiscussionCrewUnavailableReason | null = row.setup?.kind === 'crew' ? 'setup_is_a_crew'
                : row.as === 'subagent' ? 'background'
                : crewRoleProblem(row, role, roles.status) ? 'role_target_unavailable'
                : role && readRoleStartKindRefusalV1(role.role, 'session') ? 'role_runs_as_mismatch'
                : problem?.kind === 'gone' ? 'target_unavailable'
                : problem?.kind === 'agentChangesFiles' ? 'agent_workspace_write_denial_unavailable'
                : !identity ? 'no_setup' : null;
            if (reason || !identity) return { ...facts, state: 'cannotAnswer', reason: reason ?? 'no_setup' };
            const modelId = engines.startEngineForRow(row)?.modelId;
            const preset = engines.presetForRow(row);
            const start = defaults.status === 'ready' && (row.setup?.kind !== 'preset' || preset)
                ? prepareSessionSpawnStartV1(fallback ? { discussionPlacementFallback: fallback } : {}, {
                    documents: { row: readCrewRowStartSetupV1(row.setup, preset) },
                    managed: defaults.context, routingFor: () => undefined, deferredRouting: true,
                }) : null;
            const placement = start?.ok ? start.placement.value : undefined;
            const machineId = placement?.kind === 'machine' ? placement.target.machineId : null;
            return { ...facts, machineId, state: 'ready', launch: { kind: 'crew_member', crewId, crewRowId: row.rowId,
                display: { name, agentIdentity: identity, ...(modelId ? { modelId } : {}) } } };
        });
    })();
    return { crews, members, pending: input.open && !errorCode && (!enabled || collection.pending
        || (input.crewId !== null && (!detail.result || roles.status === 'loading'))),
        errorCode, retry, ...(enabled && collection.cursor ? { more: collection.more } : {}) };
}
