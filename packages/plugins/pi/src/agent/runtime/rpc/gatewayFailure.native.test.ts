import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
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
