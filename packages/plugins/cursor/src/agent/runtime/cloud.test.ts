import { describe, expect, it } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

import { createCursorAgentRuntime } from './engine.js';

const origin = 'https://api.cursor.com';
const agentId = 'bc-00000000-0000-0000-0000-000000000001';
const encoder = new TextEncoder();
const json = (body: unknown) => encoder.encode(JSON.stringify(body));
const frame = (type: string, data: unknown, id?: string) =>
  (id ? 'id: ' + id + '\r\n' : '') + 'event: ' + type + '\r\n' + 'data: ' + JSON.stringify(data) + '\r\n\r\n';

describe('Cursor Cloud Session at the HTTPS/SSE boundary', () => {
  it('resumes a run with its opaque cursor and continues on the same Agent without submitting twice', async () => {
    const calls: unknown[] = [];
    let releaseFirstStream = () => {};
    const firstChunkObserved = new Promise<void>(resolve => { releaseFirstStream = resolve; });
    const http = {
      async request(request) {
        const path = request.url.slice(origin.length);
        const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : undefined;
        calls.push([request.method, path, body]);
        expect(request.credentialBinding).toMatchObject({
          kind: 'connectedAccountPurpose', purpose: 'cloud-session', origin,
          method: request.method, headerNames: ['authorization'],
        });
        expect(request.redirect).toBe('error');
        const run = (id: string) => ({ id, agentId, status: 'CREATING' });
        const payload = path === '/v1/environments/saved-one' ? { id: 'saved-one', name: 'Named environment' }
          : path === '/v1/agents' ? { agent: { id: agentId, url: 'https://cursor.com/agents/fixture' }, run: run('run-one') }
          : path === '/v1/agents/' + agentId + '/runs' ? { run: run('run-two') }
          : path.endsWith('/usage?runId=run-one') ? {
            runs: [{ id: 'run-one', usage: { inputTokens: 7, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0, totalTokens: 10 } }],
          } : path.endsWith('/usage?runId=run-two') ? { runs: [] }
          : path.endsWith('/runs/run-two') ? { ...run('run-two'), status: 'FINISHED', result: 'Recovered final reply' } : undefined;
        if (!payload) throw new Error('Unexpected public vendor path ' + path);
        return { status: 200, finalUrl: request.url, headers: {}, body: json(payload) };
      },
      async requestStream(request) {
        const path = request.url.slice(origin.length);
        const after = request.headers?.['Last-Event-ID'];
        calls.push(['stream', path, after]);
        expect(request.credentialBinding).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'cloud-session', origin, method: 'GET' });
        const response = { finalUrl: request.url, headers: { 'content-type': 'text/event-stream' }, async dispose() {} };
        if (path.endsWith('/run-two/stream')) return { ...response, status: 410, chunks: [] };
        async function* chunks() {
          const status = frame('status', { runId: 'run-one', status: 'RUNNING' });
          const first = frame('assistant', { text: 'Hello 🌍' }, 'opaque~first');
          const remainder = after ? frame('assistant', { text: ' again' }, 'opaque~second')
            + frame('result', { runId: 'run-one', status: 'FINISHED', text: 'Hello 🌍 again' }, 'opaque~terminal')
            + frame('done', {}, 'opaque~terminal') : '';
          for (const byte of encoder.encode(status + first + remainder)) yield Uint8Array.of(byte);
          if (!after) await firstChunkObserved;
        }
        return { ...response, status: 200, chunks: chunks() };
      },
    } satisfies Pick<HttpService, 'request' | 'requestStream'>;
    const signal = new AbortController().signal;
    const runtime = createCursorAgentRuntime({ plugin: { id: 'happier.agent.cursor', version: '0.0.0' }, agent: { id: 'cursor' }, signal });
    const descriptor = runtime.sessions.resolveRetainedSourceDescriptor?.({ kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'saved-one' });
    expect(descriptor).toMatchObject({ v: 1, agentId: 'cursor', agent: { source: 'cloud' } });
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session', cwd: '/fixture', runtimeDescriptorV1: descriptor! }, {
      signal, services: { http },
    } as AgentSessionRuntimeContext);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => {
      events.push(event);
      if (event.kind === 'message-delta') releaseFirstStream();
    });
    expect(calls).toEqual([]);

    const send = (turnId: string, text: string) => session.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } });
    await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
    await expect(send('second', 'Continue here')).resolves.toEqual({ status: 'admitted' });
    expect(calls).toEqual([
      ['GET', '/v1/environments/saved-one', undefined],
      ['POST', '/v1/agents', { prompt: { text: 'Start here' }, env: { type: 'cloud', name: 'Named environment' } }],
      ['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', undefined],
      ['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', 'opaque~first'],
      ['GET', '/v1/agents/' + agentId + '/usage?runId=run-one', undefined],
      ['POST', '/v1/agents/' + agentId + '/runs', { prompt: { text: 'Continue here' } }],
      ['stream', '/v1/agents/' + agentId + '/runs/run-two/stream', undefined],
      ['GET', '/v1/agents/' + agentId + '/runs/run-two', undefined],
      ['GET', '/v1/agents/' + agentId + '/usage?runId=run-two', undefined],
    ]);
    expect(events.filter(event => event.kind === 'provider-session-id')).toMatchObject([{ providerSessionId: agentId }]);
    expect(events.filter(event => event.kind === 'message-delta')).toMatchObject([{ text: 'Hello 🌍' }, { text: ' again' }]);
    expect(events.filter(event => event.kind === 'transcript-message-committed')).toMatchObject([
      { turnId: 'first', text: 'https://cursor.com/agents/fixture' },
      { turnId: 'first', text: 'Hello 🌍 again' }, { turnId: 'second', text: 'Recovered final reply' },
    ]);
    expect(events.filter(event => event.kind === 'turn-complete')).toMatchObject([{ turnId: 'first' }]);
    expect(events.filter(event => event.kind === 'turn-failed')).toMatchObject([
      { turnId: 'second', diagnostic: { code: 'cursor_cloud_observation_gap' } },
    ]);
    expect(events.filter(event => event.kind === 'usage-observed')).toMatchObject([{ turnId: 'first' }]);
    await session.dispose();
  });
});
