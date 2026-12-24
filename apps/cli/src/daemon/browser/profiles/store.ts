import { createHash } from 'node:crypto';
import { BrowserOpenViewCommandV1Schema, type BrowserCommandV1 } from '@happier-dev/protocol/browser/control/v1';
import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { SESSION_BROWSER_PROFILE_ID_PREFIX, BrowserProfileV1Schema, BrowserExtensionIdV1Schema, BrowserExtensionRecordV1Schema, type BrowserExtensionRecordV1 } from '@happier-dev/protocol/browser/profile/v1';
import type { BrowserProfileOwnerV1, BrowserProfilePurgeFailureReasonCodeV1, BrowserProfileStorageModeV1, BrowserProfileV1 } from '@happier-dev/protocol';
import { isPortableRelativePath } from '@happier-dev/protocol/filesystem/portablePathSegment';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import type { BrowserStoragePartitionOwner } from '../storage/partitions';
import { readProfileExtensions, removeProfileExtension, writeProfileExtension } from './extensions';

const PROFILE_STORAGE_DIRNAME = 'profiles';

/** What a Session's Browser needs to open again signed in; Chromium fetches or rebuilds everything else. */
const RETAINED_SESSION_PROFILE_ENTRIES = new Set(['Default', 'Local State', 'session-page.json', 'profile.json']);
const REBUILDABLE_DEFAULT_ENTRIES = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache'];

export function deriveSessionBrowserProfileId(sessionId: string): string {
  return `${SESSION_BROWSER_PROFILE_ID_PREFIX}${createHash('sha256').update(sessionId).digest('hex')}`;
}

export type BrowserProfileRegistration = Readonly<{
  profileId: string;
  storageMode: BrowserProfileStorageModeV1;
  owner: BrowserProfileOwnerV1;
  displayName?: string;
  createdAt?: number;
  cleanupOnSessionClose?: boolean;
  /** Settles the profile's running engine before deleting its storage. */
  beforePurge?: () => Promise<void>;
}>;

export type BrowserProfilePurgeAuditRecord = Readonly<{
  kind: 'browser_profile_purged' | 'browser_profile_purge_failed';
  profileId: string;
  storageMode: BrowserProfileStorageModeV1;
  reason: 'session_deleted' | 'logout' | 'explicit_request';
  reasonCode?: BrowserProfilePurgeFailureReasonCodeV1;
  message?: string;
  occurredAt: number;
}>;

export type BrowserProfilePurgeOutcome = Readonly<{
  purgedProfileIds: readonly string[];
  failedProfileIds: readonly string[];
}>;

export type BrowserPersistentProfileRegistration = BrowserProfileRegistration & Readonly<{ storageMode: 'user' | 'plugin' }>;

export type BrowserProfileExtensionsResult =
  | Readonly<{ ok: true; extensions: readonly BrowserExtensionRecordV1[] }>
  | Readonly<{ ok: false; reason: 'profile_not_found' | 'profile_unavailable' | 'persistent_profile_required' }>;

type BrowserProfileExtensionMutationResult = Readonly<{ ok: true }> | Extract<BrowserProfileExtensionsResult, { ok: false }>;

export type BrowserProfileStore = Readonly<{
  retainSessionPage(command: Extract<BrowserCommandV1, { kind: 'openView' }>): Promise<void>;
  forgetSessionPage(sessionId: string): Promise<void>;
  readRetainedSessionPages(): Promise<readonly Extract<BrowserCommandV1, { kind: 'openView' }>[]>;
  register(registration: BrowserProfileRegistration): BrowserProfileV1;
  registerPersistentProfile(registration: BrowserPersistentProfileRegistration): Promise<BrowserProfileV1>;
  loadPersistentProfile(profileId: string): Promise<BrowserProfileV1 | null>;
  listPersistentProfiles(): Promise<readonly BrowserProfileV1[]>;
  getProfile(profileId: string): BrowserProfileV1 | null;
  listProfiles(): readonly BrowserProfileV1[];
  resolveProfileDirectory(profileId: string): string;
  listExtensions(profileId: string, extensionIds?: readonly string[]): Promise<BrowserProfileExtensionsResult>;
  setExtension(profileId: string, extension: BrowserExtensionRecordV1): Promise<BrowserProfileExtensionMutationResult>;
  recordExtensionUpstream(profileId: string, extensionId: string, expectedVersion: string,
    upstream: NonNullable<BrowserExtensionRecordV1['upstream']>): Promise<BrowserProfileExtensionMutationResult>;
  removeExtension(profileId: string, extensionId: string): Promise<BrowserProfileExtensionMutationResult>;
  /** Shrinks a closed Session Browser to its sign-ins, site data and page address. Call only after its engine has exited. */
  releaseRebuildableSessionData(sessionId: string): Promise<void>;
  purgeForSessionDeleted(input: Readonly<{ sessionId: string }>): Promise<BrowserProfilePurgeOutcome>;
  /** Every Session's own Browser on this computer, also one kept from before a restart. */
  listSessionProfiles(): Promise<readonly BrowserProfileV1[]>;
  purgeForLogout(): Promise<BrowserProfilePurgeOutcome>;
  /** Explicitly purges the named profiles, settling their native engines first. */
  purgeForExplicitRequest(input: Readonly<{ profileIds: readonly string[] }>): Promise<BrowserProfilePurgeOutcome>;
}>;

export type BrowserProfileStoreOptions = Readonly<{
  storageRootDirectory: string;
  partitionOwner: BrowserStoragePartitionOwner;
  removeDirectory?: (directory: string) => Promise<void>;
  emitAudit?: (record: BrowserProfilePurgeAuditRecord) => void;
  now?: () => number;
}>;

async function defaultRemoveDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
}

export function createBrowserProfileStore(options: BrowserProfileStoreOptions): BrowserProfileStore {
  const removeDirectory = options.removeDirectory ?? defaultRemoveDirectory;
  const now = options.now ?? (() => Date.now());
  const emitAudit = options.emitAudit ?? (() => undefined);
  const profilesById = new Map<string, BrowserProfileV1>();
  const beforePurgeById = new Map<string, () => Promise<void>>();
  const profilesRoot = join(options.storageRootDirectory, PROFILE_STORAGE_DIRNAME);

  function resolveProfileDirectory(profileId: string): string {
    if (!isPortableRelativePath(profileId) || profileId.includes('/')) {
      throw new TypeError('Browser profile ID must be a portable path segment.');
    }
    return join(profilesRoot, profileId);
  }

  function buildRegisteredProfile(registration: BrowserProfileRegistration): BrowserProfileV1 {
    const timestamp = registration.createdAt ?? now();
    const profile = BrowserProfileV1Schema.parse({
      profileId: registration.profileId,
      storageMode: registration.storageMode,
      owner: registration.owner,
      ...(registration.displayName !== undefined ? { displayName: registration.displayName } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
      lifecycleState: 'active',
      ...(registration.cleanupOnSessionClose !== undefined ? { cleanupOnSessionClose: registration.cleanupOnSessionClose } : {}),
    });
    resolveProfileDirectory(profile.profileId);
    return profile;
  }

  async function readProfileDirectory(profileId: string) {
    const directory = resolveProfileDirectory(profileId);
    const entry = await lstat(directory).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    });
    if (entry && !entry.isDirectory()) throw new TypeError('Browser profile storage must be a directory, not a link.');
    return { directory, exists: entry !== null };
  }

  async function readPersistentProfile(profileId: string): Promise<BrowserProfileV1 | null> {
    const existing = profilesById.get(profileId);
    if (existing) return existing.storageMode === 'user' || existing.storageMode === 'plugin' ? existing : null;
    const { directory, exists } = await readProfileDirectory(profileId);
    if (!exists) return null;
    const content = await readFile(join(directory, 'profile.json'), 'utf8').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    });
    if (content === null) return null;
    const profile = BrowserProfileV1Schema.parse(JSON.parse(content));
    if (profile.profileId !== profileId || (profile.storageMode !== 'user' && profile.storageMode !== 'plugin')) {
      throw new TypeError('Stored browser profile identity does not match its persistent directory.');
    }
    return profile;
  }

  async function loadPersistentProfile(profileId: string): Promise<BrowserProfileV1 | null> {
    const profile = await readPersistentProfile(profileId);
    if (profile) profilesById.set(profileId, profile);
    return profile;
  }

  function admitExtensionStorage(profileId: string): Readonly<{ ok: true; directory: string; profile: BrowserProfileV1 }> | Extract<BrowserProfileExtensionsResult, { ok: false }> {
    const profile = profilesById.get(profileId);
    if (!profile) return { ok: false, reason: 'profile_not_found' };
    if (profile.lifecycleState !== 'active') return { ok: false, reason: 'profile_unavailable' };
    if (profile.storageMode !== 'user' && profile.storageMode !== 'plugin') return { ok: false, reason: 'persistent_profile_required' };
    return { ok: true, directory: resolveProfileDirectory(profileId), profile };
  }

  function markUnusable(
    profile: BrowserProfileV1,
    reasonCode: BrowserProfilePurgeFailureReasonCodeV1,
    message: string,
    reason: BrowserProfilePurgeAuditRecord['reason'],
  ): void {
    const occurredAt = now();
    const unusable = BrowserProfileV1Schema.parse({
      ...profile,
      lifecycleState: 'unusable',
      disabledReasons: [`${reasonCode}: ${message}`],
      purgeFailure: { reasonCode, message, occurredAt },
      updatedAt: occurredAt,
    });
    profilesById.set(profile.profileId, unusable);
    emitAudit({
      kind: 'browser_profile_purge_failed',
      profileId: profile.profileId,
      storageMode: profile.storageMode,
      reason,
      reasonCode,
      message,
      occurredAt,
    });
  }

  async function purgeProfile(
    profile: BrowserProfileV1,
    reason: BrowserProfilePurgeAuditRecord['reason'],
  ): Promise<boolean> {
    const purging = BrowserProfileV1Schema.parse({ ...profile, lifecycleState: 'purging', updatedAt: now() });
    profilesById.set(profile.profileId, purging);

    try {
      await beforePurgeById.get(profile.profileId)?.();
    } catch {
      // Engine/CDP errors can contain private endpoints; the audit carries the typed cause only.
      markUnusable(profile, 'profile_in_use', 'Browser profile process did not settle.', reason);
      return false;
    }

    const partitionResult = await options.partitionOwner.purgePartitionsForProfiles(new Set([profile.profileId]));
    if (partitionResult.failures.length > 0) {
      markUnusable(
        profile,
        'disk_purge_failed',
        partitionResult.failures[0]?.message ?? 'Browser storage partition purge failed.',
        reason,
      );
      return false;
    }

    try {
      const directory = resolveProfileDirectory(profile.profileId);
      try {
        await removeDirectory(directory);
      } catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOTEMPTY') throw error;
        // Chromium can leave a late file after the first removal has enumerated the directory.
        await removeDirectory(directory);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Browser profile directory purge failed.';
      markUnusable(profile, 'disk_purge_failed', message, reason);
      return false;
    }

    profilesById.delete(profile.profileId);
    beforePurgeById.delete(profile.profileId);
    emitAudit({
      kind: 'browser_profile_purged',
      profileId: profile.profileId,
      storageMode: profile.storageMode,
      reason,
      occurredAt: now(),
    });
    return true;
  }

  async function purgeProfiles(
    targets: readonly BrowserProfileV1[],
    reason: BrowserProfilePurgeAuditRecord['reason'],
  ): Promise<BrowserProfilePurgeOutcome> {
    const admittedPurges: Array<Readonly<{ profileId: string; promise: Promise<boolean> }>> = [];
    for (const profile of targets) {
      // An admitted purge owns process settlement and deletion. Concurrent purges
      // must not re-enter it or wait back on the lifecycle cancelling it.
      // purgeProfile transitions lifecycleState to 'purging' synchronously before its first await.
      if (profilesById.get(profile.profileId)?.lifecycleState !== 'active') continue;
      admittedPurges.push({ profileId: profile.profileId, promise: purgeProfile(profile, reason) });
    }
    const outcomes = await Promise.all(admittedPurges.map(({ promise }) => promise));
    const purgedProfileIds: string[] = [];
    const failedProfileIds: string[] = [];
    for (let index = 0; index < admittedPurges.length; index += 1) {
      if (outcomes[index]) {
        purgedProfileIds.push(admittedPurges[index]!.profileId);
      } else {
        failedProfileIds.push(admittedPurges[index]!.profileId);
      }
    }
    return { purgedProfileIds, failedProfileIds };
  }

  async function listSessionProfiles(): Promise<readonly BrowserProfileV1[]> {
    const entries = await readdir(profilesRoot, { withFileTypes: true }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith(SESSION_BROWSER_PROFILE_ID_PREFIX)
      && !profilesById.has(entry.name)).map(async ({ name }) => {
      // A Session Browser kept from before a restart is only a directory; one with its own metadata is a
      // saved profile. Unreadable metadata can still be one, so it stays.
      if (await readPersistentProfile(name).catch(() => true) || profilesById.has(name)) return;
      profilesById.set(name, buildRegisteredProfile({ profileId: name, storageMode: 'ephemeral',
        owner: { kind: 'session', id: name }, cleanupOnSessionClose: true }));
    }));
    return [...profilesById.values()].filter(profile => profile.storageMode === 'session' || profile.storageMode === 'ephemeral');
  }

  async function forgetSessionPage(sessionId: string): Promise<void> {
    await rm(join(resolveProfileDirectory(deriveSessionBrowserProfileId(sessionId)), 'session-page.json'), { force: true });
  }

  return {
    async retainSessionPage(command) {
      await writeJsonAtomic(join(resolveProfileDirectory(deriveSessionBrowserProfileId(command.browserSessionId)), 'session-page.json'),
        BrowserOpenViewCommandV1Schema.parse(command));
    },
    forgetSessionPage,
    async readRetainedSessionPages() {
      const entries = await readdir(profilesRoot, { withFileTypes: true }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      });
      const pages = await Promise.allSettled(entries.filter(entry => entry.isDirectory()).map(async entry => {
        const content = await readFile(join(profilesRoot, entry.name, 'session-page.json'), 'utf8').catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        });
        return content ? BrowserOpenViewCommandV1Schema.parse(JSON.parse(content)) : null;
      }));
      return pages.flatMap(page => {
        if (page.status === 'rejected') throw page.reason;
        return page.value ? [page.value] : [];
      });
    },
    register(registration) {
      const profile = buildRegisteredProfile(registration);
      profilesById.set(profile.profileId, profile);
      if (registration.beforePurge) beforePurgeById.set(profile.profileId, registration.beforePurge);
      return profile;
    },

    async registerPersistentProfile(registration) {
      const profile = buildRegisteredProfile({ ...registration, cleanupOnSessionClose: registration.cleanupOnSessionClose ?? false });
      if (profile.storageMode !== 'user' && profile.storageMode !== 'plugin') throw new TypeError('Persistent browser profiles must be user or plugin owned.');
      const { directory } = await readProfileDirectory(profile.profileId);
      await writeJsonAtomic(join(directory, 'profile.json'), profile);
      profilesById.set(profile.profileId, profile);
      if (registration.beforePurge) beforePurgeById.set(profile.profileId, registration.beforePurge);
      return profile;
    },

    loadPersistentProfile,

    async listPersistentProfiles() {
      const entries = await readdir(profilesRoot, { withFileTypes: true }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
        throw error;
      });
      const loaded = await Promise.allSettled(entries.filter(entry => entry.isDirectory())
        .map(entry => readPersistentProfile(entry.name)));
      // Disk completion order must not change registration order or the prefix
      // registered before a malformed profile stops the census.
      for (const result of loaded) {
        if (result.status === 'rejected') throw result.reason;
        if (result.value) profilesById.set(result.value.profileId, result.value);
      }
      return [...profilesById.values()].filter(profile => profile.storageMode === 'user' || profile.storageMode === 'plugin');
    },

    async listExtensions(profileId, extensionIds) {
      const storage = admitExtensionStorage(profileId);
      if (!storage.ok) return storage;
      return { ok: true, extensions: await readProfileExtensions(storage.directory, extensionIds) };
    },

    async setExtension(profileId, extension) {
      const storage = admitExtensionStorage(profileId);
      if (!storage.ok) return storage;
      const record = BrowserExtensionRecordV1Schema.parse(extension);
      // Existing synchronous registrations also become discoverable after restart
      // once they own an installed extension.
      await writeJsonAtomic(join(storage.directory, 'profile.json'), storage.profile);
      await writeProfileExtension(storage.directory, record);
      return { ok: true };
    },

    async recordExtensionUpstream(profileId, extensionId, expectedVersion, upstream) {
      const storage = admitExtensionStorage(profileId);
      if (!storage.ok) return storage;
      const previous = await readProfileExtensions(storage.directory, [extensionId]);
      const installed = previous.find(extension => extension.id === extensionId);
      // An observation belongs to the version checked, never to a newer install
      // or a removed record. Merge into the current record to retain user choices.
      if (!installed || installed.version !== expectedVersion) return { ok: true };
      const record = BrowserExtensionRecordV1Schema.parse({ ...installed, upstream });
      await writeProfileExtension(storage.directory, record);
      return { ok: true };
    },

    async removeExtension(profileId, extensionId) {
      const storage = admitExtensionStorage(profileId);
      if (!storage.ok) return storage;
      const id = BrowserExtensionIdV1Schema.parse(extensionId);
      await removeProfileExtension(storage.directory, id);
      return { ok: true };
    },

    getProfile(profileId) {
      return profilesById.get(profileId) ?? null;
    },

    listProfiles() {
      return [...profilesById.values()];
    },

    listSessionProfiles,

    resolveProfileDirectory,

    async releaseRebuildableSessionData(sessionId) {
      const profileId = deriveSessionBrowserProfileId(sessionId);
      const { directory, exists } = await readProfileDirectory(profileId);
      // A saved profile may use the same ID; its data is never reduced here.
      if (!exists || await readPersistentProfile(profileId)) return;
      const removable = (await readdir(directory)).filter(name => !RETAINED_SESSION_PROFILE_ENTRIES.has(name))
        .concat(REBUILDABLE_DEFAULT_ENTRIES.map(name => join('Default', name)));
      await Promise.all(removable.map(name => rm(join(directory, name), { recursive: true, force: true })));
    },

    async purgeForSessionDeleted(input) {
      const defaultProfileId = deriveSessionBrowserProfileId(input.sessionId);
      if (!profilesById.has(defaultProfileId) && (await readProfileDirectory(defaultProfileId)).exists) {
        // Default Session storage survives daemon restart without a registration.
        // A saved profile may use the same ID: its existing metadata owns retention.
        await loadPersistentProfile(defaultProfileId);
        if (!profilesById.has(defaultProfileId)) {
          profilesById.set(defaultProfileId, buildRegisteredProfile({
            profileId: defaultProfileId, storageMode: 'ephemeral',
            owner: { kind: 'session', id: input.sessionId }, cleanupOnSessionClose: true,
          }));
        }
      }
      const targets = [...profilesById.values()].filter(
        (profile) => (profile.storageMode === 'session'
            || (profile.storageMode === 'ephemeral' && profile.cleanupOnSessionClose))
          && profile.owner.kind === 'session'
          && profile.owner.id === input.sessionId
          && profile.lifecycleState !== 'unusable',
      );
      const outcome = await purgeProfiles(targets, 'session_deleted');
      try { await forgetSessionPage(input.sessionId); }
      catch {
        if (!outcome.failedProfileIds.includes(defaultProfileId)) {
          return { ...outcome, failedProfileIds: [...outcome.failedProfileIds, defaultProfileId] };
        }
      }
      return outcome;
    },

    async purgeForLogout() {
      const targets = (await listSessionProfiles()).filter(
        (profile) => profile.storageMode === 'ephemeral' && profile.lifecycleState !== 'unusable',
      );
      return await purgeProfiles(targets, 'logout');
    },
    async purgeForExplicitRequest(input) {
      const profileIds = new Set(input.profileIds);
      const targets = [...profilesById.values()].filter(profile => profileIds.has(profile.profileId)
        && profile.lifecycleState !== 'unusable');
      return await purgeProfiles(targets, 'explicit_request');
    },
  };
}
