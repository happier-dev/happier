import { access, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';

import { execFileWithDeadline, resolveWindowsCommandOnPath } from '../process/index.js';
import {
  resolveRelayAccessCommandTimeoutMs,
} from '../relayAccess/deadline.js';
import type { RelayAccessDeadlineV1 } from '../relayAccess/types.js';
import { TailscaleCommandError } from './commandError.js';
import {
  extractTailscaleServeHttpsUrl,
  tailscaleServeHttpsUrlForInternalServerUrlFromStatus,
  tailscaleServeHttpsUrlForOwnedConfigFromStatus,
} from './serveStatus.js';
import {
  isTailscaleDaemonStoppedOutput,
  isTailscaleDaemonUnreachableOutput,
  parseTailscaleStatusJson,
  parseTailscaleCurrentProfileId,
  tailscaleStatusSnapshotForUnreachableDaemon,
  type TailscaleStatusSnapshot,
} from './statusSnapshot.js';

export { TailscaleCommandError, type TailscaleCommandFailure } from './commandError.js';

export type TailscaleCommandResult = Readonly<{
  command: string;
  args: ReadonlyArray<string>;
  exitCode: number;
  stdout: string;
  stderr: string;
}>;

export type TailscaleCommandRequest = Readonly<{
  command: string;
  args: ReadonlyArray<string>;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

export type TailscaleCommandRunner = (request: TailscaleCommandRequest) => Promise<TailscaleCommandResult>;

export type ResolveTailscaleCommandOnPath = (
  command: string,
  env: NodeJS.ProcessEnv,
) => Promise<string | null> | string | null;

type ResolveTailscaleBinDeps = Readonly<{
  resolveCommandOnPath?: ResolveTailscaleCommandOnPath;
  isExecutable?: (path: string) => Promise<boolean> | boolean;
}>;

type ResolveTailscaleBinParams = Readonly<{
  env?: NodeJS.ProcessEnv;
}>;

type RunTailscaleDeps = ResolveTailscaleBinDeps &
  Readonly<{
    resolveTailscaleBin?: (params: ResolveTailscaleBinParams) => Promise<string> | string;
    runCommand?: TailscaleCommandRunner;
    readNetworkInterfaces?: () => Parameters<typeof parseTailscaleStatusJson>[1];
    readLocalProcessNames?: () => Promise<readonly string[] | null>;
  }>;

type RunTailscaleParams = Readonly<{
  env?: NodeJS.ProcessEnv;
  tailscaleBin?: string;
  socketPath?: string;
  timeoutMs?: number;
  deadline?: RelayAccessDeadlineV1;
  signal?: AbortSignal;
}>;

export type RunTailscaleServeEnableParams = RunTailscaleParams &
  Readonly<{
    upstreamUrl: string;
    servePath?: string;
    httpsPort?: number;
  }>;

export type RunTailscaleServeDisableParams = RunTailscaleParams &
  Readonly<{
    servePath?: string;
    httpsPort?: number;
  }>;

export type RunTailscaleServeEnableResult = Readonly<{
  approvalUrl: string | null;
  httpsUrl: string | null;
  rawStatus: string;
}>;

export type RunTailscaleFunnelEnableParams = RunTailscaleParams &
  Readonly<{
    upstreamUrl: string;
    servePath?: string;
    httpsPort?: number;
  }>;

export type RunTailscaleLoginResult = Readonly<{
  usedQr: boolean;
  result: TailscaleCommandResult;
  actionUrl: string | null;
}>;

const TAILSCALE_CLI_ENV_KEYS = ['HAPPIER_TAILSCALE_BIN', 'HAPPIER_STACK_TAILSCALE_BIN'] as const;
const MACOS_TAILSCALE_CLI_PATHS = [
  '/Applications/Tailscale.app/Contents/MacOS/tailscale',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
] as const;

function normalizeTimeoutMs(value: unknown, defaultMs: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return defaultMs;
  if (numeric <= 0) return 0;
  return Math.trunc(numeric);
}

function normalizeServeHttpsPort(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 443;
  const normalized = Math.trunc(numeric);
  return normalized > 0 ? normalized : 443;
}

export function sanitizeTailscaleEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized = { ...env };
  delete sanitized.XPC_SERVICE_NAME;
  return sanitized;
}

async function isExecutablePath(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveCommandOnPath(command: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const name = String(command ?? '').trim();
  if (!name) return null;

  if (process.platform === 'win32') {
    return resolveWindowsCommandOnPath(name, env) ?? null;
  }

  const pathEntries = String(env.PATH ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const dir of pathEntries) {
    const candidate = join(dir, name);
    if (await isExecutablePath(candidate)) {
      return candidate;
    }
  }

  return null;
}

export async function resolveTailscaleBin(
  params: ResolveTailscaleBinParams = {},
  deps: ResolveTailscaleBinDeps = {},
): Promise<string> {
  const env = sanitizeTailscaleEnv(params.env ?? process.env);

  for (const key of TAILSCALE_CLI_ENV_KEYS) {
    const explicit = String(env[key] ?? '').trim();
    if (explicit) {
      return explicit;
    }
  }

  const resolvedOnPath = await (deps.resolveCommandOnPath ?? resolveCommandOnPath)('tailscale', env);
  if (resolvedOnPath) {
    return resolvedOnPath;
  }

  if (!deps.resolveCommandOnPath) {
    for (const candidate of MACOS_TAILSCALE_CLI_PATHS) {
      if (await (deps.isExecutable ?? isExecutablePath)(candidate)) {
        return candidate;
      }
    }
  }

  throw Object.assign(new Error(
    `[tailscale] CLI not found. Install Tailscale, put 'tailscale' on PATH, or set ${TAILSCALE_CLI_ENV_KEYS[0]}.`,
  ), { code: 'ENOENT' });
}

const runCommand: TailscaleCommandRunner = async (request) => {
  const timeoutMs = normalizeTimeoutMs(request.timeoutMs, 750);
  const env = sanitizeTailscaleEnv(request.env ?? process.env);
  const command = String(request.command ?? '').trim();
  const args = Array.isArray(request.args) ? request.args.map((value) => String(value)) : [];

  // The budget goes through `execFileWithDeadline`, not `child_process`'s own `timeout`. Every
  // caller here reads this command's OUTPUT as the answer, and the default budget is 750 ms on a
  // loop that stalls for seconds: a `timeout` kill destroys a completed `tailscale`'s buffered
  // output and still calls back with `code 0`, so `serve status` came back empty and
  // `resolveTailscaleTransferListenerState` published `configured: false` for a tailnet that was
  // in fact serving. Cutting the command short now rejects, which that caller already renders as
  // unavailable rather than as a negative answer.
  try {
    const { stdout, stderr } = await execFileWithDeadline(command, args, {
      env,
      timeout: timeoutMs,
      ...(request.signal ? { signal: request.signal } : {}),
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return {
      command,
      args,
      exitCode: 0,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? ''),
    };
  } catch (error) {
    const exitCode = typeof (error as NodeJS.ErrnoException & { code?: number }).code === 'number'
      ? Number((error as NodeJS.ErrnoException & { code?: number }).code)
      : (error as NodeJS.ErrnoException & { status?: number }).status ?? 1;
    throw new TailscaleCommandError(
      error instanceof Error ? error.message : `tailscale command failed: ${String(error)}`,
      {
        command,
        args,
        exitCode,
        stdout: String((error as { stdout?: unknown } | null)?.stdout ?? ''),
        stderr: String((error as { stderr?: unknown } | null)?.stderr ?? ''),
      },
      { cause: error },
    );
  }
};

function resolveCommandRunner(deps: RunTailscaleDeps): TailscaleCommandRunner {
  return async request => {
    const result = await (deps.runCommand ?? runCommand)(request);
    // SSH/process adapters may return a non-zero result rather than reject it.
    if (result.exitCode !== 0) throw new TailscaleCommandError('Tailscale command failed.', result);
    return result;
  };
}

function ignoreUnavailableStatus(error: unknown): string {
  if (error instanceof TailscaleCommandError && error.failure) throw error;
  return '';
}

function collectOutput(result: Readonly<{ stdout?: string; stderr?: string }>): string {
  return [String(result.stdout ?? ''), String(result.stderr ?? '')].filter(Boolean).join('\n').trim();
}

function shouldFallbackFromQrLogin(error: unknown): boolean {
  const combined = error instanceof TailscaleCommandError
    ? collectOutput(error.result)
    : error instanceof Error
      ? error.message
      : String(error);
  const normalized = combined.toLowerCase();
  return normalized.includes('--qr') && (
    normalized.includes('flag provided but not defined') ||
    normalized.includes('unknown flag') ||
    normalized.includes('unknown shorthand flag')
  );
}

function normalizeHttpsUrlWithNoCredentials(raw: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function extractTailscaleLoginActionUrl(text: string): string | null {
  const match = String(text ?? '').match(/https:\/\/login\.tailscale\.com\/\S+/i);
  if (!match) return null;

  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'login.tailscale.com') {
      return null;
    }
    return normalizeHttpsUrlWithNoCredentials(parsed.toString());
  } catch {
    return null;
  }
}

export function extractTailscaleServeApprovalUrl(text: string): string | null {
  const match = String(text ?? '').match(/https:\/\/login\.tailscale\.com\/f\/serve\?\S+/i);
  if (!match) return null;

  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'login.tailscale.com') {
      return null;
    }
    if (parsed.pathname !== '/f/serve' || !parsed.searchParams.get('node')) {
      return null;
    }
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

async function resolveCommand(params: RunTailscaleParams, deps: RunTailscaleDeps): Promise<string> {
  const explicit = String(params.tailscaleBin ?? '').trim();
  if (explicit) return explicit;
  if (deps.resolveTailscaleBin) {
    return await deps.resolveTailscaleBin({ env: params.env ?? process.env });
  }
  return await resolveTailscaleBin({ env: params.env ?? process.env }, deps);
}

async function runTextCommand(
  params: RunTailscaleParams & Readonly<{ args: ReadonlyArray<string> }>,
  deps: RunTailscaleDeps = {},
): Promise<string> {
  const command = await resolveCommand(params, deps);
  const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 750);
  const result = await resolveCommandRunner(deps)({
    command,
    args: tailscaleCommandArgs(params, params.args),
    env: sanitizeTailscaleEnv(params.env ?? process.env),
    timeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });
  return String(result.stdout ?? '');
}

function resolveTailscaleCommandTimeoutMs(params: RunTailscaleParams, defaultTimeoutMs: number): number {
  return resolveRelayAccessCommandTimeoutMs({
    deadline: params.deadline,
    timeoutMs: params.timeoutMs,
    defaultTimeoutMs,
  });
}

function resolveTailscaleCommandSignal(params: RunTailscaleParams): AbortSignal | undefined {
  return params.signal ?? params.deadline?.signal;
}

function tailscaleCommandArgs(params: RunTailscaleParams, args: readonly string[]): readonly string[] {
  if (params.socketPath === undefined) return args;
  if (params.socketPath.length === 0 || params.socketPath.includes('\0')) throw new TypeError('Invalid tailscaled socket path');
  return [`--socket=${params.socketPath}`, ...args];
}

/** Read only OperatorUser from native prefs; login and Running never grant mutation authority. */
export async function runTailscaleOperatorObservation(
  params: RunTailscaleParams & Readonly<{ daemonUsername: string | null }>,
  deps: RunTailscaleDeps = {},
): Promise<MachineAdminAccessObservationV1['tailscaledOperator']> {
  const signal = resolveTailscaleCommandSignal(params);
  signal?.throwIfAborted();
  if (!params.daemonUsername) return { authorization: 'unknown' };
  try {
    const command = await resolveCommand(params, deps);
    const result = await resolveCommandRunner(deps)({ command,
      args: tailscaleCommandArgs(params, ['debug', 'prefs']), env: sanitizeTailscaleEnv(params.env ?? process.env),
      timeoutMs: resolveTailscaleCommandTimeoutMs(params, 750), ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    if (result.exitCode !== 0) return { authorization: 'unknown' };
    const prefs: unknown = JSON.parse(result.stdout);
    if (typeof prefs !== 'object' || prefs === null || Array.isArray(prefs)
      || !('OperatorUser' in prefs) || typeof prefs.OperatorUser !== 'string') return { authorization: 'unknown' };
    return { authorization: prefs.OperatorUser === params.daemonUsername ? 'allowed' : 'denied' };
  } catch {
    signal?.throwIfAborted();
    return { authorization: 'unknown' };
  }
}

export async function runTailscaleVersion(params: RunTailscaleParams = {}, deps: RunTailscaleDeps = {}): Promise<string> {
  return await runTextCommand({ ...params, args: ['version'] }, deps);
}

export async function runTailscaleStatus(
  params: RunTailscaleParams & Readonly<{ json?: boolean }> = {},
  deps: RunTailscaleDeps = {},
): Promise<string> {
  return await runTextCommand({ ...params, args: ['status', ...(params.json ? ['--json'] : [])] }, deps);
}

type TailscaleLocalApiContainment = 'protected' | 'local_admin_api_accessible' | 'local_admin_api_containment_unavailable';

/** Qualify the same default LocalAPI endpoint the Linux CLI uses for membership. */
export function readTailscaleLocalApiContainment(params: RunTailscaleParams, deps: RunTailscaleDeps): Promise<TailscaleLocalApiContainment>;
export function readTailscaleLocalApiContainment(params: RunTailscaleParams, deps: RunTailscaleDeps,
  allowAbsent: true): Promise<TailscaleLocalApiContainment | 'absent'>;
export async function readTailscaleLocalApiContainment(
  params: RunTailscaleParams, deps: RunTailscaleDeps, allowAbsent = false,
): Promise<TailscaleLocalApiContainment | 'absent'> {
  const unavailable = 'local_admin_api_containment_unavailable';
  const directory = '/run/tailscale';
  const socket = join(directory, 'tailscaled.sock');
  if (params.socketPath && params.socketPath !== socket) return unavailable;
  const signal = resolveTailscaleCommandSignal(params);
  signal?.throwIfAborted();
  if (allowAbsent) {
    try {
      const endpoint = await lstat(socket);
      signal?.throwIfAborted();
      if (!endpoint.isSocket()) return unavailable;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') return unavailable;

      // The daemon can run outside the default socket directory and the CLI
      // can be outside PATH. Check the host census before inferring absence.
      let tailscaleBin: string;
      try {
        tailscaleBin = await resolveCommand(params, deps);
      } catch (lookupError) {
        signal?.throwIfAborted();
        if (!(lookupError instanceof Error) || (lookupError as NodeJS.ErrnoException).code !== 'ENOENT') return unavailable;
        const names = await deps.readLocalProcessNames?.();
        signal?.throwIfAborted();
        return names && !names.includes('tailscaled') ? 'absent' : unavailable;
      }
      try {
        signal?.throwIfAborted();
        await runTailscaleStatus({ ...params, tailscaleBin, json: true }, deps);
        signal?.throwIfAborted();
        return unavailable;
      } catch (statusError) {
        signal?.throwIfAborted();
        const processError = statusError instanceof TailscaleCommandError ? statusError.cause : statusError;
        if (processError !== undefined && (!(processError instanceof Error)
          || !('code' in processError) || typeof processError.code !== 'number'
          || ('killed' in processError && processError.killed))) return unavailable;
        const stderr = statusError instanceof TailscaleCommandError
          ? statusError.result.stderr
          : statusError instanceof Error && 'stderr' in statusError ? String(statusError.stderr ?? '') : '';
        return isTailscaleDaemonStoppedOutput(stderr) ? 'absent' : unavailable;
      }
    }
  }
  try {
    // GNU ls marks a security context alone with '.', and an extended access
    // ACL with '+'. Mode bits alone do not prove containment with an ACL.
    const result = await resolveCommandRunner(deps)({
      command: '/usr/bin/ls', args: ['-ldn', '--', directory, socket],
      env: { ...sanitizeTailscaleEnv(params.env ?? process.env), LC_ALL: 'C' },
      timeoutMs: resolveTailscaleCommandTimeoutMs(params, 750), ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    if (result.exitCode !== 0) return unavailable;
    const [parent, endpoint, ...rest] = result.stdout.trim().split('\n').map(line => line.split(/\s+/));
    if (!parent || !endpoint || rest.length || !parent[0]?.startsWith('d') || !endpoint[0]?.startsWith('s')) return unavailable;
    if (parent[0][9] === 'x' && endpoint[0][8] === 'w') return 'local_admin_api_accessible';
    return (parent[0] === 'drwxr-x---' || parent[0] === 'drwxr-x---.') && parent[2] === '0' && parent[3] === String(process.getgid?.())
      && endpoint[2] === '0' ? 'protected' : unavailable;
  } catch {
    signal?.throwIfAborted();
    return unavailable;
  }
}

/** Demand-only native observation; this never switches or admits a profile. */
export async function runTailscaleCurrentProfileId(
  params: RunTailscaleParams = {},
  deps: RunTailscaleDeps = {},
): Promise<string | null> {
  const signal = resolveTailscaleCommandSignal(params);
  signal?.throwIfAborted();
  const output = await runTextCommand({ ...params, args: ['switch', '--list', '--json'] }, deps);
  signal?.throwIfAborted();
  return parseTailscaleCurrentProfileId(JSON.parse(output));
}

export async function runTailscaleStatusJson(
  params: RunTailscaleParams = {},
  deps: RunTailscaleDeps = {},
): Promise<TailscaleStatusSnapshot> {
  let raw: string;
  try {
    raw = await runTextCommand({ ...params, args: ['status', '--json'] }, deps);
  } catch (error) {
    // A stopped tailscaled makes `tailscale status --json` exit non-zero with no
    // JSON at all. That is a state the caller must render, not an exception it
    // must catch. Anything else — a missing binary above all — still throws, so
    // "not installed" stays distinguishable from "installed but not running".
    const output = error instanceof TailscaleCommandError
      ? collectOutput(error.result) || error.message
      : error instanceof Error
        ? error.message
        : String(error ?? '');
    if (isTailscaleDaemonUnreachableOutput(output)) {
      return tailscaleStatusSnapshotForUnreachableDaemon();
    }
    throw error;
  }
  // An injected command runner may execute over SSH. Its host's interfaces must
  // be supplied explicitly; controller-local addresses are not target evidence.
  let interfaces: Parameters<typeof parseTailscaleStatusJson>[1];
  try {
    interfaces = deps.readNetworkInterfaces ? deps.readNetworkInterfaces()
      : deps.runCommand ? undefined : networkInterfaces();
  } catch {
    // Membership remains readable when native scope cannot be inspected.
    interfaces = undefined;
  }
  return parseTailscaleStatusJson(raw, interfaces);
}

export async function runTailscaleLogin(params: RunTailscaleParams = {}, deps: RunTailscaleDeps = {}): Promise<RunTailscaleLoginResult> {
  const command = await resolveCommand(params, deps);
  const runner = resolveCommandRunner(deps);
  const env = sanitizeTailscaleEnv(params.env ?? process.env);

  try {
    const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 30_000);
    const result = await runner({
      command,
      args: tailscaleCommandArgs(params, ['login', '--qr']),
      env,
      timeoutMs,
      ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
    });
    return {
      usedQr: true,
      actionUrl: extractTailscaleLoginActionUrl(collectOutput(result)),
      result,
    };
  } catch (error) {
    if (!shouldFallbackFromQrLogin(error)) {
      throw error;
    }
  }

  const fallbackTimeoutMs = resolveTailscaleCommandTimeoutMs(params, 30_000);
  const fallbackResult = await runner({
    command,
    args: tailscaleCommandArgs(params, ['login']),
    env,
    timeoutMs: fallbackTimeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });

  return {
    usedQr: false,
    actionUrl: extractTailscaleLoginActionUrl(collectOutput(fallbackResult)),
    result: fallbackResult,
  };
}

export const TAILSCALE_UP_TIMEOUT_MS = 30_000;

export async function runTailscaleUp(
  params: RunTailscaleParams & Readonly<{ extraArgs?: ReadonlyArray<string> }> = {},
  deps: RunTailscaleDeps = {},
): Promise<TailscaleCommandResult> {
  const command = await resolveCommand(params, deps);
  const timeoutMs = resolveTailscaleCommandTimeoutMs(params, TAILSCALE_UP_TIMEOUT_MS);
  return await resolveCommandRunner(deps)({
    command,
    args: tailscaleCommandArgs(params, ['up', ...(params.extraArgs ?? [])]),
    env: sanitizeTailscaleEnv(params.env ?? process.env),
    timeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });
}

export async function runTailscaleDown(params: RunTailscaleParams = {}, deps: RunTailscaleDeps = {}): Promise<TailscaleCommandResult> {
  const command = await resolveCommand(params, deps);
  const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 15_000);
  return await resolveCommandRunner(deps)({
    command,
    args: tailscaleCommandArgs(params, ['down']),
    env: sanitizeTailscaleEnv(params.env ?? process.env),
    timeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });
}

export async function runTailscaleServeStatus(
  params: RunTailscaleParams & Readonly<{ json?: boolean }> = {},
  deps: RunTailscaleDeps = {},
): Promise<string> {
  return await runTextCommand({ ...params, args: ['serve', 'status', ...(params.json ? ['--json'] : [])] }, deps);
}

export async function runTailscaleFunnelStatus(
  params: RunTailscaleParams = {},
  deps: RunTailscaleDeps = {},
): Promise<string> {
  return await runTextCommand({ ...params, args: ['funnel', 'status'] }, deps);
}

export async function runTailscaleFunnelEnable(
  params: RunTailscaleFunnelEnableParams,
  deps: RunTailscaleDeps = {},
): Promise<RunTailscaleServeEnableResult> {
  const command = await resolveCommand(params, deps);
  const runner = resolveCommandRunner(deps);
  const env = sanitizeTailscaleEnv(params.env ?? process.env);
  const upstreamUrl = String(params.upstreamUrl ?? '').trim();
  const servePath = String(params.servePath ?? '/').trim() || '/';
  const httpsPort = normalizeServeHttpsPort(params.httpsPort);
  const args = ['funnel', '--bg'];
  if (params.httpsPort !== undefined || servePath !== '/') {
    args.push(`--https=${httpsPort}`);
    if (servePath !== '/') args.push(`--set-path=${servePath}`);
  }
  args.push(upstreamUrl);

  try {
    const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 30_000);
    await runner({
      command,
      args: tailscaleCommandArgs(params, args),
      env,
      timeoutMs,
      ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
    });
  } catch (error) {
    if (!(error instanceof TailscaleCommandError) || error.failure) {
      throw error;
    }

    const rawStatus = collectOutput(error.result);
    const approvalUrl = extractTailscaleServeApprovalUrl(rawStatus);
    if (approvalUrl) {
      return {
        approvalUrl,
        httpsUrl: null,
        rawStatus,
      };
    }
    throw error;
  }

  const status = await runTailscaleFunnelStatus(
    {
      env,
      tailscaleBin: command,
      socketPath: params.socketPath,
      timeoutMs: params.timeoutMs,
      deadline: params.deadline,
      signal: params.signal,
    },
    {
      runCommand: runner,
      resolveTailscaleBin: async () => command,
    },
  ).catch(ignoreUnavailableStatus);

  return {
    approvalUrl: null,
    httpsUrl: tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: status,
      internalServerUrl: upstreamUrl,
      servePath,
      httpsPort,
    }),
    rawStatus: status,
  };
}

export async function runTailscaleServeEnable(
  params: RunTailscaleServeEnableParams,
  deps: RunTailscaleDeps = {},
): Promise<RunTailscaleServeEnableResult> {
  const command = await resolveCommand(params, deps);
  const runner = resolveCommandRunner(deps);
  const env = sanitizeTailscaleEnv(params.env ?? process.env);
  const upstreamUrl = String(params.upstreamUrl ?? '').trim();
  const servePath = String(params.servePath ?? '/').trim() || '/';
  const httpsPort = normalizeServeHttpsPort(params.httpsPort);
  // Preserve compatibility with older `tailscale serve --bg <url>` while still supporting
  // pinned ports and paths when explicitly requested.
  const args = ['serve', '--bg'];
  const shouldPinPortOrPath = params.httpsPort !== undefined || servePath !== '/';
  if (shouldPinPortOrPath) {
    args.push(`--https=${httpsPort}`);
    if (servePath !== '/') {
      args.push(`--set-path=${servePath}`);
    }
  }
  args.push(upstreamUrl);

  try {
    const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 30_000);
    await runner({
      command,
      args: tailscaleCommandArgs(params, args),
      env,
      timeoutMs,
      ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
    });
  } catch (error) {
    if (!(error instanceof TailscaleCommandError) || error.failure) {
      throw error;
    }

    const rawStatus = collectOutput(error.result);
    const approvalUrl = extractTailscaleServeApprovalUrl(rawStatus);
    if (approvalUrl) {
      return {
        approvalUrl,
        httpsUrl: null,
        rawStatus,
      };
    }
    throw error;
  }

  const status = await runTailscaleServeStatus(
    {
      env,
      tailscaleBin: command,
      socketPath: params.socketPath,
      timeoutMs: params.timeoutMs,
      deadline: params.deadline,
      signal: params.signal,
    },
    {
      runCommand: runner,
      resolveTailscaleBin: async () => command,
    },
  ).catch(ignoreUnavailableStatus);

  return {
    approvalUrl: null,
    httpsUrl:
      tailscaleServeHttpsUrlForOwnedConfigFromStatus({
        serveStatusText: status,
        internalServerUrl: upstreamUrl,
        servePath,
        httpsPort,
      }),
    rawStatus: status,
  };
}

async function runTailscaleHttpsRouteDisable(
  kind: 'serve' | 'funnel',
  params: RunTailscaleServeDisableParams,
  deps: RunTailscaleDeps,
): Promise<void> {
  const command = await resolveCommand(params, deps);
  const runner = resolveCommandRunner(deps);
  const env = sanitizeTailscaleEnv(params.env ?? process.env);
  const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 15_000);
  const servePath = String(params.servePath ?? '/').trim() || '/';
  const httpsPort = normalizeServeHttpsPort(params.httpsPort);
  // Omitting --set-path removes every handler on this listener, including
  // foreign routes and the daemon's transfer route. Root must be explicit too.
  const args = [kind, `--https=${httpsPort}`, `--set-path=${servePath}`, 'off'];

  await runner({
    command,
    args: tailscaleCommandArgs(params, args),
    env,
    timeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });
}

export async function runTailscaleServeDisable(
  params: RunTailscaleServeDisableParams = {},
  deps: RunTailscaleDeps = {},
): Promise<void> {
  await runTailscaleHttpsRouteDisable('serve', params, deps);
}

export async function runTailscaleFunnelDisable(
  params: RunTailscaleServeDisableParams = {},
  deps: RunTailscaleDeps = {},
): Promise<void> {
  await runTailscaleHttpsRouteDisable('funnel', params, deps);
}

export async function runTailscaleServeReset(params: RunTailscaleParams = {}, deps: RunTailscaleDeps = {}): Promise<void> {
  const command = await resolveCommand(params, deps);
  const timeoutMs = resolveTailscaleCommandTimeoutMs(params, 15_000);
  await resolveCommandRunner(deps)({
    command,
    args: tailscaleCommandArgs(params, ['serve', 'reset']),
    env: sanitizeTailscaleEnv(params.env ?? process.env),
    timeoutMs,
    ...(resolveTailscaleCommandSignal(params) ? { signal: resolveTailscaleCommandSignal(params) } : {}),
  });
}
