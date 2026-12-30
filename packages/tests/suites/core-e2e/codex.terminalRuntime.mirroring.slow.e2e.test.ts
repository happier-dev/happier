import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createTestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchAllMessages, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const COMMAND = 'echo CODEX_TERMINAL_COMMAND';

describe('core e2e: Codex in a person\'s terminal', () => {
  it('shows what they type, the command Codex runs and its reply in the Session, which knows its Codex conversation', async () => {
    const testDir = run.testDir('codex-terminal-mirroring');
    const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
    onTestFinished(() => server.stop());
    const auth = await createTestAuth(server.baseUrl);
    const cliHome = resolve(join(testDir, 'cli-home'));
    await mkdir(cliHome, { recursive: true });
    await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'dataKey' });
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
    if (!credentials) throw new Error('Expected the sign-in of the test Account');
    // Outside the repository: the checkpoint before a turn would otherwise read this whole repository.
    const project = await createTempDirHandle({ prefix: 'happier-e2e-codex-terminal-' });
    onTestFinished(() => project.cleanup());

    const requestLogPath = resolve(join(testDir, 'codex-requests.jsonl'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
      HAPPIER_CODEX_PATH: await writeFakeCodexAppServerScript({
        dir: testDir, requestLogPath, distinctThreadStarts: true, terminalCommand: COMMAND,
      }),
    };
    // The person's own folder is where the command starts.
    delete env.HAPPIER_STACK_INVOKED_CWD;
    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const daemon = await startTestDaemon({
      testDir, happyHomeDir: cliHome, env, cliLaunchSpec: launch, requireMachineControlReady: true,
    });
    onTestFinished(() => daemon.stop());

    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const terminal = spawn(launch.command, [...launch.args, 'codex', '--happy-starting-mode', 'terminal'], {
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
    }, { timeoutMs: 90_000, failFast: true, context: `"${text}" on the screen` });

    await onScreen('CODEX TERMINAL READY');
    const typed = `TYPED_IN_TERMINAL_${randomUUID()}`;
    terminal.write(`${typed}\r`);
    await onScreen(`reply:${typed}:done`);

    const { sessions } = await fetchSessionsV2(server.baseUrl, auth.token);
    expect(sessions).toHaveLength(1);
    const sessionId = sessions[0]!.id;
    const readSession = async () => await readDecryptedSessionMetadataV2({ baseUrl: server.baseUrl, token: auth.token, sessionId, credentials });
    const { selectedSecret } = await readSession();
    if (!selectedSecret) throw new Error('Expected the key of the encrypted Session');
    let rows: string[] = [];
    await waitForApi(async () => {
      rows = (await fetchAllMessages(server.baseUrl, auth.token, sessionId))
        .map((row) => JSON.stringify(decryptDataKeyBase64(row.content.c, selectedSecret)));
      return rows.some((row) => row.includes(`reply:${typed}:done`));
    }, { timeoutMs: 60_000, context: 'the reply in the transcript' });
    const count = (...parts: string[]) => rows.filter((row) => parts.every((part) => row.includes(part))).length;
    expect({
      typed: count('"role":"user"', `"text":"${typed}"`),
      command: count('"type":"tool-call"', COMMAND),
      result: count('"type":"tool-result"', '"exitCode":0'),
      reply: count(`reply:${typed}:done`),
    }, rows.join('\n')).toEqual({ typed: 1, command: 1, result: 1, reply: 1 });

    const turn = (await readFakeCodexAppServerRequestLog(requestLogPath)).find((request) => request.method === 'turn/start');
    expect(turn?.params?.threadId).toEqual(expect.stringMatching(/^thread-/));
    await waitForApi(async () => (await readSession()).metadata.codexSessionId === turn?.params?.threadId,
      { timeoutMs: 60_000, context: 'the Session knows its Codex conversation' });
  }, 240_000);
});
