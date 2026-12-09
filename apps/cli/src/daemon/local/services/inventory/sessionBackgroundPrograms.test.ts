import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLocalServiceEndpointEnricher } from './endpoint';
import { readProcessCensus } from '@/processes/census/processCensus';
import {
    createLocalServiceInventoryRegistry,
    inspectSessionBackgroundPrograms,
    projectSessionBackgroundPrograms,
    stopAllSessionBackgroundPrograms,
    stopSessionBackgroundProgram,
} from './registry';
import { normalizeLocalServiceScan } from './scanner';
import type { LocalServiceProcessFact } from './provenance';
import { createTerminalProcessRegistry } from './terminalRegistry';

const spawnedChildren: ChildProcess[] = [];

function spawnDetachedWorker(script: string): ChildProcess {
    const child = spawn(process.execPath, ['-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedChildren.push(child);
    return child;
}

function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function waitForExit(pid: number, timeoutMs = 4_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!isProcessAlive(pid)) return true;
        await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return !isProcessAlive(pid);
}

afterEach(() => {
    for (const child of spawnedChildren.splice(0)) {
        if (child.pid && isProcessAlive(child.pid)) {
            try {
                process.kill(child.pid, 'SIGKILL');
            } catch {
                // Already exited.
            }
        }
    }
});

describe('Session-attributed background programs & listening TCP ports (U4)', () => {
    it('returns empty with 0 process-table scans when no Session PTYs are active', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const readProcesses = vi.fn(async () => new Map<number, LocalServiceProcessFact>());

        expect(terminalRegistry.hasActiveSessionTerminals()).toBe(false);
        expect(terminalRegistry.hasActiveSessionTerminals('session-a')).toBe(false);

        const idleResult = await inspectSessionBackgroundPrograms({
            sessionId: 'session-a',
            terminalRegistry,
            inventoryRegistry,
            readProcesses,
            now: 10_000,
        });

        expect(idleResult).toEqual([]);
        expect(readProcesses).toHaveBeenCalledTimes(0);

        // A non-session terminal (no sessionId) also causes 0 scans for session-a.
        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'machine-shell',
            terminalId: 'term-machine-1',
            workspacePath: '/repo/app',
            pids: [5555],
        });
        expect(terminalRegistry.hasActiveSessionTerminals('session-a')).toBe(false);

        const stillIdle = await inspectSessionBackgroundPrograms({
            sessionId: 'session-a',
            terminalRegistry,
            inventoryRegistry,
            readProcesses,
            now: 11_000,
        });
        expect(stillIdle).toEqual([]);
        expect(readProcesses).toHaveBeenCalledTimes(0);
    });

    it('isolates sessions and preserves newer terminalId on late exit of an older run', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const inventoryRegistry = createLocalServiceInventoryRegistry();

        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-a:main',
            terminalId: 'run-1',
            workspacePath: '/repo/a',
            sessionId: 'session-a',
            pids: [1001],
        });
        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-a:main',
            terminalId: 'run-2',
            workspacePath: '/repo/a',
            sessionId: 'session-a',
            pids: [1002],
        });
        // Late exit from run-1 must not evict run-2.
        terminalRegistry.unregister({ terminalKey: 'session-a:main', terminalId: 'run-1' });

        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-b:main',
            terminalId: 'run-b1',
            workspacePath: '/repo/b',
            sessionId: 'session-b',
            pids: [2001],
        });

        const processes = new Map<number, LocalServiceProcessFact>([
            [1002, { pid: 1002, ppid: 1, command: '/bin/sh', processStartTimeMs: 1_000, processOwnership: 'self' }],
            [1102, { pid: 1102, ppid: 1002, command: 'node worker-a.mjs', processStartTimeMs: 2_000, processOwnership: 'self' }],
            [2001, { pid: 2001, ppid: 1, command: '/bin/sh', processStartTimeMs: 1_000, processOwnership: 'self' }],
            [2101, { pid: 2101, ppid: 2001, command: 'node worker-b.mjs', processStartTimeMs: 2_500, processOwnership: 'self' }],
        ]);

        const sessionAPrograms = projectSessionBackgroundPrograms({
            sessionId: 'session-a',
            terminalRegistry,
            snapshot: inventoryRegistry.getSnapshot(),
            processes,
            now: 12_000,
        });

        expect(sessionAPrograms).toHaveLength(1);
        expect(sessionAPrograms[0]).toMatchObject({
            sessionId: 'session-a',
            terminalId: 'run-2',
            pid: 1102,
            command: 'node worker-a.mjs',
            uptimeMs: 10_000,
            status: 'running',
            ports: [],
        });
        expect(sessionAPrograms[0]?.previewUrl).toBeUndefined();

        // Session A cannot stop Session B's PID.
        const terminateSpy = vi.fn();
        const refused = await stopSessionBackgroundProgram({
            sessionId: 'session-a',
            pid: 2101,
            terminalRegistry,
            processes,
            terminateTree: terminateSpy,
        });
        expect(refused).toEqual({ ok: false, reasonCode: 'outside_session_custody' });
        expect(terminateSpy).not.toHaveBeenCalled();
    });

    it('projects a real non-listening background worker and a real localhost HTTP server, then stops only owned PIDs', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const inventoryRegistry = createLocalServiceInventoryRegistry();

        // Spawn 1: non-listening background worker
        const worker = spawnDetachedWorker('setInterval(() => {}, 1000); process.stdout.write("ready\\n");');
        // Spawn 2: real localhost HTTP listener
        const httpChild = spawnDetachedWorker(
            'const http = require("node:http"); ' +
            'const s = http.createServer((_req, res) => { res.writeHead(200, {"content-type": "text/plain"}); res.end("ok"); }); ' +
            's.listen(0, "127.0.0.1", () => { process.stdout.write(String(s.address().port) + "\\n"); });',
        );
        // Spawn 3: foreign process NOT registered under this session (must survive collateral check)
        const foreign = spawnDetachedWorker('setInterval(() => {}, 1000); process.stdout.write("ready\\n");');

        const readFirstLine = (child: ChildProcess): Promise<string> => new Promise((resolve, reject) => {
            let buf = '';
            const timer = setTimeout(() => reject(new Error('child startup timeout')), 5_000);
            child.stdout?.on('data', (chunk: Buffer) => {
                buf += chunk.toString('utf8');
                const nl = buf.indexOf('\n');
                if (nl !== -1) {
                    clearTimeout(timer);
                    resolve(buf.slice(0, nl).trim());
                }
            });
            child.once('exit', (code) => {
                clearTimeout(timer);
                reject(new Error(`child exited early: ${code}`));
            });
        });

        const [, httpPortRaw] = await Promise.all([
            readFirstLine(worker),
            readFirstLine(httpChild),
            readFirstLine(foreign),
        ]);
        const httpPort = Number(httpPortRaw);
        expect(httpPort).toBeGreaterThan(0);
        expect(worker.pid).toBeGreaterThan(1);
        expect(httpChild.pid).toBeGreaterThan(1);
        expect(foreign.pid).toBeGreaterThan(1);

        // Verify the HTTP child is actually reachable over loopback.
        const statusCode = await new Promise<number>((resolve, reject) => {
            http.get(`http://127.0.0.1:${httpPort}/`, (res) => {
                res.resume();
                resolve(res.statusCode ?? 0);
            }).on('error', reject);
        });
        expect(statusCode).toBe(200);

        const census = await readProcessCensus({ freshness: 'fresh' });
        const censusByPid = new Map(census.status === 'ok' ? census.rows.map((row) => [row.pid, row]) : []);
        const workerStart = censusByPid.get(worker.pid!)?.start.startTimeMs;
        const httpStart = censusByPid.get(httpChild.pid!)?.start.startTimeMs;
        const foreignStart = censusByPid.get(foreign.pid!)?.start.startTimeMs;

        const ptyRootPid = 900_001;
        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-live:shell',
            terminalId: 'term-live-1',
            workspacePath: '/repo/live',
            sessionId: 'session-live',
            pids: [ptyRootPid],
        });

        const processes = new Map<number, LocalServiceProcessFact>([
            [ptyRootPid, { pid: ptyRootPid, ppid: 1, command: '/bin/zsh', processOwnership: 'self' }],
            [worker.pid!, { pid: worker.pid!, ppid: ptyRootPid, command: 'node background-worker.mjs', ...(workerStart !== undefined ? { processStartTimeMs: workerStart } : {}), processOwnership: 'self' }],
            [httpChild.pid!, { pid: httpChild.pid!, ppid: ptyRootPid, command: 'node dev-server.mjs', ...(httpStart !== undefined ? { processStartTimeMs: httpStart } : {}), processOwnership: 'self' }],
            [foreign.pid!, { pid: foreign.pid!, ppid: 1, command: 'node unrelated-service.mjs', ...(foreignStart !== undefined ? { processStartTimeMs: foreignStart } : {}), processOwnership: 'self' }],
        ]);

        const rawSnapshot = normalizeLocalServiceScan({
            machineId: 'machine-live',
            now: Date.now(),
            previous: null,
            listeners: [{ address: '127.0.0.1', port: httpPort, protocol: 'tcp', pid: httpChild.pid! }],
            processes,
            workspaces: [{ id: 'ws-live', path: '/repo/live' }],
            terminalRegistry,
        });
        const endpointEnricher = createLocalServiceEndpointEnricher({ now: () => Date.now() });
        const enrichedSnapshot = await endpointEnricher.enrich(rawSnapshot);
        inventoryRegistry.replaceSnapshot(enrichedSnapshot);

        const programs = inventoryRegistry.projectSessionBackgroundPrograms({
            sessionId: 'session-live',
            terminalRegistry,
            processes,
            now: Date.now(),
        });

        expect(programs).toHaveLength(2);
        const projectedWorker = programs.find((p) => p.pid === worker.pid);
        const projectedHttp = programs.find((p) => p.pid === httpChild.pid);
        expect(projectedWorker).toBeDefined();
        expect(projectedWorker?.ports).toEqual([]);
        expect(projectedWorker?.previewUrl).toBeUndefined();
        if (workerStart !== undefined) {
            expect(projectedWorker?.uptimeMs).toBeGreaterThanOrEqual(0);
        }

        expect(projectedHttp).toBeDefined();
        expect(projectedHttp?.ports).toHaveLength(1);
        expect(projectedHttp?.ports[0]?.port).toBe(httpPort);
        expect(projectedHttp?.previewUrl).toBe(`http://127.0.0.1:${httpPort}/`);

        // Foreign PID is never projected and cannot be stopped via session-live custody.
        expect(programs.some((p) => p.pid === foreign.pid)).toBe(false);
        const foreignStop = await stopSessionBackgroundProgram({
            sessionId: 'session-live',
            pid: foreign.pid!,
            terminalRegistry,
            processes,
        });
        expect(foreignStop).toEqual({ ok: false, reasonCode: 'outside_session_custody' });
        expect(isProcessAlive(foreign.pid!)).toBe(true);

        // Stop all owned programs via real terminateProcessTree — zero collateral kills.
        const stopped = await stopAllSessionBackgroundPrograms({
            sessionId: 'session-live',
            terminalRegistry,
            inventoryRegistry,
            processes,
            graceMs: 500,
        });
        expect(stopped.every((entry) => entry.ok)).toBe(true);
        expect(await waitForExit(worker.pid!)).toBe(true);
        expect(await waitForExit(httpChild.pid!)).toBe(true);
        // Foreign process must still be alive!
        expect(isProcessAlive(foreign.pid!)).toBe(true);
    }, 15_000);

    it('stopAllSessionBackgroundPrograms terminates projected PIDs in parallel without re-running isPidInSessionCustody', async () => {
        const terminalRegistry = createTerminalProcessRegistry();
        const inventoryRegistry = createLocalServiceInventoryRegistry();

        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-par:shell',
            terminalId: 'term-par-1',
            workspacePath: '/repo/par',
            sessionId: 'session-par',
            pids: [5000],
        });

        const processes = new Map<number, LocalServiceProcessFact>([
            [5000, { pid: 5000, ppid: 1, command: '/bin/sh', processStartTimeMs: 1_000, processOwnership: 'self' }],
            [5001, { pid: 5001, ppid: 5000, command: 'node worker-1.mjs', processStartTimeMs: 2_000, processOwnership: 'self' }],
            [5002, { pid: 5002, ppid: 5000, command: 'node worker-2.mjs', processStartTimeMs: 2_100, processOwnership: 'self' }],
        ]);

        const custodySpy = vi.spyOn(terminalRegistry, 'isPidInSessionCustody');
        const resolvers: Array<() => void> = [];
        const terminateTree = vi.fn(async (input: { targets: readonly { pid: number }[] }) => {
            await new Promise<void>((resolve) => {
                resolvers.push(resolve);
            });
            return {
                status: 'stopped' as const,
                outcomes: input.targets.map((t) => ({ pid: t.pid, outcome: 'exited' as const })),
            };
        });

        const stopAllPromise = stopAllSessionBackgroundPrograms({
            sessionId: 'session-par',
            terminalRegistry,
            inventoryRegistry,
            processes,
            terminateTree,
        });

        // Both terminateTree calls must be initiated concurrently before either resolves.
        await vi.waitFor(() => {
            expect(terminateTree).toHaveBeenCalledTimes(2);
        });
        expect(custodySpy).not.toHaveBeenCalled();

        for (const resolve of resolvers) resolve();
        const results = await stopAllPromise;
        expect(results).toHaveLength(2);
        expect(results.every((r) => r.ok)).toBe(true);
    });
});
