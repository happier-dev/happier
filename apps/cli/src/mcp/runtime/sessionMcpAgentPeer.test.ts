import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import type { Socket } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { runAddedHostedSession, readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { trackSessionManagedProcess } from '@/subprocess/supervision/sessionHolder';

const osBoundary = vi.hoisted(() => ({
    peer: null as null | { uid: number; pid: number },
    rows: [] as Array<{ pid: number; ppid: number | null; pgid?: number }>,
}));

// The kernel peer observation (process-custody helper) and the /proc census are the OS boundary.
// Session Agent-tree roots, candidate selection and the ambiguity rule are real.
vi.mock('@/subprocess/supervision/processCustody', async importOriginal => ({
    ...await importOriginal<typeof import('@/subprocess/supervision/processCustody')>(),
    resolveProcessCustodyPeerIdentityExecutable: () => '/fixture/process-custody',
    observeLocalIpcPeerIdentity: async () => osBoundary.peer,
}));
vi.mock('@/processes/census/processCensus', async importOriginal => ({
    ...await importOriginal<typeof import('@/processes/census/processCensus')>(),
    readProcessCensus: async () => ({ status: 'ok', rows: osBoundary.rows }),
}));

import { resolveSessionMcpAgentPeer } from './sessionMcpAgentPeer';
import { registerSessionMcpEndpointSession, type SessionMcpEndpointRegistration } from './sessionMcpHostEndpoint';
import { supportsSessionMcpLocalTransport } from './sessionMcpLocalTransport';

/** A Session whose Agent tree is rooted at `pid` (a managed process it owns), as the host records it. */
function sessionRootedAt(pid: number) {
    return runAddedHostedSession({ environment: {}, workingDirectory: '/', end: () => {} }, () => {
        const process = Object.assign(new EventEmitter(), { pid });
        trackSessionManagedProcess(process);
        return { holderScope: readHostedSessionScope()!, process };
    });
}

describe('Session MCP peer resolution on a shared host endpoint', () => {
    const socket = {} as Socket;
    const a = sessionRootedAt(100);
    const b = sessionRootedAt(200);
    const isolatedOther = sessionRootedAt(300);
    const registrations = new Map([[a.holderScope, new Set([a])], [b.holderScope, new Set([b])]]);
    const otherRegistrations = new Map([[isolatedOther.holderScope, new Set([isolatedOther])]]);
    afterAll(() => { for (const root of [a, b, isolatedOther]) root.process.emit('exit'); });

    it('resolves a peer in exactly one Session\'s Agent tree to that Session only', async () => {
        osBoundary.peer = { uid: 1000, pid: 101 };
        osBoundary.rows = [{ pid: 101, ppid: 100 }, { pid: 100, ppid: 1 }];
        expect(await resolveSessionMcpAgentPeer(socket, 1000, registrations)).toBe(a);
    });

    it('refuses a peer running as another Account\'s isolated uid, even inside a Session tree of that host', async () => {
        osBoundary.peer = { uid: 2402, pid: 101 };
        osBoundary.rows = [{ pid: 101, ppid: 100 }, { pid: 100, ppid: 1 }];
        expect(await resolveSessionMcpAgentPeer(socket, 1000, registrations)).toBeNull();
        expect(await resolveSessionMcpAgentPeer(socket, 2402, otherRegistrations)).toBeNull();
        osBoundary.peer = { uid: 1000, pid: 301 };
        osBoundary.rows = [{ pid: 301, ppid: 300 }, { pid: 300, ppid: 1 }];
        expect(await resolveSessionMcpAgentPeer(socket, 1000, registrations)).toBeNull();
    });

    it('refuses a peer that two Sessions\' trees would both claim, and one in no tree', async () => {
        osBoundary.peer = { uid: 1000, pid: 101 };
        osBoundary.rows = [{ pid: 101, ppid: 100, pgid: 200 }, { pid: 100, ppid: 1 }];
        expect(await resolveSessionMcpAgentPeer(socket, 1000, registrations)).toBeNull();
        osBoundary.rows = [{ pid: 101, ppid: 1 }];
        expect(await resolveSessionMcpAgentPeer(socket, 1000, registrations)).toBeNull();
    });
});

it.runIf(supportsSessionMcpLocalTransport())('admits a native Unix peer without enumerating the Sessions on its endpoint', async () => {
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error('Unix socket requires a local uid');
    const roots: EventEmitter[] = [];
    const registrations: SessionMcpEndpointRegistration[] = [];
    const addSession = (pid: number) => runAddedHostedSession({ environment: {}, workingDirectory: '/', end: () => {} }, async () => {
        const root = Object.assign(new EventEmitter(), { pid });
        roots.push(root);
        trackSessionManagedProcess(root);
        registrations.push(await registerSessionMcpEndpointSession({ agentUid: uid }, {
            holderScope: readHostedSessionScope()!,
            handleRequest: (_request, response) => response.writeHead(pid === 7000 ? 204 : 202).end(),
            handleUpgrade: (_request, socket) => socket.destroy(),
        }));
    });
    try {
        await addSession(7000);
        const context = registrations[0]?.localContext;
        if (!context || !('socketPath' in context)) throw new Error('Expected the real Unix endpoint');
        const send = () => new Promise<number | undefined>((resolve, reject) => {
            const client = request({ socketPath: context.socketPath, path: '/mcp', agent: false }, response => {
                response.resume();
                response.once('end', () => resolve(response.statusCode));
            });
            client.once('error', reject);
            client.end();
        });
        osBoundary.peer = { uid, pid: 7001 };
        osBoundary.rows = [{ pid: 7001, ppid: 7000, pgid: 7000 }, { pid: 7000, ppid: 1 }];
        const endpointKey = createHash('sha256').update(`Bearer ${context.bearerToken}`).digest('hex');
        for (const size of [3, 96]) {
            while (registrations.length < size) await addSession(8000 + registrations.length);
            const values = vi.spyOn(Map.prototype, 'values');
            try {
                expect(await send()).toBe(204);
                // Count whole endpoint-registry walks executed by a newly accepted socket.
                const registryWalked = values.mock.contexts.some(map => map instanceof Map && map.has(endpointKey));
                expect.soft(registryWalked, `${size} registered Sessions`).toBe(false);
            } finally {
                values.mockRestore();
            }
        }
        roots[0]?.emit('exit');
        expect(await send()).toBe(401);
        await registrations[1]?.retire();
        osBoundary.rows = [{ pid: 7001, ppid: 8001, pgid: 8001 }, { pid: 8001, ppid: 1 }];
        expect(await send()).toBe(401);
    } finally {
        roots.forEach(root => root.emit('exit'));
        await Promise.all(registrations.map(registration => registration.retire()));
    }
});
