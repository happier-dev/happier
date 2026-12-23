import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.resetModules(); });

const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'rotated-owner';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;

/**
 * A terminal paired again after two recovery-key replacements (real enrollment persistence, rotatedContent custody)
 * reads an Artifact sealed to the Account's original recipient. The sign-in paths are in recoveryKeyLogin.rotatedHistory.
 */
async function pairedTerminal(dir: string, historyWhilePairing: { historyStatus?: number; unansweredHistory?: boolean } = {}) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  onTestFinished(async () => { await home.close(); });
  // One Home address, selected the same way for every step of the case.
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  vi.resetModules();
  const { createResourceDataKey, requireOwnAccountSealRecipient } = await import('./resourceDataKey');
  const { encodeBase64, encryptWithDataKey } = await import('@/api/encryption');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { createAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const key = await createResourceDataKey({ credentials: original, mode: 'e2ee', purpose: 'artifact',
    accountRecipient: await requireOwnAccountSealRecipient({ credentials: original, homeId, accountId,
      signedXWingRecipient: account.originalCurrentness.signedXWingRecipient }) });
  if (key.mode !== 'e2ee') throw new Error('Expected an encrypted producer');
  const header = { kind: 'example.v1', title: 'Written before the replacement' };
  const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, key.dataKey));
  home.state.artifacts.set('document', { id: 'document', ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
    kindHint: header.kind, publicAudience: 'none', header: encode(header), body: encode({ body: 'original body' }),
    dataEncryptionKey: key.dataEncryptionKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });

  Object.assign(home.state, historyWhilePairing);
  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin, timeoutMs: 3_000,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const paired = await readStoredCredentialsForServerId(configuration.activeServerId);
  expect(paired?.encryption?.type).toBe('rotatedContent');
  // Pairing read the history once, to keep the original key; every case counts its own reads.
  expect(home.state.historyReads).toBe(1);
  Object.assign(home.state, { historyReads: 0, historyStatus: 200, unansweredHistory: false });
  const store = createAccountArtifactStore({ credentials: paired!, serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
  return { account, home, header, original, credentials: paired!, store, read: () => store.read('document') };
}

describe('a re-paired terminal after two recovery-key replacements', () => {
  it('opens the Artifact sealed to the original recipient with one history read', async () => {
    await withTempDir('rotated-terminal-read-', async dir => {
      const f = await pairedTerminal(dir);
      const artifact = await f.read();
      expect(artifact?.header).toMatchObject(f.header);
      expect(f.home.state.historyReads).toBe(1);
      // Reading writes nothing. The first edit refreshes the owner's copies (accountArtifactStore.rotatedHistory.test.ts).
      expect(f.home.state.unexpected.filter(request => !request.startsWith('GET ') && request.includes('/v1/artifacts'))).toEqual([]);
    });
  });

  it.each([
    ['never answers', { unansweredHistory: true }],
    ['cannot serve', { historyStatus: 503 }],
  ])('pairs without the original key when the Home %s the history, and reads it when an older item needs it', async (_case, whilePairing) => {
    await withTempDir('rotated-terminal-no-history-', async dir => {
      const f = await pairedTerminal(dir, whilePairing);
      expect(f.credentials.encryption).not.toHaveProperty('legacyContentKey');
      expect((await f.read())?.header).toMatchObject(f.header);
      expect(f.home.state.historyReads).toBe(1);
    });
  });

  it('loads Account Settings still sealed under the original key', async () => {
    await withTempDir('rotated-terminal-settings-', async dir => {
      const f = await pairedTerminal(dir);
      // The original sign-in's own Settings writer, while the Home still served the original key.
      f.home.state.phase = 'original';
      const { updateAccountSettingsV2OnceAgainstLatest } = await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
      expect(await updateAccountSettingsV2OnceAgainstLatest({ credentials: f.original,
        mutate: raw => ({ ...raw, themePreference: 'dark' }) })).toMatchObject({ status: 'applied' });
      f.home.state.phase = 'replaced';
      const reads = f.home.state.historyReads;
      const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
      const context = await bootstrapAccountSettingsContext({ credentials: f.credentials, mode: 'blocking', refresh: 'force' });
      expect(context.settings.themePreference).toBe('dark');
      expect(f.home.state.historyReads - reads).toBe(1);
    });
  });

  it('refuses with the typed cause when the Home holds no history for this Account, or is another Home', async () => {
    await withTempDir('rotated-terminal-refusals-', async dir => {
      const f = await pairedTerminal(dir);
      f.home.state.historyStatus = 404;
      await expect(f.read()).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
      f.home.state.historyStatus = 200;
      f.home.state.servedHome = 'srv_00000000000000000000000000000000';
      await expect(f.read()).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    });
  });
});
