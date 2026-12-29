import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, fstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, type Socket } from 'node:net';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isatty } from 'node:tty';

import { AGENT_IDS } from '@happier-dev/agents/agent-ids';

import packageJson from '../../../package.json' with { type: 'json' };
import { hasAmbientCliApiTokenEnv } from '@/auth/cliApiTokenEnvironmentCore';
import { isHomeSelectionFlag } from '@/cli/commands/shared/argvFlags';
import { argvBeforeOptionTerminator, isRootPromptFlag } from '@/cli/processArgs';
import { DAEMON_CONTROL_TOKEN_HEADER, LEND_TERMINAL_PATH, LENT_TERMINAL_READY_PATH, resolveDaemonControlTimeoutMs } from '@/daemon/controlTokenHeader';
import { readLightweightDaemonStateSync, resolveLightweightDaemonStateLocation } from '@/daemon/lightweightLocalState';

import { onFrame, sendFrame, type BorrowerFrame, type LenderFrame, type LentCommand, type LentProgram } from './frames';

const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

function isPlainTerminalCommand(args: readonly string[]): boolean {
  return !argvBeforeOptionTerminator(args)
    .some(arg => arg === '--help' || arg === '-h' || arg === '--version' || arg === '-v' || arg === '--json' || arg === '--tmux');
}

/** The lists a person reads before starting or resuming an Agent. */
function listsSessionsOrMachines(args: readonly string[]): boolean {
  return isPlainTerminalCommand(args) && args[1] === 'list' && ['session', 'sessions', 'machine', 'machines'].includes(args[0] ?? '');
}

/** Commands that open an Agent in this terminal. */
function startsAgent(args: readonly string[]): boolean {
  if (!isPlainTerminalCommand(args)) return false;
  const root = args[0];
  return root === undefined || isRootPromptFlag(root) || root === 'resume' || (AGENT_IDS as readonly string[]).includes(root);
}

export function shouldShowAgentStartupProgress(args: readonly string[]): boolean {
  return startsAgent(args) && [0, 1, 2].every(fd => isatty(fd))
    && !argvBeforeOptionTerminator(args).some(arg => arg === '-p' || arg === '--print' || arg.startsWith('--prompt'));
}

/** One line at once in a person's terminal. Commands whose output another program reads stay as they are. */
export function announceAgentStart(args: readonly string[]): void {
  if (!shouldShowAgentStartupProgress(args)) return;
  process.stderr.write(`Starting ${args[0] === undefined || args[0] === 'resume' ? 'Happier' : args[0]}…\n`);
}

/** The terminal device all three standard streams belong to, or null. */
function readTerminalDevice(): string | null {
  const { rdev } = fstatSync(0);
  if (fstatSync(1).rdev !== rdev || fstatSync(2).rdev !== rdev) return null;
  const directory = process.platform === 'linux' ? '/dev/pts' : '/dev';
  try {
    return readdirSync(directory)
      .filter(name => process.platform === 'linux' || name.startsWith('tty'))
      .map(name => join(directory, name))
      .find(path => { try { return statSync(path).rdev === rdev; } catch { return false; } }) ?? null;
  } catch {
    return null;
  }
}

type Service = Readonly<{ httpPort: number; controlToken: string }>;

/** This computer's running service, when it is the same version. */
function readService(location: Awaited<ReturnType<typeof resolveLightweightDaemonStateLocation>>): Service | null {
  const read = location && readLightweightDaemonStateSync(location);
  const state = read && read.ok ? read.state : null;
  if (!state?.httpPort || !state.controlToken || state.startedWithCliVersion !== packageJson.version) return null;
  return { httpPort: state.httpPort, controlToken: state.controlToken };
}

/**
 * Without a running service a typed Agent start waits for one that it starts after sign-in and settings. It starts
 * now instead, and what the command loads after that wait loads during it. Someone who still has to sign in, or a
 * command that names its own Home or token, settles that first.
 */
export async function startServiceAhead(args: readonly string[], start = startServiceAndLoadSessionStart): Promise<void> {
  if (!startsAgent(args) || ![0, 1, 2].every(fd => isatty(fd))) return;
  const location = await resolveLightweightDaemonStateLocation();
  if (readService(location)) return;
  if (!location || !existsSync(join(dirname(location.daemonStateFile), 'access.key'))) return;
  const { applyDaemonAutostartEnvForInvocation, shouldAutoStartDaemonAfterAuth } = await import('@/daemon/daemonAutostartPolicy');
  const env = { ...process.env };
  applyDaemonAutostartEnvForInvocation({ args: [...args], env });
  if (!shouldAutoStartDaemonAfterAuth({ env, isDaemonProcess: false, startedBy: 'terminal' })) return;
  if (hasAmbientCliApiTokenEnv(process.env) || argvBeforeOptionTerminator(args).some(isHomeSelectionFlag)) return;
  // The command asks for the service and loads this code itself, and reports what fails then.
  void start().catch(() => undefined);
}

async function startServiceAndLoadSessionStart(): Promise<void> {
  const { ensureDaemonRunningForSessionCommand } = await import('@/daemon/ensureDaemon');
  void ensureDaemonRunningForSessionCommand().catch(() => undefined);
  await (await import('@/agent/runtime/lifecycle/sessionRunnerPreload')).preloadSessionRunner();
  await (await import('@/agent/runtime/lifecycle/sessionRuntimePreload')).preloadSessionRuntime();
  await (await import('./commandPreload')).preloadTypedCommand();
}

function postToService(service: Service, path: string, input: Readonly<Record<string, string>>): Promise<number | undefined> {
  const body = JSON.stringify(input);
  return new Promise(resolve => {
    const outgoing = request({
      host: '127.0.0.1', port: service.httpPort, path, method: 'POST',
      signal: AbortSignal.timeout(resolveDaemonControlTimeoutMs(process.env)),
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), [DAEMON_CONTROL_TOKEN_HEADER]: service.controlToken },
    }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    outgoing.once('error', () => resolve(undefined));
    outgoing.end(body);
  });
}

/**
 * Runs this command line in a process of the running service that has the code loaded already, and
 * lends it this terminal. Programs that need the terminal start here, as children of the typed command.
 *
 * Returns the command's exit code, or null when nothing was started and the caller runs the command itself.
 */
export async function runOnWarmProcess(
  args: readonly string[],
  transport: 'relay' | 'device' = process.platform === 'win32' ? 'relay' : 'device',
): Promise<number | null> {
  if (!startsAgent(args) && !listsSessionsOrMachines(args)) return null;
  if (![0, 1, 2].every(fd => isatty(fd))) return null;
  const relayed = transport === 'relay';
  const tty = relayed ? null : readTerminalDevice();
  if (!relayed && tty === null) return null;
  const service = readService(await resolveLightweightDaemonStateLocation());
  if (!service) return null;
  let directory: string;
  try { directory = mkdtempSync(join(tmpdir(), 'happier-t-')); } catch { return null; }
  const server = createServer();
  const connected = new Promise<Socket>(resolve => server.once('connection', resolve));
  let removePipe: (() => Promise<void>) | undefined;
  try {
    let socketPath = join(directory, 's');
    try {
      if (process.platform === 'win32') {
        const [{ createOwnerOnlyLocalEndpoint }, { randomUUID }] = await Promise.all([
          import('@/utils/ipc/ownerOnlyLocalEndpoint'), import('node:crypto'),
        ]);
        const endpoint = createOwnerOnlyLocalEndpoint({
          endpointPath: `\\\\.\\pipe\\happier-session-target-lent-${randomUUID()}`,
          windowsPipePrefix: 'happier-session-target-',
          windowsWaitForPeerExit: true,
        });
        socketPath = endpoint.endpointPath;
        removePipe = () => endpoint.remove();
        await endpoint.listen(server);
      } else {
        // mkdtemp uses 0700 on Unix: the socket and exit file live in that directory.
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(socketPath, resolve);
        });
      }
    } catch { return null; }
    const admission = postToService(service, LEND_TERMINAL_PATH, { socketPath });
    const socket = await Promise.race([connected, admission.then(status => status === 200 ? connected : null)]);
    if (!socket) return null;
    const command: LentCommand = {
      args, cwd: process.cwd(), exitCodeFile: join(directory, 'exit'),
      env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      ...(tty === null ? { tty, terminal: { ...terminalSize(), colorDepth: process.stdout.getColorDepth() } } : { tty, umask: process.umask() }),
    };
    // The connected borrower settles the offer over the pipe, even if the HTTP reply is lost.
    return await lend(socket, command, () => { void postToService(service, LENT_TERMINAL_READY_PATH, {}); });
  } finally {
    server.close();
    // Cleanup cannot replace an admitted command's result.
    await removePipe?.().catch(() => undefined);
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* The command has settled. */ }
  }
}

function terminalSize() {
  const { columns, rows } = process.stdout;
  return { columns, rows };
}

function lend(socket: Socket, command: LentCommand, onReady: () => void): Promise<number | null> {
  const relayed = command.tty === null;
  const signals = process.platform === 'win32' ? ['SIGINT'] as const : FORWARDED_SIGNALS;
  const programs = new Set<ChildProcess>();
  let borrowerPid: number | null = null;
  let reportedReady = false;
  let codeWithoutOwn = 1;
  const forward = (signal: NodeJS.Signals): void => {
    if (relayed && signal === 'SIGINT' && programs.size > 0) return; // The console delivers it to the Agent.
    if (borrowerPid === null) return process.exit(128 + constants.signals[signal]);
    codeWithoutOwn = 128 + constants.signals[signal];
    if (relayed && signal === 'SIGINT') return sendFrame<LenderFrame>(socket, { type: 'interrupt' });
    try { process.kill(borrowerPid, signal); } catch { /* It has ended: its connection closes next. */ }
  };
  const resize = (): void => { sendFrame<LenderFrame>(socket, relayed ? { type: 'resize', size: terminalSize() } : { type: 'resize' }); };
  let inputMode = { reading: false, raw: false };
  const sendInput = (bytes: Buffer) => sendFrame<LenderFrame>(socket, { type: 'input', bytes: bytes.toString('base64') });
  const applyInputMode = (ownsInput = programs.size === 0 && !socket.destroyed) => {
    if (!relayed) return;
    const raw = ownsInput && inputMode.raw;
    if (process.stdin.isRaw !== raw) process.stdin.setRawMode(raw);
    process.stdin.off('data', sendInput);
    if (ownsInput && inputMode.reading) {
      process.stdin.on('data', sendInput);
      process.stdin.resume();
    } else process.stdin.pause();
  };
  const programEnded = (child: ChildProcess) => {
    programs.delete(child);
    applyInputMode();
  };
  const startProgram = (id: number, program: LentProgram): void => {
    // Release the console before the child can select its own input mode.
    applyInputMode(false);
    const child = spawn(program.command, [...program.args], {
      cwd: program.cwd, env: { ...program.env }, stdio: 'inherit',
      windowsHide: program.windowsHide, windowsVerbatimArguments: program.windowsVerbatimArguments,
    });
    programs.add(child);
    child.once('spawn', () => {
      sendFrame<LenderFrame>(socket, { type: 'program_started', id, pid: child.pid! });
      // The Agent runs: the service may start its next warm process without slowing this one.
      if (!reportedReady) onReady();
      reportedReady = true;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      programEnded(child);
      sendFrame<LenderFrame>(socket, { type: 'program_failed', id, message: error.message, ...(error.code ? { code: error.code } : {}) });
    });
    child.once('exit', (exitCode, signal) => {
      programEnded(child);
      sendFrame<LenderFrame>(socket, { type: 'program_exited', id, exitCode, signal });
    });
  };
  return new Promise(resolve => {
    onFrame<BorrowerFrame>(socket, frame => {
      if (frame.type === 'accepted') borrowerPid = frame.pid;
      else if (frame.type === 'start_program') startProgram(frame.id, frame.program);
      else if (frame.type === 'output' && relayed) process[frame.stream].write(Buffer.from(frame.bytes, 'base64'));
      else if (frame.type === 'input_mode' && relayed) {
        inputMode = frame;
        applyInputMode();
      }
    });
    for (const signal of signals) process.on(signal, forward);
    if (relayed) process.stdout.on('resize', resize);
    else process.on('SIGWINCH', resize);
    // The Windows pipe helper's accepted TCP socket permits half-close.
    if (relayed) socket.once('end', () => socket.end());
    socket.on('error', () => { /* The close that follows decides. */ });
    socket.once('close', () => {
      for (const signal of signals) process.removeListener(signal, forward);
      if (relayed) process.stdout.off('resize', resize);
      else process.removeListener('SIGWINCH', resize);
      if (relayed && programs.size === 0) applyInputMode();
      if (borrowerPid === null) return resolve(null);
      // The process that ran the command is gone, so nobody follows these programs any more.
      for (const child of programs) child.kill(process.platform === 'win32' ? 'SIGTERM' : 'SIGHUP');
      let exitCode = Number.NaN;
      try { exitCode = Number(readFileSync(command.exitCodeFile, 'utf8')); } catch { /* It ended without one. */ }
      const code = Number.isInteger(exitCode) ? exitCode : codeWithoutOwn;
      if (!relayed) return resolve(code);
      // A Windows console write is asynchronous. Let the displayed output finish before exiting.
      process.stdout.write('', () => process.stderr.write('', () => resolve(code)));
    });
    sendFrame<LenderFrame>(socket, { type: 'command', command });
  });
}
