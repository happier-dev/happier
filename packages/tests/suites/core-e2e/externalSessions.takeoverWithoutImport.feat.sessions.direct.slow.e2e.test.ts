// @happier-test-preparation host-native
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, type ExternalSessionTakeoverStartInputV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveClaudeProjectId } from '../../src/testkit/claudeProjectId.cjs';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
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

describe('taking over a conversation begun outside Happier without an import', () => {
  let home: ProjectDaemonFixture | undefined;
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    await home?.stop(); home = undefined;
  });

  it.each(realOpenCode ? ['claude', 'opencode'] as const : ['claude'] as const)('goes on in the same %s conversation and keeps no message on the Home', async (agentId) => {
    const testDir = run.testDir(agentId);
    const project = join(testDir, 'project');
    await mkdir(project, { recursive: true });
    await mkdir(join(testDir, 'agent'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: project });
    const agent = await agents[agentId](join(testDir, 'agent'), project);
    const { remoteSessionId, source } = agent;

    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
    const { server, sourceOptions } = home;
    const account = await home.createAccount('owner', { encryptionMode: 'plain' });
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
    const call = async (method: string, payload: unknown) => await rpc.call(`${machineId}:${method}`, payload, 600_000);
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
    const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(await account.readSessionMetadata(sessionId));
    if (!linked?.qualifiedIdentity) throw new Error('Expected a readable link');
    const status = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, { machineId, sessionId, agentId, remoteSessionId, source: linked.source });
    expect(status, JSON.stringify(status)).toMatchObject({ ok: true, result: { runnerActive: false, canTakeOverDirect: true, canTakeOverPersist: true } });

    type Answer = { ok: boolean; progress?: { operationId: string; revision: number } };
    const started = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, { request: { v: 1, idempotencyKey: `takeover-${randomUUID()}`, sessionId,
      source: { machineId, remoteSessionId, qualifiedIdentity: linked.qualifiedIdentity, linkGeneration: String(linked.linkedAtMs) },
      plan: 'takeover', targetStorageMode: 'external-linked', targetDirectory: project, targetRuntimeMode: 'terminal' } satisfies ExternalSessionTakeoverStartInputV1['request'] });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { ok: true } });
    const { operationId, revision } = (started as unknown as { result: Answer }).result.progress!;
    const resumed = await call(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME, { sessionId, operationId, revision });
    expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true, result: { ok: true } });
    await waitFor(async () => {
      const { externalSessionOperationV1: current } = await account.readSessionMetadata(sessionId) as { externalSessionOperationV1?: { progress: { status: string } } };
      if (current?.progress.status === 'failed') throw new Error(JSON.stringify(current.progress));
      return current?.progress.status === 'completed';
    }, { timeoutMs: 300_000, intervalMs: 1_000, failFast: true, context: 'taken over' });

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
    await exchange('ASKED_AFTER');
    if (agent.writeOutside) { await agent.writeOutside('ASKED_OTHERPROGRAM'); words.push('ASKED_OTHERPROGRAM'); }
    await exchange('ASKED_AGAIN');
    expect((await cli('stop', ['session', 'stop', sessionId, '--json'])).ok).toBe(true);
    await exchange('ASKED_REOPENED');

    // One conversation holds everything, in order, and the Home none of it.
    // The stand-in for Claude leaves out what our page needs to follow a conversation, so its own file decides there.
    const items = agent.kept ? (await agent.kept()).split('\n') : await page();
    const places = words.map(word => items.findIndex(item => item.includes(word)));
    expect(places.every(place => place >= 0), JSON.stringify(places)).toBe(true);
    expect(places).toEqual([...places].sort((left, right) => left - right));
    expect(kept(sessionId)).toEqual({ state: 'machine_only', messages: 0 });
  }, 1_800_000);
});
