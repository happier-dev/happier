import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as firstPartyRuntime from '@happier-dev/cli-common/firstPartyRuntime';
import { vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { spawnDaemonSession } from '@/daemon/controlClient';
import { daemonPost } from '@/daemon/controlHttp';
import { readDaemonState, writeStoredCredentialsForServerId } from '@/persistence';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createFirstConversationAgentFixture } from './firstConversationAgent.testkit';

const PROFILE_ID = 'plain-home';

/**
 * The real daemon in this process, signed in to a Home saved at a plain http address that nothing or
 * something else answers. One per test file: the plugin registry ends with the daemon, as when shipped.
 */
export async function startDaemonAwayFromSavedHttpHome(input: Readonly<{
  serverUrl: string;
  token: string;
  saveHome?(serverId: string): Promise<void>;
  writePredecessorSettings?(settingsFile: string, serverId: string): Promise<void>;
  /** A Home with a connection record is waited for before local control opens. */
  startsBeforeLocalControl?: boolean;
}>) {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'happier-away-daemon-'));
  const directory = join(homeDirectory, 'workspace');
  await mkdir(directory);
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_CARRIER_POLICY', 'HAPPIER_VARIANT',
    'HAPPIER_CLI_SUBPROCESS_PREFER_TSX', 'HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK', 'HAPPIER_CLI_SUBPROCESS_ENTRYPOINT',
    'HAPPIER_DAEMON_WAIT_FOR_AUTH', 'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_RUNTIME_ID', 'HAPPIER_DAEMON_TAKEOVER',
    'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID', 'HAPPIER_DAEMON_SERVICE_LABEL', 'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
    'HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK', firstPartyRuntime.FIRST_PARTY_INSTALL_HOME_ENV_KEY]);
  env.patch({ HAPPIER_HOME_DIR: homeDirectory, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
    HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
    HAPPIER_HOME_CARRIER_POLICY: 'standard_only', HAPPIER_VARIANT: 'dev', HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1',
    HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '1', HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: undefined, HAPPIER_DAEMON_WAIT_FOR_AUTH: '0',
    HAPPIER_DAEMON_STARTUP_SOURCE: 'manual', HAPPIER_DAEMON_RUNTIME_ID: undefined, HAPPIER_DAEMON_TAKEOVER: undefined,
    HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'away-daemon-fixture', HAPPIER_DAEMON_SERVICE_LABEL: undefined,
    HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDirectory, HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '0',
    [firstPartyRuntime.FIRST_PARTY_INSTALL_HOME_ENV_KEY]: join(homeDirectory, 'native-components') });
  reloadConfiguration();
  if (input.writePredecessorSettings) {
    await input.writePredecessorSettings(configuration.settingsFile, PROFILE_ID);
  } else {
    await setServerProfileEndpointsById({ id: PROFILE_ID, serverUrl: input.serverUrl, webappUrl: input.serverUrl, use: true });
  }
  reloadConfiguration();
  await writeStoredCredentialsForServerId(PROFILE_ID, { token: input.token, encryption: null });
  await input.saveHome?.(PROFILE_ID);
  const plugin = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDirectory,
    plugins: [createFirstConversationAgentFixture('AWAY_DAEMON')] });
  // Process exit and downloads are the OS and network boundaries.
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  const acquisition = vi.spyOn(firstPartyRuntime, 'ensureInstalledFirstPartyComponent')
    .mockRejectedValue(Object.assign(new Error('Native components are unavailable in this fixture'), { code: 'fixture_unavailable' }));
  const events: EventEmitter = process;
  const names = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection', 'exit', 'beforeExit'] as const;
  const before = new Map(names.map(name => [name, new Set(events.listeners(name))]));
  const added = (name: typeof names[number]) => events.listeners(name).filter(listener => !before.get(name)?.has(listener));
  const { startDaemon } = await import('@/daemon/startDaemon');
  const running = startDaemon();
  let exited = false;
  const daemon = {
    directory,
    readState: readDaemonState,
    list: () => daemonPost('/list', {}),
    startSession: () => spawnDaemonSession({ directory, spawnNonce: randomUUID(),
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } }),
    async stop() {
      for (const listener of added('SIGTERM')) listener.call(process);
      await running;
      await plugin.dispose();
      exit.mockRestore();
      acquisition.mockRestore();
      for (const name of names) for (const listener of added(name)) events.removeListener(name, listener as (...args: unknown[]) => void);
      env.restore();
      reloadConfiguration();
      await rm(homeDirectory, { recursive: true, force: true });
    },
  };
  try {
    await Promise.race([
      vi.waitFor(async () => {
        if (exited) return;
        const state = await readDaemonState();
        if (input.startsBeforeLocalControl ? !state?.homeRoute : !state?.httpPort) throw new Error('The daemon has not started');
      }, { timeout: 240_000, interval: 250 }),
      running.then(() => { throw new Error('The daemon exited before opening local control'); })
        .finally(() => { exited = true; }),
    ]);
    if (exited) throw new Error('The daemon exited before opening local control');
    return daemon;
  } catch (error) {
    await daemon.stop();
    throw error;
  }
}
