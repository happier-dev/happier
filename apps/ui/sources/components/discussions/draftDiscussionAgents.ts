import * as React from 'react';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { DiscussionInviteSelection } from '@/sync/api/discussions/executableParticipantInvitation';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import {
    projectDiscussionParticipantManagementFailure,
    type DiscussionParticipantRoster,
    type useDiscussionParticipantManagement,
} from './useDiscussionParticipantManagement';
import type { DiscussionCrewPickerMember, DiscussionCrewUnavailableReason } from './useDiscussionCrewPicker';

/** A new agent chosen before its Discussion exists; the slot id stays the same when its invitation is repeated. */
export type DraftDiscussionAgent = Readonly<{ participantSlotId: string; selection: AuthoredExecutableParticipantSelectionV1 }>;
export type CrewAnswerPolicy = 'reads_only' | 'when_addressed';
export type QueuedDiscussionAgent = Readonly<{ participantSlotId: string; selection: DiscussionInviteSelection; startNow?: boolean; answerPolicy?: CrewAnswerPolicy;
    /** Once invited, it answers what names nobody here. */
    defaultResponder?: true }>;
export type DiscussionCrewInviteInput = Readonly<{ crewId: string; crewRowIds: readonly string[]; startNow: boolean;
    answerPolicies?: Readonly<Partial<Record<string, CrewAnswerPolicy>>>; defaultResponderRowId?: string }>;
export type DiscussionCrewInviteMemberOutcome =
    | Readonly<{ crewRowId: string; participantSlotId: string; state: 'queued' | 'invited' | 'removed' }>
    | Readonly<{ crewRowId: string; state: 'cannotAnswer'; reason: DiscussionCrewUnavailableReason }>;

export function readCrewDraftLaunch(agent: QueuedDiscussionAgent) {
    return agent.selection.kind === 'model' && isDiscussionCrewParticipantLaunch(agent.selection.launch) ? agent.selection.launch : null;
}

export function findInvitedCrewRows(roster: DiscussionParticipantRoster | null | undefined, crewId: string): Map<string, string> {
    const rows = new Map<string, string>();
    for (const row of roster?.participants ?? []) {
        if ('launch' in row && isDiscussionCrewParticipantLaunch(row.launch) && row.launch.crewId === crewId) {
            rows.set(row.launch.crewRowId, row.participant.participantSlotId);
        }
    }
    return rows;
}
type Place = Readonly<{ draftId: string | null }> | Readonly<{ discussionId: string }>;
type Management = ReturnType<typeof useDiscussionParticipantManagement>;

type QueueEntry = QueuedDiscussionAgent & Readonly<{ blocking?: ReturnType<typeof projectDiscussionParticipantManagementFailure> }>;

const NO_AGENTS: readonly QueueEntry[] = Object.freeze([]);
// Remembered in this App only: creation starts nobody, so the choice waits here until its Discussion can invite them.
const remembered = createStore<Readonly<Record<string, readonly QueueEntry[]>>>(() => ({}));

const keyOf = ({ serverId, accountId }: ServerAccountScope, place: Place) => JSON.stringify([serverId, accountId, place]);
function write(key: string, agents: readonly QueueEntry[]): void {
    const { [key]: _previous, ...rest } = remembered.getState();
    remembered.setState(agents.length > 0 ? { ...rest, [key]: agents } : rest, true);
}

/** Both entry points keep each admitted slot in the existing invitation queue. */
function queueCrewMembers(key: string, input: DiscussionCrewInviteInput, members: readonly DiscussionCrewPickerMember[],
    roster?: DiscussionParticipantRoster | null, replace = false): readonly DiscussionCrewInviteMemberOutcome[] {
    const current = remembered.getState()[key] ?? NO_AGENTS;
    const selected = new Set(input.crewRowIds);
    const byId = new Map(members.map(member => [member.crewRowId, member]));
    const outcomes: DiscussionCrewInviteMemberOutcome[] = [];
    const queued = new Map<string, QueuedDiscussionAgent>();
    const next = current.filter(agent => {
        const launch = readCrewDraftLaunch(agent);
        if (launch?.crewId !== input.crewId) return true;
        if (replace && !selected.has(launch.crewRowId)) {
            outcomes.push({ crewRowId: launch.crewRowId, participantSlotId: agent.participantSlotId, state: 'removed' });
            return false;
        }
        queued.set(launch.crewRowId, agent);
        return true;
    }).map(agent => {
        const launch = readCrewDraftLaunch(agent);
        return replace && launch?.crewId === input.crewId ? { ...agent, startNow: input.startNow, answerPolicy: input.answerPolicies?.[launch.crewRowId] ?? agent.answerPolicy,
            defaultResponder: input.defaultResponderRowId === launch.crewRowId || undefined } : agent;
    });
    const invited = findInvitedCrewRows(roster, input.crewId);
    for (const crewRowId of selected) {
        const existing = invited.get(crewRowId);
        const waiting = queued.get(crewRowId);
        const member = byId.get(crewRowId);
        if (existing) outcomes.push({ crewRowId, participantSlotId: existing, state: 'invited' });
        else if (waiting) outcomes.push({ crewRowId, participantSlotId: waiting.participantSlotId, state: 'queued' });
        else if (member?.state === 'ready' && member.launch.crewId === input.crewId) {
            const participantSlotId = randomUUID();
            next.push({ participantSlotId, selection: { kind: 'model', launch: member.launch }, startNow: input.startNow, answerPolicy: input.answerPolicies?.[crewRowId],
                ...(input.defaultResponderRowId === crewRowId ? { defaultResponder: true } : {}) });
            outcomes.push({ crewRowId, participantSlotId, state: 'queued' });
        } else outcomes.push({ crewRowId, state: 'cannotAnswer',
            reason: member?.state === 'cannotAnswer' ? member.reason : 'crew_row_unavailable' });
    }
    // One answers for the rest: a later choice takes the place of an earlier one still waiting here.
    write(key, input.defaultResponderRowId === undefined ? next : next.map(({ defaultResponder, ...agent }) => {
        const launch = readCrewDraftLaunch(agent);
        return defaultResponder && launch?.crewId === input.crewId && launch.crewRowId === input.defaultResponderRowId ? { ...agent, defaultResponder } : agent;
    }));
    return outcomes;
}

/** The new agents a Discussion draft will invite; choosing one again takes it back. */
export function useDraftDiscussionAgents(scope: ServerAccountScope, draftId: string | undefined) {
    const key = keyOf(scope, { draftId: draftId ?? null });
    const queuedAgents = useStore(remembered, state => state[key] ?? NO_AGENTS);
    const agents = React.useMemo(() => queuedAgents.filter((agent): agent is DraftDiscussionAgent =>
        agent.selection.kind !== 'model' || !isDiscussionCrewParticipantLaunch(agent.selection.launch)), [queuedAgents]);
    const toggle = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => {
        const current = remembered.getState()[key] ?? NO_AGENTS;
        const rest = current.filter(agent => agent.selection !== selection);
        write(key, rest.length < current.length ? rest : [...current, { participantSlotId: randomUUID(), selection }]);
    }, [key]);
    const replace = React.useCallback((previous: AuthoredExecutableParticipantSelectionV1, next: AuthoredExecutableParticipantSelectionV1) => {
        write(key, (remembered.getState()[key] ?? NO_AGENTS).map(agent => agent.selection === previous ? { ...agent, selection: next } : agent));
    }, [key]);
    const setCrewMembers = React.useCallback((input: DiscussionCrewInviteInput, members: readonly DiscussionCrewPickerMember[]) =>
        queueCrewMembers(key, input, members, null, true), [key]);
    return { agents, queuedAgents, toggle, replace, setCrewMembers };
}

/** The draft became this Discussion: its agents now wait there for their invitation. */
export function carryDraftDiscussionAgents(scope: ServerAccountScope, draftId: string | undefined, discussionId: string): void {
    const draftKey = keyOf(scope, { draftId: draftId ?? null });
    const agents = remembered.getState()[draftKey];
    if (!agents) return;
    write(draftKey, NO_AGENTS);
    write(keyOf(scope, { discussionId }), agents);
}

/**
 * Invites the agents chosen before creation, one after the other, through the Discussion's own invite. One that fails
 * stays first with the invite's own message and Try again; the ones after it wait for it.
 */
export function useInviteDraftDiscussionAgents(scope: ServerAccountScope, discussionId: string | null, management: Management, ready: boolean,
    onDefaultResponderInvited?: (participantSlotId: string) => void): Readonly<{
    management: Management; inviting: boolean; queuedAgents: readonly QueueEntry[];
    inviteCrew(input: DiscussionCrewInviteInput, members: readonly DiscussionCrewPickerMember[]): ReturnType<typeof queueCrewMembers>;
}> {
    const key = discussionId === null ? null : keyOf(scope, { discussionId });
    const queuedAgents = useStore(remembered, state => key === null ? NO_AGENTS : state[key] ?? NO_AGENTS);
    const next = queuedAgents[0];
    const asked = React.useRef<string | null>(null);
    const [inviting, setInviting] = React.useState(false);
    const { inviteExecutable, retry: retryLast } = management;
    const working = management.operation.kind === 'working';
    const settle = React.useCallback((participantSlotId: string | null, outcome: Awaited<ReturnType<typeof inviteExecutable>>) => {
        if (key === null || !outcome) return;
        const agents = remembered.getState()[key] ?? NO_AGENTS;
        if (outcome.kind === 'succeeded' || outcome.kind === 'approval_request_created') {
            write(key, agents.filter(agent => agent.participantSlotId !== participantSlotId));
            if (outcome.kind === 'succeeded' && participantSlotId && agents.some(agent => agent.participantSlotId === participantSlotId && agent.defaultResponder)) {
                onDefaultResponderInvited?.(participantSlotId);
            }
        } else {
            const head = agents[0];
            if (head?.participantSlotId === participantSlotId && readCrewDraftLaunch(head)) {
                write(key, [{ ...head, blocking: projectDiscussionParticipantManagementFailure('invite', outcome) }, ...agents.slice(1)]);
            }
        }
    }, [key, onDefaultResponderInvited]);
    const inviteEntry = React.useCallback((entry: QueueEntry) => {
        asked.current = entry.participantSlotId;
        setInviting(true);
        const attempt = inviteExecutable(entry.selection, { participantSlotId: entry.participantSlotId, startNow: entry.startNow,
            ...(entry.answerPolicy !== undefined ? { answerPolicy: entry.answerPolicy } : {}) });
        void attempt.then(outcome => settle(entry.participantSlotId, outcome));
        return attempt;
    }, [inviteExecutable, settle]);
    React.useEffect(() => {
        if (!ready) asked.current = null;
        else if (next && !next.blocking && !working && asked.current !== next.participantSlotId) void inviteEntry(next);
    }, [inviteEntry, next, ready, working]);
    const restored = ready && management.operation.kind === 'idle' ? next?.blocking : undefined;
    const retry = React.useCallback(() => {
        if (restored && next) return restored.canRetry ? inviteEntry(next) : undefined;
        const slot = asked.current;
        const attempt = retryLast();
        void attempt?.then(outcome => settle(slot, outcome));
        return attempt;
    }, [inviteEntry, next, restored, retryLast, settle]);
    /** `inviting`: this surface invited them, so it also says where that stands. */
    const inviteCrew = React.useCallback((input: DiscussionCrewInviteInput, members: readonly DiscussionCrewPickerMember[]) =>
        key === null ? [] : queueCrewMembers(key, input, members, management.roster), [key, management.roster]);
    return { management: { ...management, ...restored, retry }, inviting: inviting || restored !== undefined, inviteCrew, queuedAgents };
}
