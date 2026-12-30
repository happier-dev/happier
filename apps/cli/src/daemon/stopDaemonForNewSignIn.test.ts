import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServicePaths } from '@/daemon/service/cli';
import { planDaemonServiceInstall } from '@/daemon/service/plan';
import { writeDaemonState } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnDaemonLifecycleOwner } from '@/testkit/process/daemonLifecycleOwner';
import { stopDaemonForNewSignIn } from './stopDaemonForNewSignIn';

// Stopping a daemon, starting a detached one and running the service command are process boundaries.
const os = vi.hoisted(() => ({ events: [] as string[], serviceEnv: undefined as NodeJS.ProcessEnv | undefined, serviceExit: 0,
  status: 'stopped' as 'stopped' | 'not_running', whileStopping: undefined as (() => void) | undefined }));
vi.mock('@/daemon/controlClient', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  stopDaemon: async ({ signal }: { signal?: AbortSignal } = {}) => {
    os.events.push('stop');
    os.whileStopping?.();
    // The daemon was already asked to stop: a cancelled wait leaves early, and the daemon still goes down.
    signal?.throwIfAborted();
    os.events.push('stop settled');
    return { status: os.status, method: 'graceful' };
  } }));
vi.mock('@/daemon/restartDaemonAndWait', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/restartDaemonAndWait')>(),
  restartDaemonAndWait: async () => { os.events.push('detached start'); return { ok: true }; } }));
vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (command: string, args: readonly string[] = [], options: import('node:child_process').SpawnOptions = {}) => {
    if (args.slice(-2).join(' ') !== 'service start') return actual.spawn(command, args, options);
    os.events.push('service start');
    os.serviceEnv = options.env;
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', os.serviceExit));
    return child;
  };
  return { ...actual, spawn, default: { ...actual, spawn } };
});

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_SERVICE_PLATFORM', 'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
  'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR', 'HAPPIER_DAEMON_SERVICE_TARGET_MODE', 'HAPPIER_DAEMON_SERVICE_INSTANCE_ID',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_RELEASE_CHANNEL',
  'HAPPIER_DAEMON_SERVICE_CHANNEL']);
let owner: ReturnType<typeof spawnDaemonLifecycleOwner> | undefined;
afterEach(async () => {
  await owner?.kill();
  owner = undefined;
  env.restore();
  reloadConfiguration();
  Object.assign(os, { events: [], serviceEnv: undefined, serviceExit: 0, status: 'stopped', whileStopping: undefined });
});

async function withRunningDaemon(startedBy: 'background-service' | 'manual',
  run: (runtime: ReturnType<typeof resolveDaemonServiceCliRuntimeFromEnv>) => Promise<void>): Promise<void> {
  await withTempDir('happier-new-sign-in-daemon-', async homeDir => {
    const happierHomeDir = join(homeDir, '.happier');
    env.patch({ HAPPIER_HOME_DIR: happierHomeDir, HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux', HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
      HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: happierHomeDir, HAPPIER_DAEMON_SERVICE_TARGET_MODE: undefined,
      HAPPIER_DAEMON_SERVICE_INSTANCE_ID: undefined, HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_SERVER_URL: undefined, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable', HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable' });
    reloadConfiguration();
    const runtime = resolveDaemonServiceCliRuntimeFromEnv();
    const [definition] = planDaemonServiceInstall({ ...runtime, uid: runtime.uid ?? undefined }).files;
    if (!definition) throw new Error('The service plan wrote no definition');
    mkdirSync(dirname(definition.path), { recursive: true });
    writeFileSync(definition.path, definition.content);
    owner = spawnDaemonLifecycleOwner();
    writeDaemonState({ pid: owner.pid, httpPort: 43150, startedAt: Date.now(), startedWithCliVersion: configuration.currentCliVersion,
      startedWithPublicReleaseChannel: 'stable', startupSource: startedBy,
      ...(startedBy === 'manual' ? {} : { serviceLabel: resolveDaemonServicePaths(runtime).label }) });
    await run(runtime);
  });
}

it.each([
  { startedBy: 'background-service', serviceExit: 0, expected: ['service start'] },
  { startedBy: 'background-service', serviceExit: 1, expected: ['service start', 'detached start'] },
  { startedBy: 'manual', serviceExit: 0, expected: ['detached start'] },
] as const)('starts a daemon again the way it ran ($startedBy, service exit $serviceExit)', async ({ startedBy, serviceExit, expected }) => {
  await withRunningDaemon(startedBy, async runtime => {
    os.serviceExit = serviceExit;

    const startAgain = await stopDaemonForNewSignIn();
    expect(os.events).toEqual(['stop', 'stop settled']);
    expect(await startAgain()).toBe(true);

    expect(os.events).toEqual(['stop', 'stop settled', ...expected]);
    if (startedBy === 'background-service') expect(os.serviceEnv).toMatchObject({ HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following', HAPPIER_DAEMON_SERVICE_INSTANCE_ID: runtime.instanceId });
  });
}, 120_000);

it.each([
  { startedBy: 'background-service', status: 'stopped', expected: ['stop', 'stop settled', 'service start'] },
  { startedBy: 'manual', status: 'stopped', expected: ['stop', 'stop settled', 'detached start'] },
  { startedBy: 'manual', status: 'not_running', expected: ['stop', 'stop settled'] },
] as const)('leaves the computer as it was when the sign-in is cancelled while its daemon stops ($startedBy, $status)', async ({ startedBy, status, expected }) => {
  await withRunningDaemon(startedBy, async () => {
    const cancel = new AbortController();
    const reason = new Error('sign-in cancelled');
    Object.assign(os, { status, whileStopping: () => cancel.abort(reason) });

    await expect(stopDaemonForNewSignIn(cancel.signal)).rejects.toBe(reason);

    expect(os.events).toEqual(expected);
  });
}, 120_000);

it('does not stop the daemon for a sign-in that was already cancelled', async () => {
  await withRunningDaemon('manual', async () => {
    const reason = new Error('sign-in cancelled');
    await expect(stopDaemonForNewSignIn(AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(os.events).toEqual([]);
  });
}, 120_000);
