import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { formatSavedSecretCatalogFingerprintV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeCredentialsLegacy, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { homeSavedSecretFixture } from '@/settings/secrets/savedSecretCatalog.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createConfidentialActionInputsExecutor, createConfidentialSecretFillExecutor, type ConfidentialSecretFillTarget } from './confidentialSecretFill';

const request = { serverId: 'home', machineId: 'machine', sessionId: 'session', purpose: 'Sign in',
  browserSessionId: 'browser', viewId: 'view', tabId: 'tab', frameId: 'frame', documentId: 'document',
  navigationGeneration: 1, origin: 'https://example.com', field: { fieldId: '17', focusId: '17', locator: '#password' } } as const;
const secret = 'D26-CONSUMER-RECOGNIZABLE';
const token = 'account-token';
/** The Account on this test's Home; known once its address is set. */
let scopeKey: string;
const accountSecret = new Uint8Array(32).fill(7);
const randomBytes = (length: number) => new Uint8Array(length).fill(3);
type HomeMaterial = ReturnType<typeof homeSavedSecretFixture>['materials']['resources'][number];
let homeMaterials: readonly unknown[] = [];

/** The same Home row for an encrypted Account: its value is sealed and its key wrapped for the Account. */
function encryptedMaterial(material: HomeMaterial, value: string) {
  const resourceDataKey = new Uint8Array(32).fill(5);
  const { resourceId, entry } = material;
  const key = { type: 'legacy' as const, secret: accountSecret };
  return { ...material, encryptionMode: 'e2ee' as const,
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey, randomBytes,
      content: { v: 1, name: entry.name, kind: entry.kind, value } }),
    recipientEnvelope: {
      encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: resourceDataKey,
        recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(key)).publicKey, randomBytes })).toString('base64'),
      recipientContentPublicKeyFingerprint: createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee', material: key }).contentPublicKeyFingerprint,
    } };
}
/** What the Home holds from now on; the operation itself reads it. */
function publishSecret(revision: number, value: string = secret, mode: 'plain' | 'e2ee' = 'plain') {
  const { materials } = homeSavedSecretFixture({ resourceId: 'personal', name: 'Password', value, revision });
  homeMaterials = mode === 'plain' ? materials.resources : materials.resources.map(material => encryptedMaterial(material, value));
  setActiveAccountSettingsSnapshot({ source: 'network', scopeKey, loadedAtMs: 1, settingsVersion: revision,
    settingsSecretsReadKeys: [], settings: AccountSettingsSchema.parse({}) });
}
/** What the App's picker sends: the row's reference and revision, never the daemon's private material digest. */
const { ref: savedRef } = homeSavedSecretFixture({ resourceId: 'personal', value: secret });
const savedFingerprint = formatSavedSecretCatalogFingerprintV1({ ref: savedRef, source: 'shared_resource', revision: 1 });
if (!savedFingerprint) throw new Error('Expected the saved secret row fingerprint');
const savedChoice = { kind: 'saved' as const, ref: savedRef, revision: 1, fingerprint: savedFingerprint };

let envScope: ReturnType<typeof createEnvKeyScope>;
let home: string;
beforeEach(async () => {
  home = await createTempDir('happier-confidential-fill-');
  envScope = createEnvKeyScope(['HAPPIER_SERVER_URL', 'HAPPIER_HOME_DIR', 'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
  envScope.patch({ HAPPIER_SERVER_URL: 'http://confidential-fill.test', HAPPIER_HOME_DIR: home,
    HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
  reloadConfiguration();
  scopeKey = resolveAccountSettingsScopeKeyForToken(token);
  await writeCredentialsTokenOnlyForServerId(configuration.activeServerId, { token });
  // Only the Home's HTTP answer is substituted; admission, decryption and materialization stay real.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: homeMaterials } };
    throw new Error(`Unexpected Home path: ${path}`);
  });
});
function harness() {
  let mode: 'plain' | 'e2ee' = 'plain';
  let current = true;
  let held = false;
  const deliveries: Uint8Array[] = [];
  const effects: string[] = [];
  const target: ConfidentialSecretFillTarget = {
    nativeObservation: 'not_observable',
    fill: async (bytes) => { expect(held).toBe(true);
      deliveries.push(bytes); effects.push(Buffer.from(bytes).toString()); return { status: 'filled', code: 'filled' }; },
    finish: async () => { effects.push('cleanup'); },
  };
  // Mode is read from the authenticated Home; target preparation/fill is the physical OS/CDP boundary.
  const execute = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner', serverId: 'home', machineId: 'machine',
    readAccountMode: async () => mode, prepareTarget: async () => { held = true; return target; } });
  const args: Parameters<NonNullable<ActionExecutorDeps['confidentialSecretFill']>>[0] = {
    actionId: 'browser.automation.secret.fill', request, choice: { kind: 'once', value: secret }, submit: false,
    accountEncryptionMode: 'plain', context: { authority: 'present_user', runtimeAccountId: 'owner' }, isCurrent: async () => current,
  };
  return { execute, args, deliveries, effects, target, markHeld: () => { held = true; }, setMode: (value: typeof mode) => { mode = value; }, setCurrent: (value: boolean) => { current = value; } };
}

afterEach(async () => {
  resetActiveAccountSettingsSnapshotForTests();
  vi.restoreAllMocks();
  envScope.restore();
  reloadConfiguration();
  await removeTempDir(home);
});
describe('confidential Action input material delivery', () => {
  function actionHarness() {
    const execute = createConfidentialActionInputsExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner',
      serverId: 'home', machineId: 'machine', readAccountMode: async () => 'plain' });
    const effects: unknown[] = [];
    const args: Parameters<NonNullable<ActionExecutorDeps['confidentialActionInputs']>>[0] = {
      continuation: { v: 1, kind: 'action_inputs', artifactId: 'artifact', requestId: 'request',
        actionId: 'secrets.create', request: { name: 'Password', nested: {} }, serverId: 'home', machineId: 'machine',
        accountEncryptionMode: 'plain', choices: [{ path: 'nested.value', choice: { kind: 'once', value: secret } }] },
      context: { authority: 'present_user', runtimeAccountId: 'owner' },
      execute: async input => { effects.push(structuredClone(input)); return { ok: true, result: { id: 'created' } }; },
    };
    return { execute, args, effects };
  }

  it('executes the real consumer with private nested input once and leaves the stored request value-free', async () => {
    publishSecret(1);
    const h = actionHarness();
    const result = await h.execute(h.args);
    expect(result).toEqual({ ok: true, result: { id: 'created' } });
    expect(h.effects).toEqual([{ name: 'Password', nested: { value: secret } }]);
    expect(h.args.continuation.request).toEqual({ name: 'Password', nested: {} });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(h.args.continuation.choices[0]!.choice).toEqual({ kind: 'once', value: '' });
  });

  it('uses the existing saved material admission and refuses foreign Accounts, rotation and mode mismatch', async () => {
    publishSecret(1);
    const h = actionHarness();
    h.args.continuation.choices = [{ path: 'nested.value', choice: savedChoice }];
    expect(await h.execute({ ...h.args, context: { authority: 'present_user', runtimeAccountId: 'foreign' } }))
      .toMatchObject({ ok: false, errorCode: 'saved_secret_forbidden' });
    expect(await h.execute(h.args)).toEqual({ ok: true, result: { id: 'created' } });
    publishSecret(2, 'ROTATED');
    expect(await h.execute(h.args)).toMatchObject({ ok: false, errorCode: 'saved_secret_changed' });
    expect(await h.execute({ ...h.args, continuation: { ...h.args.continuation, accountEncryptionMode: 'e2ee' } }))
      .toMatchObject({ ok: false, errorCode: 'saved_secret_mode_incompatible' });
    expect(h.effects).toHaveLength(1);
  });

  it('scrubs once input after a consumer throws and does not expose its private exception', async () => {
    publishSecret(1);
    const h = actionHarness();
    const result = await h.execute({ ...h.args, execute: async () => { throw new Error(secret); } });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(h.args.continuation.choices[0]!.choice).toEqual({ kind: 'once', value: '' });
  });

  it.each([true, false])('redacts selected material from consumer result/error/details while preserving ordinary values (ok=%s)', async ok => {
    publishSecret(1);
    const h = actionHarness();
    let diagnostic = '';
    const result = await h.execute({ ...h.args, execute: async () => {
      diagnostic = redactBugReportSensitiveText(`consumer diagnostic ${secret}`);
      return ok ? { ok: true, result: { text: `prefix ${secret} suffix`, count: 2, enabled: true, nested: [secret] } }
        : { ok: false, errorCode: 'consumer_failed', error: `failed ${secret}`, details: { output: secret, count: 2 } };
    } });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(diagnostic).not.toContain(secret);
    expect(redactBugReportSensitiveText(secret)).toBe(secret);
    if (result.ok) expect(result.result).toMatchObject({ count: 2, enabled: true });
    else expect(result).toMatchObject({ errorCode: 'consumer_failed', details: { count: 2 } });
  });

  it.each(['ok', 'result', 'error'])('preserves the Action envelope when private material matches its key (%s)', async value => {
    publishSecret(1);
    const h = actionHarness();
    h.args.continuation.choices = [{ path: 'nested.value', choice: { kind: 'once', value } }];
    const result = await h.execute({ ...h.args, execute: async () => ({ ok: true, result: { echo: value, count: 3 } }) });
    expect(result).toEqual({ ok: true, result: { echo: '[REDACTED]', count: 3 } });
  });
});
describe('trusted confidential material delivery', () => {
  it('reads current Account mode rather than trusting private payload and zeros physical bytes', async () => {
    publishSecret(1);
    const h = harness();
    h.setMode('e2ee');
    expect(await h.execute(h.args)).toEqual({ status: 'refused', code: 'saved_secret_mode_incompatible' });
    expect(h.effects).toEqual([]);
    h.setMode('plain');
    expect(await h.execute(h.args)).toEqual({ status: 'filled', code: 'filled' });
    expect(h.effects).toEqual([secret, 'cleanup']);
    expect([...h.deliveries[0]!]).toEqual(new Array(Buffer.byteLength(secret)).fill(0));
  });

  it('refuses a rotated saved reference and checks current target before materialization/delivery', async () => {
    publishSecret(1);
    const h = harness();
    const args = { ...h.args, choice: savedChoice };
    publishSecret(2, 'ROTATED');
    expect(await h.execute(args)).toEqual({ status: 'refused', code: 'saved_secret_changed' });
    expect(h.effects).toEqual(['cleanup']);
    h.setCurrent(false);
    expect(await h.execute(h.args)).toEqual({ status: 'refused', code: 'approval_changed' });
    expect(h.deliveries).toHaveLength(0);
  });

  it.each(['plain', 'e2ee'] as const)('consumes the reviewed UI catalog choice in %s mode and rejects a rotated choice', async mode => {
    if (mode === 'e2ee') await writeCredentialsLegacy({ token, secret: accountSecret });
    publishSecret(1, secret, mode);
    const h = harness();
    h.setMode(mode);
    const args = { ...h.args, accountEncryptionMode: mode, choice: savedChoice };
    expect(await h.execute(args)).toEqual({ status: 'filled', code: 'filled' });
    expect(h.effects).toEqual([secret, 'cleanup']);
    publishSecret(2, secret, mode);
    expect(await h.execute(args)).toEqual({ status: 'refused', code: 'saved_secret_changed' });
    expect(h.deliveries).toHaveLength(1);
  });

  it('never resolves another deciding human\'s saved choice from the Machine custodian catalog', async () => {
    publishSecret(1);
    const h = harness();
    for (const runtimeAccountId of ['foreign-human', undefined]) {
      expect(await h.execute({ ...h.args, context: { authority: 'present_user', runtimeAccountId },
        choice: savedChoice }))
        .toEqual({ status: 'refused', code: 'saved_secret_forbidden' });
    }
    expect(h.deliveries).toHaveLength(0);
    expect(h.effects).toEqual([]);
    // One-time human material does not borrow the custodian's Saved Secret reference.
    expect(await h.execute({ ...h.args, context: { authority: 'present_user', runtimeAccountId: 'foreign-human' } }))
      .toEqual({ status: 'filled', code: 'filled' });
  });

  it('finishes with acquired material after a publication changes, then refuses a stale choice on the next acquisition', async () => {
    publishSecret(1);
    const h = harness();
    const attempted: Uint8Array[] = [];
    const execute = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner',
      serverId: 'home', machineId: 'machine', readAccountMode: async () => 'plain',
      prepareTarget: async () => {
        h.markHeld();
        return { ...h.target, fill: async (bytes, signal) => {
          attempted.push(bytes);
          // An admitted fill keeps its acquired bytes. The next acquisition
          // sees the new catalog, per L12-INTENT-CHALLENGE §4 row 2.
          publishSecret(2, 'ROTATED');
          return h.target.fill(bytes, signal);
        } };
      } });
    let admissions = 0;
    const args = { ...h.args, isCurrent: async () => { admissions += 1; return true; },
      choice: savedChoice };
    expect(await execute(args)).toEqual({ status: 'filled', code: 'filled' });
    expect(admissions).toBe(1);
    expect(h.deliveries).toHaveLength(1);
    expect(h.effects).toEqual([secret, 'cleanup']);
    expect([...attempted[0]!]).toEqual(new Array(Buffer.byteLength(secret)).fill(0));
    expect(await execute(args)).toEqual({ status: 'refused', code: 'saved_secret_changed' });
    expect(h.deliveries).toHaveLength(1);
  });

  it('retains known fill while a separately reviewed submit has uncertain settlement', async () => {
    publishSecret(1);
    const h = harness();
    const execute = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner', serverId: 'home', machineId: 'machine',
      readAccountMode: async () => 'plain', prepareTarget: async () => { h.markHeld(); return { ...h.target,
        submit: async () => { throw new Error(secret); },
      }; } });
    expect(await execute({ ...h.args, request: { ...request, submit: { controlId: 'button', locator: '#submit', label: 'Sign in', consequence: 'Sign in' } }, submit: true }))
      .toEqual({ status: 'filled', code: 'filled', submit: { status: 'unknown', code: 'submit_unknown' } });
  });

  it('binds a portable Home alias to fresh host identity without rewriting the reviewed request', async () => {
    publishSecret(1);
    const h = harness();
    const execute = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner', serverId: 'local-home', machineId: 'machine',
      readHostIdentity: async () => ({ serverIdentityId: 'verified-home', machineId: 'machine' }),
      readAccountMode: async () => 'plain', prepareTarget: async (input) => {
        expect(input.request.serverId).toBe('home'); h.markHeld(); return h.target;
      } });
    expect(await execute({ ...h.args, context: { authority: 'present_user', serverIdentityId: 'verified-home' } }))
      .toEqual({ status: 'filled', code: 'filled' });
    expect(await execute({ ...h.args, context: { authority: 'present_user', serverIdentityId: 'different-home' } }))
      .toEqual({ status: 'refused', code: 'target_changed' });
  });

  it('refuses an unqualified browser producer before material delivery while allowing the qualified producer', async () => {
    publishSecret(1);
    const h = harness();
    const execute = createConfidentialSecretFillExecutor({ expectedScopeKey: scopeKey, expectedAccountId: 'owner', serverId: 'home', machineId: 'machine',
      readAccountMode: async () => 'plain', prepareTarget: async () => {
        h.markHeld();
        const { nativeObservation: _qualification, ...unknownProducer } = h.target;
        return unknownProducer;
      } });
    expect(await execute(h.args)).toEqual({ status: 'refused', code: 'observation_unavailable' });
    expect(h.deliveries).toHaveLength(0);
    expect(await h.execute(h.args)).toEqual({ status: 'filled', code: 'filled' });
  });
});
