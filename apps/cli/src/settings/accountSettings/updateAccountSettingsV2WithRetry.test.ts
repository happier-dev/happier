import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { resealAccountSettingsSecretsForWrite } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { decryptAccountSettingsCiphertext } from '@/settings/accountSettingsClient';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Credentials, StoredCredentials, TokenOnlyCredentials } from '@/persistence';
import {
  ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES,
  ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
  accountSettingsParse,
  decryptSecretValueWithKeysV1,
  encryptSecretStringV1,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type SavedSecret,
  type AccountSettingsStoredContentEnvelope,
  type AccountSettingsV2UpdateResponse,
} from '@happier-dev/protocol';

import {
  updateAccountSettingsV2Once,
  updateAccountSettingsV2OnceAgainstLatest,
  updateAccountSettingsV2WithRetry,
} from './updateAccountSettingsV2WithRetry';
import type { AccountSettingsCache } from './accountSettingsCache';
import * as settingsContentOwner from './updateAccountSettingsV2WithRetry';
import { ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE, AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import {
  deriveSettingsSecretsKeyForCredentials,
  deriveSettingsSecretsReadKeysForCredentials,
} from '@/settings/secrets/settingsSecretsKey';

type LegacyCredentialsStub = Credentials & Readonly<{ encryption: Readonly<{ type: 'legacy'; secret: Uint8Array }> }>;

function createLegacyCredentialsStub(): LegacyCredentialsStub {
  return {
    token: 't',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
  };
}

function createTokenOnlyCredentialsStub(): TokenOnlyCredentials {
  return {
    token: 'token-only',
    encryption: null,
  };
}

async function resolvePlainAccountEncryptionMode(): Promise<'plain'> {
  return 'plain';
}

async function resolveE2eeAccountEncryptionMode(): Promise<'e2ee'> {
  return 'e2ee';
}

function mutableConfigurationForTest(): {
  serverUrl: string;
  apiServerUrl: string;
  publicServerUrl: string;
  webappUrl: string;
  clientEncryptionRequirement: 'follow_account' | 'require_e2ee';
} {
  return configuration as unknown as {
    serverUrl: string;
    apiServerUrl: string;
    publicServerUrl: string;
    webappUrl: string;
    clientEncryptionRequirement: 'follow_account' | 'require_e2ee';
  };
}

describe('updateAccountSettingsV2WithRetry', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])('keeps an opted-in alert policy current on a negotiated write (supported=%s)', async (supported) => {
    const raw = { sessionRemoteAlertsEnabled: true, machineOfflineAlertsV1: { machineIds: ['machine-1'] } };
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      headers: supported ? { [ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER]: ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE } : {},
      data: { version: 7, content: { t: 'plain', v: raw } },
    });
    const submit = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, version: 8 } });
    const result = await updateAccountSettingsV2OnceAgainstLatest({
      credentials: createTokenOnlyCredentialsStub(),
      deps: { resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode },
      mutate: current => ({ ...current, analyticsOptOut: true }),
    });

    expect(result).toMatchObject({ status: 'applied', version: 8 });
    const submitted = AccountSettingsV2UpdateRequestSchema.parse(submit.mock.calls[0]?.[1]);
    expect(submitted).toMatchObject({ expectedVersion: 7, content: { v: { analyticsOptOut: true } } });
    expect(submitted.remoteAlertPolicy).toEqual(supported ? deriveAccountRemoteAlertPolicyV1(raw) : undefined);
  });

  it('writes the original Settings bytes apart from the edit after a Home adds an answer field', async () => {
    const raw = {
      schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
      analyticsOptOut: false,
      unknownFutureField: { ordering: ['second', 'first'], bytes: '  café  ' },
    };
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: { version: 7, content: { t: 'plain', v: raw }, futureAnswerFact: true },
    });
    const submit = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, version: 8 } });

    const result = await updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      deps: { resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode },
      mutation: { operations: [{ key: 'analyticsOptOut', op: 'set', value: true }] },
    });

    expect(result).toMatchObject({ status: 'applied', version: 8 });
    const { content, expectedVersion } = AccountSettingsV2UpdateRequestSchema.parse(submit.mock.calls[0]?.[1]);
    expect(expectedVersion).toBe(7);
    expect(JSON.stringify(content)).toBe(JSON.stringify({ t: 'plain', v: { ...raw, analyticsOptOut: true } }));
  });

  it.each(['unsupported', 'omitted', 'switched'] as const)('writes Settings under the Home policy for original recovery custody (%s)', async policy => {
    const accountScopedWriteV2At = policy === 'switched' ? 101 : undefined;
    const credentials = createLegacyCredentialsStub();
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const url = new URL(String(input));
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: null } };
      if (url.pathname === '/v1/account/encryption/currentness') {
        if (policy === 'unsupported') return { status: 404, data: {} };
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At }) };
      }
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 0 } };
      throw new Error(`Unexpected GET ${url.pathname}`);
    });
    const submit = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, version: 8 } });
    const result = await updateAccountSettingsV2OnceAgainstLatest({
      credentials,
      deps: { writeCache: async () => {} },
      prepareMutation: () => ({ operations: [{ key: 'analyticsOptOut', op: 'set', value: true }] }),
    });
    expect(result).toMatchObject({ status: 'applied', version: 8 });
    const { content } = AccountSettingsV2UpdateRequestSchema.parse(submit.mock.calls[0]?.[1]);
    if (content?.t !== 'encrypted') throw new Error('Expected encrypted Settings write');
    const material = { ...credentials.encryption, contentRoot: deriveAccountContentRootV2(credentials.encryption.secret) };
    expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: content.c })).toMatchObject({
      format: accountScopedWriteV2At === undefined ? 'account_scoped_v1' : 'account_scoped_v2',
      value: { analyticsOptOut: true },
    });
  });

  it('updates current-only Account Settings under exact root custody without reading recovery history', async () => {
    const contentRoot = new Uint8Array(32).fill(81);
    const recoveryLocator = new Uint8Array(32).fill(66);
    const credentials: Credentials = { token: 'rotated-terminal', encryption: { type: 'rotatedContent', contentRoot, recoveryLocator } };
    const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
      await deriveAccountXWingDraft11PublicKey(contentRoot),
    );
    const material = { type: 'contentRoot', contentRoot } as const;
    const randomBytes = (length: number) => new Uint8Array(length).fill(95);
    const accountScopedWriteV2At = 101;
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At });
    const token = resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value: 'kept sealed' },
      undefined, { material, randomBytes, writePolicy })!;
    const raw = { analyticsOptOut: false, other: { token } };
    const content = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      kind: 'account_settings', material, payload: raw, randomBytes, writePolicy,
    }) };
    await expect(decryptAccountSettingsCiphertext({ credentials, ciphertext: content.c })).resolves.toEqual(raw);
    let stale = false;
    const requests: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://rotated-settings.test');
      expect(config?.headers?.Authorization).toBe('Bearer rotated-terminal');
      requests.push(url.pathname);
      if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content } };
      if (url.pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({
          mode: 'e2ee', accountScopedWriteV2At,
          signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator),
          rotatedContentKeyFingerprint: stale
            ? computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(18))
            : rotatedContentKeyFingerprint,
        }) };
      }
      throw new Error(`Unexpected GET ${url.pathname}`);
    });
    const submit = vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
      expect(String(input)).toBe('https://rotated-settings.test/v2/account/settings');
      const request = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(request.expectedVersion).toBe(7);
      expect(request.content).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
      if (request.content?.t !== 'encrypted') throw new Error('Expected encrypted Settings write');
      expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: request.content.c })?.value)
        .toEqual({ ...raw, analyticsOptOut: true });
      return { status: 200, data: { success: true, version: 8 } };
    });
    const bootstrap = await runWithServerHttpBaseUrl('https://rotated-settings.test', () => bootstrapAccountSettingsContext({
      credentials, mode: 'blocking', refresh: 'force', publication: 'invocation',
      expectedAccountEncryptionMode: 'e2ee', minSettingsVersion: 7,
      deps: { readCache: async () => null, writeCache: async () => {} },
    }));
    expect(bootstrap).toMatchObject({ settingsVersion: 7, settingsSecretsReadKeys: [], settings: { analyticsOptOut: false } });
    expect(requests.splice(0)).toEqual(['/v2/account/settings']);
    const update = () => runWithServerHttpBaseUrl('https://rotated-settings.test', () => updateAccountSettingsV2WithRetry({
      credentials, deps: { writeCache: async () => {} },
      mutation: { operations: [{ key: 'analyticsOptOut', op: 'set', value: true }] },
    }));
    expect(await update()).toMatchObject({ status: 'applied', version: 8 });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(['/v2/account/settings', '/v1/account/encryption/currentness']);
    stale = true;
    expect(await update()).not.toMatchObject({ status: 'applied' });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each(['plain', 'e2ee'] as const)('preserves fresh scoped approval rows when rebasing a writer that omits them (%s)', async (mode) => {
    const credentials = createLegacyCredentialsStub();
    const rows = [{ actionId: 'session.stop', scope: { kind: 'machine', machineId: 'A' },
      approvalRequiredSurfaces: ['cli'], approvalWaivedSurfaces: [] }];
    const initial = { actionsSettingsV1: { v: 1, actions: {}, scopedApprovalPreferences: rows } };
    const winner = { actionsSettingsV1: { ...initial.actionsSettingsV1, scopedApprovalPreferences: [...rows,
      { ...rows[0]!, scope: { kind: 'machine', machineId: 'B' } }] } };
    const seal = (raw: Record<string, unknown>): AccountSettingsStoredContentEnvelope => mode === 'plain'
      ? { t: 'plain', v: raw } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: credentials.encryption, payload: raw,
        randomBytes: n => new Uint8Array(n).fill(9),
      }) };
    const writes: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];
    const result = await updateAccountSettingsV2WithRetry({ credentials,
      // The inspected 0.2 reader drops the unknown optional scoped root.
      mutation: { operations: [{ op: 'set', key: 'actionsSettingsV1',
        value: { v: 1, actions: { 'session.stop': { enabled: false } } } }] },
      deps: { fetchSettings: async () => ({ content: seal(initial), version: 1 }),
        resolveAccountEncryptionMode: async () => mode,
        updateSettings: async request => {
          writes.push(request);
          return writes.length === 1 ? { success: false, error: 'version-mismatch', currentVersion: 2,
            currentContent: seal(winner) } : { success: true, version: 3 };
        }, writeCache: async () => {} },
    });
    expect(result).toMatchObject({ status: 'applied', version: 3 });
    expect(writes.map(write => write.expectedVersion)).toEqual([1, 2]);
    const stored = writes[1]!.content;
    if (!stored) throw new Error('Expected persisted Settings');
    const opened = stored.t === 'plain' ? stored.v : openAccountScopedBlobCiphertext({
      kind: 'account_settings', material: credentials.encryption, ciphertext: stored.c,
    })?.value;
    expect(opened).toMatchObject({ actionsSettingsV1: { actions: { 'session.stop': { enabled: false } },
      scopedApprovalPreferences: winner.actionsSettingsV1.scopedApprovalPreferences } });
  });

  it('restores an encrypted Machine offline preference while preserving a retained Replay budget', async () => {
    const credentials = createLegacyCredentialsStub();
    const raw = { sessionReplayMaxSeedChars: 1024, machineOfflineAlertsV1: { machineIds: ['peer', 'qa-machine'] } };
    let content: AccountSettingsStoredContentEnvelope = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings', material: credentials.encryption, payload: raw,
      randomBytes: n => new Uint8Array(n).fill(9),
    }) };
    const result = await updateAccountSettingsV2WithRetry({ credentials,
      mutation: { operations: [{ op: 'set', key: 'machineOfflineAlertsV1', value: { machineIds: ['peer'] } }] },
      deps: { fetchSettings: async () => ({ content, version: 5 }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings: async request => {
          const admitted = AccountSettingsV2UpdateRequestSchema.parse(request);
          if (!admitted.content) throw new Error('Expected encrypted Settings');
          content = admitted.content;
          return { success: true, version: 6 };
        }, writeCache: async () => {} },
    });
    expect(result).toMatchObject({ status: 'applied', version: 6,
      settings: { sessionReplayMaxSeedChars: raw.sessionReplayMaxSeedChars, machineOfflineAlertsV1: { machineIds: ['peer'] } } });
    if (content.t !== 'encrypted') throw new Error('Expected encrypted readback');
    expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material: credentials.encryption, ciphertext: content.c })?.value)
      .toEqual({ ...raw, machineOfflineAlertsV1: { machineIds: ['peer'] } });
  });
  it.each(['immutable', 'callback'] as const)('reuses a validated unchanged plain baseline for less CPU than parsing its bytes twice (%s)', async (kind) => {
    const credentials = createTokenOnlyCredentialsStub();
    const raw = { schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION, analyticsOptOut: false, unrelated: { retained: true } };
    const deps = {
        // Only Account HTTP/cache boundaries are replaced; opener, mutation,
        // encryption-mode admission and schema parsing remain real.
        fetchSettings: async () => ({ content: { t: 'plain' as const, v: raw }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async () => { throw new Error('Unchanged Settings must not be submitted'); },
        writeCache: async () => {},
      };
    const update = () => kind === 'immutable'
      ? updateAccountSettingsV2WithRetry({ credentials, deps,
        mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: false }] } })
      : updateAccountSettingsV2OnceAgainstLatest({ credentials, deps, mutate: (value) => value });
    expect(await update()).toMatchObject({ status: 'unchanged', version: 5,
      settings: { analyticsOptOut: false, unrelated: { retained: true } } });
    for (let warm = 0; warm < 20; warm += 1) { await update(); accountSettingsParse(raw); accountSettingsParse(raw); }
    const samples = [];
    for (let sample = 0; sample < 3; sample += 1) {
      const currentStarted = process.cpuUsage();
      for (let iteration = 0; iteration < 200; iteration += 1) await update();
      const current = process.cpuUsage(currentStarted);
      const previousStarted = process.cpuUsage();
      for (let iteration = 0; iteration < 200; iteration += 1) { accountSettingsParse(raw); accountSettingsParse(raw); }
      const previous = process.cpuUsage(previousStarted);
      samples.push({ current: current.user + current.system, previous: previous.user + previous.system });
    }
    const median = (values: number[]) => values.sort((a, b) => a - b)[1];
    const currentCpuUs = median(samples.map(sample => sample.current));
    const repeatedParseCpuUs = median(samples.map(sample => sample.previous));
    console.info(JSON.stringify({ currentCpuUs, repeatedParseCpuUs }));
    expect(currentCpuUs).toBeLessThan(repeatedParseCpuUs * 0.8);
  });

  it.each([false, 'malformed'] as const)('revalidates an in-place callback mutation against the retained baseline (%s)', async value => {
    const submitted: unknown[] = [];
    const result = await updateAccountSettingsV2OnceAgainstLatest({
      credentials: createTokenOnlyCredentialsStub(),
      mutate: raw => {
        Reflect.set(raw, 'analyticsOptOut', value);
        return raw;
      },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: { analyticsOptOut: true } }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async request => {
          submitted.push(request);
          return { success: true, version: 6 };
        },
        writeCache: async () => {},
      },
    });
    // Legacy fields retain the canonical parser's permissive projection;
    // this optimization must neither reuse stale validation nor tighten it.
    expect(result).toMatchObject({ status: 'applied', version: 6, settings: {
      analyticsOptOut: accountSettingsParse({ analyticsOptOut: value }).analyticsOptOut,
    } });
    expect(submitted).toEqual([{ expectedVersion: 5, content: { t: 'plain', v: { analyticsOptOut: value } } }]);
  });

  it.each(['owner cutover', 'one-shot mutation'] as const)('refuses a captured %s when Profile authority activates without a Settings version advance', async operation => {
    const credentials = createTokenOnlyCredentialsStub();
    const raw = { profiles: [{ v: 2, id: 'retained', name: 'Retained', createdAt: 1, updatedAt: 1 }], favoriteProfiles: ['retained'] };
    let persisted: Readonly<Record<string, unknown>> = raw;
    let transferRevision: number | 'absent' = 'absent';
    // Only HTTP is replaced: the incumbent raw opener, canonical request schema
    // and source writer stay real. The boundary models the server's transfer CAS.
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      expect(new URL(String(input)).origin).toBe('https://profile-home.test');
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 404, data: {} };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: persisted }, version: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected owner cutover read: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
      expect(new URL(String(input)).origin).toBe('https://profile-home.test');
      expect(new URL(String(input)).pathname).toBe('/v2/account/settings');
      const request = AccountSettingsV2UpdateRequestSchema.parse(body);
      if (request.expectedProfileTransferRevision !== undefined && request.expectedProfileTransferRevision !== transferRevision) {
        return { status: 409, data: { success: false, error: 'profile-transfer-mismatch', currentProfileTransferRevision: transferRevision } };
      }
      if (request.content?.t !== 'plain') throw new Error('Expected keyless plain cutover');
      persisted = request.content.v;
      return { status: 200, data: { success: true, version: 5 } };
    });
    await runWithServerHttpBaseUrl('https://profile-home.test', async () => {
      const captured = ProfileTransferRowReadResponseV1Schema.parse((await axios.get(`https://profile-home.test${PROFILE_TRANSFER_ROUTE_V1}`)).data);
      if (captured.status !== 'absent') throw new Error('Expected absent transfer control capture');
      const source = await settingsContentOwner.readAccountSettingsV2Raw({ credentials });
      transferRevision = 2;
      if (operation === 'owner cutover') {
        const input = { credentials, expectedVersion: source.version, envelopeKind: source.envelopeKind,
          expectedProfileTransferRevision: 'absent' as const, raw: { favoriteProfiles: ['retained'] } };
        const result = await settingsContentOwner.replaceAccountSettingsV2RawForOwnerCutover(input);
        expect(result).toEqual({ success: false, error: 'profile-transfer-mismatch', currentProfileTransferRevision: 2 });
      } else {
        const input = { credentials, expectedVersion: source.version, expectedProfileTransferRevision: 'absent' as const,
          mutate: (latest: Readonly<Record<string, unknown>>) => ({ ...latest, favoriteProfiles: [] }) };
        const result = await updateAccountSettingsV2Once(input);
        expect(result).toEqual({ status: 'unavailable', retryable: false, reason: 'profile-transfer-mismatch' });
      }
      expect(persisted).toEqual(raw);
    });
  });
  it('prepares composite Settings content through the incumbent secret normalization and envelope owner', () => {
    const prepare = 'prepareAccountSettingsV2Content' in settingsContentOwner ? settingsContentOwner.prepareAccountSettingsV2Content : undefined;
    expect(typeof prepare).toBe('function');
    if (typeof prepare !== 'function') throw new Error('missing_composite_settings_preparation');
    const raw = { opaque: { kept: true }, customSecret: { _isSecretValue: true as const, value: 'private-fixture' } };
    const plainWritePolicy = admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null });
    expect(prepare({ credentials: createTokenOnlyCredentialsStub(), raw, envelopeKind: 'plain', writePolicy: plainWritePolicy }))
      .toEqual({ t: 'plain', v: raw });
    const credentials = createLegacyCredentialsStub();
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const encrypted = prepare({ credentials, raw, envelopeKind: 'encrypted', writePolicy,
      randomBytes: length => new Uint8Array(length).fill(3) });
    expect(encrypted.t).toBe('encrypted');
    const opened = encrypted.t === 'encrypted' ? openAccountScopedBlobCiphertext({ kind: 'account_settings',
      material: credentials.encryption, ciphertext: encrypted.c }) : null;
    expect(opened?.value).toMatchObject({ opaque: raw.opaque, customSecret: { _isSecretValue: true, encryptedValue: { t: 'enc-v1' } } });
    expect(decryptSecretValueWithKeysV1((opened?.value as typeof raw | undefined)?.customSecret,
      deriveSettingsSecretsReadKeysForCredentials(credentials))).toBe('private-fixture');
    expect(() => prepare({ credentials: createTokenOnlyCredentialsStub(), raw, envelopeKind: 'encrypted', writePolicy })).toThrow();
  });
  it('preserves an unreadable stored secret on a Settings write and refuses a replacement', () => {
    const material = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(81) };
    const credentials: Credentials = { token: 'rotated-terminal',
      encryption: { type: 'rotatedContent', contentRoot: material.contentRoot, recoveryLocator: new Uint8Array(32).fill(66) } };
    const otherOwner = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(91) };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const randomBytes = (length: number) => new Uint8Array(length).fill(3);
    const older = (value: string) => resealAccountSettingsSecretsForWrite({ _isSecretValue: true, value },
      undefined, { material: otherOwner, writePolicy, randomBytes })!;
    const stored = { customSecret: older('first-fixture'), opaque: { kept: false } };
    const input = { credentials, raw: { ...stored, opaque: { kept: true } }, stored, envelopeKind: 'encrypted' as const,
      writePolicy, randomBytes };
    const content = settingsContentOwner.prepareAccountSettingsV2Content(input);
    const opened = content.t === 'encrypted' ? openAccountScopedBlobCiphertext({ kind: 'account_settings',
      material, ciphertext: content.c }) : null;
    expect(opened?.value).toEqual(input.raw);
    expect(() => settingsContentOwner.prepareAccountSettingsV2Content({
      ...input, raw: { ...input.raw, customSecret: older('replacement-fixture') },
    })).toThrow();
  });

  it('settles the submitted sparse mutation without replaying preparation after a lost response', async () => {
    let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: {} };
    let version = 1;
    let prepared = 0;
    const result = await updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      prepareMutation: () => {
        prepared += 1;
        return { operations: [{ op: 'set', key: 'featureToggles', value: {} }] };
      },
      deps: {
        fetchSettings: async () => ({ content, version }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async (request) => {
          content = request.content!;
          version += 1;
          throw new Error('Response lost after commit');
        },
      },
    });
    expect(result).toMatchObject({ status: 'satisfied', version: 2 });
    expect(prepared).toBe(1);
  });

  it('replays an explicitly prepared mutation against the conflicting Account winner', async () => {
    const winner = { futureSetting: true, favoriteMachines: ['existing'] };
    const writes: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];
    const result = await updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      prepareMutation: (raw) => ({ operations: [{ op: 'set', key: 'favoriteMachines', value:
        [...accountSettingsParse(raw).favoriteMachines, 'new'] }] }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 1 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async (request) => {
          writes.push(request);
          return writes.length === 1
            ? { success: false, error: 'version-mismatch', currentVersion: 2, currentContent: { t: 'plain', v: winner } }
            : { success: true, version: 3 };
        },
      },
    });
    expect(result).toMatchObject({ status: 'applied', version: 3 });
    expect(writes.map((write) => write.expectedVersion)).toEqual([1, 2]);
    const committed = writes[1]!.content;
    if (committed?.t !== 'plain') throw new Error('Expected plain Account write');
    expect(committed.v.futureSetting).toBe(true);
    expect(committed.v.favoriteMachines).toEqual(['existing', 'new']);
  });

  it('preserves an explicitly prepared empty feature map while keeping other defaults absent', async () => {
    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];
    let prepared = 0;
    const result = await updateAccountSettingsV2OnceAgainstLatest({
      credentials: createTokenOnlyCredentialsStub(),
      prepareMutation: async (raw) => {
        prepared += 1;
        expect(raw).toEqual({ customFutureField: 'retained' });
        return { operations: [{ op: 'set', key: 'featureToggles', value: {} }] };
      },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: { customFutureField: 'retained' } }, version: 7 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async (request) => { calls.push(request); return { success: true, version: 8 }; },
      },
    });
    expect(result).toMatchObject({ status: 'applied', version: 8 });
    expect(prepared).toBe(1);
    expect(calls).toEqual([{ expectedVersion: 7, content: { t: 'plain', v: { customFutureField: 'retained', featureToggles: {} } } }]);
  });
  const originalServerUrl = configuration.serverUrl;
  const originalApiServerUrl = configuration.apiServerUrl;
  const originalPublicServerUrl = configuration.publicServerUrl;
  const originalWebappUrl = configuration.webappUrl;
  const originalClientEncryptionRequirement = configuration.clientEncryptionRequirement;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(mutableConfigurationForTest(), {
      serverUrl: originalServerUrl,
      apiServerUrl: originalApiServerUrl,
      publicServerUrl: originalPublicServerUrl,
      webappUrl: originalWebappUrl,
      clientEncryptionRequirement: originalClientEncryptionRequirement,
    });
  });

  it('refuses to read or rewrite plaintext settings when the environment requires E2EE', async () => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'require_e2ee' });
    const updateSettings = vi.fn();
    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'reset', key: 'analyticsOptOut' }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 2 }) },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).rejects.toMatchObject({ code: 'CLIENT_E2EE_REQUIRED' });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('does not begin a settings mutation for a retired prompt action', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchSettings = vi.fn(async () => ({ content: null, version: 0 }));

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      signal: controller.signal,
      mutation: { operations: [{ op: 'reset', key: 'analyticsOptOut' }] },
      deps: { fetchSettings },
    })).resolves.toEqual({ status: 'cancelled', submitted: false });
    expect(fetchSettings).not.toHaveBeenCalled();
  });

  it('separates invocation-scoped submission from installed settings cache publication', async () => {
    const credentials = createLegacyCredentialsStub();
    const initial = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: credentials.encryption,
      payload: { favoriteProfiles: ['previous-preset'] },
      randomBytes: () => new Uint8Array(24).fill(1),
    });
    let content: AccountSettingsStoredContentEnvelope | null = { t: 'encrypted', c: initial };
    let version = 5;
    let retireOnRead = false;
    let requesterCurrent = true;
    const fetchSettings = vi.fn(async () => {
      if (retireOnRead) requesterCurrent = false;
      return { content, version };
    });
    const updateSettings = vi.fn(async (request: Readonly<{ content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
      content = request.content;
      version += 1;
      return { success: true, version };
    });
    const writeCache = vi.fn(async () => {});
    const writeFavorites = (value: string[]) => updateAccountSettingsV2WithRetry({
      credentials,
      shouldSubmit: () => requesterCurrent,
      shouldCommit: () => false,
      mutation: { operations: [{ op: 'set', key: 'favoriteProfiles', value }] },
      deps: {
        fetchSettings,
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        randomBytes: () => new Uint8Array(24).fill(2),
        updateSettings,
        writeCache,
      },
    });

    await expect(writeFavorites(['previous-preset', 'new-preset'])).resolves.toMatchObject({
      status: 'applied', version: 6, settings: { favoriteProfiles: ['previous-preset', 'new-preset'] },
    });
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 5,
      content: { t: 'encrypted', c: expect.any(String) } }));
    const saved = updateSettings.mock.lastCall?.[0].content;
    expect(saved?.t === 'encrypted' && openAccountScopedBlobCiphertext({
      kind: 'account_settings', material: credentials.encryption, ciphertext: saved.c,
    })?.value).toMatchObject({ favoriteProfiles: ['previous-preset', 'new-preset'] });

    retireOnRead = true;
    await expect(writeFavorites(['retired-requester-preset'])).resolves.toEqual({
      status: 'cancelled', submitted: false,
    });
    expect(fetchSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings).toHaveBeenCalledOnce();
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('updates plain v2 content and posts plain content back', async () => {
    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];

    const result = await updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: {
        operations: [{
          op: 'set',
          key: 'analyticsOptOut',
          value: true,
        }],
      },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 2 }) },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          return { success: true, version: 6 };
        },
      },
    });

    expect(result).toMatchObject({ status: 'applied', version: 6 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.expectedVersion).toBe(5);
    expect(calls[0]?.content?.t).toBe('plain');
    expect(calls[0]?.content).toMatchObject({ t: 'plain', v: { analyticsOptOut: true } });
  });

  it('updates plain v2 content with token-only credentials without writing a raw durable cache', async () => {
    const writeCache = vi.fn(async () => {});
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 6,
    }));

    const result = await updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 2 }) },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
        writeCache,
      },
    });

    expect(result).toMatchObject({ status: 'applied', version: 6 });
    expect(updateSettings).toHaveBeenCalledWith({
      expectedVersion: 5,
      content: {
        t: 'plain',
        v: expect.objectContaining({ analyticsOptOut: true }),
      },
    });
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('uses the account mode for the first Settings write instead of inferring from keyed credentials', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 1,
    }));

    await updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({ content: null, version: 0 }),
        resolveAccountEncryptionMode: async () => 'plain',
        updateSettings,
      },
    });

    expect(updateSettings).toHaveBeenCalledWith({
      expectedVersion: 0,
      content: {
        t: 'plain',
        v: { analyticsOptOut: true },
      },
    });
  });

  it('returns a locked result for the first E2EE Settings write when token-only credentials lack real material', async () => {
    const updateSettings = vi.fn();

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({ content: null, version: 0 }),
        resolveAccountEncryptionMode: async () => 'e2ee',
        updateSettings,
      },
    })).resolves.toEqual({
      status: 'locked',
      reason: 'encryptionMaterialUnavailable',
    });

    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('returns a locked result for retained encrypted settings when token-only credentials lack material', async () => {
    await expect(updateAccountSettingsV2WithRetry({
      credentials: createTokenOnlyCredentialsStub(),
      mutation: { operations: [{ op: 'reset', key: 'analyticsOptOut' }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: 'retained-e2ee-settings' },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
      },
    })).resolves.toEqual({
      status: 'locked',
      reason: 'encryptionMaterialUnavailable',
    });
  });

  it('returns a locked result without writing when encrypted Settings content cannot be opened', async () => {
    const updateSettings = vi.fn();

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: 'not-a-readable-account-settings-ciphertext' },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({
      status: 'locked',
      reason: 'contentUnreadable',
    });

    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('returns retryable unavailable before mutating when the Settings fetch cannot reach the server', async () => {
    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => {
          throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
        },
      },
    })).resolves.toEqual({ status: 'unavailable', retryable: true });
  });

  it('returns retryable unavailable for a one-shot mutation before it can read its expected version', async () => {
    const mutate = vi.fn((settings: Readonly<Record<string, unknown>>) => ({ ...settings, secret: 'new' }));

    await expect(updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      mutate,
      deps: {
        fetchSettings: async () => {
          throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
        },
      },
    })).resolves.toEqual({ status: 'unavailable', retryable: true });

    expect(mutate).not.toHaveBeenCalled();
  });

  it('normalizes a keyed caller Saved Secret to raw SecretString inside a plain server envelope', async () => {
    const credentials = createLegacyCredentialsStub();
    const encryptedValue = encryptSecretStringV1(
      'plain-cross-device-secret',
      deriveSettingsSecretsKeyForCredentials(credentials),
      (length) => new Uint8Array(length).fill(4),
    );
    const prepared: SavedSecret = {
      id: 'secret-provider',
      name: 'Provider secret',
      kind: 'apiKey',
      encryptedValue: { _isSecretValue: true, encryptedValue },
      createdAt: 1,
      updatedAt: 1,
    };
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 2,
    }));

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'secrets', value: [prepared] }] },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 1 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    });

    expect(updateSettings).toHaveBeenCalledWith({
      expectedVersion: 1,
      content: {
        t: 'plain',
        v: expect.objectContaining({
          secrets: [expect.objectContaining({
            encryptedValue: {
              _isSecretValue: true,
              value: 'plain-cross-device-secret',
            },
          })],
        }),
      },
    });
  });

  it('normalizes raw SecretString values before sealing an E2EE settings envelope', async () => {
    const credentials = createLegacyCredentialsStub();
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: {},
      randomBytes: () => new Uint8Array(24).fill(1),
    });
    const posts: AccountSettingsStoredContentEnvelope[] = [];

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: {
        operations: [{ op: 'set', key: 'secrets', value: [{
          id: 'secret-provider',
          name: 'Provider secret',
          kind: 'apiKey',
          encryptedValue: {
            _isSecretValue: true,
            value: 'e2ee-provider-secret',
          },
          createdAt: 1,
          updatedAt: 1,
        }] }],
      },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: initialCiphertext },
          version: 1,
        }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings: async (request) => {
          if (request.content) posts.push(request.content);
          return { success: true, version: 2 };
        },
        randomBytes: (length) => new Uint8Array(length).fill(3),
      },
    });

    const posted = posts[0] ?? null;
    expect(posted?.t).toBe('encrypted');
    if (posted?.t !== 'encrypted') throw new Error('expected encrypted settings envelope');
    const opened = openAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: posted.c,
    });
    const secrets = (opened?.value as { secrets?: SavedSecret[] } | undefined)?.secrets ?? [];
    expect(secrets[0]?.encryptedValue.value).toBeUndefined();
    expect(decryptSecretValueWithKeysV1(
      secrets[0]?.encryptedValue,
      deriveSettingsSecretsReadKeysForCredentials(credentials),
    )).toBe('e2ee-provider-secret');
  });

  it('decrypts encrypted v2 content, applies mutation, and posts encrypted content back', async () => {
    const credentials = createLegacyCredentialsStub();
    const initial = { ...accountSettingsParse({ schemaVersion: 2 }), analyticsOptOut: false };
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: initial,
      randomBytes: () => new Uint8Array(24).fill(1),
    });

    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: initialCiphertext },
          version: 10,
        }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          return { success: true, version: 11 };
        },
        randomBytes: () => new Uint8Array(24).fill(2),
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.expectedVersion).toBe(10);
    expect(calls[0]?.content?.t).toBe('encrypted');

    const postedCiphertext = (calls[0]?.content as any)?.c ?? '';
    const opened = openAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: postedCiphertext,
    });
    expect(opened?.value).toMatchObject({ analyticsOptOut: true });
  });

  it('reapplies one immutable mutation to the fresh base after a CAS conflict', async () => {
    const credentials = createLegacyCredentialsStub();
    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];
    let attempt = 0;

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 2 }) },
          version: 1,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          attempt += 1;
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          if (attempt === 1) {
            return {
              success: false,
              error: 'version-mismatch',
              currentVersion: 2,
              currentContent: { t: 'plain', v: accountSettingsParse({ schemaVersion: 2, otherKey: 'changed' }) },
            };
          }
          return { success: true, version: 3 };
        },
      },
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.expectedVersion).toBe(1);
    expect(calls[1]?.expectedVersion).toBe(2);
    expect((calls[1]?.content as any)?.v).toMatchObject({
      otherKey: 'changed',
      analyticsOptOut: true,
    });
  });

  it('never exceeds three attempts when an untyped caller supplies a larger override', async () => {
    const updateSettings = vi.fn(async (request: Readonly<{
      expectedVersion: number;
      content: AccountSettingsStoredContentEnvelope | null;
    }>): Promise<AccountSettingsV2UpdateResponse> => ({
      success: false,
      error: 'version-mismatch',
      currentVersion: request.expectedVersion + 1,
      currentContent: { t: 'plain', v: accountSettingsParse({ schemaVersion: 7 }) },
    }));

    const result = await updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      maxAttempts: 10,
      deps: {
        fetchSettings: async () => ({
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 7 }) },
          version: 1,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    } as Parameters<typeof updateAccountSettingsV2WithRetry>[0] & { maxAttempts: number });

    expect(result).toEqual({ status: 'conflict', currentVersion: 4 });
    expect(updateSettings).toHaveBeenCalledTimes(3);
  });

  it('rejects malformed known raw fields before applying an unrelated immutable operation', async () => {
    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];

    const result = await updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: {
            t: 'plain',
            v: {
              usageLimitRecoverySettingsV1: 'malformed-but-untouched',
              unknownFutureField: { keep: true },
            },
          },
          version: 7,
        }),
        resolveAccountEncryptionMode: async () => 'plain',
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          return { success: true, version: 8 };
        },
      },
    });

    expect(result).toEqual({ status: 'invalid', reason: 'invalidValue' });
    expect(calls).toHaveLength(0);
  });

  it('preserves a bounded unknown future field while applying an immutable operation', async () => {
    const credentials = createLegacyCredentialsStub();
    const initial = {
      schemaVersion: 2,
      customFutureField: { preserved: true },
      analyticsOptOut: false,
    };
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: initial,
      randomBytes: () => new Uint8Array(24).fill(1),
    });

    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: initialCiphertext },
          version: 10,
        }),
        resolveAccountEncryptionMode: async () => 'e2ee',
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          return { success: true, version: 11 };
        },
        randomBytes: () => new Uint8Array(24).fill(2),
      },
    });

    const posted = calls[0]?.content;
    expect(posted?.t).toBe('encrypted');
    if (posted?.t !== 'encrypted') throw new Error('expected encrypted content');
    const opened = openAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: posted.c,
    });
    expect(opened?.value).toEqual({
      schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
      customFutureField: { preserved: true },
      analyticsOptOut: true,
    });
  });

  it('does not materialize parser defaults while applying an immutable operation', async () => {
    const credentials = createLegacyCredentialsStub();
    const initial = {
      schemaVersion: 2,
      customFutureField: { preserved: true },
    };
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: initial,
      randomBytes: () => new Uint8Array(24).fill(1),
    });

    const calls: Array<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }> = [];

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: initialCiphertext },
          version: 10,
        }),
        resolveAccountEncryptionMode: async () => 'e2ee',
        updateSettings: async (req: Readonly<{ expectedVersion: number; content: AccountSettingsStoredContentEnvelope | null }>): Promise<AccountSettingsV2UpdateResponse> => {
          calls.push({ expectedVersion: req.expectedVersion, content: req.content });
          return { success: true, version: 11 };
        },
        randomBytes: () => new Uint8Array(24).fill(2),
      },
    });

    const posted = calls[0]?.content;
    expect(posted?.t).toBe('encrypted');
    if (posted?.t !== 'encrypted') throw new Error('expected encrypted content');
    const opened = openAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: posted.c,
    });
    expect(opened?.value).toEqual({
      schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
      customFutureField: { preserved: true },
      analyticsOptOut: true,
    });
  });

  it('rejects a semantically no-op operation when an unrelated known root is malformed', async () => {
    const credentials = createLegacyCredentialsStub();
    const initial = {
      schemaVersion: 2,
      usageLimitRecoverySettingsV1: 'malformed-but-untouched',
    };
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: initial,
      randomBytes: () => new Uint8Array(24).fill(1),
    });
    let updateCalls = 0;
    const writes: AccountSettingsCache[] = [];

    const result = await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'reset', key: 'analyticsOptOut' }] },
      deps: {
        fetchSettings: async () => ({
          content: { t: 'encrypted', c: initialCiphertext },
          version: 10,
        }),
        resolveAccountEncryptionMode: async () => 'e2ee',
        updateSettings: async (): Promise<AccountSettingsV2UpdateResponse> => {
          updateCalls += 1;
          return { success: true, version: 11 };
        },
        writeCache: async (_path, cache) => {
          writes.push(cache);
        },
      },
    });

    expect(result).toEqual({ status: 'invalid', reason: 'invalidValue' });
    expect(updateCalls).toBe(0);
    expect(writes).toEqual([]);
  });

  it('reports the refused Settings response body code as the unavailable reason', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 503,
      data: { error: 'account_settings_storage_unavailable' },
    } as any);

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
    })).resolves.toEqual({
      status: 'unavailable',
      retryable: true,
      reason: 'account_settings_storage_unavailable',
    });
  });

  it.each([updateAccountSettingsV2OnceAgainstLatest, updateAccountSettingsV2WithRetry])(
    'reports a confirmed Settings write refusal as retryable (%#)', async update => {
      vi.spyOn(axios, 'get').mockImplementation(async url => ({
        status: 200,
        data: new URL(url).pathname === '/v1/account/encryption/currentness'
          ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
          : { version: 5, content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 6 }) } },
      }));
      const post = vi.spyOn(axios, 'post').mockResolvedValue({
        status: 503, data: { error: 'account_settings_storage_unavailable' },
      });
      await expect(update({
        credentials: createTokenOnlyCredentialsStub(),
        prepareMutation: () => ({ operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] }),
      })).resolves.toEqual({ status: 'unavailable', retryable: true, reason: 'account_settings_storage_unavailable' });
      expect(post).toHaveBeenCalledOnce();
    },
  );

  it('does not present an unexpected refusal payload as a Settings reason', async () => {
    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 502,
      data: '<html><body>Bad Gateway</body></html>',
    } as any);

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
    })).resolves.toEqual({ status: 'unavailable', retryable: true });
  });

  it('uses apiServerUrl for fetch and update requests when canonical serverUrl differs', async () => {
    Object.assign(mutableConfigurationForTest(), {
      serverUrl: 'https://public.example.test',
      apiServerUrl: 'http://127.0.0.1:3005',
      publicServerUrl: 'https://public.example.test',
      webappUrl: 'https://public.example.test',
    });

    const getSpy = vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({
        status: 200,
        data: {
          version: 5,
          content: { t: 'plain', v: accountSettingsParse({ schemaVersion: 6 }) },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
      } as any);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      status: 200,
      data: { success: true, version: 6 },
    } as any);

    const result = await updateAccountSettingsV2WithRetry({
      credentials: { ...createTokenOnlyCredentialsStub(), token: 't' },
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
    });

    expect(result).toMatchObject({ status: 'applied', version: 6 });
    expect(getSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3005/v2/account/settings',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer t' }),
      }),
    );
    expect(getSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3005/v1/account/encryption/currentness',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer t' }),
      }),
    );
    expect(postSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3005/v2/account/settings',
      expect.objectContaining({
        content: { t: 'plain', v: expect.objectContaining({ analyticsOptOut: true }) },
        expectedVersion: 5,
      }),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer t' }),
      }),
    );
  });

  it('writes the refreshed disk cache under a credentials-derived path', async () => {
    const writeCache = vi.fn(async () => {});
    const resolveCachePath = vi.fn((credentials?: StoredCredentials) => `/tmp/server/${credentials?.token ?? 'missing'}/account.settings.cache.json`);
    const credentials = { ...createLegacyCredentialsStub(), token: 'token-account-a' };
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: accountSettingsParse({}),
      randomBytes: () => new Uint8Array(24).fill(1),
    });

    await updateAccountSettingsV2WithRetry({
      credentials,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        resolveCachePath,
        writeCache,
        fetchSettings: async () => ({ content: { t: 'encrypted', c: initialCiphertext }, version: 5 }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings: async () => ({ success: true, version: 6 }),
      },
    });

    expect(resolveCachePath).toHaveBeenCalledWith(expect.objectContaining({ token: 'token-account-a' }));
    expect(writeCache).toHaveBeenCalledWith(
      '/tmp/server/token-account-a/account.settings.cache.json',
      expect.objectContaining({ version: 2, settingsVersion: 6 }),
    );
  });

  it('rejects a stale explicit version before evaluating a one-shot mutation or writing', async () => {
    const mutate = vi.fn((settings: Readonly<Record<string, unknown>>) => ({ ...settings, secret: 'new' }));
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({ success: true, version: 7 }));

    const result = await updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      mutate,
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 6 }),
        updateSettings,
      },
    });

    expect(result).toEqual({ status: 'conflict', currentVersion: 6 });
    expect(mutate).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('does not replay a one-shot mutation after an Account Settings CAS conflict', async () => {
    const mutate = vi.fn((settings: Readonly<Record<string, unknown>>) => ({ ...settings, secret: 'new' }));
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: false,
      error: 'version-mismatch',
      currentVersion: 6,
      currentContent: { t: 'plain', v: { concurrent: true } },
    }));

    const result = await updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      mutate,
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    });

    expect(result).toEqual({ status: 'conflict', currentVersion: 6 });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('does not durably cache an acknowledged one-shot encrypted write after its commit lifetime retires', async () => {
    const credentials = createLegacyCredentialsStub();
    const initialContent = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: {},
      randomBytes: () => new Uint8Array(24).fill(1),
    });
    let commitCurrent = true;
    const cached: AccountSettingsCache[] = [];

    const result = await updateAccountSettingsV2Once({
      credentials,
      expectedVersion: 5,
      shouldCommit: () => commitCurrent,
      mutate: (settings) => ({ ...settings, analyticsOptOut: true }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'encrypted', c: initialContent }, version: 5 }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        randomBytes: () => new Uint8Array(24).fill(2),
        updateSettings: async () => {
          commitCurrent = false;
          return { success: true, version: 6 };
        },
        resolveCachePath: () => '/tmp/account-settings.cache.json',
        writeCache: async (_path, cache, options) => {
          if (options?.shouldCommit?.() !== false) cached.push(cache);
        },
      },
    });

    expect(result).toMatchObject({ status: 'applied', version: 6 });
    expect(cached).toEqual([]);
  });

  it('marks a submitted one-shot write with a lost response as outcome unknown', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      throw new Error('connection reset after request body');
    });

    await expect(updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      mutate: (settings) => ({ ...settings, secret: 'new' }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'outcomeUnknown', lastKnownVersion: 5 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('returns a received replay-safe CAS success after cancellation starts during submission', async () => {
    const controller = new AbortController();
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      return { success: true, version: 6 };
    });

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      signal: controller.signal,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toMatchObject({ status: 'applied', version: 6 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('returns a received replay-safe CAS conflict after cancellation starts during submission', async () => {
    const controller = new AbortController();
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      return {
        success: false,
        error: 'version-mismatch',
        currentVersion: 6,
        currentContent: { t: 'plain', v: { concurrent: true } },
      };
    });

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      signal: controller.signal,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'conflict', currentVersion: 6 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('settles an aborted submitted replay-safe write as satisfied only after a fresh raw read proves its sparse patch', async () => {
    const controller = new AbortController();
    let fetchCount = 0;
    const fetchSettings = vi.fn(async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? { content: { t: 'plain' as const, v: {} }, version: 5 }
        : { content: { t: 'plain' as const, v: { analyticsOptOut: true } }, version: 6 };
    });
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      throw new Error('connection reset after request body');
    });

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      signal: controller.signal,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings,
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toMatchObject({ status: 'satisfied', version: 6 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(fetchSettings).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('confirms a retained-host reset only when readback cleared its development alias: %s', async (cleared) => {
    const raw = {
      sessionTmuxByMachineId: {
        machine: { useTmux: false, terminalHost: 'herdr', sessionName: '', isolated: true, tmpDir: null },
      },
    };
    let fetchCount = 0;
    const resetRaw = {
      sessionTmuxByMachineId: {
        machine: { useTmux: false, sessionName: '', isolated: true, tmpDir: null },
      },
    };
    const fetchSettings = vi.fn(async () => {
      fetchCount += 1;
      return {
        content: { t: 'plain' as const, v: fetchCount > 1 && cleared ? resetRaw : raw },
        version: fetchCount === 1 ? 5 : 6,
      };
    });
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      throw new Error('connection reset after request body');
    });
    const result = await updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'reset', key: 'sessionTerminalHostByMachineId' }] },
      deps: {
        fetchSettings,
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    });
    if (cleared) {
      expect(result.status).toBe('satisfied');
      if (result.status !== 'satisfied') throw new Error('Expected confirmed reset');
      expect(result.version).toBe(6);
      expect(result.settings.sessionTerminalHostByMachineId).toEqual({});
    } else {
      expect(result).toEqual({ status: 'outcomeUnknown', lastKnownVersion: 6 });
    }
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(fetchSettings).toHaveBeenCalledTimes(2);
  });

  it('settles an aborted submitted replay-safe write as outcome unknown when a fresh raw read cannot prove its sparse patch', async () => {
    const controller = new AbortController();
    let fetchCount = 0;
    const fetchSettings = vi.fn(async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? { content: { t: 'plain' as const, v: {} }, version: 5 }
        : { content: { t: 'plain' as const, v: { concurrent: true } }, version: 6 };
    });
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      throw new Error('connection reset after request body');
    });

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      signal: controller.signal,
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings,
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'outcomeUnknown', lastKnownVersion: 6 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(fetchSettings).toHaveBeenCalledTimes(2);
  });

  it('returns typed invalid tooLarge for an oversized plain Account feature map before submitting it', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 6,
    }));

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: {
        operations: [{
          op: 'set',
          key: 'featureToggles',
          value: Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [`futureFeature${index}`, true] as const)),
        }],
      },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'invalid', reason: 'tooLarge' });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('returns typed invalid tooLarge for a migration-only oversized plain predecessor before submitting a new mutation', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 6,
    }));

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'reset', key: 'analyticsOptOut' }] },
      deps: {
        fetchSettings: async () => ({
          content: {
            t: 'plain',
            v: { payload: 'x'.repeat(ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES) },
          },
          version: 5,
        }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'invalid', reason: 'tooLarge' });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('returns typed invalid tooLarge for an oversized encrypted Account feature map before submitting it', async () => {
    const credentials = createLegacyCredentialsStub();
    const initialCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: {},
      randomBytes: () => new Uint8Array(24).fill(1),
    });
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 6,
    }));

    await expect(updateAccountSettingsV2WithRetry({
      credentials,
      mutation: {
        operations: [{
          op: 'set',
          key: 'featureToggles',
          value: Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [`futureFeature${index}`, true] as const)),
        }],
      },
      deps: {
        fetchSettings: async () => ({ content: { t: 'encrypted', c: initialCiphertext }, version: 5 }),
        resolveAccountEncryptionMode: resolveE2eeAccountEncryptionMode,
        updateSettings,
        randomBytes: () => new Uint8Array(24).fill(2),
      },
    })).resolves.toEqual({ status: 'invalid', reason: 'tooLarge' });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('maps a received V2 typed too-large refusal without retrying', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => (
      {
        success: false,
        error: 'invalid',
        reason: 'tooLarge',
      } as unknown as AccountSettingsV2UpdateResponse
    ));

    await expect(updateAccountSettingsV2WithRetry({
      credentials: createLegacyCredentialsStub(),
      mutation: { operations: [{ op: 'set', key: 'analyticsOptOut', value: true }] },
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'invalid', reason: 'tooLarge' });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('returns typed invalid tooLarge for an oversized one-shot mutation before submitting it', async () => {
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => ({
      success: true,
      version: 6,
    }));

    await expect(updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      mutate: (settings) => ({
        ...settings,
        payload: 'x'.repeat(ACCOUNT_SETTINGS_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES),
      }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'invalid', reason: 'tooLarge' });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('returns a received one-shot CAS conflict after cancellation starts during submission', async () => {
    const controller = new AbortController();
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      return {
        success: false,
        error: 'version-mismatch',
        currentVersion: 6,
        currentContent: { t: 'plain', v: { concurrent: true } },
      };
    });

    await expect(updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      signal: controller.signal,
      mutate: (settings) => ({ ...settings, secret: 'new' }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'conflict', currentVersion: 6 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });

  it('marks an aborted submitted one-shot write with no response as outcome unknown', async () => {
    const controller = new AbortController();
    const updateSettings = vi.fn(async (): Promise<AccountSettingsV2UpdateResponse> => {
      controller.abort();
      throw new Error('connection reset after request body');
    });

    await expect(updateAccountSettingsV2Once({
      credentials: createLegacyCredentialsStub(),
      expectedVersion: 5,
      signal: controller.signal,
      mutate: (settings) => ({ ...settings, secret: 'new' }),
      deps: {
        fetchSettings: async () => ({ content: { t: 'plain', v: {} }, version: 5 }),
        resolveAccountEncryptionMode: resolvePlainAccountEncryptionMode,
        updateSettings,
      },
    })).resolves.toEqual({ status: 'outcomeUnknown', lastKnownVersion: 5 });
    expect(updateSettings).toHaveBeenCalledTimes(1);
  });
});
