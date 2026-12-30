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

    it('lists what a launcher started, and the launcher itself only once nothing it started listens', () => {
        const terminalRegistry = createTerminalProcessRegistry();
        terminalRegistry.registerTerminalProcesses({
            terminalKey: 'session-a:main', terminalId: 'run-1', workspacePath: '/repo/a', sessionId: 'session-a', pids: [1001],
        });
        const child = (pid: number, ppid: number, command: string): [number, LocalServiceProcessFact] =>
            [pid, { pid, ppid, command, processStartTimeMs: pid, processOwnership: 'self' }];
        const processes = new Map<number, LocalServiceProcessFact>([
            [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
            [1001, { pid: 1001, ppid: 1, command: '/bin/sh', censusRow: { pid: 1001, ppid: 1, principal: { kind: 'uid', value: 'daemon' },
                start: { startTimeMs: 1_000 }, name: 'sh', memory: null, cpuTimeUs: null,
                ownerTag: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir, owner: { kind: 'terminal', terminalId: 'run-1' } }) } }],
            child(1100, 1001, 'bash dev.sh'),
            child(1101, 1100, 'pnpm dev'),
            child(1102, 1101, 'node web.mjs'),
            child(1103, 1100, 'node api.mjs'),
            child(1104, 1100, 'node watch.mjs'),
        ]);
        const listedPids = (listeners: readonly (readonly [pid: number, port: number])[]) => projectSessionBackgroundPrograms({
            accountId: 'owner', terminalRegistry, processes,
            snapshot: {
                ...createLocalServiceInventoryRegistry().getSnapshot(),
                entries: listeners.map(([pid, port]) => ({
                    id: `entry-${port}`, machineId: 'machine', port, protocol: 'tcp', detectedAt: 1, lastSeenAt: 1,
                    state: 'listening', source: 'detected', address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
                    provenance: { process: { pid, lineagePids: [], command: '', redacted: true } },
                    labels: [], diagnostics: [],
                    confidence: 'high', processOwnershipConfidence: 'high', workspaceAssociationConfidence: 'low',
                })),
            },
        }).map(program => program.pid);

        expect(listedPids([[1102, 3000], [1103, 4000]])).toEqual([1102, 1103, 1104]);
        expect(listedPids([])).toEqual([1100, 1101, 1102, 1103, 1104]);
    });
});
