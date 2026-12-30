import { readFile, symlink } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { registerMachineTerminalRpcHandlers } from '@/api/machine/rpcHandlers.terminal';
import { resolveDaemonTerminalLaunch, type TerminalLaunchProcess } from '@/terminal/pty/launch';
import { expect, it, vi } from 'vitest';

import { LocalServicePreviewResourceV1Schema } from '@happier-dev/protocol/local/services/preview/v1';
import { LocalServiceInventorySnapshotV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { createEndOwnerRemainder } from '@/daemon/processes/endOwnerRemainder';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { listHappierProcessRoots } from '@/daemon/processes/roots/listHappierProcessRoots';
import { resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { createPythonPtyRelayProvider } from '@/terminal/pty/pythonRelay';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive, spawnInlineNodeTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createLocalServicesDaemonRuntime } from '../runtime';
import { createLocalServicesDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createTerminalProcessRegistry } from './terminalRegistry';
import { projectLocalServiceInventorySnapshotV1 } from './wire';

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('discovers and stops real Session PTY programs and opens the correlated HTTP preview through Actions', async () => {
    await withTempDir('FINAL-V4-MCP-BROWSER-pine-', async cwd => {
        // The Agent test PATH projects only allowlisted tools. This journey
        // explicitly binds the OS PTY carrier and the Darwin listener scanner.
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const machineId = 'machine-pine-pty';
        const sessionId = 'session-pine-pty';
        const terminalRegistry = createTerminalProcessRegistry();
        const ptyProvider = createPythonPtyRelayProvider({ pythonExecutable: '/usr/bin/python3' });
        if (!ptyProvider) throw new Error('POSIX PTY relay is unavailable');
        const manager = createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig({}).sessionManager, ptyProvider, terminalRegistry });
        const foreign = spawnInlineNodeTestProcess("process.title = 'FINAL-V4-MCP-BROWSER-pine-foreign'; setInterval(() => {}, 1000);");
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', terminalRegistry, inventoryEnabled: () => true, startLoop: false,
            workspaceFacts: () => [], runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            previewServer: { token: 'fixture', serverBaseUrl: 'https://home.example.test', http: {
                async post(_url, body) {
                    const resource = LocalServicePreviewResourceV1Schema.parse(body);
                    return { data: { resource, accessUrl: 'https://pine.preview.example.test/', expiresAt: Date.now() + 60_000 } };
                },
                async delete() { return { data: { ok: true } }; },
            } },
        });
        const execute = createLocalServicesDaemonRuntimeActionExecutor({
            routes: runtime,
            featureGate: { isEnabled: () => true, async refresh() {} },
        });
        const context = { surface: 'ui' as const, defaultSessionId: sessionId };
        const listenerScript = `
            const http = require('node:http');
            process.title = 'FINAL-V4-MCP-BROWSER-pine-listener';
            const server = http.createServer((_request, reply) => reply.end('pine fixture'));
            server.listen(0, '127.0.0.1', () => process.send(server.address().port));
        `;
        const terminalScript = `
            const { spawn } = require('node:child_process');
            const { writeFileSync } = require('node:fs');
            const worker = spawn(process.execPath, ['-e', "process.title = 'FINAL-V4-MCP-BROWSER-pine-worker'; setInterval(() => {}, 1000)"], { stdio: 'ignore' });
            const listener = spawn(process.execPath, ['-e', ${JSON.stringify(listenerScript)}], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
            listener.once('message', port => writeFileSync('ready.json', JSON.stringify({ worker: worker.pid, listener: listener.pid, port })));
        `;
        let terminalId: string | undefined;
        try {
            const terminal = await manager.ensure({ sessionId, terminalKey: 'FINAL-V4-MCP-BROWSER-PINE', cwd,
                launchProcess: { file: '/bin/bash', args: ['-c', 'read -r _; exec "$@"', '--', process.execPath, '-e', terminalScript], env: process.env },
            });
            if (!terminal.ok) throw new Error(terminal.errorCode);
            terminalId = terminal.terminalId;
            const refresh = async () => LocalServiceInventorySnapshotV1Schema.parse(await execute({
                actionId: 'localServices.inventory.refresh', input: { machineId }, context,
            }));
            expect((await refresh()).backgroundPrograms ?? []).toEqual([]);
            await manager.input({ terminalId, data: 'start\n' });
            const pids: { worker: number; listener: number; port: number } = await vi.waitFor(async () =>
                JSON.parse(await readFile(join(cwd, 'ready.json'), 'utf8')));
            const { backgroundPrograms } = await refresh();
            expect(backgroundPrograms).toHaveLength(2);
            expect(backgroundPrograms).toEqual(expect.arrayContaining([
                expect.objectContaining({ pid: pids.worker, sessionId, terminalId, ports: [] }),
                expect.objectContaining({ pid: pids.listener, sessionId, terminalId,
                    ports: [expect.objectContaining({ port: pids.port })] }),
            ]));
            expect(backgroundPrograms?.some(program => program.pid === foreign.pid)).toBe(false);
            const worker = backgroundPrograms!.find(program => program.pid === pids.worker)!;
            const listener = backgroundPrograms!.find(program => program.pid === pids.listener)!;
            const target = (inventoryEntryId: string) => ({ kind: 'inventory_entry' as const, inventoryEntryId, machineId, sessionId });
            const listenerTarget = target(listener.ports[0]!.inventoryId);
            await expect(execute({ actionId: 'localServices.actions.openPreview', context,
                input: { action: 'open_preview', requestId: 'open-pine-pty', target: listenerTarget },
            })).resolves.toMatchObject({ status: 'created', preview: { resource: { sessionId,
                target: { scheme: 'http', host: '127.0.0.1', port: pids.port }, owner: { kind: 'session', id: sessionId },
                inventoryEntryId: listenerTarget.inventoryEntryId } } });
            await expect(runtime.previewRoutes.readInventoryAdmission(listenerTarget, 'owner')).resolves.toMatchObject({
                target: { port: pids.port }, sessionId, inventoryEntryId: listenerTarget.inventoryEntryId,
            });
            await expect(runtime.previewRoutes.readInventoryAdmission({ ...listenerTarget, sessionId: 'other-session' }, 'owner')).resolves.toBeNull();
            await expect(runtime.previewRoutes.readInventoryAdmission(listenerTarget, 'other-account')).resolves.toBeNull();
            const stop = (inventoryEntryId: string) => execute({ actionId: 'localServices.actions.terminateDetected', context,
                input: { action: 'terminate_detected', requestId: inventoryEntryId, target: target(inventoryEntryId) },
            });
            await expect(stop(`bg:${sessionId}:${terminalId}:${foreign.pid}`)).resolves.toMatchObject({
                status: 'denied', reasonCode: 'unknown_inventory_entry',
            });
            await expect(stop(worker.id)).resolves.toMatchObject({ status: 'succeeded' });
            expect(await waitForProcessExit(pids.worker)).toBe(true);
            expect(isPidAlive(pids.listener)).toBe(true);
            await expect(stop(listener.id)).resolves.toMatchObject({ status: 'succeeded' });
            expect(await waitForProcessExit(pids.listener)).toBe(true);
            expect(isPidAlive(foreign.pid!)).toBe(true);
            expect((await refresh()).backgroundPrograms?.some(program => [pids.listener, pids.worker].includes(program.pid)) ?? false).toBe(false);
        } finally {
            if (terminalId) {
                const stopped = await manager.requestStop({ terminalId });
                if (stopped.kind === 'requested') await manager.waitForExit({ terminalId });
            }
            manager.dispose();
            await runtime.stop();
            foreign.kill('SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('keeps exact Stop custody of a real detached worker after the Session terminal exits', async () => {
    await withTempDir('pine-programs-retained-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const machineId = 'machine-retained-pty';
        const sessionId = 'session-retained-pty';
        const terminalRegistry = createTerminalProcessRegistry();
        const daemonScopeKey = resolveProcessOwnerScopeKey(cwd);
        let endedRoots: readonly HappierProcessRoot[] = [];
        const processOwnershipRuntime = createProcessOwnershipRuntime({
            platform: process.platform, daemonScopeKey,
            listRoots: snapshot => listHappierProcessRoots({ snapshot, terminalRegistry, endedRoots, daemonScopeKey }),
        });
        const ownerRemainder = createEndOwnerRemainder({
            processOwnershipRuntime, daemonScopeKey, firstPass() {},
            retainEndedRoots(roots) { endedRoots = roots; },
        });
        const ptyProvider = createPythonPtyRelayProvider({ pythonExecutable: '/usr/bin/python3' });
        if (!ptyProvider) throw new Error('POSIX PTY relay is unavailable');
        const manager = createTerminalPtySessionManager({
            config: readDaemonTerminalPtyConfig({}).sessionManager, ptyProvider, terminalRegistry, ownerRemainder,
            env: { ...process.env, HAPPIER_HOME_DIR: cwd },
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId, terminalRegistry, inventoryEnabled: () => true, startLoop: false,
            processOwnershipRuntime, readEndedProcessRoots: () => endedRoots,
        });
        const stopObservation = new AbortController();
        const releaseSummary = runtime.subscribeSummary(() => {});
        const shell = `
            const { spawn } = require('node:child_process');
            const { writeFileSync } = require('node:fs');
            const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'],
                { detached: true, stdio: 'ignore' });
            worker.unref();
            writeFileSync('worker.pid', String(worker.pid));
            process.stdin.once('data', () => process.exit(0));
        `;
        let workerPid: number | undefined;
        try {
            const terminal = await manager.ensure({
                sessionId, terminalKey: 'pine-retained', cwd,
                launchProcess: { file: process.execPath, args: ['-e', shell], env: process.env },
            });
            if (!terminal.ok) throw new Error(terminal.errorCode);
            const { terminalId } = terminal;
            const pid = await vi.waitFor(async () => {
                const observed = Number(await readFile(join(cwd, 'worker.pid'), 'utf8'));
                expect(observed).toBeGreaterThan(1);
                return observed;
            });
            workerPid = pid;
            const active = await runtime.refreshInventoryNow();
            const program = active.backgroundPrograms?.find(row => row.pid === pid);
            expect(program).toMatchObject({ sessionId, terminalId, ports: [] });
            const ended = manager.waitForExit({ terminalId });
            await manager.input({ terminalId, data: 'exit\n' });
            await expect(ended).resolves.toMatchObject({ kind: 'exited', exit: { exitCode: 0 } });
            await vi.waitFor(() => {
                expect(terminalRegistry.listSessionTerminals()).toEqual([]);
                expect(endedRoots).toEqual([expect.objectContaining({ live: false })]);
            });
            const retained = await runtime.refreshInventoryNow();
            expect(retained.backgroundPrograms).toContainEqual(expect.objectContaining({ id: program!.id, pid, sessionId, terminalId }));
            expect(isPidAlive(pid)).toBe(true);
            const changed = runtime.inventoryRoutes.watchSessionProgramSummary({
                sessionId, held: { runningCount: 1, ports: [] }, signal: stopObservation.signal,
            });
            await expect(runtime.actionRoutes.execute({
                action: 'terminate_detected', force: false, requestId: 'stop-retained-pty-worker',
                target: { kind: 'inventory_entry', inventoryEntryId: program!.id, machineId, sessionId },
            })).resolves.toMatchObject({ status: 'succeeded' });
            workerPid = undefined;
            await expect(changed).resolves.toEqual({ changed: true, snapshot: { runningCount: 0, ports: [] } });
            expect(runtime.inventoryRegistry.getSnapshot().backgroundPrograms ?? []).toEqual([]);
        } finally {
            stopObservation.abort();
            releaseSummary();
            manager.dispose();
            await runtime.stop();
            if (workerPid && isPidAlive(workerPid)) process.kill(workerPid, 'SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('publishes the retained recorded Session failure and its exact terminal without exposing another requester', async () => {
    await withTempDir('session-program-exit-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const accountId = 'installed-program-account';
        const sessionId = 'session-with-program-output';
        const machineId = 'machine-with-program-output';
        const terminalRegistry = createTerminalProcessRegistry();
        const ptyProvider = createPythonPtyRelayProvider({ pythonExecutable: '/usr/bin/python3' });
        if (!ptyProvider) throw new Error('POSIX PTY relay is unavailable');
        const manager = createTerminalPtySessionManager({
            config: readDaemonTerminalPtyConfig({}).sessionManager, ptyProvider, terminalRegistry,
        });
        const options = { machineId, accountId, terminalRegistry, inventoryEnabled: () => true,
            readRecordedProgramFailures: manager.readRecordedProgramFailures, startLoop: false };
        const runtime = createLocalServicesDaemonRuntime(options);
        const abort = new AbortController();
        const releaseSummary = runtime.subscribeSummary(() => {});
        let workerPid: number | undefined;
        async function launch(terminalKey: string, requesterAccountId: string, exitCode: number) {
            const terminal = await manager.ensure({ sessionId, terminalKey, cwd, requesterAccountId,
                launchProcess: { file: process.execPath, args: ['-e', `console.log('program outcome'); process.exit(${exitCode});`],
                    recordedShellCommand: true } });
            if (!terminal.ok) throw new Error(terminal.errorCode);
            await expect(manager.waitForExit({ terminalId: terminal.terminalId })).resolves.toMatchObject({ kind: 'exited', exit: { exitCode } });
            return terminal.terminalId;
        }
        try {
            const worker = await manager.ensure({ sessionId, terminalKey: 'continuing-worker', cwd, requesterAccountId: accountId,
                launchProcess: { file: process.execPath, args: ['-e', `
                    const worker = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
                    require('node:fs').writeFileSync('continuing-worker.pid', String(worker.pid));
                    process.stdin.resume();
                `] } });
            if (!worker.ok) throw new Error(worker.errorCode);
            workerPid = await vi.waitFor(async () => Number(await readFile(join(cwd, 'continuing-worker.pid'), 'utf8')));
            await runtime.refreshInventoryNow();
            const initial = await runtime.inventoryRoutes.watchSessionProgramSummary({ sessionId });
            expect(initial).toMatchObject({ changed: true, snapshot: { runningCount: 1, ports: [] } });
            if (!initial.changed) throw new Error('missing initial summary');
            const passive = runtime.inventoryRoutes.watchSessionProgramSummary({ sessionId, held: initial.snapshot, signal: abort.signal });
            let observed: Awaited<typeof passive> | undefined;
            void passive.then(value => { observed = value; });
            const terminalId = await launch('failed-recorded-command', accountId, 17);
            await vi.waitFor(() => expect(observed).toEqual({ changed: true, snapshot: { runningCount: 1, exitedCount: 1, ports: [] } }));
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
            expect(isPidAlive(workerPid)).toBe(true);
            await launch('successful-recorded-command', accountId, 0);
            await launch('other-account-command', 'other-program-account', 19);
            const snapshot = await runtime.refreshInventoryNow();
            expect(projectLocalServiceInventorySnapshotV1(snapshot)).toMatchObject({ recordedProgramFailures: [{
                terminalId, terminalKey: 'failed-recorded-command', sessionId, cwd, exit: { exitCode: 17, signal: null },
            }] });
            expect(manager.readBytes({ terminalId, byteOffset: 0, maxBytes: 1024, maxChunks: 16 })).toMatchObject({
                ok: true, terminalId, done: true, exit: { exitCode: 17 },
            });
            expect(manager.close({ terminalId })).toEqual({ ok: true });
            expect((await runtime.refreshInventoryNow()).recordedProgramFailures).toBeUndefined();
        } finally {
            abort.abort();
            releaseSummary();
            manager.dispose();
            await runtime.stop();
            if (workerPid && isPidAlive(workerPid)) process.kill(workerPid, 'SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});


it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('publishes the restart key only for the owner’s real recorded worker', async () => {
    await withTempDir('session-program-restart-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const accountId = 'installed-program-account';
        const sessionId = 'session-with-recorded-workers';
        const terminalRegistry = createTerminalProcessRegistry();
        const ptyProvider = createPythonPtyRelayProvider({ pythonExecutable: '/usr/bin/python3' });
        if (!ptyProvider) throw new Error('POSIX PTY relay is unavailable');
        const manager = createTerminalPtySessionManager({
            config: readDaemonTerminalPtyConfig({}).sessionManager, ptyProvider, terminalRegistry,
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-with-recorded-workers', accountId, terminalRegistry, inventoryEnabled: () => true, startLoop: false,
        });
        const workerPids = new Set<number>();
        async function launchWorker(terminalKey: string, requesterAccountId: string) {
            const pidFile = `${terminalKey}.pid`;
            const terminal = await manager.ensure({ sessionId, terminalKey, cwd, requesterAccountId,
                launchProcess: { file: process.execPath, recordedShellCommand: true, args: ['-e', `
                    const worker = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
                    require('node:fs').writeFileSync(process.argv[1], String(worker.pid));
                    process.stdin.resume();
                `, pidFile] } });
            if (!terminal.ok) throw new Error(terminal.errorCode);
            const pid = await vi.waitFor(async () => {
                const observed = Number(await readFile(join(cwd, pidFile), 'utf8'));
                expect(observed).toBeGreaterThan(1);
                return observed;
            });
            workerPids.add(pid);
            return { pid, terminalId: terminal.terminalId };
        }
        try {
            const owner = await launchWorker('owner-worker', accountId);
            const guest = await launchWorker('guest-worker', 'other-program-account');
            const snapshot = await runtime.refreshInventoryNow();
            const { backgroundPrograms } = LocalServiceInventorySnapshotV1Schema.parse(projectLocalServiceInventorySnapshotV1(snapshot));
            expect(backgroundPrograms?.find(program => program.pid === owner.pid)).toMatchObject({
                terminalId: owner.terminalId, restartTerminalKey: 'owner-worker',
            });
            const guestProgram = backgroundPrograms?.find(program => program.pid === guest.pid);
            expect(guestProgram).toMatchObject({ terminalId: guest.terminalId });
            expect(guestProgram).not.toHaveProperty('restartTerminalKey');
        } finally {
            manager.dispose();
            await runtime.stop();
            for (const pid of workerPids) {
                if (isPidAlive(pid)) process.kill(pid, 'SIGKILL');
            }
            vi.unstubAllEnvs();
        }
    });
});

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin').each([
    { savedListener: true, typedListeners: 0 },
    { savedListener: false, typedListeners: 2 },
    { savedListener: true, typedListeners: 1 },
    { savedListener: false, typedListeners: 0, exitCase: { kind: 'later shell command', code: 0 } },
    { savedListener: false, typedListeners: 0, exitCase: { kind: 'later shell command', code: 17 } },
    { savedListener: false, typedListeners: 0, exitCase: { kind: 'saved shell command', code: 17 } },
    { savedListener: false, typedListeners: 0, exitCase: { kind: 'direct program', code: 17 } },
] as const)('replays only the saved launch (saved listener: $savedListener, later listeners: $typedListeners, exit: $exitCase)', async (scenario) => {
    const { savedListener, typedListeners } = scenario;
    const exitCase = 'exitCase' in scenario ? scenario.exitCase : undefined;
    await withTempDir('session-program-replay-', async cwd => {
        if (process.platform === 'darwin') {
            await symlink('/usr/sbin/lsof', join(cwd, 'lsof'));
            vi.stubEnv('PATH', `${cwd}${delimiter}${process.env.PATH ?? ''}`);
        }
        const machineId = 'machine-replay';
        const sessionId = 'session-replay';
        const accountId = 'owner';
        const env = { ...process.env, HAPPIER_DAEMON_TERMINAL_SHELL: '/bin/sh', PS1: '' };
        const terminalRegistry = createTerminalProcessRegistry();
        const ptyProvider = createPythonPtyRelayProvider({ pythonExecutable: '/usr/bin/python3' });
        if (!ptyProvider) throw new Error('POSIX PTY relay is unavailable');
        const manager = createTerminalPtySessionManager({
            config: readDaemonTerminalPtyConfig({}).sessionManager, ptyProvider, terminalRegistry, env,
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId, terminalRegistry, inventoryEnabled: () => true, startLoop: false,
            readRecordedProgramFailures: manager.readRecordedProgramFailures,
        });
        const execute = createLocalServicesDaemonRuntimeActionExecutor({
            routes: runtime,
            featureGate: { isEnabled: () => true, async refresh() {} },
        });
        const handlers = new Map<string, RpcHandler>();
        const registration = registerMachineTerminalRpcHandlers({
            rpcHandlerManager: { registerHandler(method, handler) { handlers.set(method, handler); } },
            deps: { sessionManager: manager, env, requiredSessionId: sessionId,
                serverId: 'home', resolveHostHomeServerIdentityId: async () => 'stable-home' },
        });
        const restart = async (recordedTerminalId: string) => DaemonTerminalEnsureResponseSchema.parse(await handlers.get(
            RPC_METHODS.DAEMON_TERMINAL_RESTART,
        )!({ recordedTerminalId, terminalKey: 'saved', sessionId }, {
            signal: new AbortController().signal,
            callerAuthority: 'present_user',
            authorization: { kind: 'session.write', sessionId },
            machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true,
        }));
        const terminals = new Set<string>();
        const children = new Set<number>();
        const observed = (terminalId: string, marker: string) => {
            const ready = Promise.withResolvers<string>();
            const release = manager.observeOutput({ terminalId, maxLength: 4096, onOutput(line) {
                if (line.startsWith(marker)) ready.resolve(line.slice(marker.length));
            } });
            return ready.promise.finally(release);
        };
        function listener(marker: string, background = false) {
            const script = `const server = require('node:http').createServer((_request, reply) => reply.end('ready'));
                server.listen(0, '127.0.0.1', () => console.log(${JSON.stringify(marker)} + JSON.stringify({
                    pid: process.pid, port: server.address().port, cwd: process.cwd(), argv: process.argv.slice(1),
                })));`;
            const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
            return `${quote(process.execPath)} -e ${quote(script.replaceAll('\n', ' '))} saved-argument${background ? ' &' : ''}`;
        }
        function readReady(raw: string): { pid: number; port: number; cwd: string; argv: string[] } {
            const ready = JSON.parse(raw);
            children.add(ready.pid);
            return ready;
        }
        try {
            if (exitCase) {
                const { kind, code } = exitCase;
                const launchProcess: TerminalLaunchProcess = kind === 'direct program'
                    ? { file: process.execPath, args: ['-e', `process.stdin.once('data', () => process.exit(${code}))`],
                        recordedShellCommand: true }
                    : await resolveDaemonTerminalLaunch({ kind: 'shell_command', command: kind === 'saved shell command'
                        ? `exit ${code}` : 'echo DONE:' }, { env });
                const saved = await manager.ensure({ sessionId, terminalKey: 'saved', cwd, requesterAccountId: accountId, launchProcess });
                if (!saved.ok) throw new Error(saved.errorCode);
                terminals.add(saved.terminalId);
                if (kind === 'later shell command') {
                    await observed(saved.terminalId, 'DONE:');
                    expect(await manager.input({ terminalId: saved.terminalId, data: `exit ${code}\n` })).toEqual({ ok: true });
                } else if (kind === 'direct program') {
                    expect(await manager.input({ terminalId: saved.terminalId, data: 'continue\n' })).toEqual({ ok: true });
                }
                await expect(manager.waitForExit({ terminalId: saved.terminalId }))
                    .resolves.toMatchObject({ kind: 'exited', exit: { exitCode: code } });
                const { recordedProgramFailures = [] } = LocalServiceInventorySnapshotV1Schema.parse(
                    projectLocalServiceInventorySnapshotV1(await runtime.refreshInventoryNow()),
                );
                expect.soft(recordedProgramFailures).toEqual(kind === 'later shell command' ? [] : [
                    expect.objectContaining({ terminalId: saved.terminalId, cwd, exit: { exitCode: code, signal: null } }),
                ]);
                const replay = await restart(saved.terminalId);
                if (replay.ok) terminals.add(replay.terminalId);
                if (kind === 'later shell command') {
                    expect(replay).toMatchObject({ ok: false, errorCode: 'terminal_not_found' });
                } else {
                    if (!replay.ok) throw new Error(replay.errorCode);
                    expect(manager.get(replay.terminalId)).toMatchObject({ cwd });
                    if (kind === 'direct program') {
                        expect(await manager.input({ terminalId: replay.terminalId, data: 'continue\n' })).toEqual({ ok: true });
                    }
                    await expect(manager.waitForExit({ terminalId: replay.terminalId }))
                        .resolves.toMatchObject({ kind: 'exited', exit: { exitCode: code } });
                }
                return;
            }
            const saved = await manager.ensure({
                sessionId, terminalKey: 'saved', cwd, requesterAccountId: accountId,
                launchProcess: await resolveDaemonTerminalLaunch({
                    kind: 'shell_command', command: savedListener ? listener('SAVED:', typedListeners > 0) : 'echo DONE:',
                }, { env }),
            });
            if (!saved.ok) throw new Error(saved.errorCode);
            terminals.add(saved.terminalId);
            const first = savedListener ? readReady(await observed(saved.terminalId, 'SAVED:')) : undefined;
            if (!savedListener) await observed(saved.terminalId, 'DONE:');
            const typed = [];
            for (let i = 0; i < typedListeners; i++) {
                const marker = `LATER-${i}:`;
                const ready = observed(saved.terminalId, marker);
                expect(await manager.input({ terminalId: saved.terminalId, data: `${listener(marker, true)}\n` })).toEqual({ ok: true });
                typed.push(readReady(await ready));
            }
            const programs = LocalServiceInventorySnapshotV1Schema.parse(
                projectLocalServiceInventorySnapshotV1(await runtime.refreshInventoryNow()),
            ).backgroundPrograms ?? [];
            expect(programs.map(program => program.pid).sort()).toEqual([...(first ? [first.pid] : []), ...typed.map(item => item.pid)].sort());
            if (typed.length === 0 && first) {
                expect(programs[0]).toMatchObject({ restartTerminalKey: 'saved', workspacePath: cwd, ports: [expect.objectContaining({ port: first.port })] });
                const replay = await restart(saved.terminalId);
                if (!replay.ok) throw new Error(replay.errorCode);
                terminals.add(replay.terminalId);
                const second = readReady(await observed(replay.terminalId, 'SAVED:'));
                expect(second).toMatchObject({ cwd: first.cwd, argv: first.argv });
                expect(second.pid).not.toBe(first.pid);
                expect(await waitForProcessExit(first.pid)).toBe(true);
                return;
            }
            expect.soft(programs.map(program => program.restartTerminalKey)).toEqual(programs.map(() => undefined));
            const staleReplay = await restart(saved.terminalId);
            if (staleReplay.ok) terminals.add(staleReplay.terminalId);
            expect(staleReplay).toMatchObject({ ok: false, errorCode: 'terminal_not_found' });
            for (const [index, item] of typed.entries()) {
                const program = programs.find(program => program.pid === item.pid)!;
                await expect(execute({
                    actionId: 'localServices.actions.terminateDetected', context: { surface: 'ui', defaultSessionId: sessionId },
                    input: { action: 'terminate_detected', requestId: program.id, target: { kind: 'inventory_entry', inventoryEntryId: program.id, machineId, sessionId } },
                })).resolves.toMatchObject({ status: 'succeeded' });
                expect(await waitForProcessExit(item.pid)).toBe(true);
                for (const survivor of typed.slice(index + 1)) expect(isPidAlive(survivor.pid)).toBe(true);
                if (first) expect(isPidAlive(first.pid)).toBe(true);
            }
        } finally {
            for (const terminalId of terminals) {
                const stopped = await manager.requestStop({ terminalId });
                if (stopped.kind === 'requested') await manager.waitForExit({ terminalId });
            }
            await registration.dispose();
            await runtime.stop();
            for (const pid of children) if (isPidAlive(pid)) process.kill(pid, 'SIGKILL');
            vi.unstubAllEnvs();
        }
    });
});
