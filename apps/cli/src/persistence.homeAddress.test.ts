import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';

import { handleAuthLogin } from '@/cli/commands/auth/login';
import { configuration, reloadConfiguration } from '@/configuration';
import { buildDaemonOwnedSpawnChildEnv } from '@/daemon/spawn/daemonOwnedSpawnChildEnvironment';
import {
  clearCredentials,
  clearDeliberateHomeSignOut,
  hasDeliberateHomeSignOut,
  readStoredCredentials,
  removeStoredCredentialsForServerId,
  writeCredentialsTokenOnly,
  writeCredentialsTokenOnlyForServerId,
  writeStoredCredentialsForServerId,
} from '@/persistence';
import { deriveServerIdFromUrl } from '@/server/serverId';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { withTempDir } from '@/testkit/fs/tempDir';

const first = 'https://first.example.test';
const second = 'https://second.example.test';
const carrier = 'http://127.0.0.1:38001';

function select(url: string, id?: string, publicUrl?: string) {
  vi.stubEnv('HAPPIER_SERVER_URL', url);
  vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', id);
  vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', publicUrl);
  vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', undefined);
  vi.stubEnv('HAPPIER_WEBAPP_URL', undefined);
  reloadConfiguration();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  reloadConfiguration();
});

it('keeps URL-only sign-ins attached to their own address after storage selection', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first);
    await writeCredentialsTokenOnly({ token: 'first-sign-in' });
    const firstPath = configuration.privateKeyFile;
    const secondId = deriveServerIdFromUrl(second);
    const secondPath = join(configuration.serversDir, secondId, 'access.key');
    const observationsPath = join(dir, 'server-profile-observations.json');

    // Construct two invocations with the same stored record, without relying on an ID algorithm.
    await mkdir(dirname(secondPath), { recursive: true });
    await copyFile(firstPath, secondPath);
    const observations = JSON.parse(await readFile(observationsPath, 'utf8').catch(() => '{}'));
    await writeFile(observationsPath, JSON.stringify({
      ...observations, [secondId]: observations[configuration.activeServerId] ?? {},
    }));
    const before = await readFile(secondPath, 'utf8');

    await applyServerSelectionFromArgs(['--server-url', second]);
    expect(configuration.privateKeyFile).toBe(secondPath);
    expect(await readStoredCredentials()).toBeNull();
    select(second);
    expect(await readStoredCredentials()).toBeNull();
    await expect(writeCredentialsTokenOnly({ token: 'second-sign-in' })).rejects.toThrow();
    await clearCredentials();
    expect(await readFile(secondPath, 'utf8')).toBe(before);

    // Saving a separate profile gives the second Home its own sign-in.
    await applyServerSelectionFromArgs(['--server-url', second, '--persist']);
    expect(await readStoredCredentials()).toBeNull();
    await writeCredentialsTokenOnly({ token: 'second-sign-in' });
    expect((await readStoredCredentials())?.token).toBe('second-sign-in');
    select(first);
    expect((await readStoredCredentials())?.token).toBe('first-sign-in');
  });
});

it.each([false, true])('recovers a fresh sign-in at a different address (explicit Home ID: %s)', async (explicit) => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    const previousAddress = explicit ? 'http://127.0.0.1:38001' : first;
    const newAddress = explicit ? 'http://127.0.0.1:38002' : second;
    const sharedId = explicit ? 'local-stack' : deriveServerIdFromUrl(newAddress);
    select(previousAddress, sharedId);
    await writeCredentialsTokenOnly({ token: 'first-sign-in' });
    const firstPath = configuration.privateKeyFile;
    const before = await readFile(firstPath, 'utf8');
    await expect(readFile(configuration.settingsFile)).rejects.toMatchObject({ code: 'ENOENT' });

    select(newAddress, explicit ? sharedId : undefined);
    expect(configuration.privateKeyFile).toBe(firstPath);
    expect(await readStoredCredentials()).toBeNull();
    await expect(writeCredentialsTokenOnlyForServerId(sharedId, { token: 'refresh' })).rejects.toThrow(/^Not signed in$/);
    const error = await writeCredentialsTokenOnly({ token: 'second-sign-in' }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toContain('This computer keeps a sign-in for another address here.');
    await expect(handleAuthLogin([])).rejects.toThrow(message);

    const mustUnset = message.includes('Unset HAPPIER_ACTIVE_SERVER_ID, then run');
    expect(mustUnset).toBe(explicit);
    if (mustUnset) vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
    const flags = message.match(/--server-url <address> --persist/)?.[0];
    expect(flags).toBeDefined();
    await applyServerSelectionFromArgs(flags!.replace('<address>', newAddress).split(' '));
    await writeCredentialsTokenOnly({ token: 'second-sign-in' });
    expect((await readStoredCredentials())?.token).toBe('second-sign-in');
    expect(await readFile(firstPath, 'utf8')).toBe(before);
    select(previousAddress, sharedId);
    expect((await readStoredCredentials())?.token).toBe('first-sign-in');
  });
});

it.each(['clear', 'remove', 'deliberate'] as const)('binds a fresh sign-in after the previous file is gone (%s)', async (signOut) => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    const previousAddress = 'http://127.0.0.1:38001';
    const newAddress = 'http://127.0.0.1:38002';
    const id = 'local-stack';
    select(previousAddress, id);
    await writeCredentialsTokenOnly({ token: 'first-sign-in' });
    const path = configuration.privateKeyFile;
    if (signOut === 'remove') await removeStoredCredentialsForServerId(id);
    else await clearCredentials(signOut === 'deliberate' ? { deliberateSignOut: true } : {});
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    const observationsPath = join(dir, 'server-profile-observations.json');
    expect(JSON.parse(await readFile(observationsPath, 'utf8'))[id]?.credentialHomeAddress).toBeUndefined();

    select(newAddress, id);
    expect(await hasDeliberateHomeSignOut(id)).toBe(signOut === 'deliberate');
    await writeCredentialsTokenOnly({ token: 'second-sign-in' });
    expect((await readStoredCredentials())?.token).toBe('second-sign-in');
    expect(JSON.parse(await readFile(observationsPath, 'utf8'))[id])
      .toMatchObject({ credentialHomeAddress: createServerAddressComparableKey(newAddress) });
    await clearDeliberateHomeSignOut(id);
    expect(await hasDeliberateHomeSignOut(id)).toBe(false);
    select(previousAddress, id);
    expect(await readStoredCredentials()).toBeNull();
  });
});

it.each([
  ['token only', () => writeCredentialsTokenOnlyForServerId('local-stack', { token: 'second-sign-in' })],
  ['whole', () => writeStoredCredentialsForServerId('local-stack', { token: 'second-sign-in', encryption: null })],
] as const)('ends a deliberate sign-out when a new sign-in is saved for that profile (%s)', async (_name, save) => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first, 'local-stack');
    await writeCredentialsTokenOnly({ token: 'first-sign-in' });
    await clearCredentials({ deliberateSignOut: true });
    expect(await hasDeliberateHomeSignOut('local-stack')).toBe(true);
    await save();
    expect((await readStoredCredentials())?.token).toBe('second-sign-in');
    expect(await hasDeliberateHomeSignOut('local-stack')).toBe(false);
  });
});

it('keeps an open sign-in usable while a refresh replaces its file', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first);
    await writeCredentialsTokenOnly({ token: 'first-sign-in' });
    const path = configuration.privateKeyFile;
    const open = fsPromises.open;
    let refreshed = false;
    const boundary = vi.spyOn(fsPromises, 'open').mockImplementation(async (file, ...args) => {
      const handle = await open(file, ...args);
      if (file === path && !refreshed) {
        refreshed = true;
        try {
          await writeCredentialsTokenOnlyForServerId(configuration.activeServerId, { token: 'refreshed-sign-in' });
        } catch (error) {
          await handle.close();
          throw error;
        }
      }
      return handle;
    });
    try {
      expect((await readStoredCredentials())?.token).toBe('first-sign-in');
    } finally {
      boundary.mockRestore();
    }
    expect((await readStoredCredentials())?.token).toBe('refreshed-sign-in');
  });
});

it.each([false, true])('uses the named pairing address when the announced address is unreachable (saved profile: %s)', async (saved) => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(carrier);
    const id = configuration.activeServerId;
    if (saved) {
      await writeFile(configuration.settingsFile, JSON.stringify({
        schemaVersion: 5, activeServerId: id,
        servers: { [id]: { id, name: 'home', serverUrl: carrier, webappUrl: first } },
      }));
      select(carrier);
    }
    await writeCredentialsTokenOnly({ token: 'paired-sign-in' });
    await adoptServerProfileHomeConnectionDescriptor({
      descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_paired_home', canonicalServerUrl: first,
        endpoints: [{ kind: 'https', url: first }] },
      expectedProfileId: id, createIfMissing: !saved, observation: 'exact',
    });

    select(carrier);
    expect(configuration.activeServerId).toBe(id);
    expect((await readStoredCredentials())?.token).toBe('paired-sign-in');
    expect(configuration.apiServerUrl).toBe(carrier);

    await applyServerSelectionFromArgs(['--server-url', carrier]);
    expect(configuration.activeServerId).toBe(id);
    expect((await readStoredCredentials())?.token).toBe('paired-sign-in');
    expect(configuration.apiServerUrl).toBe(carrier);
  });
});

it('refuses another loopback address that resolves to the same profile after learning a Home descriptor', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    const unrelated = 'http://127.0.0.1:38002';
    const id = deriveServerIdFromUrl(unrelated);
    select(carrier, id);
    await writeFile(configuration.settingsFile, JSON.stringify({
      schemaVersion: 5, activeServerId: id,
      servers: { [id]: { id, name: 'home', serverUrl: carrier, webappUrl: first } },
    }));
    select(carrier, id);
    await writeCredentialsTokenOnly({ token: 'paired-sign-in' });
    await adoptServerProfileHomeConnectionDescriptor({
      descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_paired_home', canonicalServerUrl: first,
        endpoints: [{ kind: 'https', url: first }] },
      expectedProfileId: id, observation: 'exact',
    });

    select(first);
    expect((await readStoredCredentials())?.token).toBe('paired-sign-in');
    const pairedKeyFile = configuration.privateKeyFile;
    select(unrelated);
    expect(configuration.privateKeyFile).toBe(pairedKeyFile);
    expect(await readStoredCredentials()).toBeNull();
  });
});

it('uses the saved Home addresses for a URL-only environment selection', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first);
    const id = deriveServerIdFromUrl(second);
    await writeFile(configuration.settingsFile, JSON.stringify({
      schemaVersion: 5, activeServerId: id,
      servers: { [id]: { id, name: 'first', serverUrl: first, localServerUrl: carrier, webappUrl: first } },
    }));
    select(first);
    await mkdir(dirname(configuration.privateKeyFile), { recursive: true });
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: 'saved-sign-in' }));

    select(second);
    expect(configuration.activeServerId).toBe(id);
    expect(configuration.unboundHomeAddress).toBe(true);
    expect(await readStoredCredentials()).toBeNull();

    select(carrier, id);
    expect((await readStoredCredentials())?.token).toBe('saved-sign-in');
    select(first);
    expect((await readStoredCredentials())?.token).toBe('saved-sign-in');

    await writeFile(join(dir, 'server-profile-observations.json'), '{');
    select(second);
    expect(await readStoredCredentials()).toBeNull();
    select(carrier, id);
    expect((await readStoredCredentials())?.token).toBe('saved-sign-in');
  });
});

it('binds an old URL-only sign-in and keeps the canonical address through child environments', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select('https://FIRST.example.test/');
    const id = configuration.activeServerId;
    await mkdir(dirname(configuration.privateKeyFile), { recursive: true });
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: 'old-sign-in' }));
    const observationsPath = join(dir, 'server-profile-observations.json');
    await writeFile(observationsPath, JSON.stringify({ [id]: { credentialHomeAddress: 42 } }));
    expect((await readStoredCredentials())?.token).toBe('old-sign-in');

    expect(JSON.parse(await readFile(observationsPath, 'utf8'))[id]).toMatchObject({ credentialHomeAddress: first });

    select(carrier, id, first);
    expect((await readStoredCredentials())?.token).toBe('old-sign-in');
    for (const [key, value] of Object.entries(buildDaemonOwnedSpawnChildEnv())) vi.stubEnv(key, value);
    reloadConfiguration();
    expect((await readStoredCredentials())?.token).toBe('old-sign-in');
  });
});

it('keeps a legacy sign-in usable when profile observations are damaged', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first);
    await mkdir(dirname(configuration.privateKeyFile), { recursive: true });
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: 'old-sign-in' }));
    const observationsPath = join(dir, 'server-profile-observations.json');
    await writeFile(observationsPath, '{');
    expect((await readStoredCredentials())?.token).toBe('old-sign-in');
    expect(await readFile(observationsPath, 'utf8')).toBe('{');
  });
});

it('keeps a legacy sign-in usable when its address cannot be recorded', async () => {
  await withTempDir('happier-credential-address-', async dir => {
    vi.stubEnv('HAPPIER_HOME_DIR', dir);
    select(first);
    await mkdir(dirname(configuration.privateKeyFile), { recursive: true });
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: 'old-sign-in' }));
    const writeFileSync = fs.writeFileSync;
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((path, ...args) => {
      if (typeof path === 'string' && path.includes('server-profile-observations.json.tmp')) {
        throw Object.assign(new Error('Read-only file system'), { code: 'EROFS' });
      }
      return writeFileSync(path, ...args);
    });
    try {
      expect((await readStoredCredentials())?.token).toBe('old-sign-in');
    } finally {
      write.mockRestore();
    }
    await expect(readFile(join(dir, 'server-profile-observations.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
