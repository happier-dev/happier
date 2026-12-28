import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { decryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import {
  spawnConnectedCodexGroupSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
} from '../../src/testkit/connectedServicesCodexDaemon';
import {
  createConnectedServiceProfile,
  createQualifiedConnectedAccountGroup,
  fetchQualifiedConnectedAccountGroup,
  readRuntimeAuthRecoveryIntent,
} from '../../src/testkit/connectedServicesRecovery';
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
const refusals = new Map<string, () => NativeTurnError>();

let vendor: Awaited<ReturnType<typeof startFakeTokenServer>>;
let fixture: Awaited<ReturnType<typeof startConnectedServicesCodexDaemon>>;
const features = {
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
  HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED: '1',
};

beforeAll(async () => {
  vendor = await startFakeTokenServer({
    respond: ({ path, body }) => {
      // Usage reads never provide a snapshot. Inference still knows what
      // each sign-in can serve at the moment it receives the message.
      if (path !== '/turn') return { status: 503, body: {} };
      const { accessToken, prompt } = JSON.parse(body) as { accessToken: string | null; prompt: string };
      if (!accessToken?.startsWith('access-')) return { status: 401, body: {} };
      const profileId = accessToken.slice('access-'.length);
      attempts.push({ profileId, prompt });
      const refusal = refusals.get(profileId);
      return refusal ? { status: 429, body: refusal() } : { status: 200, body: {} };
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
      await vendor?.stop();
    }
  }
});

async function startPool(groupId: string) {
  const members = [`${groupId}-work`, `${groupId}-backup`, `${groupId}-last`] as const;
  for (const profileId of members) {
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
    memberConnectedAccountIds: members,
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
  const readIntents = () => Promise.all(members.map(profileId =>
    readRuntimeAuthRecoveryIntent({ fixture, sessionId, serviceId, profileId, groupId })));
  const tell = async (text: string) => {
    const start = attempts.length;
    await sendUserMessage({ fixture, sessionId, text });
    return () => attempts.slice(start).filter(attempt => members.some(id => id === attempt.profileId));
  };
  return {
    members, tell, readSession, readIntents, hasCompletedReply,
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
    for (const profileId of pool.members) refusals.set(profileId, () => accountLimit(message));
    const exhausted = await pool.tell('Ask each connected sign-in once.');
    await waitForApi(async () => exhausted().length >= 3 && (await pool.readIntents()).some(
      intent => intent?.status === 'waiting' && ['awaiting_limit_reset', 'no_eligible_member', 'pool_used_up'].includes(String(intent.lastError)),
    ), { timeoutMs: 120_000, context: 'all three sign-ins refuse once and the original message waits' });
    expect(exhausted().map(attempt => attempt.profileId).toSorted()).toEqual([...pool.members].toSorted());
  }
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
