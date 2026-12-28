// @happier-test-preparation host-native
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, type ExternalSessionTakeoverStartInputV1, type SessionReadBatchResponseV1 } from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { callSocketRpc } from '@happier-dev/sync-client';
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainSession, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { createCliMachineRpcClient } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'takeover-without-import' });
/** OpenCode runs only with the real program at this path; its model is a stand-in. */
const realOpenCode = process.env.HAPPIER_E2E_REAL_OPENCODE;
const cleanups: Array<() => unknown> = [];

type Outside = Readonly<{
  env: Record<string, string>;
  source: Record<string, unknown>;
  remoteSessionId: string;
  /** What the Agent was given, one entry for each time it was asked. */
  asked(): Promise<string[]>;
  /** The other program, still open, writes too. */
  writeOutside?: (text: string) => Promise<void>;
  /** The conversation as the Agent keeps it, where the stand-in writes rows our page doesn't show. */
  kept?: () => Promise<string>;
}>;

/** A conversation held in the Agent itself, before Happier knows of it. */
const agents: Record<'claude' | 'opencode', (dir: string, project: string) => Promise<Outside>> = {
  claude: async (dir, project) => {
    const agent = await createIsolatedFakeClaudeControlShim({ testDir: dir, captureEnvironmentKeys: [], logFullStdin: true });
    const remoteSessionId = '99999999-9999-4999-8999-999999999999';
    const day = join(agent.configDir, 'projects', resolveClaudeProjectId(project));
    await mkdir(day, { recursive: true });
    const line = (role: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string, second: number) => JSON.stringify({
      type: role, uuid, parentUuid, sessionId: remoteSessionId, cwd: project, timestamp: `2026-12-24T00:00:0${second}.000Z`,
      message: role === 'user' ? { role, content: text } : { role, id: `msg-${uuid}`, type: 'message', model: 'stand-in', content: [{ type: 'text', text }] } });
    await writeFile(join(day, `${remoteSessionId}.jsonl`), `${line('user', 'u1', null, 'ASKED_OUTSIDE', 1)}\n${line('assistant', 'a1', 'u1', 'REPLIED_OUTSIDE', 2)}\n`);
    return { remoteSessionId, kept: async () => await readFile(join(day, `${remoteSessionId}.jsonl`), 'utf8'), source: { kind: 'claudeConfig', configDir: agent.configDir },
      env: { HAPPIER_CLAUDE_PATH: agent.executablePath, HAPPIER_CLAUDE_CONFIG_DIR: agent.configDir },
      asked: async () => (await readFakeClaudeLogEvents(agent.logPath).catch(() => []))
        .filter(event => event.type === 'invocation' || event.type === 'sdk_stdin').map(event => JSON.stringify(event)) };
  },
  opencode: async (dir, project) => {
    const requests: string[] = [];
    const env: Record<string, string> = { HAPPIER_OPENCODE_BACKEND_MODE: 'server', HAPPIER_OPENCODE_PATH: realOpenCode! };
    const model: Server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const messages = (JSON.parse(body || '{}') as { messages?: Array<{ role: string; content: unknown }> }).messages ?? [];
      requests.push(JSON.stringify(messages.filter(message => message.role !== 'system')));
      const last = JSON.stringify(messages.filter(message => message.role === 'user').at(-1)?.content ?? '').match(/ASKED_\w+/g)?.at(-1);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [delta, finish] of [[{ role: 'assistant', content: last ? last.replace('ASKED', 'REPLIED') : 'title' }, null], [{}, 'stop']] as const) {
        response.write(`data: ${JSON.stringify({ id: 'c1', created: 1, model: 'proof', object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}) })}\n\n`);
      }
      response.end('data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => { model.listen(0, '127.0.0.1', resolve); });
    cleanups.push(() => model.close());
    // Happier's own server deliberately ignores another data folder, so both programs get a home folder of this test.
    Object.assign(env, { HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: join(dir, '.config'), XDG_DATA_HOME: join(dir, '.local', 'share'),
      XDG_STATE_HOME: join(dir, '.local', 'state'), XDG_CACHE_HOME: join(dir, '.cache') });
    await mkdir(join(dir, '.config', 'opencode'), { recursive: true });
    await writeFile(join(dir, '.config', 'opencode', 'opencode.json'), JSON.stringify({ model: 'local/proof', small_model: 'local/proof',
      autoupdate: false, share: 'disabled', provider: { local: { npm: '@ai-sdk/openai-compatible', name: 'Local',
        options: { baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, apiKey: 'none' },
        models: { proof: { name: 'proof', limit: { context: 100_000, output: 4_000 } } } } } }));
    const probe = createServer();
    await new Promise<void>(resolve => { probe.listen(0, '127.0.0.1', resolve); });
    const { port } = probe.address() as AddressInfo;
    await new Promise(resolve => { probe.close(resolve); });
    const outside: ChildProcess = spawn(env.HAPPIER_OPENCODE_PATH!, ['serve', '--port', String(port), '--hostname', '127.0.0.1'],
      { cwd: project, env: { ...process.env, ...env }, stdio: 'inherit' });
    cleanups.push(() => { outside.kill(); });
    const http = async (path: string, body?: unknown) => {
      const answer = await fetch(`http://127.0.0.1:${port}${path}?directory=${encodeURIComponent(project)}`,
        { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
      return await answer.json() as { id?: string };
    };
    await waitFor(async () => await fetch(`http://127.0.0.1:${port}/global/health`, { signal: AbortSignal.timeout(5_000) }).then(answer => answer.ok, () => false), { timeoutMs: 60_000, context: 'the other program runs' });
    const { id } = await http('/session', {});
    const write = async (text: string) => { await http(`/session/${id}/message`, { parts: [{ type: 'text', text }] }); };
    await write('ASKED_OUTSIDE');
    return { env, remoteSessionId: id!, source: { kind: 'opencodeServer', directory: project, managedEndpoint: true },
      asked: async () => requests, writeOutside: write };
  },
};

describe('continuing a conversation begun outside Happier', () => {
  let home: ProjectDaemonFixture | undefined;
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    await home?.stop(); home = undefined;
  });

  const agentIds = realOpenCode ? ['claude', 'opencode'] as const : ['claude'] as const;
  const cases = [
    ...agentIds.flatMap(agentId => [
      { agentId, storage: 'machine_only', encryptionMode: 'plain', follow: false },
      { agentId, storage: 'snapshot_complete', encryptionMode: 'plain', follow: false },
      { agentId, storage: 'snapshot_complete', encryptionMode: 'encrypted', follow: false },
    ] as const),
    ...(realOpenCode ? [
      { agentId: 'opencode', storage: 'machine_only', encryptionMode: 'encrypted', follow: false },
      { agentId: 'opencode', storage: 'machine_only', encryptionMode: 'encrypted', follow: true },
    ] as const : []),
  ];

  it.each(cases)('$agentId $storage $encryptionMode with Follow $follow takes input after linked takeover and preserves the Home transcript', async ({ agentId, storage, encryptionMode, follow }) => {
    const testDir = run.testDir(`${agentId}-${storage}-${encryptionMode}${follow ? '-following' : ''}`);
    const project = join(testDir, 'project');
    await mkdir(project, { recursive: true });
    await mkdir(join(testDir, 'agent'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: project });
    const agent = await agents[agentId](join(testDir, 'agent'), project);
    const { remoteSessionId, source } = agent;

    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
      ...(encryptionMode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}), serverEnv: {
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: encryptionMode === 'plain' ? 'plain' : 'e2ee',
      } });
    const { server, sourceOptions } = home;
    const account = await home.createAccount('owner', encryptionMode === 'plain' ? { encryptionMode } : {});
    const machine = await home.enrollDaemon(account, { workspaceDir: project, env: agent.env });
    const machineId = machine.target.machineId;
    const database = join(server.dataDir, (await readdir(server.dataDir, { recursive: true })).map(String).find(name => name.endsWith('.sqlite'))!);
    const kept = (sessionId: string) => {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        return { ...db.prepare('select currentStorageState as state, (select count(*) from SessionMessage where sessionId = Session.id) as messages from Session where id = ?').get(sessionId) };
      } finally { db.close(); }
    };
    const rpc = createCliMachineRpcClient({ credentials: account.credentials, serverUrl: server.baseUrl });
    const rpcTimeoutMs = 600_000;
    const call = async (method: string, payload: unknown) => await rpc.call(`${machineId}:${method}`, payload, rpcTimeoutMs);
    const cli = async (label: string, args: string[]) => await runCliJson({ testDir, cliHomeDir: machine.homeDir, serverUrl: server.baseUrl,
      webappUrl: server.baseUrl, label, env: { ...process.env, NODE_OPTIONS: sourceOptions },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1], args, timeoutMs: 900_000 });

    type Candidate = Readonly<{ remoteSessionId: string; linkData?: unknown }>;
    let candidate: Candidate | undefined;
    let listed: Awaited<ReturnType<typeof call>> | undefined;
    await waitFor(async () => {
      listed = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST, { machineId, agentId, source, limit: 20 });
      candidate = listed.ok ? (listed.result as { candidates?: Candidate[] })?.candidates?.find(entry => entry.remoteSessionId === remoteSessionId) : undefined;
      return candidate !== undefined;
    }, { timeoutMs: 300_000, intervalMs: 5_000, context: 'the conversation is listed' })
      .catch((error: unknown) => { throw new Error(JSON.stringify(listed), { cause: error }); });
    const opened = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, { machineId, agentId, remoteSessionId,
      titleHint: 'Garden', directoryHint: project, source, ...(candidate?.linkData ? { linkData: candidate.linkData } : {}) });
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { ok: true, sessionId: expect.any(String) } });
    const sessionId = (opened as { result: { sessionId: string } }).result.sessionId;
    const linkedMetadata = await account.readSessionMetadata(sessionId);
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(linkedMetadata);
    if (!linked?.qualifiedIdentity) throw new Error('Expected a readable link');
    const statusInput = { machineId, sessionId, remoteSessionId, source: linked.source };
    const takeoverInput = { request: { v: 1, idempotencyKey: `takeover-${randomUUID()}`, sessionId,
      source: { machineId, remoteSessionId, qualifiedIdentity: linked.qualifiedIdentity, linkGeneration: String(linked.linkedAtMs) },
      plan: 'takeover', targetStorageMode: 'external-linked', targetDirectory: project, targetRuntimeMode: 'terminal' } satisfies ExternalSessionTakeoverStartInputV1['request'] };
    let takeOverFromApp = call;
    if (agentId === 'claude' && storage === 'machine_only' && encryptionMode === 'plain') {
      const { baseUrl } = server;
      const guest = await home.createAccount('Session guest', { encryptionMode: 'plain' });
      const requester = await home.createAccount('Session owner on shared computer', { encryptionMode: 'plain' });
      const [ownerId, guestId, requesterId] = await Promise.all(
        [account, guest, requester].map(({ auth }) => fetchAccountId(baseUrl, auth.token)),
      );
      for (const [member, username] of [[account, 'takeover_owner'], [guest, 'takeover_guest'], [requester, 'takeover_requester']] as const) {
        await setUsername(baseUrl, member.auth.token, username);
      }
      for (const [member, memberId] of [[guest, guestId], [requester, requesterId]] as const) {
        await addFriend(baseUrl, account.auth.token, memberId);
        await addFriend(baseUrl, member.auth.token, ownerId);
      }
      if (linkedMetadata === null) throw new Error('Expected linked Session metadata');
      const requesterSessionId = await createPlainSession({
        baseUrl, token: requester.auth.token, tag: 'requester-linked', metadata: linkedMetadata,
      });

      // The confirmed App Action uses this Machine socket without Session authorization or an admission proof.
      const appMachineCall = (token: string): typeof call => {
        const socket = createUserScopedSocketCollector(baseUrl, token, {
          autoReconnect: false, declareCurrentAccountStoredContentCompatibility: true,
        });
        cleanups.push(() => socket.close());
        socket.connect();
        return async (method, params) => {
          await waitFor(() => socket.isConnected(), { context: 'the App Account is signed in to Home' });
          let ack: unknown;
          try {
            const result = await callSocketRpc({
              socket: {
                emit: (event, data) => socket.emit(event, data),
                emitWithAck: (event, data) => socket.emitWithAck(event, data, rpcTimeoutMs),
              },
              target: { kind: 'machine', id: machineId }, method, params, content: { mode: 'plain' },
              signal: new AbortController().signal, timeoutMs: rpcTimeoutMs,
              onResponse: response => { ack = response; },
            });
            return { ok: true, result };
          } catch (error) {
            if (typeof ack !== 'object' || ack === null || !('ok' in ack) || ack.ok !== false) {
              throw new Error(`The App Machine socket did not return a usable ACK for ${method}`, { cause: error });
            }
            return ack as Awaited<ReturnType<typeof call>>;
          }
        };
      };
      takeOverFromApp = appMachineCall(account.auth.token);
      expect(await takeOverFromApp(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET_LEGACY, { ...statusInput, providerId: agentId }))
        .toMatchObject({ ok: true, result: { ok: true, canTakeOverDirect: true } });

      const assertRefused = async (label: string, appCall: typeof call, linkedSessionId: string, reason: string) => {
        for (const [method, input] of [
          [RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, { ...statusInput, agentId, sessionId: linkedSessionId }],
          [RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET_LEGACY, { ...statusInput, providerId: agentId, sessionId: linkedSessionId }],
          [RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, {
            request: { ...takeoverInput.request, sessionId: linkedSessionId, idempotencyKey: randomUUID() },
          }],
        ] as const) {
          expect(await appCall(method, input), `${label}: ${method}`).toMatchObject({
            ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorCode: reason, httpStatus: 403 },
          });
        }
      };
      const ownerHeaders = {
        Authorization: `Bearer ${account.auth.token}`,
        'Content-Type': 'application/json',
        ...currentSessionContentHeaders,
      };
      const guestCall = appMachineCall(guest.auth.token);
      for (const accessLevel of ['edit', 'view'] as const) {
        const grant = await fetchJson(`${baseUrl}/v2/sessions/access-grants/set`, {
          method: 'POST', headers: ownerHeaders,
          body: JSON.stringify({ sessionId, subject: { kind: 'account', accountId: guestId }, accessLevel, canApprovePermissions: false }),
        });
        expect(grant, JSON.stringify(grant.data)).toMatchObject({ status: 200, data: { grant: { accessLevel } } });
        await assertRefused(`Session guest with ${accessLevel}`, guestCall, sessionId, 'access_denied');
      }
      const requesterCall = appMachineCall(requester.auth.token);
      for (const [level, role] of [['view', 'use'], ['admin', 'manage']] as const) {
        const grant = await fetchJson(`${baseUrl}/v1/machines/${machineId}/access`, {
          method: 'PUT', headers: ownerHeaders,
          body: JSON.stringify({ principal: { kind: 'account', accountId: requesterId }, level }),
        });
        expect(grant, JSON.stringify(grant.data)).toMatchObject({ status: 200, data: { kind: 'saved', grant: { level }, readiness: 'ready' } });
        const openedMachine = await fetchJson(`${baseUrl}/v1/machines/${machineId}`, {
          headers: { ...currentSessionContentHeaders, Authorization: `Bearer ${requester.auth.token}` },
        });
        expect(openedMachine, JSON.stringify(openedMachine.data)).toMatchObject({
          status: 200, data: { machine: { access: { role, accessState: 'ready' } } },
        });
        await assertRefused(`Session owner with Machine ${role}`, requesterCall, requesterSessionId, 'custodian_only');
      }
    }
    const status = await takeOverFromApp(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, { ...statusInput, agentId });
    expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { runnerActive: false, canTakeOverDirect: true, canTakeOverPersist: true } });

    if (follow) {
      const followed = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET, {
        machineId, sessionId, agentId, remoteSessionId, source: linked.source, enabled: true,
      });
      expect(followed, JSON.stringify(followed)).toMatchObject({
        ok: true, result: { ok: true, enabled: true, leaseActive: true },
      });
    }

    type OperationResult = { result: { progress: { operationId: string; revision: number } } };
    const waitForCompleted = async (operationId: string, context: string) => await waitFor(async () => {
      const { externalSessionOperationV1: current } = await account.readSessionMetadata(sessionId) as {
        externalSessionOperationV1?: { progress: { operationId: string; status: string } };
      };
      if (current?.progress.operationId !== operationId) return false;
      if (current.progress.status === 'failed') throw new Error(JSON.stringify(current.progress));
      return current.progress.status === 'completed';
    }, { timeoutMs: 300_000, intervalMs: 1_000, failFast: true, context });
    const readAppSession = async () => {
      const result = await fetchJson<SessionReadBatchResponseV1>(`${server.baseUrl}/v2/sessions/read-batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${account.auth.token}`,
          'Content-Type': 'application/json',
          'x-happier-account-stored-content-protocol': '4',
        },
        body: JSON.stringify({ sessionIds: [sessionId], includeSnapshot: true, includeTurns: false }),
      });
      expect(result.status).toBe(200);
      const detail = result.data?.results[0]?.detail;
      if (detail?.status !== 200) throw new Error('The imported Session is missing from the Account read');
      return detail.body.session;
    };
    if (storage === 'snapshot_complete') {
      const imported = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, { request: {
        v: 1, idempotencyKey: `import-${randomUUID()}`, sessionId,
        plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null,
      } });
      expect(imported, JSON.stringify(imported)).toMatchObject({ ok: true, result: { ok: true, progress: { operationId: expect.any(String) } } });
      await waitForCompleted((imported as OperationResult).result.progress.operationId, 'the outside transcript is published');
      const snapshot = await readAppSession();
      expect(snapshot).not.toHaveProperty('pendingVersion');
      expect(snapshot).not.toHaveProperty('pendingCount');
      expect(kept(sessionId).messages).toBeGreaterThan(0);
    }
    const originalHomeTranscript = kept(sessionId);
    expect(originalHomeTranscript.state).toBe(storage);
    if (storage === 'machine_only') expect(originalHomeTranscript.messages).toBe(0);

    const started = await takeOverFromApp(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, takeoverInput);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { ok: true, progress: { operationId: expect.any(String), revision: expect.any(Number) } } });
    const { operationId } = (started as OperationResult).result.progress;
    await waitForCompleted(operationId, 'taken over');

    const page = async () => {
      const answer = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE, { machineId, agentId, remoteSessionId, source: linked.source, direction: 'older' });
      return ((answer as { result?: { items?: unknown[] } }).result?.items ?? []).map(item => JSON.stringify(item));
    };
    const words = ['ASKED_OUTSIDE'];
    const exchange = async (text: string) => {
      const sent = await cli(text.toLowerCase(), ['session', 'send', sessionId, text, '--wait', '--json']);
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      await waitFor(async () => (await agent.asked()).some(entry => entry.includes(text)), { timeoutMs: 180_000, intervalMs: 1_000, context: `the Agent received ${text}` });
      words.push(text);
    };
    if (storage === 'machine_only' && encryptionMode === 'encrypted') {
      const text = 'ASKED_IN_APP';
      const sent = await account.withPersonActionClient(async (_execute, compose) => await compose(sessionId, text));
      expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      await waitFor(async () => (await agent.asked()).some(entry => entry.includes(text)),
        { timeoutMs: 180_000, context: 'the Agent received the first App message' });
      words.push(text);
    }
    if (storage === 'snapshot_complete') {
      const row = await readAppSession();
      const text = 'ASKED_IN_APP';
      const sent = await account.withPersonActionClient(async (_execute, compose) => await compose(sessionId, text));
      expect({ pendingVersion: row.pendingVersion, pendingCount: row.pendingCount, sent }).toMatchObject({
        pendingVersion: expect.any(Number), pendingCount: 0, sent: { type: 'success' },
      });
      await waitFor(async () => (await agent.asked()).some(entry => entry.includes(text)),
        { timeoutMs: 180_000, context: 'the Agent received the App message' });
      words.push(text);
    }
    await exchange('ASKED_AFTER');
    if (agent.writeOutside) { await agent.writeOutside('ASKED_OTHERPROGRAM'); words.push('ASKED_OTHERPROGRAM'); }
    await exchange('ASKED_AGAIN');
    expect((await cli('stop', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
    await exchange('ASKED_REOPENED');
    if (storage === 'snapshot_complete') {
      expect((await cli('stop-before-restart', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
      await machine.restart();
      await exchange('ASKED_AFTER_DAEMON_RESTART');
    }

    // One native conversation holds everything, in order. The Home retains the original publication.
    // The stand-in for Claude leaves out what our page needs to follow a conversation, so its own file decides there.
    const items = agent.kept ? (await agent.kept()).split('\n') : await page();
    const places = words.map(word => items.findIndex(item => item.includes(word)));
    expect(places.every(place => place >= 0), JSON.stringify(places)).toBe(true);
    expect(places).toEqual([...places].sort((left, right) => left - right));
    expect(kept(sessionId)).toEqual(originalHomeTranscript);
  }, 1_800_000);
});

it('imports a stopped Claude conversation linked without a directory hint and delivers the first composer message', async () => {
  const testDir = run.testDir('claude-persisted-encrypted');
  const project = join(testDir, 'project');
  await mkdir(project, { recursive: true });
  await mkdir(join(testDir, 'agent'), { recursive: true });
  const agent = await agents.claude(join(testDir, 'agent'), project);
  const { remoteSessionId, source } = agent;
  const home = await startProjectDaemonFixture({
    testDir,
    dbProvider: 'sqlite',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
    },
  });
  try {
    const account = await home.createAccount('owner');
    const machine = await home.enrollDaemon(account, { workspaceDir: project, env: agent.env });
    const machineId = machine.target.machineId;
    const rpc = createCliMachineRpcClient({ credentials: account.credentials, serverUrl: home.server.baseUrl });
    const call = (method: string, payload: unknown) => rpc.call(`${machineId}:${method}`, payload, 600_000);

    const opened = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, {
      machineId, agentId: 'claude', remoteSessionId, source,
    });
    expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { ok: true, created: true, sessionId: expect.any(String) } });
    const sessionId = (opened as { result: { sessionId: string } }).result.sessionId;
    const metadata = await account.readSessionMetadata(sessionId);
    expect(metadata.path).toBe('');
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata);
    if (!linked?.qualifiedIdentity) throw new Error('Expected the daemon to create a qualified link');
    const status = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, {
      machineId, sessionId, agentId: 'claude', remoteSessionId, source: linked.source,
    });
    expect(status, JSON.stringify(status)).toMatchObject({
      ok: true, result: { machineOnline: true, runnerActive: false, canTakeOverPersist: true },
    });

    // Confirm Import and take over before the composer submits its draft.
    const draft = 'ASKED_IN_APP';
    const started = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, { request: {
      v: 1, idempotencyKey: randomUUID(), sessionId,
      source: { machineId, remoteSessionId, qualifiedIdentity: linked.qualifiedIdentity, linkGeneration: String(linked.linkedAtMs) },
      plan: 'takeover', targetStorageMode: 'persisted', targetDirectory: project, targetRuntimeMode: 'terminal',
    } satisfies ExternalSessionTakeoverStartInputV1['request'] });
    expect(started, JSON.stringify(started)).toMatchObject({
      ok: true, result: { ok: true, progress: { operationId: expect.any(String) } },
    });
    const { operationId } = (started as { result: { progress: { operationId: string } } }).result.progress;
    await waitFor(async () => {
      const current = (await account.readSessionMetadata(sessionId)).externalSessionOperationV1 as
        { progress: { operationId: string; status: string; currentStorageState: string } } | undefined;
      if (current?.progress.operationId !== operationId) return false;
      if (current.progress.status === 'failed') throw new Error(JSON.stringify(current.progress));
      if (current.progress.status !== 'completed') return false;
      expect(current.progress.currentStorageState).toBe('hosted');
      return true;
    }, { timeoutMs: 300_000, intervalMs: 1_000, failFast: true, context: 'import and takeover completes' });

    await account.withPersonActionClient(async (_execute, compose, openSession) => {
      const conversation = await openSession(sessionId);
      try {
        await waitFor(() => conversation.text().includes('REPLIED_OUTSIDE'),
          { timeoutMs: 180_000, context: 'the imported outside reply is visible' });
        const sent = await compose(sessionId, draft);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
        await waitFor(async () => (await agent.asked()).some(entry => entry.includes(draft)),
          { timeoutMs: 180_000, context: 'the resumed Agent receives the first composer message' });
      } finally {
        conversation.close();
      }
    });
  } finally {
    await home.stop();
  }
});
