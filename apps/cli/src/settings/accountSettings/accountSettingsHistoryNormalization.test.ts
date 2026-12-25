import { sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { normalizeCliAccountSettingsHistoryAfterTransfer } from './accountSettingsHistoryNormalization';
import { emptyAccountSettingsHistoryCaptureResponse } from './emptyAccountSettingsHistoryCapture.testkit';

const boundary = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
// HTTP is the boundary; orchestration, envelope opening and normalization stay real.
vi.mock('@/api/client/credentialAxios', () => ({ default: { get: boundary.get, post: boundary.post, isAxiosError: () => false } }));

describe('captured CLI Account Settings history normalization', () => {
  beforeEach(() => { boundary.get.mockReset(); boundary.post.mockReset(); });

  it('reuses completed history only after fresh head and destination capture, and reads only the new row after a changed head', async () => {
    let settingsVersion = 7;
    // Every write retains the version it replaced.
    const retainedVersions = () => settingsVersion === 7 ? [6] : [6, 7];
    let eventVersion = 1;
    let detailReads: number[] = [];
    const takeDetailReads = () => { const taken = detailReads; detailReads = []; return taken; };
    let currentnessReads = 0;
    boundary.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') {
        currentnessReads++;
        return { status: 200, data: { mode: 'plain', version: eventVersion++, settingsVersion,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      const capture = emptyAccountSettingsHistoryCaptureResponse(path);
      if (capture) return capture;
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 404, data: {} };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: retainedVersions().map(version => ({ version,
        contentKind: 'plain', byteLength: 20, createdAt: '2026-01-01T00:00:00.000Z' })) } };
      const detailVersion = retainedVersions().find(version => path === `/v2/account/settings/history/${version}`);
      if (detailVersion !== undefined) {
        detailReads.push(detailVersion);
        return { status: 200, data: { version: detailVersion, content: { t: 'plain', v: { preferredLanguage: 'de' } },
          createdAt: '2026-01-01T00:00:00.000Z' } };
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const input = { credentials: { token: 'checkpoint-fixture', encryption: null }, serverBaseUrl: 'https://captured.home',
      isCurrent: async () => true, destinationAuthority: { activeTransferredRoots: [] } } satisfies Parameters<typeof normalizeCliAccountSettingsHistoryAfterTransfer>[0];
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'complete' });
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer({ ...input, serverBaseUrl: 'https://captured.home/' }))
      .toEqual({ status: 'complete' });
    expect(takeDetailReads()).toEqual([6]);
    expect(currentnessReads).toBe(2);
    settingsVersion++;
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'complete' });
    expect(takeDetailReads()).toEqual([7]);
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer({ ...input, serverBaseUrl: 'https://another.home' }))
      .toEqual({ status: 'complete' });
    expect(takeDetailReads()).toEqual([6, 7]);
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer({ ...input, credentials: { token: 'other-checkpoint-fixture', encryption: null } }))
      .toEqual({ status: 'complete' });
    expect(takeDetailReads()).toEqual([6, 7]);
    input.credentials.token = 'rotated-checkpoint-fixture';
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'complete' });
    expect(takeDetailReads()).toEqual([6, 7]);
    expect(boundary.post).not.toHaveBeenCalled();
  });

  it('retries incomplete history and refuses a retired credential lifetime before reusing completion', async () => {
    let unavailable = true;
    let current = true;
    let detailReads = 0;
    boundary.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      const capture = emptyAccountSettingsHistoryCaptureResponse(path);
      if (capture) return capture;
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 404, data: {} };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [{ version: 6,
        contentKind: 'plain', byteLength: 20, createdAt: '2026-01-01T00:00:00.000Z' }] } };
      if (path === '/v2/account/settings/history/6') {
        detailReads++;
        return unavailable ? { status: 503, data: {} } : { status: 200, data: { version: 6,
          content: { t: 'plain', v: {} }, createdAt: '2026-01-01T00:00:00.000Z' } };
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const input = { credentials: { token: 'pending-checkpoint-fixture', encryption: null }, serverBaseUrl: 'https://captured.home',
      isCurrent: async () => current, destinationAuthority: { activeTransferredRoots: [] } } satisfies Parameters<typeof normalizeCliAccountSettingsHistoryAfterTransfer>[0];
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'cleanup-pending', versions: [6] });
    unavailable = false;
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'complete' });
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer(input)).toEqual({ status: 'complete' });
    expect(detailReads).toBe(2);
    current = false;
    await expect(normalizeCliAccountSettingsHistoryAfterTransfer(input)).rejects.toThrow();
    expect(detailReads).toBe(2);
  });

  it('uses the admitted Account write format when replacing retained encrypted Settings', async () => {
    const machineKey = new Uint8Array(32).fill(10);
    const contentRoot = new Uint8Array(32).fill(20);
    const material = { type: 'dataKey' as const, machineKey };
    const credentials = { token: 'history-current-writer', encryption: {
      ...material, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot,
    } };
    const retained = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings', material, randomBytes: tweetnacl.randomBytes,
      payload: { profiles: [{ id: 'moved' }], futurePreference: { keep: true } },
    }) };
    boundary.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 3, settingsVersion: 7, signingKeyFingerprint: 'signing-key',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(credentials.encryption.publicKey), updatedAt: 1, accountScopedWriteV2At: 12,
      } };
      if (path === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: {
        status: 'present', revision: 2, content: sealProfileTransferContentV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          mode: 'e2ee', material,
          record: { v: 1, phase: 'active', sourceSettingsVersion: 6, migratedLogicalRevision: 1, inventory: [] },
        }),
      } };
      const capture = emptyAccountSettingsHistoryCaptureResponse(path);
      if (capture) return capture;
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 404, data: {} };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [{
        version: 6, contentKind: 'encrypted', byteLength: 100, createdAt: '2026-01-01T00:00:00.000Z',
      }] } };
      if (path === '/v2/account/settings/history/6') return { status: 200, data: {
        version: 6, content: retained, createdAt: '2026-01-01T00:00:00.000Z',
      } };
      throw new Error(`Unexpected request ${url}`);
    });
    boundary.post.mockResolvedValue({ status: 200, data: { status: 'applied' } });
    expect(await normalizeCliAccountSettingsHistoryAfterTransfer({ credentials, serverBaseUrl: 'https://captured.home',
      isCurrent: async () => true, destinationAuthority: { activeTransferredRoots: ['profiles'] } }))
      .toEqual({ status: 'complete' });
    const mutation = boundary.post.mock.calls.find(([url]) => url.endsWith('/history/6/mutate'))?.[1];
    const ciphertext = mutation?.operation.content.c;
    expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material: { type: 'contentRoot', contentRoot }, ciphertext }))
      .toMatchObject({ format: 'account_scoped_v2', value: { futurePreference: { keep: true } } });
    expect(openAccountScopedBlobCiphertext({ kind: 'account_settings',
      material: { ...material, contentRoot: machineKey }, ciphertext })).toBeNull();
  });

  it('cleans only proved items on the captured Home and retains exact unknown or locked versions pending', async () => {
    const migrated = { id: 'migrated', name: 'Old', kind: 'token', encryptedValue: {
      _isSecretValue: true, value: 'old-fixture' }, createdAt: 1, updatedAt: 1 };
    const untransferred = { ...migrated, id: 'not-migrated' };
    const unknown = { ...migrated, futureCredential: 'retained-fixture' };
    const recorded = { t: 'plain', v: { secrets: [migrated, untransferred, unknown], futurePreference: { keep: true } } };
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: 'account-fixture',
      source: { kind: 'personal-saved-secret', secretId: migrated.id } });
    boundary.get.mockImplementation(async (url: string) => {
      if (url === 'https://captured.home/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 2, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url === 'https://captured.home/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
      if (url === 'https://captured.home/v1/account/entity-rows/prompt-library') return { status: 404, data: {} };
      const capture = emptyAccountSettingsHistoryCaptureResponse(new URL(url).pathname);
      if (capture) return capture;
      if (url === 'https://captured.home/v1/account/entity-rows/provider-connections') return { status: 404, data: {} };
      if (url === 'https://captured.home/v2/account/settings/history') return { status: 200, data: { snapshots: [6, 5].map(version => ({
        version, contentKind: version === 6 ? 'plain' : 'encrypted', byteLength: 100, createdAt: '2026-01-01T00:00:00.000Z' })) } };
      if (url === 'https://captured.home/v2/account/settings/history/6') return { status: 200, data: {
        version: 6, content: recorded, createdAt: '2026-01-01T00:00:00.000Z' } };
      if (url === 'https://captured.home/v2/account/settings/history/5') return { status: 200, data: {
        version: 5, content: { t: 'encrypted', c: 'locked-fixture' }, createdAt: '2026-01-01T00:00:00.000Z' } };
      throw new Error(`Unexpected request ${url}`);
    });
    boundary.post.mockResolvedValue({ status: 200, data: { status: 'applied' } });
    const result = await normalizeCliAccountSettingsHistoryAfterTransfer({ credentials: { token: 'bearer-fixture', encryption: null },
      serverBaseUrl: 'https://captured.home', isCurrent: async () => true, destinationAuthority: { activeTransferredRoots: [],
        savedSecretTransfers: [{ savedSecretId: migrated.id, resourceId, expectedRevision: 1 }] } });
    expect(result).toEqual({ status: 'cleanup-pending', versions: [5, 6] });
    expect(boundary.post.mock.calls.map(([url, body]) => ({ url, body }))).toEqual([{
      url: 'https://captured.home/v2/account/settings/history/6/mutate', body: {
        expectedSettingsVersion: 7, expectedProfileTransferRevision: 'absent',
        expectedEncryptionCurrentness: { mode: 'plain', signingKeyFingerprint: null, contentKeyFingerprint: null },
        expectedContent: recorded, operation: { kind: 'normalize', removedRoots: [],
          savedSecretTransfers: [{ savedSecretId: migrated.id, resourceId, expectedRevision: 1 }],
          content: { t: 'plain', v: { secrets: [untransferred, unknown], futurePreference: { keep: true } } } },
      },
    }]);
  });
});
