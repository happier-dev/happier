import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse, AgentSessionRuntimeEventSchema, type AgentSessionRuntimeEvent } from '@happier-dev/protocol';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createSessionUsageLimitRecoveryRuntime } from '@/session/usageLimitRecoveryControls/createSessionUsageLimitRecoveryRuntime';
import { answerLatestTurnInputsRead } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createPiAgentRuntime } from '../engine.js';
import { hostBoundaries } from '../nativeProcess.test-support.js';
import { mergeProviderCatalogV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { PI_PROVIDER_SECRET_ENV_KEY } from '../../launchEnvironment.js';
import { PI_PROVIDER_BINDING_ADAPTER, PI_PROVIDER_MODELS_FILE } from '../../providerBinding.js';
import { preparePiHappierToolsExtension } from '../../tools/assets.js';
import { buildPiRpcLaunch } from './args.js';
import { readPiProviderFailureDiagnostic } from './providerFailureDiagnostic';

// Only the HTTP gateway is fake: the installed Pi CLI produces the RPC failure.
it.each([
  { status: 401, code: 'invalid_api_key', retryable: false },
  { status: 429, code: 'rate_limit_error', retryable: true },
  { status: 503, code: 'overloaded_error', retryable: true },
])('retains gateway $status/$code at the Session issue boundary', async ({ status, code, retryable }) => {
  const { classifyPrimarySessionRuntimeIssue } = await import('@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue');
  const root = mkdtempSync(join(tmpdir(), 'pi-gateway-cause-'));
  const gateway = createServer((_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
    response.end(JSON.stringify({ error: { type: code, code, message: 'Synthetic gateway refusal' } }));
  });
  let child: ReturnType<typeof spawn> | undefined;
  try {
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing gateway address');
    writeFileSync(join(root, 'settings.json'), JSON.stringify({ retry: { enabled: false } }));
    writeFileSync(join(root, 'provider.mjs'), `export default pi => pi.registerProvider('fixture', {
      baseUrl:'http://127.0.0.1:${address.port}', apiKey:'synthetic', api:'anthropic-messages',
      models:[{id:'fixture',name:'fixture',reasoning:false,input:['text'],
        cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:200000,maxTokens:8192}]});`);
    child = spawn(process.execPath, [resolve('../../../node_modules/pi-coding-agent-0821/dist/cli.js'),
      '--mode', 'rpc', '--no-session', '--no-skills', '--no-extensions', '--extension', join(root, 'provider.mjs'),
      '--provider', 'fixture', '--model', 'fixture'], {
      cwd: root, env: { HOME: root, USERPROFILE: root, PATH: process.env.PATH, PI_CODING_AGENT_DIR: root },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const frames: Record<string, unknown>[] = [];
    createInterface({ input: child.stdout! }).on('line', line => { frames.push(JSON.parse(line)); });
    child.stdin!.write(JSON.stringify({ id: 'prompt', type: 'prompt', message: 'Reply briefly' }) + '\n');
    await expect.poll(() => frames.some(frame => frame.type === 'agent_end'), { timeout: 30_000 }).toBe(true);
    const diagnostic = frames.map(frame => readPiProviderFailureDiagnostic(frame)).find(value => value !== null);
    expect(diagnostic).toBeDefined();
    expect(diagnostic!.failureCause).toMatchObject({ httpStatus: status, providerErrorCode: code, retryable });
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: 'pi', error: {
      code: diagnostic!.code, severity: 'error', message: diagnostic!.sanitizedPreview,
      details: { failureCause: diagnostic!.failureCause },
    } });
    expect(issue.failureCause).toMatchObject({ httpStatus: status, providerErrorCode: code, retryable });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close'); child.kill('SIGTERM'); await closed;
    }
    gateway.closeAllConnections();
    await new Promise<void>(resolveClosed => gateway.close(() => resolveClosed()));
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);

it.each(['0810', '0821'])('preserves direct Responses HTTP status across native Pi %s RPC and history', async (version) => {
  const { classifyPrimarySessionRuntimeIssue } = await import('@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue');
  const root = mkdtempSync(join(tmpdir(), 'pi-direct-responses-cause-'));
  const requests: Array<{ path: string | undefined; authorized: boolean; body: unknown }> = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=';
  const cases = [
    { status: 401, code: 'invalid_api_key', reason: 'authentication_required' },
    { status: 401, code: undefined, reason: 'authentication_required' },
    { status: 400, code: undefined, reason: 'unknown' },
  ] as const;
  const gateway = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const outcome = cases[requests.length]!;
    requests.push({ path: request.url, authorized: request.headers.authorization === 'Bearer synthetic', body: JSON.parse(body) });
    response.writeHead(outcome.status, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { code: outcome.code, message: 'Synthetic gateway refusal' } }));
  });
  let child: ReturnType<typeof spawn> | undefined;
  let prepared: Awaited<ReturnType<typeof preparePiHappierToolsExtension>> | undefined;
  try {
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const model = mergeProviderCatalogV1({ staticModels: [],
      manualModels: [{ id: 'gpt-4.1-nano', addedAt: 1 }],
      probeState: { snapshot: null, staleProbeModels: [] },
    }).rows[0]!.descriptor;
    const transport = { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    const materialized = await PI_PROVIDER_BINDING_ADAPTER.materialize({
      v: 1,
      prepared: PI_PROVIDER_BINDING_ADAPTER.prepare(),
      binding: { v: 1, agentTargetKey: 'fixture', contributionKey: null,
        selection: { connectionId: 'fixture', model },
        endpoint: { endpointTemplateId: 'responses', normalizedUrl: `http://127.0.0.1:${address.port}/v1`,
          protocol: 'openai-responses', publicHeaders: {} },
        runtimeCredentialTransport: transport, compatibilityFingerprint: 'fixture' },
      credential: { kind: 'apiKey', transport, value: 'synthetic' },
    });
    expect(materialized.files[0]!.relativePath).toBe(PI_PROVIDER_MODELS_FILE);
    writeFileSync(join(root, PI_PROVIDER_MODELS_FILE), materialized.files[0]!.utf8);
    writeFileSync(join(root, 'settings.json'), JSON.stringify({ retry: { enabled: false } }));
    prepared = await preparePiHappierToolsExtension({ directory: root });
    const env = { HOME: root, USERPROFILE: root, PATH: process.env.PATH, PI_CODING_AGENT_DIR: root,
      [PI_PROVIDER_SECRET_ENV_KEY]: materialized.env.find(entry => entry.name === PI_PROVIDER_SECRET_ENV_KEY)?.value ?? undefined };
    const launch = buildPiRpcLaunch({ providerModelId: model.id, env, happierToolsExtension: prepared });
    child = spawn(process.execPath, [resolve(`../../../node_modules/pi-coding-agent-${version}/dist/cli.js`),
      ...launch.args, '--no-skills', '--no-extensions'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const frames: Record<string, unknown>[] = [];
    createInterface({ input: child.stdout! }).on('line', line => { frames.push(JSON.parse(line)); });
    const send = (id: string, type: string, rest = {}) => child!.stdin!.write(JSON.stringify({ id, type, ...rest }) + '\n');
    const expectCause = (record: Record<string, unknown>, outcome: typeof cases[number]) => {
      const diagnostic = readPiProviderFailureDiagnostic(record);
      const issue = diagnostic && classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: 'pi', error: {
        code: diagnostic.code, severity: 'error', message: diagnostic.sanitizedPreview,
        details: { failureCause: diagnostic.failureCause },
      } });
      expect(issue).toMatchObject({
        ...(outcome.status === 401 ? { source: 'auth_error' } : {}),
        failureCause: { httpStatus: outcome.status, failureReason: outcome.reason,
          ...(outcome.code ? { providerErrorCode: outcome.code } : {}) },
      });
    };

    const messageFailures: Record<string, unknown>[] = [];
    for (const [index, outcome] of cases.entries()) {
      send(`prompt-${index}`, 'prompt', { message: `Reply ${index}`,
        ...(index === 2 ? { images: [{ type: 'image', data: png, mimeType: 'image/png' }] } : {}) });
      await expect.poll(() => frames.filter(frame => frame.type === 'agent_end').length, { timeout: 10_000 }).toBe(index + 1);
      const message = frames.filter(frame => frame.type === 'message_end' && readPiProviderFailureDiagnostic(frame))[index]!;
      expect(message).toBeDefined();
      // Check the code-less refusal first so RED identifies the regression directly.
      if (index === 1) expectCause(message, outcome);
      messageFailures.push(message);
    }
    cases.forEach((outcome, index) => expectCause(messageFailures[index]!, outcome));
    expect(requests.map(({ path, authorized }) => ({ path, authorized })))
      .toEqual(cases.map(() => ({ path: '/v1/responses', authorized: true })));
    expect(requests[2]!.body).toMatchObject({ input: expect.arrayContaining([expect.objectContaining({
      role: 'user', content: expect.arrayContaining([expect.objectContaining({
        type: 'input_image', image_url: `data:image/png;base64,${png}`,
      })]),
    })]) });
    send('history', 'get_messages');
    await expect.poll(() => frames.some(frame => frame.id === 'history' && frame.success === true)).toBe(true);
    const history = frames.find(frame => frame.id === 'history')!.data as { messages: Record<string, unknown>[] };
    const assistants = history.messages.filter(message => message.role === 'assistant');
    expect(assistants).toHaveLength(cases.length);
    cases.forEach((outcome, index) => expectCause({ type: 'message_end', message: assistants[index] }, outcome));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close'); child.kill('SIGTERM'); await closed;
    }
    gateway.closeAllConnections();
    await new Promise<void>(resolveClosed => gateway.close(() => resolveClosed()));
    await prepared?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);


it('resumes once at the reset after real Pi exhausts its short-rate-limit retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-short-limit-'));
  const sessionId = 'c123456789012345678901234';
  const resetDelayMs = 75_000;
  const requests: number[] = [];
  let resetAtMs = 0;
  const answer = 'The vendor is ready again.';
  const gateway = createServer((request, response) => {
    request.resume();
    const now = Date.now();
    requests.push(now);
    if (requests.length <= 4) {
      resetAtMs = now + resetDelayMs;
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '75' });
      response.end(JSON.stringify({ error: {
        code: 'rate_limit_exceeded', type: 'rate_limit_exceeded',
        message: 'Rate limit reached for gpt-4.1 on requests per min. Please try again in 75 s.',
      } }));
      return;
    }
    const item = { id: 'm1', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }] };
    const events = [
      { type: 'response.created', response: { id: 'r1', status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
      { type: 'response.content_part.added', output_index: 0, content_index: 0, part: { ...item.content[0], text: '' } },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: answer },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'r1', status: 'completed', output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  const credentials = { token: 'pi-recovery-fixture', encryption: null };
  let metadata = createTestMetadata({ path: root, machineId: 'machine-local', flavor: 'pi' });
  const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
    latestTurnStatus: null, latestTurnId: null, lastRuntimeIssue: null });
  const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
    getMetadata: () => metadata,
    updateMetadata: async update => { metadata = update(metadata); },
    readContext: async () => ({ credentials, rawSession, metadata, mode: 'plain', ctx: null }),
    runRequest: async operation => await operation(),
    isFeatureEnabled: async () => true,
    getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
  });
  const lifecycle = createSessionTurnLifecycle({ agentId: 'pi', session: {
    sessionId,
    enqueueSessionTurnMutation: async mutation => {
      if (!('turnId' in mutation)) return;
      rawSession.latestTurnId = mutation.turnId;
      rawSession.latestTurnStatusObservedAt = mutation.observedAt;
      if (mutation.action === 'begin') rawSession.latestTurnStatus = 'in_progress';
      if (mutation.action === 'fail') {
        rawSession.latestTurnStatus = 'failed';
        rawSession.lastRuntimeIssue = mutation.issue;
      }
      if (mutation.action === 'complete') rawSession.latestTurnStatus = 'completed';
    },
  }, onAcceptedTurnFailure: async (_event, issue) => await recovery.observeFailure(issue) });
  const boundary = hostBoundaries();
  let child: ReturnType<typeof spawn> | undefined;
  let session: Awaited<ReturnType<ReturnType<typeof createPiAgentRuntime>['sessions']['open']>> | undefined;
  const events: AgentSessionRuntimeEvent[] = [];
  const terminalFrames: unknown[] = [];
  const boundarySpawn = boundary.spawn.getMockImplementation()!;
  const stopChild = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill('SIGTERM');
      await closed;
    }
  };
  try {
    gateway.listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-responses', apiKey: 'synthetic',
      models: [{ id: 'gpt-4.1', name: 'fixture' }],
    } } }));
    boundary.spawn.mockImplementation(async spec => {
      const handle = await boundarySpawn(spec);
      const native = spawn(process.execPath, [resolve('../../../node_modules/pi-coding-agent-0821/dist/cli.js'),
        ...spec.launch.args, '--provider', 'fixture', '--model', 'gpt-4.1', '--no-skills', '--no-extensions'], {
        cwd: root, env: { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: root, PATH: '/usr/bin:/bin' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child = native;
      native.stderr.resume();
      boundary.write.mockImplementation(async record => {
        await new Promise<void>((done, fail) => native.stdin.write(`${JSON.stringify(record)}\n`,
          error => error ? fail(error) : done()));
      });
      createInterface({ input: native.stdout }).on('line', line => {
        const record = JSON.parse(line);
        if (record.type === 'agent_settled') terminalFrames.push(record.type);
        void boundary.emit(record);
      });
      return handle;
    });
    const nativeSession = await createPiAgentRuntime().sessions.open({ kind: 'create', sessionId, cwd: root }, boundary.context);
    session = nativeSession;
    nativeSession.watch(input => {
      const event = AgentSessionRuntimeEventSchema.parse(input);
      events.push(event);
      lifecycle.observeRuntimeEvent(event);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = String(url);
      if (path.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (path.includes(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: { ...rawSession, metadata: JSON.stringify(metadata) } } };
      }
      const turnRead = answerLatestTurnInputsRead(path, sessionId, rawSession.latestTurnId!);
      if (turnRead) return turnRead;
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const continuations: Promise<unknown>[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, input: { content?: unknown; localId: string }) => {
      if (!String(url).endsWith(`/v2/sessions/${sessionId}/pending`)) throw new Error(`Unexpected Home write: ${url}`);
      const content = SessionMessageContentSchema.parse(input.content);
      if (content.t !== 'plain') throw new Error('Expected plain Pending content');
      const message = UserMessageSchema.parse(content.v);
      continuations.push(nativeSession.send({ inputIds: [input.localId], input: { text: message.content.text },
        delivery: { kind: 'newTurn', turnId: 'continued-turn' } }));
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    await expect(nativeSession.send({ inputIds: ['first-input'], input: { text: 'Reply briefly' },
      delivery: { kind: 'newTurn', turnId: 'first-turn' } })).resolves.toMatchObject({ status: 'admitted' });
    await expect.poll(() => rawSession.latestTurnStatus, { timeout: 25_000 }).toBe('failed');
    expect(terminalFrames).toHaveLength(1);
    expect(requests).toHaveLength(4);
    expect(rawSession.lastRuntimeIssue).toMatchObject({ source: 'usage_limit',
      usageLimit: { limitCategory: 'usage_limit', retryAfterMs: resetDelayMs } });
    await expect.poll(() => metadata.sessionUsageLimitRecoveryV1?.status).toBe('waiting');
    expect(metadata.sessionUsageLimitRecoveryV1?.nextCheckAtMs).toBeGreaterThanOrEqual(resetAtMs);
    await expect.poll(() => rawSession.latestTurnStatus, { timeout: 82_000 }).toBe('completed');
    expect(continuations).toHaveLength(1);
    await expect(continuations[0]).resolves.toMatchObject({ status: 'admitted' });
    expect(requests).toHaveLength(5);
    expect(requests[4]).toBeGreaterThanOrEqual(resetAtMs);
    expect(events.filter(event => event.kind === 'message-delta' && event.channel === 'assistant')
      .map(event => 'text' in event ? event.text : '')).toEqual([answer]);
  } finally {
    recovery.dispose();
    vi.restoreAllMocks();
    await session?.dispose('user');
    await stopChild();
    gateway.closeAllConnections();
    await new Promise<void>(resolveClosed => gateway.close(() => resolveClosed()));
    rmSync(root, { recursive: true, force: true });
  }
}, 115_000);
