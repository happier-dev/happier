import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import {
  ConnectedServiceBindingsV2Schema,
  readBuiltInLegacyConnectedAccountServiceKeyIngress,
  type ConnectedServiceId,
} from '@happier-dev/protocol';
import { SessionConnectedServiceAuthSwitchReceiptSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';

import {
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type FakeTokenServerRequest,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import { createInactiveConnectedServiceSession } from '../../src/testkit/connectedServiceInactiveSession';
import { createConnectedServiceProfile } from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';

const run = createRunDirs({ runLabel: 'core', logsDir: process.env.HAPPIER_E2E_LOGS_DIR });

async function createStoppedOpenCodeSession(params: Readonly<{
  fixture: StartedConnectedServicesCodexDaemonFixture;
  serviceId: ConnectedServiceId;
  profileId: string;
}>) {
  const metadata = {
    name: 'Stopped OpenCode connected-service auth switch e2e',
    path: params.fixture.workspaceDir,
    flavor: 'opencode',
    opencodeSessionId: `opencode-stopped-${randomUUID()}`,
    connectedServices: {
      v: 1,
      bindingsByServiceId: {
        [params.serviceId]: {
          source: 'connected',
          selection: 'profile',
          profileId: params.profileId,
        },
      },
    },
  };

  return createInactiveConnectedServiceSession(params.fixture, metadata);
}

describe('core e2e: stopped OpenCode connected-service auth switch', () => {
  let fixture: StartedConnectedServicesCodexDaemonFixture | null = null;
  let tokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | null = null;

  afterEach(async () => {
    await fixture?.daemon.stop().catch(() => {});
    await fixture?.server.stop().catch(() => {});
    await tokenServer?.stop().catch(() => {});
    fixture = null;
    tokenServer = null;
  }, 60_000);

  it('updates a stopped OpenCode session on a reachable daemon without routing through provider state sharing', async () => {
    const serviceId = 'openai-codex' satisfies ConnectedServiceId;
    tokenServer = await startFakeTokenServer({
      respond: (_request: FakeTokenServerRequest) => ({
        status: 200,
        body: {
          access_token: 'opencode-inactive-access',
          refresh_token: 'opencode-inactive-refresh',
          id_token: 'opencode-inactive-id',
          expires_in: 3600,
          token_type: 'Bearer',
        },
      }),
    });

    fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('connected-services-opencode-inactive-auth-switch'),
      testName: 'connected-services-opencode-inactive-auth-switch',
      tokenUrl: tokenServer.tokenUrl,
      accessToken: 'opencode-inactive-initial',
      refreshToken: 'opencode-inactive-refresh-initial',
      idToken: 'opencode-inactive-id-initial',
      expiresAt: Date.now() + 60 * 60_000,
    });

    await createConnectedServiceProfile({
      fixture,
      serviceId,
      profileId: 'backup',
      providerEmail: 'backup@example.test',
    });
    const { sessionId, credentials } = await createStoppedOpenCodeSession({
      fixture,
      serviceId,
      profileId: 'work',
    });

    const ping = await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/ping',
      controlToken: fixture.controlToken,
      body: {},
      timeoutMs: 20_000,
    });
    expect(ping.status).toBe(200);

    const switchResult = await daemonControlPostJson<{
      ok?: boolean;
      result?: unknown;
    }>({
      port: fixture.daemonPort,
      path: '/connected-service-auth/session/switch',
      controlToken: fixture.controlToken,
      body: {
        sessionId,
        agentId: 'opencode',
        expectedGroupGenerationByServiceId: {},
        bindings: {
          v: 1,
          bindingsByServiceId: {
            [serviceId]: {
              source: 'connected',
              selection: 'profile',
              profileId: 'backup',
            },
          },
        },
      },
      timeoutMs: 90_000,
    });

    expect(switchResult.status, 'inactive Session auth switch HTTP response').toBe(200);
    expect(switchResult.data.ok).toBe(true);
    const receipt = SessionConnectedServiceAuthSwitchReceiptSchema.parse(switchResult.data.result);
    expect(receipt.ok ? receipt.action : receipt.errorCode).toBe('metadata_updated');

    const metadata = await fetchSessionMetadataV2({
      baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId, credentials,
    });
    const selectedService = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
    if (!selectedService) throw new Error('Missing built-in connected-service binding key');
    const bindings = ConnectedServiceBindingsV2Schema.parse(metadata.connectedServices);
    expect(bindings.bindingsByServiceId[selectedService]).toMatchObject({
      source: 'connected',
      selection: 'profile',
      profileId: 'backup',
    });
  }, 360_000);
});
