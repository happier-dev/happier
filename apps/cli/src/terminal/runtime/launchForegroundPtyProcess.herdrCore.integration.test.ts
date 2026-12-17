import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { expect, it, vi } from 'vitest';

import { createHerdrCoreClient } from '@/integrations/herdrCore/client';

const binary = process.env.HAPPIER_TEST_HERDR_CORE_BIN;
const imported = (path: string) => JSON.stringify(pathToFileURL(resolve(path)).href);

it.skipIf(!binary || process.platform === 'win32')('relays a foreground Claude terminal and returns to a working shell on suspend and stop', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-core-'));
  const socketPath = join(directory, 'core.sock');
  const startupFile = join(directory, 'started.json');
  const completionFile = join(directory, 'native-exit-confirmed');
  const appControlFile = join(directory, 'app-control.json');
  const runnerPath = join(directory, 'runner.mjs');
  const nativePath = join(directory, 'native.cjs');
  const shellResult = join(directory, 'shell-result');
  const env = {
    ...process.env,
    HAPPIER_HOME_DIR: join(directory, 'happier'),
    HC_SESSION: 'happier-private-pty-test',
    HC_SOCKET: socketPath,
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_RUNTIME_DIR: join(directory, 'run'),
    XDG_STATE_HOME: join(directory, 'state'),
  };
  const runCore = (...args: string[]) => promisify(execFile)(binary!, args, { env, timeout: 10_000 });
  const client = createHerdrCoreClient({ socketPath, actionTimeoutMs: 5_000 });
  await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
  await writeFile(nativePath, String.raw`
    process.stdin.setRawMode(true);
    process.stdin.on('data', bytes => {
      const input = bytes.toString();
      for (const token of ['LOCAL_INPUT', 'APP_INPUT', 'RESUMED_INPUT']) {
        if (input.includes(token)) process.stdout.write('provider:' + token + '\r\n');
      }
    });
    process.stdout.write('\x1b]7501;state=working:app=claude-code\x07' + 'provider:READY\r\n');
  `);
  await writeFile(runnerPath, `
    import { writeFile } from 'node:fs/promises';
    import { createPtyTerminalHostAdapter } from ${imported('src/integrations/pty/adapter.ts')};
    import { createPythonPtyRelayProvider } from ${imported('src/integrations/pty/pythonPtyRelayProvider.ts')};
    import { parseAdoptedSessionName } from ${imported('src/integrations/herdrCore/sessionIdentity.ts')};
    import { resolveInheritedHerdrCoreRuntime } from ${imported('src/terminal/runtime/inheritedHerdrCoreRuntime.ts')};
    import { launchForegroundPtyProcess } from ${imported('src/terminal/runtime/launchForegroundPtyProcess.ts')};
    import { prepareOwnedTerminalSpawn } from ${imported('src/terminal/runtime/terminalLaunchSpec.ts')};

    const cwd = ${JSON.stringify(directory)};
    const flags = await resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: process.env });
    if (!flags?.herdrCore) throw new Error('Core pane admission failed');
    const placement = parseAdoptedSessionName(flags.herdrCore.sessionName);
    const handle = { kind: 'herdr_core', sessionName: flags.herdrCore.sessionName, attachmentId: flags.attachmentId };
    const ptyProvider = createPythonPtyRelayProvider();
    if (!ptyProvider) throw new Error('The live test requires Python 3 for the packaged POSIX PTY');
    const adapter = createPtyTerminalHostAdapter({ presentation: handle, ptyProvider });
    const spawn = await prepareOwnedTerminalSpawn({ command: process.execPath, args: [${JSON.stringify(nativePath)}],
      cwd, env: process.env, reportNativeSpawn: true, diagnostics: { sessionId: 'live-core', logsDir: cwd, sessionExitDir: cwd } });
    const pty = await launchForegroundPtyProcess({ adapter, handle, spawn, cwd, processGroup: placement.processGroup,
      terminalRootPid: placement.pid, deadline: Date.now() + 10_000, signal: new AbortController().signal });
    const control = adapter.createControlPort(handle);
    process.on('SIGUSR2', () => void (async () => {
      const before = await control.captureScreen();
      const input = await control.sendLiteralText('APP_INPUT');
      await writeFile(${JSON.stringify(appControlFile)}, JSON.stringify({ before, input }));
    })());
    let termination;
    process.on('SIGTERM', () => { termination = pty.terminate(); });
    await writeFile(${JSON.stringify(startupFile)}, JSON.stringify({ runnerPid: process.pid, nativePid: pty.nativeClientProcess.pid }));
    const exit = await pty.whenExited;
    if (!exit.nativeExited) throw new Error('Native terminal exit was not confirmed');
    if (!(await termination)?.nativeExited) throw new Error('Stop did not confirm the exact native exit');
    await writeFile(${JSON.stringify(completionFile)}, 'confirmed');
  `);

  let address: string | undefined;
  try {
    await runCore('server', 'start');
    await client.assertSupportedCore();
    const terminal = await client.run({ cwd: process.cwd(), argv: ['/bin/bash', '--noprofile', '--norc', '-i'], labels: {} });
    address = terminal.address;
    const view = (input: string) => client.writeInput(terminal, input);
    const waitForScreen = (line: string) => vi.waitFor(async () => {
      expect(await client.read(terminal.address)).toContain(line);
    }, { timeout: 5_000 });
    const shellArg = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await view(`HAPPIER_HOME_DIR=${shellArg(env.HAPPIER_HOME_DIR)} ${shellArg(process.execPath)} --import tsx ${shellArg(runnerPath)}\r`);
    const started = await vi.waitFor(async () => JSON.parse(await readFile(startupFile, 'utf8')) as { runnerPid: number; nativePid: number }, { timeout: 10_000 });
    await waitForScreen('provider:READY');
    await vi.waitFor(async () => expect((await client.get(terminal.address))?.status).toBe('working'));
    await view('LOCAL_INPUT');
    await waitForScreen('provider:LOCAL_INPUT');
    process.kill(started.runnerPid, 'SIGUSR2');
    const app = await vi.waitFor(async () => JSON.parse(await readFile(appControlFile, 'utf8')), { timeout: 5_000 });
    expect(app).toMatchObject({ before: { status: 'captured' }, input: { status: 'sent' } });
    await waitForScreen('provider:APP_INPUT');

    await view('\x1a');
    await waitForScreen('Stopped');
    await view(`printf suspended > ${shellArg(shellResult)}\r`);
    await vi.waitFor(async () => expect(await readFile(shellResult, 'utf8')).toBe('suspended'));
    await view('fg\r');
    await vi.waitFor(async () => expect((await client.get(terminal.address))?.foreground?.pid).toBe(started.runnerPid), { timeout: 5_000 });
    await view('RESUMED_INPUT');
    await waitForScreen('provider:RESUMED_INPUT');

    process.kill(started.runnerPid, 'SIGTERM');
    await vi.waitFor(async () => expect(await readFile(completionFile, 'utf8')).toBe('confirmed'), { timeout: 10_000 });
    await vi.waitFor(() => expect(() => process.kill(started.nativePid, 0)).toThrow(), { timeout: 10_000 });
    await vi.waitFor(async () => expect((await client.get(terminal.address))?.foreground?.pid).toBe(terminal.pid), { timeout: 5_000 });
    await view(`printf stopped > ${shellArg(shellResult)}\r`);
    await vi.waitFor(async () => expect(await readFile(shellResult, 'utf8')).toBe('stopped'));
  } finally {
    if (address) await client.close(address).catch(() => undefined);
    await runCore('server', 'stop').catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
