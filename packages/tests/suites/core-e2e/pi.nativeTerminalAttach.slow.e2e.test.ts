import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { expect, it, onTestFinished } from 'vitest';

import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createTestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchAllMessages, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it.skipIf(process.platform === 'win32')('returns a terminal-started Pi to its original window using happier attach after an App turn', async () => {
  const testDir = run.testDir('pi-native-terminal-attach');
  const project = await createTempDirHandle({ prefix: 'happier-e2e-pi-terminal-' });
  onTestFinished(() => project.cleanup());
  const server = await startServerLight({ testDir, dbProvider: 'sqlite' });
  onTestFinished(() => server.stop());
  const auth = await createTestAuth(server.baseUrl);
  const cliHome = join(testDir, 'cli-home');
  const home = join(testDir, 'home');
  const piAgentDir = join(home, '.pi', 'agent');
  const modelExtension = join(testDir, 'model.mjs');
  await mkdir(piAgentDir, { recursive: true });
  await mkdir(cliHome, { recursive: true });
  await seedCliAuthForTestAccount({ cliHome, serverUrl: server.baseUrl, auth, mode: 'dataKey' });
  await upsertEncryptedAccountSettingsV2({
    baseUrl: server.baseUrl, token: auth.token,
    material: { type: 'dataKey', machineKey: auth.accountMachineKey },
    settings: { piNativeTerminalEnabled: true, piAgentDir },
  });
  const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
  if (!credentials) throw new Error('Expected the test Account credentials');

  const prompts: string[] = [];
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const request = JSON.parse(body);
    const user = request.messages.findLast((message: { role: string }) => message.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : user?.content.find((part: { type: string }) => part.type === 'text')?.text;
    prompts.push(text);
    const frames = [
      { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', model: 'fixture',
        content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `Pi Answer ${prompts.length}` } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  onTestFinished(() => { model.closeAllConnections(); return new Promise<void>((resolve, reject) => model.close(error => error ? reject(error) : resolve())); });
  const address = model.address();
  if (!address || typeof address === 'string') throw new Error('Fixture model must listen on loopback');
  await writeFile(join(piAgentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture' }));
  await writeFile(modelExtension, `export default pi => {
  pi.on('session_start', (_, ctx) => {
    if (ctx.hasUI) ctx.ui.notify('Pi fixture terminal ready', 'info');
  });
  pi.registerProvider('fixture', {
    baseUrl: 'http://127.0.0.1:${address.port}', apiKey: 'fixture', api: 'anthropic-messages',
    models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 1000 }]
  });
  };`);

  const root = repoRootDir();
  const piCli = [
    join(root, 'packages/plugins/pi/node_modules/pi-coding-agent-180/dist/bundle/cli.js'),
    join(root, 'node_modules/pi-coding-agent-180/dist/bundle/cli.js'),
  ].find(existsSync);
  if (!piCli) throw new Error('The Pi 1.8.0 fixture entry point is missing.');
  // Replace only executable discovery. Keep the real Pi PID in both launch modes.
  const piExecutable = join(testDir, 'pi');
  const shellArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const argv = [process.execPath, piCli, '--extension', modelExtension, '--provider', 'fixture', '--model', 'fixture'];
  await writeFile(piExecutable, `#!/bin/sh\nexec ${argv.map(shellArgument).join(' ')} "$@"\n`, { mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: piAgentDir, PI_OFFLINE: '1',
    CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: server.baseUrl, HAPPIER_WEBAPP_URL: server.baseUrl,
    HAPPIER_PI_PATH: piExecutable,
  };
  delete env.HAPPIER_STACK_INVOKED_CWD;
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  const daemon = await startTestDaemon({
    testDir, happyHomeDir: cliHome, env, cliLaunchSpec: launch, requireMachineControlReady: true,
  });
  onTestFinished(() => daemon.stop());

  const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
  const terminalEnv = Object.fromEntries(Object.entries({ ...env, ...launch.env, PWD: project.path })
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const terminal = spawn(launch.command, [...launch.args, 'pi'], {
    cwd: project.path, name: 'xterm-256color', cols: 120, rows: 40, env: terminalEnv,
  });
  let screen = '';
  let ended = false;
  terminal.onData(chunk => { screen += stripVTControlCharacters(chunk); });
  terminal.onExit(() => { ended = true; });
  onTestFinished(async () => {
    if (!ended) terminal.kill();
    await waitFor(() => ended, { timeoutMs: 20_000, context: 'the original Pi terminal ends' });
  });
  const onScreen = async (label: string) => await waitFor(() => {
    if (ended) throw new Error(`The Pi terminal ended: ${screen.slice(-1_500)}`);
    return screen.includes(label);
  }, { timeoutMs: 60_000, failFast: true, context: `"${label}" on the original screen` }).catch((error: unknown) => {
    throw new Error(screen.slice(-1_500), { cause: error });
  });

  await onScreen('Pi fixture terminal ready');
  terminal.write('First terminal turn\r');
  await onScreen('Pi Answer 1');

  const { sessions } = await fetchSessionsV2(server.baseUrl, auth.token);
  expect(sessions).toHaveLength(1);
  const sessionId = sessions[0]!.id;
  const { selectedSecret, metadata } = await readDecryptedSessionMetadataV2({
    baseUrl: server.baseUrl, token: auth.token, sessionId, credentials,
  });
  if (!selectedSecret) throw new Error('Expected the key of the encrypted Session');

  const app = await connectUiPersonActionClient({ serverUrl: server.baseUrl, accountSecret: auth.accountSigningSeed });
  onTestFinished(() => app.close());
  const machineId = metadata.machineId;
  if (typeof machineId !== 'string') throw new Error('Expected the Session to publish its Machine');
  await waitFor(() => app.isAccountReady() && app.isMachineControlReady(machineId),
    { timeoutMs: 60_000, context: 'the App sees the Session Machine online' });
  const localId = randomUUID();
  const sent = await app.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
    sessionId, localId, message: 'App turn', requestedAction: { v: 1, kind: 'send_now' }, reply: 'none',
  }, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: app.serverId, actionRequestId: localId, defaultSessionId: sessionId,
  });
  expect(sent.ok, JSON.stringify(sent)).toBe(true);
  const transcriptHas = async (answer: string) => await waitForApi(async () => {
    const rows = await fetchAllMessages(server.baseUrl, auth.token, sessionId);
    return rows.some(row => JSON.stringify(decryptDataKeyBase64(row.content.c, selectedSecret)).includes(answer));
  }, { timeoutMs: 60_000, context: `${answer} reaches the same Happier transcript` });
  await transcriptHas('Pi Answer 2');

  const screenBeforeAttach = screen.length;
  const attach = await promisify(execFile)(launch.command, [...launch.args, 'attach', sessionId], {
    cwd: project.path, env: terminalEnv,
  }).then(
    result => ({ code: 0, output: result.stdout + result.stderr }),
    error => ({ code: error.code, output: String(error.stdout) + String(error.stderr) }),
  );
  expect(attach.code, attach.output).toBe(0);
  // The restored editor must have finished rendering the resumed history before typing.
  await waitFor(() => {
    const restoredScreen = screen.slice(screenBeforeAttach);
    return restoredScreen.includes('Pi fixture terminal ready') && restoredScreen.includes('Pi Answer 2');
  }, { timeoutMs: 60_000, context: 'the restored Pi terminal renders the App turn' });
  terminal.write('Final terminal turn');
  await onScreen('Final terminal turn');
  terminal.write('\r');
  await waitFor(() => prompts.length >= 3, {
    timeoutMs: 60_000, context: 'a third model request from the original terminal',
  }).catch((error: unknown) => {
    throw new Error(JSON.stringify({ prompts, screen: screen.slice(-1_500) }), { cause: error });
  });
  await transcriptHas('Pi Answer 3');
  expect(prompts).toEqual(['First terminal turn', expect.stringContaining('App turn'), 'Final terminal turn']);
  expect((await fetchSessionsV2(server.baseUrl, auth.token)).sessions.map(session => session.id)).toEqual([sessionId]);
});
