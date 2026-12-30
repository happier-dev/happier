import type { TrackedSession } from '@/daemon/types';

export type SessionHeldAgentProcesses = Readonly<{ holderPid: number; agentPid: number }>;

/** The holder and held Agent of each tracked Session, as its record keeps them. */
export function readSessionHeldAgents(sessions: Iterable<Pick<TrackedSession, 'heldAgentsV1'>>): readonly SessionHeldAgentProcesses[] {
    return [...sessions].flatMap(session => session.heldAgentsV1?.flatMap(({ holderPid, agentPid, relaySocketPath }) =>
        relaySocketPath === undefined ? [{ holderPid, agentPid }] : []) ?? []);
}

export function indexSessionHeldAgentProcesses(heldAgents: readonly SessionHeldAgentProcesses[],
    readNativeName: (pid: number) => string | undefined) {
    const holderPids = new Set<number>();
    const agentPids = new Set<number>();
    const holderNameByAgentPid = new Map<number, string>();
    for (const { holderPid, agentPid } of heldAgents) {
        holderPids.add(holderPid);
        agentPids.add(agentPid);
        const name = readNativeName(holderPid);
        if (name) holderNameByAgentPid.set(agentPid, name);
    }
    // The Agent's MCP relay is its holder's binary run as a direct child of the Agent.
    // Inventory scans only read argv for seeded roots, so use the holder's observed native name.
    const isHolderProcess = (pid: number, ppid: number | null | undefined, name: string | undefined) =>
        holderPids.has(pid) || (ppid != null && name !== undefined && holderNameByAgentPid.get(ppid) === name);
    return { agentPids, isHolderProcess };
}
