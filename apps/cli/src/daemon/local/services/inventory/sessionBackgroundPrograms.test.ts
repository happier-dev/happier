import { describe, expect, it, vi } from 'vitest';

import {
    createLocalServiceInventoryRegistry,
    inspectSessionBackgroundPrograms,
    projectSessionBackgroundPrograms,
} from './registry';
import type { LocalServiceProcessFact } from './provenance';
import { createTerminalProcessRegistry } from './terminalRegistry';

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
    });
});
