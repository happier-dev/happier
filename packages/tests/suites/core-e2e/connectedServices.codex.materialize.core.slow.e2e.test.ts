import { afterAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import {
  codexAuthPath,
  spawnConnectedCodexSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
  type StartedConnectedServicesCodexDaemonFixture,
} from '../../src/testkit/connectedServicesCodexDaemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: connected Codex sign-in materialization', () => {
  let fixture: StartedConnectedServicesCodexDaemonFixture | undefined;
  let vendor: Awaited<ReturnType<typeof startFakeTokenServer>> | undefined;

  afterAll(async () => {
    await fixture?.daemon.stop().catch(() => {});
    await fixture?.server.stop();
    await vendor?.stop();
  });

  it('materializes a saved Codex sign-in on daemon spawn', async () => {
    vendor = await startFakeTokenServer({ respond: () => ({ status: 500, body: {} }) });
    fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('connected-services-codex-materialize'),
      testName: 'connected-services-codex-materialize',
      tokenUrl: vendor.tokenUrl,
      accessToken: 'e2e-access',
      refreshToken: 'e2e-refresh',
      idToken: 'e2e-id',
      expiresAt: Date.now() + 60 * 60_000,
    });

    const spawn = await spawnConnectedCodexSession(fixture, 'connected-services-e2e-1');
    expect(spawn.status).toBe(200);
    expect(spawn.data?.success).toBe(true);
    expect(typeof spawn.data?.sessionId).toBe('string');

    const running = fixture;
    await waitFor(async () => {
      const auth = JSON.parse(await readFile(codexAuthPath(running), 'utf8')) as Record<string, unknown>;
      return typeof auth.access_token === 'string' && auth.access_token.length > 0;
    }, { timeoutMs: 20_000 });
    const materialized = JSON.parse(await readFile(codexAuthPath(running), 'utf8')) as Record<string, unknown>;
    expect(materialized).toMatchObject({
      auth_mode: 'chatgptAuthTokens',
      OPENAI_API_KEY: null,
      access_token: 'e2e-access',
      refresh_token: '',
      id_token: 'e2e-id',
      account_id: 'acct-1',
    });
    expect(typeof materialized.last_refresh).toBe('string');
    expect(vendor.requests().filter(request => request.path === '/oauth/token')).toHaveLength(0);

    await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/stop-session',
      controlToken: fixture.controlToken,
      body: { sessionId: spawn.data?.sessionId },
      timeoutMs: 30_000,
    }).catch(() => {});
  }, 240_000);
});
