import { fileURLToPath } from 'node:url';
import { join, posix, win32 } from 'node:path';

import { expandHomeDirPath } from '../../path/expandHomeDirPath.js';

/**
 * Resolves the on-disk root used by the server's local private-files backend.
 *
 * This deliberately lives in cli-common so the runtime layout and the server
 * adapter consume one contract without either package importing the other's
 * implementation. Current HAPPIER names are authoritative; HAPPY aliases are
 * read only when the corresponding current name is absent.
 */
export function resolvePersonalHomePrivateFilesDir(params: Readonly<{
  dataDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}>): string {
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const explicit = expandHomeDirPath(
    resolveManagedServerLightPathEnvValue(
      env,
      'HAPPIER_SERVER_LIGHT_PRIVATE_FILES_DIR',
      'HAPPY_SERVER_LIGHT_PRIVATE_FILES_DIR',
    ).trim(),
    env,
    platform,
  );
  const api = platform === 'win32' ? win32 : posix;
  const root = explicit || api.join(params.dataDir, 'private-files');
  return api.resolve(root);
}

export function resolveManagedServerLightPathEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  currentName:
    | 'HAPPIER_SERVER_LIGHT_DATA_DIR'
    | 'HAPPIER_SERVER_LIGHT_FILES_DIR'
    | 'HAPPIER_SERVER_LIGHT_PRIVATE_FILES_DIR'
    | 'HAPPIER_SERVER_LIGHT_DB_DIR',
  legacyName:
    | 'HAPPY_SERVER_LIGHT_DATA_DIR'
    | 'HAPPY_SERVER_LIGHT_FILES_DIR'
    | 'HAPPY_SERVER_LIGHT_PRIVATE_FILES_DIR'
    | 'HAPPY_SERVER_LIGHT_DB_DIR',
): string {
  const current = env[currentName];
  return String(current !== undefined ? current : env[legacyName] ?? '');
}

/**
 * Converts the light server's Prisma SQLite URL to an absolute filesystem path.
 * Personal Home only supports SQLite; a different URL is rejected rather than
 * silently backing up a path that the managed runtime does not use.
 */
export function resolvePersonalHomeSqliteDatabasePath(params: Readonly<{
  dataDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}>): string {
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const api = platform === 'win32' ? win32 : posix;
  const databaseUrl = String(env.DATABASE_URL ?? '').trim();
  if (databaseUrl && !databaseUrl.startsWith('file:')) {
    throw new Error('Personal Home requires a local SQLite DATABASE_URL');
  }
  const rawPath = resolveSqliteDatabaseFilePath(databaseUrl, platform);
  return api.resolve(rawPath || api.join(params.dataDir, 'happier-server-light.sqlite'));
}

/** The serving adapter treats `file:` paths as literal and decodes `file://` URLs. */
export function resolveSqliteDatabaseFilePath(databaseUrl: string, platform = process.platform): string {
  const queryAt = databaseUrl.indexOf('?');
  const location = queryAt < 0 ? databaseUrl : databaseUrl.slice(0, queryAt);
  if (!location.startsWith('file:')) return '';
  return location.startsWith('file://')
    ? fileURLToPath(location, { windows: platform === 'win32' })
    : location.slice('file:'.length);
}

/**
 * The record where a Stack shared-database consumer server keeps its own Home identity, under
 * its light data directory. The server writes it; Stack readiness and profile reconciliation read
 * it to recognize the identity their own server minted, without importing server internals.
 */
export function resolveServerIdentityRecordPath(dataDir: string): string {
  return join(resolveServerPrivateRuntimeDir(dataDir), 'server.identity');
}

/** The server's private runtime directory under its light data directory (identity, descriptor continuity). */
export function resolveServerPrivateRuntimeDir(dataDir: string): string {
  return join(dataDir, 'runtime');
}
