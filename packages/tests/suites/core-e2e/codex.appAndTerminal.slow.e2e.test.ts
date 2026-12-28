import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  buildTrustedHostSessionInputAdmissionV1,
  SESSION_INPUT_REQUEST_META_KEY,
  SESSION_MESSAGE_PROVENANCE_META_KEY,
  type PendingRequestedActionV1,
} from '@happier-dev/protocol';
import { describe, expect, it, onTestFinished } from 'vitest';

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

describe('core e2e: one Codex conversation in the App and in a terminal', () => {
  it('goes on in the terminal and back; messages from the App wait for the running turn and reach Codex once, in order', async () => {
    const testDir = run.testDir('codex-app-and-terminal');
    const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    onTestFinished(() => server.stop());
    const auth = await createTestAuth(server.baseUrl);
    const cliHome = resolve(join(testDir, 'cli-home'));
    await mkdir(cliHome, { recursive: true });
    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'dataKey' });
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
    if (!credentials) throw new Error('Expected the sign-in of the test Account');
    // Outside the repository: the checkpoint before a turn would otherwise read this whole repository.
    const project = await createTempDirHandle({ prefix: 'happier-e2e-codex-app-terminal-' });
    onTestFinished(() => project.cleanup());

    const requestLogPath = resolve(join(testDir, 'codex-requests.jsonl'));
    const appTurnMayEnd = resolve(join(testDir, 'app-turn-may-end'));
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
        holdTurn: { text: 'KEEPS_WORKING', untilFile: appTurnMayEnd },
      }),
    };
    delete env.HAPPIER_STACK_INVOKED_CWD;
    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const daemon = await startTestDaemon({
      testDir, happyHomeDir: cliHome, env, cliLaunchSpec: launch, requireMachineControlReady: true,
    });
    onTestFinished(() => daemon.stop());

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
    const words = ['APP_FIRST_KEEPS_WORKING', 'APP_WAITING', 'TERMINAL_KEEPS_WORKING', 'APP_DURING_TERMINAL', 'APP_AFTER_TERMINAL'];
    /** What Codex was asked to do, in its own order. */
    const turns = async () => (await readFakeCodexAppServerRequestLog(requestLogPath))
      .filter((request) => request.method === 'turn/start' || request.method === 'turn/steer')
      .map(({ method, params }) => ({ method, threadId: params?.threadId, text: words.find((word) => JSON.stringify(params?.input).includes(word)) }));
    const waitForTurn = async (text: string) => await waitFor(async () => (await turns()).some((turn) => turn.text === text),
      { timeoutMs: 60_000, context: `Codex gets ${text}` });
    const expectStillWaiting = async (localId: string, text: string) => {
      await new Promise((done) => setTimeout(done, 2_000));
      const pending = await listPendingQueueV2({ baseUrl: server.baseUrl, token: auth.token, sessionId });
      expect(pending.data.pending).toEqual(expect.arrayContaining([expect.objectContaining({ localId, status: 'queued' })]));
      expect((await turns()).map((turn) => turn.text)).not.toContain(text);
    };
    const mayEnd = async () => await writeFile(appTurnMayEnd, 'yes');

    // In the App: a turn is running and one more message waits.
    await sendFromApp(words[0]!, 'send_now');
    await waitForTurn(words[0]!);
    const waiting = await sendFromApp(words[1]!, 'enqueue');

    // The person goes to the computer. Neither the running turn nor the waiting message is in the way.
    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const terminal = spawn(launch.command, [...launch.args, 'attach', sessionId], {
      cwd: project.path, name: 'xterm-256color', cols: 120, rows: 40,
      env: Object.fromEntries(Object.entries({ ...env, ...launch.env, PWD: project.path })
        .filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let ended = false;
    terminal.onData((chunk) => { screen += chunk; });
    terminal.onExit(() => { ended = true; });
    onTestFinished(async () => {
      if (!ended) terminal.kill();
      await waitFor(() => ended, { timeoutMs: 20_000, context: 'the terminal ends' });
    });
    const onScreen = async (text: string) => await waitFor(() => {
      if (ended) throw new Error(`The terminal ended: ${screen.slice(-1_000)}`);
      return screen.includes(text);
    }, { timeoutMs: 60_000, failFast: true, context: `"${text}" on the screen` });
    await onScreen('CODEX TERMINAL READY');
    await expectStillWaiting(waiting, words[1]!);
    await mayEnd();
    await onScreen(`reply:${words[1]}:done`);

    // Codex works on what was typed in the terminal; the App's message waits for that turn too.
    await rm(appTurnMayEnd);
    terminal.write(`${words[2]}\r`);
    await waitForTurn(words[2]!);
    const duringTerminal = await sendFromApp(words[3]!, 'enqueue');
    await expectStillWaiting(duringTerminal, words[3]!);
    await mayEnd();
    await onScreen(`reply:${words[3]}:done`);

    // The person leaves the terminal and goes on in the App.
    terminal.write('\x03');
    await waitFor(() => ended, { timeoutMs: 30_000, context: 'Codex in the terminal ends' });
    await sendFromApp(words[4]!, 'send_now');
    let rows: string[] = [];
    await waitForApi(async () => {
      rows = (await fetchAllMessages(server.baseUrl, auth.token, sessionId))
        .map((row) => JSON.stringify(decryptDataKeyBase64(row.content.c, selectedSecret)));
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
  }, 240_000);
});
