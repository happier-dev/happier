import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { ConnectedAccountServiceKeyIngressSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { requestInactiveSessionResume } from '../../../../apps/cli/src/session/services/requestInactiveSessionResume';
import { openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '../../../../apps/cli/src/session/transport/http/sessionsHttp';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createElement } from 'react';

import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { startConnectedServicesCodexDaemon } from '../../src/testkit/connectedServicesCodexDaemon';
import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  readQualifiedConnectedServiceCredential,
} from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { createSession, fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'codex-api-key-limit' });
const serviceId = 'openai' as const;
const service = ConnectedAccountServiceKeyIngressSchema.parse(serviceId);
const features = {
  HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
};
const limits = [
  ['apiKeySpendLimitExceeded', 'You exceeded your API key spend limit.'],
  ['projectSpendLimitExceeded', 'You exceeded your project spend limit.'],
  ['organizationSpendLimitExceeded', 'You exceeded your organization spend limit.'],
  ['usageLimitExceeded', 'Quota exceeded. Check your plan and billing details.'],
] as const;
const attemptedKeys: string[] = [];
const refusals = new Map<string, { status?: number; codexErrorInfo: string | { httpConnectionFailed: { httpStatusCode: number } }; message: string }>();
const vendor = createServer((request, response) => {
  request.resume();
  request.on('end', () => {
    response.setHeader('content-type', 'application/json');
    if (request.url !== '/v1/responses' || !request.headers.authorization?.startsWith('Bearer fixture-')) {
      response.writeHead(401).end('{}');
      return;
    }
    const key = request.headers.authorization.slice('Bearer fixture-'.length);
    attemptedKeys.push(key);
    const refusal = refusals.get(key);
    if (refusal) {
      const { status = 429, ...error } = refusal;
      response.writeHead(status).end(JSON.stringify({ ...error, additionalDetails: null, misalignment: null }));
      return;
    }
    response.end(JSON.stringify({ output: [{ content: [{ text: 'Ready.' }] }] }));
  });
});
let vendorUrl: string;
let fixture: Awaited<ReturnType<typeof startConnectedServicesCodexDaemon>>;

beforeAll(async () => {
  vendor.listen(0, '127.0.0.1');
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Expected the loopback vendor to listen');
  vendorUrl = `http://127.0.0.1:${address.port}`;
  const dir = run.testDir('run-app-server');
  await mkdir(dir, { recursive: true });
  const appServer = await writeFakeCodexAppServerScript({
    dir, requestLogPath: join(dir, 'requests.jsonl'),
    answerFromConfiguredResponses: true, responsesFixtureUrl: new URL('/v1/responses', vendorUrl).href,
  });
  fixture = await startConnectedServicesCodexDaemon({
    testDir: run.testDir('api-key-pool'),
    testName: 'api-key-pool',
    authMode: 'dataKey',
    tokenUrl: new URL('/oauth/token', vendorUrl).href,
    accessToken: 'unused-access',
    refreshToken: 'unused-refresh',
    idToken: null,
    expiresAt: Date.now() + 60 * 60_000,
    serverExtraEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
    daemonExtraEnv: {
      ...features, HAPPIER_CODEX_PATH: appServer, HAPPIER_CODEX_APP_SERVER_BIN: appServer,
      HAPPIER_CODEX_BACKEND_MODE: 'appServer',
    },
  });
});

afterAll(async () => {
  try {
    await fixture?.daemon.stop();
  } finally {
    try {
      await fixture?.server.stop();
    } finally {
      if (vendor.listening) await new Promise<void>((resolve, reject) =>
        vendor.close(error => error ? reject(error) : resolve()));
    }
  }
});

it.each([
  { status: 403, pooled: false },
  { status: 401, pooled: false },
  { status: 403, pooled: true },
  { status: 401, pooled: true },
] as const)('handles Codex HTTP $status with pool=$pooled', async ({ status, pooled }) => {
  const accountId = `key-http-${status}-${pooled ? 'pool' : 'direct'}`;
  const account = { fixture, serviceId, profileId: accountId, providerEmail: `${accountId}@example.test` };
  await createConnectedServiceProfile({ ...account, apiKey: `fixture-${accountId}` });
  const before = await readQualifiedConnectedServiceCredential(account);
  if (pooled) await createQualifiedConnectedAccountGroup({
    serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token, legacyServiceId: serviceId,
    groupId: accountId, activeConnectedAccountId: accountId, memberConnectedAccountIds: [accountId], preTurnProbeMode: 'never',
  });
  const spawn = await daemonControlPostJson<{ sessionId?: string }>({
    port: fixture.daemonPort, path: '/spawn-session', controlToken: fixture.controlToken, timeoutMs: 150_000,
    body: {
      directory: fixture.workspaceDir, agent: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminal: { mode: 'plain' }, codexBackendMode: 'appServer', modelId: 'gpt-5.4',
      connectedServices: { v: 2, bindingsByServiceId: { [service]: {
        source: 'connected', ...(pooled ? { selection: 'group', groupId: accountId } : { selection: 'profile', profileId: accountId }),
      } } },
    },
  });
  expect(spawn.status, JSON.stringify(spawn.data)).toBe(200);
  const sessionId = spawn.data?.sessionId;
  if (!sessionId) throw new Error('The Codex Session did not start');
  const baseUrl = fixture.serverBaseUrl;
  const token = fixture.auth.token;
  await waitForSessionActive({ baseUrl, token, sessionId, timeoutMs: 60_000 });
  refusals.set(accountId, {
    status, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: status } },
    message: status === 401 ? 'unexpected status 401 Unauthorized' : 'unexpected status 403 Forbidden',
  });
  await sendUserMessage({ fixture, sessionId, text: 'Send a request with the selected key.' });
  await waitForApi(async () => {
    const issue = (await fetchSessionV2(baseUrl, token, sessionId)).lastRuntimeIssue;
    return issue?.failureCause?.httpStatus === status;
  }, { timeoutMs: 65_000, context: 'the native failure reaches Home' });
  expect(attemptedKeys).toContain(accountId);
  if (status === 401) {
    await waitForApi(async () => (await readQualifiedConnectedServiceCredential(account)).health?.status === 'needs_reauth',
      { timeoutMs: 65_000, context: 'Home marks the exact refused revision' });
  } else {
    refusals.delete(accountId);
    await sendUserMessage({ fixture, sessionId, text: 'Send another request after the proxy allows access.' });
    await waitForApi(async () => (await fetchSessionV2(baseUrl, token, sessionId)).latestTurnStatus === 'completed',
      { timeoutMs: 65_000, context: 'the same Session continues after a 403' });
    expect((await readQualifiedConnectedServiceCredential(account)).health?.status ?? 'connected').toBe('connected');
  }
  expect((await readQualifiedConnectedServiceCredential(account)).credentialRevision).toBe(before.credentialRevision);
}, 420_000);

it.each(limits)('continues a Codex turn refused with %s on the backup API key', async (codexErrorInfo, message) => {
  const members = [`${codexErrorInfo}-first`, `${codexErrorInfo}-backup`] as const;
  const [first, backup] = members;
  const groupId = codexErrorInfo.toLowerCase();
  for (const profileId of members) {
    await createConnectedServiceProfile({
      fixture, serviceId, profileId, providerEmail: `${profileId}@example.test`, apiKey: `fixture-${profileId}`,
    });
  }
  const pool: Parameters<typeof fetchQualifiedConnectedAccountGroup>[0] = {
    serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token, legacyServiceId: serviceId, groupId,
  };
  await createQualifiedConnectedAccountGroup({
    ...pool, activeConnectedAccountId: first, memberConnectedAccountIds: members, preTurnProbeMode: 'never',
  });
  const dir = run.testDir(groupId);
  await mkdir(dir, { recursive: true });
  const agent = await writeFakeCodexAppServerScript({
    dir, requestLogPath: join(dir, 'requests.jsonl'),
    distinctThreadStarts: true,
    answerFromConfiguredResponses: true, responsesFixtureUrl: new URL('/v1/responses', vendorUrl).href,
  });
  const spawn = await daemonControlPostJson({
    port: fixture.daemonPort, path: '/spawn-session', controlToken: fixture.controlToken, timeoutMs: 150_000,
    body: {
      directory: fixture.workspaceDir,
      agent: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminal: { mode: 'plain' },
      codexBackendMode: 'appServer',
      modelId: 'gpt-5.4',
      environmentVariables: { HAPPIER_CODEX_PATH: agent, HAPPIER_CODEX_APP_SERVER_BIN: agent },
      connectedServices: {
        v: 2, bindingsByServiceId: { [service]: { source: 'connected', selection: 'group', groupId } },
      },
    },
  });
  expect(spawn.status, JSON.stringify(spawn.data)).toBe(200);
  expect(spawn.data).toMatchObject({ success: true, sessionId: expect.any(String) });
  const sessionId = (spawn.data as { sessionId: string }).sessionId;
  const target = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
  const readSession = () => fetchSessionV2(target.baseUrl, target.token, target.sessionId);
  await waitForSessionActive({ ...target, timeoutMs: 60_000 });
  await sendUserMessage({ fixture, sessionId, text: 'Warm up the active API key.' });
  await waitForApi(async () => (await readSession()).latestTurnStatus === 'completed',
    { timeoutMs: 90_000, context: 'the first key completes the warm-up turn' });

  refusals.set(first, { codexErrorInfo, message });
  const start = attemptedKeys.length;
  const attempts = () => attemptedKeys.slice(start).filter(key => key === first || key === backup);
  await sendUserMessage({ fixture, sessionId, text: 'Complete this turn using another key if needed.' });
  await waitForApi(async () => {
    const current = await readSession();
    if (current.latestTurnStatus === 'failed' && current.lastRuntimeIssue?.usageLimit
      && current.lastRuntimeIssue.usageLimit.connectedService?.profileId !== first) {
      throw new Error(`The API key refusal had no connected account: ${JSON.stringify(current.lastRuntimeIssue)}`);
    }
    return attempts().includes(backup) && current.latestTurnStatus === 'completed' && current.pendingCount === 0;
  }, { timeoutMs: 120_000, failFast: true, context: 'the original turn finishes on the backup key' });
  expect(attempts()).toEqual([first, backup]);
  expect((await fetchQualifiedConnectedAccountGroup(pool)).activeConnectedAccountId).toBe(backup);
});

it.each(['between turns', 'during a turn'])('uses the selected Codex API key %s and after reopening', async (when) => {
  const duringTurn = when === 'during a turn';
  const groupId = 'manual-switch-pool';
  const first = duringTurn ? 'pool-first' : 'switch-first';
  const next = duringTurn ? 'pool-next' : 'switch-next';
  for (const profileId of [first, next]) {
    await createConnectedServiceProfile({
      fixture, serviceId, profileId, providerEmail: `${profileId}@example.test`, apiKey: `fixture-${profileId}`,
    });
  }
  const bindings = (profileId: string) => ({
    v: 2, bindingsByServiceId: { [service]: { source: 'connected', selection: 'profile', profileId } },
  });
  if (duringTurn) {
    await createQualifiedConnectedAccountGroup({
      serverBaseUrl: fixture.serverBaseUrl, authToken: fixture.auth.token, legacyServiceId: serviceId,
      groupId, activeConnectedAccountId: first, memberConnectedAccountIds: [first, next], preTurnProbeMode: 'never',
    });
  }
  const dir = run.testDir(first);
  await mkdir(dir, { recursive: true });
  const requestLogPath = join(dir, 'requests.jsonl');
  const holdPrompt = 'Finish the current answer before switching.';
  const releaseTurn = join(dir, 'release-turn');
  const agent = await writeFakeCodexAppServerScript({
    dir, requestLogPath,
    persistThreadRollouts: true,
    ...(duringTurn ? { holdTurn: { text: holdPrompt, untilFile: releaseTurn } } : {}),
    answerFromConfiguredResponses: true, responsesFixtureUrl: new URL('/v1/responses', vendorUrl).href,
  });
  const post = <T>(path: string, body: unknown) => daemonControlPostJson<T>({
    port: fixture.daemonPort, path, controlToken: fixture.controlToken, timeoutMs: 150_000, body,
  });
  const spawned = await post<{ sessionId: string }>('/spawn-session', {
    directory: fixture.workspaceDir,
    agent: 'codex',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    terminal: { mode: 'plain' },
    codexBackendMode: 'appServer',
    modelId: 'gpt-5.4',
    environmentVariables: { HAPPIER_CODEX_PATH: agent, HAPPIER_CODEX_APP_SERVER_BIN: agent, CODEX_HOME: join(dir, 'codex-home') },
    connectedServices: duringTurn ? {
      v: 2, bindingsByServiceId: { [service]: { source: 'connected', selection: 'group', groupId } },
    } : bindings(first),
  });
  expect(spawned.status, JSON.stringify(spawned.data)).toBe(200);
  expect(spawned.data).toMatchObject({ success: true, sessionId: expect.any(String) });
  const { sessionId } = spawned.data;
  const session = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
  const readSession = () => fetchSessionV2(session.baseUrl, session.token, sessionId);
  const completed = async (start: number, previousTurnId: unknown, context: string) => {
    await waitForApi(async () => {
      const current = await readSession();
      if (current.latestTurnId === previousTurnId) return false;
      if (current.latestTurnStatus === 'failed') {
        throw new Error(`The Codex test turn failed (${context}). Vendor profiles: ${attemptedKeys.slice(start).join(', ')}. Codex calls: ${(await readFakeCodexAppServerRequestLog(requestLogPath)).map(request => request.method).join(', ')}`);
      }
      return attemptedKeys.length > start && current.latestTurnStatus === 'completed' && current.pendingCount === 0;
    }, { timeoutMs: 90_000, failFast: true, context });
    return attemptedKeys.slice(start);
  };
  const sendAndObserve = async (text: string) => {
    const start = attemptedKeys.length;
    const previousTurnId = (await readSession()).latestTurnId;
    await sendUserMessage({ fixture, sessionId, text });
    return await completed(start, previousTurnId, text);
  };
  await waitForSessionActive({ ...session, timeoutMs: 60_000 });
  expect(await sendAndObserve('Start a conversation.')).toEqual([first]);

  if (duringTurn) {
    const start = attemptedKeys.length;
    await sendUserMessage({ fixture, sessionId, text: holdPrompt });
    await waitForApi(async () => attemptedKeys.length > start && (await readSession()).latestTurnStatus === 'in_progress',
      { timeoutMs: 90_000, context: holdPrompt });
    expect(attemptedKeys.slice(start)).toEqual([first]);
  }

  const switched = await post('/connected-service-auth/session/switch', {
    sessionId, agentId: 'codex', bindings: bindings(next),
  }).finally(async () => {
    if (duringTurn) await writeFile(releaseTurn, '');
  });
  expect.soft(switched.data).toMatchObject({ ok: true, result: { ok: true, action: 'restart_requested' } });
  expect.soft(await sendAndObserve('Continue with the selected account.')).toEqual([next]);

  const stopped = await post('/stop-session', { sessionId });
  expect(stopped.status, JSON.stringify(stopped.data)).toBe(200);
  await waitForApi(async () => !(await readSession()).active, { timeoutMs: 45_000, context: 'Stop closes the runner' });
  const localId = randomUUID();
  const afterStop = 'Continue after stopping.';
  const start = attemptedKeys.length;
  const previousTurnId = (await readSession()).latestTurnId;
  await sendUserMessage({ fixture, sessionId, localId, text: afterStop, requestedAction: { v: 1, kind: 'enqueue' } });
  const credentials = { token: fixture.auth.token, encryption: { type: 'legacy' as const, secret: fixture.accountSecret } };
  const resumed = await runWithServerHttpBaseUrl(session.baseUrl, async () => {
    const rawSession = await fetchSessionById({ token: credentials.token, sessionId, reason: 'session-control' });
    if (!rawSession) throw new Error('Expected the stopped Session');
    const { ownerMetadata } = await openSessionForRead({ credentials, rawSession, accountEncryptionMode: 'e2ee' });
    if (!ownerMetadata) throw new Error('Expected the stopped Session metadata');
    return await requestInactiveSessionResume({
      credentials, sessionId, rawSession, metadata: ownerMetadata, requestId: localId,
      executionAuthority: 'present_user', crossesStopHold: true, waitForReady: true, timeoutMs: 90_000,
    });
  });
  expect(resumed).toMatchObject({ ok: true });
  expect(await completed(start, previousTurnId, afterStop)).toEqual([next]);
  const turns = (await readFakeCodexAppServerRequestLog(requestLogPath))
    .filter(request => request.method === 'turn/start');
  expect(turns).toHaveLength(duringTurn ? 4 : 3);
  const threadId = turns[0]?.params?.threadId;
  expect(threadId).toEqual(expect.any(String));
  expect(turns.map(request => request.params?.threadId)).toEqual(turns.map(() => threadId));
});

it('renders a direct API key refusal from Home in the lead’s Work List, Board and Map', async () => {
  const accountId = 'refused-direct-key';
  const baseUrl = fixture.serverBaseUrl;
  const token = fixture.auth.token;
  const { sessionId: lead } = await createSession(baseUrl, token);
  await createConnectedServiceProfile({
    fixture, serviceId, profileId: accountId, providerEmail: 'work-key@example.test', apiKey: `fixture-${accountId}`,
  });
  const dir = run.testDir(accountId);
  await mkdir(dir, { recursive: true });
  const agent = await writeFakeCodexAppServerScript({
    dir, requestLogPath: join(dir, 'requests.jsonl'),
    answerFromConfiguredResponses: true, responsesFixtureUrl: new URL('/v1/responses', vendorUrl).href,
  });
  const spawn = await daemonControlPostJson<{ sessionId?: string }>({
    port: fixture.daemonPort, path: '/spawn-session', controlToken: fixture.controlToken, timeoutMs: 150_000,
    body: {
      directory: fixture.workspaceDir,
      agent: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminal: { mode: 'plain' },
      codexBackendMode: 'appServer',
      modelId: 'gpt-5.4',
      environmentVariables: { HAPPIER_CODEX_PATH: agent, HAPPIER_CODEX_APP_SERVER_BIN: agent },
      connectedServices: {
        v: 2, bindingsByServiceId: { [service]: { source: 'connected', selection: 'profile', profileId: accountId } },
      },
    },
  });
  expect(spawn.status, JSON.stringify(spawn.data)).toBe(200);
  const sessionId = spawn.data?.sessionId;
  if (!sessionId) throw new Error('The helper did not start');
  await waitForSessionActive({ baseUrl, token, sessionId, timeoutMs: 60_000 });
  const manager = await fetch(`${baseUrl}/v1/sessions/${sessionId}/manager`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ managerSessionId: lead, expectedManagerSessionId: null }),
  });
  expect(await manager.json()).toMatchObject({ ok: true, managerSessionId: lead });
  refusals.set(accountId, {
    status: 401, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
    message: 'unexpected status 401 Unauthorized, auth error code: invalid_api_key',
  });
  await sendUserMessage({ fixture, sessionId, text: 'Complete the work using my API key.' });
  await waitForApi(async () => (await fetchSessionV2(baseUrl, token, sessionId)).latestTurnStatus === 'failed',
    { timeoutMs: 90_000, context: 'the refused turn reaches Home' });
  expect(attemptedKeys).toContain(accountId);
  const row = (await fetchSessionsV2(baseUrl, token)).sessions.find(candidate => candidate.id === sessionId);
  if (!row) throw new Error('Work’s Home inventory has no row for the refused helper');
  expect(row).toMatchObject({ latestTurnStatus: 'failed', lastRuntimeIssue: {
    code: 'auth_error', source: 'auth_error',
    failureCause: { phase: 'turn', failureReason: 'auth_expired', httpStatus: 401, providerErrorCode: 'HttpConnectionFailed' },
    usageLimit: { limitCategory: 'auth_invalid', connectedService: { serviceId: service, groupId: null } },
  } });
  const { buildRenderableFromRowAndCache } = await import('../../../../apps/ui/sources/sync/engine/sessions/sessionSnapshot');
  const { toWorkReportSessionSource } = await import('../../../../apps/ui/sources/components/sessions/work/sessionWorkSources');
  const { groupWorkByState, projectWork } = await import('../../../../apps/ui/sources/components/sessions/work/workProjection');
  const { SessionWorkBoard } = await import('../../../../apps/ui/sources/components/sessions/work/SessionWorkBoard');
  const { SessionWorkList } = await import('../../../../apps/ui/sources/components/sessions/work/SessionWorkList');
  const { SessionWorkMapView } = await import('../../../../apps/ui/sources/components/sessions/work/SessionWorkMapView');
  const { projectSessionWorkMap } = await import('../../../../apps/ui/sources/components/sessions/work/workMapProducer');
  const { readSessionPresentationControl } = await import('../../../../apps/ui/sources/sync/domains/session/listing/sessionListRenderableSessionProjection');
  const { storage } = await import('../../../../apps/ui/sources/sync/domains/state/storage');
  const { renderScreen } = await import('../../../../apps/ui/sources/dev/testkit');
  const { restoreServerAccountForTest } = await import('../../../../apps/ui/sources/dev/testkit/harness/serverAccountConnectionHarness');
  const { t } = await import('../../../../apps/ui/sources/text');
  const credentials = buildTestAccountCliAuthCredentials({ auth: fixture.auth, mode: 'dataKey' });
  const record = buildRenderableFromRowAndCache(row, credentials, undefined, undefined);
  const profileResponse = await fetch(`${baseUrl}/v1/account/profile`, { headers: { Authorization: `Bearer ${token}` } });
  expect(profileResponse.status).toBe(200);
  const profile = AccountProfileSchema.parse(await profileResponse.json());
  expect(profile.connectedAccountsV4.map(account => account.ref.accountId)).toContain(accountId);
  // Mount the App against its device/transport test boundary using the responses
  // from the running Home above. The helper's runtime issue is never built by the test.
  const home = await restoreServerAccountForTest({
    serverUrl: 'https://work-direct-key.test', serverIdentityId: 'srv_work_direct_key',
    accountId: profile.id,
    request: async url => new URL(String(url)).pathname === '/v1/account/profile' ? Response.json(profile) : null,
  });
  try {
    storage.getState().activateProfileScope({ serverId: home.serverId, accountId: profile.id });
    storage.getState().applyProfile(profile);
    storage.getState().applySessions([readSessionPresentationControl({ record, serverId: home.serverId })]);
    const report = toWorkReportSessionSource({ record, serverId: home.serverId }, Date.now());
    expect(report).toMatchObject({ managerSessionId: lead, archived: false });
    const projection = projectWork({
      sessionId: lead, serverId: home.serverId, reportSessions: [report], agentEntries: [],
      managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
      describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    expect(projection.sessions.map(item => item.open)).toContainEqual({ kind: 'session', sessionId });
    const onOpenItem = () => {};
    const views = [
      ['Board', createElement(SessionWorkBoard, { projection, layout: 'stacked', onOpenItem })],
      ['List', createElement(SessionWorkList, { projection, groups: groupWorkByState(projection),
        sessionId: lead, serverId: home.serverId, show: 'everything', onOpenItem })],
      ['Map', createElement(SessionWorkMapView, { projection, showFacts: true, testIDPrefix: 'work-map', onOpenItem,
        map: projectSessionWorkMap({ projection, managerSessionId: lead, leadTitle: 'Lead' }) })],
    ] as const;
    for (const [view, element] of views) {
      const screen = await renderScreen(element);
      try {
        expect(screen.getTextContent(), `${view}: ${JSON.stringify(row.lastRuntimeIssue)}`)
          .toContain(t('connectedServices.diagnostics.status.connected_service_credential_reconnect_required'));
        expect(screen.findByTestId('session-work-cause-account'), view).not.toBeNull();
        expect(screen.findByTestId('session-work-cause-repair'), view).not.toBeNull();
      } finally {
        await screen.unmount();
      }
    }
    expect(row.lastRuntimeIssue?.usageLimit?.connectedService?.profileId).toBe(accountId);
  } finally {
    await home.dispose();
  }
}, 600_000);

it('retains the selected API key on a refused bounded Codex Run', async () => {
  const accountId = 'refused-bounded-key';
  await createConnectedServiceProfile({
    fixture, serviceId, profileId: accountId, providerEmail: 'run-key@example.test', apiKey: `fixture-${accountId}`,
  });
  const spawn = await daemonControlPostJson<{ sessionId?: string }>({
    port: fixture.daemonPort, path: '/spawn-session', controlToken: fixture.controlToken, timeoutMs: 150_000,
    body: {
      directory: fixture.workspaceDir,
      agent: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminal: { mode: 'plain' },
      codexBackendMode: 'appServer',
      modelId: 'gpt-5.4',
    },
  });
  expect(spawn.status, JSON.stringify(spawn.data)).toBe(200);
  const sessionId = spawn.data?.sessionId;
  if (!sessionId) throw new Error('The parent Session did not start');
  const baseUrl = fixture.serverBaseUrl;
  await waitForSessionActive({ baseUrl, token: fixture.auth.token, sessionId, timeoutMs: 60_000 });
  const ui = await connectUiPersonActionClient({ serverUrl: baseUrl, accountSecret: fixture.auth.accountSigningSeed });
  try {
    await waitForApi(() => ui.isAccountReady() && ui.isMachineActive(fixture.machineId),
      { timeoutMs: 60_000, context: 'the person can reach the Machine' });
    const context = { surface: 'ui' as const, authority: 'present_user' as const,
      serverId: ui.serverId, actionCaller: { kind: 'host' as const }, defaultSessionId: sessionId };
    refusals.set(accountId, {
      status: 401, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
      message: 'unexpected status 401 Unauthorized, auth error code: invalid_api_key',
    });
    const started = await ui.execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Complete the work using my API key.', localInputId: randomUUID(),
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      modelId: 'gpt-5.4', connectedServices: `${serviceId}:profile:${accountId}`,
    }, context);
    if (!started.ok) throw new Error(`Run admission failed: ${JSON.stringify(started)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const waited = await ui.execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 110 }, context);
    expect(attemptedKeys).toContain(accountId);
    expect(waited).toMatchObject({
      ok: true, result: { ok: true, status: 'failed', result: { run: { error: { runtimeIssueV1: {
        failureCause: { phase: 'turn', failureReason: 'auth_expired', httpStatus: 401 },
        usageLimit: {
          limitCategory: 'auth_invalid',
          connectedService: { serviceId: service, profileId: accountId, groupId: null },
        },
      } } } } },
    });
  } finally {
    await ui.close();
  }
}, 600_000);
