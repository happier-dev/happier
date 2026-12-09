import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const {
  markAccountSettingsHeadUnverified,
  resetAccountSettingsRawSnapshotsForTests,
  retainAccountSettingsRawSnapshot,
} = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
const {
  prepareConnectedMetadataCleanupInContext,
  readConnectedMetadataCatalogInContext,
} = await import('./apiConnectedMetadataCatalog');

beforeEach(async () => {
  resetAccountSettingsRawSnapshotsForTests();
  await home.reset();
  installHomeGovernanceBoundaries(home);
  setRuntimeFetch(home.request);
});

afterEach(async () => {
  resetAccountSettingsRawSnapshotsForTests();
  await home.reset();
  resetRuntimeFetch();
});

describe('W46-B apiConnectedMetadataCatalog /v2/account/settings 2->1 RTT contract', () => {
  it('reuses the retained verified Account Settings snapshot with 0 extra GET /v2/account/settings during absent-row init', async () => {
    const accountId = 'w46b-retained-settings-acct';
    const serverUrl = 'https://w46b-retained-settings.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
      name: 'W46B Retained Settings',
      serverUrl,
      accountId,
      credentials,
      accountEncryptionMode: 'plain',
      currentAccount: true,
    });

    retainAccountSettingsRawSnapshot({ serverId, accountId }, 7, {});

    let settingsGets = 0;
    const postedSourceVersions: number[] = [];
    setRuntimeFetch(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
      }
      if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
        settingsGets++;
        return Response.json({ version: 7, content: { t: 'plain', v: {} } });
      }
      if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
        if (init?.method !== 'POST') return Response.json({ status: 'absent' });
        const body = JSON.parse(String(init.body)) as { sourceSettingsVersion?: number };
        if (typeof body.sourceSettingsVersion === 'number') postedSourceVersions.push(body.sourceSettingsVersion);
        return Response.json({ status: 'updated', revision: 1, cursor: 1 });
      }
      return home.request(url, init);
    });

    const context = await captureLazyActionAccountContext(serverId);
    try {
      const catalog = await readConnectedMetadataCatalogInContext(context);
      expect(catalog).toMatchObject({
        presentation: { status: 'ready', revision: 1 },
        acknowledgements: { status: 'ready', revision: 1 },
      });
      // Cost contract: 2 -> 1 total /v2/account/settings (0 duplicate GETs here!)
      expect(settingsGets).toBe(0);
      expect(postedSourceVersions).toEqual([7, 7]);
    } finally {
      context.dispose();
    }
  });

  it('refetches GET /v2/account/settings when the retained snapshot is stale (server settingsVersion advanced)', async () => {
    const accountId = 'w46b-stale-settings-acct';
    const serverUrl = 'https://w46b-stale-settings.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
      name: 'W46B Stale Settings',
      serverUrl,
      accountId,
      credentials,
      accountEncryptionMode: 'plain',
      currentAccount: true,
    });

    retainAccountSettingsRawSnapshot({ serverId, accountId }, 7, {});
    markAccountSettingsHeadUnverified();

    let settingsGets = 0;
    const postedSourceVersions: number[] = [];
    setRuntimeFetch(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 9 }));
      }
      if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
        settingsGets++;
        return Response.json({ version: 9, content: { t: 'plain', v: {} } });
      }
      if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
        if (init?.method !== 'POST') return Response.json({ status: 'absent' });
        const body = JSON.parse(String(init.body)) as { sourceSettingsVersion?: number };
        if (typeof body.sourceSettingsVersion === 'number') postedSourceVersions.push(body.sourceSettingsVersion);
        return Response.json({ status: 'updated', revision: 1, cursor: 1 });
      }
      return home.request(url, init);
    });

    const context = await captureLazyActionAccountContext(serverId);
    try {
      const catalog = await readConnectedMetadataCatalogInContext(context);
      expect(catalog).toMatchObject({
        presentation: { status: 'ready', revision: 1 },
        acknowledgements: { status: 'ready', revision: 1 },
      });
      expect(settingsGets).toBe(1);
      expect(postedSourceVersions).toEqual([9, 9]);
    } finally {
      context.dispose();
    }
  });

  it('preserves fresh GET /v2/account/settings semantics for fresh=true cleanup preparation', async () => {
    const accountId = 'w46b-fresh-cleanup-acct';
    const serverUrl = 'https://w46b-fresh-cleanup.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
      name: 'W46B Fresh Cleanup',
      serverUrl,
      accountId,
      credentials,
      accountEncryptionMode: 'plain',
      currentAccount: true,
    });

    retainAccountSettingsRawSnapshot({ serverId, accountId }, 7, {});

    let settingsGets = 0;
    setRuntimeFetch(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
      }
      if (path === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
        settingsGets++;
        return Response.json({ version: 7, content: { t: 'plain', v: {} } });
      }
      if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
        if (init?.method !== 'POST') return Response.json({ status: 'absent' });
        return Response.json({ status: 'updated', revision: 1, cursor: 1 });
      }
      return home.request(url, init);
    });

    const context = await captureLazyActionAccountContext(serverId);
    try {
      const prepared = await prepareConnectedMetadataCleanupInContext(context, {
        kind: 'account',
        account: { service: { pluginId: 'custom.test', localId: 'svc' }, accountId: 'acct-1' },
      });
      expect(prepared.source?.version).toBe(7);
      // fresh=true transfer read + context.readRawSettingsSnapshot() both read fresh baseline
      expect(settingsGets).toBeGreaterThanOrEqual(2);
    } finally {
      context.dispose();
    }
  });
});
