import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createSpawnHappyCliEnvScope } from '@/testkit/process/spawnHappyCliHarness';
import type { PackLocalPluginResult } from '@/plugins/packaging/pack';
import type { createDaemonPluginRuntimeOwner as CreateDaemonPluginRuntimeOwnerFn } from '@/plugins/daemon/runtimeOwner';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

const {
  packLocalPluginMock,
  rmFailState,
  spawnKillFailState,
  runtimeOwnerTestState,
} = vi.hoisted(() => ({
  packLocalPluginMock: vi.fn<
    (params: Readonly<{
      locator: string;
      outPath?: string | null;
      sdkRegistryOrigin?: string | null;
      signal?: AbortSignal;
    }>) => Promise<PackLocalPluginResult>
  >(),
  rmFailState: {
    realRm: null as (typeof import('node:fs/promises')['rm']) | null,
    matchPath: null as ((targetPath: string) => boolean) | null,
    createError: null as ((targetPath: string) => Error) | null,
    blockedPaths: [] as string[],
  },
  spawnKillFailState: {
    spawnCount: 0,
    failSpawnIndices: new Set<number>(),
    createError: null as (() => Error) | null,
    interceptedChildren: [] as Array<{
      child: ChildProcess;
      realKill: ChildProcess['kill'];
    }>,
  },
  runtimeOwnerTestState: {
    overrideCreate: null as ((
      params: Parameters<typeof CreateDaemonPluginRuntimeOwnerFn>[0],
      actualCreate: typeof CreateDaemonPluginRuntimeOwnerFn,
    ) => ReturnType<typeof CreateDaemonPluginRuntimeOwnerFn>) | null,
  },
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  rmFailState.realRm = actual.rm;
  return {
    ...actual,
    rm: (async (targetPath: Parameters<typeof actual.rm>[0], options?: Parameters<typeof actual.rm>[1]) => {
      const pathStr = String(targetPath);
      if (rmFailState.matchPath?.(pathStr)) {
        rmFailState.blockedPaths.push(pathStr);
        throw (rmFailState.createError?.(pathStr) ?? new Error(`Simulated rm failure for ${pathStr}`));
      }
      return await actual.rm(targetPath, options);
    }) as typeof actual.rm,
  };
});

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return {
    ...actual,
    spawn: ((...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      const spawnIndex = spawnKillFailState.spawnCount;
      spawnKillFailState.spawnCount += 1;
      if (spawnKillFailState.failSpawnIndices.has(spawnIndex)) {
        const realKill = child.kill.bind(child);
        spawnKillFailState.interceptedChildren.push({ child, realKill });
        child.kill = (() => {
          throw (spawnKillFailState.createError?.() ?? Object.assign(
            new Error('EPERM: simulated daemon stop failure'),
            { code: 'EPERM' },
          ));
        }) as ChildProcess['kill'];
      }
      return child;
    }) as typeof actual.spawn,
  };
});

vi.mock('@/plugins/packaging/pack', () => ({
  packLocalPlugin: (params: Readonly<{
    locator: string;
    outPath?: string | null;
    sdkRegistryOrigin?: string | null;
    signal?: AbortSignal;
  }>) => (
    packLocalPluginMock(params)
  ),
}));

vi.mock('@/plugins/daemon/runtimeOwner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>();
  return {
    ...actual,
    createDaemonPluginRuntimeOwner: ((
      params: Parameters<typeof actual.createDaemonPluginRuntimeOwner>[0],
    ) => {
      if (runtimeOwnerTestState.overrideCreate) {
        return runtimeOwnerTestState.overrideCreate(params, actual.createDaemonPluginRuntimeOwner);
      }
      return actual.createDaemonPluginRuntimeOwner(params);
    }) as typeof actual.createDaemonPluginRuntimeOwner,
  };
});

import { runPackedTestDaemonHost } from '@/plugins/daemon/packedTestHost';
import { runPackedPluginTest } from './packedTest';

type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}>;

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitOrFallback(promise: Promise<unknown>, fallbackMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, fallbackMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code !== 'ESRCH';
  }
}

async function waitForPidExit(pid: number, maxWaitMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !isPidAlive(pid);
}

function makePackedSuccess(params: Readonly<{
  pluginId: string;
  packageRootPath: string;
  archivePath: string;
}>): Extract<PackLocalPluginResult, { ok: true }> {
  const manifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
    id: params.pluginId,
    displayName: params.pluginId,
    version: '1.0.0',
    activation: { events: [{ kind: 'startup' }] },
    contributes: {},
  }));
  return Object.freeze({
    ok: true,
    pluginId: params.pluginId,
    title: params.pluginId,
    version: '1.0.0',
    packageRootPath: params.packageRootPath,
    manifestPath: join(params.packageRootPath, '.happier-plugin', 'plugin.json'),
    manifest,
    archivePath: params.archivePath,
    archiveDigest: `digest-${params.pluginId}`,
    archiveIntegrity: `sha256-${'A'.repeat(43)}=`,
    digestPath: `${params.archivePath}.sha256`,
    archiveSizeBytes: 128,
  });
}

type FakeDaemonMode =
  | 'normal'
  | 'hold-before-ready'
  | 'fail-before-ready';

type CoordinatorHandle = Readonly<{
  url: string;
  daemonEnteredPids: number[];
  daemonReadyPids: number[];
  daemonStoppedPids: number[];
  installRequestPluginIds: string[];
  close: () => Promise<void>;
}>;

async function startCoordinator(params: Readonly<{
  onDaemonEnter?: (pid: number) => Promise<void> | void;
  onDaemonReady?: (pid: number) => void;
  onDaemonStopped?: (pid: number) => void;
  onInstallRequest?: (pluginId: string) => void;
}> = {}): Promise<CoordinatorHandle> {
  const daemonEnteredPids: number[] = [];
  const daemonReadyPids: number[] = [];
  const daemonStoppedPids: number[] = [];
  const installRequestPluginIds: string[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pid = Number(parsedUrl.searchParams.get('pid') ?? '0');

    const respondOk = (): void => {
      if (res.writableEnded) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    };

    if (parsedUrl.pathname === '/daemon-enter') {
      if (pid > 0) daemonEnteredPids.push(pid);
      void Promise.resolve(params.onDaemonEnter?.(pid)).then(respondOk, respondOk);
      return;
    }
    if (parsedUrl.pathname === '/daemon-ready') {
      if (pid > 0) daemonReadyPids.push(pid);
      params.onDaemonReady?.(pid);
      respondOk();
      return;
    }
    if (parsedUrl.pathname === '/daemon-stopped') {
      if (pid > 0) daemonStoppedPids.push(pid);
      params.onDaemonStopped?.(pid);
      respondOk();
      return;
    }
    if (parsedUrl.pathname === '/install-request') {
      const pluginId = parsedUrl.searchParams.get('pluginId') ?? '';
      if (pluginId) {
        installRequestPluginIds.push(pluginId);
        params.onInstallRequest?.(pluginId);
      }
      respondOk();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Coordinator failed to bind');
  }
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    daemonEnteredPids,
    daemonReadyPids,
    daemonStoppedPids,
    installRequestPluginIds,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function writeFakeDaemonScript(params: Readonly<{
  filePath: string;
  coordinatorUrl: string;
  mode: FakeDaemonMode;
  failureStderr?: string;
  pluginIdByArchiveSuffix: Readonly<Record<string, string>>;
}>): Promise<void> {
  const baseReview = createPluginInstallationReviewFixture();
  const script = `
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const COORD_URL = ${JSON.stringify(params.coordinatorUrl)};
const MODE = ${JSON.stringify(params.mode)};
const FAILURE_STDERR = ${JSON.stringify(params.failureStderr ?? 'w95b9-daemon-startup-boom')};
const PLUGIN_ID_BY_SUFFIX = ${JSON.stringify(params.pluginIdByArchiveSuffix)};
const BASE_REVIEW = ${JSON.stringify(baseReview)};
const CONTROL_TOKEN = 'w95b9-control-token';

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : null;
};
const readyFile = readArg('--ready-file');
const homeDir = readArg('--home');
if (!readyFile || !homeDir) {
  process.stderr.write('Missing --ready-file or --home\\n');
  process.exit(2);
}

const installedStateFile = join(homeDir, 'fake-installed-plugins.json');
async function readInstalled() {
  try {
    const raw = await readFile(installedStateFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
async function writeInstalled(list) {
  await writeFile(installedStateFile, JSON.stringify(list), 'utf8');
}

async function notify(path) {
  try {
    await fetch(COORD_URL + path);
  } catch {
    // Coordinator may already be shutting down.
  }
}

let server = null;
let keepAlive = null;
let exiting = false;
async function shutdown() {
  if (exiting) return;
  exiting = true;
  if (keepAlive) {
    clearInterval(keepAlive);
    keepAlive = null;
  }
  if (server) {
    try { server.closeAllConnections?.(); } catch {}
    await new Promise((resolve) => server.close(() => resolve()));
  }
  await notify('/daemon-stopped?pid=' + process.pid);
  process.exit(0);
}
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });

if (MODE === 'hold-before-ready') {
  keepAlive = setInterval(() => {}, 60_000);
}

await notify('/daemon-enter?pid=' + process.pid);

if (MODE === 'fail-before-ready') {
  process.stderr.write(FAILURE_STDERR + '\\n');
  setTimeout(() => process.exit(19), 15);
  await new Promise(() => {});
}

if (MODE === 'hold-before-ready') {
  // Stay alive until SIGTERM arrives from pack failure abort.
  await new Promise(() => {});
}

const pendingById = new Map();
let nextGen = 1;

server = createServer((req, res) => {
  if (req.headers['x-happier-daemon-token'] !== CONTROL_TOKEN) {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    void (async () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url === '/plugins/catalog/read') {
        const installed = await readInstalled();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          kind: 'available',
          plugins: installed.map((pluginId) => ({ pluginId, enabled: true })),
          tools: [],
        }));
        return;
      }
      if (req.url === '/plugins/change/request') {
        const suffix = basename(String(parsed.locator ?? ''));
        const pluginId = PLUGIN_ID_BY_SUFFIX[suffix] ?? 'acme.unknown';
        await notify('/install-request?pluginId=' + encodeURIComponent(pluginId));
        const pendingChangeId = 'pending-' + randomUUID();
        pendingById.set(pendingChangeId, pluginId);
        const review = {
          ...BASE_REVIEW,
          pluginId,
          displayName: pluginId,
          version: '1.0.0',
          packageIdentity: { name: pluginId, version: '1.0.0' },
          source: {
            kind: 'archive',
            locator: String(parsed.locator ?? ''),
            integrity: parsed.expectedIntegrity ?? ('sha256-' + 'A'.repeat(43) + '='),
            integrityBasis: 'observed',
          },
          updateChannel: {
            kind: 'archive',
            locator: String(parsed.locator ?? ''),
          },
          optionalHostAccess: [],
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          kind: 'reviewRequired',
          reviewKind: 'installation',
          pendingChangeId,
          reason: 'firstInstall',
          currentVersion: null,
          authorityExpansion: [],
          review,
        }));
        return;
      }
      if (req.url === '/plugins/change/decide') {
        const pluginId = pendingById.get(parsed.pendingChangeId);
        const installed = await readInstalled();
        if (pluginId && !installed.includes(pluginId)) {
          installed.push(pluginId);
          await writeInstalled(installed);
        }
        const gen = 'gen-' + (nextGen++);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          kind: 'committed',
          desiredGeneration: gen,
          appliedGeneration: gen,
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    })();
  });
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve());
});
const address = server.address();
if (!address || typeof address === 'string') {
  process.exit(3);
}
await writeFile(readyFile, JSON.stringify({
  kind: 'happier_packed_test_daemon_ready_v1',
  pid: process.pid,
  httpPort: address.port,
  controlToken: CONTROL_TOKEN,
  incarnationId: 'incarnation-' + randomUUID(),
}) + '\\n', 'utf8');
await notify('/daemon-ready?pid=' + process.pid);
`;
  await writeFile(params.filePath, script, 'utf8');
}

describe('W95B-9 packedTest parallel prep cost-contract & cleanup invariants', () => {
  let workRoot: string;
  let envScope: ReturnType<typeof createSpawnHappyCliEnvScope>;

  beforeEach(async () => {
    packLocalPluginMock.mockReset();
    rmFailState.matchPath = null;
    rmFailState.createError = null;
    rmFailState.blockedPaths.length = 0;
    spawnKillFailState.spawnCount = 0;
    spawnKillFailState.failSpawnIndices.clear();
    spawnKillFailState.createError = null;
    spawnKillFailState.interceptedChildren.length = 0;
    runtimeOwnerTestState.overrideCreate = null;
    workRoot = await mkdtemp(join(tmpdir(), 'happier-w95b9-packed-test-'));
    envScope = createSpawnHappyCliEnvScope();
  });

  afterEach(async () => {
    rmFailState.matchPath = null;
    rmFailState.createError = null;
    runtimeOwnerTestState.overrideCreate = null;
    spawnKillFailState.failSpawnIndices.clear();
    spawnKillFailState.createError = null;
    for (const { child, realKill } of spawnKillFailState.interceptedChildren) {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          realKill('SIGKILL');
        }
      } catch {
        // Child may already have exited.
      }
      if (child.pid !== undefined) {
        await waitForPidExit(child.pid, 5_000);
      }
    }
    spawnKillFailState.interceptedChildren.length = 0;
    const cleanupRm = rmFailState.realRm ?? rm;
    for (const blockedPath of rmFailState.blockedPaths) {
      await cleanupRm(blockedPath, { recursive: true, force: true }).catch(() => {});
    }
    rmFailState.blockedPaths.length = 0;
    envScope.restore();
    await cleanupRm(workRoot, { recursive: true, force: true });
  });

  function patchFakeDaemonEnv(entrypoint: string): void {
    envScope.patch({
      HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node',
      HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: entrypoint,
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
      HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '0',
      HAPPIER_VARIANT: undefined,
      HAPPIER_STACK_REPO_DIR: undefined,
      HAPPIER_STACK_CLI_ROOT_DIR: undefined,
      HAPPIER_STACK_STACK: undefined,
    });
  }

  it('overlaps startDisposableDaemon with parallel packLocalPlugin calls (K=3 plugins + daemon => maxInFlight >= 4)', async () => {
    const projectRoot = join(workRoot, 'target');
    const prereq0Root = join(workRoot, 'prereq-0');
    const prereq1Root = join(workRoot, 'prereq-1');
    await Promise.all([
      mkdir(projectRoot, { recursive: true }),
      mkdir(prereq0Root, { recursive: true }),
      mkdir(prereq1Root, { recursive: true }),
    ]);

    let activeTotal = 0;
    let maxTotalInFlight = 0;
    let activePacks = 0;
    let maxPackInFlight = 0;
    let initialDaemonActive = false;
    let daemonOverlappedPack = false;
    let firstDaemonEnterSeen = false;
    const overlapAchieved = createDeferred<void>();

    const checkOverlap = (): void => {
      if (activePacks >= 3 && initialDaemonActive) {
        daemonOverlappedPack = true;
        overlapAchieved.resolve();
      }
    };

    const coordinator = await startCoordinator({
      onDaemonEnter: async () => {
        if (firstDaemonEnterSeen) return;
        firstDaemonEnterSeen = true;
        initialDaemonActive = true;
        activeTotal += 1;
        maxTotalInFlight = Math.max(maxTotalInFlight, activeTotal);
        if (activePacks > 0) daemonOverlappedPack = true;
        checkOverlap();
        await waitOrFallback(overlapAchieved.promise, 400);
        initialDaemonActive = false;
        activeTotal -= 1;
      },
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-overlap.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {
          'prerequisite-0.happier-plugin.tgz': 'acme.prereq-0',
          'prerequisite-1.happier-plugin.tgz': 'acme.prereq-1',
          'plugin.happier-plugin.tgz': 'acme.target',
        },
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      const pluginIdByRoot = new Map<string, string>([
        [prereq0Root, 'acme.prereq-0'],
        [prereq1Root, 'acme.prereq-1'],
        [projectRoot, 'acme.target'],
      ]);

      packLocalPluginMock.mockImplementation(async (params) => {
        activePacks += 1;
        activeTotal += 1;
        maxPackInFlight = Math.max(maxPackInFlight, activePacks);
        maxTotalInFlight = Math.max(maxTotalInFlight, activeTotal);
        if (initialDaemonActive) daemonOverlappedPack = true;
        checkOverlap();
        await waitOrFallback(overlapAchieved.promise, 400);
        activePacks -= 1;
        activeTotal -= 1;
        return makePackedSuccess({
          pluginId: pluginIdByRoot.get(params.locator) ?? 'acme.unknown',
          packageRootPath: params.locator,
          archivePath: params.outPath ?? join(workRoot, 'fallback.tgz'),
        });
      });

      const result = await runPackedPluginTest({
        projectRoot,
        prerequisiteLocators: [prereq0Root, prereq1Root],
      });

      console.log(JSON.stringify({
        metric: 'w95b9_overlap',
        maxTotalInFlight,
        maxPackInFlight,
        daemonOverlappedPack,
        resultOk: result.ok,
        ...(result.ok ? {} : { diagnostics: result.diagnostics }),
      }));

      expect(result.ok).toBe(true);
      expect(maxPackInFlight).toBeGreaterThanOrEqual(3);
      expect(maxTotalInFlight).toBeGreaterThanOrEqual(4);
      expect(daemonOverlappedPack).toBe(true);

      for (const pid of coordinator.daemonEnteredPids) {
        expect(await waitForPidExit(pid)).toBe(true);
      }
    } finally {
      await coordinator.close();
    }
  }, 30_000);

  it('preserves deterministic result and install ordering when prerequisite #1 finishes packing before prerequisite #0', async () => {
    const projectRoot = join(workRoot, 'target-order');
    const prereq0Root = join(workRoot, 'prereq-order-0');
    const prereq1Root = join(workRoot, 'prereq-order-1');
    await Promise.all([
      mkdir(projectRoot, { recursive: true }),
      mkdir(prereq0Root, { recursive: true }),
      mkdir(prereq1Root, { recursive: true }),
    ]);

    const prereq1Finished = createDeferred<void>();
    const packCompletionOrder: string[] = [];

    const coordinator = await startCoordinator();
    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-order.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {
          'prerequisite-0.happier-plugin.tgz': 'acme.prereq-0',
          'prerequisite-1.happier-plugin.tgz': 'acme.prereq-1',
          'plugin.happier-plugin.tgz': 'acme.target',
        },
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => {
        if (params.locator === prereq0Root) {
          await waitOrFallback(prereq1Finished.promise, 300);
          packCompletionOrder.push('acme.prereq-0');
          return makePackedSuccess({
            pluginId: 'acme.prereq-0',
            packageRootPath: prereq0Root,
            archivePath: params.outPath!,
          });
        }
        if (params.locator === prereq1Root) {
          packCompletionOrder.push('acme.prereq-1');
          prereq1Finished.resolve();
          return makePackedSuccess({
            pluginId: 'acme.prereq-1',
            packageRootPath: prereq1Root,
            archivePath: params.outPath!,
          });
        }
        packCompletionOrder.push('acme.target');
        return makePackedSuccess({
          pluginId: 'acme.target',
          packageRootPath: projectRoot,
          archivePath: params.outPath!,
        });
      });

      const result = await runPackedPluginTest({
        projectRoot,
        prerequisiteLocators: [prereq0Root, prereq1Root],
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // Prove prerequisite #1 genuinely finished packing before prerequisite #0.
      expect(packCompletionOrder.indexOf('acme.prereq-1')).toBeLessThan(
        packCompletionOrder.indexOf('acme.prereq-0'),
      );
      // Deterministic input ordering preserved on results and daemon install sequence.
      expect(result.prerequisites.map((p) => p.plugin.id)).toEqual(['acme.prereq-0', 'acme.prereq-1']);
      expect(result.prerequisitePlugins?.map((p) => p.pluginId)).toEqual(['acme.prereq-0', 'acme.prereq-1']);
      expect(coordinator.installRequestPluginIds).toEqual(['acme.prereq-0', 'acme.prereq-1', 'acme.target']);

      for (const pid of coordinator.daemonEnteredPids) {
        expect(await waitForPidExit(pid)).toBe(true);
      }
    } finally {
      await coordinator.close();
    }
  }, 30_000);

  it('preserves deterministic diagnostic precedence (prereq #0 over #1 and target) when later plugins fail first, and stops the disposable daemon', async () => {
    const projectRoot = join(workRoot, 'target-fail-order');
    const prereq0Root = join(workRoot, 'prereq-fail-0');
    const prereq1Root = join(workRoot, 'prereq-fail-1');
    await Promise.all([
      mkdir(projectRoot, { recursive: true }),
      mkdir(prereq0Root, { recursive: true }),
      mkdir(prereq1Root, { recursive: true }),
    ]);

    const prereq1Failed = createDeferred<void>();
    const targetFailed = createDeferred<void>();

    const coordinator = await startCoordinator();
    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-diag-order.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => {
        if (params.locator === projectRoot) {
          targetFailed.resolve();
          return {
            ok: false as const,
            diagnostics: [{ code: 'plugin_source_missing' as const, message: 'Target failed first' }],
          };
        }
        if (params.locator === prereq1Root) {
          await waitOrFallback(targetFailed.promise, 250);
          prereq1Failed.resolve();
          return {
            ok: false as const,
            diagnostics: [{ code: 'plugin_manifest_missing' as const, message: 'Prereq 1 failed second' }],
          };
        }
        await waitOrFallback(prereq1Failed.promise, 250);
        return {
          ok: false as const,
          diagnostics: [{ code: 'plugin_manifest_semantic_invalid' as const, message: 'Prereq 0 failed last' }],
        };
      });

      const result = await runPackedPluginTest({
        projectRoot,
        prerequisiteLocators: [prereq0Root, prereq1Root],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics).toEqual([
        {
          code: 'plugin_manifest_semantic_invalid',
          message: 'Prereq 0 failed last',
          subject: { role: 'prerequisite', index: 0, locator: prereq0Root },
        },
      ]);

      for (const pid of coordinator.daemonEnteredPids) {
        expect(await waitForPidExit(pid)).toBe(true);
      }
    } finally {
      await coordinator.close();
    }
  }, 30_000);

  it('always stops the disposable daemon in finally and preserves the original pack error when packLocalPlugin rejects after daemon startup succeeds', async () => {
    const projectRoot = join(workRoot, 'target-reject-after-daemon');
    await mkdir(projectRoot, { recursive: true });

    const daemonReady = createDeferred<void>();
    const coordinator = await startCoordinator({
      onDaemonReady: () => daemonReady.resolve(),
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-ready-before-reject.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async () => {
        await waitOrFallback(daemonReady.promise, 400);
        throw new Error('w95b9-pack-reject-after-daemon-ready');
      });

      const result = await runPackedPluginTest({ projectRoot });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics[0]?.code).toBe('plugin_packed_test_failed');
      expect(result.diagnostics[0]?.message).toContain('w95b9-pack-reject-after-daemon-ready');
      // Proves daemon genuinely became ready concurrently before pack rejected, AND was cleanly stopped.
      expect(coordinator.daemonReadyPids.length).toBe(1);
      expect(coordinator.daemonStoppedPids).toContain(coordinator.daemonReadyPids[0]);
      expect(await waitForPidExit(coordinator.daemonReadyPids[0]!)).toBe(true);
    } finally {
      await coordinator.close();
    }
  }, 30_000);

  it('always stops an in-flight disposable daemon and preserves the original pack error when packLocalPlugin rejects before daemon readiness', async () => {
    const projectRoot = join(workRoot, 'target-reject-before-daemon');
    await mkdir(projectRoot, { recursive: true });

    const daemonEntered = createDeferred<void>();
    const coordinator = await startCoordinator({
      onDaemonEnter: () => daemonEntered.resolve(),
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-hold-before-ready.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'hold-before-ready',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async () => {
        await waitOrFallback(daemonEntered.promise, 400);
        throw new Error('w95b9-pack-reject-before-daemon-ready');
      });

      const result = await runPackedPluginTest({ projectRoot });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics[0]?.code).toBe('plugin_packed_test_failed');
      expect(result.diagnostics[0]?.message).toContain('w95b9-pack-reject-before-daemon-ready');
      expect(coordinator.daemonEnteredPids.length).toBe(1);
      expect(coordinator.daemonStoppedPids).toContain(coordinator.daemonEnteredPids[0]);
      expect(await waitForPidExit(coordinator.daemonEnteredPids[0]!)).toBe(true);
    } finally {
      await coordinator.close();
    }
  }, 30_000);

  it('propagates startDisposableDaemon failure cleanly with zero unhandled rejections when packLocalPlugin succeeds', async () => {
    const projectRoot = join(workRoot, 'target-daemon-fails');
    await mkdir(projectRoot, { recursive: true });

    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const daemonEntered = createDeferred<void>();
    const coordinator = await startCoordinator({
      onDaemonEnter: () => daemonEntered.resolve(),
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-fail-before-ready.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'fail-before-ready',
        failureStderr: 'w95b9-daemon-startup-boom',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => {
        // Settle slightly after daemon has entered and exited so both ordering directions stay safe.
        await waitOrFallback(daemonEntered.promise, 400);
        await new Promise((resolve) => setTimeout(resolve, 60));
        return makePackedSuccess({
          pluginId: 'acme.target',
          packageRootPath: projectRoot,
          archivePath: params.outPath!,
        });
      });

      const result = await runPackedPluginTest({ projectRoot });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics[0]?.code).toBe('plugin_packed_test_failed');
      expect(result.diagnostics[0]?.message).toContain('w95b9-daemon-startup-boom');
      expect(unhandledRejections).toEqual([]);
      for (const pid of coordinator.daemonEnteredPids) {
        expect(await waitForPidExit(pid)).toBe(true);
      }
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await coordinator.close();
    }
  }, 30_000);

  it('returns prerequisite #0 diagnostic immediately without waiting on deferred prerequisite #1, target pack, or daemon readiness, and cleans up cleanly with zero unhandled rejections', async () => {
    const projectRoot = join(workRoot, 'target-early-fail');
    const prereq0Root = join(workRoot, 'prereq-early-fail-0');
    const prereq1Root = join(workRoot, 'prereq-early-fail-1');
    await Promise.all([
      mkdir(projectRoot, { recursive: true }),
      mkdir(prereq0Root, { recursive: true }),
      mkdir(prereq1Root, { recursive: true }),
    ]);

    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const prereq1Started = createDeferred<void>();
    const targetStarted = createDeferred<void>();
    const daemonEntered = createDeferred<void>();

    // These gates are intentionally NOT released until AFTER runPackedPluginTest
    // has already resolved with prerequisite #0's diagnostic.
    const prereq1Gate = createDeferred<void>();
    const targetGate = createDeferred<void>();
    const daemonGate = createDeferred<void>();

    let capturedOperationRoot: string | null = null;
    const coordinator = await startCoordinator({
      onDaemonEnter: async () => {
        daemonEntered.resolve();
        await daemonGate.promise;
      },
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-early-fail.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'hold-before-ready',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => {
        if (params.outPath && capturedOperationRoot === null) {
          capturedOperationRoot = dirname(params.outPath);
        }
        if (params.locator === prereq0Root) {
          await Promise.all([
            prereq1Started.promise,
            targetStarted.promise,
            waitOrFallback(daemonEntered.promise, 400),
          ]);
          return {
            ok: false as const,
            diagnostics: [{ code: 'plugin_manifest_semantic_invalid' as const, message: 'Prereq 0 failed immediately' }],
          };
        }
        if (params.locator === prereq1Root) {
          prereq1Started.resolve();
          await prereq1Gate.promise;
          throw new Error('slow-prereq1-late-rejection-must-not-be-unhandled');
        }
        targetStarted.resolve();
        await targetGate.promise;
        return makePackedSuccess({
          pluginId: 'acme.target',
          packageRootPath: projectRoot,
          archivePath: params.outPath!,
        });
      });

      const runPromise = runPackedPluginTest({
        projectRoot,
        prerequisiteLocators: [prereq0Root, prereq1Root],
      });

      const raceResult = await Promise.race([
        runPromise.then((value) => ({ settledBeforeRelease: true as const, value })),
        new Promise<{ settledBeforeRelease: false }>((resolve) => {
          setTimeout(() => resolve({ settledBeforeRelease: false }), 1_500);
        }),
      ]);

      // Release deferreds in finally if we timed out so the test never hangs.
      if (!raceResult.settledBeforeRelease) {
        prereq1Gate.resolve();
        targetGate.resolve();
        daemonGate.resolve();
        await runPromise;
      }

      expect(raceResult.settledBeforeRelease).toBe(true);
      if (!raceResult.settledBeforeRelease) return;

      const result = raceResult.value;
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics).toEqual([
        {
          code: 'plugin_manifest_semantic_invalid',
          message: 'Prereq 0 failed immediately',
          subject: { role: 'prerequisite', index: 0, locator: prereq0Root },
        },
      ]);

      // Daemon was aborted & stopped cleanly even before daemonGate was released.
      expect(coordinator.daemonEnteredPids.length).toBe(1);
      expect(coordinator.daemonStoppedPids).toContain(coordinator.daemonEnteredPids[0]);
      expect(await waitForPidExit(coordinator.daemonEnteredPids[0]!)).toBe(true);

      // Temp root is NOT deleted out from under still-running background packs.
      expect(capturedOperationRoot).not.toBeNull();
      expect(existsSync(capturedOperationRoot!)).toBe(true);

      // Now release the deferred slower packs & daemon hook; verify detached
      // temp-root cleanup completes and zero unhandled rejections occur.
      prereq1Gate.resolve();
      targetGate.resolve();
      daemonGate.resolve();

      const cleanupDeadline = Date.now() + 2_000;
      while (Date.now() < cleanupDeadline && existsSync(capturedOperationRoot!)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(existsSync(capturedOperationRoot!)).toBe(false);
      expect(unhandledRejections).toEqual([]);
    } finally {
      prereq1Gate.resolve();
      targetGate.resolve();
      daemonGate.resolve();
      process.off('unhandledRejection', onUnhandled);
      await coordinator.close();
    }
  }, 30_000);

  it('reports daemon-stop and temporary-root cleanup errors beside a passing primary result instead of suppressing them', async () => {
    const projectRoot = join(workRoot, 'target-cleanup-errors-pass');
    await mkdir(projectRoot, { recursive: true });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const coordinator = await startCoordinator();

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-cleanup-pass.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {
          'plugin.happier-plugin.tgz': 'acme.target',
        },
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => (
        makePackedSuccess({
          pluginId: 'acme.target',
          packageRootPath: projectRoot,
          archivePath: params.outPath!,
        })
      ));

      // Fail daemon.stop() on the 2nd (restarted) daemon at finally teardown AND
      // fail rm(operationRoot) with EBUSY.
      spawnKillFailState.failSpawnIndices.add(1);
      spawnKillFailState.createError = () => Object.assign(
        new Error('EPERM: simulated daemon stop failure on pass'),
        { code: 'EPERM' },
      );
      rmFailState.matchPath = (targetPath) => targetPath.includes('happier-plugin-packed-test-');
      rmFailState.createError = () => Object.assign(
        new Error('EBUSY: simulated temp root cleanup failure on pass'),
        { code: 'EBUSY' },
      );

      const result = await runPackedPluginTest({ projectRoot });

      // Primary passing result is preserved intact (cleanup never replaces the result).
      expect(result.ok).toBe(true);
      // Both daemon-stop and temporary-root cleanup errors are reported beside the result.
      expect(result.cleanupDiagnostics).toBeDefined();
      expect(result.cleanupDiagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({
          code: 'plugin_packed_cleanup_daemon_stop_failed',
          message: expect.stringContaining('EPERM'),
        }),
        expect.objectContaining({
          code: 'plugin_packed_cleanup_temp_root_failed',
          message: expect.stringContaining('EBUSY'),
        }),
      ]));
      const warningsText = warnSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(warningsText).toContain('plugin_packed_cleanup_daemon_stop_failed');
      expect(warningsText).toContain('EPERM');
      expect(warningsText).toContain('plugin_packed_cleanup_temp_root_failed');
      expect(warningsText).toContain('EBUSY');
    } finally {
      warnSpy.mockRestore();
      await coordinator.close();
    }
  }, 30_000);

  it('reports daemon-stop and temporary-root cleanup errors beside a failing primary result without replacing the primary diagnostic', async () => {
    const projectRoot = join(workRoot, 'target-cleanup-errors-fail');
    await mkdir(projectRoot, { recursive: true });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const daemonReady = createDeferred<void>();
    const coordinator = await startCoordinator({
      onDaemonReady: () => daemonReady.resolve(),
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-cleanup-fail.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'normal',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async () => {
        await waitOrFallback(daemonReady.promise, 400);
        return {
          ok: false as const,
          diagnostics: [{ code: 'plugin_pack_sdk_dependency_invalid' as const, message: 'Primary target pack diagnostic' }],
        };
      });

      // Fail daemon.stop() on the 1st daemon AND fail rm(operationRoot) with EACCES.
      spawnKillFailState.failSpawnIndices.add(0);
      spawnKillFailState.createError = () => Object.assign(
        new Error('EPERM: simulated daemon stop failure on fail'),
        { code: 'EPERM' },
      );
      rmFailState.matchPath = (targetPath) => targetPath.includes('happier-plugin-packed-test-');
      rmFailState.createError = () => Object.assign(
        new Error('EACCES: simulated temp root cleanup failure on fail'),
        { code: 'EACCES' },
      );

      const result = await runPackedPluginTest({ projectRoot });

      // Primary failure diagnostic is preserved 100% intact.
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics).toEqual([
        {
          code: 'plugin_pack_sdk_dependency_invalid',
          message: 'Primary target pack diagnostic',
          subject: { role: 'target', locator: projectRoot },
        },
      ]);
      // Both cleanup errors are reported beside the primary failure.
      expect(result.cleanupDiagnostics).toBeDefined();
      expect(result.cleanupDiagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({
          code: 'plugin_packed_cleanup_daemon_stop_failed',
          message: expect.stringContaining('EPERM'),
        }),
        expect.objectContaining({
          code: 'plugin_packed_cleanup_temp_root_failed',
          message: expect.stringContaining('EACCES'),
        }),
      ]));
      const warningsText = warnSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(warningsText).toContain('plugin_packed_cleanup_daemon_stop_failed');
      expect(warningsText).toContain('EPERM');
      expect(warningsText).toContain('plugin_packed_cleanup_temp_root_failed');
      expect(warningsText).toContain('EACCES');
    } finally {
      warnSpy.mockRestore();
      await coordinator.close();
    }
  }, 30_000);

  it('threads a shared AbortSignal into all packLocalPlugin calls and aborts prereq #1 and target immediately on prereq #0 failure', async () => {
    const projectRoot = join(workRoot, 'target-signal-cancel');
    const prereq0Root = join(workRoot, 'prereq-signal-cancel-0');
    const prereq1Root = join(workRoot, 'prereq-signal-cancel-1');
    await Promise.all([
      mkdir(projectRoot, { recursive: true }),
      mkdir(prereq0Root, { recursive: true }),
      mkdir(prereq1Root, { recursive: true }),
    ]);

    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const prereq1Started = createDeferred<void>();
    const targetStarted = createDeferred<void>();
    const daemonEntered = createDeferred<void>();

    let prereq0Signal: AbortSignal | undefined;
    let prereq1Signal: AbortSignal | undefined;
    let targetSignal: AbortSignal | undefined;
    let prereq1AbortedViaSignal = false;
    let targetAbortedViaSignal = false;
    let capturedOperationRoot: string | null = null;

    const coordinator = await startCoordinator({
      onDaemonEnter: () => {
        daemonEntered.resolve();
      },
    });

    const waitUntilAbortedOrFallback = (
      signal: AbortSignal | undefined,
      onAborted: () => void,
      fallbackMs: number,
    ): Promise<void> => new Promise((resolveWait, rejectWait) => {
      if (signal?.aborted) {
        onAborted();
        const err = new Error('Pack aborted via signal');
        err.name = 'AbortError';
        rejectWait(err);
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        onAborted();
        const err = new Error('Pack aborted via signal');
        err.name = 'AbortError';
        rejectWait(err);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolveWait();
      }, fallbackMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });

    try {
      const fakeDaemonPath = join(workRoot, 'fake-daemon-signal-cancel.mjs');
      await writeFakeDaemonScript({
        filePath: fakeDaemonPath,
        coordinatorUrl: coordinator.url,
        mode: 'hold-before-ready',
        pluginIdByArchiveSuffix: {},
      });
      patchFakeDaemonEnv(fakeDaemonPath);

      packLocalPluginMock.mockImplementation(async (params) => {
        if (params.outPath && capturedOperationRoot === null) {
          capturedOperationRoot = dirname(params.outPath);
        }
        if (params.locator === prereq0Root) {
          prereq0Signal = params.signal;
          await Promise.all([
            prereq1Started.promise,
            targetStarted.promise,
            waitOrFallback(daemonEntered.promise, 400),
          ]);
          return {
            ok: false as const,
            diagnostics: [{ code: 'plugin_manifest_missing' as const, message: 'Prereq 0 failed immediately' }],
          };
        }
        if (params.locator === prereq1Root) {
          prereq1Signal = params.signal;
          prereq1Started.resolve();
          await waitUntilAbortedOrFallback(
            params.signal,
            () => { prereq1AbortedViaSignal = true; },
            800,
          );
          return makePackedSuccess({
            pluginId: 'acme.prereq-1',
            packageRootPath: prereq1Root,
            archivePath: params.outPath!,
          });
        }
        targetSignal = params.signal;
        targetStarted.resolve();
        await waitUntilAbortedOrFallback(
          params.signal,
          () => { targetAbortedViaSignal = true; },
          800,
        );
        return makePackedSuccess({
          pluginId: 'acme.target',
          packageRootPath: projectRoot,
          archivePath: params.outPath!,
        });
      });

      const result = await runPackedPluginTest({
        projectRoot,
        prerequisiteLocators: [prereq0Root, prereq1Root],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics).toEqual([
        {
          code: 'plugin_manifest_missing',
          message: 'Prereq 0 failed immediately',
          subject: { role: 'prerequisite', index: 0, locator: prereq0Root },
        },
      ]);

      // Canonical AbortSignal was threaded into ALL packLocalPlugin calls as one shared signal.
      expect(prereq0Signal).toBeInstanceOf(AbortSignal);
      expect(prereq1Signal).toBeInstanceOf(AbortSignal);
      expect(targetSignal).toBeInstanceOf(AbortSignal);
      expect(prereq0Signal).toBe(prereq1Signal);
      expect(prereq1Signal).toBe(targetSignal);

      // Immediately aborted upon prerequisite #0 failure so later pack subprocesses cancel promptly.
      expect(prereq1Signal?.aborted).toBe(true);
      expect(targetSignal?.aborted).toBe(true);
      expect(prereq1AbortedViaSignal).toBe(true);
      expect(targetAbortedViaSignal).toBe(true);

      // Because aborted packs settled promptly, operationRoot is already cleaned up synchronously in finally.
      expect(capturedOperationRoot).not.toBeNull();
      expect(existsSync(capturedOperationRoot!)).toBe(false);

      // Disposable daemon exited cleanly and zero unhandled rejections occurred.
      for (const pid of coordinator.daemonEnteredPids) {
        expect(await waitForPidExit(pid)).toBe(true);
      }
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await coordinator.close();
    }
  }, 30_000);

  it('exits runPackedTestDaemonHost immediately on SIGTERM while runtimeOwner.initialize is still pending (zero 12s hang)', async () => {
    const hostHomeDir = join(workRoot, 'packed-host-stalled-init-home');
    const readyFile = join(workRoot, 'packed-host-stalled-init-ready.json');
    await mkdir(hostHomeDir, { recursive: true });

    const unhandledRejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const initEntered = createDeferred<void>();
    const stalledInitGate = createDeferred<void>();
    let capturedRuntimeOwnerSignal: AbortSignal | undefined;
    let changeServiceShutdownCalled = false;

    const reloadShutdownSpy = vi.spyOn(pluginReloadController, 'shutdown');
    envScope.patch({ HAPPIER_HOME_DIR: hostHomeDir });
    reloadConfiguration();
    const lockFilePath = configuration.daemonLockFile;

    runtimeOwnerTestState.overrideCreate = (params, actualCreate) => {
      capturedRuntimeOwnerSignal = params.signal;
      const realOwner = actualCreate(params);
      const realShutdown = realOwner.changeService.shutdown.bind(realOwner.changeService);
      return Object.freeze({
        ...realOwner,
        initialize: async () => {
          initEntered.resolve();
          await stalledInitGate.promise;
        },
        changeService: Object.freeze({
          ...realOwner.changeService,
          shutdown: async () => {
            changeServiceShutdownCalled = true;
            await realShutdown();
          },
        }),
      });
    };

    let hostPromise: Promise<void> | null = null;
    try {
      hostPromise = runPackedTestDaemonHost([
        '--home',
        hostHomeDir,
        '--ready-file',
        readyFile,
        '--parent-pid',
        String(process.pid),
      ]);

      // Wait until the real host has registered SIGTERM, acquired the daemon lock,
      // bound Fastify, and entered await runtimeOwner.initialize().
      await initEntered.promise;

      const sigtermSentAt = Date.now();
      process.emit('SIGTERM', 'SIGTERM');

      const raceResult = await Promise.race([
        hostPromise.then(() => ({ exitedBeforeInitSettled: true as const, elapsedMs: Date.now() - sigtermSentAt })),
        new Promise<{ exitedBeforeInitSettled: false; elapsedMs: number }>((resolveTimeout) => {
          setTimeout(() => resolveTimeout({ exitedBeforeInitSettled: false, elapsedMs: Date.now() - sigtermSentAt }), 500);
        }),
      ]);

      if (!raceResult.exitedBeforeInitSettled) {
        // Release the gate so RED runs unwind cleanly without hanging vitest.
        stalledInitGate.resolve();
        await hostPromise;
      }

      console.log(JSON.stringify({
        metric: 'w95b9_packed_host_sigterm_stalled_init',
        exitedBeforeInitSettled: raceResult.exitedBeforeInitSettled,
        elapsedMs: raceResult.elapsedMs,
        signalAborted: capturedRuntimeOwnerSignal?.aborted ?? null,
      }));

      expect(raceResult.exitedBeforeInitSettled).toBe(true);
      expect(capturedRuntimeOwnerSignal).toBeInstanceOf(AbortSignal);
      expect(capturedRuntimeOwnerSignal?.aborted).toBe(true);
      expect(existsSync(readyFile)).toBe(false);
      expect(changeServiceShutdownCalled).toBe(true);
      expect(reloadShutdownSpy).toHaveBeenCalledTimes(1);
      expect(existsSync(lockFilePath)).toBe(false);

      // Even if the stalled initialize() later rejects after host exit, zero unhandled rejections occur.
      stalledInitGate.reject(new Error('late-stalled-initialize-rejection'));
      await new Promise((resolveMicro) => setTimeout(resolveMicro, 25));
      expect(unhandledRejections).toEqual([]);
    } finally {
      stalledInitGate.resolve();
      if (hostPromise) {
        await hostPromise.catch(() => undefined);
      }
      runtimeOwnerTestState.overrideCreate = null;
      reloadShutdownSpy.mockRestore();
      envScope.restore();
      reloadConfiguration();
      process.off('unhandledRejection', onUnhandled);
    }
  }, 30_000);
});
