import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { normalize, posix, resolve, win32 } from 'node:path';

import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { resolveRelayRuntimeDefaults, type RelayRuntimeDefaults } from '../relayRuntime.js';
import { parseEnvText } from '../parseEnvText.js';
import { expandHomeDirPath } from '../../path/expandHomeDirPath.js';
import {
  resolveManagedServerLightPathEnvValue,
  resolvePersonalHomePrivateFilesDir,
  resolvePersonalHomeSqliteDatabasePath,
} from './pathResolvers.js';

export { resolveServerIdentityRecordPath } from './pathResolvers.js';
export { isSharedDatabaseConsumer, parseServerIdentityRecord, readServerIdentityRecord, readServerIdentityRecordSync } from './serverIdentityRecord.js';

export type PersonalHomeRuntimeLayout = Readonly<{
  installRoot: string;
  configDir: string;
  dataDir: string;
  databasePath: string;
  publicFilesDir: string;
  privateFilesDir: string;
  masterSecretPath: string;
  storageKeyringPath: string;
  authKeyringPath: string;
  backupsDir: string;
  derivedDataDir: string;
  logsDir: string;
  // These fields are retained while the in-flight operations lane consumes this shape.
  irohEndpointKeyPath: string;
  mode: 'user' | 'system';
  platform: NodeJS.Platform;
}>;

/** Exact runtime-owned files which may be left alongside the durable Home data.
 * Keep this list at the layout owner so lifecycle writers and destructive
 * operations cannot drift into similar-but-different paths. */
export type PersonalHomeRuntimeArtifactPaths = Readonly<{
  startupReceiptPath: string;
  irohEndpointDescriptorPath: string;
  homeConnectionDescriptorPath: string;
  updateRecoveryPath: string;
  restoreJournalPath: string;
  relocationSourcePath: string;
  relocationDestinationPath: string;
  operationLockPath: string;
}>;

type HomeRuntimeLayoutOptions = Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
  platform?: NodeJS.Platform;
  mode?: 'user' | 'system';
  channel?: PublicReleaseRingId;
}>;

function resolveHomeRuntimeDataPaths(params: HomeRuntimeLayoutOptions) {
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const mode = params.mode ?? 'user';
  const fallbackHome = params.homeDir ?? homedir();
  const pathEnv = platform === 'win32'
    ? { ...env, USERPROFILE: fallbackHome }
    : { ...env, HOME: fallbackHome };
  const defaults = resolveRelayRuntimeDefaults({ platform, mode, channel: params.channel ?? 'stable', homeDir: fallbackHome });
  const api = platform === 'win32' ? win32 : posix;
  const absolute = (value: string): string => api.resolve(expandHomeDirPath(value, pathEnv, platform));
  const installRoot = absolute(String(env.HAPPIER_SELF_HOST_INSTALL_ROOT ?? defaults.installRoot));
  const configDir = absolute(String(env.HAPPIER_SELF_HOST_CONFIG_DIR ?? defaults.configDir));
  const dataDir = absolute(
    resolveManagedServerLightPathEnvValue(env, 'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPY_SERVER_LIGHT_DATA_DIR')
      || defaults.dataDir,
  );
  return { env, pathEnv, platform, mode, defaults, api, absolute, installRoot, configDir, dataDir };
}

/** The transport key belongs to every Home, independently of its database provider. */
export function resolveHomeIrohEndpointKeyPath(params: HomeRuntimeLayoutOptions = {}): string {
  const { api, dataDir } = resolveHomeRuntimeDataPaths(params);
  return api.resolve(api.join(dataDir, 'runtime', 'iroh', 'endpoint.key'));
}

export function resolvePersonalHomeRuntimeLayout(params: HomeRuntimeLayoutOptions = {}): PersonalHomeRuntimeLayout {
  const { env, pathEnv, platform, mode, defaults, api, absolute, installRoot, configDir, dataDir } = resolveHomeRuntimeDataPaths(params);
  const filesDir = absolute(
    resolveManagedServerLightPathEnvValue(env, 'HAPPIER_SERVER_LIGHT_FILES_DIR', 'HAPPY_SERVER_LIGHT_FILES_DIR')
      || api.join(dataDir, 'files'),
  );
  const databasePath = resolvePersonalHomeSqliteDatabasePath({ dataDir, env: pathEnv, platform });
  const logsDir = absolute(String(env.HAPPIER_SELF_HOST_LOG_DIR ?? defaults.logDir));
  const privateFilesDir = resolvePersonalHomePrivateFilesDir({ dataDir, env: pathEnv, platform });
  return Object.freeze({ installRoot, configDir, dataDir, databasePath, publicFilesDir: filesDir, privateFilesDir,
    masterSecretPath: api.resolve(api.join(dataDir, 'handy-master-secret.txt')),
    storageKeyringPath: api.resolve(api.join(dataDir, 'server-storage-keyring.json')),
    authKeyringPath: api.resolve(api.join(dataDir, 'server-auth-keyring.json')),
    backupsDir: api.resolve(api.join(dataDir, 'backups')), derivedDataDir: api.resolve(api.join(dataDir, 'derived')), logsDir,
    irohEndpointKeyPath: resolveHomeIrohEndpointKeyPath(params), mode, platform });
}

export async function readConfiguredPersonalHomeRuntimeLayout(params: Readonly<{
  homeDir: string;
  platform: NodeJS.Platform;
  defaults: RelayRuntimeDefaults;
  allowMissingConfiguration?: boolean;
}>): Promise<PersonalHomeRuntimeLayout> {
  const { defaults, homeDir, platform } = params;
  const api = platform === 'win32' ? win32 : posix;
  const text = await readFile(api.join(defaults.configDir, 'server.env'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (params.allowMissingConfiguration && error.code === 'ENOENT') return '';
    throw error;
  });
  return resolvePersonalHomeRuntimeLayout({
    homeDir, platform, mode: defaults.mode, channel: defaults.channel,
    env: parseEnvText(text),
  });
}

/** Managed service definitions start the server in the install root, including older definitions. */
export function resolveServingPersonalHomeRuntimeLayout(params: Readonly<{
  env?: HomeRuntimeLayoutOptions['env'];
  workingDirectory: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}>): PersonalHomeRuntimeLayout {
  const platform = params.platform ?? process.platform;
  const homeDir = params.homeDir ?? homedir();
  const api = platform === 'win32' ? win32 : posix;
  const pathKey = (path: string) => platform === 'win32' ? api.resolve(path).toLowerCase() : api.resolve(path);
  const workingDirectory = pathKey(params.workingDirectory);
  for (const mode of ['user', 'system'] as const) {
    for (const channel of PUBLIC_RELEASE_RING_IDS) {
      const defaults = resolveRelayRuntimeDefaults({ platform, homeDir, mode, channel });
      if (pathKey(defaults.installRoot) === workingDirectory) {
        return resolvePersonalHomeRuntimeLayout({ ...params, platform, homeDir, mode, channel });
      }
    }
  }
  return resolvePersonalHomeRuntimeLayout(params);
}

export function resolvePersonalHomeRuntimeArtifactPaths(layout: PersonalHomeRuntimeLayout): PersonalHomeRuntimeArtifactPaths {
  const api = layout.platform === 'win32' ? win32 : posix;
  const dataDir = api.resolve(layout.dataDir);
  const runtimeDir = api.resolve(dataDir, 'runtime');
  const operationsDir = api.resolve(dataDir, '.operations');
  return Object.freeze({
    startupReceiptPath: api.resolve(dataDir, 'startup-receipt.json'),
    irohEndpointDescriptorPath: api.resolve(api.dirname(layout.irohEndpointKeyPath), 'home.descriptor.json'),
    homeConnectionDescriptorPath: api.resolve(runtimeDir, 'home.descriptor.json'),
    updateRecoveryPath: api.resolve(operationsDir, 'runtime-update-recovery.v1.json'),
    restoreJournalPath: api.resolve(operationsDir, 'restore-journal.json'),
    relocationSourcePath: api.resolve(operationsDir, 'relocation-source.json'),
    relocationDestinationPath: api.resolve(operationsDir, 'relocation-destination.json'),
    operationLockPath: api.resolve(operationsDir, 'lock'),
  });
}

export function assertLayoutPath(layout: PersonalHomeRuntimeLayout, path: string): string {
  const root = normalize(resolve(layout.dataDir));
  const candidate = normalize(resolve(path));
  if (candidate !== root && !candidate.startsWith(`${root}/`) && !candidate.startsWith(`${root}\\`)) {
    throw new Error('Personal Home path escapes data root');
  }
  return candidate;
}
