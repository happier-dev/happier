// OpenCode integration maintainers run this file with HAPPIER_MCP_REAL_VENDOR=1 and a native OpenCode CLI on PATH or in HAPPIER_MCP_OPENCODE_BIN.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterEach, describe, expect, it } from 'vitest';

import { readOpenCodeCliVersionDialect, type OpenCodeServerDialect } from '../runtime/server/dialect.js';
import { buildOpenCodeSessionMcpProjection } from '../runtime/server/mcpRegistration.js';
import { createOpenCodeServerClient, type OpenCodeRuntimeFetch } from '../runtime/server/openCodeServerClient.js';
import { buildOpenCodeManagedServerSpawnSpec } from '../runtime/server/spawnSpec.js';
import { createOpenCodeAgentRuntime } from '../runtime/nativeRuntime.js';
import { buildOpenCodeSessionScopedPermissionRuleset } from './policy.js';

// Runs the installed OpenCode with the rules Happier writes, so OpenCode's own names and rule order decide.
// The only simulated peers are a loopback model that always tries the tool it is told to, and a stdio MCP server.
const realVendor = process.env.HAPPIER_MCP_REAL_VENDOR === '1';
const openCodeBin = process.env.HAPPIER_MCP_OPENCODE_BIN ?? 'opencode';

const MCP_SERVER_SCRIPT = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const tools = ['session_list', 'settings_list'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }));
rl.on('line', line => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === 'initialize'
    ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : message.method === 'tools/list' ? { tools } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});
`;

type ModelRequest = { tools?: { function: { name: string } }[]; messages: { role: string; content?: unknown }[] };
type ScriptedPrompt = 'use the shell' | 'use a child' | 'write a file';
type Configuration = Readonly<{ workspaceWrites?: 'deny'; allowedTools?: readonly string[]; unlistedTools?: 'deny' }>;

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address');
  return address.port;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await once(child, 'exit');
}

async function readDialect(): Promise<OpenCodeServerDialect> {
  const child = spawn(openCodeBin, ['--version'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  await once(child, 'close');
  const dialect = readOpenCodeCliVersionDialect(output);
  if (!dialect) throw new Error(`Unknown OpenCode version: ${output}`);
  return dialect;
}

async function createHome() {
  const home = await mkdtemp(join(tmpdir(), 'happier-opencode-policy-'));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, 'project');
  await mkdir(directory);
  return { home, directory };
}

/** A model that makes the named calls, whatever OpenCode offers it. */
async function startScriptedModel(dialect: OpenCodeServerDialect, text: ScriptedPrompt, times = 1, directory = '') {
  // OpenCode also asks for a title with the same text and no tools, so the turn's own offer is the union.
  const offered = new Set<string>();
  let turnSettled!: () => void;
  const settled = new Promise<void>(resolve => { turnSettled = resolve; });
  const model = createServer(async (incoming, response) => {
    let raw = '';
    for await (const chunk of incoming) raw += String(chunk);
    const request = JSON.parse(raw) as ModelRequest;
    const asked = JSON.stringify(request.messages.filter(message => message.role === 'user'));
    const isMain = asked.includes(text);
    const answered = request.messages.some(message => message.role === 'tool');
    if (isMain && !answered) for (const tool of request.tools ?? []) offered.add(tool.function.name);
    const call = answered ? null
      : asked.includes('use the shell')
        ? { name: dialect === 'v1' ? 'bash' : 'shell', arguments: { command: 'touch made', description: 'make a file' } }
        : asked.includes('write a file')
          ? { name: 'write', arguments: { filePath: join(directory, 'made'), content: 'edited' } }
        : asked.includes('use a child')
          ? { name: dialect === 'v1' ? 'task' : 'subagent', arguments: { description: 'child', prompt: 'use the shell',
              ...(dialect === 'v1' ? { subagent_type: 'general' } : { agent: 'general' }) } } : null;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: unknown, finish: string | null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk',
      created: 0, model: 'scripted', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (call) {
      send({ role: 'assistant', tool_calls: Array.from({ length: times }, (_, index) => ({ index, id: `call_${index + 1}`, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }, null);
      send({}, 'tool_calls');
    } else {
      send({ role: 'assistant', content: 'done' }, null);
      send({}, 'stop');
    }
    response.end('data: [DONE]\n\n');
    // A child can outlive its parent's answer, so an offered child ends the turn once it has tried its own call.
    const childOffered = text === 'use a child' && offered.has(dialect === 'v1' ? 'task' : 'subagent');
    if (answered && (childOffered ? !isMain : isMain)) turnSettled();
  });
  const modelPort = await listen(model);
  cleanups.push(async () => { model.closeAllConnections(); model.close(); });
  return { offered, settled, config: { model: 'scripted/scripted', provider: { scripted: { npm: '@ai-sdk/openai-compatible', name: 'Scripted',
    options: { baseURL: `http://127.0.0.1:${modelPort}/v1`, apiKey: 'unused' }, models: { scripted: { name: 'Scripted', tool_call: true } } } } } };
}

/** One turn over ACP, launched as Happier launches it. Every question is answered with yes and recorded. */
async function runAcpTurn(
  configuration: Pick<NonNullable<AgentSessionOpenRequest['configuration']>, 'allowedTools' | 'unlistedTools' | 'workspaceWrites'>,
  intent: NonNullable<AgentSessionOpenRequest['configuration']>['permissionIntent']['value'],
  ownAgentRules = false,
  inherited: object = {},
  answer: 'once' | 'reject' = 'once',
  mode: 'plan' | 'build' | null = null,
  text: ScriptedPrompt = 'use the shell',
  closedInPlan = false,
) {
  const dialect = await readDialect();
  const { home, directory } = await createHome();
  const { offered, settled, config } = await startScriptedModel(dialect, text, 1, directory);
  let wentOn = false;
  void settled.then(() => { wentOn = true; });
  // A person's own config that opens everything, for all Agents and for the default one. Session rules win over both on the server.
  const open = { read: 'allow', edit: 'allow', bash: 'allow' };
  await writeFile(join(directory, 'opencode.json'), JSON.stringify({ permission: open, ...(ownAgentRules ? { agent: { build: { permission: open } } } : {}) }));
  let asked = 0;
  const launch = async (chosen: typeof configuration, mode: 'plan' | 'build' | null) => {
    let env: Readonly<Record<string, string>> = {};
    const runtime = createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' },
      signal: new AbortController().signal });
    await runtime.sessions!.open({ kind: 'create', sessionId: 'acp-policy', cwd: directory,
      // Happier's own server brings hundreds of rules, which have to fit into the launch environment.
      mcpServers: { happier: { command: process.execPath } },
      launchEnvironment: { values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...inherited, ...config }) }, unset: [] },
      configuration: { mode: { value: mode, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: intent, updatedAtMs: 0 }, options: {}, ...chosen } }, {
      protocols: { acp: { open: async (request: AgentSessionOpenRequest) => {
        env = request.launchEnvironment?.values ?? {};
        return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
      } } },
      services: { settings: { forScope: () => ({ get: async () => null }) }, connectedAccounts: { getBinding: async () => null,
        watch: (_purpose: string, listener: (event: { kind: 'resync' }) => void) => { listener({ kind: 'resync' }); return { dispose() {} }; } } },
    } as unknown as AgentSessionRuntimeContext);

    const agent = spawn(openCodeBin, ['acp'], { cwd: directory, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...env, PATH: process.env.PATH, HOME: home } });
    cleanups.push(() => stop(agent));
    const pending = new Map<number, { resolve: (value: { sessionId: string }) => void; reject: (error: Error) => void }>();
    const write = (message: object) => agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    agent.once('exit', () => { for (const { reject } of pending.values()) reject(new Error('OpenCode stopped')); });
    createInterface({ input: agent.stdout }).on('line', line => {
      const message = JSON.parse(line);
      if (message.method === 'session/request_permission') {
        asked += 1;
        write({ id: message.id, result: { outcome: { outcome: 'selected', optionId: answer } } });
      } else if (message.method === undefined) {
        const call = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) call?.reject(new Error(JSON.stringify(message.error)));
        else call?.resolve(message.result);
      }
    });
    let id = 0;
    const call = (method: string, params: object) => new Promise<{ sessionId: string }>((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      write({ id, method, params });
    });
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return { agent, call };
  };
  let sessionId: string | undefined;
  if (closedInPlan) {
    const planning = await launch({ workspaceWrites: 'deny' }, 'plan');
    ({ sessionId } = await planning.call('session/new', { cwd: directory, mcpServers: [] }));
    await planning.call('session/set_mode', { sessionId, modeId: 'plan' });
    await planning.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'only look' }] });
    await stop(planning.agent);
  }
  const { call } = await launch(configuration, mode);
  if (sessionId) await call('session/load', { sessionId, cwd: directory, mcpServers: [] });
  else ({ sessionId } = await call('session/new', { cwd: directory, mcpServers: [] }));
  if (mode) await call('session/set_mode', { sessionId, modeId: mode });
  await call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  return { dialect, asked, wentOn, madeFile: existsSync(join(directory, 'made')), offered: [...offered].sort() };
}

/** One turn in which the model makes the named calls: in yolo, or asking a person who rejects the first of `rejectedOf` waiting calls. */
async function runTurn(configuration: Configuration, text: 'use the shell' | 'use a child', enabledTools?: readonly string[], rejectedOf = 0) {
  const permissionMode = rejectedOf ? 'default' : 'yolo';
  const dialect = await readDialect();
  const { home, directory } = await createHome();
  await writeFile(join(home, 'mcp.cjs'), MCP_SERVER_SCRIPT);
  const { offered, settled, config } = await startScriptedModel(dialect, text, rejectedOf || 1);

  const spec = buildOpenCodeManagedServerSpawnSpec({
    id: 'opencode-server', dialect, systemToolId: 'opencode-cli', permissionMode,
    workspaceWrites: configuration.workspaceWrites,
    ...(rejectedOf ? {} : { configParts: [config] }),
  });
  // A Session without a Provider starts on the person's own config file.
  if (rejectedOf) await writeFile(join(directory, 'opencode.json'), JSON.stringify(config));
  if (spec.mode.kind !== 'spawn') throw new Error('Expected a spawned server');
  const portProbe = createServer();
  const port = await listen(portProbe);
  await new Promise<void>(resolve => { portProbe.close(() => resolve()); });
  const server = spawn(openCodeBin, [...spec.mode.launch.args!, '--port', String(port)], {
    cwd: directory, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...spec.mode.launch.env, PATH: process.env.PATH, HOME: home, OPENCODE_SERVER_PASSWORD: 'fixture' },
  });
  let output = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output += String(chunk); });
  cleanups.push(() => stop(server));
  const authorization = `Basic ${Buffer.from('opencode:fixture').toString('base64')}`;
  const health = spec.healthCheck?.kind === 'http' && spec.healthCheck.target.kind === 'servicePath' ? spec.healthCheck.target.path : '';
  const healthPath = dialect === 'v2' ? '/api/info' : health;
  const deadline = Date.now() + 60_000;
  while (!(await fetch(`http://127.0.0.1:${port}${healthPath}`, { headers: { authorization },
    // V1 can accept a request before it is ready and then never answer it.
    signal: AbortSignal.timeout(3_000) }).then(r => r.ok, () => false))) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`OpenCode did not start: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  const request: OpenCodeRuntimeFetch = async input => await fetch(`http://127.0.0.1:${port}${input.url}`, {
    method: input.method, headers: { ...input.headers, authorization },
    ...(input.body === undefined || input.body === null ? {} : { body: input.body as string }), signal: input.signal,
  });
  const client = createOpenCodeServerClient({ transport: { request, fetch: async () => { throw new Error('unused'); } },
    directory, dialect, signal: new AbortController().signal });
  const projection = buildOpenCodeSessionMcpProjection('run-1', { happier: { command: process.execPath, args: [join(home, 'mcp.cjs')],
    ...(enabledTools ? { enabledTools } : {}) } });
  const [happier] = projection.registrations;
  await expect(client.mcpAdd({ directory, name: happier!.projectedName, config: happier!.config, exposeNativeTools: true }))
    .resolves.toEqual({ status: 'connected' });
  const session = await client.sessionCreate({ directory, permissions: buildOpenCodeSessionScopedPermissionRuleset(
    permissionMode, projection, undefined, configuration) });
  // OpenCode 1 answers this request only when the turn is over.
  const prompted = client.sessionPromptAsync({ directory, sessionId: session.id, text, model: { providerID: 'scripted', modelID: 'scripted' } });
  let wentOn = true;
  if (rejectedOf) {
    let waiting: readonly unknown[] = [];
    await expect.poll(async () => { waiting = await client.permissionList(); return waiting.length; }, { timeout: 30_000 }).toBe(rejectedOf);
    // OpenCode refuses the other waiting calls itself.
    for (const { id } of waiting.slice(0, 1) as { id: string }[]) {
      await client.permissionReply({ requestId: id, sessionId: session.id, reply: 'reject', message: 'This request was refused.' });
    }
    wentOn = await Promise.race([settled.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 15_000))]);
  } else await settled;
  await prompted;
  return {
    wentOn, dialect, madeFile: existsSync(join(directory, 'made')),
    offered: [...offered].map(name => name.replace(`${happier!.projectedName}_`, 'happier_')).sort(),
  };
}

describe.skipIf(!realVendor)('OpenCode permission rules in the installed OpenCode', () => {
  const shell = (dialect: OpenCodeServerDialect) => dialect === 'v1' ? 'bash' : 'shell';
  const child = (dialect: OpenCodeServerDialect) => dialect === 'v1' ? 'task' : 'subagent';

  it('leaves full access open without a rule', async () => {
    const { dialect, madeFile, offered } = await runTurn({}, 'use the shell');
    expect(madeFile).toBe(true);
    expect(offered).toEqual(expect.arrayContaining([shell(dialect), child(dialect), 'edit', 'happier_settings_list']));
  }, 120_000);

  it('offers only tools that cannot change files when workspace writes are denied', async () => {
    const { offered, madeFile } = await runTurn({ workspaceWrites: 'deny' }, 'use the shell');
    expect(madeFile).toBe(false);
    expect(offered).toEqual(expect.arrayContaining(['read', 'glob', 'grep', 'webfetch', 'skill', 'happier_session_list']));
    // Anything OpenCode adds later has to be judged here before a Role without write access gets it.
    expect(offered.filter(name => !['read', 'glob', 'grep', 'webfetch', 'websearch', 'skill', 'todowrite', 'question', 'lsp',
      'opencode_list_mcp_resources', 'opencode_read_mcp_resource',
      'happier_session_list', 'happier_settings_list'].includes(name))).toEqual([]);
  }, 120_000);

  it('leaves a child full access without a rule', async () => {
    expect(await runTurn({}, 'use a child')).toMatchObject({ madeFile: true });
  }, 120_000);

  it('does not let a child change files when workspace writes are denied', async () => {
    expect(await runTurn({ workspaceWrites: 'deny' }, 'use a child')).toMatchObject({ madeFile: false });
  }, 120_000);

  it('offers exactly the listed tools, those of an MCP server included', async () => {
    const result = await runTurn({ allowedTools: ['Read', 'mcp__happier__session_list'], unlistedTools: 'deny' }, 'use the shell', ['session_list']);
    expect(result).toMatchObject({ madeFile: false, offered: ['happier_session_list', 'read'] });
  }, 120_000);

  it('runs a listed shell and offers nothing else', async () => {
    const { dialect, madeFile, offered } = await runTurn({ allowedTools: ['Bash'], unlistedTools: 'deny' }, 'use the shell', []);
    expect({ madeFile, offered }).toEqual({ madeFile: true, offered: [shell(dialect)] });
  }, 120_000);

  it('holds a listed child to the same list', async () => {
    const { dialect, madeFile, offered } = await runTurn({ allowedTools: ['Task'], unlistedTools: 'deny' }, 'use a child', []);
    expect({ madeFile, offered }).toEqual({ madeFile: false, offered: [child(dialect)] });
  }, 120_000);

  it('offers no tool for an empty list', async () => {
    expect(await runTurn({ allowedTools: [], unlistedTools: 'deny' }, 'use the shell', [])).toMatchObject({ madeFile: false, offered: [] });
  }, 120_000);

  it.each([
    ['yolo', {}, { asked: 0, madeFile: true }],
    ['default', {}, { asked: 1, madeFile: true }],
    ['read-only', {}, { asked: 0, madeFile: false, offered: expect.arrayContaining(['read']) }],
    ['plan', {}, { asked: 0, madeFile: false, offered: expect.arrayContaining(['read']) }],
    ['read-only', { allowedTools: [], unlistedTools: 'deny' }, { asked: 0, madeFile: false, offered: [] }],
  ] as const)('keeps the permission mode over ACP: %s %o', async (intent, configuration, expected) => {
    expect(await runAcpTurn(configuration, intent)).toMatchObject(expected);
  }, 120_000);

  it.each((['write a file', 'use the shell', 'use a child'] as const).flatMap(text => [['plan', text], ['build', text]] as const))(
    'changes files only in Build over ACP with Full access: %s, asked to %s', async (mode, text) => {
      expect(await runAcpTurn(mode === 'plan' ? { workspaceWrites: 'deny' } : {}, 'yolo', false, {}, 'once', mode, text))
        .toMatchObject({ asked: 0, madeFile: mode === 'build' });
    }, 120_000);

  it.each([['default', 1], ['yolo', 0]] as const)('follows %s rights over ACP once a conversation closed in Plan is opened in Build', async (intent, asked) => {
    expect(await runAcpTurn({}, intent, false, {}, 'once', 'build', 'write a file', true)).toMatchObject({ asked, madeFile: true });
  }, 120_000);

  it.each([1, 2])('goes on after a person rejects one of %i waiting calls', async calls => {
    expect(await runTurn({}, 'use the shell', [], calls)).toMatchObject({ madeFile: false, wentOn: true });
  }, 120_000);

  it('goes on after a person rejects a call over ACP', async () => {
    const { dialect, ...result } = await runAcpTurn({}, 'default', false, {}, 'reject');
    // OpenCode 2 ends the turn over ACP itself and has no setting for it.
    expect(result).toMatchObject({ asked: 1, madeFile: false, wentOn: dialect === 'v1' });
  }, 120_000);

  it.each([{ permission: { bash: 'allow' } }, { tools: { bash: true } }])(
    'keeps Plan over ACP when inherited config opens it: %o', async plan => {
      expect(await runAcpTurn({ workspaceWrites: 'deny' }, 'yolo', false, { mode: { plan } }, 'once', 'plan')).toMatchObject({ asked: 0, madeFile: false });
    }, 120_000);

  it('keeps Read only over ACP when the default Agent has rules of its own', async () => {
    expect(await runAcpTurn({}, 'read-only', true)).toMatchObject({ asked: 0, madeFile: false });
  }, 120_000);

  it.each([
    { agents: { build: { permissions: [{ action: 'shell', resource: '*', effect: 'allow' }] } } },
    { mode: { build: { permission: { bash: 'allow' } } } },
    { mode: { build: { tools: { bash: true } } } },
  ])('keeps Read only over ACP when inherited config describes the default Agent: %o', async inherited => {
    // OpenCode 1 does not know `agents`.
    if ('agents' in inherited && await readDialect() === 'v1') return;
    expect(await runAcpTurn({}, 'read-only', false, inherited)).toMatchObject({ asked: 0, madeFile: false });
  }, 120_000);
});
