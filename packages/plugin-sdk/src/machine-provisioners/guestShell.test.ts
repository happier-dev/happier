import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { ExecService, PluginExecSpawnRequest, PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '../exec.js';
import {
  assertMachineProvisionerGuestCommandSucceeded,
  buildMachineProvisionerPreparationInstallScript,
  buildMachineProvisionerPosixLifetimeArgv,
  quoteMachineProvisionerShellArgument,
  runMachineProvisionerCommandWithUploadedInput,
  runMachineProvisionerPosixCommandWithEofLifetime,
} from './index.public.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});

it.skipIf(process.platform === 'win32')('installs a shared preparation payload without writing CLI state into the bootstrap home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'guest-preparation-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'bootstrap home');
  const stage = join(root, 'staging');
  const installRoot = join(root, 'opt-happier');
  const binaryPath = join(installRoot, 'happier');
  await mkdir(home);
  await mkdir(stage);
  await writeFile(join(stage, 'payload'), '#!/bin/sh\nprintf "%s\\n" prepared\n');

  // The supplier has an absolute payload destination. Its CLI process still
  // initializes runtime state, preferring the sudo invoker over plain HOME.
  const quote = quoteMachineProvisionerShellArgument;
  const installScript = [
    'umask 077',
    'mkdir -p "${HAPPIER_HOME_DIR:-$SUDO_INVOKER_HOME/.happier}/logs"',
    `mkdir -p ${quote(installRoot)}`,
    `cp payload ${quote(binaryPath)}`,
    `chmod 700 ${quote(binaryPath)}`,
  ].join('\n');
  const script = buildMachineProvisionerPreparationInstallScript({
    cli: { installScript, binaryPath }, stageDirectory: stage, readableRoot: installRoot,
  });
  execFileSync('sh', ['-s'], {
    input: script,
    env: { ...process.env, HOME: home, SUDO_INVOKER_HOME: home, HAPPIER_HOME_DIR: '', TMPDIR: root },
    encoding: 'utf8',
  });

  expect((await stat(installRoot)).mode & 0o777).toBe(0o755);
  expect((await stat(binaryPath)).mode & 0o777).toBe(0o755);
  // Root builds the image; the daemon keeps its plugins and Agents here as the computer's own user.
  expect((await stat(join(installRoot, 'tools'))).mode & 0o7777).toBe(0o1777);
  expect(execFileSync(binaryPath, [], { encoding: 'utf8' })).toBe('prepared\n');
  expect(await readdir(home)).toEqual([]);
  expect((await readdir(root)).sort()).toEqual(['bootstrap home', 'opt-happier', 'staging']);
});

it('projects native guest stderr through the public plugin failure boundary', () => {
  const failure = { exitCode: 23, stderr: 'Cannot open /home/example/private/config\nAuthorization: Bearer synthetic-private-token' };
  expect(() => assertMachineProvisionerGuestCommandSucceeded(failure, ({ nativeCause }) =>
    Object.assign(new Error('guest command failed'), { nativeCause }))).toThrow(expect.objectContaining({
      nativeCause: expect.objectContaining({
        localCause: 'native_command_failed',
        command: 'run',
        exitCode: 23,
        stderr: expect.stringMatching(/^Cannot open \[REDACTED_PATH\](?![\s\S]*synthetic-private-token)/u),
      }),
    }));
});

/**
 * Models a non-PTY remote transport (OpenSSH `-T` / `coder ssh` under `--no-reap`):
 * killing the local carrier closes remote stdin without signaling remote children.
 */
function createNonPtyCarrierSpawn(options: Readonly<{ env?: NodeJS.ProcessEnv; forceShell?: string; simulateNetworkDropExit?: number }> = {}): {
  spawn: NonNullable<ExecService['spawn']>;
  spawned: Array<{ request: PluginExecSpawnRequest; stdinChunks: Buffer[] }>;
} {
  const spawned: Array<{ request: PluginExecSpawnRequest; stdinChunks: Buffer[] }> = [];
  const spawnFn: NonNullable<ExecService['spawn']> = async (request, spawnOptions) => {
    const stdinChunks: Buffer[] = [];
    spawned.push({ request, stdinChunks });
    if (options.simulateNetworkDropExit !== undefined) {
      const result: PluginProcessResult = {
        stdout: Buffer.alloc(0),
        stderr: Buffer.from('Connection closed by remote host\n'),
        stdoutTruncated: false,
        stderrTruncated: false,
        termination: { observed: { kind: 'exit', exitCode: options.simulateNetworkDropExit }, requestedBy: { kind: 'none' } },
      };
      const handle = {
        write: async (data: Uint8Array) => { stdinChunks.push(Buffer.from(data)); },
        closeStdin: async () => {},
        waitForExit: async () => result.termination,
        wait: async () => result,
        onOutput: () => ({ [Symbol.dispose]() {} }),
        dispose: async () => {},
      };
      return handle as unknown as PluginProcessHandle;
    }
    const remoteCommand = (request.args ?? []).map(quoteMachineProvisionerShellArgument).join(' ');
    const shell = options.forceShell ?? 'sh';
    const child = spawn(shell, ['-c', `exec ${remoteCommand}`], {
      env: { ...(options.env ?? process.env), ...request.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const listeners = new Set<(chunk: PluginProcessOutput) => void>();
    let sequence = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let aborted = false;
    child.stdout.on('data', (data: Buffer) => {
      stdout.push(data);
      for (const listener of listeners) listener({ sequence: ++sequence, stream: 'stdout', data });
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr.push(data);
      for (const listener of listeners) listener({ sequence: ++sequence, stream: 'stderr', data });
    });
    const onAbort = () => {
      aborted = true;
      // Non-PTY sshd closes remote stdin without delivering SIGTERM to the remote command.
      child.stdin.end();
    };
    spawnOptions?.signal?.addEventListener('abort', onAbort, { once: true });
    const exited = new Promise<PluginProcessResult['termination']>(resolve => child.once('exit', (code, signal) => resolve({
      observed: signal ? { kind: 'signal', signal } : { kind: 'exit', exitCode: code ?? 255 },
      requestedBy: aborted ? { kind: 'abort' } : { kind: 'none' },
    })));
    const completed = new Promise<PluginProcessResult>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        spawnOptions?.signal?.removeEventListener('abort', onAbort);
        resolve({
          stdout: Buffer.concat(stdout),
          stderr: Buffer.concat(stderr),
          stdoutTruncated: false,
          stderrTruncated: false,
          termination: {
            observed: signal ? { kind: 'signal', signal } : { kind: 'exit', exitCode: code ?? 255 },
            requestedBy: aborted ? { kind: 'abort' } : { kind: 'none' },
          },
        });
      });
    });
    if (spawnOptions?.signal?.aborted) onAbort();
    child.stdin.on('error', () => {});
    const handle = {
      write: async (data: Uint8Array) => {
        stdinChunks.push(Buffer.from(data));
        child.stdin.write(data);
      },
      closeStdin: async () => { child.stdin.end(); },
      waitForExit: () => exited,
      wait: () => completed,
      onOutput: (listener: (chunk: PluginProcessOutput) => void) => {
        listeners.add(listener);
        return { [Symbol.dispose]() { listeners.delete(listener); } };
      },
      dispose: async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.stdin.end();
        }
      },
    };
    return handle as unknown as PluginProcessHandle;
  };
  return { spawn: spawnFn, spawned };
}

function resolveShell(name: string): string | null {
  try {
    const resolved = execFileSync('which', [name], { encoding: 'utf8' }).trim();
    return resolved || null;
  } catch {
    return null;
  }
}

it('removes staged stdin after a lost upload and keeps that failure when the removal fails too', async () => {
  const lost = new Error('upload lost');
  const commands: (readonly string[])[] = [];
  await expect(runMachineProvisionerCommandWithUploadedInput({
    argv: ['cat'], stdin: new Uint8Array([1]),
    run: async argv => {
      commands.push(argv);
      if (argv[0] === 'rm') throw new Error('removal lost');
      return { exitCode: 0, stdoutBase64: Buffer.from('/tmp/staged').toString('base64') };
    },
    upload: async () => { throw lost; },
    stagingFailure: () => new Error('not staged'),
  })).rejects.toBe(lost);
  expect(commands.at(-1)).toEqual(['rm', '-rf', '--', '/tmp/staged']);
});

describe('POSIX EOF-watched process-group cancel supervisor', () => {
  it('omits sudo kill fallback by default and puts plain kill before sudo when allowSudoKillFallback is true', () => {
    const sshArgv = buildMachineProvisionerPosixLifetimeArgv(['echo', 'ok']);
    const sshScript = sshArgv.find(arg => arg.includes('stop_group')) ?? '';
    expect(sshScript).toContain('decode_b64()');
    expect(sshScript).toContain('uname -s 2>/dev/null');
    expect(sshScript).toContain('Darwin');
    expect(sshScript).toContain('base64 -D');
    expect(sshScript).toContain('base64 -d');
    expect(sshScript).toContain('sleep 0.2 2>/dev/null || sleep 1');
    expect(sshScript).not.toContain('sudo -n -- /bin/kill');

    const coderArgv = buildMachineProvisionerPosixLifetimeArgv(['echo', 'ok'], { allowSudoKillFallback: true });
    const coderScript = coderArgv.find(arg => arg.includes('stop_group')) ?? '';
    const plainKillIndex = coderScript.indexOf('kill -TERM');
    const sudoKillIndex = coderScript.indexOf('sudo -n -- /bin/kill -TERM');
    expect(plainKillIndex).toBeGreaterThan(-1);
    expect(sudoKillIndex).toBeGreaterThan(plainKillIndex);
  });

  it('uses base64 -D on Darwin (macOS) and preserves binary stdin, stdout, stderr, exit code, and zero shell injection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guest-shell-darwin-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const binDir = join(dir, 'bin');
    const base64FlagsLog = join(dir, 'base64-flags.log');
    await mkdir(binDir, { recursive: true });
    const realBase64 = resolveShell('base64');
    expect(realBase64).toBeTruthy();
    await writeFile(join(binDir, 'uname'), '#!/bin/sh\necho Darwin\n');
    await chmod(join(binDir, 'uname'), 0o755);
    await writeFile(join(binDir, 'base64'), `#!/bin/sh\necho "$@" >> '${base64FlagsLog}'\nif [ "$1" = "-D" ]; then exec '${realBase64}' -d; fi\nexit 64\n`);
    await chmod(join(binDir, 'base64'), 0o755);
    for (const tool of ['sh', 'bash', 'sleep', 'cat', 'kill', 'echo']) {
      const resolved = resolveShell(tool);
      if (resolved) await symlink(resolved, join(binDir, tool));
    }

    const carrier = createNonPtyCarrierSpawn({ env: { ...process.env, PATH: binDir } });
    const binaryStdin = Buffer.from([0x00, 0xff, 0x80, 0x0d, 0x0a, 0x41, 0x00]);
    const trickyArg = `spaces ' quote $HOME ; $(id) \`uname\``;
    const result = await runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: carrier.spawn,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['sh', '-c', 'cat; printf "%s" "$1" >&2; exit 29', 'sh', trickyArg],
      stdin: binaryStdin,
      signal: new AbortController().signal,
      allowSudoKillFallback: false,
    });
    expect(result.termination).toEqual({ observed: { kind: 'exit', exitCode: 29 }, requestedBy: { kind: 'none' } });
    expect(Buffer.from(result.stdout)).toEqual(binaryStdin);
    expect(Buffer.from(result.stderr).toString('utf8')).toBe(trickyArg);
    expect((await readFile(base64FlagsLog, 'utf8')).trim()).toBe('-D');
  });

  it.each(['bash', 'dash', '/bin/sh', 'busybox'] as const)(
    'kills grandchild process groups on stdin EOF with zero orphans and preserves exit code under %s',
    async (shellCandidate) => {
      const resolvedShell = shellCandidate === 'busybox' ? resolveShell('busybox') : resolveShell(shellCandidate);
      if (!resolvedShell) return;
      const dir = await mkdtemp(join(tmpdir(), `guest-shell-${shellCandidate.replaceAll('/', '_')}-`));
      cleanup.push(() => rm(dir, { recursive: true, force: true }));
      const binDir = join(dir, 'bin');
      await mkdir(binDir, { recursive: true });
      if (shellCandidate === 'busybox') {
        await writeFile(join(binDir, 'sh'), `#!/bin/sh\nexec '${resolvedShell}' sh "$@"\n`);
        await chmod(join(binDir, 'sh'), 0o755);
      } else {
        await symlink(resolvedShell, join(binDir, 'sh'));
        if (shellCandidate === 'bash') await symlink(resolvedShell, join(binDir, 'bash'));
      }
      for (const tool of ['base64', 'setsid', 'sleep', 'cat', 'kill', 'echo', 'uname']) {
        const resolved = resolveShell(tool);
        if (resolved) await symlink(resolved, join(binDir, tool));
      }
      const env = { ...process.env, PATH: binDir };

      // 1. Clean exit code & payload fidelity
      const normalCarrier = createNonPtyCarrierSpawn({ env, forceShell: join(binDir, 'sh') });
      const normal = await runMachineProvisionerPosixCommandWithEofLifetime({
        spawn: normalCarrier.spawn,
        requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
        argv: ['sh', '-c', 'cat; exit 17'],
        stdin: Buffer.from('hello-posix'),
        signal: new AbortController().signal,
        allowSudoKillFallback: false,
      });
      expect(normal.termination).toEqual({ observed: { kind: 'exit', exitCode: 17 }, requestedBy: { kind: 'none' } });
      expect(Buffer.from(normal.stdout).toString('utf8')).toBe('hello-posix');

      // 2. Grandchild process-group kill on stdin EOF -> 0 orphans + typed cancelled
      const abortController = new AbortController();
      const cancelCarrier = createNonPtyCarrierSpawn({ env, forceShell: join(binDir, 'sh') });
      const pidFile = join(dir, 'grandchild.pid');
      const running = runMachineProvisionerPosixCommandWithEofLifetime({
        spawn: cancelCarrier.spawn,
        requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
        argv: ['sh', '-s'],
        stdin: Buffer.from(`(sleep 30 & echo $! > '${pidFile}'; wait)\n`),
        signal: abortController.signal,
        allowSudoKillFallback: false,
        cancelledMessage: 'SSH command execution was cancelled',
      });
      let grandchildPid = 0;
      await expect.poll(async () => {
        const raw = await readFile(pidFile, 'utf8').catch(() => '');
        grandchildPid = Number.parseInt(raw.trim(), 10);
        return Number.isInteger(grandchildPid) && grandchildPid > 0;
      }, { timeout: 5_000 }).toBe(true);
      cleanup.push(async () => { try { process.kill(grandchildPid, 'SIGKILL'); } catch {} });

      abortController.abort();
      await expect(running).rejects.toMatchObject({ code: 'cancelled', message: 'SSH command execution was cancelled' });
      await expect.poll(() => {
        try { process.kill(grandchildPid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
      }, { timeout: 5_000 }).toBe(false);
    },
  );

  it('maps timeoutMs to requestedBy timeout and returns raw results on network drop instead of cancelled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guest-shell-timeout-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const pidFile = join(dir, 'timeout.pid');
    const timeoutCarrier = createNonPtyCarrierSpawn();
    const timeoutResult = await runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: timeoutCarrier.spawn,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['sh', '-s'],
      stdin: Buffer.from(`sleep 30 & echo $! > '${pidFile}'; wait\n`),
      timeoutMs: 150,
      signal: new AbortController().signal,
      allowSudoKillFallback: false,
    });
    expect(timeoutResult.termination.requestedBy).toEqual({ kind: 'timeout' });
    const rawPid = await readFile(pidFile, 'utf8').catch(() => '');
    const pid = Number.parseInt(rawPid.trim(), 10);
    if (Number.isInteger(pid) && pid > 0) {
      cleanup.push(async () => { try { process.kill(pid, 'SIGKILL'); } catch {} });
      await expect.poll(() => {
        try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
      }, { timeout: 5_000 }).toBe(false);
    }

    const dropCarrier = createNonPtyCarrierSpawn({ simulateNetworkDropExit: 255 });
    const dropResult = await runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: dropCarrier.spawn,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['sleep', '30'],
      signal: new AbortController().signal,
      allowSudoKillFallback: false,
    });
    expect(dropResult.termination).toEqual({ observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } });
  });

  it.skipIf(process.platform === 'win32')('finishes cancellation through sudo when some group members may run as another user', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'guest-shell-sudo-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const ready = join(dir, 'ready');
    const signals = join(dir, 'sudo-signals');
    const sudo = join(dir, 'sudo');
    // Replace the privilege boundary. Ordinary kill succeeds for local group members
    // and cannot establish that the group under a different UID was signalled.
    await writeFile(sudo, `#!/bin/sh\nprintf '%s\\n' "$4" >> ${quoteMachineProvisionerShellArgument(signals)}\nshift 2\nexec "$@"\n`);
    await chmod(sudo, 0o755);
    const carrier = createNonPtyCarrierSpawn({ env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` } });
    const controller = new AbortController();
    const running = runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: carrier.spawn,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['sh', '-c', 'touch "$1"; exec sleep 30', 'sh', ready],
      signal: controller.signal,
      mixedUserProcessGroup: true,
    });
    try {
      await expect.poll(async () => await stat(ready).then(() => true, () => false), { timeout: 5_000 }).toBe(true);
    } finally {
      controller.abort();
      await expect(running).rejects.toMatchObject({ code: 'cancelled' });
    }
    await expect(readFile(signals, 'utf8')).resolves.toContain('-KILL');
  });

  it('returns the real carrier exit code and stderr when stdin write fails with EPIPE or wrapped ERR_STREAM_DESTROYED', async () => {
    const authFailureResult: PluginProcessResult = {
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('Permission denied (publickey).\n'),
      stdoutTruncated: false,
      stderrTruncated: false,
      termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
    };
    const writeErrors = [
      Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
      new Error('stdin closed', { cause: Object.assign(new Error('stream destroyed'), { code: 'ERR_STREAM_DESTROYED' }) }),
    ];

    for (const writeError of writeErrors) {
      const spawnFastExit: NonNullable<ExecService['spawn']> = async () => ({
        write: async () => { throw writeError; },
        closeStdin: async () => {},
        waitForExit: async () => authFailureResult.termination,
        wait: async () => authFailureResult,
        onOutput: () => ({ [Symbol.dispose]() {} }),
        dispose: async () => {},
      }) as unknown as PluginProcessHandle;

      const result = await runMachineProvisionerPosixCommandWithEofLifetime({
        spawn: spawnFastExit,
        requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
        argv: ['uname', '-s'],
        signal: new AbortController().signal,
      });

      expect(result.termination).toEqual({ observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } });
      expect(Buffer.from(result.stderr).toString('utf8')).toBe('Permission denied (publickey).\n');
    }
  });

  it('never lets a failing handle.dispose() replace a settled result or typed cancelled error', async () => {
    const okResult: PluginProcessResult = {
      stdout: Buffer.from('ok\n'),
      stderr: Buffer.alloc(0),
      stdoutTruncated: false,
      stderrTruncated: false,
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
    };
    const spawnOkDisposeFail: NonNullable<ExecService['spawn']> = async () => ({
      write: async () => {},
      closeStdin: async () => {},
      waitForExit: async () => okResult.termination,
      wait: async () => okResult,
      onOutput: () => ({ [Symbol.dispose]() {} }),
      dispose: async () => { throw new Error('dispose transport error'); },
    }) as unknown as PluginProcessHandle;

    const result = await runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: spawnOkDisposeFail,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['echo', 'ok'],
      signal: new AbortController().signal,
    });
    expect(result).toEqual(okResult);

    const abortController = new AbortController();
    const abortTermination: PluginProcessResult['termination'] = {
      observed: { kind: 'exit', exitCode: 143 },
      requestedBy: { kind: 'abort' },
    };
    const spawnCancelDisposeFail: NonNullable<ExecService['spawn']> = async () => ({
      write: async () => { abortController.abort(); },
      closeStdin: async () => {},
      waitForExit: async () => abortTermination,
      wait: async () => ({
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        stdoutTruncated: false,
        stderrTruncated: false,
        termination: abortTermination,
      }),
      onOutput: () => ({ [Symbol.dispose]() {} }),
      dispose: async () => { throw new Error('dispose transport error'); },
    }) as unknown as PluginProcessHandle;

    await expect(runMachineProvisionerPosixCommandWithEofLifetime({
      spawn: spawnCancelDisposeFail,
      requestForArgv: args => ({ executable: { kind: 'systemTool', id: 'ssh-client' }, args }),
      argv: ['sleep', '30'],
      signal: abortController.signal,
      cancelledMessage: 'SSH command execution was cancelled',
    })).rejects.toMatchObject({ code: 'cancelled', message: 'SSH command execution was cancelled' });
  });
});
