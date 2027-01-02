import { readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { projectLocalServiceProcessFacts } from '@/processes/census/projectLocalServiceProcessFacts';
import { localServiceFactsSnapshot } from '@/daemon/processes/ownership/resolveLocalServiceOwnership';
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
import { createLocalServiceInventoryRegistry, indexSessionRunnerChildPids, projectSessionBackgroundPrograms } from './registry';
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

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('shows a running command of the Agent as one row and ends all of it with that row', async () => {
    await withTempDir('session-one-command-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const sessionId = 'session-one-command';
        const machineId = 'machine-one-command';
        const spawn = "require('node:child_process').spawn";
        const record = "require('node:fs').writeFileSync";
        const command = 'echo building > build.log; "$NODE" tree.cjs & wait';
        await writeFile(join(cwd, 'tree.cjs'), `
            const own = ${spawn}(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
            own.once('spawn', () => ${record}('tree.json', JSON.stringify({ outer: process.ppid, middle: process.pid, ownGroup: own.pid })));
            setInterval(() => {}, 1000);
        `);
        await writeFile(join(cwd, 'agent.cjs'), `
            ${spawn}('/bin/bash', ['-c', ${JSON.stringify(command)}], { stdio: 'ignore', env: { ...process.env, NODE: process.execPath } });
            ${record}('agent.json', JSON.stringify({ holder: process.ppid, agent: process.pid }));
            setInterval(() => {}, 1000);
        `);
        // The holder is a native program of its own, not one of the shells the Agent starts.
        const holderBinary = join(cwd, 'session-holder-bin');
        await symlink('/bin/bash', holderBinary);
        const runner = spawnInlineNodeTestProcess(`
            ${spawn}(${JSON.stringify(holderBinary)}, ['-c', '"$1" agent.cjs & wait', 'holder', process.execPath], { stdio: 'ignore' });
            setInterval(() => {}, 1000);
        `, { cwd, env: withProcessOwnerEnvironment(process.env, { kind: 'session', sessionId }, cwd) });
        const terminalRegistry = createTerminalProcessRegistry();
        const daemonScopeKey = resolveProcessOwnerScopeKey(cwd);
        const held: Pick<TrackedSession, 'heldAgentsV1'>[] = [];
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', terminalRegistry, inventoryEnabled: () => true, startLoop: false,
            activeSessionProcessPids: () => [runner.pid!],
            processOwnershipRuntime: createProcessOwnershipRuntime({
                platform: process.platform, daemonScopeKey,
                listRoots: snapshot => listHappierProcessRoots({ snapshot, daemonScopeKey,
                    trackedSessions: [{ pid: runner.pid!, happySessionId: sessionId, spawnOptions: { directory: cwd } }] }),
            }),
            sessionHeldAgents: () => readSessionHeldAgents(held),
        });
        const started: number[] = [];
        try {
            const [host, tree]: [{ holder: number; agent: number }, { outer: number; middle: number; ownGroup: number }] = await vi.waitFor(async () => [
                JSON.parse(await readFile(join(cwd, 'agent.json'), 'utf8')), JSON.parse(await readFile(join(cwd, 'tree.json'), 'utf8'))]);
            started.push(tree.ownGroup, tree.middle, tree.outer, host.agent, host.holder);
            held.push({ heldAgentsV1: [{ role: 'primary', socketPath: join(cwd, 'holder.sock'), holderPid: host.holder, agentPid: host.agent }] });

            const { backgroundPrograms } = await runtime.refreshInventoryNow();
            expect(backgroundPrograms?.map(({ pid, label }) => ({ pid, label }))).toEqual([{ pid: tree.outer, label: 'echo …; "$NODE" tree.cjs & wait' }]);
            await expect(runtime.inventoryRoutes.watchSessionProgramSummary({ sessionId }))
                .resolves.toEqual({ changed: true, snapshot: { runningCount: 1, ports: [] } });

            await expect(runtime.actionRoutes.execute({
                action: 'terminate_detected', force: false, requestId: 'stop-one-command',
                target: { kind: 'inventory_entry', inventoryEntryId: backgroundPrograms![0]!.id, machineId, sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            for (const pid of [tree.outer, tree.middle, tree.ownGroup]) expect(await waitForProcessExit(pid)).toBe(true);
            expect(isPidAlive(host.agent)).toBe(true);
            expect((await runtime.refreshInventoryNow()).backgroundPrograms ?? []).toEqual([]);
        } finally {
            await runtime.stop();
            runner.kill('SIGKILL');
            for (const pid of started) if (isPidAlive(pid)) process.kill(pid, 'SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('lists Session programs by their real parent, including a detached shell leftover', async () => {
    await withTempDir('session-runner-programs-', async cwd => {
        const sessionId = 'session-runner-programs';
        const keepAlive = 'setInterval(() => {}, 1_000);';
        const record = "require('node:fs').writeFileSync";
        const configuredTool = join(cwd, 'configured-mcp');
        await symlink('/bin/sleep', configuredTool);
        const spawn = "require('node:child_process').spawn";
        await writeFile(join(cwd, 'program.cjs'), `
            if (process.env.PROGRAM_ROW === 'direct') {
                ${spawn}(process.execPath, ['dev-server.cjs'], { stdio: 'ignore' });
            }
            const server = require('node:net').createServer();
            server.listen(0, '127.0.0.1', () => {
                ${record}(process.env.PROGRAM_ROW + '.port', String(server.address().port));
                ${record}(process.env.PROGRAM_ROW + '.pid', String(process.pid));
            });
        `);
        await writeFile(join(cwd, 'dev-server.cjs'), `${record}('dev.pid', String(process.pid)); ${keepAlive}`);
        await writeFile(join(cwd, 'agent.cjs'), `
            ${record}('holder.pid', String(process.ppid));
            ${record}('agent.pid', String(process.pid));
            ${spawn}(process.execPath, ['program.cjs'], { stdio: 'ignore', env: { ...process.env, PROGRAM_ROW: 'agent-child' } });
            const tool = ${spawn}(${JSON.stringify(configuredTool)}, ['600'], { stdio: 'ignore' });
            tool.once('spawn', () => ${record}('configured.pid', String(tool.pid)));
            ${keepAlive}
        `);
        await writeFile(join(cwd, 'shell-request.cjs'), `
            ${record}('shell.pid', String(process.pid));
            ${spawn}(process.execPath, ['program.cjs'], {
                detached: true, stdio: 'ignore', env: { ...process.env, PROGRAM_ROW: 'leftover' },
            }).unref();
        `);
        const runner = spawnInlineNodeTestProcess(`
            ${spawn}(process.execPath, ['program.cjs'], { stdio: 'ignore', env: { ...process.env, PROGRAM_ROW: 'direct' } });
            ${spawn}('/bin/bash', ['-c', '"$1" agent.cjs & wait', 'holder', process.execPath], { stdio: 'ignore' });
            ${spawn}('/bin/sh', ['-c', 'exec "$1" shell-request.cjs', 'shell', process.execPath], { stdio: 'ignore' });
            ${keepAlive}
        `, { cwd, env: withProcessOwnerEnvironment(process.env, { kind: 'session', sessionId }, cwd) });
        const readPid = async (name: string) => Number(await readFile(join(cwd, `${name}.pid`), 'utf8'));
        const programs = ['direct', 'agent', 'agent-child', 'dev', 'configured', 'leftover', 'holder'] as const;
        try {
            const [direct, agent, agentChild, dev, configured, leftover, holder, shell] = await vi.waitFor(() =>
                Promise.all([readPid('direct'), readPid('agent'), readPid('agent-child'), readPid('dev'),
                    readPid('configured'), readPid('leftover'), readPid('holder'), readPid('shell')]));
            expect(await waitForProcessExit(shell)).toBe(true);
            const processes = await projectLocalServiceProcessFacts({ seedPids: [runner.pid!, configured, leftover] });
            expect(processes.get(direct)?.ppid).toBe(runner.pid);
            expect(processes.get(agentChild)?.ppid).toBe(agent);
            expect(processes.get(dev)?.ppid).toBe(direct);
            expect(processes.get(configured)?.ppid).toBe(agent);
            expect(processes.get(leftover)?.ppid).toBeGreaterThan(0);
            expect(processes.get(leftover)?.ppid).not.toBe(shell);
            expect(processes.get(leftover)?.ppid).not.toBe(runner.pid);

            const daemonScopeKey = resolveProcessOwnerScopeKey(cwd);
            const terminalRegistry = createTerminalProcessRegistry();
            const ownershipRuntime = createProcessOwnershipRuntime({
                platform: process.platform, daemonScopeKey,
                listRoots: snapshot => listHappierProcessRoots({ snapshot, daemonScopeKey,
                    trackedSessions: [{ pid: runner.pid!, happySessionId: sessionId, spawnOptions: { directory: cwd } }] }),
            });
            const ownership = await ownershipRuntime.resolveSnapshot(localServiceFactsSnapshot(processes, Date.now()), []);
            if (ownership.status !== 'ok') throw new Error(ownership.reason);
            const heldAgents = readSessionHeldAgents([{ heldAgentsV1: [
                { role: 'primary', socketPath: join(cwd, 'holder.sock'), holderPid: holder, agentPid: agent },
            ] }]);
            const processFacts = {
                processes, ownership: ownership.rows, processRoots: ownership.roots, sessionHeldAgents: heldAgents,
                processRoleCatalog: { agentExecutables: [], mcpServers: [{ name: 'Configured tool', executable: 'configured-mcp' }] },
            };
            const listed = projectSessionBackgroundPrograms({
                ...processFacts,
                accountId: 'owner', terminalRegistry, snapshot: createLocalServiceInventoryRegistry().getSnapshot(),
                sessionRunnerChildPids: indexSessionRunnerChildPids(processFacts),
            }).map(row => row.pid);
            expect.soft(listed).not.toContain(direct);
            expect.soft(listed).toContain(agentChild);
            expect.soft(listed).toContain(dev);
            expect.soft(listed).not.toContain(configured);
            expect.soft(listed).toContain(leftover);

            const listeners = await Promise.all([
                { name: 'direct', pid: direct }, { name: 'agent-child', pid: agentChild },
            ].map(async ({ name, pid }) => ({
                address: '127.0.0.1', protocol: 'tcp' as const, pid,
                port: Number(await readFile(join(cwd, `${name}.port`), 'utf8')),
            })));
            const runtime = createLocalServicesDaemonRuntime({
                machineId: 'runner-machine', accountId: 'owner', terminalRegistry, inventoryEnabled: () => true, startLoop: false,
                // Supply the OS socket observations for these real processes without depending on the worker's socket census.
                scan: async () => ({ listeners, processes, workspaces: [], diagnostics: [] }),
                activeSessionProcessPids: () => [runner.pid!],
                processOwnershipRuntime: ownershipRuntime, sessionHeldAgents: () => heldAgents,
            });
            try {
                const inventory = await runtime.refreshInventoryNow();
                expect.soft(inventory.entries.find(row => row.port === listeners[0]!.port)).toBeUndefined();
                expect.soft(inventory.entries.find(row => row.port === listeners[1]!.port)?.provenance?.session?.id)
                    .toBe(sessionId);
            } finally {
                await runtime.stop();
            }
        } finally {
            runner.kill('SIGKILL');
            for (const name of programs) {
                const pid = await readPid(name).catch(() => undefined);
                if (pid && isPidAlive(pid)) process.kill(pid, 'SIGKILL');
            }
        }
    });
});
