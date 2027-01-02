import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it.runIf(process.platform === 'linux')('reopens the same native Codex thread before and after a daemon restart and uses the changed MCP selection', async () => {
  const testDir = run.testDir('codex-app-server-native-resume');
  const requestLogPath = join(testDir, 'native-requests.jsonl');
  const codexHome = join(testDir, 'codex-home');
  await mkdir(codexHome, { recursive: true });
  const nativeExecutable = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath, persistThreadRollouts: true });
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('codex-native-resume');
  const machine = await fixture.enrollDaemon(account, { env: {
    CODEX_HOME: codexHome, HAPPIER_CODEX_PATH: nativeExecutable,
    HAPPIER_CODEX_APP_SERVER_BIN: nativeExecutable, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  } });
  const spawn = await account.execute('session.spawn_new', {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
  });
  expect(spawn).toMatchObject({ ok: true });
  if (!spawn.ok) throw new Error(`Codex Session launch refused: ${spawn.errorCode}`);
  const session = SessionSpawnNewActionResultV1Schema.parse(spawn.result);
  if (session.type !== 'success') throw new Error(`Codex Session launch returned ${session.type}`);
  const { sessionId } = session;
  const enrolled = await account.actionsFromEnrolledCli(machine);
  const { baseUrl } = fixture.server;
  const { token } = account.auth;
  const crypto = await account.readSessionCrypto(sessionId);
  if (!crypto.selectedSecret) throw new Error('Missing fixture Session content key');
  const secret = crypto.selectedSecret;
  const encryptionVariant = crypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy';
  const status = () => fetchSessionV2(baseUrl, token, sessionId);
  const requests = () => readFakeCodexAppServerRequestLog(requestLogPath);
  const stop = async () => {
    expect(await account.execute('session.stop', { sessionId })).toMatchObject({ ok: true });
    await waitFor(async () => !(await status()).active, { timeoutMs: 45_000, context: 'Session is stopped in Home' });
  };
  const resumeInput = { sessionId, intent: 'resume' };
  const resume = async (phase: 'warm' | 'cold', execute: typeof account.execute) => {
    const opened = await execute('session.open', resumeInput, phase === 'cold'
      ? { externalActionTarget: { kind: 'session', sessionId } }
      : undefined);
    if (!opened.ok) throw new Error(`${phase} Resume refused: ${opened.errorCode}: ${opened.error}`);
    await waitFor(async () => (await status()).active, { timeoutMs: 45_000, context: 'explicit resume activated the Session before Send' });
  };
  const send = async (prompt: string) => {
    expect(await account.execute('session.message.send', { sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForAssistantMessageContaining({ baseUrl, token, sessionId, secret, encryptionVariant,
      requiredSubstring: `reply:${prompt}:done`, timeoutMs: 45_000 });
    await waitFor(async () => (await status()).latestTurnStatus === 'completed', {
      timeoutMs: 45_000, context: `Home completed ${prompt}`,
    });
  };

  const prompts = ['codex-resume-before-stop', 'codex-resume-warm-turn', 'codex-resume-cold-turn'];
  await send(prompts[0]!);
  const original = await status();
  const { codexSessionId } = await account.readSessionMetadata(sessionId);
  if (typeof codexSessionId !== 'string' || !codexSessionId) throw new Error('Home did not retain the native Codex thread ID');
  const daemonPid = machine.daemon.state.pid;

  await stop();
  expect(await enrolled.execute('session.open', resumeInput, {
    externalActionTarget: { kind: 'session', sessionId: randomUUID() },
  })).toMatchObject({ ok: false, errorCode: 'target_not_local', details: { phase: 'target_session_selection' } });
  expect(await status()).toMatchObject({ id: sessionId, active: false });
  expect(await enrolled.execute('session.open', resumeInput, { authority: 'account_automation' }))
    .toMatchObject({ ok: false, errorCode: 'held_by_person' });
  expect((await requests()).some(({ method }) => method === 'thread/resume')).toBe(false);
  await resume('warm', account.execute);
  await send(prompts[1]!);
  expect(machine.daemon.state.pid).toBe(daemonPid);
  expect(await account.readSessionMetadata(sessionId)).toMatchObject({ codexSessionId });

  await stop();
  const listed = await account.execute('mcp.servers.list', {});
  if (!listed.ok) throw new Error(`MCP catalog read refused: ${listed.errorCode}`);
  const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(listed.result);
  if (catalog.status !== 'ready') throw new Error(`MCP catalog is ${catalog.status}`);
  const id = randomUUID();
  const name = 'native_resume_probe';
  const now = Date.now();
  expect(await account.executeReviewed('mcp.servers.create', { expectedRevision: catalog.revision, entries: [{
    entry: { id, name, transport: 'stdio', stdio: { command: process.execPath, args: ['--version'] },
      env: {}, createdAt: now, updatedAt: now },
  }] })).toMatchObject({ ok: true, result: { status: 'updated' } });
  expect(await account.executeReviewed('session.capabilities.set', { sessionId, kind: 'mcp_server', id, state: 'on' }))
    .toMatchObject({ ok: true, result: { ok: true, state: 'on', applyTiming: { t: 'session_not_running' } } });
  await machine.restart();
  expect(machine.daemon.state.pid).not.toBe(daemonPid);
  await resume('cold', enrolled.execute);
  await send(prompts[2]!);

  const native = await requests();
  const lifetimes = native.filter(({ method }) => method === 'thread/start' || method === 'thread/resume');
  expect(lifetimes.map(({ method, params }) => [method, params?.threadId])).toEqual([
    ['thread/start', undefined], ['thread/resume', codexSessionId], ['thread/resume', codexSessionId],
  ]);
  const selectionKey = `mcp_servers.happier__${name}.enabled`;
  expect(lifetimes.map(({ params }) => {
    const config = params?.config;
    return typeof config === 'object' && config !== null ? Reflect.get(config, selectionKey) : undefined;
  })).toEqual([undefined, undefined, true]);
  expect(native.filter(({ method }) => method === 'turn/start').map(({ params }) => ({
    threadId: params?.threadId, text: (Array.isArray(params?.input) ? params.input[0] : undefined)?.text,
  }))).toEqual(prompts.map((text) => ({ threadId: codexSessionId, text })));
  expect(await status()).toMatchObject({ id: sessionId, createdAt: original.createdAt, latestTurnStatus: 'completed' });
  expect(await account.readSessionMetadata(sessionId)).toMatchObject({ codexSessionId });

  const nativeSessions = join(codexHome, 'sessions');
  const matchingRollouts = (await readdir(nativeSessions, { recursive: true })).filter((path) => path.endsWith(`-${codexSessionId}.jsonl`));
  expect(matchingRollouts).toHaveLength(1);
  const rollout = await readFile(join(nativeSessions, matchingRollouts[0]!), 'utf8');
  for (const prompt of prompts) expect(rollout).toContain(`reply:${prompt}:done`);
});
