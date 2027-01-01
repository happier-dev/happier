import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';

const installedPolicy = vi.hoisted(() => ({ lockedHomeUrl: null as string | null }));
vi.mock('@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile')>();
  const { parseOrganizationPolicyV1 } = await import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1');
  return {
    ...actual,
    // Replace the installed OS policy read. Policy parsing and enforcement remain real.
    loadOrganizationPolicy: (...args: Parameters<typeof actual.loadOrganizationPolicy>) => installedPolicy.lockedHomeUrl
      ? parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 1, organization: 'Example', home: { url: installedPolicy.lockedHomeUrl, locked: true },
      }))
      : actual.loadOrganizationPolicy(...args),
  };
});

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { process.exitCode = undefined; env.restore(); vi.restoreAllMocks(); vi.resetModules(); });

const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'rotated-owner';
const written = { kind: 'example.v1', title: 'Written before the replacement' };
// Every step below is its own CLI process, so one case loads the CLI several times.
const caseTimeoutMs = 180_000;

/**
 * Blocker 38 Run 1 through the real recovery-key sign-in, against one real Home per case. Each step is a new CLI
 * process on a computer (`dir`): nothing is selected in its environment and nothing is in memory, so after the first
 * sign-in the Home, the sign-in and the Machine all come from what that computer saved.
 */
async function recoveryHome() {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  onTestFinished(async () => { await home.close(); });

  type HomeSelectionEnv = Partial<Record<(typeof CLI_HOME_SELECTION_ENV_KEYS)[number], string>>;
  const startProcess = (dir: string, selection?: HomeSelectionEnv) => {
    env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])), ...selection });
    process.exitCode = undefined;
    vi.resetModules();
  };

  const login = async (dir: string, key: string, flags: readonly string[], selection?: HomeSelectionEnv, signal?: AbortSignal) => {
    startProcess(dir, selection);
    const { handleAuthEmailNativeCommand } = await import('./nativeEmail');
    const chunks: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
      chunks.push(String(chunk));
      const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      done?.();
      return true;
    }) as typeof process.stdout.write);
    const reads = home.state.historyReads;
    try {
      await handleAuthEmailNativeCommand(['recovery-key', 'login', '--key', key, ...flags, '--json'], signal);
    } finally {
      stdout.mockRestore();
    }
    const output = JSON.parse(chunks.join('')) as { ok: boolean; error?: { code?: string } };
    return { exitCode: process.exitCode ?? 0, error: output.ok ? null : output.error?.code ?? 'unknown',
      historyReads: home.state.historyReads - reads };
  };

  /** A later process on that computer: it resolves the Home and the sign-in from the saved profile. */
  const reopen = async (dir: string, canonicalOrigin = home.origin) => {
    startProcess(dir);
    const { configuration } = await import('@/configuration');
    expect(configuration.serverUrl).toBe(canonicalOrigin);
    const { readStoredCredentialsForServerId } = await import('@/persistence');
    const credentials = await readStoredCredentialsForServerId(configuration.activeServerId);
    if (!credentials) throw new Error('Expected the saved sign-in');
    return { credentials, serverId: configuration.activeServerId };
  };

  const artifactStore = async (dir: string) => {
    const { credentials } = await reopen(dir);
    const { createAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
    return { credentials, store: createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'e2ee' }) };
  };

  const countReads = async <T>(run: () => Promise<T>) => {
    const reads = home.state.historyReads;
    const value = await run();
    return { value, historyReads: home.state.historyReads - reads };
  };

  const machineKeyTag = async (machineId: string) => {
    const { decodeBase64 } = await import('@/api/encryption');
    return readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(String(home.state.machines.get(machineId)?.dataEncryptionKey)));
  };

  /** What a daemon start does with the saved sign-in: register the saved Machine again, then prepare its content key. */
  const registerSavedMachine = async (dir: string, canonicalOrigin?: string) => {
    const { credentials, serverId } = await reopen(dir, canonicalOrigin);
    const { readMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
    const { ApiClient } = await import('@/api/api');
    const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
    const { initialMachineMetadata } = await import('@/daemon/machine/metadata');
    const machineId = (await readMachineRegistration(serverId)).machineId!;
    const api = await ApiClient.create(credentials);
    const registered = await ensureMachineRegistered({ api, machineId, metadata: initialMachineMetadata, publishInstallationKeySelfBinding: true });
    return { api, credentials, machineId, machine: registered.machine, registered: { machineId: registered.machineId, rotated: registered.didRotateMachineId,
      host: registered.machine.metadata?.host } };
  };

  // Restore the released BOX wrap and its pin on the same persisted Machine and DEK.
  const retainClassicalRegistration = async (dir: string) => {
    const { credentials, machineId, machine } = await registerSavedMachine(dir);
    if (credentials.encryption?.type !== 'dataKey' || !machine.encryptionKey) throw new Error('Expected the original Machine custody');
    const { publicKey } = credentials.encryption;
    const pin = computeContentPublicKeyFingerprint(publicKey);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      suite: 'legacy', purpose: 'machine', dataKey: machine.encryptionKey, recipientPublicKey: publicKey, randomBytes,
    });
    home.state.machineFingerprints.set(machineId, pin);
    home.state.machines.set(machineId, { ...home.state.machines.get(machineId),
      dataEncryptionKey: Buffer.from(envelope).toString('base64'), contentPublicKeyFingerprint: pin });
    return machineId;
  };

  /** What this computer keeps from an approving device that holds `recoverySecret`: its signed installation binding. */
  const keepApproverBinding = async (machineId: string, token: string, recoverySecret: Uint8Array) => {
    const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
    const { readInstallationXWingPublicKey } = await import('@/daemon/identity/readInstallationXWingPublicKey');
    const { recordPairedInstallationBinding } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
    const installation = await readOrCreateInstallationIdentity();
    const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
    const binding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes,
      accountMlDsa65Pk: Buffer.from(accountMlDsa65PublicKey).toString('base64url'),
      payload: { v: 1, homeId, accountId, machineId, installationId: installation.installationId,
        installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation), installationXWingPk: await readInstallationXWingPublicKey(installation) } });
    expect(await recordPairedInstallationBinding({ binding, token, homeServerIdentityId: homeId, accountMlDsa65PublicKey })).toBe(true);
  };

  /**
   * The kept Machine registered under the original key, then `auth login --force --keep-machine-id` approved by an App
   * holding the current root: it opens the rotated custody, re-pairs the same Machine with it, then saves it.
   */
  const keptMachineApprovedAgainFromApp = async (dir: string, cancelled = new AbortController()) => {
    home.state.phase = 'original';
    expect(await login(dir, formatRecoveryKey(account.original), ['--server-url', home.origin, '--persist']))
      .toEqual({ exitCode: 0, error: null, historyReads: 0 });
    const machineId = await retainClassicalRegistration(dir);
    expect(await machineKeyTag(machineId)).toBe(0);
    const before = home.state.machines.get(machineId)?.dataEncryptionKey;
    home.state.phase = 'replaced';
    await reopen(dir);
    const { prepareTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
    const { registerMachineWithAuthenticatedHomeRuntime, resolveMachineSignInRePairTarget } = await import('@/ui/auth');
    const signIn = await (await fetch(`${home.origin}/v1/auth`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credentialKind: 'terminal' }) })).json() as { token: string };
    const rePair = await resolveMachineSignInRePairTarget();
    const { credentials, persist } = await prepareTerminalEnrollmentCredential({ token: signIn.token, runtimeOrigin: home.origin,
      signal: cancelled.signal, opened: { type: 'rotatedContent', authenticated: true, contentRoot: account.contentRoot.slice(), recoveryLocator: account.locator.slice() } });
    await keepApproverBinding(machineId, signIn.token, account.current);
    expect(await registerMachineWithAuthenticatedHomeRuntime({ credentials, rePair, runtimeOrigin: home.origin })).toEqual({ machineId });
    await persist();
    return { machineId, before };
  };

  /** A Machine RPC or snapshot reader: it opens the Machine from the saved sign-in alone, with no history. */
  const openSavedMachine = async (dir: string, machineId: string) => {
    const saved = await reopen(dir);
    expect(saved.credentials.encryption?.type).toBe('rotatedContent');
    const row = home.state.machines.get(machineId)!;
    const { resolvePublishedMachineContentCodec } = await import('@/api/machine/machineDataEncryptionKey');
    return await countReads(async () => (await resolvePublishedMachineContentCodec({ credentials: saved.credentials, machineId,
      expectedAccountMode: 'e2ee', publishedDataEncryptionKey: row.dataEncryptionKey })).decodeStored(String(row.metadata)));
  };

  return { account, home, login, reopen, artifactStore, countReads, machineKeyTag, registerSavedMachine,
    keptMachineApprovedAgainFromApp, keepApproverBinding, openSavedMachine, retainClassicalRegistration,
    selectHome: ['--server-url', home.origin, '--persist'],
    originalKey: formatRecoveryKey(account.original), currentKey: formatRecoveryKey(account.current, account.locator) };
}

describe('recovery-key sign-in after two recovery-key replacements', () => {
  it('registers signed pairings on the first sign-in with either current recovery key', async () => {
    await withTempDir('first-signed-machine-original-', async originalDevice => {
      await withTempDir('first-signed-machine-replaced-', async freshDevice => {
        const f = await recoveryHome();
        f.home.state.phase = 'original';
        expect(await f.login(originalDevice, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
        const [originalMachineId] = [...f.home.state.machines.keys()];
        expect(f.home.state.machines.get(originalMachineId)?.installationBinding).toMatchObject({
          v: 1, homeId, accountId, machineId: originalMachineId,
        });

        f.home.state.phase = 'replaced';
        expect(await f.login(freshDevice, f.currentKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 1 });
        const [freshMachineId] = [...f.home.state.machines.keys()].filter(id => id !== originalMachineId);
        const binding = f.home.state.machines.get(freshMachineId)?.installationBinding;
        expect(binding).toMatchObject({ v: 1, homeId, accountId, machineId: freshMachineId });
        expect((await f.registerSavedMachine(freshDevice)).registered).toMatchObject({ machineId: freshMachineId, rotated: false });
        const { readMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        expect((await readMachineRegistration()).installationBindingByMachineId?.[freshMachineId]).toEqual(binding);
      });
    });
  }, caseTimeoutMs);

  it('retires the sign-in and clears the local binding when Home refuses the first binding', async () => {
    await withTempDir('rejected-first-machine-binding-', async device => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      f.home.state.rejectNewInstallationBinding = true;

      expect(await f.login(device, f.originalKey, f.selectHome)).toEqual({
        exitCode: 1, error: 'machine_installation_binding_invalid', historyReads: 0,
      });
      const { readMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const registration = await readMachineRegistration();
      expect(registration.installationBindingByMachineId ?? {}).toEqual({});
      expect(registration.accountMlDsa65PkByMachineId ?? {}).toEqual({});
      expect(f.home.state.machines.size).toBe(0);
      expect(f.home.state.signedOut.size).toBe(1);
    });
  }, caseTimeoutMs);

  it('opens what the original device wrote from the fresh sign-in\'s saved custody, one history read each', async () => {
    await withTempDir('rotated-original-device-', async originalDevice => withTempDir('rotated-fresh-device-', async freshDevice => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      expect(await f.login(originalDevice, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const [originalMachineId] = [...f.home.state.machines.keys()];

      // The original device's own writers, from its saved sign-in.
      const original = await f.artifactStore(originalDevice);
      const { artifactId } = await original.store.create({ header: written, body: 'original body' });
      const { updateAccountSettingsV2OnceAgainstLatest } = await import('@/settings/accountSettings/updateAccountSettingsV2WithRetry');
      expect(await updateAccountSettingsV2OnceAgainstLatest({ credentials: original.credentials,
        mutate: raw => ({ ...raw, themePreference: 'dark' }) })).toMatchObject({ status: 'applied' });
      // The older record form: an Artifact key under the original content root rather than to the Account's recipient.
      const { createResourceDataKey } = await import('@/api/encryption/resourceDataKey');
      const { encodeBase64, encryptWithDataKey } = await import('@/api/encryption');
      const oldKey = await createResourceDataKey({ credentials: original.credentials, mode: 'e2ee', suite: 'self', purpose: 'artifact' });
      if (oldKey.mode !== 'e2ee') throw new Error('Expected an encrypted producer');
      const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, oldKey.dataKey));
      f.home.state.artifacts.set('older', { ...f.home.state.artifacts.get(artifactId), id: 'older', header: encode(written),
        body: encode({ body: 'original body' }), dataEncryptionKey: oldKey.dataEncryptionKey, provenance: null, provenanceDataEncryptionKey: null });

      f.home.state.phase = 'replaced';
      expect(await f.login(freshDevice, f.currentKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 1 });

      const fresh = await f.artifactStore(freshDevice);
      // Only the current root proves this Account to its own computer; the original key stays for older content.
      expect(fresh.credentials.encryption).toMatchObject({ type: 'rotatedContent', legacyContentKey: f.account.legacyContentKey });
      const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
      expect(resolveAccountProofKeys(fresh.credentials)).toEqual({ contentRoot: f.account.contentRoot });
      for (const id of [artifactId, 'older']) {
        expect(await f.countReads(() => fresh.store.read(id))).toMatchObject({
          value: { header: { title: written.title }, body: 'original body' }, historyReads: 1 });
      }
      // The new item's ID isn't one the current key made, so one read asks whether an earlier key of this Account did.
      const { artifactId: newId } = await fresh.store.create({ header: { ...written, title: 'Written after' }, body: 'new body' });
      expect(await f.countReads(() => fresh.store.read(newId))).toMatchObject({ value: { header: { title: 'Written after' } }, historyReads: 1 });
      // The daemon's start registers the Machine this sign-in registered, under the same content key.
      const [freshMachineId] = [...f.home.state.machines.keys()].filter(id => id !== originalMachineId);
      expect((await f.registerSavedMachine(freshDevice)).registered).toMatchObject({ machineId: freshMachineId, rotated: false });

      const { credentials } = await f.reopen(freshDevice);
      const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
      expect(await f.countReads(() => bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' })))
        .toMatchObject({ value: { settings: { themePreference: 'dark' } }, historyReads: 1 });
    }));
  }, caseTimeoutMs);

  it('re-pairs the kept Machine registered under the original key, and registers it again from the saved sign-in', async () => {
    await withTempDir('rotated-kept-login-', async dir => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      expect(await f.login(dir, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const machineId = await f.retainClassicalRegistration(dir);
      // The released registration sealed this Machine's key as the legacy BOX under the Account's unchanged content key.
      expect(await f.machineKeyTag(machineId!)).toBe(0);
      // The device that approved this Machine signed its installation with the key the replacement retired.
      await f.keepApproverBinding(machineId, (await f.reopen(dir)).credentials.token, f.account.original);
      const pinnedSigner = async () => await (await import('@/daemon/machineIdentity/pairedInstallationBinding'))
        .readPairedAccountSigningKey({ machineId, accountId, homeId });
      const signerOf = async (secret: Uint8Array) =>
        Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret))).toString('base64url');
      expect(await pinnedSigner()).toBe(await signerOf(f.account.original));

      f.home.state.phase = 'replaced';
      // Only the sign-in's own history read: its original content key already opens the Machine.
      expect(await f.login(dir, f.currentKey, ['--force', '--keep-machine-id'])).toEqual({ exitCode: 0, error: null, historyReads: 1 });
      // A new recovery key signs this computer out. Signing in again is what replaces the signer it trusts.
      expect(await pinnedSigner()).toBe(await signerOf(f.account.current));

      const currentPin = computeContentPublicKeyFingerprint(Buffer.from(f.account.currentness.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url'));
      expect(f.home.state.machines.get(machineId)?.contentPublicKeyFingerprint).toBe(currentPin);
      const again = await f.countReads(() => f.registerSavedMachine(dir));
      expect(again).toMatchObject({ value: { registered: { machineId, rotated: false, host: expect.any(String) } }, historyReads: 0 });
      expect([...f.home.state.machines.keys()]).toEqual([machineId]);
    });
  }, caseTimeoutMs);

  it.each(['its recovery key', 'the App'])('saves the new sign-in when a re-pair with %s is cancelled just after the Home moved the Machine', async source => {
    await withTempDir('rotated-cancelled-re-pair-', async dir => {
      const f = await recoveryHome();
      const cancelled = new AbortController();
      f.home.state.onRePaired = () => cancelled.abort(new Error('test_cancelled'));
      let machineId: string;
      let previousToken: string | undefined;
      if (source === 'the App') {
        ({ machineId } = await f.keptMachineApprovedAgainFromApp(dir, cancelled));
      } else {
        f.home.state.phase = 'original';
        await f.login(dir, f.originalKey, f.selectHome);
        machineId = await f.retainClassicalRegistration(dir);
        previousToken = (await f.reopen(dir)).credentials.token;
        await f.keepApproverBinding(machineId, previousToken, f.account.original);
        f.home.state.phase = 'replaced';
        expect(await f.login(dir, f.currentKey, ['--force', '--keep-machine-id'], undefined, cancelled.signal)).toMatchObject({ exitCode: 1 });
      }
      expect(cancelled.signal.aborted).toBe(true);

      const again = await f.registerSavedMachine(dir);
      expect(again.credentials.token).not.toBe(previousToken);
      expect(again.registered).toMatchObject({ machineId, rotated: false });
    });
  }, caseTimeoutMs);

  it('stops the re-pair when this computer registers another Machine during the sign-in', async () => {
    await withTempDir('rotated-moved-registration-', async dir => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      expect(await f.login(dir, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const machineId = await f.retainClassicalRegistration(dir);
      const { credentials, serverId } = await f.reopen(dir);
      await f.keepApproverBinding(machineId, credentials.token, f.account.original);
      const pin = f.home.state.machineFingerprints.get(machineId);

      f.home.state.phase = 'replaced';
      // Another CLI process saves its own registration while this one reads the recovery history.
      f.home.state.onHistoryRead = () => {
        const path = join(dir, 'servers', serverId, 'machine-registration.json');
        const saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        writeFileSync(path, JSON.stringify({ ...saved, machineId: 'another-machine', machineIdByAccountId: { [accountId]: 'another-machine' } }));
      };
      expect(await f.login(dir, f.currentKey, ['--force', '--keep-machine-id']))
        .toMatchObject({ error: 'machine_sign_in_re_pair_unavailable' });
      expect(f.home.state.machineFingerprints.get(machineId)).toBe(pin);
      expect((await f.reopen(dir)).credentials.token === credentials.token).toBe(true);
    });
  }, caseTimeoutMs);

  it('refuses to re-pair with another Account\'s replaced key, keeping the binding and signing the new sign-in out', async () => {
    await withTempDir('rotated-other-account-', async dir => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      expect(await f.login(dir, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const machineId = await f.retainClassicalRegistration(dir);
      const { credentials, serverId } = await f.reopen(dir);
      await f.keepApproverBinding(machineId, credentials.token, f.account.original);
      const registrationPath = join(dir, 'servers', serverId, 'machine-registration.json');
      const kept = readFileSync(registrationPath, 'utf8');

      // The same Home, answering for the other Account that this person's key opens.
      const otherId = 'other-owner';
      const other = await createTwiceReplacedRecoveryAccount({ homeId, accountId: otherId, firstKeyByte: 41 });
      const otherHome = await startReplacedRecoveryHome({ homeId, accountId: otherId, account: other });
      onTestFinished(async () => { await otherHome.close(); });
      otherHome.state.canonicalOrigin = f.home.origin;
      f.home.state.phase = 'replaced';
      const refused = await f.login(dir, formatRecoveryKey(other.current, other.locator), ['--force', '--keep-machine-id'],
        { HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_PUBLIC_SERVER_URL: f.home.origin, HAPPIER_LOCAL_SERVER_URL: otherHome.origin });

      expect(refused).toMatchObject({ exitCode: 1, error: 'machine_sign_in_re_pair_unavailable' });
      expect(otherHome.state.signIns).toBe(1);
      expect.soft(readFileSync(registrationPath, 'utf8') === kept, 'kept registration bytes').toBe(true);
      const newSignIns = [...otherHome.state.bearers];
      expect(newSignIns).toHaveLength(1);
      const profile = await fetch(`${otherHome.origin}/v1/account/profile`, { headers: { authorization: `Bearer ${newSignIns[0]}` } });
      expect.soft(profile.status, 'refused sign-in').toBe(401);
      expect(otherHome.state.machines.size).toBe(0);
      expect((await f.reopen(dir)).credentials.token === credentials.token).toBe(true);
    });
  }, caseTimeoutMs);

  describe('after the Home changes its canonical address', () => {
    const otherHome = 'srv_98765432109876543210987654321098';
    const keepMachine = ['--force', '--keep-machine-id'];

    async function signInBeforeMove(dir: string, exactIdentity = true) {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      f.home.state.descriptorRevision = 2;
      if (!exactIdentity) f.home.state.authenticatedDescriptor = 'missing';
      expect(await f.login(dir, f.originalKey, f.selectHome))
        .toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const { serverId, credentials } = await f.reopen(dir);
      const old = f.home.state;
      const machineId = await f.retainClassicalRegistration(dir);
      if (!exactIdentity) {
        // The sign-in saved which Home accepted it; without that, nothing ties the saved entry to a Home.
        const { clearServerProfileObservations } = await import('@/persistence');
        await clearServerProfileObservations(serverId);
      }

      const moved = await startReplacedRecoveryHome({ homeId, accountId, account: f.account });
      onTestFinished(async () => { await moved.close(); });
      const currentAddress = moved.origin.replace('127.0.0.1', 'localhost');
      old.canonicalOrigin = currentAddress;
      moved.state.canonicalOrigin = currentAddress;
      moved.state.descriptorRevision = 3;
      // These listeners represent two addresses for the same Home and Machine records.
      moved.state.machines = old.machines;
      moved.state.machineFingerprints = old.machineFingerprints;
      return {
        f, moved, old, currentAddress, serverId, credentials, machineId,
        selection: {
          HAPPIER_ACTIVE_SERVER_ID: serverId,
          HAPPIER_PUBLIC_SERVER_URL: currentAddress,
          HAPPIER_LOCAL_SERVER_URL: moved.origin,
        },
      };
    }

    async function expectRetainedLogin(dir: string, setup: Awaited<ReturnType<typeof signInBeforeMove>>) {
      const { f, serverId, credentials, machineId, old } = setup;
      const reopened = await f.reopen(dir);
      expect(reopened.serverId).toBe(serverId);
      expect(reopened.credentials.token === credentials.token).toBe(true);
      expect([...old.machines.keys()]).toEqual([machineId]);
    }

    const routes = ['Stack supplies the new address', 'an ordinary install learns the new address'] as const;

    it.each(routes)('keeps the scope and Machine when %s', async mode => {
      await withTempDir('rotated-home-move-', async dir => {
        const { f, moved, old, currentAddress, serverId, machineId, selection } = await signInBeforeMove(dir);
        const oldSignIns = old.signIns;
        const oldFeatureReads = old.publicFeatureReads;
        expect(await f.login(dir, f.currentKey, keepMachine, mode === routes[0] ? selection : undefined))
          .toEqual({ exitCode: 0, error: null, historyReads: 0 });
        expect(old.signIns).toBe(oldSignIns);
        expect(old.publicFeatureReads - oldFeatureReads).toBe(mode === routes[0] ? 0 : 1);
        expect(moved.state.publicFeatureReads).toBe(1);
        expect(moved.state.signIns).toBe(1);
        expect(moved.state.historyReads).toBe(1);
        expect((await f.reopen(dir, currentAddress)).serverId).toBe(serverId);
        const again = await f.registerSavedMachine(dir, currentAddress);
        expect(again).toMatchObject({ registered: { machineId, rotated: false } });
        expect([...moved.state.machines.keys()]).toEqual([machineId]);
      });
    }, caseTimeoutMs);

    describe.each(routes)('%s', mode => {
      it.each([
        { refused: 'challenge origin', served: { challengeOrigin: 'https://wrong-origin.example.test' }, code: 'home-address-mismatch' },
        { refused: 'reached Home', served: { servedHome: otherHome }, code: 'home-identity-mismatch' },
        { refused: 'challenge Home', served: { challengeHome: otherHome }, code: 'home-identity-mismatch' },
      ])('refuses a different $refused before redemption or persistence', async ({ served, code }) => {
        await withTempDir('rotated-home-move-refusal-', async dir => {
          const setup = await signInBeforeMove(dir);
          const { f, moved, old, selection } = setup;
          Object.assign(moved.state, served);
          const signIns = old.signIns;
          expect(await f.login(dir, f.currentKey, keepMachine, mode === routes[0] ? selection : undefined))
            .toEqual({ exitCode: 1, error: code, historyReads: 0 });
          expect(old.signIns).toBe(signIns);
          expect(moved.state.signIns).toBe(0);
          await expectRetainedLogin(dir, setup);
        });
      }, caseTimeoutMs);
    });

    it('keeps the saved address if the newly advertised address cannot be reached', async () => {
      await withTempDir('rotated-home-offline-', async dir => {
        const setup = await signInBeforeMove(dir);
        const { f, moved, old } = setup;
        await moved.close();
        const proofCount = old.signIns;
        expect(await f.login(dir, f.currentKey, keepMachine))
          .toEqual({ exitCode: 1, error: 'home-address-mismatch', historyReads: 0 });
        expect(old.signIns).toBe(proofCount);
        await expectRetainedLogin(dir, setup);
      });
    }, caseTimeoutMs);

    it.each(['locked Home', 'no exact identity'] as const)('does not contact the new address with %s', async condition => {
      await withTempDir('rotated-home-move-unbound-', async dir => {
        const setup = await signInBeforeMove(dir, condition !== 'no exact identity');
        const { f, moved, old, selection } = setup;
        installedPolicy.lockedHomeUrl = condition === 'locked Home' ? f.home.origin : null;
        try {
          const proofCount = old.signIns;
          expect(await f.login(dir, f.currentKey, keepMachine, selection))
            .toEqual({ exitCode: 1, error: 'home-address-mismatch', historyReads: 0 });
          expect(moved.state.publicFeatureReads).toBe(0);
          expect(old.signIns).toBe(proofCount);
          expect(moved.state.signIns).toBe(0);
        } finally {
          installedPolicy.lockedHomeUrl = null;
        }
        await expectRetainedLogin(dir, setup);
      });
    }, caseTimeoutMs);

    it.each(['missing', 'stale'] as const)('keeps the prior sign-in when the authenticated descriptor is %s', async authenticatedDescriptor => {
      await withTempDir('rotated-home-move-unconfirmed-', async dir => {
        const setup = await signInBeforeMove(dir);
        const { f, moved, selection } = setup;
        moved.state.authenticatedDescriptor = authenticatedDescriptor;
        expect(await f.login(dir, f.currentKey, keepMachine, selection)).toMatchObject({
          exitCode: 1, error: authenticatedDescriptor === 'stale' ? 'stale_home_descriptor' : 'home-address-mismatch',
        });
        expect(moved.state.signIns).toBe(1);
        await expectRetainedLogin(dir, setup);
      });
    }, caseTimeoutMs);
  });

  it('re-pairs the kept Machine sealed to the original recipient, and registers it again from the saved sign-in', async () => {
    await withTempDir('rotated-kept-original-root-', async dir => {
      const f = await recoveryHome();
      f.home.state.phase = 'original';
      expect(await f.login(dir, f.originalKey, f.selectHome)).toEqual({ exitCode: 0, error: null, historyReads: 0 });
      const started = await f.registerSavedMachine(dir);
      // The form a Machine registered by an earlier CLI still has: no key envelope, content under the Account's key.
      const encryption = started.credentials.encryption;
      if (encryption?.type !== 'dataKey') throw new Error('Expected the saved sign-in to hold the Account content key');
      const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
      f.home.state.machines.set(started.machineId, { ...f.home.state.machines.get(started.machineId), dataEncryptionKey: null,
        metadata: createMachineContentCodec({ encryptionKey: encryption.machineKey, encryptionVariant: 'dataKey' })
          .encodeStored(started.machine.metadata) });
      // The daemon's own key transition then seals it to the Account's original signed recipient.
      await started.api.prepareMachineContentKey(started.machineId);
      expect(await f.machineKeyTag(started.machineId)).toBe(2);

      f.home.state.phase = 'replaced';
      // The sign-in's own read, then one for the Machine only the original root opens.
      expect(await f.login(dir, f.currentKey, ['--force', '--keep-machine-id'])).toEqual({ exitCode: 0, error: null, historyReads: 2 });

      // The daemon's first start moves that Machine's key to the current recipient, so a later start needs no history.
      expect(await f.countReads(() => f.registerSavedMachine(dir)))
        .toMatchObject({ value: { registered: started.registered }, historyReads: 1 });
      expect(await f.countReads(() => f.registerSavedMachine(dir)))
        .toMatchObject({ value: { registered: started.registered }, historyReads: 0 });
      expect([...f.home.state.machines.keys()]).toEqual([started.machineId]);
    });
  }, caseTimeoutMs);

  it('moves the kept Machine approved again from the App to the current recipient, so its own readers open it without history', async () => {
    await withTempDir('rotated-kept-app-approval-', async dir => {
      const f = await recoveryHome();
      const { machineId, before } = await f.keptMachineApprovedAgainFromApp(dir);
      // Pairing leaves the key where it is: this computer has not confirmed the current Account key yet.
      expect(f.home.state.transitionPosts).toBe(0);
      await f.registerSavedMachine(dir);
      expect(f.home.state.machines.get(machineId)?.dataEncryptionKey).not.toBe(before);
      expect(await f.machineKeyTag(machineId)).not.toBe(0);
      expect(await f.openSavedMachine(dir, machineId)).toMatchObject({ value: { host: expect.any(String) }, historyReads: 0 });
      // As after a recovery-key sign-in, the original key stays for what the Account made before the replacement.
      expect((await f.reopen(dir)).credentials.encryption).toMatchObject({ type: 'rotatedContent', legacyContentKey: f.account.legacyContentKey });
    });
  }, caseTimeoutMs);

  it.each([
    ['another writer commits first and leaves the key the original one opens', { transition: 'concurrent' as const }, 1],
    ['the served recipient is not this Account\'s current one', { transitionRecipient: 'other' as const }, 0],
  ])('keeps the re-paired Machine registered when %s', async (_case, served, transitionPosts) => {
    await withTempDir('rotated-kept-app-refusal-', async dir => {
      const f = await recoveryHome();
      Object.assign(f.home.state, served);
      const { machineId, before } = await f.keptMachineApprovedAgainFromApp(dir);
      await f.registerSavedMachine(dir);
      // No seal to anyone else; with the conflict, the other writer's row stands.
      expect(f.home.state.transitionPosts).toBe(transitionPosts);
      expect(f.home.state.machines.get(machineId)?.dataEncryptionKey).toBe(before);
      // The saved original key still opens it on this computer.
      expect(await f.openSavedMachine(dir, machineId)).toMatchObject({ value: { host: expect.any(String) }, historyReads: 0 });
    });
  }, caseTimeoutMs);

  it('refuses with the typed cause when the Home holds no history for this Account', async () => {
    await withTempDir('rotated-login-refusals-', async dir => {
      const f = await recoveryHome();
      f.home.state.historyStatus = 404;
      expect(await f.login(dir, f.currentKey, f.selectHome)).toEqual({ exitCode: 1, error: 'history_unavailable', historyReads: 1 });
      expect(f.home.state.machines.size).toBe(0);
    });
  });
});
