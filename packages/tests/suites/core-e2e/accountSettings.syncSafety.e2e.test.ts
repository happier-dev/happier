import { ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

import {
  AccountSettingsV2GetResponseSchema,
  AccountSettingsV2UpdateResponseSchema,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountSettingsStoredContentEnvelope,
} from '@happier-dev/protocol';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AnalyticsIngestBatchV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import {
  readEncryptedAccountSettingsV2,
  readEncryptedAccountSettingsV2OrEmpty,
  upsertEncryptedAccountSettingsV2,
} from '../../src/testkit/accountSettings';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });
const accountSettingsSecret = new Uint8Array(32).fill(17);

type JsonRecord = Record<string, unknown>;

function sealSettings(payload: JsonRecord, fill: number): AccountSettingsStoredContentEnvelope {
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret: accountSettingsSecret },
      payload,
      randomBytes: (length) => new Uint8Array(length).fill(fill),
    }),
  };
}

function openSettings(content: AccountSettingsStoredContentEnvelope | null): JsonRecord {
  if (!content || content.t !== 'encrypted') {
    throw new Error('Expected encrypted account settings content');
  }
  const opened = openAccountScopedBlobCiphertext({
    kind: 'account_settings',
    material: { type: 'legacy', secret: accountSettingsSecret },
    ciphertext: content.c,
  });
  if (!opened?.value || typeof opened.value !== 'object' || Array.isArray(opened.value)) {
    throw new Error('Expected readable encrypted account settings object');
  }
  return opened.value as JsonRecord;
}

async function fetchSettings(baseUrl: string, token: string) {
  const response = await fetchJson<unknown>(`${baseUrl}/v2/account/settings`, {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 20_000,
  });
  expect(response.status).toBe(200);
  return AccountSettingsV2GetResponseSchema.parse(response.data);
}

async function postSettings(params: Readonly<{
  baseUrl: string;
  token: string;
  expectedVersion: number;
  content: AccountSettingsStoredContentEnvelope;
}>) {
  const response = await fetchJson<unknown>(`${params.baseUrl}/v2/account/settings`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
    },
    body: JSON.stringify({
      expectedVersion: params.expectedVersion,
      content: params.content,
    }),
    timeoutMs: 20_000,
  });
  expect(response.status).toBe(200);
  return AccountSettingsV2UpdateResponseSchema.parse(response.data);
}

describe('core e2e: account settings sync safety', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop().catch(() => {});
    server = null;
  }, 60_000);

  it('stops first-tab analytics HTTP delivery after a second signed tab saves an opt-out on Home', async ({ onTestFinished }) => {
    const requests: { method: string | undefined; url: string | undefined; body: string }[] = [];
    const receiver = createServer(async (request, response) => {
      request.setEncoding('utf8');
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push({ method: request.method, url: request.url, body });
      response.writeHead(204).end();
    });
    receiver.listen(0, '127.0.0.1');
    await once(receiver, 'listening');
    onTestFinished(async () => {
      receiver.closeAllConnections();
      await new Promise<void>((resolve, reject) => receiver.close(error => error ? reject(error) : resolve()));
    });
    const address = receiver.address();
    if (!address || typeof address === 'string') throw new Error('Missing analytics receiver address');
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_ANALYTICS_URL', `http://127.0.0.1:${address.port}/events`);
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_ANALYTICS_KEY', 'pub_test');
    vi.stubEnv('EXPO_PUBLIC_POSTHOG_KEY', '');
    onTestFinished(() => { vi.unstubAllEnvs(); });

    function receivedScreens() {
      return requests.splice(0).flatMap(({ method, url, body }) => {
        expect(method).toBe('POST');
        expect(url).toBe('/events');
        return AnalyticsIngestBatchV1Schema.parse(JSON.parse(body)).events
          .filter(event => event.name === '$screen')
          .map(event => event.properties?.$screen_name);
      });
    }

    const home = await startServerLight({
      testDir: run.testDir('account-settings-analytics-second-tab'),
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
      },
    });
    server = home;
    const firstTab = await createTestAuth(home.baseUrl, { allowPlain: true });
    const secondTab = await createTestAccountRecoveryAuth(home.baseUrl, firstTab, 'ed25519', undefined, { requireExistingAccount: true });
    expect(secondTab.token).not.toBe(firstTab.token);
    const settings = { schemaVersion: 2, analyticsOptOut: false };
    const initial = await fetchSettings(home.baseUrl, firstTab.token);
    const seeded = await postSettings({
      baseUrl: home.baseUrl,
      token: firstTab.token,
      expectedVersion: initial.version,
      content: { t: 'plain', v: settings },
    });
    if (!seeded.success) throw new Error(`Could not seed first-tab settings (${seeded.error})`);

    const { allowRealActionServerSocketBoundary, connectUiActionClient, projectSetupStorage } = await import('@happier-tests/ui-action-client');
    const { apiSocket } = await import('../../../../apps/ui/sources/sync/api/session/apiSocket');
    const { hasPushedSelfContainedAccountSettingsCursor } = await import('../../../../apps/ui/sources/sync/engine/socket/kvUpdateDispatcher');
    const { tracking: loadedTracking } = await import('../../../../apps/ui/sources/track');
    if (!loadedTracking) throw new Error('The first tab did not initialize analytics');
    const tracking = loadedTracking;
    const socketBoundary = allowRealActionServerSocketBoundary(home.baseUrl);
    onTestFinished(() => socketBoundary.dispose());
    const credentials = { token: firstTab.token };
    const ui = await connectUiActionClient({ serverUrl: home.baseUrl, credentials, withAccountLifecycle: false });
    onTestFinished(() => ui.close());
    await vi.waitFor(() => {
      expect(apiSocket.getSocketId()).not.toBe('');
      expect(tracking.isConsentAllowed()).toBe(true);
    });
    tracking.screen('before opt-out');
    await tracking.flush();
    expect(receivedScreens()).toContain('before opt-out');
    tracking.screen('queued before opt-out');

    const pushes = new Map<number, number>();
    const offUpdate = apiSocket.onMessage('update', (message: unknown) => {
      const update = UpdateContainerSchema.safeParse(message);
      if (!update.success || update.data.body.t !== 'update-account' || !update.data.body.settingsV2) return;
      const pushed = AccountSettingsV2GetResponseSchema.safeParse(update.data.body.settingsV2);
      if (pushed.success) pushes.set(pushed.data.version, update.data.seq);
    });
    onTestFinished(offUpdate);

    async function setFromSecondTab(analyticsOptOut: boolean, version: number) {
      const written = await postSettings({
        baseUrl: home.baseUrl,
        token: secondTab.token,
        expectedVersion: version,
        content: { t: 'plain', v: { ...settings, analyticsOptOut } },
      });
      if (!written.success) throw new Error(`Could not save second-tab settings (${written.error})`);
      await vi.waitFor(() => {
        expect(hasPushedSelfContainedAccountSettingsCursor(credentials, pushes.get(written.version) ?? 0, written.version)).toBe(true);
        expect(projectSetupStorage.getState().settings.analyticsOptOut).toBe(analyticsOptOut);
        expect(tracking.isConsentAllowed()).toBe(!analyticsOptOut);
      }, { timeout: 15_000 });
      return written.version;
    }

    const optedOutVersion = await setFromSecondTab(true, seeded.version);
    tracking.screen('after opt-out');
    await tracking.flush();
    expect(requests).toEqual([]);

    await setFromSecondTab(false, optedOutVersion);
    tracking.screen('after opt-in');
    await tracking.flush();
    expect(receivedScreens()).toEqual(['after opt-in']);
  }, 240_000);

  it('converges sparse pending writes through v2 CAS without dropping unrelated raw fields', async () => {
    const testDir = run.testDir(`account-settings-sync-safety-${randomUUID()}`);
    server = await startServerLight({ testDir });
    const auth = await createTestAuth(server.baseUrl);

    const initial = await fetchSettings(server.baseUrl, auth.token);
    const seedRaw = {
      schemaVersion: 2,
      usageLimitRecoverySettingsV1: 'malformed-but-preserved',
      unknownFutureKey: { preserved: true },
      scmIncludeCoAuthoredBy: false,
    };
    const seedWrite = await postSettings({
      baseUrl: server.baseUrl,
      token: auth.token,
      expectedVersion: initial.version,
      content: sealSettings(seedRaw, 1),
    });
    expect(seedWrite).toMatchObject({ success: true, version: initial.version + 1 });

    const firstWriterBaseline = await fetchSettings(server.baseUrl, auth.token);
    const firstWriterRaw = openSettings(firstWriterBaseline.content);
    expect(firstWriterRaw.usageLimitRecoverySettingsV1).toBe('malformed-but-preserved');

    const secondWriterRaw = {
      ...firstWriterRaw,
      otherClientSparseField: 'from-second-writer',
    };
    const secondWrite = await postSettings({
      baseUrl: server.baseUrl,
      token: auth.token,
      expectedVersion: firstWriterBaseline.version,
      content: sealSettings(secondWriterRaw, 2),
    });
    expect(secondWrite).toMatchObject({ success: true, version: firstWriterBaseline.version + 1 });

    const staleFirstWriterRaw = {
      ...firstWriterRaw,
      scmIncludeCoAuthoredBy: true,
    };
    const staleWrite = await postSettings({
      baseUrl: server.baseUrl,
      token: auth.token,
      expectedVersion: firstWriterBaseline.version,
      content: sealSettings(staleFirstWriterRaw, 3),
    });
    expect(staleWrite.success).toBe(false);
    if (staleWrite.success || staleWrite.error !== 'version-mismatch') {
      throw new Error('Expected version mismatch');
    }
    expect(staleWrite.error).toBe('version-mismatch');
    expect(staleWrite.currentVersion).toBe(firstWriterBaseline.version + 1);

    const retryBaseRaw = openSettings(staleWrite.currentContent);
    const retryWrite = await postSettings({
      baseUrl: server.baseUrl,
      token: auth.token,
      expectedVersion: staleWrite.currentVersion,
      content: sealSettings({
        ...retryBaseRaw,
        scmIncludeCoAuthoredBy: true,
      }, 4),
    });
    expect(retryWrite).toMatchObject({ success: true, version: staleWrite.currentVersion + 1 });

    const final = await fetchSettings(server.baseUrl, auth.token);
    expect(final.version).toBe(staleWrite.currentVersion + 1);
    expect(openSettings(final.content)).toEqual({
      schemaVersion: 2,
      usageLimitRecoverySettingsV1: 'malformed-but-preserved',
      unknownFutureKey: { preserved: true },
      scmIncludeCoAuthoredBy: true,
      otherClientSparseField: 'from-second-writer',
    });
  }, 240_000);

  it('round-trips encrypted settings through the canonical material-aware testkit reader and writer', async () => {
    const testDir = run.testDir(`account-settings-encrypted-testkit-${randomUUID()}`);
    server = await startServerLight({ testDir });
    const auth = await createTestAuth(server.baseUrl);
    const material = {
      type: 'legacy' as const,
      secret: auth.accountSigningSeed,
      contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
    };

    const initial = await fetchSettings(server.baseUrl, auth.token);
    const empty = await readEncryptedAccountSettingsV2OrEmpty({
      baseUrl: server.baseUrl,
      token: auth.token,
      material,
    });
    expect(empty.settingsVersion).toBe(initial.version);
    expect(empty.settings.schemaVersion).toBe(ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION);
    expect(empty.rawSettings).toEqual({});

    await upsertEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      material,
      settings: {
        schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
        scmIncludeCoAuthoredBy: true,
        unknownFutureKey: { preserved: true },
      },
    });

    const storedAfterSeed = await fetchSettings(server.baseUrl, auth.token);
    expect(storedAfterSeed.content?.t).toBe('encrypted');

    const seeded = await readEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      material,
    });
    expect(seeded.settings.scmIncludeCoAuthoredBy).toBe(true);

    const nextVersion = await upsertEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      material,
      expectedVersion: seeded.settingsVersion,
      settings: {
        ...seeded.rawSettings,
        scmIncludeCoAuthoredBy: false,
      },
    });
    expect(nextVersion).toBe(seeded.settingsVersion + 1);

    const updated = await readEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      material,
    });
    expect(updated.settings.scmIncludeCoAuthoredBy).toBe(false);
    expect(updated.rawSettings.unknownFutureKey).toEqual({ preserved: true });
    await expect(readEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      secret: new Uint8Array(32).fill(99),
    })).rejects.toThrow(/decrypt encrypted account settings/i);
  }, 240_000);
});
