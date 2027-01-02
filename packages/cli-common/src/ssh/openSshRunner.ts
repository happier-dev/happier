import { spawn, spawnSync } from 'node:child_process';
import type { OpenSshExecutionErrorCode } from '@happier-dev/protocol/ssh/commandFailure';

import {
  buildOpenScpCommand,
  buildOpenSshCommand,
  buildSshKeyscanInvocation,
  redactSshText,
  type OpenSshAuth,
  type OpenSshKnownHostsMode,
} from './openSshTransport.js';

export type OpenSshCommandResult = Readonly<{
  status: number;
  stdout: string;
  stderr: string;
}>;

export type { OpenSshExecutionErrorCode } from '@happier-dev/protocol/ssh/commandFailure';

export class OpenSshExecutionError extends Error {
  readonly code: OpenSshExecutionErrorCode;
  readonly status?: number;
  readonly stdoutPresent?: boolean;
  readonly stderrPresent?: boolean;

  constructor(
    code: OpenSshExecutionErrorCode,
    message: string,
    options: Readonly<{ status?: number; stdoutPresent?: boolean; stderrPresent?: boolean; cause?: unknown }> = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'OpenSshExecutionError';
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
    if (options.stdoutPresent !== undefined) this.stdoutPresent = options.stdoutPresent;
    if (options.stderrPresent !== undefined) this.stderrPresent = options.stderrPresent;
  }
}

const DEFAULT_OPEN_SSH_TIMEOUT_MS = 60_000;
const DEFAULT_OPEN_SSH_OUTPUT_LIMIT_BYTES = 1024 * 1024;
const DEFAULT_OPEN_SSH_INPUT_LIMIT_BYTES = 64 * 1024;

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && Number(value) > 0 ? Math.floor(Number(value)) : fallback;
}

export async function runOpenSshCommand(params: Readonly<{
  command: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** `null` leaves command completion to SSH, with cancellation through the supplied signal. */
  timeoutMs?: number | null;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  rejectOnNonZero?: boolean;
  errorPrefix: string;
  redactedLabel?: string;
  onStdoutChunk?: (text: string) => void;
  onStderrChunk?: (text: string) => void;
  includeStdoutInError?: boolean;
  filterStdout?: (stdout: string) => string;
  input?: string;
  maxInputBytes?: number;
  /** The command prints this line before its own output; what comes before it is left out. */
  outputStartLine?: string;
}>): Promise<OpenSshCommandResult> {
  const timeoutMs = params.timeoutMs === null
    ? null
    : normalizePositiveInteger(params.timeoutMs, DEFAULT_OPEN_SSH_TIMEOUT_MS);
  const maxStdoutBytes = normalizePositiveInteger(params.maxStdoutBytes, DEFAULT_OPEN_SSH_OUTPUT_LIMIT_BYTES);
  const maxStderrBytes = normalizePositiveInteger(params.maxStderrBytes, DEFAULT_OPEN_SSH_OUTPUT_LIMIT_BYTES);
  const maxInputBytes = normalizePositiveInteger(params.maxInputBytes, DEFAULT_OPEN_SSH_INPUT_LIMIT_BYTES);

  if (params.input !== undefined && Buffer.byteLength(params.input, 'utf8') > maxInputBytes) {
    throw new OpenSshExecutionError(
      'input_limit_exceeded',
      `${params.errorPrefix}: stdin exceeded the ${maxInputBytes}-byte input limit.`,
    );
  }

  if (params.signal?.aborted) {
    throw new OpenSshExecutionError('aborted', `${params.errorPrefix}: cancelled.`);
  }

  return await new Promise<OpenSshCommandResult>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let awaitingOutputStart = params.outputStartLine !== undefined;
    let stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(params.command, [...params.args], {
        stdio: [params.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(params.env ? { env: params.env } : {}),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      rejectPromise(new OpenSshExecutionError(
        'spawn_failed',
        `${params.errorPrefix}: ${redactSshText(detail || params.redactedLabel || params.command)}`,
      ));
      return;
    }

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      params.signal?.removeEventListener('abort', onAbort);
    };
    const kill = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // The process may already have exited. The terminal event remains authoritative.
      }
    };
    const observedOutput = () => ({
      stdoutPresent: stdoutBytes > 0 ? true : undefined,
      stderrPresent: stderrBytes > 0 ? true : undefined,
    });
    const rejectOnce = (code: OpenSshExecutionErrorCode, message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      kill();
      rejectPromise(new OpenSshExecutionError(code, message, observedOutput()));
    };
    const onAbort = () => {
      rejectOnce('aborted', `${params.errorPrefix}: cancelled.`);
    };
    const capture = (stream: 'stdout' | 'stderr', chunk: Buffer | string) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stream === 'stdout') {
        stdoutBytes += bytes.length;
        if (stdoutBytes > maxStdoutBytes) {
          rejectOnce(
            'output_limit_exceeded',
            `${params.errorPrefix}: stdout exceeded the ${maxStdoutBytes}-byte capture limit.`,
          );
          return;
        }
        stdoutChunks.push(bytes);
        if (!awaitingOutputStart) {
          params.onStdoutChunk?.(bytes.toString('utf8'));
          return;
        }
        const startLine = `${params.outputStartLine}\n`;
        const captured = Buffer.concat(stdoutChunks);
        const start = captured.indexOf(startLine);
        if (start < 0) return;
        awaitingOutputStart = false;
        const output = captured.subarray(start + startLine.length);
        stdoutChunks = [output];
        if (output.length > 0) params.onStdoutChunk?.(output.toString('utf8'));
        return;
      }
      stderrBytes += bytes.length;
      if (stderrBytes > maxStderrBytes) {
        rejectOnce(
          'output_limit_exceeded',
          `${params.errorPrefix}: stderr exceeded the ${maxStderrBytes}-byte capture limit.`,
        );
        return;
      }
      stderrChunks.push(bytes);
      params.onStderrChunk?.(bytes.toString('utf8'));
    };

    child.stdout?.on('data', (chunk: Buffer | string) => capture('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => capture('stderr', chunk));
    child.stdin?.on('error', () => {
      // An early remote exit may close the authenticated pipe before bounded
      // input is fully flushed. The child exit/error event remains the command
      // result authority; suppress only the Writable's otherwise-unhandled EPIPE.
    });
    if (params.input !== undefined) {
      child.stdin?.end(params.input);
    }
    child.once('error', (error) => {
      rejectOnce(
        'spawn_failed',
        `${params.errorPrefix}: ${redactSshText(error.message || params.redactedLabel || params.command)}`,
      );
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (typeof code !== 'number') {
        rejectPromise(new OpenSshExecutionError(
          'command_failed',
          `${params.errorPrefix}: process terminated${signal ? ` (${signal})` : ' without an exit status'}.`,
          observedOutput(),
        ));
        return;
      }
      const status = code;
      const capturedStdout = Buffer.concat(stdoutChunks).toString('utf8');
      // The command never started, so what the login printed is all there is to report.
      if (awaitingOutputStart && capturedStdout) params.onStdoutChunk?.(capturedStdout);
      const stdout = params.filterStdout?.(capturedStdout) ?? capturedStdout;
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (status !== 0 && params.rejectOnNonZero !== false) {
        const detail = stderr.trim() || (params.includeStdoutInError === false ? '' : stdout.trim());
        const redactedDetail = detail ? redactSshText(detail).trim() : '';
        rejectPromise(new OpenSshExecutionError(
          'command_failed',
          redactedDetail
            ? `${params.errorPrefix}: ${redactedDetail}`
            : `${params.errorPrefix}: ${params.redactedLabel ?? params.command}`,
          { status, stdoutPresent: Boolean(stdout.trim()), stderrPresent: Boolean(stderr.trim()) },
        ));
        return;
      }
      if (status !== 0) {
        resolvePromise({
          status,
          stdout: redactSshText(stdout),
          stderr: redactSshText(stderr),
        });
        return;
      }
      resolvePromise({ status, stdout, stderr });
    });

    params.signal?.addEventListener('abort', onAbort, { once: true });
    if (params.signal?.aborted) {
      onAbort();
      return;
    }
    if (timeoutMs !== null) {
      timeout = setTimeout(() => {
        rejectOnce(
          'timed_out',
          `${params.errorPrefix}: timed out after ${timeoutMs} ms.`,
        );
      }, timeoutMs);
    }
  });
}

const REMOTE_OUTPUT_START_LINE = 'happier_command_output';

export async function runOpenSshRemoteCommand(params: Readonly<{
  sshBin?: string;
  target: string;
  remoteCommand: readonly string[];
  sshConfigFile?: string;
  logLevel?: 'VERBOSE';
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  hostName?: string;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** `null` leaves command completion to SSH, with cancellation through the supplied signal. */
  timeoutMs?: number | null;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  rejectOnNonZero?: boolean;
  errorPrefix?: string;
  onStdoutChunk?: (text: string) => void;
  onStderrChunk?: (text: string) => void;
  includeStdoutInError?: boolean;
  filterStdout?: (stdout: string) => string;
  input?: string;
  maxInputBytes?: number;
}>): Promise<OpenSshCommandResult> {
  // `bash -lc` reads the person's login profile first, and that may print a welcome of its own.
  const [shell, shellOption, shellCommand] = params.remoteCommand;
  const readsLoginProfile = shell === 'bash' && shellOption === '-lc' && shellCommand !== undefined;
  const invocation = buildOpenSshCommand({
    sshBin: params.sshBin ?? 'ssh',
    target: params.target,
    // Two quoted words side by side reach bash as one command.
    remoteCommand: readsLoginProfile
      ? [shell, shellOption, `'echo ${REMOTE_OUTPUT_START_LINE}; '${shellCommand}`, ...params.remoteCommand.slice(3)]
      : params.remoteCommand,
    sshConfigFile: params.sshConfigFile,
    logLevel: params.logLevel,
    knownHostsPath: params.knownHostsPath,
    knownHostsMode: params.knownHostsMode,
    auth: params.auth,
    port: params.port,
    hostName: params.hostName,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
  });

  return await runOpenSshCommand({
    command: invocation.command,
    args: invocation.args,
    ...(params.env ? { env: { ...params.env, ...invocation.env } } : invocation.env ? { env: invocation.env } : {}),
    signal: params.signal,
    timeoutMs: params.timeoutMs,
    maxStdoutBytes: params.maxStdoutBytes,
    maxStderrBytes: params.maxStderrBytes,
    rejectOnNonZero: params.rejectOnNonZero,
    errorPrefix: params.errorPrefix ?? 'SSH command failed',
    redactedLabel: invocation.redactedLabel,
    onStdoutChunk: params.onStdoutChunk,
    onStderrChunk: params.onStderrChunk,
    includeStdoutInError: params.includeStdoutInError,
    filterStdout: params.filterStdout,
    input: params.input,
    maxInputBytes: params.maxInputBytes,
    ...(readsLoginProfile ? { outputStartLine: REMOTE_OUTPUT_START_LINE } : {}),
  });
}

export async function transferOpenSshFile(params: Readonly<{
  scpBin?: string;
  direction: 'upload' | 'download';
  target: string;
  localPath: string;
  remotePath: string;
  sshConfigFile?: string;
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  hostName?: string;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
  recursive?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number | null;
}>): Promise<void> {
  const invocation = buildOpenScpCommand({
    scpBin: params.scpBin ?? 'scp',
    target: params.target,
    localPath: params.localPath,
    remotePath: params.remotePath,
    direction: params.direction,
    recursive: params.recursive ?? false,
    sshConfigFile: params.sshConfigFile,
    knownHostsPath: params.knownHostsPath,
    knownHostsMode: params.knownHostsMode,
    auth: params.auth,
    port: params.port,
    hostName: params.hostName,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
  });
  await runOpenSshCommand({
    command: invocation.command,
    args: invocation.args,
    ...(invocation.env ? { env: invocation.env } : {}),
    signal: params.signal,
    timeoutMs: params.timeoutMs,
    errorPrefix: 'SCP transfer failed',
    redactedLabel: invocation.redactedLabel,
  });
}

function runCommandSync(params: Readonly<{
  command: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  errorPrefix: string;
  redactedLabel?: string;
}>): OpenSshCommandResult {
  const result = spawnSync(params.command, [...params.args], {
    encoding: 'utf8',
    windowsHide: true,
    ...(params.env ? { env: params.env } : {}),
  });

  if (result.error) {
    throw result.error;
  }

  const status = result.status ?? 1;
  const stdout = String(result.stdout ?? '');
  const stderr = String(result.stderr ?? '');

  if (status !== 0) {
    const detail = (stderr.trim() || stdout.trim());
    const redactedDetail = detail ? redactSshText(detail).trim() : '';
    throw new Error(
      redactedDetail
        ? `${params.errorPrefix}: ${redactedDetail}`
        : `${params.errorPrefix}: ${params.redactedLabel ?? params.command}`,
    );
  }

  return { status, stdout, stderr };
}

export function copyLocalDirectoryToRemoteSync(params: Readonly<{
  scpBin?: string;
  target: string;
  localPath: string;
  remotePath: string;
  sshConfigFile?: string;
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
  errorPrefix?: string;
}>): void {
  const invocation = buildOpenScpCommand({
    scpBin: params.scpBin ?? 'scp',
    target: params.target,
    localPath: params.localPath,
    remotePath: params.remotePath,
    sshConfigFile: params.sshConfigFile,
    knownHostsPath: params.knownHostsPath,
    knownHostsMode: params.knownHostsMode,
    auth: params.auth,
    port: params.port,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
  });

  runCommandSync({
    command: invocation.command,
    args: invocation.args,
    ...(invocation.env ? { env: invocation.env } : {}),
    errorPrefix: params.errorPrefix ?? 'SCP command failed',
    redactedLabel: invocation.redactedLabel,
  });
}

export function sshKeyscanSync(params: Readonly<{
  host: string;
  port?: number;
  timeoutSec?: number;
  keyType?: string;
  errorPrefix?: string;
}>): string {
  const invocation = buildSshKeyscanInvocation({
    host: params.host,
    port: params.port,
    timeoutSec: params.timeoutSec,
    keyType: params.keyType,
  });

  const result = runCommandSync({
    command: invocation.command,
    args: invocation.args,
    errorPrefix: params.errorPrefix ?? 'ssh-keyscan failed',
  });

  return result.stdout;
}
