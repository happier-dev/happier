import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { ensureManagedGuestSessionHolder } from '@happier-dev/cli-common/machines/managed';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { bindHostedSessionId, readHostedSessionScope, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { reportSessionToDaemonIfRunning } from '@/agent/runtime/startupSideEffects';
import { prepareForkSessionBirth } from '@/session/actions/lifecycle/fork/prepareForkSessionBirth';
import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import { spawnSupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { assertSessionTargetArtifactsCurrent } from '@/test-setup';
import { createDeferred } from '@/testkit/async/deferred';

import { currentSessionHolderScope, registerSessionMcpRelayAcceptor, SessionHolderChild, spawnSessionHolderChild, type SessionHolderTarget } from './sessionHolder';
import { readSessionTargetHolderArtifacts } from './sessionHolderTargetArtifacts';
import { prepareTargetAgentLaunch } from './sessionTargetRelay';

/**
 * A Session's Agent held in a target (placement "target"): the holder runs
 * where the target runs it, this process keeps the runner and reaches the holder
 * only through the target's two provider operations, a finite `exec` and a live
 * byte channel. The target here is this host's shell; the channel is a real
 * `holder attach` child process, which is what `docker exec -i` / `coder ssh`
 * run. Killing that process is a dropped provider channel.
 */

const holderExecutable = process.env.HAPPIER_SESSION_HOLDER_TEST_EXECUTABLE ?? resolveSessionHolderExecutablePath();
const UPDATE_COUNT = 60;

const AGENT_SOURCE = String.raw`
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const helper = spawn('sleep', ['600'], { stdio: 'ignore' });
process.stdout.write(JSON.stringify({ method: 'ready', helperPid: helper.pid }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.method !== 'prompt') return;
  let seq = 0;
  const timer = setInterval(() => {
    process.stdout.write(JSON.stringify({ method: 'update', params: { seq, pad: 'x'.repeat(2048) } }) + '\n');
    if (++seq === request.count) { clearInterval(timer); process.stdout.write(JSON.stringify({ result: { updates: seq } }) + '\n'); }
  }, 25);
});
`;

function isAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

function localTarget(directory: string, executable: string, targetEnvironment?: NodeJS.ProcessEnv) {
    const channels: ChildProcess[] = [];
    const commands: string[] = [];
    const channelArguments: string[][] = [];
    const target: SessionHolderTarget = {
        id: 'local-test-target', holderPath: executable, socketDirectory: directory,
        exec: command => new Promise((resolve, reject) => {
            commands.push(command);
            const child = spawn('sh', ['-c', command], { env: { ...process.env, ...targetEnvironment, HOME: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
            child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
            child.once('error', reject);
            child.once('close', status => {
                if ((status !== 0 && command.includes('echo promoted')) || (!stdout.trim() && command.includes('mkfifo'))) {
                    reject(new Error(`Fixture guest command failed (status ${status}): ${stderr}`));
                } else resolve({ status: status ?? 1, stdout, stderr });
            });
        }),
        openChannel: argv => {
            channelArguments.push([...argv]);
            const child = spawn(argv[0]!, argv.slice(1), { env: { ...process.env, ...targetEnvironment, HOME: directory }, stdio: ['pipe', 'pipe', 'ignore'] });
            channels.push(child);
            const channel = Duplex.from({ readable: child.stdout!, writable: child.stdin! });
            child.once('close', () => channel.destroy());
            return channel;
        },
    };
    return { target, channels, commands, channelArguments };
}

describe.skipIf(process.platform === 'win32' || !holderExecutable)('Session holder in a target, reached through provider operations', () => {
    let directory: string;
    let agent: string;
    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'holder-target-'));
        agent = join(directory, 'agent.mjs');
        await writeFile(agent, AGENT_SOURCE);
    });
    afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

    it.each(['plain', 'private environment'])('requires the retained Fork directory before starting the Agent (%s)', async mode => {
        const root = await mkdtemp(join(directory, 'fork-'));
        const checkoutPath = join(root, "agent's checkout");
        const hostRoot = join(root, 'controller');
        const fifoMarker = join(root, 'fifo-created');
        const agentMarker = join(root, 'agent-started');
        const socketPath = join(root, 'fork.sock');
        await mkdir(checkoutPath);
        const machineId = 'fork-controller';
        const managedId = 'fork-guest';
        const fork = prepareForkSessionBirth({
            parentSessionId: 'parent',
            parentMetadata: { sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                identity: { callerCreationNamespace: 'fixture', creationKey: 'parent' },
                recipe: {
                    execution: { machineId, directory: { kind: 'path', path: hostRoot } },
                    organization: { folderId: null, tagIds: [] },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    managedTargetPlacement: { managedId, workspaceRoot: hostRoot },
                    managedGitCheckout: { checkoutPath,
                        repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
                        targetWorkspace: { v: 2, kind: 'managed', serverId: 'fixture-home', workspaceId: 'checkout', managedId,
                            controller: { machineId, installationId: 'controller-installation' }, rootPath: checkoutPath } },
                },
            }) },
            directory: hostRoot, spawnNonce: 'fork', forkBackendResolution: {},
        });
        const placement = fork?.managedTargetPlacement;
        if (!placement || !fork) throw new Error('Expected the Fork to retain its parent checkout');
        expect(placement).toMatchObject({ workspaceRoot: checkoutPath, projectFiles: { kind: 'none' } });

        // Record successful FIFO creation even when the real launch shell removes it immediately.
        await writeFile(join(root, 'mkfifo'), '#!/bin/sh\nPATH="$FIXTURE_PATH" mkfifo "$@" && : > "$FIXTURE_FIFO_MARKER"\n', { mode: 0o755 });
        const { target } = localTarget(root, holderExecutable!, { PATH: [root, process.env.PATH].join(delimiter),
            FIXTURE_PATH: process.env.PATH, FIXTURE_FIFO_MARKER: fifoMarker });
        const launch = () => spawnSupervisedPluginProcess({
            command: process.execPath, cwd: fork.directory,
            args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], process.cwd())', agentMarker],
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath, role: 'primary',
                target: { ...target, prepareLaunch: request => prepareTargetAgentLaunch({
                    workspace: { hostRoot: fork.directory, targetRoot: placement.workspaceRoot },
                    executables: { [process.execPath]: process.execPath },
                    env: mode === 'plain' ? {} : { FIXTURE_AGENT_ENV: 'admitted' },
                }, request) } },
        });

        await rmdir(checkoutPath);
        const removed = launch();
        const error = new Promise<Error | null>(resolve => {
            removed.child.once('error', resolve);
            removed.child.once('close', () => resolve(null));
        });
        await removed.handle.wait();
        expect(await error).toMatchObject({ code: 'session_holder_failed', message: expect.stringContaining(checkoutPath) });
        await expect(stat(fifoMarker)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(`${socketPath}.ready`)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(agentMarker)).rejects.toMatchObject({ code: 'ENOENT' });

        await mkdir(checkoutPath);
        const restored = await launch().handle.wait();
        expect(restored.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
        expect(await readFile(agentMarker, 'utf8')).toBe(checkoutPath);
        expect((await stat(fifoMarker)).isFile()).toBe(true);
    });

    it('delivers the admitted credential environment to the Agent without putting values in provider command arguments', async () => {
        const provider = localTarget(directory, holderExecutable!, { CLEARED_PROVIDER: 'synthetic-target-default' });
        const secret = "selected-'credential\nwith-newline";
        const script = join(directory, 'credential-agent.mjs');
        const runtimeHome = join(directory, 'credential-session');
        const environmentPath = join(runtimeHome, 'env.sock.environment');
        await writeFile(script, `import { existsSync } from 'node:fs'; process.stdout.write(JSON.stringify({ present: process.env.PROVIDER_TOKEN === ${JSON.stringify(secret)}, fileRemoved: !existsSync(${JSON.stringify(environmentPath)}), clearedAbsent: process.env.CLEARED_PROVIDER === undefined, unrelatedAbsent: process.env.HAPPIER_TEST_HOST_ONLY === undefined }) + '\\n'); process.stdin.resume();`);
        const infoFile = vi.spyOn(logger, 'infoFile');
        const supervised = await runInHostedSessionScope({}, async () => {
            bindHostedSessionId('prepared-session');
            readHostedSessionScope()!.runnerBootstrapStartedAt = performance.now();
            await reportSessionToDaemonIfRunning({ sessionId: 'prepared-session', metadata: {} as Metadata }, {
                notifyDaemonSessionStartedFn: async () => ({ status: 'ok' }),
            });
            return spawnSupervisedPluginProcess({ command: process.execPath, args: [script], cwd: directory,
                env: { PROVIDER_TOKEN: secret, HAPPIER_TEST_HOST_ONLY: 'synthetic-host-only' },
                providerEnvironmentKeys: ['PROVIDER_TOKEN'],
                sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath: join(directory, 'env.sock'), role: 'primary',
                    target: { ...provider.target, prepareLaunch: request => prepareTargetAgentLaunch({
                        runtimeHome, executables: { [process.execPath]: process.execPath }, env: {},
                        workspace: { hostRoot: directory, targetRoot: directory },
                        providerEnvironmentKeys: ['CLEARED_PROVIDER'],
                    }, request),
                        exec: async command => {
                            if (command.includes('mkfifo')) expect(await stat(environmentPath).catch(() => null)).toBeNull();
                            return provider.target.exec(command);
                        } } },
                spawnOptions: { detached: true } });
        });
        const child = supervised.child as unknown as SessionHolderChild;
        let output = '';
        child.stdout.on('data', (bytes: Buffer) => { output += bytes.toString(); });
        try {
            await new Promise<void>((resolve, reject) => { child.once('spawn', () => resolve()); child.once('error', reject); });
            await expect.poll(() => output).toBe('{"present":true,"fileRemoved":true,"clearedAbsent":true,"unrelatedAbsent":true}\n');
            expect(provider.channelArguments).toContainEqual(['sh', '-s']);
            expect(JSON.stringify([provider.commands, provider.channelArguments])).not.toContain('selected-');
            expect(JSON.stringify([provider.commands, provider.channelArguments])).not.toContain('PROVIDER_TOKEN');
            const launchPhases = infoFile.mock.calls.filter(([message]) => message === '[Session launch] Phase timing')
                .map(([, phase]) => phase);
            expect(launchPhases).toEqual(expect.arrayContaining([
                expect.objectContaining({ phase: 'runner_daemon_ack_to_holder_start', sessionId: 'prepared-session', status: 'completed', durationMs: expect.any(Number) }),
                expect.objectContaining({ phase: 'guest_holder_process_ready', sessionId: 'prepared-session', status: 'completed', durationMs: expect.any(Number) }),
                expect.objectContaining({ phase: 'guest_holder_hello', sessionId: 'prepared-session', status: 'completed', durationMs: expect.any(Number) }),
                expect.objectContaining({ phase: 'runner_bootstrap_to_holder_hello', sessionId: 'prepared-session', status: 'completed', durationMs: expect.any(Number) }),
            ]));
        } finally {
            infoFile.mockRestore();
            await supervised.dispose();
            await supervised.handle.waitForExit();
        }
    }, 60_000);

    it.each([['without', undefined], ['with', { PROVIDER_TOKEN: 'synthetic' }]] as const)(
        "keeps the target's own permissions for the files an Agent writes (%s a private environment)", async (name, env) => {
        const { target } = localTarget(directory, holderExecutable!);
        const written = join(directory, `written-${name}.txt`);
        const script = join(directory, `writing-agent-${name}.mjs`);
        await writeFile(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(written)}, 'x'); process.stdout.write('written\\n'); process.stdin.resume();`);
        const supervised = spawnSupervisedPluginProcess({ command: process.execPath, args: [script], cwd: directory,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath: join(directory, `mode-${name}.sock`), role: 'primary',
                target: { ...target, ...(env ? { prepareLaunch: request => ({ ...request, env }) } : {}),
                    exec: command => target.exec(`umask 022\n${command}`),
                    openChannel: argv => target.openChannel(argv[1] === '-s' ? ['sh', '-c', 'umask 022; exec sh -s'] : argv) } },
            spawnOptions: { detached: true } });
        const child = supervised.child as unknown as SessionHolderChild;
        let output = '';
        child.stdout.on('data', (bytes: Buffer) => { output += bytes.toString(); });
        try {
            await new Promise<void>((resolve, reject) => { child.once('spawn', () => resolve()); child.once('error', reject); });
            await expect.poll(() => output).toBe('written\n');
            expect((await stat(written)).mode & 0o777).toBe(0o644);
        } finally {
            await supervised.dispose();
            await supervised.handle.waitForExit();
        }
    }, 60_000);

    it('leaves no credential file when the provider refuses the holder launch', async () => {
        const provider = localTarget(directory, holderExecutable!);
        const environmentPath = join(directory, 'refused-env.sock.environment');
        let refusedChannel = false;
        const refusal = Object.assign(new Error('fixture provider unavailable'), { code: 'provider_unavailable' });
        const supervised = spawnSupervisedPluginProcess({ command: process.execPath, args: [agent], cwd: directory,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath: join(directory, 'refused-env.sock'), role: 'primary',
                target: { ...provider.target, prepareLaunch: request => ({ ...request, env: { PROVIDER_TOKEN: 'selected-secret' } }),
                    exec: async command => {
                        if (command.includes('mkfifo')) throw refusal;
                        return provider.target.exec(command);
                    },
                    openChannel: argv => {
                        if (argv[0] !== 'sh' || argv[1] !== '-s') return provider.target.openChannel(argv);
                        refusedChannel = true;
                        const channel = new PassThrough();
                        queueMicrotask(() => channel.destroy(refusal));
                        return channel;
                    } } },
            spawnOptions: { detached: true } });
        const child = supervised.child as unknown as SessionHolderChild;
        const error = await new Promise<Error>(resolve => child.once('error', resolve));
        expect(error).toBe(refusal);
        expect(refusedChannel).toBe(true);
        await expect(stat(environmentPath)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(JSON.stringify([provider.commands, provider.channelArguments])).not.toContain('selected-secret');
    }, 60_000);

    it('returns the placed command startup refusal when its deadline fires before launch settles', async () => {
        const provider = localTarget(directory, holderExecutable!);
        const launch = createDeferred<Awaited<ReturnType<SessionHolderTarget['exec']>>>();
        const refusal = new Error('Guest launch refused');
        let failure: unknown;
        void execFileWithDeadline(process.execPath, ['-e', ''], {
            cwd: directory,
            timeout: 0,
            spawnChild: (command, args) => spawnSessionHolderChild({ executablePath: holderExecutable!, command,
                args, cwd: directory, socketPath: join(directory, 'deadline-refused.sock'),
                target: { ...provider.target, exec: () => launch.promise } }),
            terminateOnAbort: child => {
                const termination = terminateProcessTree(child, { graceMs: 0 });
                launch.reject(refusal);
                return termination;
            },
        }).catch(error => { failure = error; });

        await expect.poll(() => failure).toBe(refusal);
    });

    it('reports an unconfirmed stop when the live placed command cannot be reached', async () => {
        const provider = localTarget(directory, holderExecutable!);
        let online = true;
        const target = { ...provider.target, openChannel: (argv: readonly string[]) => {
            if (online) return provider.target.openChannel(argv);
            const channel = new PassThrough();
            queueMicrotask(() => channel.destroy());
            return channel;
        } };
        const child = spawnSessionHolderChild({ executablePath: holderExecutable!, command: process.execPath,
            args: ['-e', 'setInterval(() => {}, 1_000)'], cwd: directory, socketPath: join(directory, 'stop-disconnected.sock'), target });
        await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        try {
            const disconnected = new Promise<void>(resolve => child.once('holderDisconnected', resolve));
            online = false;
            provider.channels[0]!.kill('SIGKILL');
            await disconnected;
            let failure: unknown;
            void terminateProcessTree(child, { graceMs: 0 }).catch(error => { failure = error; });
            await expect.poll(() => failure).toMatchObject({ code: 'plugin_exec_termination_incomplete', cause: 'holder_disconnected' });
            expect(isAlive(child.remoteAgentPid!)).toBe(true);
        } finally {
            online = true;
            // These are PIDs created by the local guest fixture. Cleanup cannot depend on the Stop path under test.
            for (const pid of [child.remoteAgentPid, child.holderPid]) {
                if (pid !== undefined && isAlive(pid)) process.kill(pid, 'SIGKILL');
            }
            for (const channel of provider.channels) channel.kill('SIGKILL');
        }
    });

    it('reports an unconfirmed stop when the holder accepts KILL but the reconnect fails before exit', async () => {
        const replyFrame = (kind: 'H' | 'r', body: object) => {
            const payload = Buffer.from(JSON.stringify(body));
            const header = Buffer.alloc(5);
            header.write(kind);
            header.writeUInt32BE(payload.length, 1);
            return Buffer.concat([header, payload]);
        };
        const signals: string[] = [];
        const refused = createDeferred<void>();
        const channel = new Duplex({
            read() {},
            // The guest accepts both signals. The transport drops after the KILL reply
            // and before the exit frame can be delivered.
            write(frame: Buffer, _encoding, callback) {
                const { id, signal } = JSON.parse(frame.subarray(5).toString()) as { id: string; signal: string };
                signals.push(signal);
                this.push(replyFrame('r', { id, ok: true }));
                callback();
                if (signal === 'KILL') queueMicrotask(() => this.destroy());
            },
        });
        const target: SessionHolderTarget = {
            id: 'guest-stop-fixture', holderPath: holderExecutable!, socketDirectory: directory,
            exec: async () => ({ status: 0, stdout: JSON.stringify({ ready: true, holderPid: 10, agentPid: 11 }), stderr: '' }),
            openChannel: () => {
                if (!channel.destroyed) {
                    queueMicrotask(() => channel.push(replyFrame('H', { protocol: 1, holderPid: 10, agentPid: 11, replayFrom: 1 })));
                    return channel;
                }
                const unreachable = new PassThrough();
                unreachable.once('close', () => refused.resolve());
                queueMicrotask(() => unreachable.destroy());
                return unreachable;
            },
        };
        const child = spawnSessionHolderChild({ executablePath: holderExecutable!, command: process.execPath,
            args: ['-e', ''], cwd: directory, socketPath: join(directory, 'stop-after-kill.sock'), target });
        try {
            await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
            let failure: unknown;
            void terminateProcessTree(child, { graceMs: 0 }).catch(error => { failure = error; });
            await refused.promise;
            expect(signals).toEqual(['TERM', 'KILL']);
            await expect.poll(() => failure).toMatchObject({ code: 'plugin_exec_termination_incomplete', cause: 'holder_disconnected' });
            expect(child.hasExitedAgent).toBe(false);
        } finally {
            child.detach();
            channel.destroy();
        }
    });

    it('a dropped channel mid-turn reattaches with no gap or duplicate; Stop ends the Agent group through the holder', async () => {
        const { target, channels } = localTarget(directory, holderExecutable!);
        const supervised = spawnSupervisedPluginProcess({
            command: process.execPath, args: [agent], cwd: directory,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath: join(directory, 'h.sock'), role: 'primary', target },
            spawnOptions: { detached: true },
        });
        const child = supervised.child as unknown as SessionHolderChild;
        const seqs: number[] = [];
        let helperPid = 0;
        let disconnects = 0;
        let exited = false;
        let result: unknown = null;
        child.on('holderDisconnected', () => { disconnects += 1; });
        child.on('exit', () => { exited = true; });
        let rest = '';
        child.stdout.on('data', (chunk: Buffer) => {
            rest += chunk.toString('utf8');
            let end: number;
            while ((end = rest.indexOf('\n')) >= 0) {
                const message = JSON.parse(rest.slice(0, end));
                rest = rest.slice(end + 1);
                if (message.method === 'ready') helperPid = message.helperPid;
                else if (message.method === 'update') seqs.push(message.params.seq);
                else if (message.result) result = message.result;
            }
        });
        await new Promise<void>((resolve, reject) => { child.once('spawn', () => resolve()); child.once('error', reject); });
        // The Agent's pid is the target's: nothing on this Machine may signal it by pid.
        expect(child.pid).toBeUndefined();
        expect(child.remoteAgentPid).toEqual(expect.any(Number));
        await supervised.handle.write(new TextEncoder().encode(JSON.stringify({ method: 'prompt', count: UPDATE_COUNT }) + '\n'));
        await expect.poll(() => seqs.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(20);
        // The provider channel dies (exec client killed): the Agent's state is unknown, not ended.
        channels[0]!.kill('SIGKILL');
        await expect.poll(() => result, { timeout: 15_000 }).toEqual({ updates: UPDATE_COUNT });
        expect(disconnects).toBe(1);
        expect(channels).toHaveLength(2);
        expect(exited).toBe(false);
        expect(seqs).toEqual(Array.from({ length: UPDATE_COUNT }, (_, index) => index));
        expect(isAlive(child.remoteAgentPid!)).toBe(true);

        await supervised.dispose();
        const termination = await supervised.handle.waitForExit();
        expect(termination.requestedBy.kind).not.toBe('none');
        await expect.poll(() => [isAlive(child.remoteAgentPid!), isAlive(helperPid), isAlive(child.holderPid!)], { timeout: 10_000 })
            .toEqual([false, false, false]);
    }, 60_000);

    it.each([
        { name: 'replays the placed command tail and closes once after a channel drops following exit', reconnect: true },
        { name: 'settles with incomplete output when the holder attach fails after exit', reconnect: false },
    ])('$name', async ({ reconnect }) => {
        const provider = localTarget(directory, holderExecutable!);
        const refused = createDeferred<void>();
        const target = { ...provider.target, openChannel: (argv: readonly string[]) => {
            if (reconnect || provider.channels.length === 0) return provider.target.openChannel(argv);
            const channel = new PassThrough();
            channel.once('close', () => refused.resolve());
            queueMicrotask(() => channel.destroy());
            return channel;
        } };
        const release = join(directory, `release-output-tail-${reconnect}`);
        const tailWriter = `
            const { existsSync, watch } = require('node:fs');
            const marker = process.argv[1];
            const watcher = watch(require('node:path').dirname(marker), finish);
            function finish() {
                if (!existsSync(marker)) return;
                watcher.close();
                process.stdout.write('tail\\n');
            }
            finish();
        `;
        const command = `
            process.stdout.write('before exit\\n', () => {
                const child = require('node:child_process').spawn(process.execPath,
                    ['-e', ${JSON.stringify(tailWriter)}, process.argv[1]], { stdio: ['ignore', 'inherit', 'inherit'] });
                child.unref();
                process.exitCode = 17;
            });
        `;
        const { child: supervisedChild, handle } = spawnSupervisedPluginProcess({ command: process.execPath,
            args: ['-e', command, release], cwd: directory,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable!, socketPath: join(directory, `exit-tail-${reconnect}.sock`), role: 'auxiliary', target } });
        const child = supervisedChild as unknown as SessionHolderChild;
        const exits: Array<number | null> = [];
        let closes = 0;
        child.on('exit', code => { exits.push(code); });
        child.on('close', () => { closes += 1; });
        const disconnected = new Promise<void>(resolve => child.once('holderDisconnected', resolve));
        const wait = handle.wait();
        let result: Awaited<typeof wait> | undefined;
        void wait.then(value => { result = value; });

        try {
            expect(await handle.waitForExit()).toMatchObject({ observed: { kind: 'exit', exitCode: 17 } });
            provider.channels[0]!.kill('SIGKILL');
            await disconnected;
            if (!reconnect) await refused.promise;
            await writeFile(release, '');

            await expect.poll(() => result).toMatchObject({
                termination: { observed: { kind: 'exit', exitCode: 17 } },
                stdoutTruncated: !reconnect,
                stderrTruncated: !reconnect,
            });
            expect(Buffer.from((await wait).stdout).toString()).toBe(reconnect ? 'before exit\ntail\n' : 'before exit\n');
            expect(exits).toEqual([17]);
            expect(closes).toBe(1);
        } finally {
            if (!reconnect || !result) {
                await writeFile(release, '');
                if (child.holderPid !== undefined && isAlive(child.holderPid)) process.kill(child.holderPid, 'SIGKILL');
                for (const channel of provider.channels) channel.kill('SIGKILL');
            }
        }
    });

    it.skipIf(process.platform !== 'linux')('admits a real Agent-tree MCP relay and refuses a same-user peer outside that tree', async () => {
        await assertSessionTargetArtifactsCurrent();
        const provider = localTarget(directory, holderExecutable!);
        // The real target bootstrap selects and verifies the published holder/helper;
        // the provider boundary here is the local shell in a private guest HOME.
        const placed = await ensureManagedGuestSessionHolder({ version: 'mcp-test', resolveArtifacts: readSessionTargetHolderArtifacts,
            io: { exec: ({ command }) => provider.target.exec(command), putFile: ({ path, bytes }) => writeFile(path, bytes) } });
        const mcpAgent = join(directory, 'mcp-agent.mjs');
        await writeFile(mcpAgent, `import { spawn } from 'node:child_process';
const env = { ...process.env }; delete env.HAPPIER_SESSION_MCP_CONTEXT_FILE; delete env.HAPPIER_SESSION_MCP_BEARER;
const relay = spawn(process.argv[2], ['mcp-relay'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
relay.stdin.write('fixture-request\\n');
relay.stdout.on('data', bytes => { process.stdout.write(bytes); relay.stdin.end(); });
relay.stderr.pipe(process.stderr);
process.stdin.resume();\n`);
        let admitted = 0;
        let request = '';
        const unregister = registerSessionMcpRelayAcceptor(currentSessionHolderScope(), relay => {
            admitted += 1;
            relay.stdout.on('data', (bytes: Buffer) => {
                request += bytes.toString();
                if (request === 'fixture-request\n') { relay.stdin.write('fixture-response\n'); relay.stdin.end(); }
            });
        });
        const socketPath = join(placed.socketDirectory, 'mcp.sock');
        const supervised = spawnSupervisedPluginProcess({ command: process.execPath, args: [mcpAgent, placed.holderPath], cwd: directory,
            sessionHolder: { kind: 'spawn', executablePath: placed.holderPath, socketPath, role: 'primary', target: { ...provider.target, holderPath: placed.holderPath } },
            spawnOptions: { detached: true } });
        const child = supervised.child as unknown as SessionHolderChild;
        let response = ''; let diagnostics = '';
        child.stdout.on('data', (bytes: Buffer) => { response += bytes.toString(); });
        child.stderr.on('data', (bytes: Buffer) => { diagnostics += bytes.toString(); });
        try {
            await new Promise<void>((resolve, reject) => { child.once('spawn', () => resolve()); child.once('error', reject); });
            await expect.poll(() => ({ response, diagnostics, admitted, request }), { timeout: 10_000 })
                .toEqual({ response: 'fixture-response\n', diagnostics: '', admitted: 1, request: 'fixture-request\n' });
            let foreignResponse = '';
            await new Promise<void>((resolve, reject) => {
                const foreign = createConnection(`${socketPath}.mcp`);
                foreign.on('data', bytes => { foreignResponse += bytes.toString(); });
                foreign.once('connect', () => foreign.write('GET /mcp-relay HTTP/1.1\r\nUpgrade: happier-mcp-relay\r\n\r\n'));
                foreign.once('error', error => { if (!['ECONNRESET', 'EPIPE'].includes((error as NodeJS.ErrnoException).code ?? '')) reject(error); });
                foreign.once('close', () => resolve());
            });
            expect(foreignResponse).toBe('');
            expect(admitted).toBe(1);
        } finally { unregister(); await supervised.dispose(); await supervised.handle.waitForExit(); }
    }, 60_000);
});
