import * as React from 'react';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { useDiscussionParticipantManagement } from './useDiscussionParticipantManagement';

/** A new agent chosen before its Discussion exists; the slot id stays the same when its invitation is repeated. */
export type DraftDiscussionAgent = Readonly<{ participantSlotId: string; selection: AuthoredExecutableParticipantSelectionV1 }>;
type Place = Readonly<{ draftId: string | null }> | Readonly<{ discussionId: string }>;
type Management = ReturnType<typeof useDiscussionParticipantManagement>;

const NO_AGENTS: readonly DraftDiscussionAgent[] = Object.freeze([]);
// Remembered in this App only: creation starts nobody, so the choice waits here until its Discussion can invite them.
const remembered = createStore<Readonly<Record<string, readonly DraftDiscussionAgent[]>>>(() => ({}));

const keyOf = ({ serverId, accountId }: ServerAccountScope, place: Place) => JSON.stringify([serverId, accountId, place]);
function write(key: string, agents: readonly DraftDiscussionAgent[]): void {
    const { [key]: _previous, ...rest } = remembered.getState();
    remembered.setState(agents.length > 0 ? { ...rest, [key]: agents } : rest, true);
}

/** The new agents a Discussion draft will invite; choosing one again takes it back. */
export function useDraftDiscussionAgents(scope: ServerAccountScope, draftId: string | undefined) {
    const key = keyOf(scope, { draftId: draftId ?? null });
    const agents = useStore(remembered, state => state[key] ?? NO_AGENTS);
    const toggle = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => {
        const current = remembered.getState()[key] ?? NO_AGENTS;
        const rest = current.filter(agent => agent.selection !== selection);
        write(key, rest.length < current.length ? rest : [...current, { participantSlotId: randomUUID(), selection }]);
    }, [key]);
    const replace = React.useCallback((previous: AuthoredExecutableParticipantSelectionV1, next: AuthoredExecutableParticipantSelectionV1) => {
        write(key, (remembered.getState()[key] ?? NO_AGENTS).map(agent => agent.selection === previous ? { ...agent, selection: next } : agent));
    }, [key]);
    return { agents, toggle, replace };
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
export function useInviteDraftDiscussionAgents(scope: ServerAccountScope, discussionId: string | null, management: Management, ready: boolean): Readonly<{ management: Management; inviting: boolean }> {
    const key = discussionId === null ? null : keyOf(scope, { discussionId });
    const next = useStore(remembered, state => key === null ? undefined : state[key]?.[0]);
    const asked = React.useRef<string | null>(null);
    const [inviting, setInviting] = React.useState(false);
    const { inviteExecutable, retry: retryLast } = management;
    const working = management.operation.kind === 'working';
    const settle = React.useCallback((participantSlotId: string | null, outcome: Awaited<ReturnType<typeof inviteExecutable>>) => {
        if (key === null || (outcome?.kind !== 'succeeded' && outcome?.kind !== 'approval_request_created')) return;
        write(key, (remembered.getState()[key] ?? NO_AGENTS).filter(agent => agent.participantSlotId !== participantSlotId));
    }, [key]);
    React.useEffect(() => {
        if (!ready) asked.current = null;
        else if (next && !working && asked.current !== next.participantSlotId) {
            asked.current = next.participantSlotId;
            setInviting(true);
            void inviteExecutable(next.selection, { participantSlotId: next.participantSlotId }).then(outcome => settle(next.participantSlotId, outcome));
        }
    }, [inviteExecutable, next, ready, settle, working]);
    const retry = React.useCallback(() => {
        const slot = asked.current;
        const attempt = retryLast();
        void attempt?.then(outcome => settle(slot, outcome));
        return attempt;
    }, [retryLast, settle]);
    /** `inviting`: this surface invited them, so it also says where that stands. */
    return { management: { ...management, retry }, inviting };
}
