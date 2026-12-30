import { readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { MachineProcessesScopedDetailV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { indexProcessDiscovery, projectMachineProcesses } from '@/daemon/processes/view/projectMachineProcesses';
import { toScopedDetail } from '@/daemon/processes/view/projectScopedMachineProcesses';
import { processRef } from '@/daemon/processes/view/processRef';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { listHappierProcessRoots, readProcessOwnershipBootTimeMs } from '@/daemon/processes/roots/listHappierProcessRoots';
import { resolveProcessOwnerScopeKey, withProcessOwnerEnvironment } from '@/processes/ownerTag';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createLocalServicesDaemonRuntime } from '../runtime';
import { readSessionHeldAgents } from '../sessionHeldAgents';
import type { TrackedSession } from '@/daemon/types';
import { createTerminalProcessRegistry } from './terminalRegistry';

// A Session's holder and the Agent it holds sit in the Session's process tree beside the
// programs the Agent starts. The tracked Session's held Agent (holder and Agent pids) is
// read through the same producer the daemon wires into the inventory.
it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('lists only the program an Agent started, not the Session host or the Agent it hosts', async () => {
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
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
        await writeFile(join(cwd, 'vite.js'), `require('node:fs').writeFileSync('ids.json', JSON.stringify({ host: Number(process.env.HOST_PID), agent: Number(process.env.AGENT_PID), relay: Number(process.env.RELAY_PID), program: process.pid })); setInterval(() => {}, 1000);`);
        await writeFile(join(cwd, 'person-mcp-server.js'), `require('node:fs').writeFileSync('person.pid', String(process.pid)); setInterval(() => {}, 1000);`);
        await writeFile(join(cwd, 'agent.js'), `process.env.AGENT_PID = String(process.pid);
            const { spawn } = require('node:child_process');
            process.env.RELAY_PID = String(spawn(${JSON.stringify(holderBinary)}, ['-c', 'read -t 1000 _'], { stdio: ['pipe', 'ignore', 'ignore'] }).pid);
            spawn(process.execPath, ['person-mcp-server.js'], { stdio: 'ignore' });
            spawn(process.execPath, ['vite.js'], { stdio: 'ignore', env: process.env });
            setInterval(() => {}, 1000);`);
        const sessionProcessEnv = withProcessOwnerEnvironment({}, { kind: 'session', sessionId }, cwd);
        const runner = spawnInlineNodeTestProcess(`
            require('node:child_process').spawn(${JSON.stringify(holderBinary)}, ['-c', 'export HOST_PID=$$; ${process.execPath} agent.js & wait'], { stdio: 'ignore', cwd: ${JSON.stringify(cwd)}, env: { ...process.env, ...${JSON.stringify(sessionProcessEnv)} } });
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
            const ids: { host: number; agent: number; relay: number; program: number } = await vi.waitFor(async () =>
                JSON.parse(await readFile(join(cwd, 'ids.json'), 'utf8')));
            tracked.set(sessionId, { heldAgentsV1: [{ role: 'primary', socketPath: join(cwd, 'holder.sock'), holderPid: ids.host, agentPid: ids.agent }] });
            const { backgroundPrograms } = await runtime.refreshInventoryNow();
            const person = await vi.waitFor(async () => Number(await readFile(join(cwd, 'person.pid'), 'utf8')));
            expect(backgroundPrograms?.map(entry => entry.pid).sort()).toEqual([ids.program, person].sort());
            // Read Resources from the same real tree with the runner serving two logical Sessions.
            const bootTimeMs = await readProcessOwnershipBootTimeMs(platform);
            const resources = createProcessOwnershipRuntime({ platform, daemonScopeKey,
                listRoots: snapshot => {
                    const hostStart = snapshot.rows.find(row => row.pid === runner.pid)?.start.startTimeMs;
                    return listHappierProcessRoots({ snapshot, daemonScopeKey, bootTimeMs,
                        trackedSessions: [sessionId, 'peer-session'].map(happySessionId => ({
                            pid: runner.pid!, happySessionId, processStartTimeMs: hostStart,
                            hostedSession: hostedSessionFixture(), heldAgentsV1: tracked.get(happySessionId)?.heldAgentsV1,
                        })) });
                } });
            const read = await resources.readOwners({ freshness: 'fresh', pids: [runner.pid!], includeDescendants: true,
                fields: ['argv', 'ownershipEnvironment', 'memory'] });
            if (read.status !== 'ok') throw new Error(`Fixture census unavailable: ${read.reason}`);
            const program = read.snapshot.rows.find(row => row.pid === ids.program)!;
            const ref = processRef(program.pid, program.start);
            const requester = { accountId: 'owner', custodianAccountId: 'owner' };
            const answer = projectMachineProcesses(read,
                { machineId, sessionId, scope: 'happier', view: 'tree', detailToken: ref }, requester,
                { platform, allProcessesVisible: false, confirmed: [], bootTimeMs,
                    requesterForOwner: () => ({ accountId: requester.accountId }) });
            const detail = MachineProcessesScopedDetailV1Schema.parse(toScopedDetail({
                kind: 'detail', sessionId, platform: answer.platform, evidenceModel: answer.evidenceModel,
            }, answer.owners, indexProcessDiscovery(read), new Map(), read.snapshot.capturedAtMs, {
                ref, readHistory: () => undefined,
            }));
            expect.soft(detail).toMatchObject({ state: 'live', process: { row: {
                chain: expect.arrayContaining([{ pid: ids.program, name: 'Vite' }]),
                evidence: expect.arrayContaining([{ kind: 'parent_chain', state: 'met', reason: 'live_root_chain' }]),
            } } });
            expect.soft(detail.state === 'live' && detail.sessionOwner?.members.map(row => row.pid).sort())
                .toEqual([ids.agent, ids.program, person].sort());
            expect.soft(detail).toMatchObject({ total: { state: 'measured', processCount: 5 } });
            expect(answer.owners.find(owner => owner.owner.kind === 'session')?.members.map(row => row.pid))
                .toEqual(expect.arrayContaining([ids.host, ids.relay]));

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
