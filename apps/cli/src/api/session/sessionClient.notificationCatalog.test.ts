import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
  NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
  NotificationChannelRecordV1Schema,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import * as persistence from '@/persistence';
import {
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import {
  bindApiSessionSocketPairMock,
  createApiSessionSocketStub,
  createSessionRuntimeActivityHomeStub,
  createSessionTranscriptHomeStub,
  resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
// Only the network transports are replaced; the Session client, its change sync and the catalog owners stay real.
vi.mock('socket.io-client', () => ({ io: mockIo }));

describe('Session client Account catalog convergence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it.each(['catalog', 'settings'] as const)('converges %s from Account changes', async (scenario) => {
    const reconnect = scenario === 'settings';
    const testHome = await mkdtemp(
      join(tmpdir(), 'happier-notification-catalog-change-'),
    );
    vi.stubEnv('HAPPIER_HOME_DIR', testHome);
    vi.stubEnv('HAPPIER_SERVER_URL', 'http://127.0.0.1:3000');
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { ApiSessionClient } = await import('@/api/session/sessionClient');
    const sessionId = 'catalog-change';
    const machineId = 'catalog-change-machine';
    const transcriptHome = createSessionTranscriptHomeStub();
    const activityHome = createSessionRuntimeActivityHomeStub({ machineId });
    const createSessionSocket = (id: string) => createApiSessionSocketStub({
      id,
      emitWithAck: (event, payload) => transcriptHome.answer(event, payload)
        ?? activityHome.answer(event, payload)
        ?? resolveApiSessionSocketDefaultAck(event, payload),
    });
    const sessionSocket = createSessionSocket('initial-session-connection');
    const replacementSocket = createSessionSocket('replacement-session-connection');
    const userSocket = createApiSessionSocketStub();
    bindApiSessionSocketPairMock(mockIo, {
      sessionSocket,
      userSocket,
      fallbackSocket: replacementSocket,
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname !== '/v1/features') return new Response(null, { status: 404 });
      return Response.json({
        features: {},
        capabilities: {
          session: {
            pendingInput: { protocolVersion: 1 },
            runtimeActivity: { protocolVersion: 2 },
            publisherAuthority: { protocolVersion: 1 },
          },
        },
      });
    }));
    const credentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: 'catalog-change-account' })).toString('base64url')}.signature`,
      encryption: null,
    };
    // A turn earlier in this runner hydrated the channel catalog before the person added a webhook.
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({}),
      rawSettings: {},
      settingsVersion: 7,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      notificationChannelCatalog: {
        status: 'ready',
        revision: 1,
        diagnostics: [],
        channels: [],
      },
    });
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(
      credentials,
    );
    const webhook = NotificationChannelRecordV1Schema.parse({
      v: 1,
      id: 'added-webhook',
      kind: 'webhook',
      enabled: true,
      topics: { ready: true },
      url: 'https://hooks.example.test/ready',
      signingSecretRef: null,
    });
    let changesAvailable = !reconnect;
    vi.spyOn(axios, 'get').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/auth/ping')
        return { status: 200, data: {} };
      if (url.pathname === `/v1/access-keys/${sessionId}/${machineId}`)
        return { status: 200, data: { accessKey: 'fixture-access-key' } };
      if (url.pathname === '/v1/account/profile')
        return { status: 200, data: { id: 'catalog-change-account' } };
      if (url.pathname.includes('changes')) {
        if (!changesAvailable) return { status: 200, data: { nextCursor: 0, changes: [] } };
        return {
          status: 200,
          data: {
            nextCursor: 9,
            changes: [
              {
                cursor: reconnect ? 7 : 9,
                kind: 'account',
                entityId: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                changedAt: 2,
              },
              ...(reconnect ? [
                { cursor: 8, kind: 'account', entityId: 'self', changedAt: 2, hint: { settingsVersion: 8 } },
                { cursor: 9, kind: 'session', entityId: sessionId, changedAt: 2,
                  hint: { pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 } },
              ] : []),
            ],
          },
        };
      }
      if (url.pathname === '/v1/account/encryption/currentness')
        return {
          status: 200,
          data: {
            mode: 'plain',
            version: 1,
            settingsVersion: reconnect ? 8 : 7,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
          },
        };
      if (url.pathname === '/v1/account/entity-rows/notification-channels')
        return {
          status: 200,
          data: {
            status: 'present',
            revision: 2,
            content: { t: 'plain', v: { v: 1, channels: [webhook] } },
          },
        };
      if (url.pathname === '/v2/account/settings')
        return {
          status: 200,
          data: { version: reconnect ? 8 : 7, content: { t: 'plain',
            v: reconnect ? { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } : {} } },
        };
      if (url.pathname === '/v1/account/saved-secrets/resources/materials')
        return { status: 200, data: { resources: [] } };
      const empty = emptyAccountSettingsHistoryCaptureResponse(url.pathname);
      if (empty) return empty;
      return { status: 404, data: {} };
    });
    const followInvalidated = vi.fn();
    const client = createTestApiSessionClient(
      ApiSessionClient,
      credentials.token,
      createPlainSessionFixture({ id: sessionId, metadata: createTestMetadata({ machineId }) }),
      {
        initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
          sessionId,
          agentRuntimeApplicability: 'supported',
        })],
        onSessionFollowInvalidated: followInvalidated,
      },
    );
    try {
      const timingAtPending: Array<string | undefined> = [];
      client.on('metadata-updated', () => {
        const pending = client.getPendingQueueState();
        if (pending.known && pending.pendingCount > 0) {
          timingAtPending.push(getActiveAccountSettingsSnapshot()?.settings.sessionPendingQueueDeliveryTiming);
        }
      });
      if (reconnect) {
        await vi.waitFor(() => expect(followInvalidated).toHaveBeenCalled());
        sessionSocket.connected = false;
        sessionSocket.trigger('disconnect', 'transport close');
        changesAvailable = true;
        await vi.waitFor(() => expect(client.getPendingQueueState()).toMatchObject({ known: true, pendingCount: 1 }));
        expect(timingAtPending[0]).toBe('after_runtime_idle');
        return;
      }

      // The live Account change hint, as the shared update connection delivers it.
      await (
        client as unknown as {
          recoveryRuntime: {
            syncChangesOnConnect(opts: { reason: 'live' }): Promise<void>;
          };
        }
      ).recoveryRuntime.syncChangesOnConnect({ reason: 'live' });

      await vi.waitFor(() =>
        expect(
          getActiveAccountSettingsSnapshot()?.notificationChannelCatalog,
        ).toMatchObject({
          status: 'ready',
          channels: [
            expect.objectContaining({ id: 'added-webhook', kind: 'webhook' }),
          ],
        }),
      );
    } finally {
      await client.close();
      await rm(testHome, { recursive: true, force: true });
    }
  });
});
