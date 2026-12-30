import * as React from 'react';
import { readRoleStartKindRefusalV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { DiscussionCrewParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

import { readCrewRowStartSetupV1 } from '@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import type { SessionStartPreview } from '@/components/sessions/new/resolveSessionStartPreview';
import { groupDiscussionCrewStartPreviews } from './resolveDiscussionCrewStartPreviews';
import { useDiscussionCrewStartPreviews } from './useDiscussionCrewStartPreviews';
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
    | Readonly<{ state: 'ready'; launch: DiscussionCrewParticipantLaunchV1; machineId: string | null; startPreview?: SessionStartPreview }>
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
    const { startEntryForRow, startEngineForRow, agentIdForRow, presetForRow, setupProblemForRow, engineLabelForRow } = useCrewRowEngines({
        scope: input.scope, roleEntries: roles.entries, enabled: readingMembers });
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
    const roster = input.roster;
    const draftAgents = input.draftAgents;
    const crewId = input.crewId;
    const { serverId, accountId } = input.scope;
    const scope = React.useMemo(() => ({ serverId, accountId }), [serverId, accountId]);
    const { members: planned, rows } = React.useMemo(() => {
        const members: DiscussionCrewPickerMember[] = [];
        const rows: Parameters<typeof useDiscussionCrewStartPreviews>[1][number][] = [];
        if (!enabled || !opened || !crewId || roles.status === 'loading') return { members, rows };
        const invited = findInvitedCrewRows(roster, crewId);
        for (const draft of draftAgents ?? []) {
            const launch = readCrewDraftLaunch(draft);
            if (launch?.crewId === crewId) invited.set(launch.crewRowId, draft.participantSlotId);
        }
        const place = resolveNewParticipantPlace({ scope, launchMachines: resolveNewParticipantLaunchMachines(scope, machines) });
        const fallback = place && { ...projectNewParticipantPlace(place), serverId };
        const byRole = new Map(roles.entries.map(role => [role.roleId, role]));
        for (const row of [...(opened.lead ? [opened.lead] : []), ...opened.members]) {
            if (row.parentRowId !== undefined) continue;
            const role = row.roleId ? byRole.get(row.roleId) : undefined;
            const name = crewRowTitle(row, role, roles.status);
            const modelLabel = engineLabelForRow(row);
            const facts = { crewRowId: row.rowId, name, job: row.job,
                agentId: agentIdForRow(row) ?? null, ...(modelLabel ? { modelLabel } : {}) };
            if (invited.has(row.rowId)) { members.push({ ...facts, state: 'invited' }); continue; }
            const problem = setupProblemForRow(row);
            const entry = startEntryForRow(row);
            const identity = entry?.agentCatalogEntry.identity;
            const reason: DiscussionCrewUnavailableReason | null = row.setup?.kind === 'crew' ? 'setup_is_a_crew'
                : row.as === 'subagent' ? 'background'
                : crewRoleProblem(row, role, roles.status) ? 'role_target_unavailable'
                : role && readRoleStartKindRefusalV1(role.role, 'session') ? 'role_runs_as_mismatch'
                : problem?.kind === 'gone' ? 'target_unavailable'
                : problem?.kind === 'agentChangesFiles' ? 'agent_workspace_write_denial_unavailable'
                : !identity ? 'no_setup' : null;
            if (reason || !identity || !entry) {
                members.push({ ...facts, state: 'cannotAnswer', reason: reason ?? 'no_setup' });
                continue;
            }
            const modelId = startEngineForRow(row)?.modelId;
            const preset = presetForRow(row);
            const documents = { row: readCrewRowStartSetupV1(row.setup, preset), role: role?.role };
            const start = defaults.status === 'ready' && (row.setup?.kind !== 'preset' || preset)
                ? prepareSessionSpawnStartV1(fallback ? { discussionPlacementFallback: fallback } : {}, {
                    documents,
                    managed: defaults.context, routingFor: () => undefined, deferredRouting: true,
                }) : null;
            const placement = start?.ok ? start.placement.value : undefined;
            const machineId = placement?.kind === 'machine' ? placement.target.machineId : null;
            const chosen = parseBackendTargetKeyV2(entry.backendTargetKey);
            const target = start?.ok && start.agentTarget ? start.agentTarget : chosen;
            if (start?.ok && target.kind === 'agent') {
                const machine = machines?.find(candidate => candidate.id === machineId);
                rows.push({ crewRowId: row.rowId, target, agentName: entry.title, documents,
                    prepared: start,
                    computer: machineId ? { id: machineId, name: machine ? getMachineSentenceName(machine) : null } : null });
            }
            members.push({ ...facts, machineId, state: 'ready', launch: { kind: 'crew_member', crewId, crewRowId: row.rowId,
                display: { name, agentIdentity: identity, ...(modelId ? { modelId } : {}) } } });
        }
        return { members, rows };
    }, [enabled, opened, crewId, roles.status, roles.entries, roster, draftAgents, scope, serverId, machines, defaults,
        startEntryForRow, startEngineForRow, agentIdForRow, presetForRow, setupProblemForRow, engineLabelForRow]);
    const previews = useDiscussionCrewStartPreviews(scope, rows);
    const members = React.useMemo(() => planned.map(member => member.state === 'ready'
        ? { ...member, startPreview: previews.get(member.crewRowId) } : member), [planned, previews]);
    const groupStartPreviews = React.useCallback((chosenRowIds: ReadonlySet<string>) => groupDiscussionCrewStartPreviews(
        members.flatMap(member => member.state === 'ready' && member.startPreview && chosenRowIds.has(member.crewRowId)
            ? [{ name: member.name, preview: member.startPreview }] : [])), [members]);
    return { crews, members, groupStartPreviews, pending: input.open && !errorCode && (!enabled || collection.pending
        || (input.crewId !== null && (!detail.result || roles.status === 'loading'))),
        errorCode, retry, ...(enabled && collection.cursor ? { more: collection.more } : {}) };
}
