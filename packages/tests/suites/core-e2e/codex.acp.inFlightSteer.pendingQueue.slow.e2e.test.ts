import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as personActionClient from '@happier-tests/ui-action-client';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from '@happier-dev/protocol';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { writeExecutableShim } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'codex-acp-pending-queue' });

async function writeCodexAcpPeer(directory: string) {
  await mkdir(directory, { recursive: true });
  const script = join(directory, 'codex-acp-peer.mjs');
  const log = join(directory, 'events.jsonl');
  const release = join(directory, 'release');
  await writeFile(release, '');
  await writeFile(script, String.raw`
import { randomUUID } from 'node:crypto';
import { appendFileSync, watch } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('0.16.0');
  process.exit(0);
}
const record = event => appendFileSync(${JSON.stringify(log)}, JSON.stringify(event) + '\n');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
let active;
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true },
      authMethods: [{ id: 'openai-api-key', name: 'OpenAI API key' }] });
  }
  if (method === 'session/new') return reply({ sessionId: randomUUID() });
  if (method === 'session/cancel') {
    active?.resolve('cancelled');
    return;
  }
  if (method === 'session/prompt') {
    const text = params.prompt.map(block => block.text ?? '').join('\n');
    const wasActive = active !== undefined;
    record({ kind: wasActive ? 'concurrent' : 'prompt', text });
    // The real ACP peer leaves a concurrent prompt without its own reply.
    if (wasActive) return;
    let stopReason = 'end_turn';
    if (text.includes('HOLD_FOR_FINISH') || text.includes('HOLD_FOR_STOP')) {
      active = Promise.withResolvers();
      const watcher = text.includes('HOLD_FOR_FINISH')
        ? watch(${JSON.stringify(release)}, () => active.resolve('end_turn'))
        : undefined;
      try {
        send({ method: 'session/update', params: { sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started held turn.' } } } });
        stopReason = await active.promise;
      } finally {
        watcher?.close();
        active = undefined;
      }
    } else {
      send({ method: 'session/update', params: { sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished.' } } } });
    }
    record({ kind: stopReason, text });
    return reply({ stopReason });
  }
  if (id !== undefined) reply({});
}).on('close', () => process.exit(0));
`);
  const windows = process.platform === 'win32';
  return {
    path: await writeExecutableShim({ dir: directory, fileName: windows ? 'codex-acp.cmd' : 'codex-acp', contents: windows
      ? `@"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n` }),
    finishTurn: () => writeFile(release, 'finish'),
    trace: async (): Promise<{ kind: string; text: string }[]> =>
      (await readFile(log, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      })).split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

it('Codex ACP keeps input in Pending until the turn finishes or the person presses Send now (interrupt)', async () => {
  const testDir = run.testDir('codex-acp-queue-and-interrupt');
  const peer = await writeCodexAcpPeer(join(testDir, 'peer'));
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    personActionClient,
    serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' },
  });
  try {
    const person = await home.createAccount('person', { encryptionMode: 'plain' });
    const peerEnv = {
      HAPPIER_CODEX_ACP_BIN: peer.path,
      [resolveAgentCliOverrideEnvKey('codex')]: peer.path,
      OPENAI_API_KEY: 'test-fixture',
    };
    const machine = await home.enrollDaemon(person, { env: peerEnv });
    const { state } = machine.daemon;
    const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
      port: state.httpPort, controlToken: state.controlToken, path: '/spawn-session',
      body: {
        directory: machine.workspaceDir, terminal: { mode: 'plain' },
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'acp' } },
        environmentVariables: peerEnv,
      },
    });
    expect(spawned.status, JSON.stringify(spawned.data)).toBe(200);
    expect(spawned.data?.success, JSON.stringify(spawned.data)).toBe(true);
    const sessionId = spawned.data.sessionId;
    if (!sessionId) throw new Error('Daemon did not return a Session ID');

    const baseUrl = person.serverHttpBaseUrl;
    const token = person.auth.token;
    const readPending = async () => {
      const response = await listPendingQueueV2({ baseUrl, token, sessionId });
      expect(response.status).toBe(200);
      return response.data.pending;
    };
    const readTurns = async () => {
      const response = await fetchJson<unknown>(`${baseUrl}/v1/sessions/${sessionId}/turns`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      return SessionTurnsProjectionV1Schema.parse(response.data).turns;
    };
    const readMessages = async () => {
      const path = buildSessionMessagesPath({ sessionId, scope: 'main', afterSeq: 0 });
      const response = await fetchJson<unknown>(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      return SessionMessagesPageV1Schema.parse(response.data).messages;
    };
    const until = (context: string, ready: () => boolean | Promise<boolean>) =>
      waitForApi(ready, { timeoutMs: 120_000, context, failFast: true });
    const prompt = (kind: string, text: string) => ({ kind, text: expect.stringContaining(text) });

    await person.withPersonActionClient(async (execute, compose) => {
      const send = async (text: string) => {
        const sent = await compose(sessionId, text);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      };
      const cases = [
        { held: 'HOLD_FOR_FINISH', follow: 'SEND_AFTER_FINISH', interrupted: false },
        { held: 'HOLD_FOR_STOP', follow: 'SEND_AFTER_STOP', interrupted: true },
      ] as const;
      const trace: ReturnType<typeof prompt>[] = [];

      for (const { held, follow, interrupted } of cases) {
        const before = await readTurns();
        await send(held);
        await until(`Codex turn started for ${held}`, async () => {
          const events = await peer.trace();
          return events.some(event => event.kind === 'prompt' && event.text.includes(held))
            && (await readTurns()).some(turn => !before.some(old => old.turnId === turn.turnId) && turn.status === 'in_progress');
        });
        trace.push(prompt('prompt', held));

        await send(follow);
        const pending = await readPending();
        expect(pending).toEqual([expect.objectContaining({
          status: 'queued', localId: expect.any(String),
          content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text: follow } }) },
        })]);
        const localId = pending![0]!.localId;
        expect(await peer.trace()).toEqual(trace);

        if (interrupted) {
          const sent = await execute('session.pending.sendNow', { sessionId, localId, deliveryIntent: 'interrupt_and_send' });
          expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
        } else {
          await peer.finishTurn();
        }

        await until(`both turns settled and Pending drained for ${follow}`, async () =>
          (await readTurns()).filter(turn => turn.status === 'completed' || turn.status === 'cancelled').length === before.length + 2
            && (await readPending())?.length === 0);
        const rows = (await readMessages()).filter(row => row.localId === localId);
        expect(rows).toEqual([expect.objectContaining({
          content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text: follow } }) },
        })]);
        const turns = (await readTurns()).filter(turn => !before.some(old => old.turnId === turn.turnId));
        const followingTurn = turns.find(turn => turn.transcriptAnchors?.userMessageSeqs?.includes(rows[0]!.seq));
        expect(turns).toHaveLength(2);
        expect(followingTurn).toMatchObject({ status: 'completed', transcriptAnchors: { userMessageSeqs: [rows[0]!.seq] } });
        expect(turns.find(turn => turn.turnId !== followingTurn?.turnId)?.status).toBe(interrupted ? 'cancelled' : 'completed');

        trace.push(prompt(interrupted ? 'cancelled' : 'end_turn', held), prompt('prompt', follow), prompt('end_turn', follow));
        expect(await peer.trace()).toEqual(trace);
      }
    });
  } finally {
    await home.stop();
  }
});
