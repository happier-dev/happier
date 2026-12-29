import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { configuration, reloadConfiguration } from '@/configuration';
import { resolveDaemonSpawnSessionByNonce, spawnDaemonSession } from '@/daemon/controlClient';
import type { SpawnDaemonSessionRequest } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir } from '@/testkit/fs/tempDir';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { waitForCondition } from '@/testkit/async/waitFor';

type ExtraDaemonTestEnv =
  | Readonly<Record<string, string | undefined>>
  | ((context: { homeDir: string; sourceHomeDir: string }) => Readonly<Record<string, string | undefined>>);

/** The coding agent of these suites, played by the repository's stand-in for Claude Code. */
export const CLAUDE_TARGET = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const FAKE_CLAUDE_PATH = fileURLToPath(new URL('../../../../../packages/tests/src/fixtures/fake-claude-code-cli.js', import.meta.url));

export type PreparedDaemonTestHome = {
  homeDir: string;
  sourceHomeDir: string;
  restore: () => Promise<void>;
};

export async function spawnDaemonSessionWithResolvedIdentity(
  request: SpawnDaemonSessionRequest,
  waitOptions: Readonly<{ timeoutMs: number; intervalMs?: number; label: string }>,
): Promise<{ success: true; sessionId: string }> {
  const response = await spawnDaemonSession(request) as {
    success?: unknown;
    sessionId?: unknown;
    spawnNonce?: unknown;
  };
  if (response.success !== true) {
    throw new Error(`daemon spawn failed: ${JSON.stringify(response)}`);
  }
  if (typeof response.sessionId === 'string' && response.sessionId.length > 0) {
    return { success: true, sessionId: response.sessionId };
  }

  const spawnNonce = typeof response.spawnNonce === 'string' ? response.spawnNonce.trim() : '';
  if (!spawnNonce) {
    throw new Error(`accepted daemon spawn did not provide a resolution nonce: ${JSON.stringify(response)}`);
  }

  let resolvedSessionId: string | null = null;
  let terminalError: string | null = null;
  await waitForCondition(async () => {
    const resolution = await resolveDaemonSpawnSessionByNonce(spawnNonce);
    if (resolution.status === 'success') {
      resolvedSessionId = resolution.sessionId;
      return true;
    }
    if (resolution.status === 'error') {
      terminalError = `${resolution.errorCode}: ${resolution.errorMessage}`;
      return true;
    }
    return false;
  }, waitOptions);

  if (!resolvedSessionId) {
    throw new Error(terminalError ?? `daemon spawn identity did not resolve for nonce ${spawnNonce}`);
  }
  return { success: true, sessionId: resolvedSessionId };
}

/** Every test starts in an empty Home, so the test makes its own Account on the server it was given. */
async function signIn(input: Readonly<{ serverUrl: string; serverId: string; homeDir: string }>): Promise<void> {
  const script = fileURLToPath(new URL('../../../../../scripts/pipeline/testing/create-auth-credentials.mjs', import.meta.url));
  await promisify(execFile)(process.execPath, [
    script,
    '--server-url', input.serverUrl,
    '--home-dir', input.homeDir,
    '--active-server-id', input.serverId,
  ]);
}

async function copyLogsToSourceHomeBestEffort(options: {
  homeDir: string;
  sourceHomeDir: string;
  runPrefix: string;
}): Promise<void> {
  const sourceLogsDir = join(options.homeDir, 'logs');
  if (!existsSync(sourceLogsDir)) {
    return;
  }

  const targetLogsDir = join(options.sourceHomeDir, 'logs');
  await mkdir(targetLogsDir, { recursive: true });

  const filePrefix = `${options.runPrefix}-${basename(options.homeDir)}`;
  for (const entry of readdirSync(sourceLogsDir)) {
    if (!entry.endsWith('.log')) {
      continue;
    }

    try {
      await copyFile(join(sourceLogsDir, entry), join(targetLogsDir, `${filePrefix}-${entry}`));
    } catch {
      // best-effort
    }
  }
}

function resolveExtraEnv(
  extraEnv: ExtraDaemonTestEnv | undefined,
  context: { homeDir: string; sourceHomeDir: string },
): Readonly<Record<string, string | undefined>> {
  if (!extraEnv) {
    return {};
  }

  return typeof extraEnv === 'function' ? extraEnv(context) : extraEnv;
}

async function assertInstalledDaemonRuntime(homeDir: string, packageRoot: string): Promise<void> {
  const root = await realpath(packageRoot);
  const logsDir = join(homeDir, 'logs');
  const runtimes = new Map<string, number>();
  const logs = existsSync(logsDir) ? readdirSync(logsDir) : [];
  for (const log of logs.filter((name) => name.endsWith('.log'))) {
    const contents = await readFile(join(logsDir, log), 'utf8');
    for (const [, entrypoint] of contents.matchAll(/\[DAEMON RUN\] Runtime \S+ (.+) built [^\r\n]+/g)) {
      runtimes.set(entrypoint, (runtimes.get(entrypoint) ?? 0) + 1);
    }
  }
  if (!runtimes.size) {
    throw new Error('No daemon runtime identity in the test logs');
  }
  for (const [entrypoint, count] of runtimes) {
    const path = relative(root, await realpath(entrypoint));
    if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
      throw new Error(`Daemon ran from ${entrypoint}, outside the installed CLI package ${root}`);
    }
    console.log(`Verified ${count} daemon runtime log entries from ${entrypoint}`);
  }
}

export async function prepareIsolatedDaemonTestHome(options: {
  prefix: string;
  logCopyPrefix?: string;
  extraEnv?: ExtraDaemonTestEnv;
}): Promise<PreparedDaemonTestHome> {
  const sourceHomeDir = configuration.happyHomeDir;
  const sourceServerId = configuration.activeServerId;
  const sourceServerUrl = configuration.serverUrl;
  const sourceWebappUrl = configuration.webappUrl;
  const sourcePublicServerUrl = configuration.publicServerUrl;
  const installedPackageRoot = process.env.HAPPIER_CLI_TEST_INSTALLED_PACKAGE_ROOT;

  // Inside the worker's disposable Home, which is removed as a whole when the file ends.
  const parentDir = join(sourceHomeDir, 'tmp');
  await mkdir(parentDir, { recursive: true });
  const homeDir = await createTempDir(options.prefix, parentDir);
  await signIn({ serverUrl: sourceServerUrl, serverId: sourceServerId, homeDir });

  const extraEnv = resolveExtraEnv(options.extraEnv, { homeDir, sourceHomeDir });
  const envScope = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK',
    'HAPPIER_CLAUDE_PATH',
    ...Object.keys(extraEnv),
  ]);

  envScope.patch({
    HAPPIER_HOME_DIR: homeDir,
    HAPPIER_ACTIVE_SERVER_ID: sourceServerId,
    HAPPIER_SERVER_URL: sourceServerUrl,
    HAPPIER_WEBAPP_URL: sourceWebappUrl,
    HAPPIER_PUBLIC_SERVER_URL: sourcePublicServerUrl,
    HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '1',
    HAPPIER_CLAUDE_PATH: FAKE_CLAUDE_PATH,
    ...extraEnv,
  });
  reloadConfiguration();

  return {
    homeDir,
    sourceHomeDir,
    restore: async () => {
      try {
        if (options.logCopyPrefix) {
          await copyLogsToSourceHomeBestEffort({
            homeDir,
            sourceHomeDir,
            runPrefix: options.logCopyPrefix,
          });
        }
        if (installedPackageRoot) await assertInstalledDaemonRuntime(homeDir, installedPackageRoot);
      } finally {
        envScope.restore();
        reloadConfiguration();
      }
    },
  };
}

export function shouldRunDaemonReattachIntegration(): boolean {
  return process.env.HAPPIER_CLI_DAEMON_REATTACH_INTEGRATION === '1';
}

export function spawnHappyLookingProcess(): { pid: number; kill: () => void } {
  const child = spawnTestProcess(
    process.execPath,
    ['-e', '/* bin/happier.mjs --started-by daemon */ setInterval(() => {}, 1_000_000)'],
  );
  const pid = child.pid;

  if (!pid) {
    throw new Error('Failed to spawn daemon integration fixture process');
  }

  return {
    pid,
    kill: () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    },
  };
}
