import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'node:child_process';

import {
  createTerminalHostDeadline,
  remainingTerminalHostDeadlineMs,
} from '../terminalHost/deadline';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { acquireZellijActionSlot } from './actionLimiter';

export type ZellijCommandResult = Readonly<{ exitCode: number; stdout: string; stderr: string }>;

export class ZellijActionTimeoutError extends Error {
  readonly action: string;

  constructor(action: string) {
    super(`zellij ${action} timed out`);
    this.name = 'ZellijActionTimeoutError';
    this.action = action;
  }
}

export function isZellijActionTimeoutError(error: unknown): error is ZellijActionTimeoutError {
  return error instanceof ZellijActionTimeoutError;
}

export type ZellijPane = Readonly<{
  id?: number | string;
  pane_id?: number | string;
  is_plugin?: boolean;
  is_focused?: boolean;
  is_held?: boolean;
  terminal_command?: string | null;
  exited?: boolean;
  exit_status?: number | null;
}>;

export type ZellijActionParams = Readonly<{
  zellijBinary: string;
  env: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
}>;

export type ZellijPaneActionParams = ZellijActionParams & Readonly<{ paneId: string }>;
export type ZellijTimeoutParams = Readonly<{ timeoutMs?: number }>;

export type ZellijActions = Readonly<{
  attachCreateBackground(params: ZellijActionParams & Readonly<{
    sessionName: string;
    cwd?: string;
    defaultShell?: string;
    layoutPath?: string;
  }> & ZellijTimeoutParams): Promise<ZellijCommandResult>;
  isSessionListed(params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams): Promise<boolean>;
  runCommand(params: ZellijActionParams & Readonly<{
    sessionName: string;
    cwd?: string;
    command: readonly string[];
  }> & ZellijTimeoutParams): Promise<ZellijCommandResult>;
  writeBytesChunked(params: ZellijPaneActionParams & Readonly<{
    text: string;
    chunkSize?: number;
  }> & ZellijTimeoutParams): Promise<void>;
  pasteText(params: ZellijPaneActionParams & Readonly<{
    text: string;
  }> & ZellijTimeoutParams): Promise<void>;
  sendEnter(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
  sendEscape(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
  closePane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
  listPanes(params: ZellijActionParams & ZellijTimeoutParams): Promise<ZellijPane[]>;
  dumpScreen(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<string>;
  killSession(params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams): Promise<ZellijCommandResult>;
}>;

export type ZellijAttachActions = Readonly<{
  attachForeground(params: ZellijActionParams & Readonly<{ sessionName: string }>): Promise<ZellijCommandResult>;
  focusPane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
}>;

export const DEFAULT_ZELLIJ_WRITE_BYTES_CHUNK_SIZE = 4096;
export const DEFAULT_ZELLIJ_ACTION_TIMEOUT_MS = 5_000;
export const ZELLIJ_ACTION_PASTE_SAFE_BYTES = {
  darwin: 300_000,
  linux: 65_536,
  win32: 16_384,
  fallback: 65_536,
} as const;
const ZELLIJ_TIMEOUT_KILL_GRACE_MS = 250;
const DEFAULT_ZELLIJ_ACTION_MAX_CONCURRENCY = 4;

function buildZellijEnv(params: ZellijActionParams): NodeJS.ProcessEnv {
  return buildScopedProcessEnv({
    baseEnv: sessionProcessEnvironment(),
    explicitEnv: params.env,
    unsetEnvKeys: params.unsetEnvKeys,
  });
}

function readZellijActionMaxConcurrency(): number {
  const parsed = Number.parseInt(process.env.HAPPIER_ZELLIJ_ACTION_MAX_CONCURRENCY ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ZELLIJ_ACTION_MAX_CONCURRENCY;
}

/**
 * Machine-wide admission control for zellij action clients. Each spawned client contends for one of
 * a bounded number of slots brokered on the filesystem under the shared socket directory, so every
 * runner process on the machine shares one cap (not N×cap per process) — the root fix for the
 * client storms that overloaded the zellij server and killed hosts in waves. The caller's deadline
 * spans BOTH the admission wait and the process execution, so a queued action fails fast with a
 * timeout instead of spawning a full-timeout client once it finally gets a slot.
 */
async function runZellij(
  params: ZellijActionParams,
  args: readonly string[],
  options?: Readonly<{ cwd?: string; timeoutMs?: number; action?: string }>,
): Promise<ZellijCommandResult> {
  const action = options?.action ?? args[0] ?? 'command';
  const timeoutError = () => new ZellijActionTimeoutError(action);
  if (options?.timeoutMs === 0) throw timeoutError();
  const deadline = createTerminalHostDeadline(options?.timeoutMs);
  const releaseSlot = await acquireZellijActionSlot({
    socketDir: params.env.ZELLIJ_SOCKET_DIR,
    maxConcurrency: readZellijActionMaxConcurrency(),
    deadlineMs: deadline,
    timeoutError,
  });
  try {
    const remainingTimeoutMs = remainingTerminalHostDeadlineMs(deadline);
    if (remainingTimeoutMs === 0) throw timeoutError();
    return await runZellijUnbounded(
      params,
      args,
      remainingTimeoutMs === undefined
        ? options
        : { ...options, timeoutMs: remainingTimeoutMs },
    );
  } finally {
    await releaseSlot();
  }
}

function runZellijUnbounded(
  params: ZellijActionParams,
  args: readonly string[],
  options?: Readonly<{ cwd?: string; timeoutMs?: number; action?: string }>,
): Promise<ZellijCommandResult> {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32';
    const child = spawn(params.zellijBinary, [...args], {
      cwd: options?.cwd,
      env: buildZellijEnv(params),
      detached,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = () => new ZellijActionTimeoutError(options?.action ?? args[0] ?? 'command');
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      callback();
    };
    timeoutHandle = options?.timeoutMs !== undefined && options.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          // Keep admission custody until the shared owner verifies cleanup or reports it incomplete.
          void terminateProcessTree(child, {
            graceMs: ZELLIJ_TIMEOUT_KILL_GRACE_MS,
            ownedProcessGroup: detached,
          }).then(
            () => finish(() => reject(timeoutError())),
            (error: unknown) => finish(() => reject(error)),
          );
        }, options.timeoutMs)
      : undefined;
    timeoutHandle?.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += stdoutDecoder.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += stderrDecoder.write(chunk);
    });
    child.on('error', (error) => {
      if (!timedOut) finish(() => reject(error));
    });
    child.on('close', (code) => {
      if (timedOut) return;
      finish(() => {
        resolve({
          exitCode: code ?? 1,
          stdout: stdout + stdoutDecoder.end(),
          stderr: stderr + stderrDecoder.end(),
        });
      });
    });
  });
}

function runZellijForeground(
  params: ZellijActionParams,
  args: readonly string[],
): Promise<ZellijCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.zellijBinary, [...args], {
      env: buildZellijEnv(params),
      shell: false,
      stdio: 'inherit',
      windowsHide: false,
    });
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callback();
    };
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => resolve({ exitCode: code ?? 1, stdout: '', stderr: '' })));
  });
}

async function requireSuccess(result: ZellijCommandResult, action: string): Promise<void> {
  if (result.exitCode !== 0) throw new Error(`zellij ${action} failed: ${result.stderr || result.stdout}`);
}

function splitUtf8CodePointChunks(text: string, chunkSize: number): Buffer[] {
  const normalizedChunkSize = Math.max(1, Math.trunc(chunkSize));
  const chunks: Buffer[] = [];
  let current: Buffer[] = [];
  let currentLength = 0;
  for (const codePoint of Array.from(text)) {
    const bytes = Buffer.from(codePoint, 'utf8');
    if (currentLength > 0 && currentLength + bytes.length > normalizedChunkSize) {
      chunks.push(Buffer.concat(current));
      current = [];
      currentLength = 0;
    }
    current.push(bytes);
    currentLength += bytes.length;
  }
  if (currentLength > 0) chunks.push(Buffer.concat(current));
  return chunks;
}

export async function attachCreateBackground(
  params: ZellijActionParams & Readonly<{ sessionName: string; cwd?: string; defaultShell?: string; layoutPath?: string }> & ZellijTimeoutParams,
): Promise<ZellijCommandResult> {
  const args = ['attach', '--create-background', ...(params.layoutPath ? ['--forget'] : []), params.sessionName];
  if (params.cwd || params.defaultShell || params.layoutPath) {
    args.push('options');
    if (params.cwd) args.push('--default-cwd', params.cwd);
    if (params.defaultShell) args.push('--default-shell', params.defaultShell);
    if (params.layoutPath) args.push('--default-layout', params.layoutPath);
  }
  return runZellij(params, args, { cwd: params.cwd, timeoutMs: params.timeoutMs, action: 'attach' });
}

export async function attachForeground(
  params: ZellijActionParams & Readonly<{ sessionName: string }>,
): Promise<ZellijCommandResult> {
  return await runZellijForeground(params, ['attach', params.sessionName]);
}

export async function isSessionListed(
  params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams,
): Promise<boolean> {
  const result = await runZellij(params, ['list-sessions', '--short'], {
    timeoutMs: params.timeoutMs, action: 'list-sessions',
  });
  return result.exitCode === 0 && result.stdout.split(/\r?\n/).includes(params.sessionName);
}

export async function runCommand(
  params: ZellijActionParams & Readonly<{ sessionName: string; cwd?: string; command: readonly string[] }> & ZellijTimeoutParams,
): Promise<ZellijCommandResult> {
  const args = ['-s', params.sessionName, 'run'];
  if (params.cwd) args.push('--cwd', params.cwd);
  args.push('--', ...params.command);
  return runZellij(params, args, { cwd: params.cwd, timeoutMs: params.timeoutMs, action: 'run' });
}

export async function writeBytesChunked(
  params: ZellijPaneActionParams & Readonly<{ text: string; chunkSize?: number }> & ZellijTimeoutParams,
): Promise<void> {
  const chunkSize = params.chunkSize ?? DEFAULT_ZELLIJ_WRITE_BYTES_CHUNK_SIZE;
  const deadline = createTerminalHostDeadline(params.timeoutMs);
  for (const chunk of splitUtf8CodePointChunks(params.text, chunkSize)) {
    const timeoutMs = remainingTerminalHostDeadlineMs(deadline);
    if (timeoutMs === 0) throw new ZellijActionTimeoutError('write');
    const result = await runZellij(params, [
      'action',
      'write',
      '--pane-id',
      params.paneId,
      ...Array.from(chunk).map((byte) => String(byte)),
    ], { timeoutMs, action: 'write' });
    await requireSuccess(result, 'write');
  }
}

export function resolveZellijActionPasteSafeBytes(platform: NodeJS.Platform = process.platform): number {
  if (platform === 'darwin') return ZELLIJ_ACTION_PASTE_SAFE_BYTES.darwin;
  if (platform === 'linux') return ZELLIJ_ACTION_PASTE_SAFE_BYTES.linux;
  if (platform === 'win32') return ZELLIJ_ACTION_PASTE_SAFE_BYTES.win32;
  return ZELLIJ_ACTION_PASTE_SAFE_BYTES.fallback;
}

export async function pasteText(
  params: ZellijPaneActionParams & Readonly<{ text: string }> & ZellijTimeoutParams,
): Promise<void> {
  if (params.timeoutMs === 0) throw new ZellijActionTimeoutError('paste');
  await requireSuccess(await runZellij(params, ['action', 'paste', '--pane-id', params.paneId, params.text], {
    timeoutMs: params.timeoutMs,
    action: 'paste',
  }), 'paste');
}

export async function sendEnter(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(await runZellij(params, ['action', 'send-keys', '--pane-id', params.paneId, 'Enter'], {
    timeoutMs: params.timeoutMs,
    action: 'send-keys',
  }), 'send-keys');
}

export async function sendEscape(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(await runZellij(params, ['action', 'send-keys', '--pane-id', params.paneId, 'Esc'], {
    timeoutMs: params.timeoutMs,
    action: 'send-keys',
  }), 'send-keys');
}

export async function focusPane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(
    await runZellij(
      params,
      ['action', 'focus-pane-id', params.paneId],
      params.timeoutMs !== undefined
        ? { timeoutMs: params.timeoutMs, action: 'focus-pane-id' }
        : { action: 'focus-pane-id' },
    ),
    'focus-pane-id',
  );
}

export async function closePane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(await runZellij(params, ['action', 'close-pane', '--pane-id', params.paneId], {
    timeoutMs: params.timeoutMs,
    action: 'close-pane',
  }), 'close-pane');
}

export async function listPanes(params: ZellijActionParams & ZellijTimeoutParams): Promise<ZellijPane[]> {
  const result = await runZellij(params, ['action', 'list-panes', '--json'], {
    timeoutMs: params.timeoutMs,
    action: 'list-panes',
  });
  await requireSuccess(result, 'list-panes');
  const parsed = JSON.parse(result.stdout) as unknown;
  if (!Array.isArray(parsed)) throw new Error('zellij list-panes returned non-array JSON');
  return parsed as ZellijPane[];
}

export async function dumpScreen(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<string> {
  // `--ansi` preserves SGR styling: dim (SGR 2) text is the only honest discriminator between a
  // Claude Code empty-composer suggestion placeholder and a real typed draft (ported S-8 / QA-B
  // F6). Consumers normalize/strip via the shared `controlCapture` owner, so plain-text behavior
  // is unchanged.
  const styled = await runZellij(params, ['action', 'dump-screen', '--ansi', '--pane-id', params.paneId], {
    timeoutMs: params.timeoutMs,
    action: 'dump-screen',
  });
  if (styled.exitCode === 0) return styled.stdout;
  // Older zellij builds reject `--ansi`; fall back to the plain dump (no styling info available).
  const plain = await runZellij(params, ['action', 'dump-screen', '--pane-id', params.paneId], {
    timeoutMs: params.timeoutMs,
    action: 'dump-screen',
  });
  await requireSuccess(plain, 'dump-screen');
  return plain.stdout;
}

export async function killSession(
  params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams,
): Promise<ZellijCommandResult> {
  return runZellij(params, ['kill-session', params.sessionName], {
    timeoutMs: params.timeoutMs,
    action: 'kill-session',
  });
}

export const defaultZellijActions: ZellijActions = {
  attachCreateBackground,
  isSessionListed,
  runCommand,
  writeBytesChunked,
  pasteText,
  sendEnter,
  sendEscape,
  closePane,
  listPanes,
  dumpScreen,
  killSession,
};

export const defaultZellijAttachActions: ZellijAttachActions = {
  attachForeground,
  focusPane,
};
