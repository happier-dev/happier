import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const terminal = vi.hoisted(() => ({ answer: '', interactive: true, questions: 0 }));
// The terminal is a system boundary.
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...(await importOriginal<typeof import('@/terminal/prompts/promptInput')>()),
  isInteractiveTerminal: () => terminal.interactive,
  promptInput: async () => { terminal.questions += 1; return terminal.answer; },
}));

import { configuration, reloadConfiguration } from '@/configuration';
import { getActiveServerProfile, listServerProfiles } from '@/server/serverProfiles';
import { resolveCurrentCliHomeTarget } from '@/server/homeTarget';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { spawnStoppableHttpDaemon, writeDaemonStateFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { handleServerCommand } from './server';

const CLOUD_URL = 'https://api.happier.dev';
/** What the published CLI is built with. */
const PUBLISHED_DEFAULTS = JSON.stringify({ accountService: { url: CLOUD_URL }, home: { url: CLOUD_URL, webappUrl: 'https://cloud.happier.dev' } });

describe('happier server remove for Happier Cloud', () => {
  let home = '';
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_BUILD_DEFAULT_PROFILE_JSON']);

  beforeEach(async () => {
    Object.assign(terminal, { answer: '', interactive: true, questions: 0 });
    home = await createTempDir('happier-remove-cloud-');
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_BUILD_DEFAULT_PROFILE_JSON: PUBLISHED_DEFAULTS });
    reloadConfiguration();
  });
  afterEach(async () => {
    env.restore();
    reloadConfiguration();
    await removeTempDir(home);
  });

  async function server(...args: string[]): Promise<string> {
    const output = captureConsoleText();
    try {
      await handleServerCommand(args);
      return output.text();
    } finally {
      output.restore();
      // The next command is a new process that reads the settings file again.
      reloadConfiguration();
    }
  }

  const save = async (settings: unknown) => {
    await writeFile(join(home, 'settings.json'), JSON.stringify(settings));
    reloadConfiguration();
  };
  const cloud = { id: 'cloud', name: 'Happier Cloud', serverUrl: CLOUD_URL, webappUrl: 'https://cloud.happier.dev', createdAt: 0, updatedAt: 0 };

  it.each([
    { saved: 'by an earlier version', settings: { schemaVersion: 6, onboardingCompleted: true, activeServerId: 'cloud', servers: { cloud } }, name: 'cloud' },
    { saved: 'before Homes were saved', settings: { schemaVersion: 4, onboardingCompleted: true }, name: 'Happier Cloud' },
    { saved: 'as the default of this build', settings: null, name: CLOUD_URL },
  ])('stays removed when it was saved $saved', async ({ settings, name }) => {
    if (settings) await save(settings);
    expect(configuration.serverUrl).toBe(CLOUD_URL);
    // Versions that didn't save Homes kept one sign-in for all.
    const signIn = settings?.schemaVersion === 4 ? join(home, 'access.key') : join(home, 'servers', configuration.activeServerId, 'access.key');
    await mkdir(join(signIn, '..'), { recursive: true });
    await writeFile(signIn, JSON.stringify({ token: 'cloud-token' }));

    expect(await server('remove', name)).toContain('happier setup');

    expect(existsSync(signIn)).toBe(false);
    // Nothing is left to sign in to or connect to, for any later command or the background service.
    expect(configuration).toMatchObject({ serverUrl: '', apiServerUrl: '', webappUrl: '' });
    expect(await getActiveServerProfile({ required: false })).toBeNull();
    expect(await server('list')).toContain('happier setup');
    expect(await server('current')).toContain('happier setup');
    await expect(getActiveServerProfile()).rejects.toThrow('happier setup');
    // What signing in and starting the background service would connect to.
    await expect(resolveCurrentCliHomeTarget()).rejects.toThrow('happier setup');
    expect(await listServerProfiles()).toEqual([]);
    // Older versions read the same fields.
    expect(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'))).toMatchObject({ activeServerId: '', servers: {} });
    // The sign-in service is a separate default and stays.
    expect(configuration.buildDefaultProfile.accountService?.url).toBe(CLOUD_URL);

    // Another Home doesn't bring it back, saved or selected.
    await server('add', '--name', 'Mine', '--server-url', 'https://mine.example.test', '--no-use', '--yes');
    expect(configuration.serverUrl).toBe('');
    await server('use', 'Mine');
    expect(configuration.serverUrl).toBe('https://mine.example.test');
    expect((await listServerProfiles()).map(profile => profile.id)).toEqual(['Mine']);
  });

  it('can be added and used again, also by its old name', async () => {
    await save({ schemaVersion: 6, onboardingCompleted: true, activeServerId: 'cloud', servers: { cloud } });
    await server('remove', 'cloud');

    await server('add', '--name', 'cloud', '--server-url', CLOUD_URL, '--no-use', '--yes');
    expect(configuration.serverUrl).toBe('');
    expect(await getActiveServerProfile({ required: false })).toBeNull();
    await expect(resolveCurrentCliHomeTarget()).rejects.toThrow('happier server use');

    await server('use', 'cloud');

    expect(configuration).toMatchObject({ activeServerId: 'cloud', serverUrl: CLOUD_URL, webappUrl: 'https://cloud.happier.dev' });
    expect(await listServerProfiles()).toMatchObject([{ id: 'cloud', name: 'Happier Cloud' }]);
  });

  it('names the saved Homes, not setup, when removing the active one leaves others', async () => {
    const saved = (id: string) => ({ id, name: id, serverUrl: `https://${id}.example.test`, webappUrl: `https://${id}.example.test`, createdAt: 0, updatedAt: 0 });
    await save({ schemaVersion: 6, onboardingCompleted: true, activeServerId: 'mine', servers: { mine: saved('mine'), work: saved('work') } });

    for (const text of [await server('remove', 'mine'), await server('current')]) {
      expect(text).toContain('happier server use <name>');
      expect(text).not.toContain('happier setup');
    }
    expect(configuration.serverUrl).toBe('');
  });

  describe('with the recovery key of the removed entry on this computer', () => {
    const key = new Uint8Array(32).fill(7);
    // Nothing answers there, so nothing shows another copy.
    const url = 'http://127.0.0.1:9';
    const entry = { id: 'work', name: 'Work', serverUrl: url, webappUrl: url, createdAt: 0, updatedAt: 0 };
    const keyFile = () => join(home, 'servers', 'work', 'access.key');
    const settings = async () => JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'));
    beforeEach(async () => {
      await save({ schemaVersion: 6, onboardingCompleted: true, activeServerId: 'cloud', servers: { cloud, work: entry } });
      await writeStoredCredentialsForServerId('work', { token: 'work-token', encryption: { type: 'legacy', secret: key } });
    });

    it('asks first, and Enter keeps the entry, its key and its background service', async () => {
      const port = await reserveEphemeralPort();
      const daemon = spawnStoppableHttpDaemon(port, 0, { controlToken: 'fixture-token' });
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        await writeDaemonStateFixture(home, 'work', { pid: daemon.pid, httpPort: port, controlToken: 'fixture-token' });

        const text = await server('remove', 'Work');

        expect(terminal.questions).toBe(1);
        expect(text).toContain('may be the only copy');
        expect(text).toContain(keyFile());
        expect(existsSync(keyFile())).toBe(true);
        expect(Object.keys((await settings()).servers)).toEqual(['cloud', 'work']);
        expect(process.kill(daemon.pid, 0)).toBe(true);
      } finally {
        await daemon.kill();
      }
    });

    it.each([{ how: 'after yes', answer: 'y', interactive: true, args: [], questions: 1 },
      { how: 'with --yes', answer: '', interactive: false, args: ['--yes'], questions: 0 }])(
      'removes the entry and its key $how', async ({ answer, interactive, args, questions }) => {
        Object.assign(terminal, { answer, interactive });
        await server('remove', 'work', ...args);
        expect(terminal.questions).toBe(questions);
        expect(existsSync(keyFile())).toBe(false);
        expect(Object.keys((await settings()).servers)).toEqual(['cloud']);
      });

    it('refuses without a terminal and with --json, names --yes, and removes nothing', async () => {
      const answer = JSON.parse(await server('remove', 'work', '--json'));
      expect(answer).toMatchObject({ ok: false, kind: 'server_remove', error: { code: 'invalid_arguments' } });
      expect(answer.error.message).toContain('--yes');
      terminal.interactive = false;
      await expect(server('remove', 'work')).rejects.toThrow('--yes');
      expect(terminal.questions).toBe(0);
      expect(existsSync(keyFile())).toBe(true);
      expect(Object.keys((await settings()).servers)).toEqual(['cloud', 'work']);
    });
  });

  it('keeps showing Cloud for a settings file that never recorded a Home', async () => {
    await save({ schemaVersion: 6, onboardingCompleted: true });
    expect(configuration.serverUrl).toBe(CLOUD_URL);
    expect(await listServerProfiles()).toMatchObject([{ serverUrl: CLOUD_URL }]);
  });
});
