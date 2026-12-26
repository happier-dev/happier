// Codex integration release QA runs this file on Unix with HAPPIER_CODEX_NATIVE_TEST_BIN set to the native Codex CLI.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCodexNativeUpstreamProvider } from '../../providerBinding/runtimeConfig.js';
import { createCodexNativeAppServerClient } from './client.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime, waitForCodexAppServerRuntimeTurnCompletion } from './runtime.js';
import { createCodexNativeAppServerExecutionRunConversationRuntime } from './native.js';
import { connectManagedJsonRpcTestClient } from '../../../../../../../apps/cli/src/testkit/process/managedJsonRpc';

// Opt-in real-provider boundary: no Account credentials or external model calls.
// Use the exact supported binary via HAPPIER_CODEX_NATIVE_TEST_BIN.
const nativeBinary = process.env.HAPPIER_CODEX_NATIVE_TEST_BIN;

function nativeSocketExec(cwd: string): ExecService {
  const connectJsonRpc: ExecService['clients']['connectJsonRpc'] = (spec, options) => connectManagedJsonRpcTestClient({
    cwd, socketPath: spec.endpoint.socketPath, maxFrameBytes: spec.maxFrameBytes,
    requestTimeoutMs: spec.requestTimeoutMs, signal: options?.signal,
  });
  // The externally started test process exercises only the SDK socket connection.
  return { clients: { connectJsonRpc } } as ExecService;
}

describe.skipIf(!nativeBinary || process.platform === 'win32')('native Codex rollout persistence', () => {
  it('settles fresh and resumed Runs against a closed custom Provider through native terminal evidence', async () => {
    const root = await mkdtemp('/tmp/cr-');
    const env = { PATH: process.env.PATH ?? '', HOME: root, CODEX_HOME: root, CODEX_SQLITE_HOME: join(root, 'sqlite') };
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Missing closed Provider address');
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const socketPath = join(root, 'native.sock');
    // A process-level true value proves that each thread's Run policy wins.
    const child = spawn(nativeBinary!, ['-c', 'features.unbounded_connection_retries=true',
      'app-server', '--listen', `unix://${socketPath}`], { cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'] });
    const exited = once(child, 'exit');
    const exec = nativeSocketExec(root);
    const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
    const providerInfo = { name: 'Happier provider' as const, base_url: `http://127.0.0.1:${address.port}/v1`,
      wire_api: 'responses' as const, requires_openai_auth: false as const, supports_websockets: false as const };
    const opened: Array<ReturnType<typeof createCodexNativeAppServerExecutionRunConversationRuntime>> = [];
    let threadId: string | undefined;
    try {
      await expect.poll(async () => {
        if (child.exitCode !== null) throw new Error('Native retry fixture exited before socket readiness');
        return await stat(socketPath).then(() => true, () => false);
      }).toBe(true);
      for (const kind of ['create', 'resume'] as const) {
        const requests: Array<{ method: string; params: unknown }> = [];
        const runtime = createCodexAppServerRuntime({
          executionRunId: `closed-provider-${kind}`, directory: root, initialModelId: 'gpt-5',
          initialPermissionMode: 'read-only', processEnv: env,
          initialProviderBinding: { v: 1, modelProvider, config: { [`model_providers.${modelProvider}`]: providerInfo } },
          host: { baseProcessEnv: env, logger: { debug() {}, warn() {} }, createClient: async () => {
            const client = await createCodexNativeAppServerClient({ exec, processEnv: env,
              transport: { kind: 'unixWebSocket', socketPath, realtimeConversationAdvertised: false } });
            return { ...client, request: async (method, params, options) => {
              if (method === 'thread/start' || method === 'thread/resume') requests.push({ method, params });
              return await client.request(method, params, options);
            } };
          } },
        });
        const run = createCodexNativeAppServerExecutionRunConversationRuntime(runtime, `closed-provider-${kind}`);
        opened.push(run);
        const events: AgentExecutionRunConversationEventV1[] = [];
        let settle!: () => void;
        const terminal = new Promise<void>(resolve => { settle = resolve; });
        run.watch(event => {
          events.push(event);
          if (event.kind === 'turn-failed') settle();
        });
        threadId = await startCodexAppServerRuntime(runtime, kind === 'resume'
          ? { resumeId: threadId, preserveRequestedThreadId: true, strictNativeResumeIdentity: true } : undefined);
        expect(requests.at(-1)).toMatchObject({ method: kind === 'create' ? 'thread/start' : 'thread/resume',
          params: { modelProvider, config: { [`model_providers.${modelProvider}`]: providerInfo,
            'features.unbounded_connection_retries': false } } });
        await expect(run.send({ inputIds: [`input-${kind}`], input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: `turn-${kind}` } })).resolves.toMatchObject({ status: 'admitted' });
        await terminal;
        expect(events.filter(event => event.kind === 'turn-failed')).toMatchObject([{
          turnId: `turn-${kind}`, diagnostic: { code: 'codex_app_server_turn_failed',
            details: { failureCause: { phase: 'turn', providerErrorCode: 'HttpConnectionFailed' } } },
        }]);
        expect(events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled')).toEqual([]);
        await run.dispose();
      }
    } finally {
      for (const run of opened) await run.dispose();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('delivers native checklist updates from a Provider-bound thread on Start and Resume', async ({ onTestFinished }) => {
    const root = await mkdtemp('/tmp/codex-plan-');
    const blockedProxy = 'http://127.0.0.1:1';
    const env = {
      PATH: process.env.PATH ?? '', HOME: root, CODEX_HOME: root,
      HTTP_PROXY: blockedProxy, HTTPS_PROXY: blockedProxy, ALL_PROXY: blockedProxy,
      NO_PROXY: '127.0.0.1,localhost',
    };
    const planTitle = 'Confirm native Plan delivery';
    const reply = 'The custom Provider answered.';
    const modelId = 'muse-spark-1.2';
    let upstreamTurns = 0;
    const upstream = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/responses') {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string;
        tools?: { name?: string }[];
        input?: { call_id?: string; type?: string }[];
      };
      if (body.model !== modelId) {
        response.writeHead(400).end();
        return;
      }
      const offered = body.tools?.some(tool => tool.name === 'update_plan');
      const currentCallId = `plan-call-${upstreamTurns}`;
      const alreadyCalled = body.input?.some(item => item.type === 'function_call_output' && item.call_id === currentCallId);
      const item = offered && !alreadyCalled
        ? { id: currentCallId, call_id: currentCallId, type: 'function_call', name: 'update_plan',
          status: 'completed', arguments: JSON.stringify({ plan: [{ step: planTitle,
            status: upstreamTurns === 0 ? 'pending' : 'completed' }] }) }
        : { id: `provider-reply-${upstreamTurns++}`, type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: reply, annotations: [] }] };
      const result = { id: `plan-response-${currentCallId}`, object: 'response', status: 'completed', output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: result },
      ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
    const disposeRuntimes: Array<() => Promise<void>> = [];
    const socketPath = join(root, 'native.sock');
    const socketPublication = watch(root);
    const ready = new Promise<void>((resolve, reject) => {
      socketPublication.on('change', (_event, fileName) => {
        if (fileName === 'native.sock') resolve();
      });
      socketPublication.on('error', reject);
    });
    const native = spawn(nativeBinary!, ['app-server', '--listen', `unix://${socketPath}`], {
      cwd: root, env, stdio: ['ignore', 'ignore', 'ignore'],
    });
    const exited = once(native, 'exit');
    onTestFinished(async () => {
      socketPublication.close();
      for (const dispose of disposeRuntimes.reverse()) await dispose();
      if (native.exitCode === null && native.signalCode === null) native.kill('SIGTERM');
      await exited;
      upstream.closeAllConnections();
      if (upstream.listening) await new Promise<void>(resolve => upstream.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing local model address');
    await Promise.race([ready, exited.then(([code, signal]) => {
      throw new Error(`Native checklist fixture exited before socket publication: ${code ?? signal}`);
    })]);
    socketPublication.close();
    const exec = nativeSocketExec(root);
    const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
    let threadId: string | undefined;
    const observePlan = vi.fn(async () => {});
    for (const kind of ['create', 'resume'] as const) {
      const runtime = createCodexAppServerRuntime({
        directory: root, initialModelId: modelId, initialPermissionMode: 'default', processEnv: env,
        initialProviderBinding: {
          v: 1, modelProvider,
          config: { [`model_providers.${modelProvider}`]: buildCodexNativeUpstreamProvider(`http://127.0.0.1:${address.port}/v1`) },
        },
        observePlan,
        host: { baseProcessEnv: env, logger: { debug() {}, warn() {} }, createClient: () =>
          createCodexNativeAppServerClient({ exec, processEnv: env,
            transport: { kind: 'unixWebSocket', socketPath, realtimeConversationAdvertised: false } }) },
      });
      disposeRuntimes.push(() => runtime.dispose());
      const started = await startCodexAppServerRuntime(runtime, kind === 'resume'
        ? { resumeId: threadId, strictNativeResumeIdentity: true } : undefined);
      if (kind === 'resume') expect(started).toBe(threadId);
      threadId = started;
      await runtime.send({ text: 'Update the checklist, then reply.' });
      await waitForCodexAppServerRuntimeTurnCompletion(runtime);
      expect(upstreamTurns).toBe(kind === 'create' ? 1 : 2);
      expect(observePlan).toHaveBeenLastCalledWith([{ title: planTitle, status: kind === 'create' ? 'pending' : 'complete' }]);
      await runtime.dispose();
    }
  }, 60_000);

  it('resumes captured conversation after replacing the native process and private SQLite home', async () => {
    const root = await mkdtemp('/tmp/r77-');
    const home = join(root, 'home');
    await mkdir(home);
    const message = { id: 'msg-r77', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Persisted answer.', annotations: [] }] };
    const requestBodies: string[] = [];
    const model = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => { requestBodies.push(body); });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const result = { id: 'resp-r77', object: 'response', status: 'completed', output: [message],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      for (const event of [
        { type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: message },
        { type: 'response.output_item.done', output_index: 0, item: message },
        { type: 'response.completed', response: result },
      ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const address = model.address();
    if (!address || typeof address === 'string') throw new Error('Missing local model address');
    await writeFile(join(home, 'config.toml'), [
      'model_provider = "r77"', 'model = "r77-model"',
      '[model_providers.r77]', 'name = "Native persistence fixture"',
      `base_url = "http://127.0.0.1:${address.port}"`,
      'wire_api = "responses"', 'requires_openai_auth = false',
    ].join('\n'));
    const exec = nativeSocketExec(root);
    const opened: Array<() => Promise<void>> = [];
    const launch = async (generation: number) => {
      const sqliteHome = join(root, `sqlite-${generation}`);
      await mkdir(sqliteHome);
      const socketPath = join(root, `native-${generation}.sock`);
      const env = { PATH: process.env.PATH ?? '', HOME: home, CODEX_HOME: home, CODEX_SQLITE_HOME: sqliteHome };
      const child = spawn(nativeBinary!, ['app-server', '--listen', `unix://${socketPath}`], {
        cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (value: Buffer) => { stderr += value.toString(); });
      const exited = once(child, 'exit');
      const runtime = createCodexAppServerRuntime({
        executionRunId: 'review-persistence-fixture', directory: root, initialModelId: 'r77-model',
        initialPermissionMode: 'read-only', processEnv: env,
        host: { baseProcessEnv: env, logger: { debug() {}, warn() {} }, createClient: async () => {
          await expect.poll(async () => {
            if (child.exitCode !== null) throw new Error(`Native startup failed: ${stderr}`);
            return await stat(socketPath).then(() => true, () => false);
          }).toBe(true);
          return await createCodexNativeAppServerClient({ exec, processEnv: env,
            transport: { kind: 'unixWebSocket', socketPath, realtimeConversationAdvertised: false } });
        } },
      });
      let closed = false;
      const close = async () => {
        if (closed) return;
        closed = true;
        // Kill before disconnecting the client: socket teardown must not
        // accidentally provide a clean native flush that real retirement lost.
        child.kill('SIGKILL');
        await exited;
        await runtime.dispose();
      };
      opened.push(close);
      return { runtime, close };
    };
    try {
      const first = await launch(1);
      const threadId = await startCodexAppServerRuntime(first.runtime);
      await first.runtime.prepareProviderCliAttach();
      await first.runtime.send({ text: 'Remember this native persistence fixture.' });
      await waitForCodexAppServerRuntimeTurnCompletion(first.runtime);
      await first.runtime.send({ text: 'Narrate the same captured comparison.' });
      await waitForCodexAppServerRuntimeTurnCompletion(first.runtime);
      await first.close();
      // Only the existing durable rollout travels to a fresh native index.
      // This isolates the rollout-only recovery contract from Account materialization.
      const rollouts: string[] = [];
      const walk = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) await walk(path);
          else if (entry.name.endsWith(`${threadId}.jsonl`)) rollouts.push(path);
        }
      };
      await walk(join(home, 'sessions'));
      expect(rollouts).toHaveLength(1);
      const records = (await readFile(rollouts[0], 'utf8')).trim().split('\n')
        .map(line => JSON.parse(line) as { type: string });
      expect(records.some(record => record.type === 'response_item')).toBe(true);
      const second = await launch(2);
      await expect(startCodexAppServerRuntime(second.runtime, {
        resumeId: threadId, strictNativeResumeIdentity: true, importHistory: true,
      })).resolves.toBe(threadId);
      await second.runtime.send({ text: 'Continue the persisted conversation.' });
      await waitForCodexAppServerRuntimeTurnCompletion(second.runtime);
      expect(requestBodies.at(-1)).toContain('Remember this native persistence fixture.');
      expect(requestBodies.at(-1)).toContain('Narrate the same captured comparison.');
      expect(requestBodies.at(-1)).toContain('Persisted answer.');
    } finally {
      for (const close of opened.reverse()) await close();
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
