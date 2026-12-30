import { existsSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import { readInvocationServerProfileId } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { isServerIdFilesystemSafe } from '@/server/serverId';

export type AccountSettingsCacheV1 = Readonly<{
  version: 1;
  cachedAt: number;
  settingsCiphertext: string | null;
  settingsVersion: number;
}>;

export type AccountSettingsContentEnvelope =
  | Readonly<{ t: 'plain'; v: unknown }>
  | Readonly<{ t: 'encrypted'; c: string }>;

export type AccountSettingsCacheV2 = Readonly<{
  version: 2;
  cachedAt: number;
  settingsContent: AccountSettingsContentEnvelope | null;
  settingsVersion: number;
}>;

export type AccountSettingsCache = AccountSettingsCacheV1 | AccountSettingsCacheV2;

export type AccountSettingsCacheWriteOptions = Readonly<{
  shouldCommit?: () => boolean;
}>;

export const ACCOUNT_SETTINGS_PLAIN_CACHE_PERSISTENCE_REFUSED_ERROR_CODE =
  'ACCOUNT_SETTINGS_PLAIN_CACHE_PERSISTENCE_REFUSED' as const;

function assertCacheIsSafeForDurablePersistence(cache: AccountSettingsCache): void {
  if (cache.version === 2 && cache.settingsContent?.t === 'plain') {
    throw Object.assign(
      new Error('Raw plain account settings cannot be persisted in the CLI cache.'),
      { code: ACCOUNT_SETTINGS_PLAIN_CACHE_PERSISTENCE_REFUSED_ERROR_CODE },
    );
  }
}

function bestEffortChmod0600(path: string): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve();
  return chmod(path, 0o600).catch(() => {});
}

function hashCacheScopePart(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function accountCacheScope(accountId: string): string {
  return `sub-${hashCacheScopePart(accountId)}`;
}

function resolveAccountSettingsCacheAccountScope(token: string | null | undefined): string | null {
  const normalizedToken = String(token ?? '').trim();
  if (!normalizedToken) return null;

  const sub = readAccountIdFromToken(normalizedToken);
  if (sub) return accountCacheScope(sub);

  return `token-${hashCacheScopePart(normalizedToken)}`;
}

function resolveAccountSettingsServerDir(profileId = readInvocationServerProfileId()): string {
  if (profileId === undefined || profileId === configuration.activeServerId) return configuration.activeServerDir;
  if (!isServerIdFilesystemSafe(profileId)) throw new Error('Invalid settings Home profile.');
  return join(configuration.serversDir, profileId);
}

export function resolveAccountSettingsCachePath(
  credentials?: Readonly<{ token?: string | null; requesterSessionCredentialScope?: StoredCredentials['requesterSessionCredentialScope'] }>,
  // Retained requester custody keeps its Home even when an Action runs in another invocation scope.
  serverDir: string = resolveAccountSettingsServerDir(credentials?.requesterSessionCredentialScope?.serverId),
): string {
  const accountScope = resolveAccountSettingsCacheAccountScope(credentials?.token);
  return accountScope ? accountSettingsCachePath(accountScope, serverDir) : join(serverDir, 'account.settings.cache.json');
}

/** The same path for an Account known by its id, without a token of its own. */
export function resolveAccountSettingsCachePathForAccount(accountId: string): string {
  return accountSettingsCachePath(accountCacheScope(accountId), resolveAccountSettingsServerDir());
}

function accountSettingsCachePath(accountScope: string, serverDir: string): string {
  return join(
    serverDir,
    'account-settings-cache',
    'by-account',
    accountScope,
    'account.settings.cache.json',
  );
}

/**
 * True when the last settings 0.2 read for this Account on this Home were plain. 0.2 stored its keys beside a
 * plain Account without recording that; this version never stores plain settings, so such a file is always 0.2's.
 */
export async function readReleasedPlainAccountSettings(serverDir: string, token: string): Promise<boolean> {
  try {
    const cache = JSON.parse(await readFile(resolveAccountSettingsCachePath({ token }, serverDir), 'utf8')) as Partial<AccountSettingsCacheV2> | null;
    return cache?.version === 2 && cache.settingsContent?.t === 'plain';
  } catch {
    return false;
  }
}

/** A key file written by this version states its own custody, so 0.2's plain settings stop deciding it. */
export async function forgetReleasedPlainAccountSettings(serverDir: string, token: string): Promise<void> {
  if (await readReleasedPlainAccountSettings(serverDir, token)) await unlink(resolveAccountSettingsCachePath({ token }, serverDir));
}

export async function readAccountSettingsCache(path: string): Promise<AccountSettingsCache | null> {
  try {
    if (!existsSync(path)) return null;
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const v = raw as any;
    if (v.version === 1) {
      if (typeof v.cachedAt !== 'number' || !Number.isFinite(v.cachedAt)) return null;
      if (typeof v.settingsVersion !== 'number' || !Number.isFinite(v.settingsVersion)) return null;
      if (!(typeof v.settingsCiphertext === 'string' || v.settingsCiphertext === null)) return null;
      return v as AccountSettingsCacheV1;
    }
    if (v.version === 2) {
      if (typeof v.cachedAt !== 'number' || !Number.isFinite(v.cachedAt)) return null;
      if (typeof v.settingsVersion !== 'number' || !Number.isFinite(v.settingsVersion)) return null;
      const content = v.settingsContent;
      if (content === null) {
        return v as AccountSettingsCacheV2;
      }
      if (!content || typeof content !== 'object') return null;
      if (content.t === 'encrypted') {
        if (typeof content.c !== 'string') return null;
        return v as AccountSettingsCacheV2;
      }
      if (content.t === 'plain') {
        return null;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

async function acquireLock(lockFile: string): Promise<{ close: () => Promise<void> }> {
  const LOCK_RETRY_INTERVAL_MS = 100;
  const STALE_LOCK_TIMEOUT_MS = 10_000;
  // Ensure we keep retrying long enough to observe a lock becoming stale and removable.
  const MAX_LOCK_ATTEMPTS = 120;

  let attempts = 0;
  while (attempts < MAX_LOCK_ATTEMPTS) {
    try {
      const fh = await open(lockFile, 'wx');
      return {
        close: async () => {
          try {
            await fh.close();
          } finally {
            await unlink(lockFile).catch(() => {});
          }
        },
      };
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      attempts += 1;
      await new Promise((r) => setTimeout(r, LOCK_RETRY_INTERVAL_MS));
      try {
        const stats = await stat(lockFile);
        if (Date.now() - stats.mtimeMs > STALE_LOCK_TIMEOUT_MS) {
          await unlink(lockFile).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
  }
  throw new Error('Failed to acquire account settings cache lock');
}

export async function writeAccountSettingsCacheAtomic(
  path: string,
  cache: AccountSettingsCache,
  options?: AccountSettingsCacheWriteOptions,
): Promise<void> {
  assertCacheIsSafeForDurablePersistence(cache);
  const lockFile = `${path}.lock`;
  const tmpFile = `${path}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  const lock = await acquireLock(lockFile);
  try {
    // Re-read under the lock. Equal ciphertext can renew freshness without replacing content.
    const current = await readAccountSettingsCache(path);
    if (current && current.settingsVersion > cache.settingsVersion) return;
    if (current && current.settingsVersion === cache.settingsVersion) {
      const revalidated = current.version === 2 && cache.version === 2
        && current.settingsContent?.t === 'encrypted' && cache.settingsContent?.t === 'encrypted'
        && current.settingsContent.c === cache.settingsContent.c && current.cachedAt < cache.cachedAt;
      if (!revalidated) return;
    }
    await writeFile(tmpFile, JSON.stringify(cache), { mode: 0o600 });
    if (options?.shouldCommit?.() === false) return;
    await rename(tmpFile, path);
    await bestEffortChmod0600(path);
  } finally {
    // If `rename` fails we don't want to leave a partially-written tmp file around.
    // If `rename` succeeds the tmp file no longer exists; ignore ENOENT.
    await unlink(tmpFile).catch(() => {});
    await lock.close();
  }
}
