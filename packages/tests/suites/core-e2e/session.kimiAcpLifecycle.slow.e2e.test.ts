import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import * as personActionClient from '@happier-tests/ui-action-client';
import {
  SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_MODEL_SET_ACTION_ID_V1,
  SESSION_OPEN_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const baseline = 'KIMI_JOIN_BASELINE';
const held = 'KIMI_JOIN_HELD';
const recall = 'KIMI_JOIN_RECALL';
const heldReply = 'Partial answer before Stop.';
const recallReply = 'Remembered the original conversation.';
const stockModel = 'kimi-stock';
const chosenModel = 'kimi-chosen';
const chosenEffort = 'high';
const run = createRunDirs({ runLabel: 'kimi-acp-lifecycle-joined' });

type PeerEvent = Readonly<{
  kind: 'new' | 'resume' | 'load' | 'prompt' | 'cancelled' | 'mode' | 'option' | 'initialize' | 'environment-mismatch';
  sessionId: string;
  pid: number;
  marker?: string;
  model?: string;
  effort?: string;
}>;

async function writePeer(dir: string) {
  await mkdir(dir, { recursive: true });
  const peer = join(dir, 'peer.mjs');
  const nativeHome = join(dir, 'native');
  const eventsFile = join(dir, 'events.jsonl');
  await writeFile(eventsFile, '');
  await writeFile(peer, String.raw`
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) { console.log('kimi 2.11.1'); process.exit(0); }
if (process.argv.includes('migrate') && process.argv.includes('--help')) process.exit(0);
if (!process.argv.includes('acp')) process.exit(2);
const home = ${JSON.stringify(nativeHome)};
const index = join(home, 'session_index.jsonl');
const events = ${JSON.stringify(eventsFile)};
const readRows = file => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const append = (file, row) => appendFileSync(file, JSON.stringify(row) + '\n');
const record = (kind, sessionId, extra = {}) => append(events, { kind, sessionId, pid: process.pid, ...extra });
if (process.env.KIMI_CODE_HOME !== home) {
  record('environment-mismatch', '');
  throw Error('Kimi home is not the disposable fixture');
}
const sessionDir = sessionId => join(home, 'sessions', 'workspace', sessionId);
const wire = sessionId => join(sessionDir(sessionId), 'agents', 'main', 'wire.jsonl');
const send = fields => console.log(JSON.stringify({ jsonrpc: '2.0', ...fields }));
const result = (id, value) => send({ id, result: value });
const update = (sessionId, sessionUpdate, text) => send({ method: 'session/update', params: {
  sessionId, update: { sessionUpdate, content: { type: 'text', text } },
} });
let model = ${JSON.stringify(stockModel)};
let effort = 'low';
let mode = 'default';
const option = (id, name, category, currentValue, values) => ({
  id, name, category, type: 'select', currentValue, options: values.map(value => ({ value, name: value })),
});
const describe = () => ({
  modes: { currentModeId: mode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] },
  configOptions: [
    option('model', 'Model', 'model', model, [${JSON.stringify(stockModel)}, ${JSON.stringify(chosenModel)}]),
    option('effort', 'Effort', 'thought_level', effort, ['low', 'high']),
  ],
});
let active;
const finish = (prompt, reason) => {
  append(wire(prompt.sessionId), { type: 'turn.ended', agentId: 'main', turnId: prompt.turnId,
    reason: reason === 'cancelled' ? 'cancelled' : 'completed' });
  if (reason === 'cancelled') record('cancelled', prompt.sessionId);
  result(prompt.id, { stopReason: reason });
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'session/cancel' && active?.sessionId === params.sessionId) {
    finish(active, 'cancelled');
    active = undefined;
  }
  if (id === undefined) continue;
  if (method === 'initialize') {
    record('initialize', '');
    result(id, {
      protocolVersion: 1, authMethods: [], agentInfo: { name: 'kimi', version: '2.11.1' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, fork: {} },
        mcpCapabilities: { http: true, sse: true } },
    });
  }
  else if (method === 'session/new') {
    const sessionId = randomUUID();
    const dir = sessionDir(sessionId);
    mkdirSync(join(dir, 'agents', 'main'), { recursive: true });
    append(index, { sessionId, sessionDir: dir, workDir: params.cwd });
    append(wire(sessionId), { type: 'metadata', protocol_version: '1.5' });
    record('new', sessionId);
    result(id, { sessionId, ...describe() });
  } else if (method === 'session/resume' || method === 'session/load') {
    if (!readRows(index).some(row => row.sessionId === params.sessionId)) throw Error('Unknown conversation');
    record(method === 'session/resume' ? 'resume' : 'load', params.sessionId);
    result(id, describe());
  } else if (method === 'session/close') {
    if (active?.sessionId === params.sessionId) {
      finish(active, 'cancelled');
      active = undefined;
    }
    result(id, {});
  } else if (method === 'session/set_mode' && describe().modes.availableModes.some(choice => choice.id === params.modeId)) {
    mode = params.modeId;
    record('mode', params.sessionId);
    result(id, {});
  } else if (method === 'session/set_config_option') {
    const { configId, value } = params;
    const choice = describe().configOptions.find(option => option.id === configId);
    if (!choice?.options.some(option => option.value === value)) {
      send({ id, error: { code: -32602, message: 'Unknown option or choice' } });
      continue;
    }
    if (configId === 'model') model = value;
    else effort = value;
    record('option', params.sessionId, { model, effort });
    result(id, describe());
  } else if (method === 'session/prompt') {
    const { sessionId } = params;
    const text = params.prompt.map(part => part.text ?? '').join('\n');
    const marker = text.match(/KIMI_JOIN_[A-Z]+/)?.[0];
    const turnId = readRows(wire(sessionId)).filter(row => row.type === 'turn.prompt').length;
    record('prompt', sessionId, { marker, model, effort });
    append(wire(sessionId), { type: 'turn.prompt', agentId: 'main', turnId, origin: { kind: 'user' } });
    update(sessionId, 'user_message_chunk', text);
    const history = readRows(events).filter(event => event.sessionId === sessionId);
    const remembered = marker === ${JSON.stringify(recall)}
      && [${JSON.stringify(baseline)}, ${JSON.stringify(held)}].every(input => history.some(event => event.marker === input));
    update(sessionId, 'agent_message_chunk', marker === ${JSON.stringify(held)} ? ${JSON.stringify(heldReply)}
      : remembered ? ${JSON.stringify(recallReply)} : 'Answered ' + marker + '.');
    if (marker === ${JSON.stringify(held)}) active = { id, sessionId, turnId };
    else finish({ id, sessionId, turnId }, 'end_turn');
  } else send({ id, error: { code: -32601, message: 'Method not found' } });
}
`);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const executable = writeExecutableShimSync({
    dir, fileName: 'kimi',
    contents: `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(peer)} "$@"\n`,
  });
  const events = async () => (await readFile(eventsFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as PeerEvent);
  return { executable, nativeHome, events };
}

it('Kimi preserves the chosen model and effort when signed Stop and Resume reopen its native conversation', async () => {
  const testDir = run.testDir('signed-native-stop-resume');
  const peer = await writePeer(join(testDir, 'agent'));
  onTestFinished(async ({ task }) => {
    if (task.result?.state === 'fail') console.error('Scripted Kimi peer events:', await peer.events());
  });
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction', personActionClient,
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('person', { encryptionMode: 'plain' });
  const machine = await fixture.enrollDaemon(account, {
    env: { HAPPIER_KIMI_PATH: peer.executable, KIMI_CODE_HOME: peer.nativeHome },
  });
  type Execute = Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0];
  const act = async (execute: Execute, actionId: Parameters<Execute>[0], input: unknown) => {
    const result = await execute(actionId, input);
    if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
    waitFor(predicate, { context, timeoutMs: 45_000 });
  const turns = async (sessionId: string) => {
    const response = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/sessions/${sessionId}/turns`, {
      headers: { Authorization: `Bearer ${account.auth.token}` },
    });
    expect(response.status).toBe(200);
    return SessionTurnsProjectionV1Schema.parse(response.data).turns;
  };
  const transcript = async (execute: Execute, sessionId: string) => {
    const result = SessionTranscriptGetSemanticSuccessSchema.parse(
      await act(execute, SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId, roles: ['user', 'assistant'] }));
    return result.items.map(({ id, seq, role, text }) => ({ id, seq, role, text })).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  };
  const send = async (execute: Execute, sessionId: string, message: string) => {
    expect(await act(execute, SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, localId: message, message, reply: 'none', requestedAction: { v: 1, kind: 'enqueue' },
    })).toMatchObject({ status: 'accepted' });
  };
  const runnerPids = async (sessionId: string) => {
    const { httpPort, controlToken } = machine.daemon.state;
    const response = await daemonControlPostJson<{ children: Array<{ happySessionId: string; pid: number }> }>({
      port: httpPort, controlToken, path: '/list',
    });
    expect(response.status).toBe(200);
    return response.data.children.filter(child => child.happySessionId === sessionId).map(child => child.pid);
  };

  const started = await account.withPersonActionClient(async execute => {
    const created = SessionSpawnNewActionResultV1Schema.parse(await act(execute, SESSION_SPAWN_NEW_ACTION_ID_V1, {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.kimi', localId: 'kimi' } },
      terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
    }));
    if (created.type !== 'success') throw new Error(`Session start: ${JSON.stringify(created)}`);
    const { sessionId } = created;
    await send(execute, sessionId, baseline);
    await until('baseline completed on the stock model', async () =>
      (await turns(sessionId)).some(turn => turn.status === 'completed'));
    const original = (await peer.events()).find(event => event.marker === baseline);
    expect(original).toMatchObject({ kind: 'prompt', model: stockModel, effort: 'low' });
    return { sessionId, original };
  });

  // Another person's exact ID has the same refusal as an unknown one, and neither reaches the native agent.
  const otherAccount = await fixture.createAccount('other person', { encryptionMode: 'plain' });
  await otherAccount.withPersonActionClient(async execute => {
    const optionEvents = (await peer.events()).filter(event => event.kind === 'option');
    for (const sessionId of [started.sessionId, randomUUID()]) {
      expect(await execute(SESSION_MODEL_SET_ACTION_ID_V1, { sessionId, modelId: chosenModel, applyTiming: 'next_prompt' }))
        .toMatchObject({ ok: false, errorCode: 'session_not_found' });
    }
    expect((await peer.events()).filter(event => event.kind === 'option')).toEqual(optionEvents);
  });

  const stopped = await account.withPersonActionClient(async execute => {
    const { sessionId, original } = started;
    await act(execute, SESSION_MODEL_SET_ACTION_ID_V1, { sessionId, modelId: chosenModel, applyTiming: 'next_prompt' });
    await act(execute, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { sessionId, configId: 'effort', valueId: chosenEffort });
    const runner = await runnerPids(sessionId);
    expect(runner).toHaveLength(1);
    await send(execute, sessionId, held);
    await until('chosen model and effort reach the held turn', async () =>
      (await transcript(execute, sessionId)).some(item => item.role === 'assistant' && item.text === heldReply));
    const interruptedPeer = (await peer.events()).find(event => event.marker === held);
    expect(interruptedPeer).toMatchObject({ sessionId: original?.sessionId, model: chosenModel, effort: chosenEffort });
    const active = (await turns(sessionId)).find(turn => turn.status === 'in_progress');
    if (!active || !interruptedPeer) throw new Error('No active turn after partial reply');

    expect(await act(execute, SESSION_STOP_ACTION_ID_V1, { sessionId, stopIntent: 'explicit_stop' })).toMatchObject({ stopped: true });
    await until('Stop retires the runner and cancels the same persisted turn', async () =>
      (await runnerPids(sessionId)).length === 0
      && (await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId)).active === false
      && (await turns(sessionId)).some(turn => turn.turnId === active.turnId && turn.status === 'cancelled'));
    const history = await transcript(execute, sessionId);
    expect(history.filter(item => item.role === 'user').map(item => item.text)).toEqual([baseline, held]);
    expect(history.filter(item => item.role === 'assistant').map(item => item.text)).toEqual([`Answered ${baseline}.`, heldReply]);
    const settled = await turns(sessionId);
    expect(settled).toHaveLength(2);
    return { sessionId, runner, history, interruptedPeer, turnIds: settled.map(turn => turn.turnId), cancelledTurn: active.turnId };
  });

  await account.withPersonActionClient(async execute => {
    const { sessionId, interruptedPeer } = stopped;
    expect(await transcript(execute, sessionId)).toEqual(stopped.history);
    await act(execute, SESSION_OPEN_ACTION_ID_V1, { sessionId, intent: 'resume' });
    await send(execute, sessionId, recall);
    await until('new turn from the same native conversation is durable', async () =>
      (await turns(sessionId)).some(turn => !stopped.turnIds.includes(turn.turnId) && turn.status === 'completed')
      && (await transcript(execute, sessionId)).some(item => item.role === 'assistant' && item.text === recallReply));
    const reopenedRunner = await runnerPids(sessionId);
    expect(reopenedRunner).toHaveLength(1);
    expect(reopenedRunner).not.toEqual(stopped.runner);
    const events = await peer.events();
    const recallPrompts = events.filter(event => event.kind === 'prompt' && event.marker === recall);
    expect(recallPrompts).toEqual([
      expect.objectContaining({ sessionId: interruptedPeer.sessionId, model: chosenModel, effort: chosenEffort }),
    ]);
    const [postStop] = recallPrompts;
    expect(postStop?.pid).not.toBe(interruptedPeer.pid);
    expect(events.filter(event => event.kind === 'new')).toEqual([
      expect.objectContaining({ sessionId: interruptedPeer.sessionId, pid: interruptedPeer.pid }),
    ]);
    // Cold runner admission captures ACP replay from load; no-replay in-process reopening can use resume.
    expect(events.filter(event => event.pid === postStop?.pid && ['new', 'resume', 'load'].includes(event.kind))).toEqual([
      expect.objectContaining({ kind: 'load', sessionId: interruptedPeer.sessionId }),
    ]);
    const history = await transcript(execute, sessionId);
    expect(history.slice(0, stopped.history.length)).toEqual(stopped.history);
    const added = history.slice(stopped.history.length);
    expect(added.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: recall }, { role: 'assistant', text: recallReply },
    ]);
    const settled = await turns(sessionId);
    expect(settled).toHaveLength(3);
    expect(settled.find(turn => turn.turnId === stopped.cancelledTurn)?.status).toBe('cancelled');
    expect(added[1]?.seq).toEqual(expect.any(Number));
    expect(settled.find(turn => !stopped.turnIds.includes(turn.turnId))).toMatchObject({
      status: 'completed', transcriptAnchors: { finalAssistantMessageSeq: added[1]?.seq },
    });
  });
});
