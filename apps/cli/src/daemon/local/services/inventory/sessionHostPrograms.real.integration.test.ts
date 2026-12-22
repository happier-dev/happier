import { readFile, symlink } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { listHappierProcessRoots } from '@/daemon/processes/roots/listHappierProcessRoots';
import { resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createLocalServicesDaemonRuntime } from '../runtime';
import { readSessionHostedProcessPids } from '../sessionHostedProcessPids';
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
        const title = "process.title = 'MainThread';";
        const program = `${title} require('node:fs').writeFileSync('ids.json', JSON.stringify({ host: Number(process.env.HOST_PID), agent: Number(process.env.AGENT_PID), program: process.pid })); setInterval(() => {}, 1000);`;
        const agent = `${title} process.env.AGENT_PID = String(process.pid);
            require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(program)}], { stdio: 'ignore', env: process.env });
            setInterval(() => {}, 1000);`;
        const host = `process.env.HOST_PID = String(process.pid);
            require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(agent)}], { stdio: 'ignore', env: process.env });
            setInterval(() => {}, 1000);`;
        const runner = spawnInlineNodeTestProcess(`
            require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(host)}], { stdio: 'ignore', cwd: ${JSON.stringify(cwd)} });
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
            sessionHostedProcessPids: () => readSessionHostedProcessPids(tracked.values()),
        });
        try {
            const ids: { host: number; agent: number; program: number } = await vi.waitFor(async () =>
                JSON.parse(await readFile(join(cwd, 'ids.json'), 'utf8')));
            tracked.set(sessionId, { heldAgentsV1: [{ role: 'primary', socketPath: join(cwd, 'holder.sock'), holderPid: ids.host, agentPid: ids.agent }] });
            const { backgroundPrograms } = await runtime.refreshInventoryNow();
            expect(backgroundPrograms?.map(entry => entry.pid)).toEqual([ids.program]);
            const [listed] = backgroundPrograms!;
            await expect(runtime.actionRoutes.execute({
                action: 'terminate_detected', force: false, requestId: 'stop-agent-program',
                target: { kind: 'inventory_entry', inventoryEntryId: listed!.id, machineId, sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            expect(await waitForProcessExit(ids.program)).toBe(true);
            expect(isPidAlive(ids.host)).toBe(true);
            expect(isPidAlive(ids.agent)).toBe(true);
        } finally {
            await runtime.stop();
            runner.kill('SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});
