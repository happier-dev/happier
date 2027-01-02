import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DAEMON_LOG_SUFFIX } from '../../../../apps/cli/src/utils/logs/logRetention';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionConnectedServiceAuthSwitchOptionsResultSchema, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { readSessionUsageLimitWaitFromMetadata, SESSION_USAGE_LIMIT_WAITS_PATH_V1, SessionUsageLimitWaitPageV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { callMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';

import { decryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import {
  spawnConnectedCodexGroupSession,
  spawnConnectedCodexSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
} from '../../src/testkit/connectedServicesCodexDaemon';
import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  readRuntimeAuthRecoveryIntent,
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../src/testkit/connectedServicesRecovery';
import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'codex-usage-limit' });
const serviceId = 'openai-codex';
const usageLimitSentences = [
  ['plus', 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 9:04 PM.'],
  ['pro', 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 9:05 PM.'],
  ['free', 'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 9:07 PM.'],
  ['team', 'You’ve hit your usage limit. To get more access now, send a request to your admin or try again at 9:08 PM.'],
  ['enterprise', 'You’ve hit your usage limit. Try again at 9:10 PM.'],
  ['prolite', 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 9:12 PM.'],
] as const;

const accountLimit = (message: string) => ({
  message, codexErrorInfo: 'usageLimitExceeded', additionalDetails: null, misalignment: null,
});
type NativeTurnError = Readonly<{ message: string; codexErrorInfo: string | null; additionalDetails: null; misalignment: null }>;
type Attempt = Readonly<{ profileId: string; prompt: string }>;
const attempts: Attempt[] = [];
type NativeRateLimitRefusal = NativeTurnError & Readonly<{
  rateLimitNotification?: { rateLimits: { limitId: string; primary: {
    usedPercent: number; windowDurationMins: number; resetsAt: number;
  } } };
}>;
const refusals = new Map<string, () => NativeRateLimitRefusal | null>();
let recoverableAccount: { profileId: string; resetAtMs: number } | undefined;
let stopPoolReset: number | undefined;

let vendor: Awaited<ReturnType<typeof startFakeTokenServer>>;
let fixture: Awaited<ReturnType<typeof startConnectedServicesCodexDaemon>>;
const features = {
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
};

beforeAll(async () => {
  vendor = await startFakeTokenServer({
    respond: ({ path, body, headers }) => {
      if (path.endsWith('/wham/usage') && recoverableAccount && Date.now() >= recoverableAccount.resetAtMs
        && headers.authorization === `Bearer access-${recoverableAccount.profileId}`) {
        return { status: 200, body: { plan_type: 'plus', rate_limit: {
          allowed: true, limit_reached: false,
          primary_window: { used_percent: 10, limit_window_seconds: 18_000,
            reset_at: Math.ceil(Date.now() / 1000) + 18_000 },
        } } };
      }
      // Only the Stop scenario supplies a quota snapshot. Other scenarios
      // exercise recovery using inference refusals alone.
      if (path.endsWith('/wham/usage') && stopPoolReset !== undefined) {
        return { status: 200, body: { plan_type: 'plus', rate_limit: {
          allowed: false, limit_reached: true,
          primary_window: { used_percent: 100, limit_window_seconds: 18_000, reset_at: stopPoolReset / 1000 },
        } } };
      }
      if (path !== '/turn') return { status: 503, body: {} };
      const { accessToken, prompt } = JSON.parse(body) as { accessToken: string | null; prompt: string };
      if (!accessToken?.startsWith('access-')) return { status: 401, body: {} };
      const profileId = accessToken.slice('access-'.length);
      attempts.push({ profileId, prompt });
      const refusal = refusals.get(profileId)?.();
      return refusal ? { status: 429, body: refusal } : { status: 200, body: {} };
    },
  });
  fixture = await startConnectedServicesCodexDaemon({
    testDir: run.testDir('three-chatgpt-sign-ins'),
    testName: 'three-chatgpt-sign-ins',
    tokenUrl: vendor.tokenUrl,
    accessToken: 'access-work',
    refreshToken: 'refresh-work',
    idToken: null,
    expiresAt: Date.now() + 60 * 60_000,
    // The file reads one Account's Sessions in short intervals while it waits for recovery.
    serverExtraEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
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
      await vendor?.stop();
    }
  }
});

async function startPool(groupId: string, oneAccount = false) {
  const members = [`${groupId}-work`, `${groupId}-backup`, `${groupId}-last`] as const;
  const enrolledMembers = oneAccount ? [members[0]] : members;
  for (const profileId of enrolledMembers) {
    await createConnectedServiceProfile({ fixture, serviceId, profileId, providerEmail: `${profileId}@example.test` });
  }
  const pool = {
    serverBaseUrl: fixture.serverBaseUrl,
    authToken: fixture.auth.token,
    legacyServiceId: serviceId,
    groupId,
  } satisfies Parameters<typeof fetchQualifiedConnectedAccountGroup>[0];
  await createQualifiedConnectedAccountGroup({
    ...pool,
    activeConnectedAccountId: members[0],
    memberConnectedAccountIds: enrolledMembers,
    preTurnProbeMode: 'never',
  });
  const sessionId = await spawnConnectedCodexGroupSession({
    fixture,
    sessionId: randomUUID(),
    groupId,
    firstMessage: true,
    chatgptTurnUrl: new URL('/turn', vendor.tokenUrl).href,
  });

  const home = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
  const readSession = () => fetchSessionV2(home.baseUrl, home.token, home.sessionId);
  const { crypto } = await openSessionForRead({
    rawSession: await readSession(),
    accountEncryptionMode: 'e2ee',
    credentials: { token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret } },
  });
  if (crypto?.mode !== 'e2ee') throw new Error('Expected an encrypted Session transcript');
  const readTranscript = async () => (await fetchMessagesSince({ ...home, afterSeq: 0 }))
    .map(row => JSON.stringify(decryptStoredSessionPayload({ ...crypto, value: row.content.c })));
  const hasCompletedReply = async (attempts: readonly Attempt[], profileId: string, prompt: string) => {
    const attempt = attempts.find(attempt => attempt.profileId === profileId
      && (attempt.prompt.endsWith(prompt) || attempt.prompt.endsWith('Continue where you left off')));
    if (!attempt) return false;
    const state = await readSession();
    if (state.latestTurnStatus !== 'completed' || state.pendingCount !== 0) return false;
    // The stand-in echoes the native input, including any context Happier added.
    const expected = JSON.stringify(`reply:${attempt.prompt}:done`);
    return (await readTranscript()).some(line => line.includes(expected));
  };
  const readIntents = () => Promise.all(enrolledMembers.map(profileId =>
    readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId, profileId, groupId })));
  const tell = async (text: string) => {
    const start = attempts.length;
    await sendUserMessage({ fixture, sessionId, text });
    return () => attempts.slice(start).filter(attempt => enrolledMembers.some(id => id === attempt.profileId));
  };
  return {
    sessionId, members, tell, readSession, readIntents, hasCompletedReply,
    readActive: async () => (await fetchQualifiedConnectedAccountGroup(pool)).activeConnectedAccountId,
  };
}

it.each(usageLimitSentences)('continues a refused Codex %s turn on a free sign-in without a quota reading', async (plan, message) => {
  const pool = await startPool(plan);
  const [work, backup] = pool.members;
  refusals.set(work, () => accountLimit(message));
  const prompt = 'Finish this message on a free sign-in.';
  const requests = await pool.tell(prompt);
  await waitForApi(async () => {
    const state = await pool.readSession();
    if (state.latestTurnStatus === 'failed' && (await pool.readIntents()).some(
      intent => intent?.status === 'waiting' && intent.lastError === 'awaiting_limit_reset',
    )) {
      throw new Error(`The free sign-in was never tried: ${JSON.stringify(requests())}; issue: ${JSON.stringify(state.lastRuntimeIssue)}`);
    }
    return pool.hasCompletedReply(requests(), backup, prompt);
  }, { timeoutMs: 120_000, failFast: true, context: 'the original message completes on backup without a usage reading' });
  expect(requests().map(attempt => attempt.profileId)).toEqual([work, backup]);
  expect(await pool.readActive()).toBe(backup);

  if (plan === 'plus') {
    // Use a fresh pool so an earlier refusal has not ruled out any of these sign-ins.
    const exhaustedPool = await startPool('plus-exhaustion');
    const resetsAtMs = Date.now() + 15 * 60_000;
    for (const profileId of exhaustedPool.members) {
      refusals.set(profileId, () => ({ ...accountLimit(message), resetsAtMs }));
    }
    const exhausted = await exhaustedPool.tell('Ask each connected sign-in once.');
    await waitForApi(async () => exhausted().length >= 3 && (await exhaustedPool.readIntents()).some(
      intent => intent?.status === 'waiting' && ['awaiting_limit_reset', 'no_eligible_member', 'pool_used_up'].includes(String(intent.lastError)),
    ), { timeoutMs: 120_000, context: 'all three sign-ins refuse once and the original message waits' });
    expect(exhausted().map(attempt => attempt.profileId).toSorted()).toEqual([...exhaustedPool.members].toSorted());
  }
});

it('clears the exhausted Codex pool wait on terminal Stop before another Send', async () => {
  await (manualWaitSettings ??= upsertEncryptedAccountSettingsV2({
    baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, secret: fixture.accountSecret,
    settings: { usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } },
  }));
  const pool = await startPool('stop-pool', true);
  const [work] = pool.members;
  const reset = Math.floor(Date.now() / 1000) * 1000 + 15 * 60_000;
  stopPoolReset = reset;
  onTestFinished(() => {
    stopPoolReset = undefined;
    refusals.delete(work);
  });
  refusals.set(work, () => ({ ...accountLimit('You’ve hit your usage limit.'), resetsAtMs: reset }));
  const interrupted = await pool.tell('Try these exhausted Codex sign-ins.');
  const { sessionId } = pool;
  const home = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
  const readWait = async () => {
    const response = await fetchJson(`${home.baseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${home.token}` },
    });
    expect(response.status).toBe(200);
    return SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
  };
  await waitForApi(async () => (await readWait())?.status === 'armed'
    && (await pool.readIntents()).some(intent => intent?.status === 'waiting'),
  { timeoutMs: 65_000, context: 'the Codex pool writes its wait at Home' }).catch(async cause => {
    const session = await pool.readSession();
    throw new Error(JSON.stringify({ wait: await readWait(), intents: await pool.readIntents(),
      turn: session.latestTurnStatus, issue: session.lastRuntimeIssue, requests: interrupted() }), { cause });
  });
  expect(await readWait()).toMatchObject({ status: 'armed', dueAtMs: expect.any(Number) });
  const queued = 'Keep this Codex message until the next Send.';
  const queuedId = randomUUID();
  await sendUserMessage({
    fixture, sessionId, localId: queuedId, text: queued,
    requestedAction: { v: 1, kind: 'enqueue' },
  });
  const credentials = { token: fixture.terminalToken, encryption: { type: 'legacy' as const, secret: fixture.accountSecret } };
  const cli = createCliActionExecutorFromCredentials({
    credentials, readCredentials: async () => credentials, serverApiUrl: home.baseUrl,
    serverId: fixture.serverId, serverIdentityId: fixture.serverId,
  });
  expect(await cli.execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: fixture.serverId, actionRequestId: randomUUID(),
  })).toMatchObject({ ok: true });
  await expect.poll(readWait, { timeout: 5_000 }).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(await pool.readSession()).toMatchObject({ latestTurnStatus: 'cancelled' });
  expect((await listPendingQueueV2(home)).data.pending).toEqual(expect.arrayContaining([
    expect.objectContaining({ localId: queuedId, status: 'queued' }),
  ]));
  expect(interrupted().some(attempt => attempt.prompt.endsWith(queued))).toBe(false);
});

it('keeps a model-specific usage limit on the current sign-in', async () => {
  const pool = await startPool('model-only');
  const [work] = pool.members;
  refusals.set(work, () => accountLimit('You’ve hit your usage limit for gpt-5.4. Try again at 9:04 PM.'));
  const requests = await pool.tell('Ask the model with exhausted quota.');
  await waitForApi(async () => (await pool.readIntents()).some(intent => intent?.status === 'waiting'), {
    timeoutMs: 120_000, context: 'the model limit waits without consuming another account',
  });
  expect(requests().map(attempt => attempt.profileId)).toEqual([work]);
  expect(await pool.readActive()).toBe(work);
});

it('continues a temporary Codex throttle on the same sign-in', async () => {
  const pool = await startPool('throttle');
  const [work] = pool.members;
  refusals.set(work, () => {
    refusals.delete(work);
    return {
      message: 'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited',
      codexErrorInfo: null, additionalDetails: null, misalignment: null,
    };
  });
  const prompt = 'Continue after the short throttle.';
  const requests = await pool.tell(prompt);
  await waitForApi(() => pool.hasCompletedReply(requests().slice(1), work, prompt), {
    timeoutMs: 120_000, context: 'the throttled turn finishes on the original sign-in',
  });
  expect(requests().map(attempt => attempt.profileId)).toEqual([work, work]);
  expect(await pool.readActive()).toBe(work);
});

let manualWaitSettings: Promise<number> | undefined;

it('resumes one connected Codex account at the reset reported by a native notification', async () => {
  const profileId = 'native-reset-work';
  await createConnectedServiceProfile({ fixture, serviceId, profileId, providerEmail: `${profileId}@example.test` });
  await (manualWaitSettings ??= upsertEncryptedAccountSettingsV2({
    baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, secret: fixture.accountSecret,
    settings: { usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } },
  }));
  const spawned = await spawnConnectedCodexSession(fixture, randomUUID(), {
    profileId, chatgptTurnUrl: new URL('/turn', vendor.tokenUrl).href, persistThreadRollouts: true,
  });
  expect(spawned.status, JSON.stringify(spawned.data)).toBe(200);
  const sessionId = spawned.data.sessionId;
  if (!sessionId) throw new Error('The Codex Session did not start');
  const readSession = () => fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId);
  const readWait = async () => {
    const response = await fetchJson(`${fixture.serverBaseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${fixture.auth.token}` },
    });
    expect(response.status).toBe(200);
    return SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
  };

  await sendUserMessage({ fixture, sessionId, text: 'Warm up before reaching the account limit.' });
  await waitForApi(async () => (await readSession()).latestTurnStatus === 'completed',
    { timeoutMs: 65_000, context: 'the initial Codex reply' });
  const resetsAt = Math.ceil(Date.now() / 1000) + 20;
  const resetAtMs = resetsAt * 1000;
  recoverableAccount = { profileId, resetAtMs };
  let earlyRequests = 0;
  refusals.set(profileId, () => {
    if (Date.now() >= resetAtMs) return null;
    earlyRequests += 1;
    return {
      ...accountLimit('You’ve hit your usage limit.'),
      rateLimitNotification: { rateLimits: {
        limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
      } },
    };
  });
  onTestFinished(() => {
    refusals.delete(profileId);
    recoverableAccount = undefined;
  });
  await sendUserMessage({ fixture, sessionId, text: 'Finish the interrupted message.' });
  await waitForApi(async () => (await readSession()).latestTurnStatus === 'failed',
    { timeoutMs: 65_000, context: 'the native rate-limit failure' });
  await waitForApi(async () => (await readWait())?.status === 'armed',
    { timeoutMs: 12_000, context: 'the Wait armed by the native reset notification' });
  expect(await readWait()).toMatchObject({ sessionId, status: 'armed', dueAtMs: resetAtMs });
  const { presentation } = await openSessionForRead({
    rawSession: await readSession(), accountEncryptionMode: 'e2ee',
    credentials: { token: fixture.auth.token, encryption: { type: 'legacy', secret: fixture.accountSecret } },
  });
  expect(readSessionUsageLimitWaitFromMetadata(presentation.metadata)).toMatchObject({
    resetAtMs, nextCheckAtMs: resetAtMs,
  });
  const failed = await readSession();
  try {
    await waitForApi(async () => {
      const session = await readSession();
      return session.latestTurnStatus === 'completed' && session.latestTurnId !== failed.latestTurnId;
    }, { timeoutMs: 65_000, context: 'the scheduled Codex continuation completing at reset' });
  } catch (error) {
    const { latestTurnStatus } = await readSession();
    const intent = await readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId, profileId, groupId: null });
    const logsDir = join(fixture.daemonHomeDir, 'logs');
    const logs = await Promise.all((await readdir(logsDir)).filter(name => name.endsWith(DAEMON_LOG_SUFFIX))
      .map(name => readFile(join(logsDir, name), 'utf8')));
    const recovery = logs.join('\n').split('\n').filter(line => line.includes(sessionId)
      && line.includes('runtime_auth_recovery_')).slice(-10)
      .map(line => ({
        event: /runtime_auth_recovery_\w+/u.exec(line)?.[0],
        reason: /"reason":\s*"([a-z_]+)"/u.exec(line)?.[1],
      }));
    throw new Error(JSON.stringify({
      latestTurnStatus, wait: (await readWait())?.status, intent: intent?.status,
      vendorTurns: attempts.filter(attempt => attempt.profileId === profileId).length, recovery,
    }), { cause: error });
  }
  expect(earlyRequests).toBe(1);
  expect(attempts.filter(attempt => attempt.profileId === profileId).map(attempt => attempt.prompt.trimEnd())).toEqual([
    expect.stringMatching(/Warm up before reaching the account limit\.$/),
    expect.stringMatching(/Finish the interrupted message\.$/),
    expect.stringMatching(/(?:Continue where you left off\.?|Finish the interrupted message\.)$/),
  ]);
});

it.each(['free', 'limited', 'past-old-reset'] as const)('continues before older queued Codex messages with %s', async scenario => {
  const account = `manual-wait-working-${scenario}`;
  const replacement = `manual-wait-replacement-${scenario}`;
  for (const profileId of [account, replacement]) {
    await createConnectedServiceProfile({ fixture, serviceId, profileId, providerEmail: `${profileId}@example.test` });
  }
  await (manualWaitSettings ??= upsertEncryptedAccountSettingsV2({
    baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, secret: fixture.accountSecret,
    settings: { usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } },
  }));
  const spawned = await spawnConnectedCodexSession(fixture, randomUUID(), {
    profileId: account, chatgptTurnUrl: new URL('/turn', vendor.tokenUrl).href,
  });
  expect(spawned.status, JSON.stringify(spawned.data)).toBe(200);
  const sessionId = spawned.data.sessionId;
  if (!sessionId) throw new Error(`The Codex Session did not start: ${JSON.stringify(spawned.data)}`);
  const home = { baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId };
  const readSession = () => fetchSessionV2(home.baseUrl, home.token, sessionId);
  const readWait = async () => {
    const response = await fetchJson(`${home.baseUrl}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { authorization: `Bearer ${home.token}` },
    });
    expect(response.status).toBe(200);
    return SessionUsageLimitWaitPageV1Schema.parse(response.data).waits[0];
  };
  const readPending = async () => {
    const response = await listPendingQueueV2(home);
    expect(response.status).toBe(200);
    return response.data.pending ?? [];
  };
  const send = (text: string, localId = randomUUID()) => sendUserMessage({
    fixture, sessionId, text, localId, requestedAction: { v: 1, kind: 'enqueue' },
  });
  const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
    waitForApi(predicate, { context, timeoutMs: 65_000, failFast: true });
  const interrupted = 'Finish the interrupted message.';
  const queued = 'Finish the message already in the queue.';
  const next = 'Finish the message sent after the switch.';

  await send('Warm up before reaching the account limit.');
  await until('the initial Codex reply', async () => (await readSession()).latestTurnStatus === 'completed');
  const oldReset = Date.now() + (scenario === 'past-old-reset' ? 20_000 : 15 * 60_000);
  const nextReset = oldReset + 15 * 60_000;
  refusals.set(account, () => ({
    ...accountLimit('You’ve hit your usage limit.'),
    resetsAtMs: Date.now() < oldReset ? oldReset : nextReset,
  }));
  await send(interrupted);
  await until('the refused account arms the Home wait', async () => (await readWait())?.status === 'armed');
  expect(await readWait()).toMatchObject({ status: 'armed', dueAtMs: oldReset });

  const queuedId = randomUUID();
  await send(queued, queuedId);
  expect(await readPending()).toEqual(expect.arrayContaining([expect.objectContaining({ localId: queuedId })]));
  if (scenario === 'limited') {
    refusals.set(replacement, () => ({ ...accountLimit('You’ve hit your usage limit.'), resetsAtMs: nextReset }));
  }

  const credentials = { token: fixture.terminalToken, encryption: { type: 'legacy' as const, secret: fixture.accountSecret } };
  const choices = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await callMachineRpc({
    credentials, serverUrl: home.baseUrl, machineId: fixture.machineId,
    method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
    request: { sessionId }, timeoutMs: 30_000, authorization: { kind: 'session.read', sessionId },
  }));
  const qualifiedServiceId = buildQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId));
  const choice = choices.ok && choices.options.find(({ routing }) => {
    const binding = routing.bindings.bindingsByServiceId[qualifiedServiceId];
    return binding?.source === 'connected' && binding.selection === 'profile' && binding.profileId === replacement;
  });
  if (!choice) throw new Error(`The replacement account was not offered: ${JSON.stringify(choices)}`);
  const { selectedServiceId: _selectedServiceId, ...routing } = choice.routing;
  if (scenario === 'past-old-reset') {
    await until('the old account receives the continuation after its reset', () =>
      attempts.filter(attempt => attempt.profileId === account).length >= 3);
    expect(Date.now()).toBeGreaterThanOrEqual(oldReset);
    await until('the second refusal arms the next reset', async () => (await readWait())?.dueAtMs === nextReset);
    expect(await readPending()).toEqual(expect.arrayContaining([expect.objectContaining({ localId: queuedId })]));
  }
  const switched = await daemonControlPostJson({
    port: fixture.daemonPort, path: '/connected-service-auth/session/switch', controlToken: fixture.controlToken,
    body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({ sessionId, ...routing }), timeoutMs: 90_000,
  });
  expect(switched.status, JSON.stringify(switched.data)).toBe(200);
  expect(switched.data).toMatchObject({ ok: true, result: { ok: true } });
  const replacementInputs = () => attempts.filter(attempt => attempt.profileId === replacement).map(attempt => attempt.prompt.trimEnd());
  const continuation = expect.stringMatching(/(?:Continue where you left off\.?|Finish the interrupted message\.)$/);
  await until('the replacement receives input', () => replacementInputs().length > 0);
  expect(replacementInputs()[0], JSON.stringify({
    replacement: replacementInputs().map(prompt => prompt.split('\n').at(-1)),
    previous: attempts.filter(attempt => attempt.profileId === account).map(attempt => attempt.prompt.trimEnd().split('\n').at(-1)),
    switch: switched.data, wait: await readWait(), latestTurn: (await readSession()).latestTurnStatus,
  })).toEqual(continuation);
  if (scenario === 'limited') {
    await until('the new refusal arms a new reset', async () => (await readWait())?.dueAtMs === nextReset);
    expect(await readWait()).toMatchObject({ sessionId, status: 'armed', dueAtMs: nextReset });
    expect(replacementInputs(), JSON.stringify(replacementInputs().map(prompt => prompt.split('\n').at(-1)))).toEqual([continuation]);
    expect(await readPending()).toEqual(expect.arrayContaining([expect.objectContaining({ localId: queuedId })]));
    return;
  }
  await until('Home releases the old wait', async () => (await readWait())?.status === 'cleared');
  expect(await readWait()).toMatchObject({ sessionId, status: 'cleared', dueAtMs: null });
  await until('the replacement answers both waiting turns', async () =>
    replacementInputs().length >= 2 && (await readSession()).latestTurnStatus === 'completed');
  await send(next);
  await until('the replacement answers the next queued turn', async () =>
    replacementInputs().some(input => input.endsWith(next))
    && (await readSession()).latestTurnStatus === 'completed'
    && (await readPending()).length === 0);
  if (scenario !== 'past-old-reset') expect(Date.now()).toBeLessThan(oldReset);
  expect(replacementInputs(), JSON.stringify(replacementInputs().map(prompt => prompt.split('\n').at(-1)))).toEqual([
    continuation,
    expect.stringMatching(/Finish the message already in the queue\.$/),
    expect.stringMatching(/Finish the message sent after the switch\.$/),
  ]);
});
