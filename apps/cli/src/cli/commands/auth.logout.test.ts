import { randomUUID } from 'node:crypto';
import { readMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile, readFile, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import axios, { AxiosError } from 'axios';
import fastify from 'fastify';

const terminal = vi.hoisted(() => ({ answer: '', interactive: true, questions: 0 }));
// The terminal is a system boundary; logout and the SkillStore stay real.
vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...(await importOriginal<typeof import('@/terminal/prompts/promptInput')>()),
  isInteractiveTerminal: () => terminal.interactive,
  promptInput: async () => { terminal.questions += 1; return terminal.answer; },
}));

import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { configuration, reloadConfiguration } from '@/configuration';
import { readAccountChangesCursors, readStoredCredentials, writeCredentialsDataKey, writeCredentialsLegacy, writeCredentialsTokenOnly, writeStoredCredentialsForServerId } from '@/persistence';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { spawnStoppableHttpDaemon, withConfiguredDaemonTestHome, writeDaemonStateFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { applyResolvedServerSelection, resolveServerSelectionFromArgs } from '@/server/serverSelection';
import { listServerProfiles, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { createSkillStore } from '@/prompts/skills/store/skillStore';

import { handleAuthCommand } from './auth';

async function materializeLogoutSkill(homeDir: string) {
  const store = createSkillStore({ happyHomeDir: homeDir });
  const files = [
    { path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: Buffer.from('Logout fixture skill').toString('base64') },
    { path: 'scripts/run.sh', contentKind: 'utf8' as const, contentBase64: Buffer.from('#!/bin/sh\ntrue\n').toString('base64'), unixMode: 0o755 },
  ];
  const digest = computePromptBundleDigestV1({ v: 1, entries: files, createdAtMs: 0, updatedAtMs: 0 });
  const materialized = await store.ensureSkillSessionDir({ ownerKey: 'logout-session', nativeDisables: [],
    items: [{ skillId: 'logout-skill', name: 'logout-skill', files, digest }] });
  expect(materialized.failed).toEqual([]);
  return { store, cachePath: join(homeDir, 'skills', 'cache', digest.slice(7)) };
}

describe('happier auth logout', () => {
  beforeEach(() => { Object.assign(terminal, { answer: '', interactive: true, questions: 0 }); });

  describe('with the recovery key on this computer', () => {
    const secret = new Uint8Array(32).fill(7);
    const homeUrl = 'https://home.test';

    /** Runs one logout; the Home's network is the boundary and answers whether the Account has a password. */
    async function logout(args: string[], home: Readonly<{ password?: true; encryptionMode?: 'plain' }>,
      check: (result: Readonly<{ text: string; error: unknown; homeDir: string; keyFile: string; signOuts: number }>) => Promise<void>,
      prepare: () => Promise<void> = () => writeCredentialsLegacy({ token: 'key-token', secret })) {
      await withConfiguredDaemonTestHome({ prefix: 'auth-logout-key-', env: { HAPPIER_SERVER_URL: homeUrl, HAPPIER_WEBAPP_URL: homeUrl } },
        async ({ homeDir }) => {
          await prepare();
          const originalAdapter = axios.defaults.adapter;
          let signOuts = 0;
          axios.defaults.adapter = async config => {
            const { pathname } = new URL(axios.getUri(config));
            if (pathname === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) signOuts += 1;
            else if (pathname !== '/v1/account/security') throw new AxiosError('offline', 'ERR_NETWORK');
            return { status: 200, statusText: 'OK', headers: {}, config, data: pathname === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1
              ? { status: 'signed_out' }
              : { v: 1, encryptionMode: home.encryptionMode ?? 'e2ee', nativeEmail: null,
                  password: home.password ? { status: 'enrolled', revision: 1 } : { status: 'not_enrolled', revision: null } } };
          };
          const output = captureConsoleText();
          let error: unknown;
          const keyFile = configuration.privateKeyFile;
          try {
            await handleAuthCommand(['logout', ...args]).catch((reason: unknown) => { error = reason; });
          } finally {
            output.restore();
            axios.defaults.adapter = originalAdapter;
          }
          await check({ text: output.text(), error, homeDir, keyFile, signOuts });
        });
    }

    it('asks before removing what may be the only copy, says how to save it, and keeps everything on Enter', async () => {
      await logout([], {}, async ({ text, keyFile, signOuts }) => {
        expect(terminal.questions).toBe(1);
        expect(text).toMatch(/may be the only copy/iu);
        expect(text).toContain(keyFile);
        // The advice names a value that really is the recovery key.
        const stored = JSON.parse(await readFile(keyFile, 'utf8'));
        expect(parseRecoveryKey(stored.secret)).toEqual({ ok: true, bytes: secret });
        expect(signOuts).toBe(0);
      });
    });

    it.each([
      { name: 'after yes', answer: 'y', args: [], home: {}, questions: 1 },
      { name: 'with --yes and no terminal', interactive: false, args: ['--yes'], home: {}, questions: 0 },
      { name: 'when a password at the Home also opens it', args: [], home: { password: true as const }, questions: 0 },
    ])('signs out $name', async ({ answer = '', interactive = true, args, home, questions }) => {
      Object.assign(terminal, { answer, interactive });
      await logout(args, home, async ({ error, keyFile, signOuts }) => {
        expect(error).toBeUndefined();
        expect(terminal.questions).toBe(questions);
        expect(signOuts).toBe(1);
        expect(existsSync(keyFile)).toBe(false);
      });
    });

    it('asks for the kept key of a Plain Account, which its password does not open', async () => {
      await logout([], { password: true, encryptionMode: 'plain' }, async ({ keyFile }) => {
        expect(terminal.questions).toBe(1);
        expect(existsSync(keyFile)).toBe(true);
      });
    });

    it.each([[[]], [['--all']]])('refuses without a terminal and without --yes, and removes nothing (%j)', async args => {
      terminal.interactive = false;
      await logout(args, {}, async ({ error, homeDir, keyFile, signOuts }) => {
        expect(String(error)).toContain('--yes');
        expect(String(error)).toContain(keyFile);
        expect(terminal.questions).toBe(0);
        expect(signOuts).toBe(0);
        expect(existsSync(homeDir)).toBe(true);
        expect(existsSync(keyFile)).toBe(true);
      });
    });

    it('asks once for --all, however many Homes keep a key here', async () => {
      const second = 'second';
      await logout(['--all'], {}, async ({ text, homeDir, keyFile }) => {
        expect(terminal.questions).toBe(1);
        expect(text).toContain(keyFile);
        expect(text).toContain(join(homeDir, 'servers', second, 'access.key'));
        expect(existsSync(keyFile)).toBe(true);
      }, async () => {
        await writeCredentialsLegacy({ token: 'key-token', secret });
        await writeStoredCredentialsForServerId(second, { token: 'other-token', encryption: { type: 'legacy', secret } });
      });
    });

    it.each([
      { folder: '.happier', hosted: true }, { folder: 'linked', hosted: true }, { folder: 'linked', hosted: false },
    ])('keeps the Homes hosted on this computer, with their data, when --all removes the sign-ins ($folder, hosted: $hosted)', async ({ folder, hosted }) => {
      // Inside the default Happier folder: a user-mode Home per release channel, and the Stacks of hstack.
      const user = await mkdtemp(join(tmpdir(), 'happier-logout-home-'));
      const happier = join(user, folder);
      await mkdir(join(user, '.happier'));
      if (folder === 'linked') await symlink(join(user, '.happier'), happier, process.platform === 'win32' ? 'junction' : 'dir');
      const kept = hosted ? ['self-host', 'self-host-preview', 'stacks'] : [];
      const data = kept.map(name => join(happier, name, 'data', 'home.sqlite'));
      try {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-kept-home-',
          env: { HOME: user, USERPROFILE: user, HAPPIER_HOME_DIR: happier, HAPPIER_STACK_STORAGE_DIR: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined } }, async () => {
          await writeCredentialsDataKey({ token: 'paired-token', publicKey: secret, machineKey: secret });
          const signIn = configuration.privateKeyFile;
          for (const file of data) {
            await mkdir(join(file, '..'), { recursive: true });
            await writeFile(file, 'home data');
          }
          const output = captureConsoleText();
          try {
            await handleAuthCommand(['logout', '--all', '--yes']);
          } finally {
            output.restore();
          }
          for (const file of data) expect(await readFile(file, 'utf8')).toBe('home data');
          expect(existsSync(signIn)).toBe(false);
          // The real folder is emptied, not only a link to it.
          expect((await readdir(join(user, '.happier')).catch(() => [])).sort()).toEqual(kept);
          for (const name of kept) expect(output.text()).toContain(join('.happier', name));
          if (hosted) expect(output.text()).toMatch(/kept/iu);
          else {
            expect(output.text()).not.toMatch(/kept/iu);
            // Nothing dangling is left where the next sign-in creates the folder.
            expect(await readdir(user)).toEqual([]);
          }
        });
      } finally {
        await rm(user, { recursive: true, force: true });
      }
    });

    it.each([{ args: ['--all'], other: {} }, { args: [], other: { HAPPIER_TOKEN: `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}` } }])(
      'treats a key file it cannot read as possibly the only key ($args)', async ({ args, other }) => {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-damaged-', env: { HAPPIER_SERVER_URL: homeUrl, HAPPIER_WEBAPP_URL: homeUrl, ...other } }, async () => {
          const keyFile = configuration.privateKeyFile;
          await mkdir(join(keyFile, '..'), { recursive: true });
          await writeFile(keyFile, '{"token":"cut off');
          terminal.interactive = false;
          const error = await handleAuthCommand(['logout', ...args]).catch((reason: unknown) => reason);
          expect(String(error)).toContain('may be the only copy');
          expect(String(error)).toContain(keyFile);
          expect(existsSync(keyFile)).toBe(true);
        });
      });

    it('signs out at once when only the keys of a paired computer are here', async () => {
      await logout([], {}, async ({ keyFile }) => {
        expect(terminal.questions).toBe(0);
        expect(existsSync(keyFile)).toBe(false);
      }, () => writeCredentialsDataKey({ token: 'paired-token', publicKey: secret, machineKey: secret }));
    });

    it('refuses an option it does not know instead of signing the active Home out', async () => {
      await logout(['--server', 'other'], {}, async ({ error, keyFile, signOuts }) => {
        expect(error).toMatchObject({ code: 'invalid_arguments' });
        expect(signOuts).toBe(0);
        expect(existsSync(keyFile)).toBe(true);
      });
    });
  });

  it('refuses logout-all without a terminal and without --yes, also when no key is here', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'auth-logout-all-refuse-' }, async ({ homeDir }) => {
      terminal.interactive = false;
      await expect(handleAuthCommand(['logout', '--all'])).rejects.toThrow('--yes');
      expect(existsSync(homeDir)).toBe(true);
    });
  });

  it.each([{ answer: 'y', removed: true }, { answer: '', removed: false }])(
    'retires immutable SkillStore data only after logout-all consent ($answer), without following outside links',
    async ({ answer, removed }) => {
      const outside = await mkdtemp(join(tmpdir(), 'happier-logout-outside-'));
      const sentinel = join(outside, 'keep.txt');
      await writeFile(sentinel, 'outside the selected profile');
      try {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-immutable-' }, async ({ homeDir }) => {
          const { store, cachePath } = await materializeLogoutSkill(homeDir);
          await symlink(outside, join(homeDir, 'skills', 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
          if (process.platform !== 'win32') expect((await stat(cachePath)).mode & 0o222).toBe(0);
          terminal.answer = answer;
          try {
            await handleAuthCommand(['logout', '--all']);
            expect(terminal.questions).toBe(1);
            expect(existsSync(homeDir)).toBe(!removed);
            expect(existsSync(cachePath)).toBe(!removed);
            expect(await readFile(sentinel, 'utf8')).toBe('outside the selected profile');
          } finally {
            // Existing store retirement paths also clean up an intentional RED.
            await store.releaseSkillSessionDirs('logout-session');
            await store.collectSkillCache({ libraryDigests: [] });
          }
        });
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    },
  );

  it('keeps the home and credentials when logout-all cannot confirm daemon shutdown', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'auth-logout-incomplete-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 500, { controlToken: 'logout-fixture-token' });
      const statePath = await writeDaemonStateFixture(homeDir, 'removed', { pid: child.pid, httpPort: port, controlToken: 'logout-fixture-token' });
      const credentialsPath = join(homeDir, 'servers', 'removed', 'access.key');
      await writeFile(credentialsPath, 'preserve-me');
      const { store, cachePath } = await materializeLogoutSkill(homeDir);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        await expect(handleAuthCommand(['logout', '--all', '--yes'])).rejects.toThrow(/daemon stop is incomplete/i);
        expect(existsSync(statePath)).toBe(true);
        expect(await readFile(credentialsPath, 'utf8')).toBe('preserve-me');
        expect(existsSync(cachePath)).toBe(true);
        expect(process.kill(child.pid, 0)).toBe(true);
      } finally {
        await child.kill();
        await store.releaseSkillSessionDirs('logout-session');
        await store.collectSkillCache({ libraryDigests: [] });
      }
    });
  });

  it('logs out only from the active server by default', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-auth-logout-'));
    const app = fastify();
    let bearerAtHome: string | undefined;
    let credentialPresentAtHome = false;
    app.post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, async request => {
      bearerAtHome = request.headers.authorization;
      credentialPresentAtHome = existsSync(join(home, 'servers', 'cloud', 'access.key'));
      return { status: 'signed_out' };
    });
    const restoreTransport = installAxiosFastifyAdapter({ app, origin: 'https://api.happier.dev' });
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const prevServerUrl = process.env.HAPPIER_SERVER_URL;
    const prevWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    const prevActiveServerId = process.env.HAPPIER_ACTIVE_SERVER_ID;

    try {
      process.env.HAPPIER_HOME_DIR = home;
      delete process.env.HAPPIER_SERVER_URL;
      delete process.env.HAPPIER_WEBAPP_URL;
      delete process.env.HAPPIER_ACTIVE_SERVER_ID;

      mkdirSync(join(home, 'servers', 'cloud'), { recursive: true });
      mkdirSync(join(home, 'servers', 'company'), { recursive: true });

      await writeFile(
        join(home, 'servers', 'cloud', 'access.key'),
        JSON.stringify({ token: 'tok_cloud', secret: Buffer.from('x').toString('base64') }, null, 2),
        'utf-8',
      );
      await writeFile(
        join(home, 'servers', 'company', 'access.key'),
        JSON.stringify({ token: 'tok_company', secret: Buffer.from('y').toString('base64') }, null, 2),
        'utf-8',
      );

      const settings = {
        schemaVersion: 5,
        onboardingCompleted: false,
        activeServerId: 'cloud',
        servers: {
          cloud: {
            id: 'cloud',
            name: 'Happier Cloud',
            serverUrl: 'https://api.happier.dev',
            webappUrl: 'https://app.happier.dev',
            createdAt: 0,
            updatedAt: 0,
            lastUsedAt: 0,
          },
          company: {
            id: 'company',
            name: 'Company',
            serverUrl: 'https://company.example.test',
            webappUrl: 'https://company.example.test',
            createdAt: 0,
            updatedAt: 0,
            lastUsedAt: 0,
          },
        },
        machineIdByServerId: { cloud: 'mid_cloud', company: 'mid_company' },
        machineIdConfirmedByServerByServerId: { cloud: true, company: true },
        lastChangesCursorByServerIdByAccountId: { cloud: { a: 1 }, company: { a: 2 } },
      };
      await writeFile(join(home, 'settings.json'), JSON.stringify(settings, null, 2), 'utf-8');

      reloadConfiguration();
      await handleAuthCommand(['logout']);

      expect(bearerAtHome).toBe('Bearer tok_cloud');
      expect(credentialPresentAtHome).toBe(true);
      expect(existsSync(join(home, 'servers', 'cloud', 'access.key'))).toBe(false);
      expect(existsSync(join(home, 'servers', 'company', 'access.key'))).toBe(true);

      await expect(readMachineRegistration('cloud')).resolves.toEqual({});
      await expect(readMachineRegistration('company')).resolves.toMatchObject({ machineId: 'mid_company' });
      const cursors = await readAccountChangesCursors();
      expect(cursors.cloud).toBeUndefined();
      expect(cursors.company?.a).toBe(2);

      // Company credentials file content is preserved.
      const companyRaw = JSON.parse(await readFile(join(home, 'servers', 'company', 'access.key'), 'utf-8'));
      expect(companyRaw.token).toBe('tok_company');
    } finally {
      restoreTransport();
      await app.close();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      if (prevServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = prevServerUrl;
      if (prevWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = prevWebappUrl;
      if (prevActiveServerId === undefined) delete process.env.HAPPIER_ACTIVE_SERVER_ID;
      else process.env.HAPPIER_ACTIVE_SERVER_ID = prevActiveServerId;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });
  it('signs this device out on every saved Home before removing local data and names the Homes it could not reach', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-auth-logout-all-'));
    const homes = { cloud: 'https://api.happier.dev', company: 'https://company.example.test', offline: 'https://offline.example.test' };
    const signedOutAt: Array<Readonly<{ origin: string; authorization: string | undefined; credentialPresent: boolean }>> = [];
    const originalAdapter = axios.defaults.adapter;
    // The Homes' network is the boundary; each reachable Home answers the released logout route.
    axios.defaults.adapter = async config => {
      const url = new URL(axios.getUri(config));
      if (url.origin === homes.offline) throw new AxiosError('offline', 'ERR_NETWORK');
      expect(url.pathname).toBe(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1);
      const serverId = Object.entries(homes).find(([, origin]) => origin === url.origin)?.[0] ?? 'unknown';
      signedOutAt.push({ origin: url.origin, authorization: config.headers?.Authorization as string | undefined,
        credentialPresent: existsSync(join(home, 'servers', serverId, 'access.key')) });
      return { status: 200, statusText: 'OK', headers: {}, config, data: { status: 'signed_out' } };
    };
    const prev = { home: process.env.HAPPIER_HOME_DIR, server: process.env.HAPPIER_SERVER_URL,
      webapp: process.env.HAPPIER_WEBAPP_URL, active: process.env.HAPPIER_ACTIVE_SERVER_ID };
    const output = captureConsoleText();
    try {
      process.env.HAPPIER_HOME_DIR = home;
      delete process.env.HAPPIER_SERVER_URL;
      delete process.env.HAPPIER_WEBAPP_URL;
      delete process.env.HAPPIER_ACTIVE_SERVER_ID;
      const servers: Record<string, unknown> = {};
      for (const [id, serverUrl] of Object.entries(homes)) {
        mkdirSync(join(home, 'servers', id), { recursive: true });
        await writeFile(join(home, 'servers', id, 'access.key'),
          JSON.stringify({ token: `tok_${id}`, secret: Buffer.from(id).toString('base64') }), 'utf-8');
        servers[id] = { id, name: `Home ${id}`, serverUrl, webappUrl: serverUrl, createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
      }
      await writeFile(join(home, 'settings.json'),
        JSON.stringify({ schemaVersion: 5, onboardingCompleted: false, activeServerId: 'cloud', servers }), 'utf-8');
      reloadConfiguration();

      await handleAuthCommand(['logout', '--all', '--yes']);

      expect(signedOutAt).toEqual(expect.arrayContaining([
        { origin: homes.cloud, authorization: 'Bearer tok_cloud', credentialPresent: true },
        { origin: homes.company, authorization: 'Bearer tok_company', credentialPresent: true },
      ]));
      expect(signedOutAt).toHaveLength(2);
      expect(existsSync(home)).toBe(false);
      expect(output.text()).toMatch(/signed out locally\. could not confirm sign-out/i);
      expect(output.text()).toContain(`Home offline (${homes.offline})`);
      expect(output.text()).not.toMatch(/Home (cloud|company) \(/);
    } finally {
      output.restore();
      axios.defaults.adapter = originalAdapter;
      for (const [key, value] of [['HAPPIER_HOME_DIR', prev.home], ['HAPPIER_SERVER_URL', prev.server],
        ['HAPPIER_WEBAPP_URL', prev.webapp], ['HAPPIER_ACTIVE_SERVER_ID', prev.active]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('clears the local sign-in and reports a partial result when the Home is unreachable', async () => {
    await withConfiguredDaemonTestHome({
      prefix: 'auth-logout-offline-',
      env: { HAPPIER_SERVER_URL: 'https://offline.test', HAPPIER_WEBAPP_URL: 'https://offline.test' },
    }, async () => {
      await writeCredentialsTokenOnly({ token: 'offline-token' });
      const originalAdapter = axios.defaults.adapter;
      axios.defaults.adapter = async () => { throw new AxiosError('offline', 'ERR_NETWORK'); };
      const output = captureConsoleText();
      try {
        await handleAuthCommand(['logout']);

        await expect(readStoredCredentials()).resolves.toBeNull();
        expect(output.text()).toMatch(/signed out locally/i);
        expect(output.text()).toMatch(/could not confirm.*Home/i);
      } finally {
        output.restore();
        axios.defaults.adapter = originalAdapter;
      }
    });
  });

  describe('after a day, when only the renewal credential still works', () => {
    const now = Math.floor(Date.now() / 1000);
    function issueSignIn() {
      const signInId = randomUUID();
      const signInToken = (exp: number) => `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: signInId, session: 'paired', exp,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
      const renewalCredential = (revision: number) => `hpr1.${signInId}.${revision}`;
      return { signInToken, renewalCredential,
        credentials: { token: signInToken(now - 3_600), refreshCredential: renewalCredential(0), encryption: null } };
    }

    /** A Home that accepts only the current token and each renewal credential once. */
    async function openHome(renewable = true) {
      const { signInToken, renewalCredential, credentials } = issueSignIn();
      let current = '';
      let renewal = credentials.refreshCredential;
      let renewals = 0;
      let signedIn = true;
      const app = fastify();
      app.get('/v1/features', async () => ({ features: {}, capabilities: {} }));
      app.post<{ Body: { refreshCredential: string } }>('/v1/auth/refresh-credential', async (request, reply) => {
        if (!renewable || request.body.refreshCredential !== renewal) return await reply.code(401).send({ error: 'invalid_refresh_credential' });
        renewals += 1;
        current = signInToken(now + 86_400 + renewals);
        renewal = renewalCredential(renewals);
        return { token: current, refreshCredential: renewal };
      });
      app.addHook('preHandler', async (request, reply) => {
        if (!request.url.startsWith('/v1/account')) return;
        if (request.headers.authorization !== `Bearer ${current}`) await reply.code(401).send({ error: 'invalid_token' });
      });
      app.get('/v1/account/security', async () => ({ v: 1, encryptionMode: 'e2ee', nativeEmail: null, password: { status: 'enrolled', revision: 1 } }));
      app.post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${current}`) return await reply.code(401).send({ error: 'invalid_token' });
        signedIn = false;
        return { status: 'signed_out' };
      });
      return { url: await app.listen({ host: '127.0.0.1', port: 0 }), signedIn: () => signedIn, credentials, close: () => app.close() };
    }

    it.each([
      // The question about the recovery key already renews this sign-in once.
      { args: [], renewable: true }, { args: ['--yes'], renewable: true }, { args: ['--all', '--yes'], renewable: true },
      { args: ['--yes'], renewable: false }, { args: ['--all', '--yes'], renewable: false },
    ])('signs out here, and says the Home did only when it answered so ($args, renewable: $renewable)', async ({ args, renewable }) => {
      const home = await openHome(renewable);
      try {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-expired-', env: { HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined } }, async () => {
          await setServerProfileEndpointsById({ id: 'saved', serverUrl: home.url, webappUrl: home.url, use: true });
          reloadConfiguration();
          await writeStoredCredentialsForServerId(configuration.activeServerId, { ...home.credentials,
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } });
          const keyFile = configuration.privateKeyFile;
          const output = captureConsoleText();
          try { await handleAuthCommand(['logout', ...args]); } finally { output.restore(); }
          expect(terminal.questions).toBe(0);
          expect(existsSync(keyFile)).toBe(false);
          expect(home.signedIn()).toBe(!renewable);
          if (renewable) expect(output.text()).not.toMatch(/could not confirm/iu);
          else expect(output.text()).toMatch(/signed out locally\. could not confirm/iu);
        });
      } finally { await home.close(); }
    });

    it.each([true, false])('ends an unsaved sign-in after logout-all when its Home is selected and names it otherwise (selected: %s)', async (selected) => {
      const saved = await openHome();
      const unsaved = await openHome();
      try {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-unsaved-home-' }, async () => {
          await setServerProfileEndpointsById({ id: 'saved', serverUrl: saved.url, webappUrl: saved.url, use: true });
          await writeStoredCredentialsForServerId('saved', saved.credentials);
          reloadConfiguration();
          const { selection } = await resolveServerSelectionFromArgs(['--server-url', unsaved.url, '--no-persist', 'auth', 'logout']);
          if (!selection) throw new Error('Expected an unsaved Home selection');
          await writeStoredCredentialsForServerId(selection.activeServerId, unsaved.credentials);
          expect((await listServerProfiles()).map(profile => profile.id)).toEqual(['saved']);
          if (selected) await applyResolvedServerSelection(selection);
          const output = captureConsoleText();
          try { await handleAuthCommand(['logout', '--all', '--yes']); } finally { output.restore(); }
          expect(saved.signedIn()).toBe(false);
          expect(unsaved.signedIn()).toBe(!selected);
          if (selected) expect(output.text()).not.toContain('Could not confirm');
          else {
            expect(output.text()).toContain('Could not confirm');
            expect(output.text()).toContain(selection.activeServerId);
          }
        });
      } finally { await saved.close(); await unsaved.close(); }
    });

    it('signs out of Homes that are not the active one at the address this computer uses for them', async () => {
      const active = await openHome();
      const other = await openHome();
      try {
        await withConfiguredDaemonTestHome({ prefix: 'auth-logout-local-address-', env: { HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined } }, async () => {
          for (const [id, localServerUrl, credentials] of [['active', active.url, active.credentials], ['other', other.url, other.credentials], ['gone', 'http://127.0.0.1:9', issueSignIn().credentials]] as const) {
            const serverUrl = `https://${id}.example.test`;
            await setServerProfileEndpointsById({ id, serverUrl, webappUrl: serverUrl, localServerUrl, use: id === 'active' });
            await writeStoredCredentialsForServerId(id, credentials);
          }
          reloadConfiguration();
          const output = captureConsoleText();
          try { await handleAuthCommand(['logout', '--all', '--yes']); } finally { output.restore(); }
          expect({ active: active.signedIn(), other: other.signedIn() }).toEqual({ active: false, other: false });
          expect(output.text()).toContain('(https://gone.example.test)');
          expect(output.text()).not.toContain('(https://other.example.test)');
        });
      } finally { await active.close(); await other.close(); }
    });
  });
});
