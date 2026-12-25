import type { Socket } from 'node:net';

import { ancestorsOf, indexCensus, readProcessCensus } from '@/processes/census/processCensus';
import { observeLocalIpcPeerIdentity, resolveProcessCustodyPeerIdentityExecutable } from '@/subprocess/supervision/processCustody';
import { readSessionAgentTreeJobNames, readSessionAgentTreeScopes } from '@/subprocess/supervision/sessionHolder';

async function provePeerPid(socket: Socket, agentUid: number): Promise<number | null> {
    const executablePath = resolveProcessCustodyPeerIdentityExecutable(process.platform);
    if (!executablePath) return null;
    const peer = await observeLocalIpcPeerIdentity({ socket, executablePath }).catch(() => null);
    return peer?.uid === agentUid ? peer.pid : null;
}

/**
 * A Session MCP connection without a Session bearer is admitted only from one Session's Agent tree:
 * the kernel-proven peer (SO_PEERCRED / LOCAL_PEERPID through the process-custody helper) resolves
 * to the one Session (of those sharing a host endpoint) whose Agent tree holds it:
 * the peer runs as that Session's Agent uid and is in the process group of one of its held Agents or
 * descends from one of its holders (on Windows: or runs in the Job one of them was started in). The peer and its ancestry are observed once for all candidates.
 * Another Session's Agent (same uid, same host) is that Session, never this one. No candidate, more
 * than one, or anything unprovable (no helper, no census, no live holder) is a refusal.
 * A Windows pipe admits only its own OS user and has proven the peer's pid itself (`witness`).
 */
export async function resolveSessionMcpAgentPeer<T extends object>(
    socket: Socket, witness: number | Readonly<{ peerPid: number }>, registrations: ReadonlyMap<object, ReadonlySet<T>>,
): Promise<T | null> {
    if (registrations.size === 0) return null;
    const peerPid = typeof witness === 'number' ? await provePeerPid(socket, witness) : witness.peerPid;
    if (peerPid === null) return null;
    const jobNames = readSessionAgentTreeJobNames();
    const census = await readProcessCensus({ freshness: 'fresh', scope: 'all', pids: [peerPid], includeAncestors: true, fields: [],
        ...(jobNames.length ? { verifiedJobNames: jobNames } : {}) })
        .catch(() => null);
    if (census?.status !== 'ok') return null;
    const index = indexCensus(census.rows);
    const row = index.byPid.get(peerPid);
    if (!row) return null;
    const scopes = readSessionAgentTreeScopes(ancestorsOf(index, peerPid), row.pgid, row.jobs);
    let match: T | null = null;
    for (const scope of scopes) {
        for (const registration of registrations.get(scope) ?? []) {
            if (match) return null;
            match = registration;
        }
    }
    return match;
}
