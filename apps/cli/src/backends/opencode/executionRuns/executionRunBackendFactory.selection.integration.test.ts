import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExecutionRunBackendFactoryOptions } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createOpenCodeSseResponse } from '../server/managedOpenCodeClient.testkit';
import { executionRunBackendFactory } from './executionRunBackendFactory';

type Call = { path: string; method: string; body?: unknown };
type NativeModel = { id: string; providerID: string; variant?: string };

const serverUrl = 'http://127.0.0.1:9999';
const promptRejection = 'Fixture prompt rejection';
const selectionRejection = 'Fixture selection rejection';
const permissionRejection = 'Fixture permission update failure';

function fixture(options: {
  v1?: boolean;
  reject?: boolean;
  missingModel?: boolean;
  rejectDelete?: boolean;
  permissionFailure?: 'patch' | 'readback';
} = {}) {
  const calls: Call[] = [];
  const originalModel: NativeModel = { id: 'native', providerID: 'native-provider' };
  let nativeModel: NativeModel | undefined = options.missingModel ? undefined : { ...originalModel };
  let resumedPermissionsPatched = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url.pathname, method, ...(body === undefined ? {} : { body }) });
    if (url.pathname === '/api/info') return options.v1
      ? new Response(null, { status: 404 })
      : Response.json({ version: '2.0.20', pid: 4242, urls: [], paths: {} });
    if (url.pathname === '/global/health') return options.v1
      ? Response.json({ healthy: true, version: '1.18.33' })
      : new Response(null, { status: 404 });
    if (url.pathname === '/api/event' || url.pathname === '/event') {
      const stream = createOpenCodeSseResponse(init?.signal);
      stream.send(options.v1 ? { type: 'server.connected', properties: {} } : { type: 'server.connected', data: {} });
      return stream.response;
    }
    if (url.pathname === '/api/session' && method === 'POST') {
      return Response.json({ data: { id: 'fresh', ...(nativeModel ? { model: nativeModel } : {}) } });
    }
    if (url.pathname === '/session' && method === 'POST') return Response.json({ id: 'fresh' });
    if (/^\/api\/session\/(fresh|resumed)$/.test(url.pathname)) {
      if (method === 'GET') {
        if (url.pathname === '/api/session/resumed' && resumedPermissionsPatched && options.permissionFailure === 'readback') {
          return new Response(null, { status: 400, statusText: permissionRejection });
        }
        return Response.json({ data: { id: url.pathname.split('/').pop(), ...(nativeModel ? { model: nativeModel } : {}) } });
      }
      if (method === 'PATCH') {
        if (url.pathname === '/api/session/resumed') {
          if (options.permissionFailure === 'patch') return new Response(null, { status: 400, statusText: permissionRejection });
          resumedPermissionsPatched = true;
        }
        return new Response(null, { status: 204 });
      }
      if (method === 'DELETE' && url.pathname === '/api/session/fresh') {
        return options.rejectDelete ? new Response(null, { status: 500 }) : new Response(null, { status: 204 });
      }
    }
    if (url.pathname === '/session/resumed' && method === 'GET') return Response.json({ id: 'resumed' });
    if (url.pathname.endsWith('/model') && method === 'POST') {
      const record = body as { model: NativeModel };
      if (options.reject && record.model.variant === 'high') return new Response(null, { status: 400, statusText: selectionRejection });
      nativeModel = { ...record.model };
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && (url.pathname.endsWith('/prompt') || url.pathname.endsWith('/prompt_async'))) {
      return new Response(null, { status: 400, statusText: promptRejection });
    }
    if (url.pathname === '/provider' && options.v1) {
      return Response.json({ all: [{ id: 'openai', models: { example: { id: 'example' } } }], connected: ['openai'] });
    }
    if (url.pathname === '/api/plugin') return Response.json({ data: [{ id: 'models' }] });
    if (url.pathname === '/api/provider') return Response.json({ data: [{ id: 'openai' }] });
    if (url.pathname === '/api/model') return Response.json({ data: [{ id: 'example', providerID: 'openai', variants: [{ id: 'high' }] }] });
    if (url.pathname === '/api/model/default') return Response.json({ data: { modelID: 'example', providerID: 'openai' } });
    if (options.v1) return Response.json([]);
    return Response.json({ data: [] });
  }));
  return { calls, originalModel, getNativeModel: () => nativeModel };
}

const effort = { v: 1 as const, updatedAt: 1, overrides: { reasoning_effort: { value: 'high', updatedAt: 1 } } };
function backend(overrides: Partial<ExecutionRunBackendFactoryOptions> = {}) {
  return executionRunBackendFactory({
    cwd: '/tmp/opencode-run', backendId: 'opencode', permissionMode: 'read_only',
    permissionHandler: { handleToolCall: async () => ({ decision: 'approved_for_session' as const }) },
    isolation: { env: { HAPPIER_OPENCODE_SERVER_URL: serverUrl, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' } },
    ...overrides,
  });
}

async function sendAndExpectPromptRejection(
  run: ReturnType<typeof backend>, sessionId: string, prompt: string, generation: 'v1' | 'v2' = 'v2',
): Promise<void> {
  const url = generation === 'v2'
    ? `${serverUrl}/api/session/${sessionId}/prompt`
    : `${serverUrl}/session/${sessionId}/prompt_async?directory=%3Credacted%3E`;
  await run.sendPrompt(sessionId, prompt);
  await expect(run.waitForResponseComplete?.()).rejects.toHaveProperty(
    'message', `OpenCode HTTP POST ${url} failed: 400 ${promptRejection}`,
  );
}

describe('execution run native model selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['fresh', 'resumed'] as const)('writes one combined V2 selection before input for %s', async (kind) => {
    const { calls } = fixture();
    const run = backend({ modelId: 'openai/example', sessionConfigOptionOverrides: effort });
    try {
      const started = kind === 'fresh' ? await run.startSession() : await run.loadSession!('resumed');
      expect(started.sessionId).toBe(kind);
      const beforeInput = calls.length;
      await sendAndExpectPromptRejection(run, started.sessionId, 'initial');
      await sendAndExpectPromptRejection(run, started.sessionId, 'followup');
      const selections = calls.filter((c) => c.path === `/api/session/${started.sessionId}/model` && c.method === 'POST');
      const prompts = calls.filter((c) => c.path === `/api/session/${started.sessionId}/prompt` && c.method === 'POST');
      expect(selections).toEqual([{ path: `/api/session/${started.sessionId}/model`, method: 'POST', body: { model: { id: 'example', providerID: 'openai', variant: 'high' } } }]);
      expect(prompts.map((call) => call.body)).toEqual([{ text: 'initial' }, { text: 'followup' }]);
      expect(calls.indexOf(selections[0]!)).toBeGreaterThan(calls.findIndex((c) => c.path === (kind === 'fresh' ? '/api/session' : '/api/session/resumed') && c.method === (kind === 'fresh' ? 'POST' : 'GET')));
      if (kind === 'resumed') {
        expect(calls.slice(0, calls.indexOf(selections[0]!)).filter((c) => c.path === '/api/session/resumed').map((c) => c.method))
          .toEqual(['GET', 'PATCH', 'GET']);
      }
      expect(calls.indexOf(selections[0]!)).toBeLessThan(beforeInput);
      expect(calls.indexOf(selections[0]!)).toBeLessThan(calls.indexOf(prompts[0]!));
    } finally { await run.dispose(); }
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it.each([
    ['fresh', undefined],
    ['fresh', 'default'],
    ['resumed', undefined],
    ['resumed', 'default'],
  ] as const)('preserves the %s native model through input with effort and model %j', async (kind, modelId) => {
    const { calls, originalModel } = fixture();
    const run = backend({ modelId, sessionConfigOptionOverrides: effort });
    try {
      const started = kind === 'fresh' ? await run.startSession() : await run.loadSession!('resumed');
      expect(started.sessionId).toBe(kind);
      await sendAndExpectPromptRejection(run, started.sessionId, 'initial');
      const sessionPath = `/api/session/${started.sessionId}`;
      expect(calls.filter((c) => c.method === 'POST' && (c.path === `${sessionPath}/model` || c.path === `${sessionPath}/prompt`))).toEqual([
        { path: `${sessionPath}/model`, method: 'POST', body: { model: { ...originalModel, variant: 'high' } } },
        { path: `${sessionPath}/prompt`, method: 'POST', body: { text: 'initial' } },
      ]);
    } finally { await run.dispose(); }
  });

  it.each([false, true])('writes %s model selection when only model is supplied', async (withModel) => {
    const { calls } = fixture();
    const run = backend(withModel ? { modelId: 'openai/example' } : {});
    try {
      await run.startSession();
      expect(calls.filter((c) => c.path === '/api/session/fresh/model')).toEqual(withModel
        ? [{ path: '/api/session/fresh/model', method: 'POST', body: { model: { id: 'example', providerID: 'openai' } } }]
        : []);
    } finally { await run.dispose(); }
  });

  it.each(['fresh', 'resumed'] as const)('preserves the original model and withholds input for %s when selection is rejected', async (kind) => {
    const { calls, originalModel, getNativeModel } = fixture({ reject: true });
    const run = backend({ modelId: 'openai/example', sessionConfigOptionOverrides: effort });
    try {
      await expect(kind === 'fresh' ? run.startSession('initial') : run.loadSession!('resumed')).rejects.toHaveProperty(
        'message', `OpenCode HTTP POST ${serverUrl}/api/session/${kind}/model failed: 400 ${selectionRejection}`,
      );
      expect(getNativeModel()).toEqual(originalModel);
      expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(kind === 'fresh' ? ['/api/session/fresh'] : []);
      expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.path)).toEqual(kind === 'resumed' ? ['/api/session/resumed'] : []);
      expect(calls.filter((c) => c.path.endsWith('/prompt'))).toEqual([]);
    } finally { await run.dispose(); }
  });

  it.each([
    ['patch', 'PATCH'],
    ['readback', 'GET'],
  ] as const)('preserves the resumed model when the permission %s fails', async (permissionFailure, method) => {
    const { calls, originalModel, getNativeModel } = fixture({ permissionFailure });
    const run = backend({ modelId: 'openai/example', sessionConfigOptionOverrides: effort });
    try {
      await expect(run.loadSession!('resumed')).rejects.toHaveProperty(
        'message', `OpenCode HTTP ${method} ${serverUrl}/api/session/resumed failed: 400 ${permissionRejection}`,
      );
    } finally { await run.dispose(); }
    expect(getNativeModel()).toEqual(originalModel);
    expect(calls.filter((c) => c.path === '/api/session/resumed').map((c) => c.method))
      .toEqual(permissionFailure === 'patch' ? ['GET', 'PATCH'] : ['GET', 'PATCH', 'GET']);
    expect(calls.filter((c) => c.method === 'POST' || c.method === 'DELETE')).toEqual([]);
  });

  it.each(['fresh', 'resumed'] as const)('sends input using automatic model selection and reports unused effort for %s', async (kind) => {
    const { calls } = fixture({ missingModel: true });
    const sendSessionEvent = vi.fn();
    const run = backend({ sessionConfigOptionOverrides: effort, sendSessionEvent });
    try {
      const started = kind === 'fresh' ? await run.startSession() : await run.loadSession!('resumed');
      await sendAndExpectPromptRejection(run, started.sessionId, 'initial');
      await sendAndExpectPromptRejection(run, started.sessionId, 'followup');
      expect(calls.filter((call) => call.path === `/api/session/${kind}/prompt`).map((call) => call.body))
        .toEqual([{ text: 'initial' }, { text: 'followup' }]);
      expect(calls.filter((call) => call.method === 'DELETE' || call.path === `/api/session/${kind}/model`)).toEqual([]);
      expect(sendSessionEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        type: 'runtime-config-outcome',
        status: 'unsupported',
        message: 'OpenCode did not apply the requested reasoning effort because no model was selected.',
      }));
    } finally { await run.dispose(); }
  });

  it('reports the selection refusal if deleting the unused new session also fails', async () => {
    const { calls } = fixture({ reject: true, rejectDelete: true });
    const run = backend({ modelId: 'openai/example', sessionConfigOptionOverrides: effort });
    try {
      await expect(run.startSession('initial')).rejects.toHaveProperty(
        'message', `OpenCode HTTP POST ${serverUrl}/api/session/fresh/model failed: 400 ${selectionRejection}`,
      );
      expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/api/session/fresh']);
      expect(calls.filter((call) => call.path.endsWith('/prompt'))).toEqual([]);
    } finally { await run.dispose(); }
  });

  it('rejects an unavailable explicit model before writing to a resumed session', async () => {
    const { calls } = fixture();
    const run = backend({ modelId: 'openai/missing', sessionConfigOptionOverrides: effort });
    try {
      await expect(run.loadSession!('resumed')).rejects.toHaveProperty(
        'message', 'OpenCode model is not available from the current provider inventory: openai/missing',
      );
      expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    } finally { await run.dispose(); }
  });

  it('rejects an unavailable explicit V1 model before creating a fresh session', async () => {
    const { calls } = fixture({ v1: true });
    const run = backend({ modelId: 'openai/missing', sessionConfigOptionOverrides: effort });
    try {
      await expect(run.startSession('initial')).rejects.toHaveProperty(
        'message', 'OpenCode model is not available from the current provider inventory: openai/missing',
      );
    } finally { await run.dispose(); }
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it.each([undefined, 'openai/example'])('includes the V1 prompt variant with model %j', async (modelId) => {
    const { calls } = fixture({ v1: true });
    const sendSessionEvent = vi.fn();
    const run = backend({ modelId, sessionConfigOptionOverrides: effort, sendSessionEvent });
    try {
      const { sessionId } = await run.startSession();
      await sendAndExpectPromptRejection(run, sessionId, 'initial', 'v1');
      expect(calls.filter((c) => c.path === '/session/fresh/prompt_async')).toEqual([
        { path: '/session/fresh/prompt_async', method: 'POST', body: {
          ...(modelId ? { model: { providerID: 'openai', modelID: 'example' } } : {}),
          variant: 'high', parts: [{ type: 'text', text: 'initial' }],
        } },
      ]);
      expect(sendSessionEvent).not.toHaveBeenCalled();
    } finally { await run.dispose(); }
  });
});
