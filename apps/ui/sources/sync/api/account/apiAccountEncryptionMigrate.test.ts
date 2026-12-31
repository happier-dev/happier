import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { getAccountEncryptionModeCacheRevision } from './apiAccountEncryptionMode';

const fetchBoundary = vi.fn<typeof fetch>();
let cacheRevision: number;

import {
  AccountEncryptionMigrateRequestSchema,
  migrateAccountEncryptionMode,
  readAccountEncryptionMigrationPluginDataInventory,
} from './apiAccountEncryptionMigrate';

const EMPTY_STORAGE_DIRECTIVES = {
  machines: { action: 'assert_empty' as const },
  todos: { action: 'assert_empty' as const },
  artifacts: { action: 'assert_empty' as const },
  sessions: { action: 'assert_empty' as const },
  reviewComments: { action: 'assert_empty' as const },
  sessionOrganization: { action: 'assert_empty' as const },
  pets: { action: 'assert_empty' as const },
};

const PLAIN_REQUEST = AccountEncryptionMigrateRequestSchema.parse({
  toMode: 'plain',
  expectedAccountVersion: 3,
  expectedSigningKeyFingerprint: 'aemk1_signing',
  expectedContentKeyFingerprint: 'aemk1_content',
  expectedSettingsVersion: 0,
  settingsContent: { t: 'plain', v: {} },
  connectedServices: { action: 'assert_empty' },
  automations: { action: 'assert_empty' },
  ...EMPTY_STORAGE_DIRECTIVES,
});

const E2EE_REQUEST = AccountEncryptionMigrateRequestSchema.parse({
  ...PLAIN_REQUEST,
  toMode: 'e2ee',
  settingsContent: { t: 'encrypted', c: 'cipher' },
  keyProof: {
    v: 1,
    publicKey: 'public-key',
    signature: 'request-signature',
    contentPublicKey: 'content-public-key',
    contentPublicKeySig: 'content-key-signature',
  },
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('migrateAccountEncryptionMode', () => {
  beforeEach(async () => {
    fetchBoundary.mockReset();
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'https://migration.example.test' });
    cacheRevision = getAccountEncryptionModeCacheRevision();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
      return await fetchBoundary(input, init);
    });
  });

  afterEach(async () => {
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    vi.unstubAllGlobals();
  });

  it.each([
    { status: 400, body: { error: 'invalid-params', reason: 'migration_inventory_changed' },
      code: 'migration_inventory_changed', messageKey: 'settingsAccount.encryptionInventoryChanged' },
    { status: 400, body: { error: 'invalid-params', reason: 'broker_operation_unavailable' },
      code: 'broker_operation_unavailable', messageKey: 'settingsAccount.encryptionCloudItemsBlock' },
    { status: 413, body: { error: 'migration_too_large' }, code: 'migration_too_large', messageKey: 'settingsAccount.encryptionRequestTooLarge' },
    { status: 400, body: { error: 'pets_not_empty' }, code: 'pets_not_empty', messageKey: 'settingsAccount.encryptionPetBlocks' },
    { status: 400, body: { error: 'artifacts_not_empty' }, code: 'artifacts_not_empty', messageKey: 'settingsAccount.encryptionInventoryChanged' },
    { status: 403, body: { error: 'e2ee-required' }, code: 'e2ee-required', messageKey: 'settingsAccount.encryptionRequiredByHome' },
    { status: 403, body: { error: 'plaintext-only' }, code: 'plaintext-only', messageKey: 'settingsAccount.encryptionPlainOnlyHome' },
    { status: 400, body: { error: 'plugin_webhooks_pending' }, code: 'plugin_webhooks_pending', messageKey: 'settingsAccount.encryptionPluginWebhooksPending' },
  ] as const)('presents the typed $code refusal without losing its code or status', async ({ status, body, code, messageKey }) => {
    const response = jsonResponse(body, status);
    response.headers.set('x-request-id', 'migration-request');
    fetchBoundary.mockResolvedValueOnce(response);
    await expect(migrateAccountEncryptionMode({ token: 't' }, PLAIN_REQUEST, { retry: 'none' }))
      .rejects.toSatisfy((error: unknown) => error instanceof HappyError && error.code === code
        && error.status === status && error.message === t(messageKey) && error.requestId === 'migration-request');
  });

  it('retains an unrecognized Home refusal code for the App diagnostics', async () => {
    const response = jsonResponse({ error: 'quota_exceeded', budget: 'unknown' }, 413);
    response.headers.set('x-request-id', 'migration-request');
    fetchBoundary.mockResolvedValueOnce(response);
    await expect(migrateAccountEncryptionMode({ token: 't' }, PLAIN_REQUEST, { retry: 'none' }))
      .rejects.toSatisfy((error: unknown) => error instanceof HappyError
        && error.code === 'quota_exceeded'
        && error.status === 413
        && error.message === t('settingsAccount.encryptionUpdateFailed')
        && error.requestId === 'migration-request');
  });

  it('presents the account artifact quota refusal with its byte values', async () => {
    const response = jsonResponse({ error: 'quota_exceeded', budget: 'account', limitBytes: 1024, usedBytes: 2048 }, 413);
    response.headers.set('x-request-id', 'migration-request');
    fetchBoundary.mockResolvedValueOnce(response);
    await expect(migrateAccountEncryptionMode({ token: 't' }, PLAIN_REQUEST, { retry: 'none' }))
      .rejects.toSatisfy((error: unknown) => error instanceof HappyError
        && error.code === 'quota_exceeded'
        && error.status === 413
        && error.message === t('artifacts.browser.quota.accountRefusedBody', {
          needed: formatAppDataBytes(2048, { kind: 'storage' }),
          limit: formatAppDataBytes(1024, { kind: 'storage' }),
        })
        && error.details !== undefined
        && error.requestId === 'migration-request');
  });

  it.each([
    { name: 'the Home refusing opt-out', request: PLAIN_REQUEST, body: { error: 'not_found' },
      code: 'not_found', message: 'Encryption opt-out is not enabled on this server' },
    { name: 'a missing response to an E2EE migration', request: E2EE_REQUEST, body: { error: 'not_found' },
      code: 'not_found', message: t('settingsAccount.encryptionUpdateFailed') },
    { name: 'a migration route that is unavailable', request: PLAIN_REQUEST,
      body: { statusCode: 404, error: 'Not Found', message: 'Route POST:/v1/account/encryption/migrate not found' },
      code: undefined, message: t('settingsAccount.encryptionUpdateFailed') },
    { name: 'a different typed refusal', request: PLAIN_REQUEST, body: { error: 'not-found' },
      code: 'not-found', message: t('settingsAccount.encryptionUpdateFailed') },
  ])('presents $name and retains the response identity', async ({ request, body, code, message }) => {
    const response = jsonResponse(body, 404);
    response.headers.set('x-request-id', 'migration-request');
    fetchBoundary.mockResolvedValueOnce(response);
    await expect(migrateAccountEncryptionMode({ token: 't' }, request, { retry: 'none' }))
      .rejects.toSatisfy((error: unknown) => error instanceof HappyError && error.code === code
        && error.status === 404 && error.message === message && error.requestId === 'migration-request');
  });

  it('presents a missing plugin inventory with its own response identity', async () => {
    const { createServerFetchForActiveServer } = await import('@/sync/http/client');
    fetchBoundary.mockImplementation(async url => {
      if (new URL(String(url)).pathname === '/v1/account/encryption/migrate/plugin-records/inventory') {
        return Response.json({ error: 'not_found' }, { status: 404, headers: { 'x-request-id': 'inventory-request' } });
      }
      return jsonResponse({ items: [] });
    });
    await expect(readAccountEncryptionMigrationPluginDataInventory(createServerFetchForActiveServer()))
      .rejects.toSatisfy((error: unknown) => error instanceof HappyError && error.code === 'not_found'
        && error.status === 404 && error.message === t('settingsAccount.encryptionUpdateFailed') && error.requestId === 'inventory-request');
  });

  it('reads both plugin inventories and refuses a malformed Home response', async () => {
    const { createServerFetchForActiveServer } = await import('@/sync/http/client');
    const settings = { pluginId: 'example.absent-plugin', revision: 1, envelope: { t: 'plain', v: { v: 1, values: { enabled: false } } } };
    fetchBoundary.mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/migrate/plugin-records/inventory') {
        return jsonResponse({ settings: [settings], storage: [] });
      }
      if (path === '/v1/account/encryption/migrate/collections/inventory') return jsonResponse({ items: [] });
      return jsonResponse({}, 404);
    });
    const read = () => readAccountEncryptionMigrationPluginDataInventory(createServerFetchForActiveServer());
    await expect(read()).resolves.toEqual({ pluginRecords: { settings: [settings], storage: [] }, collections: [] });

    fetchBoundary.mockImplementation(async () => jsonResponse({ items: 'invalid' }));
    await expect(read()).rejects.toThrow();
  });

  it('retains committed authoring-memory rows through the canonical migration response adapter', async () => {
    const content = { t: 'plain' as const, v: 'profile-a' };
    const request = AccountEncryptionMigrateRequestSchema.parse({ ...PLAIN_REQUEST,
      authoringMemory: { items: [{ key: 'lastUsedProfile', expectedRevision: 3, content }] },
    });
    const result = { success: true, mode: 'plain', accountVersion: 4, settingsVersion: 1,
      authoringMemory: { rows: [{ key: 'lastUsedProfile', revision: 4, content }] },
    };
    fetchBoundary.mockResolvedValueOnce(jsonResponse(result));
    await expect(migrateAccountEncryptionMode({ token: 't' }, request)).resolves.toEqual(result);
    expect(JSON.parse(String(fetchBoundary.mock.calls[0]![1]?.body))).toEqual(request);
  });

  it('retries a lost response with byte-identical migration request bytes', async () => {
    const lostResponse = Object.assign(
      new Error('response was lost after the server committed'),
      { retryable: true },
    );
    fetchBoundary
      .mockImplementationOnce(async () => {
        expect(getAccountEncryptionModeCacheRevision()).toBe(cacheRevision);
        throw lostResponse;
      })
      .mockImplementationOnce(async () => {
        expect(getAccountEncryptionModeCacheRevision()).toBe(cacheRevision);
        return jsonResponse({
          success: true,
          mode: 'plain',
          accountVersion: 4,
          settingsVersion: 1,
        }, 200);
      });

    await expect(
      migrateAccountEncryptionMode({ token: 'migration-token' }, PLAIN_REQUEST),
    ).resolves.toEqual({
      success: true,
      mode: 'plain',
      accountVersion: 4,
      settingsVersion: 1,
    });

    expect(fetchBoundary).toHaveBeenCalledTimes(2);
    const firstRequest = fetchBoundary.mock.calls[0]?.[1];
    const secondRequest = fetchBoundary.mock.calls[1]?.[1];
    for (const [input, init] of fetchBoundary.mock.calls) {
      expect(String(input)).toBe('https://migration.example.test/v1/account/encryption/migrate');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer migration-token');
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    }
    expect(firstRequest?.body).toBe(JSON.stringify(PLAIN_REQUEST));
    expect(secondRequest?.body).toBe(firstRequest?.body);
    expect(getAccountEncryptionModeCacheRevision()).toBe(cacheRevision + 1);
  });

  it('performs one direct POST when the caller owns migration retries', async () => {
    const lostResponse = Object.assign(
      new Error('response was lost after the server committed'),
      { retryable: true },
    );
    fetchBoundary
      .mockRejectedValueOnce(lostResponse)
      .mockResolvedValueOnce(
        jsonResponse(
          { error: 'invalid-params', reason: 'account_version_conflict' },
          409,
        ),
      );

    await expect(
      migrateAccountEncryptionMode(
        { token: 'migration-token' },
        PLAIN_REQUEST,
        { retry: 'none' },
      ),
    ).rejects.toBe(lostResponse);

    expect(fetchBoundary).toHaveBeenCalledTimes(1);
    expect(fetchBoundary.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(getAccountEncryptionModeCacheRevision()).toBe(cacheRevision);
  });

  it('rejects an incomplete success response without fabricating Account currentness', async () => {
    fetchBoundary.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        mode: 'plain',
        settingsVersion: 1,
      }, 200),
    );

    await expect(
      migrateAccountEncryptionMode(
        { token: 't' },
        PLAIN_REQUEST,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof HappyError)) return false;
      return err.code
        === 'account-encryption-migration-response-incompatible'
        && err.status === 200;
    });
    expect(getAccountEncryptionModeCacheRevision()).toBe(cacheRevision);
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  it('submits an E2EE migration through the same current transport', async () => {
    fetchBoundary.mockResolvedValueOnce(jsonResponse({ success: true, mode: 'e2ee', accountVersion: 4, settingsVersion: 1 }));
    await expect(
      migrateAccountEncryptionMode(
        { token: 't' },
        E2EE_REQUEST,
      ),
    ).resolves.toMatchObject({ success: true, mode: 'e2ee' });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  it('surfaces restore_required as a typed error code', async () => {
    fetchBoundary.mockResolvedValueOnce(
      jsonResponse({ error: 'invalid-params', reason: 'restore_required' }, 400),
    );

    await expect(
      migrateAccountEncryptionMode(
        { token: 't' },
        AccountEncryptionMigrateRequestSchema.parse({
          toMode: 'e2ee',
          expectedAccountVersion: 3,
          expectedSigningKeyFingerprint: 'aemk1_signing',
          expectedContentKeyFingerprint: 'aemk1_content',
          expectedSettingsVersion: 0,
          settingsContent: { t: 'encrypted', c: 'cipher' },
          connectedServices: { action: 'assert_empty' },
          automations: { action: 'assert_empty' },
          keyProof: {
            v: 1,
            publicKey: 'public-key',
            signature: 'request-signature',
            contentPublicKey: 'content-public-key',
            contentPublicKeySig: 'content-key-signature',
          },
          ...EMPTY_STORAGE_DIRECTIVES,
        }),
      ),
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof HappyError)) return false;
      return err.code === 'restore_required' && err.status === 400;
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  it('surfaces metadata_privacy_upgrade_required as a typed error code', async () => {
    fetchBoundary.mockResolvedValueOnce(
      jsonResponse({ error: 'metadata_privacy_upgrade_required' }, 400),
    );

    await expect(
      migrateAccountEncryptionMode(
        { token: 't' },
        PLAIN_REQUEST,
      ),
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof HappyError)) return false;
      return err.code === 'metadata_privacy_upgrade_required'
        && err.status === 400;
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

});
