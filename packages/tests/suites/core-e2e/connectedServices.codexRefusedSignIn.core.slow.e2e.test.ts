import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { ConnectedAccountServiceKeyIngressSchema } from '@happier-dev/protocol';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { decryptStoredSessionPayload, encryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startFakeTokenServer } from '../../src/testkit/connectedServicesCodexDaemon';
import { createConnectedServiceProfile, createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup } from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionsV2, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

// Real Home, daemon, runner and pool. Only the Codex executable and the vendor's token service are stand-ins.
const run = createRunDirs({ runLabel: 'core' });
const serviceId = 'openai-codex' as const;
const groupId = 'refused-pool';
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => {}); }, 120_000);

/** The vendor withdrew the sign-in of "work": Codex is refused in its turn and the renewal fails too. */
async function startPool(what: string, input: Readonly<{ backupWorks: boolean; sessions: number; workStatus?: 403 }>) {
  const testDir = run.testDir(`codex-refused-sign-in-${what}`);
  const vendor = await startFakeTokenServer({ respond: ({ path, body }) => path === '/oauth/token'
    ? { status: 400, body: { error: 'invalid_grant' } }
    : path === '/responses'
      ? JSON.parse(body).accessToken === 'backup-access' && input.backupWorks
        ? { status: 200, body: {} }
        : input.workStatus === 403
          ? { status: 403, body: { error: { code: 'permission_denied' } } }
          : { status: 401, body: { error: { code: 'token_invalidated' } } }
    : path.endsWith('/wham/usage') ? { status: 200, body: { plan_type: 'plus', rate_limit: { allowed: true, limit_reached: false,
        primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_at: Math.floor(Date.now() / 1000) + 9_000 },
        secondary_window: { used_percent: 10, limit_window_seconds: 604_800, reset_at: Math.floor(Date.now() / 1000) + 300_000 } } } }
    : { status: 503, body: {} } });
  cleanups.push(vendor.stop);
  const vendorEnv = { HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: vendor.tokenUrl, NODE_OPTIONS: `${withWorkspaceSourceRuntime(process.env).NODE_OPTIONS} --import ${
    pathToFileURL(resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-codex-vendor-api.mjs')).href}` };
  const features = { HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1', HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1' };
  const journey = await startFinJourneyFixture({ testDir, serverEnv: features });
  cleanups.push(journey.stop);
  const account = await journey.createAccount('codex', { enrollPqRecovery: true });
  const credentials = decodeStoredCredentials(account.uiCredentials);
  if (credentials?.encryption?.type !== 'dataKey' || !credentials.encryption.contentRoot) throw new Error('Expected the enrolled Account content root');
  const { machineKey, contentRoot } = credentials.encryption;
  const baseUrl = journey.server.baseUrl;
  const token = account.auth.token;
  const { daemon, homeDir, workspaceDir } = await journey.enrollDaemon(account, { recoverMachineContentRoot: true, env: {
    ...features, ...vendorEnv, HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1', HAPPIER_CONNECTED_SERVICES_REFRESH_TICK_MS: '300000',
  } });
  // Its own small repository: without it the turn waits for Git in the one around the test folder.
  execFileSync('git', ['init', '--quiet', workspaceDir]);
  for (const profileId of ['work', 'backup']) {
    await createConnectedServiceProfile({ serviceId, profileId,
      fixture: { serverBaseUrl: baseUrl, auth: account.auth, accountSecret: account.auth.accountSigningSeed, machineKey, contentRoot },
      providerEmail: `${profileId}@example.test`, accessToken: `${profileId}-access`, refreshToken: `${profileId}-refresh`,
      idToken: null, expiresAt: Date.now() + 8 * 60 * 60_000 });
  }
  const pool = { serverBaseUrl: baseUrl, authToken: token, legacyServiceId: serviceId, groupId };
  await createQualifiedConnectedAccountGroup({ ...pool, activeConnectedAccountId: 'work',
    memberConnectedAccountIds: ['work', 'backup'], preTurnProbeMode: 'never' });

  const sessions = await Promise.all(Array.from({ length: input.sessions }, async (_unused, index) => {
    const dir = join(testDir, `agent-${index}`);
    await mkdir(dir, { recursive: true });
    const requestLogPath = join(dir, 'requests.jsonl');
    const agent = await writeFakeCodexAppServerScript({ dir, requestLogPath,
      refusedAccessTokens: { vendorUrl: new URL('/responses', vendor.tokenUrl).href } });
    const started = await daemonControlPostJson<{ sessionId?: string; errorCode?: string; error?: string }>({
      port: daemon.state.httpPort, controlToken: daemon.state.controlToken, path: '/spawn-session', timeoutMs: 150_000,
      body: { directory: workspaceDir, agent: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        sessionId: randomUUID(), terminal: { mode: 'plain' }, codexBackendMode: 'appServer', modelId: 'gpt-5.4',
        environmentVariables: { ...vendorEnv, CI: '1', HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
          HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_CODEX_PATH: agent, HAPPIER_CODEX_APP_SERVER_BIN: agent,
          HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
        connectedServices: { v: 2, bindingsByServiceId: { [ConnectedAccountServiceKeyIngressSchema.parse(serviceId)]:
          { source: 'connected', selection: 'group', groupId, profileId: 'work' } } } },
    });
    const sessionId = started.data?.sessionId;
    if (started.status !== 200 || !sessionId) throw new Error(`Codex Session did not start: ${started.status} ${started.data?.errorCode} ${started.data?.error}`);
    await waitForSessionActive({ baseUrl, token, sessionId, timeoutMs: 60_000 });
    const state = async () => await fetchSessionV2(baseUrl, token, sessionId);
    const { crypto } = await openSessionForRead({ rawSession: await state(), accountEncryptionMode: 'e2ee', credentials });
    if (crypto?.mode !== 'e2ee') throw new Error('Expected an open encrypted Session');
    const prompt = `Finish this once ${randomUUID()}`;
    return { prompt, state,
      send: async () => {
        const localId = randomUUID();
        const sent = await enqueuePendingQueueV2({ baseUrl, token, sessionId, localId, messageRole: 'user', requestedAction: { v: 1, kind: 'send_now' },
          ciphertext: encryptStoredSessionPayload({ ...crypto, payload: { role: 'user', content: { type: 'text', text: prompt }, localId, meta: { source: 'ui', sentFrom: 'e2e' } } }) });
        expect(sent.status).toBe(200);
      },
      transcript: async () => (await fetchMessagesSince({ baseUrl, token, sessionId, afterSeq: 0 }))
        .map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c }))),
      hostRefusals: async () => (await readFakeCodexAppServerRequestLog(requestLogPath)).filter(request => request.method === 'host/refused').map(request => request.params),
      log: async () => (await readFakeCodexAppServerRequestLog(requestLogPath)).map(request => [request.method, request.method === 'turn/start' ? (request.params as { input?: unknown }).input : null]),
      turns: async () => (await readFakeCodexAppServerRequestLog(requestLogPath)).filter(request => request.method === 'turn/start').length };
  }));
  return { sessions, baseUrl, token, serverId: journey.serverId, credentials: account.uiCredentials, renewals: () => vendor.requests().filter(request => request.path === '/oauth/token').map(request => new URLSearchParams(request.body).get('refresh_token')),
    readPool: async () => await fetchQualifiedConnectedAccountGroup(pool) };
}

it.each([1, 2])('finishes the refused message on the pool\'s other account without the person (%s Sessions at once)', async count => {
  const { sessions, renewals, readPool } = await startPool(`moves-${count}`, { backupWorks: true, sessions: count });
  await Promise.all(sessions.map(session => session.send()));
  await Promise.all(sessions.map(async session => {
    await waitFor(async () => (await session.transcript()).some(line => line.includes(`${session.prompt}:done`) || line.includes('Continue where you left off:done')),
      { timeoutMs: 120_000, intervalMs: 1_000, context: 'the refused message is answered' }).catch(async error => {
      const state = await session.state();
      throw new Error(`${String(error)} state=${JSON.stringify({ turn: state.latestTurnStatus, issue: state.lastRuntimeIssue, turns: await session.turns(), active: (await readPool()).activeConnectedAccountId, renewals: renewals(), host: await session.hostRefusals(), log: await session.log(), transcript: (await session.transcript()).map(line => line.slice(0, 500)) })}`);
    });
  }));
  expect((await readPool()).activeConnectedAccountId).toBe('backup');
  expect(renewals()).toEqual(['work-refresh']);
  for (const session of sessions) {
    await waitFor(async () => (await session.state()).latestTurnStatus === 'completed', { timeoutMs: 30_000, intervalMs: 1_000, context: 'the message is finished' });
    expect((await session.state()).lastRuntimeIssue ?? null).toBeNull();
    expect((await session.transcript()).filter(line => line.includes(`"text":"${session.prompt}"`))).toHaveLength(1);
    expect(await session.turns()).toBeLessThanOrEqual(2);
  }
}, 600_000);

it('asks for a sign-in that names the account only when no account of the pool works', async () => {
  const { sessions: [session], readPool, renewals, baseUrl, token, serverId, credentials } = await startPool('none', { backupWorks: false, sessions: 1 });
  await session!.send();
  await waitFor(async () => (await session!.state()).lastRuntimeIssue != null, {
    timeoutMs: 120_000, intervalMs: 1_000, context: 'the refused turn publishes its reason',
  });
  expect((await session!.state()).lastRuntimeIssue).toMatchObject({
    source: 'auth_error', failureCause: { failureReason: 'refresh_failed' },
  });
  // The pool may publish a retry while it moves the turn to the second account.
  const settled = async () => (await session!.transcript()).filter(line =>
    line.includes('"type":"connected-service-runtime-auth-recovery"') && line.includes('"terminal":true'));
  await waitFor(async () => (await settled()).length > 0, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the pool gives up' }).catch(async error => {
    throw new Error(`${String(error)} ${JSON.stringify({ issue: (await session!.state()).lastRuntimeIssue, renewals: renewals(), log: await session!.log(), transcript: (await session!.transcript()).map(line => line.slice(0, 500)) })}`);
  });
  const requests = await settled();
  expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0]!)).toMatchObject({ content: { data: { status: 'cancelled', terminal: true, profileId: 'backup',
    diagnostic: { code: 'connected_service_credential_reconnect_required', profileId: 'backup' } } } });
  expect((await session!.transcript()).filter(line => line.includes('Waiting for one to become available'))).toEqual([]);
  expect((await session!.state()).lastRuntimeIssue).toMatchObject({ source: 'auth_error', usageLimit: { connectedService: { profileId: 'backup' } } });
  expect(renewals()).toEqual(['work-refresh', 'backup-refresh']);
  expect((await session!.transcript()).filter(line => line.includes(`"text":"${session!.prompt}"`))).toHaveLength(1);
  expect(await session!.turns()).toBeLessThanOrEqual(2);
  expect((await readPool()).activeConnectedAccountId).toBe('backup');
  const { buildRenderableFromRowAndCache } = await import('../../../../apps/ui/sources/sync/engine/sessions/sessionSnapshot');
  const { toWorkReportSessionSource } = await import('../../../../apps/ui/sources/components/sessions/work/sessionWorkSources');
  const { readWorkSessionFailure } = await import('../../../../apps/ui/sources/components/sessions/work/workFailureCause');
  const { id } = await session!.state();
  const { sessions: rows } = await fetchSessionsV2(baseUrl, token);
  const row = rows.find(candidate => candidate.id === id);
  if (!row) throw new Error('The failed Session is missing from Work’s Home inventory');
  expect(row.latestTurnStatus).toBe('failed');
  const qualifiedServiceId = ConnectedAccountServiceKeyIngressSchema.parse(serviceId);
  expect(row.lastRuntimeIssue).toMatchObject({
    source: 'auth_error', agentTurnId: expect.any(String),
    usageLimit: { connectedService: { serviceId: qualifiedServiceId, profileId: 'backup' } },
  });
  expect(row.latestTurnId).toEqual(expect.any(String));
  expect(row.lastRuntimeIssue?.agentTurnId).not.toBe(row.latestTurnId);
  const renderable = buildRenderableFromRowAndCache(row, credentials, undefined, undefined);
  const source = toWorkReportSessionSource({ record: renderable, serverId }, Date.now());
  const cause = source.failureIssue && readWorkSessionFailure(source.failureIssue, undefined, { sessionId: id, serverId });
  expect(cause).toMatchObject({ waits: true, account: { serviceId: qualifiedServiceId, accountId: 'backup' } });
}, 600_000);

it('keeps a direct vendor 403 as a provider refusal', async () => {
  const { sessions: [session], readPool, renewals } = await startPool('forbidden', { backupWorks: true, sessions: 1, workStatus: 403 });
  await session!.send();
  await waitFor(async () => (await session!.state()).lastRuntimeIssue != null, {
    timeoutMs: 120_000, intervalMs: 1_000, context: 'the forbidden turn publishes its reason',
  });
  expect((await session!.state()).lastRuntimeIssue).toMatchObject({
    source: 'agent_session_error', failureCause: { failureReason: 'permission_denied', httpStatus: 403 },
  });
  expect(renewals()).toEqual([]);
  expect((await readPool()).activeConnectedAccountId).toBe('work');
}, 600_000);
