import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createSession, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { afterEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import {
  codexAuthPath,
  spawnConnectedCodexSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
} from '../../src/testkit/connectedServicesCodexDaemon';
import {
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
  readQualifiedConnectedServiceCredential,
} from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

/** The stand-in also answers usage reads. */
const renewals = (server: Awaited<ReturnType<typeof startFakeTokenServer>>) =>
  server.requests().filter((request) => request.path === '/oauth/token');

function parseCodexAuthJson(raw: string): Record<string, unknown> {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('expected Codex auth.json object');
  }
  return parsed as Record<string, unknown>;
}

describe('core e2e: connected services OAuth refresh recovery contracts', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let fakeTokenServer: Awaited<ReturnType<typeof startFakeTokenServer>> | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop();
    await fakeTokenServer?.stop().catch(() => {});
    daemon = null;
    server = null;
    fakeTokenServer = null;
  });

  it('refreshes an expired OAuth credential centrally before materializing provider auth', async () => {
    fakeTokenServer = await startFakeTokenServer({
      respond: () => {
        return {
          status: 200,
          body: {
            access_token: 'fresh-access',
            refresh_token: 'rotated-refresh',
            id_token: 'fresh-id',
            expires_in: 3600,
          },
        };
      },
    });
    const fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('connected-services-v2-codex-preflight-refresh'),
      testName: 'connected-services-v2-codex-preflight-refresh',
      tokenUrl: fakeTokenServer.tokenUrl,
      accessToken: 'expired-access',
      refreshToken: 'expired-refresh',
      idToken: 'expired-id',
      expiresAt: Date.now() - 60_000,
    });
    server = fixture.server;
    daemon = fixture.daemon;

    const spawnRes = await spawnConnectedCodexSession(fixture, 'connected-services-preflight-refresh-1');
    expect(spawnRes.status).toBe(200);
    expect(spawnRes.data?.success).toBe(true);
    const refreshRequests = renewals(fakeTokenServer);
    expect(refreshRequests[0]).toMatchObject({
      path: '/oauth/token',
      method: 'POST',
    });
    expect(refreshRequests[0]?.body).toContain('refresh_token=expired-refresh');

    const authPath = codexAuthPath(fixture);
    await waitFor(async () => {
      const parsed = parseCodexAuthJson(await readFile(authPath, 'utf8'));
      return parsed.access_token === 'fresh-access';
    }, { timeoutMs: 20_000 });

    const materialized = parseCodexAuthJson(await readFile(authPath, 'utf8'));
    expect(materialized).toMatchObject({
      access_token: 'fresh-access',
      // Happier renews; the Agent's home holds no refresh token.
      refresh_token: '',
      id_token: 'fresh-id',
      account_id: 'acct-1',
    });
    expect(JSON.stringify(materialized)).not.toContain('expired-access');

    await daemonControlPostJson({
      port: fixture.daemonPort,
      path: '/stop-session',
      body: { sessionId: spawnRes.data.sessionId },
      controlToken: fixture.controlToken,
      timeoutMs: 30_000,
    }).catch(() => {});
  }, 240_000);

  it('keeps a helper in Work when OAuth refresh requires reconnect', async () => {
    fakeTokenServer = await startFakeTokenServer({
      respond: () => ({
        status: 400,
        body: {
          error: 'invalid_grant',
          error_description: 'refresh token expired',
        },
      }),
    });
    const fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('connected-services-v2-codex-invalid-refresh'),
      testName: 'connected-services-v2-codex-invalid-refresh',
      authMode: 'dataKey',
      tokenUrl: fakeTokenServer.tokenUrl,
      accessToken: 'expired-access',
      refreshToken: 'invalid-refresh',
      idToken: 'expired-id',
      expiresAt: Date.now() - 60_000,
    });
    server = fixture.server;
    daemon = fixture.daemon;

    const { serverBaseUrl, auth: { token } } = fixture;
    const { sessionId: lead } = await createSession(serverBaseUrl, token);
    const spawnRes = await spawnConnectedCodexSession(fixture, 'connected-services-invalid-refresh-1', { managerSessionId: lead });
    expect(spawnRes.status).toBe(500);
    expect(spawnRes.data?.success).toBe(false);
    expect(spawnRes.data?.error).toContain('connected_service_credential_reconnect_required');
    expect(renewals(fakeTokenServer)).toHaveLength(1);
    const { pluginId, localId } = resolveQualifiedConnectedAccountServiceForLegacyServiceId('openai-codex');
    const helper = (await fetchSessionsV2(serverBaseUrl, token)).sessions.find(row => row.manager?.sessionId === lead);
    expect(helper && {
      archivedAt: helper.archivedAt,
      latestTurnStatus: helper.latestTurnStatus,
      lastRuntimeIssue: helper.lastRuntimeIssue,
    }).toMatchObject({
      archivedAt: null,
      latestTurnStatus: 'failed',
      lastRuntimeIssue: expect.objectContaining({
        code: 'connected_service_credential_reconnect_required',
        failureCause: expect.objectContaining({ phase: 'client_start', failureReason: 'authentication_required' }),
        usageLimit: expect.objectContaining({ limitCategory: 'auth_invalid',
          connectedService: { serviceId: `${pluginId}/${localId}`, groupId: null, profileId: 'work' } }),
      }),
    });

    const stored = await readQualifiedConnectedServiceCredential({ fixture, serviceId: 'openai-codex', profileId: 'work' });
    expect(stored.health).toMatchObject({
      status: 'needs_reauth',
      reconnectRequired: true,
      lastRefreshFailureKind: 'invalid_grant',
      providerHttpStatus: 400,
    });
  }, 240_000);

  // Codex asks Happier for a new sign-in inside the turn; the person sees one finished message.
  it('renews a refused sign-in once and finishes the message', async () => {
    fakeTokenServer = await startFakeTokenServer({
      respond: () => ({
        status: 200,
        body: {
          access_token: 'runtime-fresh-access',
          refresh_token: 'runtime-rotated-refresh',
          id_token: 'runtime-fresh-id',
          expires_in: 3600,
        },
      }),
    });
    const fixture = await startConnectedServicesCodexDaemon({
      testDir: run.testDir('connected-services-v2-codex-runtime-auth-refresh'),
      testName: 'connected-services-v2-codex-runtime-auth-refresh',
      tokenUrl: fakeTokenServer.tokenUrl,
      accessToken: 'runtime-stale-access',
      refreshToken: 'runtime-refresh',
      idToken: 'runtime-stale-id',
      expiresAt: Date.now() + 3_600_000,
    });
    server = fixture.server;
    daemon = fixture.daemon;

    const spawnRes = await spawnConnectedCodexSession(fixture, 'connected-services-runtime-auth-refresh-1', {
      refusedAccessTokens: ['runtime-stale-access'],
    });
    expect(spawnRes.status).toBe(200);
    expect(spawnRes.data?.success).toBe(true);
    expect(renewals(fakeTokenServer)).toHaveLength(0);

    const sessionId = spawnRes.data.sessionId!;
    await waitForSessionActive({ baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId, timeoutMs: 60_000 });
    await sendUserMessage({ fixture, sessionId, text: 'Finish this once.' });
    await waitFor(async () => (await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId)).latestTurnStatus === 'completed', {
      timeoutMs: 120_000,
      intervalMs: 1_000,
      context: 'the message is finished with the renewed sign-in',
    });
    const refreshRequests = renewals(fakeTokenServer);
    expect(refreshRequests).toHaveLength(1);
    expect(refreshRequests[0]?.body).toContain('refresh_token=runtime-refresh');

    const authPath = codexAuthPath(fixture);
    await waitFor(async () => {
      const parsed = parseCodexAuthJson(await readFile(authPath, 'utf8'));
      return parsed.access_token === 'runtime-fresh-access';
    }, { timeoutMs: 30_000 });

    const materialized = parseCodexAuthJson(await readFile(authPath, 'utf8'));
    expect(materialized).toMatchObject({
      access_token: 'runtime-fresh-access',
      // Happier renews; the Agent's home holds no refresh token.
      refresh_token: '',
      id_token: 'runtime-fresh-id',
    });
    expect(JSON.stringify(materialized)).not.toContain('runtime-stale-access');
  }, 240_000);
});
