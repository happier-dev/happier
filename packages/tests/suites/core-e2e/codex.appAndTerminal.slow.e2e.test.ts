import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  buildTrustedHostSessionInputAdmissionV1,
  SESSION_INPUT_REQUEST_META_KEY,
  SESSION_MESSAGE_PROVENANCE_META_KEY,
  type PendingRequestedActionV1,
} from '@happier-dev/protocol';
import {
  SESSION_PERMISSION_RESPOND_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createTestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

type Cleanup = (close: () => unknown) => void;

/** One Home and one computer on it with Codex. */
async function startComputerWithCodex(cleanup: Cleanup) {
  const testDir = run.testDir('codex-app-and-terminal');
  const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
  cleanup(() => server.stop());
  const auth = await createTestAuth(server.baseUrl);
  const cliHome = resolve(join(testDir, 'cli-home'));
  await mkdir(cliHome, { recursive: true });
  await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'dataKey' });
  const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
  if (!credentials) throw new Error('Expected the sign-in of the test Account');
  // Outside the repository: the checkpoint before a turn would otherwise read this whole repository.
  const project = await createTempDirHandle({ prefix: 'happier-e2e-codex-app-terminal-' });
  cleanup(() => project.cleanup());

  const requestLogPath = resolve(join(testDir, 'codex-requests.jsonl'));
  const turnMayEnd = resolve(join(testDir, 'turn-may-end'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    HAPPIER_VARIANT: 'dev',
    HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_HOME_DIR: cliHome,
    HAPPIER_SERVER_URL: server.baseUrl,
    HAPPIER_WEBAPP_URL: server.baseUrl,
    HAPPIER_CODEX_PATH: await writeFakeCodexAppServerScript({
      dir: testDir, requestLogPath, distinctThreadStarts: true, terminalCommand: 'echo ok',
      holdTurn: { text: 'KEEPS_WORKING', untilFile: turnMayEnd },
      askPermission: { text: 'ASKS_FIRST', command: 'print-sample' },
    }),
  };
  delete env.HAPPIER_STACK_INVOKED_CWD;
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  const daemon = await startTestDaemon({
    testDir, happyHomeDir: cliHome, env, cliLaunchSpec: launch, requireMachineControlReady: true,
  });
  cleanup(() => daemon.stop());

  return { server, auth, credentials, project, env, launch, daemon, turnMayEnd,
    codexLog: async () => await readFakeCodexAppServerRequestLog(requestLogPath) };
}

/** A Codex Session started from the App, with what a person can do with it. */
async function startCodexSession(computer: Awaited<ReturnType<typeof startComputerWithCodex>>) {
  const { server, auth, credentials, project, env, launch, daemon } = computer;
  const started = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
    port: daemon.state.httpPort, path: '/spawn-session', controlToken: daemon.state.controlToken,
    body: { directory: project.path, backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, terminal: { mode: 'plain' } },
  });
  expect(started.status, JSON.stringify(started.data)).toBe(200);
  const sessionId = started.data.sessionId!;
  const { selectedSecret } = await readDecryptedSessionMetadataV2({ baseUrl: server.baseUrl, token: auth.token, sessionId, credentials });
  if (!selectedSecret) throw new Error('Expected the key of the encrypted Session');

  const appAdmission = buildTrustedHostSessionInputAdmissionV1('ui');
  const sendFromApp = async (text: string, kind: Extract<PendingRequestedActionV1, { v: 1 }>['kind']) => {
    const localId = randomUUID();
    const sent = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl, token: auth.token, sessionId, localId, messageRole: 'user',
      requestedAction: { v: 1, kind } as PendingRequestedActionV1,
      ciphertext: encryptDataKeyBase64({
        role: 'user', content: { type: 'text', text }, localId,
        meta: {
          source: 'ui', sentFrom: 'e2e',
          [SESSION_MESSAGE_PROVENANCE_META_KEY]: appAdmission.provenance,
          [SESSION_INPUT_REQUEST_META_KEY]: appAdmission.request,
        },
      }, selectedSecret),
    });
    expect(sent.status, JSON.stringify(sent.data)).toBe(200);
    return localId;
  };
  const openTerminal = async () => {
    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const pty = spawn(launch.command, [...launch.args, 'attach', sessionId], {
      cwd: project.path, name: 'xterm-256color', cols: 120, rows: 40,
      env: Object.fromEntries(Object.entries({ ...env, ...launch.env, PWD: project.path })
        .filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let ended = false;
    pty.onData((chunk) => { screen += chunk; });
    pty.onExit(() => { ended = true; });
    onTestFinished(async () => {
      if (!ended) pty.kill();
      await waitFor(() => ended, { timeoutMs: 20_000, context: 'the terminal ends' });
    });
    const onScreen = async (text: string) => await waitFor(() => {
      if (ended) throw new Error(`The terminal ended: ${screen.slice(-1_000)}`);
      return screen.includes(text);
    }, { timeoutMs: 60_000, failFast: true, context: `"${text}" on the screen` });
    return { onScreen, ended: () => ended, write: (text: string) => pty.write(text) };
  };
  /** The messages as a person's device reads them. */
  const transcript = async () => (await fetchAllMessages(server.baseUrl, auth.token, sessionId))
    .map((row) => JSON.stringify(decryptDataKeyBase64(row.content.c, selectedSecret)));
  return { sessionId, sendFromApp, openTerminal, transcript };
}

describe('core e2e: one Codex conversation in the App and in a terminal', () => {
  let computer: Awaited<ReturnType<typeof startComputerWithCodex>>;
  const closing: (() => unknown)[] = [];
  beforeAll(async () => { computer = await startComputerWithCodex((close) => closing.push(close)); }, 240_000);
  afterAll(async () => { for (const close of closing.reverse()) await close(); });

  it('goes on in the terminal and back; messages from the App wait for the running turn and reach Codex once, in order', async () => {
    const { server, auth, turnMayEnd, codexLog } = computer;
    const { sessionId, sendFromApp, openTerminal, transcript } = await startCodexSession(computer);
    const words = ['APP_FIRST_KEEPS_WORKING', 'APP_WAITING', 'TERMINAL_KEEPS_WORKING', 'APP_DURING_TERMINAL', 'APP_AFTER_TERMINAL'];
    /** What Codex was asked to do, in its own order. */
    const turns = async () => (await codexLog())
      .filter((request) => request.method === 'turn/start' || request.method === 'turn/steer')
      .map(({ method, params }) => ({ method, threadId: params?.threadId, text: words.find((word) => JSON.stringify(params?.input).includes(word)) }))
      .filter((turn) => turn.text);
    const waitForTurn = async (text: string) => await waitFor(async () => (await turns()).some((turn) => turn.text === text),
      { timeoutMs: 60_000, context: `Codex gets ${text}` });
    const expectStillWaiting = async (localId: string, text: string) => {
      await new Promise((done) => setTimeout(done, 2_000));
      const pending = await listPendingQueueV2({ baseUrl: server.baseUrl, token: auth.token, sessionId });
      expect(pending.data.pending).toEqual(expect.arrayContaining([expect.objectContaining({ localId, status: 'queued' })]));
      expect((await turns()).map((turn) => turn.text)).not.toContain(text);
    };
    const mayEnd = async () => await writeFile(turnMayEnd, 'yes');

    // In the App: a turn is running and one more message waits.
    await sendFromApp(words[0]!, 'send_now');
    await waitForTurn(words[0]!);
    const waiting = await sendFromApp(words[1]!, 'enqueue');

    // The person goes to the computer. Neither the running turn nor the waiting message is in the way.
    const terminal = await openTerminal();
    await terminal.onScreen('CODEX TERMINAL READY');
    await expectStillWaiting(waiting, words[1]!);
    await mayEnd();
    await terminal.onScreen(`reply:${words[1]}:done`);

    // Codex works on what was typed in the terminal; the App's message waits for that turn too.
    await rm(turnMayEnd);
    terminal.write(`${words[2]}\r`);
    await waitForTurn(words[2]!);
    const duringTerminal = await sendFromApp(words[3]!, 'enqueue');
    await expectStillWaiting(duringTerminal, words[3]!);
    await mayEnd();
    await terminal.onScreen(`reply:${words[3]}:done`);

    // The person leaves the terminal and goes on in the App.
    terminal.write('\x03');
    await waitFor(() => terminal.ended(), { timeoutMs: 30_000, context: 'Codex in the terminal ends' });
    await sendFromApp(words[4]!, 'send_now');
    let rows: string[] = [];
    await waitForApi(async () => {
      rows = await transcript();
      return rows.some((row) => row.includes(`reply:${words[4]}:done`));
    }, { timeoutMs: 60_000, context: 'the reply after the terminal' });
    expect((await fetchSessionV2(server.baseUrl, auth.token, sessionId)).active).toBe(true);

    const asked = await turns();
    expect(asked.map(({ method, text }) => ({ method, text }))).toEqual(words.map((text) => ({ method: 'turn/start', text })));
    expect(new Set(asked.map((turn) => turn.threadId)).size).toBe(1);
    const spoken = (part: string, end = '') => rows.filter((row) => row.includes(part))
      .map((row) => words.find((word) => row.includes(`${word}${end}`)));
    expect({ asked: spoken('"role":"user"'), answered: spoken('"type":"message"', ':done') }, rows.join('\n'))
      .toEqual({ asked: words, answered: words });
  }, 120_000);

  it('answers in the App what Codex asks while the terminal is open: allowed runs once, denied does not run, and the turn goes on', async () => {
    const { server, auth, codexLog } = computer;
    const { sessionId, sendFromApp, openTerminal, transcript } = await startCodexSession(computer);
    const app = await connectUiPersonActionClient({ serverUrl: server.baseUrl, accountSecret: auth.accountSigningSeed });
    onTestFinished(() => app.close());
    const person = () => ({
      surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
      serverId: app.serverId, actionRequestId: randomUUID(), defaultSessionId: sessionId,
    });
    const openInApp = async () => {
      const status = await app.execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, person());
      if (!status.ok) throw new Error(`Session status refused: ${status.errorCode}`);
      return SessionStatusResultSchema.parse(status.result).pendingRequests ?? [];
    };
    const terminal = await openTerminal();
    await terminal.onScreen('CODEX TERMINAL READY');

    const answerInApp = async (nth: number, text: string, decision: 'allow' | 'deny') => {
      await terminal.onScreen(`PERMISSION ${nth} OPEN`);
      await waitFor(async () => (await openInApp()).length > 0, { timeoutMs: 60_000, context: `the App shows the request of ${text}` });
      const open = await openInApp();
      expect(open).toEqual([expect.objectContaining({ kind: 'permission' })]);
      const { requestId, turnId } = open[0]!;
      const answered = await app.executeConfirmed(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, { sessionId, requestId, turnId, decision }, person());
      expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
      await terminal.onScreen(`PERMISSION ${nth} CLOSED`);
      await terminal.onScreen(`reply:${text}:done`);
      await waitFor(async () => (await openInApp()).length === 0, { timeoutMs: 60_000, context: `the request of ${text} is gone in the App` });
    };
    await sendFromApp('APP_ASKS_FIRST', 'send_now');
    await answerInApp(0, 'APP_ASKS_FIRST', 'allow');
    terminal.write('TERMINAL_ASKS_FIRST\r');
    await answerInApp(1, 'TERMINAL_ASKS_FIRST', 'allow');
    terminal.write('TERMINAL_ASKS_FIRST_AGAIN\r');
    await answerInApp(2, 'TERMINAL_ASKS_FIRST_AGAIN', 'deny');

    await waitForApi(async () => (await transcript()).some((row) => row.includes('reply:TERMINAL_ASKS_FIRST_AGAIN:done')),
      { timeoutMs: 60_000, context: 'the reply after the denied command' });
    expect((await codexLog()).filter((entry) => entry.method === 'permission/answer').map((entry) => entry.params)).toEqual([
      { requestId: 0, answer: { decision: 'accept' } },
      { requestId: 1, answer: { decision: 'accept' } },
      { requestId: 2, answer: { decision: 'decline' } },
    ]);
    const results = (await transcript()).map((row) => JSON.parse(row).content?.data)
      .filter((data) => data?.type === 'tool-result' && data.output.command === 'print-sample');
    expect(results.map((data) => data.output.status)).toEqual(['completed', 'completed', 'declined']);
  }, 120_000);
});
