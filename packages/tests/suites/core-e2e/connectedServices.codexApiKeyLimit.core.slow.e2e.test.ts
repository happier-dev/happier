import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { ConnectedAccountServiceKeyIngressSchema } from '@happier-dev/protocol';

import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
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
