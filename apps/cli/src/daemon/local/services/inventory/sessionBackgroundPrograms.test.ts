import { describe, expect, it } from 'vitest';
import { configuration } from '@/configuration';
import { formatProcessOwnerTag } from '@/processes/ownerTag';

import {
    createLocalServiceInventoryRegistry,
    projectSessionBackgroundPrograms,
} from './registry';
import type { LocalServiceProcessFact } from './provenance';
import { createTerminalProcessRegistry } from './terminalRegistry';
import { projectLocalServiceMachineSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';

type ProgramRow = readonly [pid: number, ppid: number, argv: readonly string[] | string];

/** What one Session terminal (pid 1001, a shell) lists for these processes and listeners. */
function listTerminalPrograms(rows: readonly ProgramRow[], listeners: readonly (readonly [pid: number, port: number])[] = []) {
    const terminalRegistry = createTerminalProcessRegistry();
    terminalRegistry.registerTerminalProcesses({
        terminalKey: 'session-a:main', terminalId: 'run-1', workspacePath: '/repo/a', sessionId: 'session-a', pids: [1001],
    });
    const principal = { kind: 'uid', value: 'daemon' } as const;
    const processes = new Map<number, LocalServiceProcessFact>([
        [process.pid, { pid: process.pid, command: 'daemon', processOwnership: 'self' }],
        [1001, { pid: 1001, ppid: 1, command: '/bin/sh', censusRow: { pid: 1001, ppid: 1, principal,
            start: { startTimeMs: 1_000 }, name: 'sh', memory: null, cpuTimeUs: null,
            ownerTag: formatProcessOwnerTag({ happierHomeDir: configuration.happyHomeDir, owner: { kind: 'terminal', terminalId: 'run-1' } }) } }],
        ...rows.map(([pid, ppid, started]): [number, LocalServiceProcessFact] => [pid, {
            pid, ppid, command: typeof started === 'string' ? started : started.join(' '), processStartTimeMs: pid, processOwnership: 'self',
            censusRow: { pid, ppid, principal, start: { startTimeMs: pid }, name: 'program', memory: null, cpuTimeUs: null,
                ...(typeof started === 'string' ? { commandLine: started } : { argv: started }) },
        }]),
    ]);
    const snapshot = {
        ...createLocalServiceInventoryRegistry().getSnapshot(),
        generatedAt: 1,
        entries: listeners.map(([pid, port]) => ({
            id: `entry-${port}`, machineId: 'machine', port, protocol: 'tcp' as const, detectedAt: 1, lastSeenAt: 1,
            state: 'listening' as const, source: 'detected' as const,
            address: { kind: 'loopback' as const, host: '127.0.0.1', family: 'ipv4' as const },
            provenance: { process: { pid, lineagePids: [], command: '', redacted: true as const } },
            labels: [], diagnostics: [],
            confidence: 'high' as const, processOwnershipConfidence: 'high' as const, workspaceAssociationConfidence: 'low' as const,
        })),
    };
    const programs = projectSessionBackgroundPrograms({ accountId: 'owner', terminalRegistry, processes, snapshot });
    return { programs, pids: programs.map(program => program.pid),
        machineCount: projectLocalServiceMachineSummaryV1({ ...snapshot, refreshState: 'idle', backgroundPrograms: programs }) };
}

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

    it('lists one row for a running command, and what it started instead once that listens', () => {
        const devScript: readonly ProgramRow[] = [
            [1100, 1001, ['bash', 'dev.sh']],
            [1101, 1100, ['pnpm', 'dev']],
            [1102, 1101, ['node', 'web.mjs']],
            [1103, 1100, ['node', 'api.mjs']],
            [1104, 1100, ['node', 'watch.mjs']],
            [1105, 1104, ['node', 'watch-worker.mjs']],
            [1106, 1105, ['node', 'watch-child.mjs']],
            [1107, 1102, ['node', 'web-worker.mjs']],
        ];
        const quiet = listTerminalPrograms(devScript);
        expect(quiet.pids).toEqual([1100]);
        expect(quiet.machineCount).toMatchObject({ state: 'ready', runningCount: 1 });

        // The launcher gives way to its two ports; the watcher beside them stays, or nobody could stop it.
        const listening = listTerminalPrograms(devScript, [[1102, 3000], [1103, 4000]]);
        expect(listening.pids).toEqual([1102, 1103, 1104]);
        expect(listening.machineCount).toMatchObject({ state: 'ready', runningCount: 3 });
    });

    it('keeps two commands of one terminal as two rows', () => {
        expect(listTerminalPrograms([
            [1100, 1001, ['bash', 'first.sh']], [1101, 1100, ['sleep', '100']],
            [1200, 1001, ['bash', 'second.sh']], [1201, 1200, ['sleep', '200']],
        ]).pids).toEqual([1100, 1200]);
    });

    const savedEnvironment = "source /home/me/.agent/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && { 'eval' 'case x in y) ;; esac' 2>/dev/null || :; }";
    it.each<readonly [name: string, started: readonly string[] | string, label: string]>([
        ['a login shell command', ['bash', '-lc', 'pnpm dev --host'], 'pnpm dev --host'],
        ['options after -c', ['/bin/zsh', '-c', '-l', 'make watch'], 'make watch'],
        ['an option with a value before -c', ['bash', '-o', 'pipefail', '-c', 'make | tee log'], 'make | tee log'],
        ['several lines', ['/bin/bash', '-c', '\nset -euo pipefail\n# build first\npnpm build\npnpm start\n'], 'pnpm build'],
        ['a command run in a saved environment', ['/bin/bash', '-c',
            `${savedEnvironment} && eval 'echo '"'"'it runs'"'"' && sleep 9' < /dev/null && pwd -P >| /tmp/cwd`], 'echo … && sleep 9'],
        ['an eval the person wrote', ['bash', '-c', "cd app && eval 'echo one' && pnpm dev"], "cd app && eval … && pnpm dev"],
        ['a script', ['bash', 'dev.sh', '-c', 'not a command'], 'bash dev.sh'],
        ['a Windows command line', String.raw`"C:\Program Files\Git\bin\bash.exe" -lc "pnpm dev"`, 'pnpm dev'],
        ['PowerShell', String.raw`C:\Windows\powershell.exe -NoProfile -Command "pnpm dev --host"`, 'pnpm dev --host'],
        ['cmd', 'cmd.exe /d /s /c "pnpm dev"', 'pnpm dev'],
        ['a sandboxed command', ['bwrap', '--ro-bind', '/', '/', '--', '/x/agent-linux-sandbox', '--apply', '--', '/bin/bash', '-lc', 'pnpm dev'], 'pnpm dev'],
        ['no shell', ['/usr/bin/node', '/repo/worker.mjs', '--fast'], 'node worker.mjs'],
    ])('names the row after the command for %s', (_name, started, label) => {
        expect(listTerminalPrograms([[1100, 1001, started]]).programs.map(program => program.label)).toEqual([label]);
    });

    it('takes the name from the redacted command', () => {
        const secrets = ['ordinary-credential', 'bearer-credential', 'flag-credential', 'user-credential'];
        const command = `API_TOKEN=${secrets[0]} curl -H "Authorization: Bearer ${secrets[1]}" --password ${secrets[2]} https://me:${secrets[3]}@example.test/feed`;
        for (const argv of [
            ['bash', '-lc', `cd app && ${command}`],
            ['bash', '-c', `${savedEnvironment} && eval 'cd app && ${command}' < /dev/null && pwd -P >| /tmp/cwd`],
        ]) {
            const [program] = listTerminalPrograms([[1100, 1001, argv]]).programs;
            expect(program?.label).toContain('cd app &&');
            for (const secret of secrets) expect(JSON.stringify(program)).not.toContain(secret);
        }
    });

    const SECRET = 'abc123';
    it.each([
        `mysql -p${SECRET} shop`, `TOKEN=${SECRET} curl https://host`, `curl -H "Authorization: Bearer ${SECRET}" https://host`,
        `git clone https://user:${SECRET}@host/x`, `echo ${SECRET} | docker login --password-stdin`,
        `mysql -u root -p'${SECRET}' shop`, `mysql "-p${SECRET}" shop`, `sshpass -p ${SECRET} ssh host`,
        `curl -u user:${SECRET} https://host`, `curl -uuser:${SECRET} https://host`, `curl --user user:${SECRET} https://host`,
        `curl -H 'X-Api-Key: ${SECRET}' https://host`, `curl -H "Authorization: Basic ${SECRET}" https://host`,
        `curl -b session=${SECRET} https://host`, `curl "https://host/x?a=1&api_key=${SECRET}"`,
        `curl -d '{"password":"${SECRET}"}' https://host`, `curl -d 'user=me&password=${SECRET}' https://host`,
        `http POST host '{"password":"${SECRET}"}'`, `psql "host=db password=${SECRET}"`, `ssh host 'mysql -p${SECRET}'`,
        `redis-cli -a ${SECRET} ping`, `docker login -u me -p ${SECRET}`, `docker login --password-stdin <<< ${SECRET}`,
        `gpg --passphrase ${SECRET} -d file`, `openssl enc -pass pass:${SECRET}`, `zip -P ${SECRET} a.zip file`,
        `TOKEN=$(echo ${SECRET}) run`, `curl -H "$(printf ${SECRET})" https://host`, `curl -H $(printf ${SECRET}) https://host`,
        `TOKEN=\`echo ${SECRET}\` run`, `(echo ${SECRET} | docker login --password-stdin)`,
        `cd app && (echo ${SECRET} | docker login --password-stdin)`, `git clone 'https://me:(${SECRET}@host/x'`, `/bin/echo ${SECRET} | docker login --password-stdin`,
        `export DB_PASS=${SECRET}; run`, `ACCESS_KEY=${SECRET} run`, `java -Ddb.pw=${SECRET} -jar app.jar`,
    ])('sends no field of a row with the secret of %s', command => {
        const evaluated = command.replaceAll("'", `'"'"'`);
        for (const argv of [
            ['bash', '-lc', command],
            ['bash', '-c', `${savedEnvironment} && eval '${evaluated}' < /dev/null && pwd -P >| /tmp/cwd`],
        ]) {
            // With a port and without one.
            for (const listeners of [[], [[1100, 3000]]] as const) {
                const { programs } = listTerminalPrograms([[1100, 1001, argv]], listeners);
                expect(programs).toHaveLength(1);
                expect(JSON.stringify(programs)).not.toContain(SECRET);
            }
        }
    });

    it.each<readonly string[] | string>([
        ['mysql', `-p${SECRET}`, 'shop'], ['curl', '-u', `user:${SECRET}`, 'https://host'], ['redis-cli', '-a', SECRET, 'ping'],
        ['curl', `https://host/x?token=${SECRET}`], ['curl', '-H', `Authorization: Basic ${SECRET}`, 'https://host'],
        `mysql.exe -p${SECRET} shop`, String.raw`C:\tools\curl.exe -u user:${SECRET} https://host`,
    ])('sends no field of a row with the secret of %s without a shell', started => {
        for (const listeners of [[], [[1100, 3000]]] as const) {
            const { programs } = listTerminalPrograms([[1100, 1001, started]], listeners);
            expect(programs).toHaveLength(1);
            expect(JSON.stringify(programs)).not.toContain(SECRET);
        }
    });
});
