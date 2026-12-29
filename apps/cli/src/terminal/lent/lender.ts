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
import { applyDaemonAutostartEnvForInvocation, shouldAutoStartDaemonAfterAuth } from '@/daemon/daemonAutostartPolicy';
import { readLightweightDaemonStateSync, resolveLightweightDaemonStateLocation } from '@/daemon/lightweightLocalState';

import { onFrame, sendFrame, type BorrowerFrame, type LenderFrame, type LentProgram } from './frames';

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
  // A console on Windows has no device another process can open.
  if (process.platform === 'win32' || ![0, 1, 2].every(fd => isatty(fd))) return null;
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
function readService(): Service | null {
  const location = resolveLightweightDaemonStateLocation();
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
export function startServiceAhead(args: readonly string[], start = startServiceAndLoadSessionStart): void {
  if (!startsAgent(args) || ![0, 1, 2].every(fd => isatty(fd)) || readService()) return;
  const location = resolveLightweightDaemonStateLocation();
  if (!location || !existsSync(join(dirname(location.daemonStateFile), 'access.key'))) return;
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

function postToService(service: Service, path: string, input: Readonly<Record<string, string>>): Promise<boolean> {
  const body = JSON.stringify(input);
  return new Promise(resolve => {
    const outgoing = request({
      host: '127.0.0.1', port: service.httpPort, path, method: 'POST',
      signal: AbortSignal.timeout(resolveDaemonControlTimeoutMs(process.env)),
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), [DAEMON_CONTROL_TOKEN_HEADER]: service.controlToken },
    }, response => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    outgoing.once('error', () => resolve(false));
    outgoing.end(body);
  });
}

/**
 * Runs this command line in a process of the running service that has the code loaded already, and
 * lends it this terminal: the warm process writes to the terminal itself, and every program it wants
 * in the terminal is started here, as a child of the command the person typed.
 *
 * Returns the command's exit code, or null when nothing was started and the caller runs the command itself.
 */
export async function runOnWarmProcess(args: readonly string[]): Promise<number | null> {
  if (!startsAgent(args) && !listsSessionsOrMachines(args)) return null;
  const tty = readTerminalDevice();
  if (tty === null) return null;
  const service = readService();
  if (!service) return null;
  // mkdtemp creates the directory for this user only (0700); the socket and the exit code live in it.
  let directory: string;
  try { directory = mkdtempSync(join(tmpdir(), 'happier-t-')); } catch { return null; }
  const exitCodeFile = join(directory, 'exit');
  const socketPath = join(directory, 's');
  const server = createServer();
  try {
    // A temporary folder with a long name leaves no room for a socket in it.
    const listening = await new Promise<boolean>(resolve => {
      server.once('error', () => resolve(false));
      server.listen(socketPath, () => resolve(true));
    });
    if (!listening) return null;
    const connected = new Promise<Socket>(resolve => server.once('connection', resolve));
    const socket = await Promise.race([connected, postToService(service, LEND_TERMINAL_PATH, { socketPath }).then(accepted => accepted ? connected : null)]);
    if (!socket) return null;
    return await lend(socket, { tty, args, exitCodeFile, onReady: () => { void postToService(service, LENT_TERMINAL_READY_PATH, {}); } });
  } finally {
    server.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function lend(socket: Socket, input: Readonly<{ tty: string; args: readonly string[]; exitCodeFile: string; onReady: () => void }>): Promise<number | null> {
  const programs = new Set<ChildProcess>();
  let borrowerPid: number | null = null;
  let reportedReady = false;
  let codeWithoutOwn = 1;
  const forward = (signal: NodeJS.Signals): void => {
    if (borrowerPid === null) return process.exit(128 + constants.signals[signal]);
    codeWithoutOwn = 128 + constants.signals[signal];
    try { process.kill(borrowerPid, signal); } catch { /* It has ended: its connection closes next. */ }
  };
  const resize = (): void => { sendFrame<LenderFrame>(socket, { type: 'resize' }); };
  const startProgram = (id: number, program: LentProgram): void => {
    const child = spawn(program.command, [...program.args], { cwd: program.cwd, env: { ...program.env }, stdio: 'inherit' });
    programs.add(child);
    child.once('spawn', () => {
      sendFrame<LenderFrame>(socket, { type: 'program_started', id, pid: child.pid! });
      // The Agent runs: the service may start its next warm process without slowing this one.
      if (!reportedReady) input.onReady();
      reportedReady = true;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      programs.delete(child);
      sendFrame<LenderFrame>(socket, { type: 'program_failed', id, message: error.message, ...(error.code ? { code: error.code } : {}) });
    });
    child.once('exit', (exitCode, signal) => {
      programs.delete(child);
      sendFrame<LenderFrame>(socket, { type: 'program_exited', id, exitCode, signal });
    });
  };
  return new Promise(resolve => {
    onFrame<BorrowerFrame>(socket, frame => {
      if (frame.type === 'accepted') borrowerPid = frame.pid;
      else if (frame.type === 'start_program') startProgram(frame.id, frame.program);
    });
    for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
    process.on('SIGWINCH', resize);
    socket.on('error', () => { /* The close that follows decides. */ });
    socket.once('close', () => {
      for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, forward);
      process.removeListener('SIGWINCH', resize);
      if (borrowerPid === null) return resolve(null);
      // The process that ran the command is gone, so nobody follows these programs any more.
      for (const child of programs) child.kill('SIGHUP');
      let exitCode = Number.NaN;
      try { exitCode = Number(readFileSync(input.exitCodeFile, 'utf8')); } catch { /* It ended without one. */ }
      resolve(Number.isInteger(exitCode) ? exitCode : codeWithoutOwn);
    });
    sendFrame<LenderFrame>(socket, { type: 'command', command: {
      args: input.args,
      env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      cwd: process.cwd(), umask: process.umask(), tty: input.tty, exitCodeFile: input.exitCodeFile,
    } });
  });
}
