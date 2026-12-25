import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import * as personActionClient from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'refused-message-sent-again' });

/** An ACP Agent that logs each prompt it gets and answers it at once. Conversations survive its process. */
async function writeKiloStandIn(directory: string) {
  await mkdir(directory, { recursive: true });
  const log = join(directory, 'prompts.jsonl');
  const script = join(directory, 'kilo-stand-in.mjs');
  await writeFile(script, String.raw`
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
if (!process.argv.includes('acp')) { console.log(process.argv.includes('--version') ? '7.11.0' : ''); process.exit(0); }
let model = 'stand-in/one';
const configOptions = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
  options: ['one', 'two'].map(name => ({ value: 'stand-in/' + name, name })) }];
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || !method) return;
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
  if (method === 'session/new') return send({ id, result: { sessionId: 'ses_' + randomUUID(), configOptions: configOptions() } });
  if (method === 'session/load') return send({ id, result: { configOptions: configOptions() } });
  if (method === 'session/set_config_option') {
    if (params.configId === 'model') model = params.value;
    return send({ id, result: { configOptions: configOptions() } });
  }
  if (method === 'session/prompt') {
    const text = params.prompt.map(part => part.text ?? JSON.stringify(part)).join('\n');
    appendFileSync(${JSON.stringify(log)}, JSON.stringify(text) + '\n');
    send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answered.' } } } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  send({ id, result: {} });
}).on('close', () => process.exit(0));
`);
  const windows = process.platform === 'win32';
  return {
    path: writeExecutableShimSync({ dir: directory, fileName: windows ? 'kilo.cmd' : 'kilo', contents: windows
      ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n` }),
    prompts: async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as string),
  };
}

/**
 * A Session that may use only listed tools can't run with full access, so its Agent refuses a message sent in that
 * mode. The person picks another mode and sends the waiting message again: the Agent gets it once, and the next one after it.
 */
describe('a refused message that a person sends again', () => {
  let home: ProjectDaemonFixture | undefined;
  afterEach(async () => { await home?.stop(); home = undefined; });

  it.each([
    ['in the running Session', { model: 'stand-in/two', file: false, stopped: false }],
    ['with the model the Agent chose', { model: null, file: false, stopped: false }],
    ['with a file', { model: 'stand-in/two', file: true, stopped: false }],
    ['after the Session stopped', { model: 'stand-in/two', file: false, stopped: true }],
  ] as const)('reaches the Agent %s, and the next message follows', async (label, { model, file, stopped }) => {
    const testDir = run.testDir(label.replaceAll(' ', '-'));
    const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
      personActionSurface: 'coreAction', personActionClient,
      serverEnv: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
    home = fixture;
    const database = join(fixture.server.dataDir, (await readdir(fixture.server.dataDir, { recursive: true })).map(String).find(name => name.endsWith('.sqlite'))!);
    const read = (sql: string, ...values: string[]) => {
      const db = new DatabaseSync(database, { readOnly: true });
      try { return db.prepare(sql).all(...values) as Array<Record<string, unknown>>; } finally { db.close(); }
    };
    const agent = await writeKiloStandIn(join(testDir, 'agent'));
    const account = await fixture.createAccount('person', { encryptionMode: 'plain' });
    const machine = await fixture.enrollDaemon(account, { env: { HAPPIER_KILO_PATH: agent.path } });

    await account.withPersonActionClient(async (execute, compose) => {
      const act = async (actionId: Parameters<typeof execute>[0], input: unknown) => {
        const result = await execute(actionId, input);
        if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
        return result.result;
      };
      const updatedAtMs = Date.now();
      const created = SessionSpawnNewActionResultV1Schema.parse(await act('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.kilo', localId: 'kilo' } },
        permissionMode: 'default', approvalProfileId: null, allowedTools: ['Read'], unlistedTools: 'deny',
        configuration: { mode: { value: null, updatedAtMs }, model: { value: model, updatedAtMs, selectionSource: 'explicit' },
          permissionIntent: { value: 'default', updatedAtMs }, options: {} },
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      }));
      if (created.type !== 'success') throw new Error(`Session start: ${JSON.stringify(created)}`);
      const { sessionId } = created;
      const session = () => read('select active, latestTurnStatus as turn, pendingCount as waiting from Session where id = ?', sessionId)[0]!;
      const waiting = () => read("select * from SessionPendingMessage where sessionId = ? and status = 'queued' order by position", sessionId);
      const received = async (words: string) => (await agent.prompts()).filter(prompt => prompt.includes(words)).length;
      const until = async (context: string, ready: () => boolean | Promise<boolean>) => {
        try { await waitFor(ready, { timeoutMs: 120_000, intervalMs: 250, context }); } catch (error) {
          console.log(`[refused-again] ${label}: ${context}`, JSON.stringify({ session: session(), waiting: waiting(), prompts: await agent.prompts() }));
          throw error;
        }
      };
      const send = async (text: string, attached?: Parameters<typeof compose>[2]) => {
        const sent = await compose(sessionId, text, attached);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      };
      const answered = (words: string) => until(`${words} is answered`, async () =>
        await received(words) === 1 && session().turn === 'completed' && !waiting().some(row => JSON.stringify(row).includes(words)));

      await send('FIRST_MESSAGE');
      await answered('FIRST_MESSAGE');

      await act('session.permission_mode.set', { sessionId, permissionMode: 'yolo' });
      await send('REFUSED_MESSAGE', file ? { name: 'notes.txt', bytes: new TextEncoder().encode('written by the person') } : undefined);
      await until('the message waits after the refusal', () => waiting()[0]?.deliveryBlockedReason != null);
      const localId = String(waiting()[0]!.localId);
      await send('NEXT_MESSAGE');
      expect(waiting()).toHaveLength(2);
      expect(await received('REFUSED_MESSAGE')).toBe(0);

      await act('session.permission_mode.set', { sessionId, permissionMode: 'default' });
      if (stopped) {
        await act('session.stop', { sessionId });
        await until('the Session stopped', () => session().active === 0);
        // The two steps of the App's button for a stopped Session.
        await act('session.pending.action.set', { sessionId, localId, requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: false });
        await act('session.open', { sessionId, intent: 'resume' });
      } else {
        await act('session.pending.sendNow', { sessionId, localId, deliveryIntent: 'interrupt_and_send' });
      }

      await answered('REFUSED_MESSAGE');
      if (file) expect((await agent.prompts()).find(prompt => prompt.includes('REFUSED_MESSAGE'))).toContain('notes.txt');
      await answered('NEXT_MESSAGE');
      expect((await agent.prompts()).map(prompt => /[A-Z]+_MESSAGE/.exec(prompt)?.[0])).toEqual(['FIRST_MESSAGE', 'REFUSED_MESSAGE', 'NEXT_MESSAGE']);
      expect(waiting()).toEqual([]);

      // Taken back instead, it leaves the queue. The conversation keeps it and says that no Agent got it.
      await act('session.permission_mode.set', { sessionId, permissionMode: 'yolo' });
      await send('REMOVED_MESSAGE');
      await until('the second refusal', () => waiting()[0]?.deliveryBlockedReason != null);
      const removedId = String(waiting()[0]!.localId);
      expect(await act('session.pending.withdraw', { sessionId, localId: removedId })).toMatchObject({ outcome: 'removed' });
      const kept = read('select deliveryResolution from SessionMessage where sessionId = ? and localId = ?', sessionId, removedId);
      expect(kept.map(row => JSON.parse(String(row.deliveryResolution)))).toMatchObject([{ notDelivered: { reason: 'provider_rejected_before_acceptance' } }]);
      await act('session.permission_mode.set', { sessionId, permissionMode: 'default' });
      await send('LAST_MESSAGE');
      await answered('LAST_MESSAGE');
      expect(await received('REMOVED_MESSAGE')).toBe(0);
    });
  });
});
