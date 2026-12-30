import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import type { Socket } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { runAddedHostedSession, readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createNativeAgentSessionInteractionHostRuntime } from '@/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from '@/agent/runtime/bridges/executionRun/testkit/nativeSessionContext';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { startHappyServer } from '@/mcp/startHappyServer';
import { createStablePluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { createManagedServiceProcessSupervisorHost, type ManagedServiceProcessHandle } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { trackSessionManagedProcess } from '@/subprocess/supervision/sessionHolder';

const osBoundary = vi.hoisted(() => ({
    peer: null as null | { uid: number; pid: number },
    rows: [] as Array<{ pid: number; ppid: number | null; pgid?: number }>,
    jobs: new Map<string, readonly number[]>(),
    useHostCensus: false,
}));

// The kernel peer observation (process-custody helper) and the /proc census are the OS boundary.
// Session Agent-tree roots, candidate selection and the ambiguity rule are real.
vi.mock('@/subprocess/supervision/processCustody', async importOriginal => ({
    ...await importOriginal<typeof import('@/subprocess/supervision/processCustody')>(),
    resolveProcessCustodyPeerIdentityExecutable: () => '/fixture/process-custody',
    observeLocalIpcPeerIdentity: async () => osBoundary.peer,
}));
vi.mock('@/processes/census/processCensus', async importOriginal => {
    const host = await importOriginal<typeof import('@/processes/census/processCensus')>();
    return {
        ...host,
        readProcessCensus: async (options: Parameters<typeof host.readProcessCensus>[0]) => {
            if (osBoundary.useHostCensus) return host.readProcessCensus(options);
            return { status: 'ok', rows: osBoundary.rows.map(row => ({
                ...row, jobs: (options?.verifiedJobNames ?? []).filter(name => osBoundary.jobs.get(name)?.includes(row.pid)),
            })) };
        },
    };
});
vi.mock('@/daemon/controlClient', async importOriginal => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(),
    readDaemonPluginCatalog: async () => ({ kind: 'available', plugins: [], tools: [] }),
}));

import { resolveSessionMcpAgentPeer } from './sessionMcpAgentPeer';
import { registerSessionMcpEndpointSession, type SessionMcpEndpointRegistration } from './sessionMcpHostEndpoint';
import { connectSessionMcpClient } from './sessionMcpLocalClient';
import { agentVisibleSessionMcpContext, SESSION_MCP_ACCOUNT_CAPABILITY } from './sessionMcpLocalContext';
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

    it('finds a Windows command whose parent has already ended through the Job of its Session\'s Agent', async () => {
        const inJob = (pid: number, jobName: string) => runAddedHostedSession({ environment: {}, workingDirectory: '/', end: () => {} }, () => {
            const process = Object.assign(new EventEmitter(), { pid });
            trackSessionManagedProcess(process, jobName);
            return { holderScope: readHostedSessionScope()!, process };
        });
        const first = inJob(400, 'Local\\happier-svc09-first');
        const second = inJob(500, 'Local\\happier-svc09-second');
        const sessions = new Map([[first.holderScope, new Set([first])], [second.holderScope, new Set([second])]]);
        // A script started from a script in Git Bash: the process between it and the Agent is gone.
        osBoundary.rows = [{ pid: 402, ppid: null }];
        osBoundary.jobs = new Map([['Local\\happier-svc09-first', [400, 402]], ['Local\\happier-svc09-second', [500]]]);
        expect(await resolveSessionMcpAgentPeer(socket, { peerPid: 402 }, sessions)).toBe(first);
        osBoundary.rows = [{ pid: 602, ppid: null }];
        expect(await resolveSessionMcpAgentPeer(socket, { peerPid: 602 }, sessions)).toBeNull();
        osBoundary.rows = [{ pid: 402, ppid: null }];
        first.process.emit('exit');
        expect(await resolveSessionMcpAgentPeer(socket, { peerPid: 402 }, sessions)).toBeNull();
        second.process.emit('exit');
        osBoundary.jobs.clear();
    });
});

describe.runIf(supportsSessionMcpLocalTransport())('attached Run shell commands on the Session endpoint', () => {
    it('keeps the Run binding when its managed server exits and the next prompt starts a replacement', async () => {
        const uid = process.getuid!();
        await runAddedHostedSession({ environment: {}, workingDirectory: process.cwd(), end: () => {} }, async () => {
            const sessionId = 'session-parent';
            const pluginId = 'acme.test';
            const agentId = 'acme.test/agents/default';
            const runId = 'attached-managed';
            const lifetime = new AbortController();
            const exec = createStablePluginExecService({
                signal: lifetime.signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => process.cwd(),
            });
            const supervisor = createManagedServiceProcessSupervisorHost({
                custodyOwner: 'sessionRunner',
                authorizeRunnerSupervision: async () => ({ mode: 'managedSpawn',
                    launch: { kind: 'daemonResolved', value: { command: process.execPath } } }),
            });
            const bindSupervisor = (occurrenceId: string) => {
                const nativeLaunch = issueAgentNativeLaunchQualifierForHost(exec);
                return supervisor.bind({
                    sessionId, occurrenceId, pluginId, contributionId: agentId, exec, nativeLaunch,
                    isOccurrenceCurrent: () => true,
                    // This is the daemon transport boundary. Physical Exec still carries out the approved launch.
                    authorizePreparedLaunch: async launch => launch,
                });
            };
            const supervise = (server: ReturnType<typeof bindSupervisor>, id: string) => server.supervise({
                id, startupTimeoutMs: 5_000, watchdog: { intervalMs: 5_000, missedIntervals: 2 },
                mode: { kind: 'managedSpawn', endpointNone: true },
                launch: { executable: { kind: 'systemTool', id: 'fixture.node' }, args: ['-e', 'setInterval(() => {}, 60000)'] },
            });
            const startBinding = (label: string, signal?: AbortSignal) => startHappyServer({
                sessionId, ownAccountId: label,
                getServerBinding: () => ({ serverId: 'test-home', serverUrl: 'https://test-home.example.test' }),
                rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
                updateMetadata() {},
                getRuntimeLifetimeSignal: () => signal,
            }, { localTransport: { agentUid: uid } });
            const leadSupervisor = bindSupervisor('lead-occurrence');
            const lead = await startBinding('lead');
            const agent = createNativeSessionBoundary();
            let leadServer: ManagedServiceProcessHandle | undefined;
            let runServer: ManagedServiceProcessHandle | undefined;
            const host = createNativeAgentSessionInteractionHostRuntime({
                runtime: { sessions: { async open(input) {
                    // This callback inherits the Run's scope, even when starting a lead service.
                    leadServer = await supervise(leadSupervisor, 'lead-server');
                    const runSupervisor = bindSupervisor('run-occurrence');
                    runServer = await supervise(runSupervisor, 'run-server');
                    const opened = await agent.open(input);
                    return { ...opened, async send(request) {
                        if (runServer?.snapshot().state === 'unhealthy') {
                            await runServer.dispose();
                            runServer = await supervise(runSupervisor, 'run-server');
                        }
                        return opened.send(request);
                    } };
                } } },
                lease: { pluginId, pluginVersion: '1.0.0', agentId, localAgentId: 'default',
                    occurrenceId: 'run-occurrence', isCurrent: () => true },
                options: { backendId: agentId, cwd: process.cwd(), permissionMode: 'read_only',
                    runId, scope: 'session_owned' },
                sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
                async createSessionContext({ services, signal }) {
                    const binding = await startBinding(runId, signal);
                    return createVoiceSessionContextLease({ services, signal, dispose: binding.stop });
                },
            });
            function pidOf(server: ManagedServiceProcessHandle | undefined) {
                const pid = server?.snapshot().pid;
                if (!pid) throw new Error('Expected a running managed server');
                return pid;
            }
            async function readBinding(pid: number) {
                if (!lead.localContext) throw new Error('Missing local Session binding');
                osBoundary.peer = { uid, pid: pid + 1 };
                osBoundary.rows = [{ pid: pid + 1, ppid: pid }, { pid, ppid: 1 }];
                osBoundary.useHostCensus = false;
                try {
                    const connection = await connectSessionMcpClient(agentVisibleSessionMcpContext(lead.localContext));
                    try {
                        return connection.client.getServerCapabilities()?.experimental?.[SESSION_MCP_ACCOUNT_CAPABILITY];
                    } finally {
                        await connection.close();
                    }
                } finally {
                    osBoundary.useHostCensus = true;
                }
            }
            osBoundary.useHostCensus = true;
            try {
                await host.provisionRuntime();
                const initialPid = pidOf(runServer);
                expect(await readBinding(initialPid)).toMatchObject({ accountId: runId });
                expect.soft(await readBinding(pidOf(leadServer))).toMatchObject({ accountId: 'lead' });

                const exited = Promise.withResolvers<void>();
                const subscription = runServer!.observe!(snapshot => {
                    if (snapshot.state === 'unhealthy') exited.resolve();
                });
                try {
                    process.kill(initialPid, 'SIGTERM');
                    await exited.promise;
                } finally {
                    subscription.dispose();
                }

                await host.deliverInput(runId, { text: 'continue after the managed server exited' }, { localId: 'next-prompt' });
                const replacementPid = pidOf(runServer);
                expect(replacementPid).not.toBe(initialPid);
                expect(await readBinding(replacementPid)).toMatchObject({ accountId: runId });
            } finally {
                try {
                    await host.dispose();
                    await runServer?.dispose();
                    await leadServer?.dispose();
                    await lead.stop();
                    lifetime.abort();
                } finally {
                    osBoundary.useHostCensus = false;
                }
            }
        });
    });

    it.each([1, 2])('routes the lead and its %i attached Runs to their own bindings', async count => {
        const uid = process.getuid!();
        await runAddedHostedSession({ environment: {}, workingDirectory: process.cwd(), end: () => {} }, async () => {
            const startBinding = (label: string, signal?: AbortSignal) => startHappyServer({
                sessionId: 'session-parent',
                // Use distinct initialize responses to identify the endpoint that served the shell.
                ownAccountId: label,
                getServerBinding: () => ({ serverId: 'test-home', serverUrl: 'https://test-home.example.test' }),
                rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'session-parent', encryptionMode: 'plain' }),
                updateMetadata() {},
                getRuntimeLifetimeSignal: () => signal,
            }, { localTransport: { agentUid: uid } });
            const leadRoot = Object.assign(new EventEmitter(), { pid: 10000 });
            trackSessionManagedProcess(leadRoot);
            const lead = await startBinding('lead');
            const runs: Array<{
                host: ReturnType<typeof createNativeAgentSessionInteractionHostRuntime>;
                root: EventEmitter & { pid: number };
            }> = [];
            try {
                if (!lead.localContext) throw new Error('Missing local Session binding');
                const shellContext = agentVisibleSessionMcpContext(lead.localContext);
                const connectAsChildOf = (pid: number, peerUid = uid, pgid = pid) => {
                    osBoundary.peer = { uid: peerUid, pid: pid + 1 };
                    osBoundary.rows = [{ pid: pid + 1, ppid: pid, pgid }, { pid, ppid: 1 }];
                    return connectSessionMcpClient(shellContext);
                };
                const readBinding = async (pid: number) => {
                    const connection = await connectAsChildOf(pid);
                    try {
                        return connection.client.getServerCapabilities()?.experimental?.[SESSION_MCP_ACCOUNT_CAPABILITY];
                    } finally {
                        await connection.close();
                    }
                };
                expect(await readBinding(leadRoot.pid)).toMatchObject({ accountId: 'lead' });
                for (let index = 0; index < count; index++) {
                    const root = Object.assign(new EventEmitter(), { pid: 10100 + 100 * index });
                    const agent = createNativeSessionBoundary();
                    const runId = `attached-${index}`;
                    const agentId = 'acme.voice/agents/default';
                    const host = createNativeAgentSessionInteractionHostRuntime({
                        runtime: { sessions: { async open(input) {
                            trackSessionManagedProcess(root);
                            return agent.open(input);
                        } } },
                        lease: { pluginId: 'acme.voice', pluginVersion: '1.0.0', agentId, localAgentId: 'default',
                            occurrenceId: runId, isCurrent: () => true },
                        options: { backendId: agentId, cwd: process.cwd(), permissionMode: 'read_only',
                            runId, scope: 'session_owned' },
                        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
                        async createSessionContext({ services, signal }) {
                            const binding = await startBinding(runId, signal);
                            return createVoiceSessionContextLease({ services, signal, dispose: binding.stop });
                        },
                    });
                    runs.push({ host, root });
                    await host.provisionRuntime();
                }

                expect(await readBinding(leadRoot.pid)).toMatchObject({ accountId: 'lead' });
                for (const [index, { root }] of runs.entries()) {
                    expect(await readBinding(root.pid)).toMatchObject({ accountId: `attached-${index}` });
                }
                await expect(connectAsChildOf(leadRoot.pid, uid + 1)).rejects.toMatchObject({ code: 'not_authenticated' });
                await expect(connectAsChildOf(runs[0]!.root.pid, uid, leadRoot.pid)).rejects.toMatchObject({ code: 'not_authenticated' });

                const ended = runs[0]!;
                await ended.host.dispose();
                // The OS still sees the process rooted in the ended Run.
                await expect(connectAsChildOf(ended.root.pid)).rejects.toMatchObject({ code: 'not_authenticated' });
                expect(await readBinding(leadRoot.pid)).toMatchObject({ accountId: 'lead' });
                if (runs[1]) expect(await readBinding(runs[1].root.pid)).toMatchObject({ accountId: 'attached-1' });
            } finally {
                for (const { host, root } of runs) {
                    root.emit('exit');
                    await host.dispose();
                }
                leadRoot.emit('exit');
                await lead.stop();
            }
        });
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
