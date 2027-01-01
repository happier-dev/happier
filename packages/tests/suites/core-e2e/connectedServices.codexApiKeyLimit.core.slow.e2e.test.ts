import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ConnectedAccountServiceKeyIngressSchema } from '@happier-dev/protocol';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { requestInactiveSessionResume } from '../../../../apps/cli/src/session/services/requestInactiveSessionResume';
import { openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '../../../../apps/cli/src/session/transport/http/sessionsHttp';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startConnectedServicesCodexDaemon } from '../../src/testkit/connectedServicesCodexDaemon';
import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
} from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createRunDirs } from '../../src/testkit/runDir';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'codex-api-key-limit' });
const serviceId = 'openai';
const service = ConnectedAccountServiceKeyIngressSchema.parse(serviceId);
const features = {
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
const refusals = new Map<string, { codexErrorInfo: string; message: string }>();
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
      response.writeHead(429).end(JSON.stringify({ ...refusal, additionalDetails: null, misalignment: null }));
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
  fixture = await startConnectedServicesCodexDaemon({
    testDir: run.testDir('api-key-pool'),
    testName: 'api-key-pool',
    tokenUrl: new URL('/oauth/token', vendorUrl).href,
    accessToken: 'unused-access',
    refreshToken: 'unused-refresh',
    idToken: null,
    expiresAt: Date.now() + 60 * 60_000,
    serverExtraEnv: features,
    daemonExtraEnv: features,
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
