// @happier-test-preparation host-native
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, sealEncryptedDataKeyEnvelopeV1, type ExternalSessionTakeoverStartInputV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createCliMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'takeover-outside' });

describe('takeover of a conversation begun outside Happier', () => {
  let home: ProjectDaemonFixture | undefined;
  let shared: ChildProcess | undefined;
  let codexHome: string | undefined;
  afterEach(async () => {
    try { shared?.kill(); } finally { await home?.stop(); if (codexHome) await rm(codexHome, { recursive: true, force: true }); }
    shared = home = codexHome = undefined;
  });

  it.each(['plain', 'e2ee'] as const)('continues it with or without an import, without a question (%s Account)', async (mode) => {
    const testDir = run.testDir(`codex-${mode}`);
    const requestLogPath = join(testDir, 'requests.jsonl');
    const agentHome = codexHome = join('/tmp', `dr-${randomUUID().slice(0, 8)}`);
    const day = join(agentHome, 'sessions', '2026', '12', '24');
    await mkdir(day, { recursive: true });
    const project = join(testDir, 'project');
    await mkdir(project, { recursive: true });
    const ids = { shared: '55555555-5555-4555-8555-555555555555', stopped: '66666666-6666-4666-8666-666666666666',
      copied: '77777777-7777-4777-8777-777777777777', waiting: '88888888-8888-4888-8888-888888888888' };
    for (const [name, id] of Object.entries(ids)) {
      const item = (role: string, type: string, text: string, second: number) => JSON.stringify({ type: 'response_item',
        timestamp: `2026-12-24T00:00:0${second}.000Z`, payload: { type: 'message', role, content: [{ type, text }] } });
      await writeFile(join(day, `rollout-2026-12-24T00-00-00-${id}.jsonl`), [
        JSON.stringify({ type: 'session_meta', timestamp: '2026-12-24T00:00:00.000Z', payload: { id, timestamp: '2026-12-24T00:00:00.000Z', cwd: project } }),
        item('user', 'input_text', `ASKED_OUTSIDE_${name}`, 1), item('assistant', 'output_text', `REPLIED_OUTSIDE_${name}`, 2)].join('\n') + '\n');
    }
    // The stand-in lacks what the person's own background server answers: loaded threads (none), the thread list
    // and the default control socket.
    const script = await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath });
    const sock = join(agentHome, 'app-server-control', 'app-server-control.sock');
    const threads = Object.entries(ids).map(([name, id]) => ({ id, preview: `Talk ${name}`, cwd: project, createdAt: 1_798_070_400, updatedAt: 1_798_070_402 }));
    let source = await readFile(script, 'utf8');
    const swap = (from: string, to: string) => { if (!source.includes(from)) throw new Error(`stand-in changed: ${from}`); source = source.replace(from, to); };
    swap('connect(process.argv[process.argv.indexOf("--sock") + 1])',
      `connect(process.argv.includes("--sock") ? process.argv[process.argv.indexOf("--sock") + 1] : ${JSON.stringify(sock)})`);
    swap('  if (msg.method === "initialized") return;', `  if (msg.method === "initialized") return;
  if (msg.method === "thread/loaded/list") { write(JSON.stringify({ id: msg.id, result: { data: [] } }) + "\\n"); return; }
  if (msg.method === "thread/list") { write(JSON.stringify({ id: msg.id, result: { data: msg.params?.archived ? [] : ${JSON.stringify(threads)}, nextCursor: null } }) + "\\n"); return; }`);
      // Which home each Agent process reads decides whether it finds the conversation.
    swap('  if (msg.method === "initialized") return;', `  if (msg.method === "thread/resume") await appendFile(requestLogPath, JSON.stringify({ method: "home", params: { threadId: msg.params?.threadId, home: process.env.CODEX_HOME ?? null } }) + "\\n");
  if (msg.method === "initialized") return;`);
    await writeFile(script, source);
    await chmod(script, 0o755);
    shared = spawn(process.execPath, [script, 'app-server', '--listen', `unix://${sock}`], { env: { ...process.env, CODEX_HOME: agentHome }, stdio: 'inherit' });
    await waitFor(() => existsSync(sock), { timeoutMs: 30_000, context: 'shared Codex server' });

    const startHome = () => startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
      // Home accepts an encrypted Account's key only from a computer that was really paired.
      ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}), serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode } });
    home = await startHome();
    const { server, sourceOptions } = home;
    const account = await home.createAccount('owner', mode === 'plain' ? { encryptionMode: 'plain' } : {});
    const agentEnv = { CODEX_HOME: agentHome,
      HAPPIER_CODEX_APP_SERVER_BIN: script, HAPPIER_CODEX_PATH: script, HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '60000' };
    const machine = await home.enrollDaemon(account, { workspaceDir: project, env: agentEnv });
    const machineId = machine.target.machineId;

    const databases = (await readdir(server.dataDir, { recursive: true })).map(String).filter(name => name.endsWith('.sqlite'));
    /** The keys of encrypted Sessions, as their owner opens them. */
    const secrets = new Map<string, Uint8Array>();
    const rows = (sessionId: string) => {
      const db = new DatabaseSync(join(server.dataDir, databases[0]!), { readOnly: true });
      try {
        const session = db.prepare('select currentStorageState as state from Session where id = ?').get(sessionId) as { state: string };
        const secret = secrets.get(sessionId);
        const text = db.prepare('select content, contentBytes from SessionMessage where sessionId = ? order by seq').all(sessionId)
          .map(({ content, contentBytes }) => secret
            ? JSON.stringify(decryptDataKeyBase64(Buffer.from(contentBytes as Uint8Array).toString('base64'), secret))
            : typeof content === 'string' ? content : Buffer.from(content as Uint8Array).toString('utf8'));
        return { state: session.state, text, count: text.length };
      } finally { db.close(); }
    };
    const rpc = createCliMachineRpcClient({ credentials: account.credentials, serverUrl: server.baseUrl });
    const call = async (method: string, payload: unknown, timeoutMs = 300_000) => await rpc.call(`${machineId}:${method}`, payload, timeoutMs);
    const cli = async (label: string, args: string[]) => await runCliJson({ testDir, cliHomeDir: machine.homeDir, serverUrl: server.baseUrl,
      webappUrl: server.baseUrl, label, env: { ...process.env, NODE_OPTIONS: sourceOptions },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1], args, timeoutMs: 900_000 })
      .catch((error: unknown) => ({ ok: false, error: String(error).slice(0, 800) }));
    type Candidate = Readonly<{ remoteSessionId: string; linkData?: unknown }>;
    const list = async () => {
      const answer = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST, { machineId, agentId: 'codex',
        source: { kind: 'codexHome', home: 'user' }, limit: 20 });
      return answer.ok ? ((answer.result as { candidates?: Candidate[] })?.candidates ?? []) : [];
    };
    await waitFor(async () => (await list()).length >= Object.keys(ids).length, { timeoutMs: 600_000, intervalMs: 5_000, context: 'outside conversations listed' });

    type Answer = { ok: true; progress: { operationId: string; revision: number; status: string; phase: string; error?: unknown } }
      | { ok: false; error: { code: string } };
    const requests = async () => await readFakeCodexAppServerRequestLog(requestLogPath);
    const send = async (name: string, remoteSessionId: string, sessionId: string, text: string) => {
      const sent = await cli(`${name}-send`, ['session', 'send', sessionId, text, '--json']);
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      const turns = async () => (await requests()).filter(entry => entry.method === 'turn/start' && JSON.stringify(entry.params).includes(text));
      await waitFor(async () => (await turns()).length > 0, { timeoutMs: 180_000, intervalMs: 1_000, context: `the Agent received ${text}` });
      expect((await turns()).map(entry => (entry.params as { threadId?: string }).threadId)).toEqual([remoteSessionId]);
    };
    const stop = async (name: string, sessionId: string) => {
      const stopped = await cli(`${name}-stop`, ['session', 'stop', sessionId, '--json']);
      expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    };
    const open = async (name: keyof typeof ids) => {
      const remoteSessionId = ids[name];
      const candidate = (await list()).find(entry => entry.remoteSessionId === remoteSessionId);
      if (!candidate) throw new Error(`Not listed: ${name}`);
      const opened = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, { machineId, agentId: 'codex', remoteSessionId,
        titleHint: name, directoryHint: project, source: { kind: 'codexHome', home: 'user' },
        ...(candidate.linkData ? { linkData: candidate.linkData } : {}) });
      expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { ok: true, sessionId: expect.any(String) } });
      const sessionId = (opened as { result: { sessionId: string } }).result.sessionId;
      const { metadata, selectedSecret } = await account.readSessionCrypto(sessionId);
      expect(selectedSecret !== null).toBe(mode === 'e2ee');
      if (selectedSecret) secrets.set(sessionId, selectedSecret);
      const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
      if (!linked?.qualifiedIdentity) throw new Error('Expected a readable link');
      const status = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, { machineId, sessionId, agentId: linked.agentId, remoteSessionId, source: linked.source });
      expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { runnerActive: false, canTakeOverPersist: true, canTakeOverDirect: true } });
      const source = { machineId, remoteSessionId, qualifiedIdentity: linked.qualifiedIdentity, linkGeneration: String(linked.linkedAtMs) };
      const answer = async (method: string, payload: unknown) => {
        const response = await call(method, payload, 600_000);
        expect(response.ok, JSON.stringify(response)).toBe(true);
        return (response as unknown as { result: Answer }).result;
      };
      const start = async (plan: 'import' | 'persisted' | 'external-linked') => {
        const request = { v: 1 as const, idempotencyKey: `outside-${randomUUID()}`, sessionId, source };
        const step = plan === 'import'
          ? await answer(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, { request: { v: 1, idempotencyKey: request.idempotencyKey, sessionId, plan: 'materialize',
            targetStorageMode: 'external-linked', targetRuntimeMode: null } })
          : await answer(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, { request: { ...request, plan: 'takeover', targetStorageMode: plan,
            targetDirectory: project, targetRuntimeMode: 'terminal' } satisfies ExternalSessionTakeoverStartInputV1['request'] });
        if (!step.ok) throw new Error('Expected the operation to start');
        const { operationId } = step.progress;
        let { revision } = step.progress;
        const settled = async (what: string, status: string, phase?: string) => await waitFor(async () => {
          const { externalSessionOperationV1: current } = await account.readSessionMetadata(sessionId) as {
            externalSessionOperationV1?: { progress: { operationId: string; revision: number; status: string; phase: string } } };
          if (current?.progress.operationId !== operationId) return false;
          revision = current.progress.revision;
          if (current.progress.status === 'failed' && status !== 'failed') throw new Error(JSON.stringify(current.progress));
          return current.progress.status === status && (phase === undefined || current.progress.phase === phase);
        }, { timeoutMs: 300_000, intervalMs: 1_000, failFast: true, context: `${name}: ${what}` });
        const act = async (method: string) => {
          const result = await answer(method, { sessionId, operationId, revision });
          if (result.ok) revision = result.progress.revision;
          return result;
        };
        return { settled,
          resume: async () => await act(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME),
          cancel: async () => await act(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_CANCEL) };
      };
      /** One Resume, as the App sends it after the person's confirmation, runs the whole takeover. */
      const finish = async (takeover: Awaited<ReturnType<typeof start>>) => {
        const resumed = await takeover.resume();
        expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
        await takeover.settled('taken over', 'completed');
      };
      return { sessionId, remoteSessionId, start, finish };
    };
    const texts = (sessionId: string, text: string) => rows(sessionId).text.filter(row => row.includes(text)).length;
    /** Rows with the person's question and rows with the stand-in's answer, which repeats all it was given. */
    const exchange = (sessionId: string, text: string) => {
      const answers = rows(sessionId).text.filter(row => row.includes('reply:') && row.includes(`${text}:done`)).length;
      return { questions: texts(sessionId, text) - answers, answers };
    };

    // Messages sent in 0.2 still wait for a conversation that was only opened. Nobody presses anything but Take over.
    const waiting = await open('waiting');
    // A Session from 0.2 keeps the key envelope of that time, and its messages name no computer.
    const waitingSecret = secrets.get(waiting.sessionId);
    const { encryption } = account.credentials;
    if (waitingSecret && encryption?.type === 'dataKey') {
      const db = new DatabaseSync(join(server.dataDir, databases[0]!), { timeout: 30_000 });
      try {
        const changed = db.prepare('update SessionDataKeyEnvelope set encryptedDataKey = ? where sessionId = ?').run(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy',
          purpose: 'session', dataKey: waitingSecret, recipientPublicKey: encryption.publicKey, randomBytes }), waiting.sessionId);
        expect(changed.changes).toBe(1);
      } finally { db.close(); }
    }
    const queue = () => {
      const db = new DatabaseSync(join(server.dataDir, databases[0]!), { readOnly: true });
      try {
        return { start: (db.prepare('select pendingActivationStatus as start from Session where id = ?').get(waiting.sessionId) as { start: string | null }).start,
          messages: db.prepare('select localId, status, deliveryState from SessionPendingMessage where sessionId = ? order by position').all(waiting.sessionId)
            .map(row => ({ ...row })) };
      } finally { db.close(); }
    };
    const early = ['ASKED_WAITING_first', 'ASKED_WAITING_second'];
    for (const [index, text] of early.entries()) {
      const message = { role: 'user', content: { type: 'text', text } };
      const secret = secrets.get(waiting.sessionId);
      const sent = await fetchJson(`${server.baseUrl}/v2/sessions/${waiting.sessionId}/pending`, { method: 'POST',
        headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ localId: `waiting-${index}`, messageRole: 'user', resumeWhenAvailable: true,
          ...(secret ? { ciphertext: encryptDataKeyBase64(message, secret) } : { content: { t: 'plain', v: message } }) }) });
      expect(sent.status, JSON.stringify(sent)).toBe(200);
      await waitFor(() => queue().start !== 'waiting', { timeoutMs: 180_000, intervalMs: 1_000, context: `the computer answered for ${text}` });
      expect(queue().messages).toEqual(early.slice(0, index + 1).map((_, place) => ({ localId: `waiting-${place}`, status: 'queued', deliveryState: null })));
    }
    const asked = async () => (await requests()).filter(entry => entry.method === 'turn/start')
      .flatMap(entry => early.filter(text => JSON.stringify(entry.params).includes(text)));
    expect(await asked()).toEqual([]);
    await waiting.finish(await waiting.start('persisted'));
    await waitFor(() => exchange(waiting.sessionId, early[1]!).answers > 0, { timeoutMs: 300_000, intervalMs: 1_000, context: 'the waiting messages were answered' });
    expect(await asked()).toEqual(early);
    for (const text of early) expect(exchange(waiting.sessionId, text), rows(waiting.sessionId).text.join('\n')).toEqual({ questions: 1, answers: 1 });
    expect(queue().messages).toEqual([]);
    await stop('waiting', waiting.sessionId);

    const stopped = await open('stopped');
    const cancelled = await stopped.start('persisted');
    expect(await cancelled.cancel()).toMatchObject({ ok: true });
    await cancelled.settled('cancelled', 'cancelled');
    expect(rows(stopped.sessionId)).toMatchObject({ state: 'machine_only', count: 0 });
    const again = await stopped.start('persisted');
    await stopped.finish(again);
    const taken = rows(stopped.sessionId);
    expect(taken, taken.text.join('\n')).toMatchObject({ state: 'hosted', count: 2 });
    await send('stopped', stopped.remoteSessionId, stopped.sessionId, 'ASKED_AFTER_stopped');
    await waitFor(() => exchange(stopped.sessionId, 'ASKED_AFTER_stopped').answers > 0, { timeoutMs: 180_000, intervalMs: 1_000, context: 'the next exchange was kept' });
    expect(exchange(stopped.sessionId, 'ASKED_AFTER_stopped')).toEqual({ questions: 1, answers: 1 });
    await stop('stopped', stopped.sessionId);

    // The computer comes back with another default home; the conversation still lies in the first one.
    const otherHome = join(testDir, 'other-codex-home');
    await mkdir(otherHome, { recursive: true });
    await machine.daemon.stop();
    const elsewhere = await home.enrollDaemon(account, { workspaceDir: project, env: { ...agentEnv, CODEX_HOME: otherHome },
      pairedHome: { homeDir: machine.homeDir, serverId: machine.cliServerId, machineId } });
    await send('stopped-reopened', stopped.remoteSessionId, stopped.sessionId, 'ASKED_REOPENED_stopped');
    const homes = (await requests()).filter(entry => (entry.method as string) === 'home').map(entry => entry.params);
    expect(homes.at(-1)).toEqual({ threadId: stopped.remoteSessionId, home: agentHome });
    for (const text of ['ASKED_OUTSIDE_stopped', 'REPLIED_OUTSIDE_stopped']) expect(texts(stopped.sessionId, text), text).toBe(1);
    expect(exchange(stopped.sessionId, 'ASKED_AFTER_stopped')).toEqual({ questions: 1, answers: 1 });
    await stop('stopped-reopened', stopped.sessionId);
    await elsewhere.daemon.stop();
    await machine.restart();

    const shared_ = await open('shared');
    await shared_.finish(await shared_.start('external-linked'));
    expect(rows(shared_.sessionId)).toEqual({ state: 'machine_only', text: [], count: 0 });

    const copied = await open('copied');
    const copy = await copied.start('import');
    await copy.settled('import finished', 'completed');
    expect(rows(copied.sessionId)).toMatchObject({ state: 'snapshot_complete', count: 2 });
    await copied.finish(await copied.start('external-linked'));
  }, 1_800_000);
});
