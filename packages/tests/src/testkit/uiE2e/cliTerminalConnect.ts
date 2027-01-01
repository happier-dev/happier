import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';

import {
  resolveCliTestLaunchSpec,
  resolveCliTestLaunchSpecOrOverride,
  shouldUseCliSourceEntrypoint,
  type CliTestLaunchSpec,
} from '../process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../process/cliTestEnv';
import { withWorkspaceSourceRuntime } from '../process/tsxImportHook';
import {
  inspectOwnedProcess,
  registerProcessOwnershipLease,
  resolveProcessOwnershipLeasesDir,
  sweepProcessOwnershipLeases,
} from '../process/processOwnershipLease';
import { spawnLoggedProcess, type SpawnedProcess } from '../process/spawnProcess';
import { repoRootDir } from '../paths';
import { waitForRegexInFile } from '../waitForRegexInFile';
import { createServerUrlComparableKey } from '@happier-dev/protocol';
import { waitFor } from '../timing';
import { expandLoopbackBaseUrlCandidates } from '../network/loopbackBaseUrl';

const DEFAULT_TERMINAL_CONNECT_URL_TIMEOUT_MS = 180_000;
const TERMINAL_CONNECT_URL_PATTERN = /https?:\/\/[^\s)]+\/terminal\/connect#(?:key|v4)=[^\s]+/;
const TERMINAL_CONNECT_KEY_PATTERN = /([?#&](?:key|pairingSecret|v4)=)[^&\s]+/gu;
const TERMINAL_CONNECT_QR_ROW_PATTERN = /^.*[▀▄█].*$/gmu;

function redactTerminalConnectKeys(text: string): string {
  return text.replace(TERMINAL_CONNECT_KEY_PATTERN, '$1[redacted]')
    .replace(TERMINAL_CONNECT_QR_ROW_PATTERN, '[redacted QR row]');
}

function redactTerminalConnectError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(redactTerminalConnectKeys(message));
}

function extractHttpUrls(text: string): string[] {
  const out: string[] = [];
  const pattern = /\bhttps?:\/\/[^\s)]+/g;
  for (const match of text.matchAll(pattern)) {
    const url = match[0];
    if (!url) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function normalizeUrl(raw: string): string {
  return raw.replaceAll(/\u001b\[[0-9;]*m/g, '').trim().replace(/^[('"]+/, '').replace(/[)'".,]+$/, '');
}

function looksLikeCliTerminalConnectCommand(command: string): boolean {
  const normalized = command.replaceAll('\\', '/');
  return normalized.includes('auth login') && normalized.includes('--no-open');
}

function deriveServerIdFromUrl(url: string): string {
  const comparableKey = (() => {
    try {
      return createServerUrlComparableKey(url);
    } catch {
      return '';
    }
  })();
  const value = comparableKey || url;
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `env_${(h >>> 0).toString(16)}`;
}

async function ensureActiveServerSelection(params: Readonly<{
  cliHomeDir: string;
  serverUrl: string;
  webappUrl: string;
  homeConnectionDescriptor?: HomeConnectionDescriptorV1;
}>): Promise<void> {
  const serverId = deriveServerIdFromUrl(params.serverUrl);
  const settingsPath = resolvePath(params.cliHomeDir, 'settings.json');
  const raw = await readFile(settingsPath, 'utf8').catch(() => '');
  const parsed = raw ? JSON.parse(raw) as Record<string, unknown> : {};
  const currentActiveServerId = typeof parsed.activeServerId === 'string' ? parsed.activeServerId : '';
  const serversRecord =
    typeof parsed.servers === 'object' && parsed.servers !== null
      ? { ...(parsed.servers as Record<string, unknown>) }
      : {};
  if (!serversRecord[serverId]) {
    serversRecord[serverId] = {
      id: serverId,
      name: serverId,
      serverUrl: params.serverUrl,
      webappUrl: params.webappUrl,
      ...(params.homeConnectionDescriptor ? { homeConnectionDescriptor: params.homeConnectionDescriptor, homeConnectionDescriptorAuthority: 'exact' } : {}),
      createdAt: 0,
      updatedAt: Date.now(),
      lastUsedAt: Date.now(),
    };
  }
  if (currentActiveServerId === serverId) return;

  const nextSettings = {
    ...parsed,
    schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 6,
    activeServerId: serverId,
    servers: serversRecord,
  };
  await mkdir(resolvePath(params.cliHomeDir), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`, 'utf8');
}

export function resolveCliTerminalConnectOwnershipLeasesDir(rootDir: string = repoRootDir()): string {
  return resolveProcessOwnershipLeasesDir({ rootDir, leaseKind: 'cli-terminal-connect' });
}

function extractTerminalConnectUrl(text: string): string | null {
  for (const raw of extractHttpUrls(text)) {
    const cleaned = normalizeUrl(raw);
    if (!TERMINAL_CONNECT_URL_PATTERN.test(cleaned)) continue;
    return cleaned;
  }
  return null;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '[::1]' || normalized === '::1';
}

function normalizeTerminalConnectUrlForBrowser(params: Readonly<{
  connectUrl: string;
  webappUrl: string;
}>): string {
  try {
    const parsedConnectUrl = new URL(params.connectUrl);
    const parsedWebappUrl = new URL(params.webappUrl);
    if (
      isLoopbackHostname(parsedConnectUrl.hostname)
      && isLoopbackHostname(parsedWebappUrl.hostname)
      && parsedConnectUrl.hostname !== parsedWebappUrl.hostname
    ) {
      parsedConnectUrl.hostname = parsedWebappUrl.hostname;
      return parsedConnectUrl.toString();
    }
  } catch {
    return params.connectUrl;
  }
  return params.connectUrl;
}

function resolveTerminalConnectReadyTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = String(env.HAPPIER_E2E_CLI_TERMINAL_CONNECT_READY_TIMEOUT_MS ?? '').trim();
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 90_000;
}

function listTerminalConnectUrlReadyCandidates(connectUrl: string): string[] {
  return [...new Set([connectUrl, ...expandLoopbackBaseUrlCandidates(connectUrl)])];
}

async function waitForTerminalConnectUrlReady(connectUrl: string, env: NodeJS.ProcessEnv): Promise<string> {
  let readyUrl: string | null = null;
  const candidates = listTerminalConnectUrlReadyCandidates(connectUrl);

  await waitFor(async () => {
    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const response = await fetch(candidate, {
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          readyUrl = candidate;
          return true;
        }
        lastError = new Error(`terminal connect URL responded with HTTP ${response.status}: ${candidate}`);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    return false;
  }, {
    timeoutMs: resolveTerminalConnectReadyTimeoutMs(env),
    intervalMs: 250,
    context: 'terminal connect URL readiness',
  });

  return readyUrl ?? connectUrl;
}

async function readLogTail(path: string): Promise<string> {
  const raw = await readFile(path, 'utf8').catch(() => '');
  return raw.slice(-8_000);
}

async function describeCliLoginExit(proc: SpawnedProcess, code: number | null, signal: NodeJS.Signals | null): Promise<Error> {
  const detail = signal ? `signal=${signal}` : `code=${code ?? 'null'}`;
  const [stdout, stderr] = await Promise.all([readLogTail(proc.stdoutPath), readLogTail(proc.stderrPath)]);
  return new Error([
    `CLI auth login exited with ${detail}`,
    `stdoutTail=${JSON.stringify(stdout)}`,
    `stderrTail=${JSON.stringify(stderr)}`,
  ].join(' | '));
}

async function waitForExit(proc: SpawnedProcess, timeoutMs: number): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
    return { code: proc.child.exitCode, signal: proc.child.signalCode as NodeJS.Signals | null };
  }
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for CLI process to exit after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal: signal as NodeJS.Signals | null });
    });
  });
}

function resolveCliTerminalConnectSuccessTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = String(env.HAPPIER_E2E_CLI_TERMINAL_CONNECT_SUCCESS_TIMEOUT_MS ?? '').trim();
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

export type StartedCliTerminalConnect = {
  connectUrl: string;
  proc: SpawnedProcess;
  waitForSuccess: () => Promise<void>;
  stop: () => Promise<void>;
};

export async function startCliAuthLoginForTerminalConnect(params: Readonly<{
  testDir: string;
  cliHomeDir: string;
  serverUrl: string;
  webappUrl: string;
  connectUrlTimeoutMs?: number;
  waitForConnectUrlReady?: boolean;
  forceLogin?: false;
  keepMachineId?: true;
  useDefaultAuthMethod?: boolean;
  homeConnectionDescriptor?: HomeConnectionDescriptorV1;
  env: NodeJS.ProcessEnv;
  cliLaunchSpec?: CliTestLaunchSpec;
}>): Promise<StartedCliTerminalConnect> {
  await mkdir(params.testDir, { recursive: true });
  const sanitizedEnv = sanitizeCliTestEnv(shouldUseCliSourceEntrypoint(params.env)
    ? withWorkspaceSourceRuntime(params.env)
    : params.env);
  const currentOwnerInspection = inspectOwnedProcess(process.pid);
  if (currentOwnerInspection.ok) {
    await sweepProcessOwnershipLeases({
      rootDir: repoRootDir(),
      leaseKind: 'cli-terminal-connect',
      currentOwnerPid: process.pid,
      currentOwnerStartTime: currentOwnerInspection.startTime,
      isOwnedProcessCommand: (command) => looksLikeCliTerminalConnectCommand(command),
    });
  }

  const cliLaunchSpec = await resolveCliTestLaunchSpecOrOverride(
    params.cliLaunchSpec,
    () => resolveCliTestLaunchSpec(
      { testDir: params.testDir, env: sanitizedEnv },
    ),
  );

  await ensureActiveServerSelection({
    cliHomeDir: params.cliHomeDir,
    serverUrl: params.serverUrl,
    webappUrl: params.webappUrl,
    homeConnectionDescriptor: params.homeConnectionDescriptor,
  });

  const processEnv = sanitizeCliTestEnv({
    ...sanitizedEnv,
    ...(cliLaunchSpec.env ?? {}),
  });

  const stdoutPath = resolvePath(params.testDir, 'cli.auth.login.stdout.log');
  const stderrPath = resolvePath(params.testDir, 'cli.auth.login.stderr.log');
  const captured: { connectUrl: string | null } = { connectUrl: null };

  const proc = spawnLoggedProcess({
    command: cliLaunchSpec.command,
    args: [
      ...cliLaunchSpec.args,
      'auth', 'login',
      ...(params.forceLogin === false ? [] : ['--force']),
      ...(params.keepMachineId ? ['--keep-machine-id'] : []),
      '--no-open',
      ...(params.useDefaultAuthMethod ? [] : ['--method', 'web']),
    ],
    cwd: cliLaunchSpec.cwd ?? repoRootDir(),
    env: {
      ...processEnv,
      CI: '1',
      ...(params.useDefaultAuthMethod ? { HAPPIER_AUTH_METHOD: '' } : {}),
      HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
      HAPPIER_HOME_DIR: params.cliHomeDir,
      HAPPIER_SERVER_URL: params.serverUrl,
      HAPPIER_WEBAPP_URL: params.webappUrl,
    },
    stdoutPath,
    stderrPath,
    mapOutputLine: (line, channel) => {
      if (channel === 'stdout') captured.connectUrl ??= extractTerminalConnectUrl(line);
      return redactTerminalConnectKeys(line);
    },
  });

  await registerProcessOwnershipLease({
    rootDir: repoRootDir(),
    leaseKind: 'cli-terminal-connect',
    child: proc.child,
    ownerPid: process.pid,
    ownerStartTime: currentOwnerInspection.ok ? currentOwnerInspection.startTime : null,
    metadata: {
      cliHomeDir: params.cliHomeDir,
      serverUrl: params.serverUrl,
      webappUrl: params.webappUrl,
    },
  });

  let connectUrl: string;
  try {
    // Let diagnostics observe the durable projection before returning the in-memory link.
    await waitForRegexInFile({
      path: stdoutPath,
      regex: TERMINAL_CONNECT_URL_PATTERN,
      timeoutMs: params.connectUrlTimeoutMs ?? DEFAULT_TERMINAL_CONNECT_URL_TIMEOUT_MS,
      pollMs: 100,
      context: 'CLI terminal connect URL',
      producer: {
        isFinished: proc.hasExitedAndFlushedLogs,
        missingMatch: () => describeCliLoginExit(proc, proc.child.exitCode, proc.child.signalCode),
      },
    });
    if (!captured.connectUrl) {
      throw new Error('Failed to extract terminal connect URL from CLI stdout');
    }
    connectUrl = normalizeTerminalConnectUrlForBrowser({
      connectUrl: captured.connectUrl,
      webappUrl: params.webappUrl,
    });
    if (params.waitForConnectUrlReady !== false) {
      connectUrl = await waitForTerminalConnectUrlReady(connectUrl, sanitizedEnv);
    }
  } catch (e) {
    await proc.stop().catch(() => {});
    throw redactTerminalConnectError(e);
  }

  return {
    connectUrl,
    proc,
    waitForSuccess: async () => {
      const { code, signal } = await waitForExit(proc, resolveCliTerminalConnectSuccessTimeoutMs(params.env));
      if (code === 0) {
        await ensureActiveServerSelection({
          cliHomeDir: params.cliHomeDir,
          serverUrl: params.serverUrl,
          webappUrl: params.webappUrl,
        });
        return;
      }
      throw await describeCliLoginExit(proc, code, signal);
    },
    stop: async () => {
      await proc.stop().catch(() => {});
    },
  };
}
