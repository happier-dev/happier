import type { TrackedSession } from '@/daemon/types';

/** The holder and held Agent of each tracked Session are the Session itself, not programs it started. */
export function readSessionHostedProcessPids(sessions: Iterable<Pick<TrackedSession, 'heldAgentsV1'>>): readonly number[] {
    return [...sessions].flatMap(session => session.heldAgentsV1?.flatMap(held => [held.holderPid, held.agentPid]) ?? []);
}
