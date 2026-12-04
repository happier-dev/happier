import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import * as bridgeModule from './index.js';

type Wire = { type: string; [key: string]: any }; // Deliberately loose external wire fixture.
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function fixture(expiresInMs = 10_000, alternateSpeech = false, limits: Partial<bridgeModule.VoiceBridgeLimits> = {}, silence = false) {
  const requests: Array<{ messages: unknown[]; tools?: unknown[]; max_tokens?: number }> = [];
  const synthesis: string[] = [];
  const closed = { llm: false, tts: false };
  let mode: 'text' | 'tools' | 'interrupt' = 'text';
  let releaseText: (() => void) | undefined;
  const upstream = createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    const body = JSON.parse(Buffer.concat(buffers).toString());
    if (req.url === '/speech') {
      synthesis.push(body.input);
      res.writeHead(200, { 'content-type': 'audio/pcm' });
      res.write(Buffer.alloc(4800));
      if (mode === 'interrupt' && body.input.startsWith('Second')) {
        res.on('close', () => { closed.tts = true; });
      } else res.end();
      return;
    }
    requests.push(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = (value: object) => res.write('data: ' + JSON.stringify({ choices: [{ delta: value }] }) + '\n\n');
    const end = () => res.end('data: [DONE]\n\n');
    if (mode === 'tools' && requests.length === 1) {
      delta({ tool_calls: [
        { index: 0, id: 'a', function: { name: 'lookup', arguments: '{"id":' } },
        { index: 1, id: 'b', function: { name: 'summarize', arguments: '{}' } },
      ] });
      delta({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] });
      end();
    } else if (mode === 'interrupt' && requests.length === 1) {
      delta({ content: 'First sentence. Second sentence includes ' + 'several words '.repeat(24) + 'and an ending. Unheard tail' });
      res.on('close', () => { closed.llm = true; });
    } else {
      delta({ content: alternateSpeech ? 'First clause, N' : 'First sentence. N' });
      releaseText = () => { delta({ content: 'ext sentence.' }); end(); };
    }
  });
  const stt = new WebSocketServer({ server: upstream });
  stt.on('connection', (socket, request) => {
    socket.on('message', (message, binary) => {
      if (request.url === '/cartesia') {
        const requestBody = JSON.parse(message.toString());
        if (request.headers['x-api-key'] !== 'fake' || requestBody.voice?.mode !== 'id' || requestBody.voice?.id !== 'fake-voice' ||
            requestBody.output_format?.sample_rate !== 24000 || requestBody.output_format?.encoding !== 'pcm_s16le') {
          socket.send(JSON.stringify({ type: 'error' }));
          return;
        }
        synthesis.push(requestBody.transcript);
        const context_id = requestBody.context_id;
        socket.send(JSON.stringify({ type: 'chunk', context_id, data: Buffer.alloc(4800).toString('base64') }));
        socket.send(JSON.stringify({ type: 'done', context_id }));
        return;
      }
      if (binary && !silence) {
        socket.send(JSON.stringify({ type: 'SpeechStarted' }));
        for (const transcript of ['check', 'check vite']) {
          socket.send(JSON.stringify(alternateSpeech ? { type: 'Turn', transcript, end_of_turn: false } :
            { type: 'Results', channel: { alternatives: [{ transcript }] } }));
        }
      } else if (!binary && JSON.parse(message.toString()).type === 'CloseStream') {
        socket.send(JSON.stringify({
          type: 'Results', is_final: true, channel: { alternatives: [{ transcript: silence ? '' : 'check vitest' }] },
        }));
        socket.send(JSON.stringify({ type: 'Metadata' }));
        socket.close();
      } else if (!binary && JSON.parse(message.toString()).type === (alternateSpeech ? 'ForceEndpoint' : 'Finalize')) {
        if (alternateSpeech) {
          socket.send(JSON.stringify({ type: 'Turn', end_of_turn: true, transcript: 'check vitest' }));
          return;
        }
        socket.send(JSON.stringify({
          type: 'Results', is_final: true, from_finalize: true, channel: { alternatives: [{ transcript: 'check vitest' }] },
        }));
      }
    });
  });
  cleanup.push(() => { for (const socket of stt.clients) socket.terminate(); stt.close(); });
  const url = await listen(upstream);

  // RED executes the loopback transport control before checking the new public owner.
  expect(await fetch(url + '/speech', { method: 'POST', body: JSON.stringify({ input: 'control' }) })
    .then(res => res.arrayBuffer()).then(bytes => bytes.byteLength)).toBe(4800);
  synthesis.length = 0;
  expect(bridgeModule.createVoiceRealtimeBridge, 'the realtime server is missing').toBeTypeOf('function');

  const exp = (Date.now() + expiresInMs) / 1000;
  const claimed = new Set<string>();
  const closedLeases: bridgeModule.VoiceSessionAttestation[] = [];
  const bridge = bridgeModule.createVoiceRealtimeBridge({
    verifyLease: token => ['lease-token', 'second-token', 'dictation-token'].includes(token)
      ? { leaseId: token, exp, purpose: token === 'dictation-token' ? 'dictation' as const : 'conversation' as const } : null,
    async claimLease({ leaseId }) {
      if (claimed.has(leaseId)) return { ok: false, reason: 'already_claimed' };
      claimed.add(leaseId);
      return { ok: true, reservedSeconds: Math.ceil(expiresInMs / 1000) };
    },
    async heartbeatLease() {},
    async closeLease(lease) { closedLeases.push(lease); },
    limits,
    stt: (alternateSpeech ? bridgeModule.createAssemblyAiStt : bridgeModule.createDeepgramStt)({
      apiKey: 'fake', url: url.replace('http', 'ws'),
    }),
    llm: bridgeModule.createOpenAiCompatibleLlm({ url: url + '/chat', model: 'fake' }),
    tts: alternateSpeech
      ? bridgeModule.createCartesiaTts({ url: url.replace('http', 'ws') + '/cartesia', apiKey: 'fake', voiceId: 'fake-voice' })
      : bridgeModule.createOpenAiTts({ url: url + '/speech', apiKey: 'fake', voice: 'alloy' }),
  });
  cleanup.push(() => bridge.close());
  const endpoint = await listen(bridge.server);
  const connect = (token = 'lease-token', useBrowserSubprotocol = false) => {
    const url = endpoint.replace('http', 'ws') + '/v1/realtime';
    const ws = useBrowserSubprotocol ? new WebSocket(url, ['realtime', 'openai-insecure-api-key.' + token])
      : new WebSocket(url, { headers: { authorization: 'Bearer ' + token } });
    cleanup.push(() => ws.terminate());
    const events: Wire[] = [];
    ws.on('message', data => events.push(JSON.parse(data.toString())));
    ws.on('error', () => {});
    return {
      ws, events,
      closed: new Promise<number>(resolve => ws.once('close', resolve)),
      send: (event: Wire) => ws.send(JSON.stringify(event)),
      event: (type: string, match: (value: Wire) => boolean = () => true) =>
        vi.waitFor(() => {
          const value = events.find(event => event.type === type && match(event));
          expect(value, type + ' after ' + events.map(event => event.type).join(', ')).toBeDefined();
          return value!;
        }, { interval: 5 }),
    };
  };
  return { connect, endpoint, exp, requests, synthesis, closed, closedLeases, mode: (value: typeof mode) => { mode = value; }, release: () => releaseText?.() };
}

const append = { type: 'input_audio_buffer.append', audio: Buffer.alloc(4800).toString('base64') };
const commit = { type: 'input_audio_buffer.commit' };
const create = { type: 'response.create' };
const user = { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run checks' }] } };

it.each([false, true])('finalizes dictation without starting a conversation, including silence (%s)', async (silence) => {
  const f = await fixture(10_000, false, {}, silence);
  const socket = f.connect('dictation-token');
  await socket.event('session.created');
  socket.send({ type: 'session.update', session: { instructions: 'Speak a reply', tools: [], turn_detection: {} } });
  socket.send(user);
  socket.send(create);
  socket.send(append);
  if (!silence) {
    await socket.event('conversation.item.input_audio_transcription.delta');
    socket.send({ type: 'input_audio_buffer.clear' });
    await socket.event('input_audio_buffer.cleared');
    socket.send(append);
  }
  socket.send(commit);
  expect(await socket.event('conversation.item.input_audio_transcription.completed')).toMatchObject({
    transcript: silence ? '' : 'check vitest',
  });
  expect(f.requests).toEqual([]);
  expect(f.synthesis).toEqual([]);
  expect(socket.events.some(event => event.type === 'response.created')).toBe(false);
  socket.ws.close();
  await socket.closed;
  await vi.waitFor(() => expect(f.closedLeases).toHaveLength(1));
});

it.each([false, true])('speaks the first clause over the socket before LLM completion (alternate speech providers: %s)', async alternate => {
  const f = await fixture(10_000, alternate);
  const client = f.connect();
  await client.event('session.created');
  client.send(append);
  await client.event('input_audio_buffer.speech_started');
  expect((await client.event('conversation.item.input_audio_transcription.delta')).delta).toBe('check');
  client.send(commit);
  client.send(create);
  expect((await client.event('conversation.item.input_audio_transcription.completed')).transcript).toBe('check vitest');
  expect(client.events.filter(event => event.type === 'conversation.item.input_audio_transcription.delta')
    .map(event => event.delta)).toEqual(['check', ' vite']);
  expect(Buffer.from((await client.event('response.output_audio.delta')).delta, 'base64')).toHaveLength(4800);
  const first = alternate ? 'First clause,' : 'First sentence.';
  expect(f.synthesis).toEqual([first]);
  expect(client.events.some(event => event.type === 'response.done')).toBe(false);
  f.release();
  expect((await client.event('response.done')).response.status).toBe('completed');
  expect(f.synthesis).toEqual([first, 'Next sentence.']);
});

it('cannot reconnect a previously claimed lease, including after disconnect', async () => {
  const f = await fixture();
  const first = f.connect('lease-token', true);
  const { session } = await first.event('session.created');
  first.ws.close();
  await first.closed;
  expect(first.ws.protocol).toBe('realtime');
  const reconnected = f.connect('lease-token', true);
  await expect(once(reconnected.ws, 'open')).rejects.toThrow('409');
  await vi.waitFor(() => expect(f.closedLeases).toEqual([
    expect.objectContaining({ sessionId: session.id, leaseId: 'lease-token', durationSeconds: 1 }),
  ]));
});

it('forwards two interleaved tool calls and supplies both results to the spoken follow-up', async () => {
  const f = await fixture();
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({
    type: 'function', name, parameters: { type: 'object' },
  })) } });
  client.send(user);
  client.send(create);
  const result = await client.event('response.done');
  expect(result.response.output).toMatchObject([
    { type: 'function_call', call_id: 'a', name: 'lookup', arguments: '{"id":1}' },
    { type: 'function_call', call_id: 'b', name: 'summarize', arguments: '{}' },
  ]);
  expect(client.events.filter(event => event.type === 'response.function_call_arguments.done')).toHaveLength(2);
  expect(f.requests[0]?.tools).toHaveLength(2);
  for (const call_id of ['b', 'a']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  await client.event('response.done', event => event.response.id !== result.response.id);
  expect(f.requests[1]?.messages).toEqual(expect.arrayContaining([
    { role: 'tool', tool_call_id: 'a', content: 'ok-a' },
    { role: 'tool', tool_call_id: 'b', content: 'ok-b' },
  ]));
});

it.each(['speech onset', 'response.cancel'])('aborts both upstream transports on %s and keeps only heard audio', async trigger => {
  const f = await fixture();
  f.mode('interrupt');
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  const audio = await client.event('response.output_audio.delta');
  await client.event('response.output_audio.delta', event => event !== audio);
  if (trigger === 'speech onset') {
    client.send(append);
    await client.event('input_audio_buffer.speech_started');
  } else client.send({ type: 'response.cancel', response_id: audio.response_id });
  await vi.waitFor(() => expect(f.closed).toEqual({ llm: true, tts: true }));
  await client.event('output_audio_buffer.cleared');
  expect((await client.event('response.done')).response.status).toBe('cancelled');
  client.send({ type: 'response.cancel', response_id: audio.response_id });
  client.send({ type: 'conversation.item.truncate', item_id: audio.item_id, content_index: 0, audio_end_ms: 100 });
  await client.event('conversation.item.truncated');
  f.mode('text');
  if (trigger === 'speech onset') client.send(commit);
  else client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta', event => event.response_id !== audio.response_id);
  f.release();
  expect(f.requests[1]?.messages.filter(message => (message as { role: string }).role === 'assistant'))
    .toEqual([{ role: 'assistant', content: 'First sentence.' }]);
});

it('rejects invalid and parallel admission, hard-stops at expiry and reports final duration', async () => {
  const f = await fixture(1350);
  const denied = f.connect('invalid');
  await denied.closed;
  expect(denied.events).toEqual([]);
  const client = f.connect();
  const { session } = await client.event('session.created');
  const duplicate = f.connect();
  await duplicate.closed;
  expect(duplicate.events).toEqual([]);
  expect(await once(client.ws, 'close')).toEqual([4001, Buffer.from('voice_lease_expired')]);
  expect((await client.event('error')).error.code).toBe('voice_lease_expired');
  expect(f.closedLeases).toHaveLength(1);
  const attested = f.closedLeases[0]!;
  expect(attested).toEqual({ sessionId: session.id, leaseId: 'lease-token', startedAtMs: expect.any(Number),
    endedAtMs: Math.floor(f.exp * 1000), durationSeconds: expect.any(Number) });
  expect(attested.durationSeconds).toBe(Math.ceil((attested.endedAtMs - attested.startedAtMs) / 1000));
  const expired = f.connect();
  await expired.closed;
  expect(expired.events).toEqual([]);
});

it.each([
  [{ maxInstructionsBytes: 4 }, { instructions: 'ééé' }],
  [{ maxTools: 1 }, { tools: [{ type: 'function', name: 'one' }, { type: 'function', name: 'two' }] }],
  [{ maxToolSchemaBytes: 4 }, { tools: [{ type: 'function', name: 'one', parameters: { type: 'object' } }] }],
] as const)('rejects oversized session configuration', async (limits, session) => {
  const f = await fixture(10_000, false, limits);
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session });
  expect((await client.event('error')).error.code).toBe('voice_session_config_limit');
});

it.each([
  [{ maxAudioBytesPerSecond: 100 }, append, 1, 'voice_audio_rate_limit'],
  [{ maxBufferedAudioBytes: 100 }, append, 1, 'voice_audio_buffer_limit'],
  [{ maxMessagesPerSecond: 1 }, { type: 'output_audio_buffer.clear' }, 3, 'voice_message_rate_limit'],
] as const)('stops clients exceeding an ingress limit', async (limits, event, count, code) => {
  const f = await fixture(10_000, false, limits);
  const client = f.connect();
  await client.event('session.created');
  for (let i = 0; i < count; i++) client.send(event);
  expect((await client.event('error')).error.code).toBe(code);
  expect(await client.closed).toBe(1008);
});

it('limits generated tokens and synthesized text independently', async () => {
  const f = await fixture(10_000, false, { maxLlmOutputTokens: 7, maxTtsCharsPerTurn: 5 });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.release();
  await client.event('response.done');
  expect(f.requests[0]?.max_tokens).toBe(7);
  expect(f.synthesis.join('')).toBe('First');
});

it('creates exactly one response for each user turn and complete tool-result batch', async () => {
  const f = await fixture();
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(create);
  client.send(user);
  client.send(create);
  const first = await client.event('response.done');
  client.send(create);
  for (const call_id of ['a', 'a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  await client.event('response.output_audio.delta');
  f.release();
  await client.event('response.done', event => event.response.id !== first.response.id);
  client.send(create);
  client.send(create);
  client.send({ type: 'output_audio_buffer.clear' });
  await client.event('output_audio_buffer.cleared');
  expect(f.requests).toHaveLength(2);
  expect(f.requests[0]?.messages).toEqual([{ role: 'user', content: 'Run checks' }]);
  expect(f.requests[1]?.messages.filter(message => (message as { role: string }).role === 'tool')).toHaveLength(2);
});

it.each([
  [{ maxUserMessageBytes: 4 }, user, 'voice_user_message_limit'],
] as const)('rejects oversized user content before it reaches the provider', async (limits, event, code) => {
  const f = await fixture(10_000, false, limits);
  const client = f.connect();
  await client.event('session.created');
  client.send(event);
  client.send(create);
  expect((await client.event('error')).error.code).toBe(code);
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(0);
});

it('trims oldest complete turns before sending the bounded context', async () => {
  const f = await fixture(10_000, false, { maxToolResultBytes: 4, maxContextBytes: 200 });
  const client = f.connect();
  await client.event('session.created');
  for (let turn = 0; turn < 3; turn++) {
    client.send(user);
    client.send(create);
    await client.event('response.output_audio.delta', event => !client.events.some(other => other.type === 'response.done' && other.response.id === event.response_id));
    f.release();
    await vi.waitFor(() => expect(client.events.filter(event => event.type === 'response.done')).toHaveLength(turn + 1));
  }
  expect(f.requests).toHaveLength(3);
  expect(Buffer.byteLength(JSON.stringify(f.requests[2]?.messages))).toBeLessThanOrEqual(200);
  expect(f.requests[2]?.messages[0]).toEqual({ role: 'user', content: 'Run checks' });
  expect(f.requests[2]?.messages.length).toBeLessThan(5);
});

it('bounds messages queued without a response request', async () => {
  const f = await fixture(10_000, false, { maxContextBytes: 200 });
  const client = f.connect();
  await client.event('session.created');
  for (const role of ['system', 'user']) client.send({ type: 'conversation.item.create', item: {
    type: 'message', role, content: [{ type: 'input_text', text: 'a'.repeat(101) }],
  } });
  await vi.waitFor(() => expect(client.events).toContainEqual(expect.objectContaining({
    type: 'error', error: { code: 'voice_context_limit' },
  })));
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(0);
});

it('bounds queued tool results before the continuation is requested', async () => {
  const f = await fixture(10_000, false, { maxContextBytes: 450 });
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(user);
  client.send(create);
  await client.event('response.done');
  for (const call_id of ['a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'a'.repeat(230) },
  });
  await vi.waitFor(() => expect(client.events).toContainEqual(expect.objectContaining({
    type: 'error', error: { code: 'voice_context_limit' },
  })));
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(1);
});

it('stops oversized tool output before a tool continuation reaches the provider', async () => {
  const f = await fixture(10_000, false, { maxToolResultBytes: 4 });
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(user);
  client.send(create);
  await client.event('response.done');
  client.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'a', output: 'ééé' } });
  expect((await client.event('error')).error.code).toBe('voice_tool_result_limit');
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(1);
});

it('returns 503 at capacity and admits a different lease after disconnect', async () => {
  const f = await fixture(10_000, false, { maxConcurrentSessions: 1 });
  const client = f.connect();
  await client.event('session.created');
  const crowded = f.connect('second-token');
  await expect(once(crowded.ws, 'open')).rejects.toThrow('503');
  client.ws.close();
  await client.closed;
  await f.connect('second-token').event('session.created');
});
