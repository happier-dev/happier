import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.resetModules(); });

const homeId = 'srv_12345678901234567890123456789013';
const accountId = 'rotated-session-owner';
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;

/**
 * A terminal paired again after two recovery-key replacements reads Sessions written before them: one the App
 * started (SELF under the original root) and one a Machine started (OTHER to the original X-Wing recipient).
 */
async function pairedTerminal(dir: string) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  onTestFinished(async () => { await home.close(); });
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  vi.resetModules();
  const { createResourceDataKey, requireOwnAccountSealRecipient } = await import('@/api/encryption/resourceDataKey');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { resolveSessionTransportContext } = await import('./resolveSessionTransportContext');

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const appStarted = await createResourceDataKey({ credentials: original, mode: 'e2ee', suite: 'self', purpose: 'session' });
  const machineStarted = await createResourceDataKey({ credentials: original, mode: 'e2ee', suite: 'self', purpose: 'session',
    accountRecipient: await requireOwnAccountSealRecipient({ credentials: original, homeId, accountId,
      signedXWingRecipient: account.originalCurrentness.signedXWingRecipient }) });
  if (appStarted.mode !== 'e2ee' || machineStarted.mode !== 'e2ee') throw new Error('Expected encrypted Session producers');

  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const credentials = (await readStoredCredentialsForServerId(configuration.activeServerId))!;
  expect(credentials.encryption?.type).toBe('rotatedContent');
  const current = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (current.mode !== 'e2ee') throw new Error('Expected an encrypted current Session producer');

  const session = (id: string, dataEncryptionKey: string) =>
    createSessionRecordFixture({ id, encryptionMode: 'e2ee', dataEncryptionKey });
  const resolve = (id: string, dataEncryptionKey: string, usage?: 'read', signIn: Partial<typeof credentials> = {}) =>
    resolveSessionTransportContext({
      reason: 'session-content', credentials: { ...credentials, ...signIn }, idOrPrefix: id, session: session(id, dataEncryptionKey),
      ...(usage ? { usage } : {}),
    });
  /** The Home requests one resolution makes; a thrown refusal is kept as its typed code. */
  const counted = async (run: () => Promise<unknown>) => {
    const currentness = home.state.currentnessReads;
    const history = home.state.historyReads;
    const result = await run().catch((error: unknown) => ({ thrown: (error as { code?: unknown }).code }));
    return { result, currentnessReads: home.state.currentnessReads - currentness, historyReads: home.state.historyReads - history };
  };
  return { home, appStarted, machineStarted, current, resolve, counted };
}

describe('a re-paired terminal reading Sessions written before two recovery-key replacements', () => {
  it('reads retained App and Machine Sessions through the recovery history, and only reads', async () => {
    await withTempDir('rotated-session-read-', async dir => {
      const f = await pairedTerminal(dir);

      // A current Session opens on current custody: one currentness read and no history read.
      expect(await f.counted(() => f.resolve('current', f.current.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.current.dataKey } }, currentnessReads: 1, historyReads: 0 });

      // A writer never opens a replaced key: it keeps the typed refusal and reads no history.
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!))).toMatchObject({
        result: { ok: false, code: 'encryption_material_unavailable' }, historyReads: 0 });

      // A reader opens both retained Sessions from the signed history, on the currentness it already admitted.
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.appStarted.dataKey } }, currentnessReads: 1, historyReads: 1 });
      expect(await f.counted(() => f.resolve('machine-started', f.machineStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { ok: true, ctx: { encryptionKey: f.machineStarted.dataKey } }, currentnessReads: 1, historyReads: 1 });

      // A sign-in the history owner lends no history (an API token) reads none and keeps the typed refusal.
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read',
        { credentialProvenance: 'api_token' }))).toMatchObject({
        result: { ok: false, code: 'encryption_material_unavailable' }, currentnessReads: 1, historyReads: 0 });

      // A history read the Home fails keeps the history owner's typed refusal and opens nothing.
      f.home.state.historyStatus = 503;
      expect(await f.counted(() => f.resolve('app-started', f.appStarted.dataEncryptionKey!, 'read'))).toMatchObject({
        result: { thrown: 'account_kv_unavailable' }, currentnessReads: 1, historyReads: 1 });
    });
  });
});
