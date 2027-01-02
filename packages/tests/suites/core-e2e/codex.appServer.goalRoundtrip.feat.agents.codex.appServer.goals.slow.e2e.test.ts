import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readSessionWorkStateV1FromMetadata, SessionWorkStateGetResponseV1Schema } from '@happier-dev/protocol';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { fetchTranscriptSemanticPage } from '../../../../apps/cli/src/session/services/transcript/fetchTranscriptSemanticPage';
import { tryDecryptSessionOwnerMetadataView } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import {
  readFakeCodexAppServerRequestLog,
  startCodexAppServerRemoteHarness,
  type FakeCodexAppServerRequest,
  type StartedCodexAppServerRemoteHarness,
} from '../../src/testkit/codexAppServerRemoteHarness';
import { decryptLegacyBase64Normalized } from '../../src/testkit/decryptLegacyBase64Normalized';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { callLegacyEncryptedSessionRpc } from '../../src/testkit/sessionRpc';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { runLoggedCommand } from '../../src/testkit/process/spawnProcess';

const run = createRunDirs({ runLabel: 'core' });

async function readPublishedWorkState(harness: StartedCodexAppServerRemoteHarness) {
  const { serverBaseUrl, auth, sessionId, secret } = harness;
  const rawSession = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
  const metadata = tryDecryptSessionOwnerMetadataView({
    rawSession,
    credentials: { token: auth.token, encryption: { type: 'legacy', secret } },
    accountEncryptionMode: 'e2ee',
  });
  if (!metadata) throw new Error('Could not read the Goal Session owner metadata');
  return readSessionWorkStateV1FromMetadata(metadata);
}

async function connectUserSocket(params: Readonly<{
  baseUrl: string;
  token: string;
}>): Promise<SocketCollector> {
  const socket = createUserScopedSocketCollector(params.baseUrl, params.token);
  socket.connect();
  try {
    await waitFor(async () => socket.isConnected(), {
      timeoutMs: 15_000,
      context: 'connect user-scoped socket for Codex app-server goal e2e',
    });
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function enqueuePromptAndWaitForTranscript(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  afterSeq: number;
  requestLogPath: string;
  text: string;
}>): Promise<void> {
  const localId = `pending-${randomUUID()}`;
  const enqueue = await enqueuePendingQueueV2({
    baseUrl: params.baseUrl,
    token: params.token,
    sessionId: params.sessionId,
    localId,
    ciphertext: encryptLegacyBase64(
      {
        role: 'user',
        content: { type: 'text', text: params.text },
        localId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      },
      params.secret,
    ),
    timeoutMs: 20_000,
  });
  expect(enqueue.status).toBe(200);

  await waitForApi(async () => {
    const pending = await listPendingQueueV2({
      baseUrl: params.baseUrl,
      token: params.token,
      sessionId: params.sessionId,
      timeoutMs: 20_000,
    });
    if (pending.status !== 200) throw new Error(`Pending list returned HTTP ${pending.status}`);
    return Array.isArray(pending.data?.pending)
      && pending.data.pending.every((row) => row.localId !== localId);
  }, { timeoutMs: 45_000, context: 'Codex app-server drains seed prompt before goal RPC' });

  await waitForApi(async () => {
    const transcriptRows = await fetchMessagesSince({
      baseUrl: params.baseUrl,
      token: params.token,
      sessionId: params.sessionId,
      afterSeq: params.afterSeq,
    });
    return transcriptRows.some((row) => row.localId === localId);
  }, { timeoutMs: 45_000, context: 'Codex app-server materializes seed prompt before goal RPC' });

  await waitFor(async () => {
    const requests = await readFakeCodexAppServerRequestLog(params.requestLogPath);
    return requests.some((request) => request.method === 'turn/start');
  }, { timeoutMs: 45_000, context: 'Codex app-server starts seed prompt before goal RPC' });
}

function countLoggedRequests(
  requests: readonly FakeCodexAppServerRequest[],
  method: string,
): number {
  return requests.filter((request) => request.method === method).length;
}

async function runCliSessionAction(params: Readonly<{
  harness: StartedCodexAppServerRemoteHarness;
  testDir: string;
  actionId: string;
  input: Record<string, unknown>;
  label: string;
}>): Promise<void> {
  const env = {
    ...process.env,
    CI: '1',
    HAPPIER_VARIANT: 'dev',
    HAPPIER_HOME_DIR: params.harness.cliHome,
    HAPPIER_SERVER_URL: params.harness.serverBaseUrl,
    HAPPIER_WEBAPP_URL: params.harness.serverBaseUrl,
    HAPPIER_CODEX_PATH: params.harness.fakeAppServerPath,
    HAPPIER_CODEX_APP_SERVER_BIN: params.harness.fakeAppServerPath,
    HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '5000',
  };
  const launch = await resolveCliTestLaunchSpec({ testDir: params.testDir, env }, {
    snapshotDir: `${params.testDir}/cli-launch`,
    skipDistIntegrityCheck: true,
    skipSourceFreshnessCheck: true,
  });
  if (launch.cleanup) onTestFinished(launch.cleanup);
  await runLoggedCommand({
    command: launch.command,
    args: [
      ...launch.args,
      'session',
      'actions',
      'execute',
      params.harness.sessionId,
      params.actionId,
      '--input-json',
      JSON.stringify({ sessionId: params.harness.sessionId, ...params.input }),
      '--json',
    ],
    cwd: launch.cwd ?? repoRootDir(),
    env: { ...env, ...launch.env },
    stdoutPath: `${params.testDir}/${params.label}.stdout.log`,
    stderrPath: `${params.testDir}/${params.label}.stderr.log`,
    timeoutMs: 120_000,
  });
}

describe('core e2e: Codex app-server goal session controls', () => {
  let harness: StartedCodexAppServerRemoteHarness | null = null;

  afterEach(async () => {
    await harness?.stop().catch(() => {});
    harness = null;
  });

  it('roundtrips native goal set/get/clear through session RPC and sessionWorkStateV1 metadata', async () => {
    const testDir = run.testDir('codex-app-server-goal-roundtrip');
    harness = await startCodexAppServerRemoteHarness({
      testDir,
      runId: run.runId,
      testName: 'codex-app-server-goal-roundtrip',
      supportGoalThreadSettings: true,
    });
    const goalSession = harness;
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = goalSession;
    const baselineSeq = harness.readySession.seq ?? 0;
    const objective = `ship session goal e2e ${randomUUID()}`;

    await enqueuePromptAndWaitForTranscript({
      baseUrl: serverBaseUrl,
      token: auth.token,
      sessionId,
      secret,
      afterSeq: baselineSeq,
      requestLogPath,
      text: `start app-server thread before goal RPC ${randomUUID()}`,
    });

    const socket = await connectUserSocket({ baseUrl: serverBaseUrl, token: auth.token });
    let goalId: string | null | undefined;
    try {
      const setGoal = await callLegacyEncryptedSessionRpc({
        ui: socket,
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_GOAL_SET,
        req: { objective },
        secret,
        schema: SessionWorkStateGetResponseV1Schema,
        timeoutMs: 45_000,
      });

      goalId = setGoal.workState?.primaryItemId;
      expect(goalId).toBeTypeOf('string');
      expect(setGoal.workState).toMatchObject({
        backendId: 'codex',
        items: [
          expect.objectContaining({
            id: goalId,
            vendorRef: 'thread-started',
            kind: 'goal',
            status: 'active',
            title: objective,
          }),
        ],
      });

      const getGoal = await callLegacyEncryptedSessionRpc({
        ui: socket,
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_GOAL_GET,
        req: {},
        secret,
        schema: SessionWorkStateGetResponseV1Schema,
        timeoutMs: 45_000,
      });
      expect(getGoal.workState?.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: goalId, title: objective }),
      ]));

      await waitForApi(async () => {
        const workState = await readPublishedWorkState(goalSession);
        return workState?.items?.some((item) => item.id === goalId && item.title === objective) === true;
      }, { timeoutMs: 45_000, context: 'Codex goal metadata persisted after session.goal.set RPC' });

      const clearGoal = await callLegacyEncryptedSessionRpc({
        ui: socket,
        sessionId,
        method: SESSION_RPC_METHODS.SESSION_GOAL_CLEAR,
        req: {},
        secret,
        schema: SessionWorkStateGetResponseV1Schema,
        timeoutMs: 45_000,
      });
      expect(clearGoal.workState?.items ?? []).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ id: goalId }),
      ]));
    } finally {
      socket.close();
    }

    await waitForApi(async () => {
      const workState = await readPublishedWorkState(goalSession);
      return !(workState?.items ?? []).some((item) => item.id === goalId);
    }, { timeoutMs: 45_000, context: 'Codex goal metadata cleared after session.goal.clear RPC' });

    const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
    expect(requests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: 'thread/settings/update',
        params: expect.objectContaining({ threadId: 'thread-started', approvalsReviewer: 'user' }),
      }),
      expect.objectContaining({
        method: 'thread/goal/set',
        params: expect.objectContaining({ threadId: 'thread-started', objective }),
      }),
      expect.objectContaining({
        method: 'thread/goal/get',
        params: expect.objectContaining({ threadId: 'thread-started' }),
      }),
      expect.objectContaining({
        method: 'thread/goal/clear',
        params: expect.objectContaining({ threadId: 'thread-started' }),
      }),
    ]));
  }, 240_000);

  it('stores the autonomous turn that starts before resume replies, then takes the waiting input once', async () => {
    const testDir = run.testDir('codex-app-server-goal-before-resume');
    const resumeGoalUntilFile = join(testDir, 'finish-goal');
    harness = await startCodexAppServerRemoteHarness({
      testDir,
      runId: run.runId,
      testName: 'codex-app-server-goal-before-resume',
      resumeGoalUntilFile,
    });
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = harness;
    const connection = { baseUrl: serverBaseUrl, token: auth.token, sessionId };
    await enqueuePromptAndWaitForTranscript({
      ...connection, secret, afterSeq: 0, requestLogPath, text: 'open the native goal thread',
    });
    const socket = await connectUserSocket(connection);
    const goal = await callLegacyEncryptedSessionRpc({
      ui: socket,
      sessionId,
      method: SESSION_RPC_METHODS.SESSION_GOAL_SET,
      req: { objective: 'continue after the computer restarts' },
      secret,
      schema: SessionWorkStateGetResponseV1Schema,
      timeoutMs: 45_000,
    }).finally(() => socket.close());
    expect(goal.workState?.items).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'active' })]));

    await harness.stopRuntime();
    const before = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
    const localId = randomUUID();
    const waitingText = 'person waiting for resumed goal';
    const queued = await enqueuePendingQueueV2({
      ...connection,
      localId,
      ciphertext: encryptLegacyBase64({
        role: 'user', content: { type: 'text', text: waitingText }, localId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      }, secret),
      timeoutMs: 20_000,
    });
    expect(queued.status).toBe(200);
    await harness.resumeSession('thread-started');
    const readTranscript = async () => (await fetchMessagesSince({ ...connection, afterSeq: before.seq ?? 0 }))
      .map(row => decryptLegacyBase64Normalized(row.content.c, secret))
      .map(record => JSON.stringify(record));
    const readWaitingSends = async () => (await readFakeCodexAppServerRequestLog(requestLogPath))
      .filter(request => request.method === 'turn/start' && JSON.stringify(request.params).includes(waitingText));
    const findWaitingAnswer = (rows: string[]) => rows.findIndex(row =>
      row.includes('reply:') && row.includes(waitingText) && row.includes(':done'));

    try {
      await waitForApi(async () => (await readTranscript()).some(row => row.includes('goal-output-before-resume-answer')), {
        timeoutMs: 45_000, context: 'Home stores the autonomous output sent before thread/resume replied',
      });
      const pending = await listPendingQueueV2({ ...connection, timeoutMs: 20_000 });
      expect(pending.status).toBe(200);
      expect(pending.data?.pending).toEqual(expect.arrayContaining([expect.objectContaining({ localId })]));
      expect(await readWaitingSends()).toHaveLength(0);
    } finally {
      await writeFile(resumeGoalUntilFile, '');
    }

    try {
      await waitForApi(async () => findWaitingAnswer(await readTranscript()) >= 0, {
        timeoutMs: 45_000, context: 'Home stores the reply to the waiting input',
      });
    } catch (error) {
      const pending = await listPendingQueueV2({ ...connection, timeoutMs: 20_000 });
      const methods = (await readFakeCodexAppServerRequestLog(requestLogPath)).map(request => request.method);
      throw new Error(JSON.stringify({
        waitingSends: (await readWaitingSends()).length,
        waitingInputs: pending.data?.pending?.filter(row => row.localId === localId),
        methods,
        transcript: await readTranscript(),
      }), { cause: error });
    }
    const rows = await readTranscript();
    const goalAnswer = rows.findIndex(row => row.includes('final-autonomous-goal-answer'));
    const waitingAnswer = findWaitingAnswer(rows);
    expect(rows.some(row => row.includes('goal-tool-output'))).toBe(true);
    const transcript = await runWithServerHttpBaseUrl(serverBaseUrl, () => fetchTranscriptSemanticPage({
      token: auth.token,
      sessionId,
      contentContext: { mode: 'e2ee', ctx: { encryptionVariant: 'legacy', encryptionKey: secret } },
      direction: 'after',
      cursor: String(before.seq ?? 0),
      limit: 100,
      rawPageLimit: 100,
      maxRawRowsToScan: 100,
      scope: 'all',
      mode: 'events',
      includeTools: true,
      includeRaw: true,
      includeStructuredPayload: true,
      includeToolOutput: true,
    }));
    expect(JSON.stringify(transcript.items)).toContain('result-from-resumed-goal');
    expect(goalAnswer).toBeGreaterThanOrEqual(0);
    expect(waitingAnswer).toBeGreaterThan(goalAnswer);
    expect(await readWaitingSends()).toHaveLength(1);
  }, 300_000);

  it('mutates inactive native goal controls without starting a continuation turn', async () => {
    const testDir = run.testDir('codex-app-server-inactive-goal-controls');
    harness = await startCodexAppServerRemoteHarness({
      testDir,
      runId: run.runId,
      testName: 'codex-app-server-inactive-goal-controls',
      supportGoalThreadSettings: true,
      goalSetBehavior: 'nativePartial',
    });
    const goalSession = harness;
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = goalSession;
    const baselineSeq = harness.readySession.seq ?? 0;
    const objective = `inactive control goal ${randomUUID()}`;

    await enqueuePromptAndWaitForTranscript({
      baseUrl: serverBaseUrl,
      token: auth.token,
      sessionId,
      secret,
      afterSeq: baselineSeq,
      requestLogPath,
      text: `start app-server thread before inactive goal action ${randomUUID()}`,
    });

    const socket = await connectUserSocket({ baseUrl: serverBaseUrl, token: auth.token });
    const setGoal = await callLegacyEncryptedSessionRpc({
      ui: socket,
      sessionId,
      method: SESSION_RPC_METHODS.SESSION_GOAL_SET,
      req: { objective, tokenBudget: 7000 },
      secret,
      schema: SessionWorkStateGetResponseV1Schema,
      timeoutMs: 45_000,
    }).finally(() => socket.close());
    const goalId = setGoal.workState?.primaryItemId;
    expect(goalId).toBeTypeOf('string');

    const beforeInactiveControls = await readFakeCodexAppServerRequestLog(requestLogPath);
    const turnStartsBeforeInactiveControls = countLoggedRequests(beforeInactiveControls, 'turn/start');
    const resumesBeforeInactiveControls = countLoggedRequests(beforeInactiveControls, 'thread/resume');

    await harness.stopSession();

    await runCliSessionAction({
      harness,
      testDir,
      actionId: 'session.goal.set',
      input: { status: 'paused' },
      label: 'pause-inactive-goal',
    });

    await waitForApi(async () => {
      const workState = await readPublishedWorkState(goalSession);
      return workState?.items?.some((item) => item.id === goalId && item.status === 'paused') === true;
    }, { timeoutMs: 45_000, context: 'inactive session.goal.set status-only persists paused Codex goal metadata' });

    await runCliSessionAction({
      harness,
      testDir,
      actionId: 'session.goal.clear',
      input: {},
      label: 'clear-inactive-goal',
    });

    await waitForApi(async () => {
      const workState = await readPublishedWorkState(goalSession);
      return !(workState?.items ?? []).some((item) => item.id === goalId);
    }, { timeoutMs: 45_000, context: 'inactive session.goal.clear removes persisted Codex goal metadata' });

    const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
    const inactiveControlRequests = requests.slice(beforeInactiveControls.length);
    expect(inactiveControlRequests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: 'thread/goal/set',
        params: expect.objectContaining({
          threadId: 'thread-started',
          status: 'paused',
        }),
      }),
      expect.objectContaining({
        method: 'thread/goal/clear',
        params: expect.objectContaining({
          threadId: 'thread-started',
        }),
      }),
    ]));
    expect(countLoggedRequests(requests, 'turn/start')).toBe(turnStartsBeforeInactiveControls);
    expect(countLoggedRequests(requests, 'thread/resume')).toBe(resumesBeforeInactiveControls);
  }, 300_000);
});
