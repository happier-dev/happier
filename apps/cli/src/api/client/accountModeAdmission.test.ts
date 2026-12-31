import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';

// Boundary: a temporary HAPPIER_HOME_DIR holds real stored credentials and only
// the Home HTTP answer is injected; persistence and both mode owners are real.
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_API_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'HAPPIER_SESSION_REQUESTER_SESSION_ID']);
const terminalProvenance = { v: 1, kind: 'terminal', authority: 'account_automation' };
const tokenFor = (sub: string, nonce: string) =>
  `e30.${Buffer.from(JSON.stringify({ sub, nonce, tokenEpoch: 0, provenance: terminalProvenance })).toString('base64url')}.sig`;
const token = (nonce: string) => tokenFor('alice', nonce);
const DOWNGRADE = { code: 'account_mode_downgrade_unverified', canTryAgain: false };
const plainCurrentness = { mode: 'plain', version: 2, settingsVersion: 2, updatedAt: 2, signingKeyFingerprint: null, contentKeyFingerprint: null };
afterEach(() => { env.restore(); vi.resetModules(); });

async function withHome<T>(run: (modules: Awaited<ReturnType<typeof load>>) => Promise<T>): Promise<T> {
  return await withTempDir('mode-admission-', async home => {
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_API_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
    vi.resetModules();
    return await run(await load());
  });
}
async function load() {
  return {
    admission: await import('./accountModeAdmission'),
    persistence: await import('@/persistence'),
    mode: await import('./accountEncryptionMode'),
    currentness: await import('./accountEncryptionCurrentness'),
  };
}
const reads = (bearer: string, m: Awaited<ReturnType<typeof load>>) => ({
  mode: () => m.mode.readAccountEncryptionModeOnce({
    credentials: { token: bearer },
    request: async () => ({ status: 200, data: { mode: 'plain', updatedAt: 2 } }),
    scope: { token: bearer, serverBaseUrl: 'https://home.test' },
  }),
  currentness: () => m.currentness.fetchAccountEncryptionCurrentnessFromServer({
    token: bearer, serverBaseUrl: 'https://home.test', request: async () => ({ status: 200, data: plainCurrentness }),
  }),
});

describe('CLI Account mode downgrade pin', () => {
  it('refuses a Home-reported plain while this computer holds active Account E2EE keys', async () => {
    await withHome(async m => {
      const bearer = token('active');
      await m.persistence.writeCredentialsLegacy({ token: bearer, secret: new Uint8Array(32).fill(8) });
      await expect(reads(bearer, m).mode()).rejects.toMatchObject(DOWNGRADE);
      await expect(reads(bearer, m).currentness()).rejects.toMatchObject(DOWNGRADE);
    });
  });

  it('reads custody from the in-hand credential, not from a stored file or the selected profile', async () => {
    await withHome(async m => {
      // The selected profile is keyless; the caller holds active keys only in memory.
      await m.persistence.writeCredentialsTokenOnly({ token: token('profile') });
      const bearer = token('in-memory');
      const credentials = { token: bearer, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } };
      await expect(m.mode.readAccountEncryptionModeOnce({ credentials,
        request: async () => ({ status: 200, data: { mode: 'plain', updatedAt: 2 } }) })).rejects.toMatchObject(DOWNGRADE);
      await expect(m.currentness.fetchAccountEncryptionCurrentnessFromServer({ token: bearer, credentials, serverBaseUrl: 'https://home.test',
        request: async () => ({ status: 200, data: plainCurrentness }) })).rejects.toMatchObject(DOWNGRADE);
    });
  });

  it("refuses plain for the sign-in of an encrypted guest's Run, whose keys never came to this computer", async () => {
    await withHome(async m => {
      const bearer = token('guest');
      const credentials = m.persistence.bindHeldWorkflowRun({ token: bearer, encryption: null }, { runId: 'run',
        birth: { runDataKey: '', dataEncryptionKey: '', launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
          allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
      await expect(m.mode.readAccountEncryptionModeOnce({ credentials,
        request: async () => ({ status: 200, data: { mode: 'plain', updatedAt: 2 } }) })).rejects.toMatchObject(DOWNGRADE);
      await expect(m.currentness.fetchAccountEncryptionCurrentnessFromServer({ token: bearer, credentials, serverBaseUrl: 'https://home.test',
        request: async () => ({ status: 200, data: plainCurrentness }) })).rejects.toMatchObject(DOWNGRADE);
      // The same for a Session of that Run: its next input is never written in clear.
      const { resolveCredentialSessionContentCrypto, resolveExactSessionOrCredentialCryptoContext } = await import('@/session/transport/encryption/sessionEncryptionContext');
      const session = { id: 'step', encryptionMode: 'plain', dataEncryptionKey: null };
      await expect(resolveExactSessionOrCredentialCryptoContext({ credentials }, 'step', session)).rejects.toMatchObject(DOWNGRADE);
      expect(resolveCredentialSessionContentCrypto(credentials, session)).toEqual({ crypto: null, errorCode: DOWNGRADE.code });
      expect(resolveCredentialSessionContentCrypto({ token: bearer, encryption: null }, session).crypto).toEqual({ mode: 'plain', ctx: null });
    });
  });

  it('refuses plain for a Session whose private sign-in holds active keys, when only its token is at hand', async () => {
    await withHome(async m => {
      const { configuration } = await import('@/configuration');
      const { createRequesterSessionCredentialCustody } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
      const bearer = token('private');
      const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir, sessionId: 'session',
        attribution: { serverId: configuration.activeServerId, accountId: 'alice', machineId: 'machine', installationId: 'installation' },
        machineAdmission: { custodianAccountId: 'alice' },
        credentials: { token: bearer, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } } });
      env.patch({ HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: custody.path, HAPPIER_SESSION_REQUESTER_SESSION_ID: 'session' });
      expect((await m.persistence.readStoredCredentials())?.encryption, 'the Session holds keys').not.toBeNull();
      await expect(reads(bearer, m).mode()).rejects.toMatchObject(DOWNGRADE);
      await expect(reads(bearer, m).currentness()).rejects.toMatchObject(DOWNGRADE);
    });
  });

  it('admits plain for a genuinely keyless computer', async () => {
    await withHome(async m => {
      const bearer = token('keyless');
      await m.persistence.writeCredentialsTokenOnly({ token: bearer });
      await expect(reads(bearer, m).mode()).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
      await expect(reads(bearer, m).currentness()).resolves.toMatchObject({ mode: 'plain' });
    });
  });

  it('keyless re-auth to the same Account keeps an active pin, so a Home-reported plain stays refused', async () => {
    await withHome(async m => {
      const secret = new Uint8Array(32).fill(8);
      await m.persistence.writeCredentialsLegacy({ token: token('old'), secret });
      const bearer = token('reauth');
      await m.persistence.writeCredentialsTokenOnly({ token: bearer });
      const { configuration } = await import('@/configuration');
      const stored = await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId);
      expect(stored).toMatchObject({ token: bearer, encryption: { type: 'legacy', secret } });
      expect(m.persistence.readAccountE2eeCustody(stored!)).toBe('active');
      await expect(reads(bearer, m).mode()).rejects.toMatchObject(DOWNGRADE);
    });
  });

  it('keyless re-auth after the explicit reclassification keeps the keys historical and admits plain', async () => {
    await withHome(async m => {
      const secret = new Uint8Array(32).fill(8);
      const old = token('old');
      await m.persistence.writeCredentialsLegacy({ token: old, secret });
      const { configuration } = await import('@/configuration');
      await expect(m.persistence.writeAccountE2eeCustodyForServerId(configuration.activeServerId, old, 'historical')).resolves.toBe(true);
      const bearer = token('reauth');
      await m.persistence.writeCredentialsTokenOnly({ token: bearer });
      expect(await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId))
        .toMatchObject({ token: bearer, encryption: { type: 'legacy', secret }, accountE2eeCustody: 'historical' });
      await expect(reads(bearer, m).mode()).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
    });
  });

  it('a different Account signing in keyless does not inherit the first Account pin', async () => {
    await withHome(async m => {
      await m.persistence.writeCredentialsLegacy({ token: token('alice'), secret: new Uint8Array(32).fill(8) });
      const bob = tokenFor('bob', 'bob');
      await m.persistence.writeCredentialsTokenOnly({ token: bob });
      const { configuration } = await import('@/configuration');
      expect(await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId))
        .toMatchObject({ token: bob, encryption: null });
      await expect(reads(bob, m).mode()).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
    });
  });

  it('refreshes the saved statement time when kept current keys become active again', async () => {
    await withHome(async m => {
      vi.useFakeTimers({ now: 1000 });
      try {
        const bearer = token('reactivate');
        const secret = new Uint8Array(32).fill(8);
        await m.persistence.writeCredentialsLegacy({ token: bearer, secret });
        const { configuration } = await import('@/configuration');
        await expect(m.persistence.writeAccountE2eeCustodyForServerId(configuration.activeServerId, bearer, 'historical', 2000)).resolves.toBe(true);
        const stored = await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId);
        if (!stored) throw new Error('Expected stored credentials');
        const currentness = (await createAccountEncryptionCurrentnessRequestFixture(stored)()).data;
        vi.setSystemTime(1500);

        await m.admission.reactivateKeptAccountKeys(currentness, bearer);

        await expect(m.persistence.readStoredCredentialsForServerId(configuration.activeServerId)).resolves.toMatchObject({
          encryption: { type: 'legacy', secret }, encryptionOffAtMs: expect.any(Number),
        });
        const reactivated = await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId);
        expect(reactivated?.accountE2eeCustody).toBeUndefined();
        expect(reactivated?.encryptionOffAtMs).toBeGreaterThan(2000);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('admits plain once this computer reclassifies the same keys as history', async () => {
    await withHome(async m => {
      const secret = new Uint8Array(32).fill(8);
      const bearer = token('reclassify');
      await m.persistence.writeCredentialsLegacy({ token: bearer, secret });
      const { configuration } = await import('@/configuration');
      await expect(m.persistence.writeAccountE2eeCustodyForServerId(configuration.activeServerId, bearer, 'historical')).resolves.toBe(true);
      expect(await m.persistence.readStoredCredentialsForServerId(configuration.activeServerId))
        .toMatchObject({ encryption: { type: 'legacy', secret }, accountE2eeCustody: 'historical' });
      await expect(reads(bearer, m).currentness()).resolves.toMatchObject({ mode: 'plain' });
    });
  });

  describe('keys left by 0.2, which kept them beside a plain Account without saying so', () => {
    const secret = new Uint8Array(32).fill(8);
    /** The two files a computer running 0.2 leaves: its key file and the last settings it read. */
    async function leaveReleasedFiles(m: Awaited<ReturnType<typeof load>>, bearer: string, settingsContent: unknown, cachedFor = bearer) {
      await m.persistence.writeCredentialsLegacy({ token: bearer, secret });
      const { resolveAccountSettingsCachePath } = await import('@/settings/accountSettings/accountSettingsCache');
      const path = resolveAccountSettingsCachePath({ token: cachedFor });
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ version: 2, cachedAt: 1, settingsVersion: 1, settingsContent }));
      // A fresh process: nothing read before the update is remembered.
      vi.resetModules();
      return { m: await load(), path };
    }
    const stored = async (m: Awaited<ReturnType<typeof load>>) =>
      m.persistence.readStoredCredentialsForServerId((await import('@/configuration')).configuration.activeServerId);

    it('keeps them as history when 0.2 last saw the Account plain, also after a new sign-in token', async () => {
      await withHome(async before => {
        const { m, path } = await leaveReleasedFiles(before, token('released'), { t: 'plain', v: {} });
        expect(await stored(m)).toMatchObject({ encryption: { type: 'legacy', secret }, accountE2eeCustody: 'historical' });
        await expect(reads(token('released'), m).mode()).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
        await m.persistence.writeCredentialsTokenOnly({ token: token('refreshed') });
        expect(existsSync(path)).toBe(false);
        await expect(reads(token('refreshed'), m).currentness()).resolves.toMatchObject({ mode: 'plain' });
      });
    });

    it('leaves a new pairing active: what 0.2 saw has no say over keys written afterwards', async () => {
      await withHome(async before => {
        const { m } = await leaveReleasedFiles(before, token('released'), { t: 'plain', v: {} });
        expect(await stored(m)).toMatchObject({ accountE2eeCustody: 'historical' });
        await m.persistence.writeCredentialsLegacy({ token: token('paired'), secret: new Uint8Array(32).fill(9) });
        expect(m.persistence.readAccountE2eeCustody((await stored(m))!)).toBe('active');
        await expect(reads(token('paired'), m).mode()).rejects.toMatchObject(DOWNGRADE);
      });
    });

    it.each([
      ['0.2 last saw it encrypted', { t: 'encrypted', c: 'x' }, 'alice'],
      ['0.2 never learned the form', null, 'alice'],
      ['the plain settings belong to another Account', { t: 'plain', v: {} }, 'bob'],
    ])('keeps refusing a Home-reported plain when %s', async (_name, settingsContent, sub) => {
      await withHome(async before => {
        const { m } = await leaveReleasedFiles(before, token('released'), settingsContent, tokenFor(sub, 'cache'));
        await expect(reads(token('released'), m).mode()).rejects.toMatchObject(DOWNGRADE);
      });
    });
  });
});
