import type { TrackedSession } from '@/daemon/types';

export type SessionHeldAgentProcesses = Readonly<{ holderPid: number; agentPid: number }>;

/** The holder and held Agent of each tracked Session, as its record keeps them. */
export function readSessionHeldAgents(sessions: Iterable<Pick<TrackedSession, 'heldAgentsV1'>>): readonly SessionHeldAgentProcesses[] {
    return [...sessions].flatMap(session => session.heldAgentsV1?.map(({ holderPid, agentPid }) => ({ holderPid, agentPid })) ?? []);
}
