import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { expect, it } from 'vitest';

import {
  spawnConnectedCodexSession,
  startConnectedServicesCodexDaemon,
  startFakeTokenServer,
} from '../../src/testkit/connectedServicesCodexDaemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { sendUserMessage } from '../../src/testkit/sessionUserMessage';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'codex-own-sign-in' });
const serviceId = 'happier.agent.codex/openai-codex';

it.each([
  { stateMode: 'shared', duringTurn: false },
  { stateMode: 'shared', duringTurn: true },
  { stateMode: 'isolated', duringTurn: false },
  { stateMode: 'isolated', duringTurn: true },
] as const)('switches to the computer sign-in with $stateMode state (during turn: $duringTurn)', async ({
  stateMode, duringTurn,
}) => {
  const name = `${stateMode}-${duringTurn ? 'during-turn' : 'at-rest'}`;
  const testDir = run.testDir(name);
  const ownHome = join(testDir, 'own-codex');
  await mkdir(ownHome, { recursive: true });
  await writeFile(join(ownHome, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: 'access-own', refresh_token: 'refresh-own', account_id: 'own' },
  }));
  type Turn = { accessToken: string | null; userText: string; pid: number; threadId: string };
  const turns: Turn[] = [];
  const releaseTurn = Promise.withResolvers<void>();
  const vendor = await startFakeTokenServer({
    respond: async ({ path, body }) => {
      if (path !== '/turn') return { status: 503, body: {} };
      const turn = JSON.parse(body) as Turn;
      turns.push(turn);
      if (turn.userText.endsWith('Hold the current turn.')) await releaseTurn.promise;
      return { status: 200, body: {} };
    },
  });
  let fixture: Awaited<ReturnType<typeof startConnectedServicesCodexDaemon>> | undefined;
  try {
    const running = await startConnectedServicesCodexDaemon({
      testDir, testName: name, tokenUrl: vendor.tokenUrl, accessToken: 'access-work',
      refreshToken: 'refresh-work', idToken: null, expiresAt: Date.now() + 60 * 60_000,
      daemonExtraEnv: { CODEX_HOME: ownHome },
      accountSettings: {
        connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'linked', stateMode }, byAgentId: {},
        },
      },
    });
    fixture = running;
    const spawned = await spawnConnectedCodexSession(running, randomUUID(), {
      refusedAccessTokens: { vendorUrl: new URL('/turn', vendor.tokenUrl).href, readNativeHome: true },
      persistThreadRollouts: true,
    });
    expect(spawned.status, JSON.stringify(spawned.data)).toBe(200);
    const sessionId = spawned.data.sessionId;
    if (!sessionId) throw new Error('Expected the Codex Session to start');
    const session = { baseUrl: running.serverBaseUrl, token: running.auth.token, sessionId };
    const readSession = () => fetchSessionV2(session.baseUrl, session.token, sessionId);
    const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
      waitForApi(predicate, { timeoutMs: 90_000, context });
    await waitForSessionActive({ ...session, timeoutMs: 60_000 });

    await sendUserMessage({ fixture: running, sessionId, text: 'Start on the saved account.' });
    await until('first turn finishes on the saved account', async () =>
      turns.length === 1 && (await readSession()).latestTurnStatus === 'completed');
    const incumbent = turns[0]!;
    expect(incumbent.accessToken).toBe('access-work');

    if (duringTurn) {
      await sendUserMessage({ fixture: running, sessionId, text: 'Hold the current turn.' });
      await until('current turn enters the vendor', async () =>
        turns.length === 2 && (await readSession()).latestTurnStatus === 'in_progress');
      expect(turns[1]).toMatchObject({ accessToken: 'access-work', pid: incumbent.pid, threadId: incumbent.threadId });
    }
    const switched = await daemonControlPostJson({
      port: running.daemonPort, path: '/connected-service-auth/session/switch', controlToken: running.controlToken,
      body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({
        sessionId, agentId: 'codex', bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'native' } } },
      }),
      timeoutMs: 90_000,
    });
    expect(switched.status, JSON.stringify(switched.data)).toBe(200);
    if (stateMode === 'isolated') {
      expect(switched.data).toMatchObject({ ok: true, result: { ok: false, errorCode: 'provider_state_sharing_required' } });
    } else {
      expect(switched.data).toMatchObject({ ok: true, result: { ok: true, action: 'restart_requested' } });
    }

    releaseTurn.resolve();
    await sendUserMessage({ fixture: running, sessionId, text: 'Which sign-in serves the next turn?' });
    await until('the next turn completes', async () =>
      turns.some(turn => turn.userText.endsWith('Which sign-in serves the next turn?'))
        && (await readSession()).latestTurnStatus === 'completed');
    const next = turns.find(turn => turn.userText.endsWith('Which sign-in serves the next turn?'));
    expect(next).toMatchObject({ accessToken: stateMode === 'shared' ? 'access-own' : 'access-work', threadId: incumbent.threadId });
    if (stateMode === 'shared') expect(next?.pid).not.toBe(incumbent.pid);
    else expect(next?.pid).toBe(incumbent.pid);
  } finally {
    releaseTurn.resolve();
    try {
      await fixture?.daemon.stop();
    } finally {
      try {
        await fixture?.server.stop();
      } finally {
        await vendor.stop();
      }
    }
  }
});
