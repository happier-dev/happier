import { readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { listHappierProcessRoots } from '@/daemon/processes/roots/listHappierProcessRoots';
import { resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createLocalServicesDaemonRuntime } from '../runtime';
import { readSessionHeldAgents } from '../sessionHeldAgents';
import type { TrackedSession } from '@/daemon/types';
import { createTerminalProcessRegistry } from './terminalRegistry';

// A Session's holder and the Agent it holds sit in the Session's process tree beside the
// programs the Agent starts. Every process here is real and shares one process title, so
// the only fact that separates them is the tracked Session's held Agent (holder and Agent pids),
// read through the same producer the daemon wires into the inventory.
it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('lists only the program an Agent started, not the Session host or the Agent it hosts', async () => {
    await withTempDir('session-host-programs-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const sessionId = 'session-with-host';
        const machineId = 'machine-with-host';
        // The Session holder is a native binary, so its process name differs from `node`. The holder
        // binary also runs as the Agent's MCP relay; a person's own MCP server is an ordinary program.
        const holderBinary = join(cwd, 'session-holder-bin');
        await symlink('/bin/bash', holderBinary);
        await writeFile(join(cwd, 'program.js'), `process.title = 'MainThread'; require('node:fs').writeFileSync('ids.json', JSON.stringify({ host: Number(process.env.HOST_PID), agent: Number(process.env.AGENT_PID), program: process.pid })); setInterval(() => {}, 1000);`);
        await writeFile(join(cwd, 'person-mcp-server.js'), `require('node:fs').writeFileSync('person.pid', String(process.pid)); setInterval(() => {}, 1000);`);
        await writeFile(join(cwd, 'agent.js'), `process.title = 'MainThread'; process.env.AGENT_PID = String(process.pid);
            const { spawn } = require('node:child_process');
            spawn(${JSON.stringify(holderBinary)}, ['-c', 'read -t 1000 _'], { stdio: ['pipe', 'ignore', 'ignore'] });
            spawn(process.execPath, ['person-mcp-server.js'], { stdio: 'ignore' });
            spawn(process.execPath, ['program.js'], { stdio: 'ignore', env: process.env });
            setInterval(() => {}, 1000);`);
        const runner = spawnInlineNodeTestProcess(`
            require('node:child_process').spawn(${JSON.stringify(holderBinary)}, ['-c', 'export HOST_PID=$$; ${process.execPath} agent.js & wait'], { stdio: 'ignore', cwd: ${JSON.stringify(cwd)} });
            setInterval(() => {}, 1000);
        `, { cwd });
        const terminalRegistry = createTerminalProcessRegistry();
        const daemonScopeKey = resolveProcessOwnerScopeKey(cwd);
        const processOwnershipRuntime = createProcessOwnershipRuntime({
            platform: process.platform, daemonScopeKey,
            listRoots: snapshot => listHappierProcessRoots({ snapshot, terminalRegistry, daemonScopeKey,
                trackedSessions: [{ pid: runner.pid!, happySessionId: sessionId, spawnOptions: { directory: cwd } }] }),
        });
        const tracked = new Map<string, Pick<TrackedSession, 'heldAgentsV1'>>();
        const runtime = createLocalServicesDaemonRuntime({
            machineId, terminalRegistry, inventoryEnabled: () => true, startLoop: false, processOwnershipRuntime,
            sessionHeldAgents: () => readSessionHeldAgents(tracked.values()),
        });
        try {
            const ids: { host: number; agent: number; program: number } = await vi.waitFor(async () =>
                JSON.parse(await readFile(join(cwd, 'ids.json'), 'utf8')));
            tracked.set(sessionId, { heldAgentsV1: [{ role: 'primary', socketPath: join(cwd, 'holder.sock'), holderPid: ids.host, agentPid: ids.agent }] });
            const { backgroundPrograms } = await runtime.refreshInventoryNow();
            const person = await vi.waitFor(async () => Number(await readFile(join(cwd, 'person.pid'), 'utf8')));
            expect(backgroundPrograms?.map(entry => entry.pid).sort()).toEqual([ids.program, person].sort());
            const listed = backgroundPrograms!.find(entry => entry.pid === ids.program);
            await expect(runtime.actionRoutes.execute({
                action: 'terminate_detected', force: false, requestId: 'stop-agent-program',
                target: { kind: 'inventory_entry', inventoryEntryId: listed!.id, machineId, sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            expect(await waitForProcessExit(ids.program)).toBe(true);
            expect(isPidAlive(ids.host)).toBe(true);
            expect(isPidAlive(ids.agent)).toBe(true);
            expect(isPidAlive(person)).toBe(true);
        } finally {
            await runtime.stop();
            runner.kill('SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});
