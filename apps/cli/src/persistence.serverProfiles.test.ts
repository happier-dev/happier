import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('server profile persistence', () => {
  const previousHomeDir = process.env.HAPPIER_HOME_DIR;
  const previousActiveServerId = process.env.HAPPIER_ACTIVE_SERVER_ID;
  const tempDirs: string[] = [];

  afterEach(() => {
    if (previousHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = previousHomeDir;
    if (previousActiveServerId === undefined) delete process.env.HAPPIER_ACTIVE_SERVER_ID;
    else process.env.HAPPIER_ACTIVE_SERVER_ID = previousActiveServerId;
    delete process.env.HAPPIER_SERVER_URL;
    delete process.env.HAPPIER_WEBAPP_URL;
    vi.resetModules();
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('loads serverUrl/webappUrl from active server profile when env vars are unset', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-server-profiles-'));
    tempDirs.push(homeDir);
    process.env.HAPPIER_HOME_DIR = homeDir;
    delete process.env.HAPPIER_SERVER_URL;
    delete process.env.HAPPIER_WEBAPP_URL;
    delete process.env.HAPPIER_ACTIVE_SERVER_ID;

    writeFileSync(
      join(homeDir, 'settings.json'),
      JSON.stringify(
        {
          schemaVersion: 5,
          onboardingCompleted: true,
          activeServerId: 's1',
          servers: {
            s1: {
              id: 's1',
              name: 'selfhost',
              serverUrl: 'https://stack.example.test',
              webappUrl: 'https://app.example.test',
              createdAt: 1,
              updatedAt: 1,
              lastUsedAt: 1,
            },
          },
          machineIdByServerId: {},
          machineIdConfirmedByServerByServerId: {},
          lastChangesCursorByServerIdByAccountId: {},
        },
        null,
        2,
      ),
    );

    vi.resetModules();
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('https://stack.example.test');
    expect(configuration.webappUrl).toBe('https://app.example.test');
  });

  it('parses one settings revision for configuration, async settings and sync Home identity', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-settings-snapshot-'));
    tempDirs.push(homeDir);
    process.env.HAPPIER_HOME_DIR = homeDir;
    const settingsPath = join(homeDir, 'settings.json');
    const source = (homeServerIdentityId: string) => JSON.stringify({
      schemaVersion: 6, activeServerId: 'snapshot-profile', onboardingCompleted: true,
      servers: { 'snapshot-profile': {
        id: 'snapshot-profile', name: 'Snapshot', serverUrl: 'https://home.example.test', webappUrl: 'https://app.example.test',
        createdAt: 1, updatedAt: 1, homeConnectionDescriptorAuthority: 'exact',
        homeConnectionDescriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: 'https://home.example.test', revision: 1,
          endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
      } },
    });
    const at = new Date('2026-01-01T00:00:00.000Z');
    const initial = source('srv_snapshot_a');
    writeFileSync(settingsPath, initial);
    utimesSync(settingsPath, at, at);
    vi.resetModules();
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const { readSettings } = await import('./persistence');
      const { readKnownServerProfileHomeIdentityIdSync } = await import('./server/serverProfiles');
      const first = await readSettings();
      first.servers!['snapshot-profile'].name = 'caller-local mutation';
      expect((await readSettings()).servers!['snapshot-profile'].name).toBe('Snapshot');
      expect(readKnownServerProfileHomeIdentityIdSync('snapshot-profile')).toBe('srv_snapshot_a');
      expect(parse.mock.calls.filter(([text]) => text === initial)).toHaveLength(1);

      const next = source('srv_snapshot_b');
      writeFileSync(`${settingsPath}.next`, next);
      utimesSync(`${settingsPath}.next`, at, at);
      renameSync(`${settingsPath}.next`, settingsPath);
      expect(readKnownServerProfileHomeIdentityIdSync('snapshot-profile')).toBe('srv_snapshot_b');
      expect((await readSettings()).servers!['snapshot-profile'].homeConnectionDescriptor?.homeServerIdentityId).toBe('srv_snapshot_b');
      expect(parse.mock.calls.filter(([text]) => text === next)).toHaveLength(1);

      rmSync(settingsPath);
      expect(readKnownServerProfileHomeIdentityIdSync('snapshot-profile')).toBeNull();
      expect((await readSettings()).servers?.['snapshot-profile']).toBeUndefined();
    } finally {
      parse.mockRestore();
    }
  });

  it('writes credentials to a per-server access.key file', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-server-cred-'));
    tempDirs.push(homeDir);
    process.env.HAPPIER_HOME_DIR = homeDir;
    delete process.env.HAPPIER_SERVER_URL;
    delete process.env.HAPPIER_WEBAPP_URL;
    delete process.env.HAPPIER_ACTIVE_SERVER_ID;

    writeFileSync(
      join(homeDir, 'settings.json'),
      JSON.stringify(
        {
          schemaVersion: 5,
          onboardingCompleted: true,
          activeServerId: 'cloud',
          servers: {
            cloud: {
              id: 'cloud',
              name: 'cloud',
              serverUrl: 'https://api.happier.dev',
              webappUrl: 'https://app.happier.dev',
              createdAt: 1,
              updatedAt: 1,
              lastUsedAt: 1,
            },
          },
          machineIdByServerId: {},
          machineIdConfirmedByServerByServerId: {},
          lastChangesCursorByServerIdByAccountId: {},
        },
        null,
        2,
      ),
    );

    vi.resetModules();
    const { writeCredentialsLegacy } = await import('./persistence');

    await writeCredentialsLegacy({ secret: new Uint8Array(32).fill(2), token: 't' });

    const expected = join(homeDir, 'servers', 'cloud', 'access.key');
    expect(existsSync(expected)).toBe(true);
  });
});
