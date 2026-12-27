import { describe, expect, it } from 'vitest';
import { configuration } from '@/configuration';
import { formatProcessOwnerTag } from '@/processes/ownerTag';

import {
    createLocalServiceInventoryRegistry,
    projectSessionBackgroundPrograms,
} from './registry';
import type { LocalServiceProcessFact } from './provenance';
import { createTerminalProcessRegistry } from './terminalRegistry';

describe('Session-attributed background programs & listening TCP ports (U4)', () => {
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
            restartTerminalKey: 'owner-command',
            requesterAccountId: 'owner',
        });
        // Late exit from run-1 must not evict run-2.
        terminalRegistry.unregister({ terminalKey: 'session-a:main', terminalId: 'run-1' });

        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-b:main',
            terminalId: 'run-b1',
            workspacePath: '/repo/b',
            sessionId: 'session-b',
            pids: [2001],
            restartTerminalKey: 'guest-command',
            requesterAccountId: 'guest',
        });

        const shellRoot = (pid: number, terminalId: string): LocalServiceProcessFact => ({ pid, ppid: 1, command: '/bin/sh',
            censusRow: { pid, ppid: 1, principal: { kind: 'uid', value: 'daemon' }, start: { startTimeMs: 1_000 },
                name: 'sh', memory: null, cpuTimeUs: null,
                ownerTag: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir, owner: { kind: 'terminal', terminalId } }) },
        });
        const processes = new Map<number, LocalServiceProcessFact>([
            [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
            [1002, shellRoot(1002, 'run-2')],
            [1102, { pid: 1102, ppid: 1002, command: 'node worker-a.mjs', processStartTimeMs: 2_000, processOwnership: 'self' }],
            [2001, shellRoot(2001, 'run-b1')],
            [2101, { pid: 2101, ppid: 2001, command: 'node worker-b.mjs', processStartTimeMs: 2_500, processOwnership: 'self' }],
        ]);

        const linuxBootTimeMs = 1_767_225_600_000;
        const programs = projectSessionBackgroundPrograms({
            accountId: 'owner',
            processBirthClock: { platform: 'linux', bootTimeMs: linuxBootTimeMs },
            terminalRegistry,
            snapshot: inventoryRegistry.getSnapshot(),
            processes,
            now: linuxBootTimeMs + 12_000,
        });
        const sessionAPrograms = programs.filter(program => program.sessionId === 'session-a');

        expect(programs.map(program => program.sessionId)).toEqual(['session-a', 'session-b']);
        expect(sessionAPrograms).toHaveLength(1);
        expect(sessionAPrograms[0]).toMatchObject({
            sessionId: 'session-a',
            terminalId: 'run-2',
            pid: 1102,
            command: 'node worker-a.mjs',
            startedAt: 2_000,
            uptimeMs: 10_000,
            status: 'running',
            ports: [],
            restartTerminalKey: 'owner-command',
        });
        expect(sessionAPrograms[0]?.previewUrl).toBeUndefined();
        expect(programs.find(program => program.sessionId === 'session-b')).toMatchObject({
            terminalId: 'run-b1', status: 'running', ports: [],
        });
        expect(programs.find(program => program.sessionId === 'session-b')).not.toHaveProperty('restartTerminalKey');
    });
});
