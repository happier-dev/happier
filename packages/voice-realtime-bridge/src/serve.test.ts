import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32 } from 'node:zlib';
import WebSocket, { WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { happierVoicePersonas, type HappierVoicePersonaId } from '@happier-dev/protocol/voice/hostedVoice';
import { createHostedRealtimeBridge } from '../../../apps/server/sources/voice/providers/hostedRealtimeBridge.js';
import { createVoiceRealtimeBridge } from './index.js';
import { createVoiceRealtimeBridgeFromEnv } from './serve.js';

const env = {
  VOICE_BRIDGE_SIGNING_SECRET: 'test-signing-secret',
  VOICE_BRIDGE_INTERNAL_SECRET: 'test-internal-secret',
  VOICE_BRIDGE_SERVER_INTERNAL_URL: 'http://127.0.0.1:3100',
  DEEPGRAM_API_KEY: 'test-deepgram',
  GEMINI_API_KEY: 'test-gemini',
  CARTESIA_API_KEY: 'test-cartesia',
  CARTESIA_VOICE_ID: 'test-voice',
};

it('provides an unauthenticated health route on the bridge HTTP server', async () => {
  const bridge = createVoiceRealtimeBridge({
    async claimLease() { return { ok: false, reason: 'not_found' }; },
    async heartbeatLease() {},
    async closeLease() {},
    verifyLease: () => null,
    stt: () => { throw new Error('unexpected_stt'); },
    llm: async function* () {},
    tts: async function* () {},
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  } finally {
    bridge.close();
  }
});

it('requires credentials for the selected providers and rejects invalid settings before listening', () => {
  for (const key of Object.keys(env)) {
    expect(() => createVoiceRealtimeBridgeFromEnv({ ...env, [key]: ' ' })).toThrow(key);
  }
  for (const [key, value] of [
    ['PORT', '3090junk'],
    ['PORT', '65536'],
    ['HOST', ' '],
    ['VOICE_BRIDGE_LLM_PROVIDER', 'unknown'],
    ['VOICE_BRIDGE_TTS_PROVIDER', 'unknown'],
    ['VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE', '0'],
    ['VOICE_BRIDGE_LLM_BASE_URL', 'https://user:password@provider.invalid/v1'],
    ['VOICE_BRIDGE_STT_URL', 'https://provider.invalid/listen'],
  ]) {
    expect(() => createVoiceRealtimeBridgeFromEnv({ ...env, [key!]: value })).toThrow(key);
  }
  expect(() => createVoiceRealtimeBridgeFromEnv({ ...env, VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE: '1' }))
    .toThrow('VOICE_BRIDGE_LLM_INPUT_DOLLARS_PER_MILLION_TOKENS');
  const openAiEnv = {
    VOICE_BRIDGE_SIGNING_SECRET: env.VOICE_BRIDGE_SIGNING_SECRET,
    VOICE_BRIDGE_INTERNAL_SECRET: env.VOICE_BRIDGE_INTERNAL_SECRET,
    VOICE_BRIDGE_SERVER_INTERNAL_URL: env.VOICE_BRIDGE_SERVER_INTERNAL_URL,
    DEEPGRAM_API_KEY: env.DEEPGRAM_API_KEY,
    VOICE_BRIDGE_LLM_PROVIDER: 'openai',
    VOICE_BRIDGE_TTS_PROVIDER: 'openai',
  };
  expect(() => createVoiceRealtimeBridgeFromEnv(openAiEnv)).toThrow('OPENAI_API_KEY');
  const bridge = createVoiceRealtimeBridgeFromEnv({ ...openAiEnv, OPENAI_API_KEY: 'test-openai' });
  expect(bridge).toMatchObject({ host: '0.0.0.0', port: 3090 });
  bridge.close();
});

it('accepts a server-minted HS256 lease over WebSocket and rejects invalid leases', async () => {
  const requests: Array<{ url: string | undefined; auth: string | undefined; body: Record<string, unknown> }> = [];
  const home = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"reservedSeconds":31}');
  });
  home.listen(0, '127.0.0.1');
  await once(home, 'listening');
  const bridge = createVoiceRealtimeBridgeFromEnv({
    ...env, VOICE_BRIDGE_SERVER_INTERNAL_URL: `http://127.0.0.1:${(home.address() as AddressInfo).port}`,
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  const internalUrl = `http://127.0.0.1:${(bridge.server.address() as AddressInfo).port}`;
  const endpointUrl = internalUrl.replace('http:', 'ws:') + '/v1/realtime';
  const mintEnv = { ...env, VOICE_BRIDGE_WS_URL: endpointUrl };
  const mint = createHostedRealtimeBridge(mintEnv)!;
  const future = new Date(Date.now() + 30_321);
  const wrongSecret = createHostedRealtimeBridge({ ...mintEnv, VOICE_BRIDGE_SIGNING_SECRET: 'different-secret' })!;
  const token = mint.mintLease('lease', future);
  const [, payload] = token.split('.');
  const wrongAlgorithm = `${Buffer.from('{"alg":"HS384"}').toString('base64url')}.${payload}`;
  const signature = createHmac('sha256', env.VOICE_BRIDGE_SIGNING_SECRET).update(wrongAlgorithm).digest('base64url');
  try {
    for (const token of [
      `${wrongAlgorithm}.${signature}`,
      wrongSecret.mintLease('lease', future),
      mint.mintLease('lease', new Date(Date.now() - 1_000)),
      mint.mintLease('', future),
    ]) {
      const socket = new WebSocket(endpointUrl, ['realtime', `openai-insecure-api-key.${token}`]);
      await expect(once(socket, 'open')).rejects.toThrow('401');
    }
    const socket = new WebSocket(endpointUrl, ['realtime', `openai-insecure-api-key.${token}`]);
    const message = once(socket, 'message');
    await once(socket, 'open');
    const [frame] = await message;
    const { session } = JSON.parse(String(frame));
    const closed = once(socket, 'close');
    socket.close();
    await closed;
    await vi.waitFor(() => expect(requests).toEqual([
      { url: '/internal/voice/leases/lease/claim', auth: 'Bearer test-internal-secret', body: { sessionId: session.id } },
      { url: '/internal/voice/leases/lease/close', auth: 'Bearer test-internal-secret', body: {
        sessionId: session.id, durationSeconds: expect.any(Number), startedAtMs: expect.any(Number), endedAtMs: expect.any(Number),
        providerUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false },
      } },
    ]));
  } finally {
    bridge.close();
    home.close();
  }
});

it.each(['speech opt-out', 'cumulative prompt budget'] as const)('uses the signed persona with %s', async (scenario) => {
  const recognition = createServer();
  const recognitionSockets = new WebSocketServer({ server: recognition });
  const recognitionPaths: string[] = [];
  recognitionSockets.on('connection', (_socket, request) => recognitionPaths.push(request.url ?? ''));
  recognition.listen(0, '127.0.0.1');
  await once(recognition, 'listening');
  const nativeFetch = globalThis.fetch;
  const voices: string[] = [];
  const providerUrls: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith('/claim')) {
      return Response.json({ ok: true, reservedSeconds: 30, attestedDurationSeconds: 0, supportsImageInput: true,
        ...(scenario === 'cumulative prompt budget' && { providerUsage: {
          inputTokens: 122_879, outputTokens: 0, cachedInputTokens: 0, sttAudioBytes: 0,
          ttsCharacters: 0, llmUsageIncomplete: false,
        } }),
      });
    }
    if (url.pathname.endsWith('/close')) return Response.json({ ok: true });
    if (url.pathname.endsWith('/chat/completions')) {
      providerUrls.push(url.href);
      return new Response('data: {"choices":[{"delta":{"content":"Hello."}}]}\n\ndata: {"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n');
    }
    if (url.pathname.endsWith('/audio/speech')) {
      providerUrls.push(url.href);
      voices.push(JSON.parse(String(init?.body)).voice);
      return new Response(Buffer.alloc(2));
    }
    return nativeFetch(input, init);
  });
  const bridge = createVoiceRealtimeBridgeFromEnv({
    ...env, VOICE_BRIDGE_TTS_PROVIDER: 'openai', OPENAI_API_KEY: 'test-openai',
    VOICE_BRIDGE_LLM_BASE_URL: 'http://self-hosted.invalid/custom/v1/',
    VOICE_BRIDGE_TTS_BASE_URL: 'http://speech-host.invalid/speech/v1',
    VOICE_BRIDGE_STT_URL: `ws://127.0.0.1:${(recognition.address() as AddressInfo).port}/custom/listen?encoding=linear16&sample_rate=24000`,
  });
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const token = mint.mintLease('lease', new Date(Date.now() + 30_000), { personaId: 'nora', purpose: 'conversation' });
    const socket = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    const events: string[] = [];
    socket.on('message', data => {
      const event = JSON.parse(String(data));
      events.push(event.type === 'response.done' ? [event.type, event.response.status].join(':') : event.error?.code ?? event.type);
    });
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.alloc(4800).toString('base64') }));
    await vi.waitFor(() => expect(recognitionPaths).toHaveLength(1));
    const recognitionUrl = new URL(recognitionPaths[0]!, 'http://localhost');
    expect(recognitionUrl.pathname).toBe('/custom/listen');
    expect(recognitionUrl.searchParams.get('sample_rate')).toBe('24000');
    if (scenario === 'speech opt-out') expect(recognitionUrl.searchParams.get('mip_opt_out')).toBe('true');
    socket.send(JSON.stringify({ type: 'session.update', session: { voice: 'alloy', personaId: 'clara' } }));
    socket.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Do not dispatch this screenshot.' },
        { type: 'input_image', image_url: `data:image/png;base64,${voiceImage}` },
      ],
    } }));
    socket.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => {
      expect(events).toContain('voice_image_input_unavailable');
      expect(events).toContain('response.done:cancelled');
    });
    expect(providerUrls).toEqual([]);
    socket.send(JSON.stringify({
      type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
    }));
    socket.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(events.find(event => event === 'response.done:completed' || event === 'voice_provider_token_limit'))
      .toBe('response.done:completed'));
    expect(voices).toEqual(['nova']);
    expect(providerUrls).toEqual(['http://self-hosted.invalid/custom/v1/chat/completions', 'http://speech-host.invalid/speech/v1/audio/speech']);
  } finally {
    bridge.close();
    for (const socket of recognitionSockets.clients) socket.terminate();
    recognitionSockets.close();
    recognition.close();
    vi.unstubAllGlobals();
  }
});

it('uses distinct Cartesia voices and streams Nora PCM following a client tool result', async () => {
  const upstream = createServer(async (request, response) => {
    if (request.url === '/v1/chat/completions') {
      const body = await Array.fromAsync(request);
      const { messages, tools } = JSON.parse(Buffer.concat(body).toString());
      const delta = tools?.length && !messages.some((message: { role: string }) => message.role === 'tool')
        ? { tool_calls: [{ index: 0, id: 'run-call', type: 'function', function: { name: 'getExecutionRun', arguments: '{"runId":"run-1"}' } }] }
        : { content: 'Hello.' };
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end(
        `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: {"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"reservedSeconds":30}');
  });
  const cartesia = new WebSocketServer({ server: upstream, path: '/tts' });
  const requestedVoices: string[] = [];
  cartesia.on('connection', (socket) => socket.once('message', (message) => {
    const { context_id, voice } = JSON.parse(String(message));
    requestedVoices.push(voice.id);
    if (voice.id === '6665c84e-f686-4169-bc82-9f24ddeffed3') {
      socket.send(JSON.stringify({ type: 'error', status_code: 404, context_id }));
      return;
    }
    socket.send(JSON.stringify({ type: 'chunk', context_id, data: 'AQACAA==' }));
    socket.send(JSON.stringify({ type: 'done', context_id }));
  }));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upstreamHost = `127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const bridge = createVoiceRealtimeBridgeFromEnv({
    ...env, CARTESIA_VOICE_ID: undefined,
    VOICE_BRIDGE_SERVER_INTERNAL_URL: `http://${upstreamHost}`,
    VOICE_BRIDGE_LLM_BASE_URL: `http://${upstreamHost}/v1`,
    VOICE_BRIDGE_TTS_URL: `ws://${upstreamHost}/tts`,
  });
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const voicesByPersona = new Map<HappierVoicePersonaId, string>();
    for (const personaId of Object.keys(happierVoicePersonas) as HappierVoicePersonaId[]) {
      const token = mint.mintLease(personaId, new Date(Date.now() + 30_000), { personaId, purpose: 'conversation' });
      const socket = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
      try {
        const audio: string[] = [];
        const terminal = new Promise<string>(resolve => {
          socket.once('close', (_code, reason) => resolve(reason.toString()));
          socket.on('message', data => {
            const event = JSON.parse(String(data));
            if (event.type === 'response.function_call_arguments.done') {
              expect(event).toMatchObject({ name: 'getExecutionRun', call_id: 'run-call' });
              socket.send(JSON.stringify({ type: 'conversation.item.create', item: {
                type: 'function_call_output', call_id: event.call_id, output: '{"ok":true}',
              } }));
              socket.send(JSON.stringify({ type: 'response.create' }));
            }
            if (event.type === 'response.output_audio.delta') audio.push(event.delta);
            if (event.type === 'response.done' && audio.length) resolve(event.response.status);
          });
        });
        await once(socket, 'open');
        if (personaId === 'nora') {
          socket.send(JSON.stringify({ type: 'session.update', session: {
            tools: [{ type: 'function', name: 'getExecutionRun', parameters: { type: 'object' } }],
          } }));
        }
        socket.send(JSON.stringify({
          type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Please read the summary aloud.' }] },
        }));
        socket.send(JSON.stringify({ type: 'response.create' }));
        expect(await terminal, personaId).toBe('completed');
        expect(audio).toEqual(['AQACAA==']);
        expect(requestedVoices).toHaveLength(1);
        const voiceId = requestedVoices.pop()!;
        expect(voiceId, personaId).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
        voicesByPersona.set(personaId, voiceId);
      } finally {
        socket.terminate();
      }
    }
    expect(new Set(voicesByPersona.values()).size).toBe(5);
  } finally {
    bridge.close();
    for (const socket of cartesia.clients) socket.terminate();
    cartesia.close();
    upstream.close();
  }
});

const voiceImage = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaPgPAAIDAYAkYfWXAAAAAElFTkSuQmCC';
// Pad a valid PNG with a text chunk to exercise transport size independently of image tokens.
const png = Buffer.from(voiceImage, 'base64');
const pngText = Buffer.from('Description\0' + 'x'.repeat(48_000));
const pngChunk = Buffer.alloc(pngText.length + 12);
pngChunk.writeUInt32BE(pngText.length, 0);
pngChunk.write('tEXt', 4);
pngText.copy(pngChunk, 8);
pngChunk.writeUInt32BE(crc32(pngChunk.subarray(4, -4)), pngChunk.length - 4);
const budgetTestImage = Buffer.concat([png.subarray(0, -12), pngChunk, png.subarray(-12)]).toString('base64');
const fundedGeminiEnv = {
  ...env, VOICE_BRIDGE_TTS_PROVIDER: 'openai', OPENAI_API_KEY: 'test-openai',
  VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE: '1',
  VOICE_BRIDGE_LLM_INPUT_DOLLARS_PER_MILLION_TOKENS: '0.30',
  VOICE_BRIDGE_LLM_CACHED_INPUT_DOLLARS_PER_MILLION_TOKENS: '0.03',
  VOICE_BRIDGE_LLM_OUTPUT_DOLLARS_PER_MILLION_TOKENS: '2.50',
  VOICE_BRIDGE_STT_DOLLARS_PER_MINUTE: '0.01',
  VOICE_BRIDGE_TTS_DOLLARS_PER_MILLION_CHARACTERS: '10',
};

it.each([
  { name: 'empty STOP', frames: [{ candidates: [{ finishReason: 'STOP' }] }], status: 'completed', inputTokens: 24, outputTokens: 5 },
  { name: 'thoughts-only STOP', frames: [
    { candidates: [{ content: { parts: [{ text: 'Internal reasoning', thought: true }] }, finishReason: 'STOP' }] },
    { usageMetadata: { thoughtsTokenCount: 3 } },
  ], status: 'completed', inputTokens: 24, outputTokens: 8 },
  { name: 'blocked prompt', frames: [{ promptFeedback: { blockReason: 'SAFETY' } }], status: 'incomplete', inputTokens: 12, outputTokens: 0 },
  { name: 'blocked answer', frames: [{ candidates: [{ finishReason: 'SAFETY' }] }], status: 'incomplete', inputTokens: 12, outputTokens: 0 },
  { name: 'later text', frames: [{ candidates: [{ content: { parts: [{ text: 'Ready.' }] }, finishReason: 'STOP' }] }], status: 'unavailable', inputTokens: 12, outputTokens: 0 },
  { name: 'later tool call', frames: [{ candidates: [{ content: { parts: [
    { functionCall: { id: 'check-run', name: 'getExecutionRun', args: {} } },
  ] }, finishReason: 'STOP' }] }], status: 'unavailable', inputTokens: 12, outputTokens: 0 },
  { name: 'MAX_TOKENS with a complete tool call', frames: [
    { candidates: [{ content: { parts: [
      { functionCall: { id: 'check-run', name: 'getExecutionRun', args: {} } },
    ] }, finishReason: 'MAX_TOKENS' }], usageMetadata: { candidatesTokenCount: 5 } },
  ], status: 'incomplete', reason: 'max_output_tokens', inputTokens: 12, outputTokens: 5 },
])('settles Hosted Gemini usage and tool delivery for $name', async ({ frames, status, reason = 'content_filter', inputTokens, outputTokens }) => {
  const leaseId = 'gemini-no-candidate-count';
  const leaseUrl = `${env.VOICE_BRIDGE_SERVER_INTERNAL_URL}/internal/voice/leases/${leaseId}`;
  const reports: unknown[] = [];
  let requests = 0;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === `${leaseUrl}/claim`) return Response.json({ ok: true, reservedSeconds: 30 });
    if (url.href === `${leaseUrl}/close`) {
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    if (url.hostname !== 'generativelanguage.googleapis.com') throw new Error(`Unexpected fetch to ${url}`);
    const reply = ++requests === 1 ? [{ usageMetadata: { promptTokenCount: 12 } }, ...frames] : [{
      candidates: [{ content: { parts: [{ text: 'Ready.' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 },
    }];
    return new Response(reply.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const bridge = createVoiceRealtimeBridgeFromEnv(fundedGeminiEnv);
  let socket: WebSocket | undefined;
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const token = mint.mintLease(leaseId, new Date(Date.now() + 30_000));
    const connection = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    socket = connection;
    const completions: unknown[] = [];
    const toolEvents: unknown[] = [];
    connection.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'response.done') completions.push(event.response);
      if (event.type === 'response.function_call_arguments.done') toolEvents.push(event);
    });
    const closed = once(connection, 'close');
    await once(connection, 'open');
    connection.send(JSON.stringify({ type: 'session.update', session: {
      tools: [{ type: 'function', name: 'getExecutionRun', parameters: { type: 'object' } }],
    } }));
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check the run.' }],
    } }));
    connection.send(JSON.stringify({ type: 'response.create', response: { output_modalities: ['text'] } }));

    await vi.waitFor(() => expect(completions.length + reports.length).toBeGreaterThan(0));
    if (status === 'unavailable') {
      expect(completions).toEqual([]);
      expect((await closed).map(String)).toEqual(['1008', 'voice_provider_usage_unavailable']);
    } else {
      expect(completions).toMatchObject([status === 'completed'
        ? { status, output: [{ content: [{ type: 'output_text', text: 'Ready.' }] }] }
        : { status, status_details: { reason }, output: [] }]);
      expect(toolEvents).toEqual([]);
      expect(connection.readyState).toBe(WebSocket.OPEN);
      connection.close();
      await closed;
    }
    expect(requests).toBe(status === 'completed' ? 2 : 1);
    await vi.waitFor(() => expect(reports).toEqual([expect.objectContaining({ providerUsage: expect.objectContaining({
      inputTokens, outputTokens, llmUsageIncomplete: status === 'unavailable',
    }) })]));
  } finally {
    socket?.terminate();
    bridge.close();
    vi.unstubAllGlobals();
  }
});

it.each(['user turn', 'matching tool result'] as const)('continues a native Gemini image from the %s and reports usage once per request', async (delivery) => {
  const image = budgetTestImage;
  const imagePart = { type: 'input_image', image_url: `data:image/png;base64,${image}` };
  const imageOnOpeningTurn = delivery === 'user turn';
  const nativePath = '/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent';
  const requests: Array<{ url: URL; body: unknown; apiKey: string | null; redirect?: RequestRedirect }> = [];
  const reports: unknown[] = [];
  const leaseId = 'native-image-turn';
  const leaseUrl = `${env.VOICE_BRIDGE_SERVER_INTERNAL_URL}/internal/voice/leases/${leaseId}`;
  const nativeFetch = globalThis.fetch;
  const thoughtSignature = 'b3BhcXVlLWNvbnRpbnVhdGlvbg==';
  const context = 'The selected window shows the run summary.';
  const instructions = 'Use the configured Run tool when asked.';
  const functionCall = { id: 'check-run', name: 'getExecutionRun', args: { runId: 'run-1' } };
  let homeSupportsImages = false;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === `${leaseUrl}/claim`) return Response.json({
      ok: true, reservedSeconds: 30, ...(homeSupportsImages ? { supportsImageInput: true } : {}),
    });
    if (url.href === `${leaseUrl}/close`) {
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/audio/speech')) return new Response(Buffer.from([1, 0]));
    if (url.hostname !== 'generativelanguage.googleapis.com') return nativeFetch(input, init);

    requests.push({ url, body: JSON.parse(String(init?.body)), apiKey: new Headers(init?.headers).get('x-goog-api-key'),
      ...(init?.redirect ? { redirect: init.redirect } : {}) });
    if (url.pathname !== nativePath) {
      return new Response('data: {"choices":[{"delta":{"content":"Compatible response."}}]}\n\ndata: [DONE]\n\n');
    }
    const imageTokens = requests.length === 2 || (requests.length === 1 && imageOnOpeningTurn) ? 4 : 0;
    const usageMetadata = {
      promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 2,
      ...(imageTokens ? { cachedContentTokenCount: 2, cacheTokensDetails: [
        { modality: 'TEXT', tokenCount: 1 }, { modality: 'IMAGE', tokenCount: 1 },
      ] } : {}),
      promptTokensDetails: [
        { modality: 'TEXT', tokenCount: 12 - imageTokens },
        ...(imageTokens ? [{ modality: 'IMAGE', tokenCount: imageTokens }] : []),
      ],
    };
    const parts = requests.length === 1 ? [{ functionCall, thoughtSignature }] : [{ text: 'Run one is ready.' }];
    const frames = [
      { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata },
      { usageMetadata },
    ];
    const sse = frames.map(frame => `data: ${JSON.stringify(frame)}\r\n\r\n`).join('');
    return new Response(new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(sse);
        controller.enqueue(bytes.subarray(0, 11));
        controller.enqueue(bytes.subarray(11));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  });

  const bridge = createVoiceRealtimeBridgeFromEnv({ ...fundedGeminiEnv, VOICE_BRIDGE_MAX_PROVIDER_TOKENS_PER_LEASE: '3500' });
  let socket: WebSocket | undefined;
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const token = mint.mintLease(leaseId, new Date(Date.now() + 30_000));
    const legacy = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    socket = legacy;
    const legacySession = once(legacy, 'message');
    await once(legacy, 'open');
    expect(JSON.parse(String((await legacySession)[0]))).toMatchObject({ type: 'session.created' });
    expect(JSON.parse(String((await legacySession)[0])).session).not.toHaveProperty('happier_image_tool_results');
    const refusal = new Promise<unknown>(resolve => legacy.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'error') resolve(event.error);
    }));
    legacy.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${image}` }],
    } }));
    expect(await refusal).toMatchObject({ code: 'voice_image_input_unavailable' });
    expect(requests).toEqual([]);
    const legacyClosed = once(legacy, 'close');
    legacy.close();
    await legacyClosed;
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    reports.length = 0;
    homeSupportsImages = true;

    const connection = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    socket = connection;
    const fundedSession = once(connection, 'message');
    const completions: Array<{ status: string; output: Array<{ call_id?: string }> }> = [];
    const errors: unknown[] = [];
    connection.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'response.done') completions.push(event.response);
      if (event.type === 'error') errors.push(event.error);
    });
    await once(connection, 'open');
    expect(JSON.parse(String((await fundedSession)[0]))).toMatchObject({
      type: 'session.created', session: { happier_image_tool_results: true },
    });
    connection.send(JSON.stringify({ type: 'session.update', session: {
      instructions,
      tools: [{ type: 'function', name: functionCall.name, parameters: { type: 'object' } }],
    } }));
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'system', content: [{ type: 'input_text', text: context }],
    } }));
    if (imageOnOpeningTurn) {
      connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
        type: 'message', role: 'user', content: [
          { type: 'input_text', text: 'Reject this mixed item.' },
          imagePart,
          { type: 'input_audio', audio: Buffer.alloc(48_000, 1).toString('base64') },
        ],
      } }));
    }
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Check the run in this image.' },
        ...(imageOnOpeningTurn ? [imagePart] : []),
      ],
    } }));
    connection.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.stringify(requests[0]?.body).includes('audio/wav')).toBe(false);
    expect(JSON.stringify(requests[0]?.body)).not.toContain('Reject this mixed item.');
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    expect(errors).toEqual(imageOnOpeningTurn ? [{ code: 'voice_audio_input_unavailable' }] : []);

    expect(requests.map(({ url }) => url.pathname)).toEqual([nativePath]);
    expect(requests[0]?.url.searchParams.get('alt')).toBe('sse');
    expect(requests[0]).toMatchObject({ apiKey: 'test-gemini', redirect: 'error' });
    expect(requests[0]?.body).toMatchObject({
      systemInstruction: { parts: [{ text: instructions }] },
      contents: expect.arrayContaining([expect.objectContaining({ role: 'user', parts: expect.arrayContaining([
        { text: 'Check the run in this image.' },
        ...(imageOnOpeningTurn ? [
          { inlineData: { mimeType: 'image/png', data: image }, mediaResolution: { level: 'MEDIA_RESOLUTION_HIGH' } },
        ] : []),
      ]) })]),
    });
    expect(JSON.stringify(requests[0]?.body).includes(image)).toBe(imageOnOpeningTurn);
    expect(JSON.stringify(requests[0]?.body)).toContain(context);
    expect(completions[0]).toMatchObject({ status: 'completed', output: [
      { type: 'function_call', name: functionCall.name, arguments: JSON.stringify(functionCall.args) },
    ] });
    const lateImage = new Promise<unknown>(resolve => connection.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'error') resolve(event.error);
    }));
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Late screenshot' },
        { type: 'input_image', image_url: `data:image/png;base64,${image}` },
      ],
    } }));
    expect(await lateImage).toMatchObject({ code: 'voice_image_turn_started' });
    const output = { state: 'ready' };
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'function_call_output', call_id: completions[0]!.output[0]!.call_id, output: JSON.stringify(output),
      ...(imageOnOpeningTurn ? {} : { image: imagePart }),
    } }));
    connection.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    expect(completions[1]?.status).toBe('completed');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toMatchObject({
      contents: expect.arrayContaining([
        expect.objectContaining({ role: 'model', parts: expect.arrayContaining([expect.objectContaining({ functionCall, thoughtSignature })]) }),
        expect.objectContaining({ role: 'user', parts: expect.arrayContaining([
          expect.objectContaining({ functionResponse: expect.objectContaining({
            id: functionCall.id, name: functionCall.name,
            ...(imageOnOpeningTurn ? {} : {
              response: { output, image: { $ref: 'observation' } },
              parts: [{ inlineData: { mimeType: 'image/png', data: image, displayName: 'observation' } }],
            }),
          }) }),
        ]) }),
      ]),
    });
    expect(JSON.stringify(requests[1]?.body)).toContain(output.state);
    expect(JSON.stringify(requests[1]?.body).split(image)).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.body)).not.toContain('Late screenshot');
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What next?' }],
    } }));
    connection.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(completions).toHaveLength(3));
    expect(completions[2]?.status).toBe('completed');
    expect(requests).toHaveLength(3);
    const laterRequest = JSON.stringify(requests[2]?.body);
    expect(laterRequest).toContain('What next?');
    expect(laterRequest).not.toContain(image);
    expect(laterRequest).not.toContain('audio/wav');

    const closed = once(connection, 'close');
    connection.close();
    await closed;
    await vi.waitFor(() => expect(reports).toEqual([
      expect.objectContaining({ providerUsage: expect.objectContaining({
        inputTokens: 36, imageInputTokens: imageOnOpeningTurn ? 8 : 4,
        audioInputTokens: 0, textInputTokens: imageOnOpeningTurn ? 28 : 32,
        cachedInputTokens: imageOnOpeningTurn ? 4 : 2, cachedImageInputTokens: imageOnOpeningTurn ? 2 : 1,
        cachedAudioInputTokens: 0, cachedTextInputTokens: imageOnOpeningTurn ? 2 : 1,
        outputTokens: 21, llmUsageIncomplete: false,
      }) }),
    ]));
  } finally {
    socket?.terminate();
    bridge.close();
    vi.unstubAllGlobals();
  }
});

/** One Gemini conversation whose model answers each request with the next given parts. */
async function withGeminiConversation(leaseId: string, answers: readonly object[], run: (conversation: Readonly<{
  requests: string[];
  send: (event: object) => void;
  say: (...content: object[]) => void;
  settleCall: (output: string, image?: string) => void;
  done: (count: number) => Promise<void>;
  errors: () => unknown[];
}>) => Promise<void>) {
  const requests: string[] = [];
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith('/claim')) return Response.json({ ok: true, reservedSeconds: 30, supportsImageInput: true });
    if (url.pathname.endsWith('/close')) return Response.json({ ok: true });
    if (url.pathname.endsWith('/audio/speech')) return new Response(Buffer.from([1, 0]));
    if (url.hostname !== 'generativelanguage.googleapis.com') return nativeFetch(input, init);
    const answer = answers[requests.length];
    requests.push(String(init?.body));
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [answer] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, promptTokensDetails: [
        { modality: 'TEXT', tokenCount: 3 }, { modality: 'IMAGE', tokenCount: 2 }] } })}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
  });
  const bridge = createVoiceRealtimeBridgeFromEnv(fundedGeminiEnv);
  let socket: WebSocket | undefined;
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const token = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!.mintLease(leaseId, new Date(Date.now() + 30_000));
    const connection = socket = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    const events: Array<{ type: string; error?: unknown; response?: { output: Array<{ call_id: string }> } }> = [];
    connection.on('message', data => events.push(JSON.parse(String(data))));
    await once(connection, 'open');
    const send = (event: object) => connection.send(JSON.stringify(event));
    const replies = () => events.filter(event => event.type === 'response.done');
    send({ type: 'session.update', session: { tools: [{ type: 'function', name: 'action_execute', parameters: { type: 'object' } }] } });
    await run({
      requests, send,
      say(...content) {
        send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content } });
        send({ type: 'response.create' });
      },
      settleCall(output, image) {
        send({ type: 'conversation.item.create', item: { type: 'function_call_output',
          call_id: replies().at(-1)!.response!.output[0]!.call_id, output,
          ...(image ? { image: { type: 'input_image', image_url: `data:image/png;base64,${image}` } } : {}) } });
      },
      done: count => vi.waitFor(() => expect(replies()).toHaveLength(count)),
      errors: () => events.filter(event => event.type === 'error'),
    });
  } finally {
    socket?.terminate();
    bridge.close();
    vi.unstubAllGlobals();
  }
}

it('answers the next words with a picture after the person stopped Voice at a tool call', async () => {
  await withGeminiConversation('stopped-tool-call', [
    { functionCall: { id: 'click', name: 'action_execute', args: {} } }, { text: 'Going on.' },
  ], async ({ requests, send, say, settleCall, done, errors }) => {
    say({ type: 'input_text', text: 'Place the order.' });
    await done(1);
    // The person said "Stop": the call is settled as cancelled and no reply is asked for.
    send({ type: 'response.cancel' });
    settleCall('{"errorCode":"tool_cancelled"}');
    say({ type: 'input_text', text: 'Continue.' }, { type: 'input_image', image_url: `data:image/png;base64,${voiceImage}` });
    await done(2);
    expect(errors()).toEqual([]);
    expect(requests[1]).toContain('tool_cancelled');
    expect(requests[1]).toContain(voiceImage);
  });
});

it('keeps only the newest picture of a tool while Voice works step by step', async () => {
  const call = (id: string) => ({ functionCall: { id, name: 'action_execute', args: {} } });
  await withGeminiConversation('stepwise-pictures', [call('first'), call('second'), { text: 'Done.' }],
    async ({ requests, send, say, settleCall, done, errors }) => {
      say({ type: 'input_text', text: 'Place the order.' });
      await done(1);
      settleCall('{"captureId":"before"}', voiceImage);
      send({ type: 'response.create' });
      await done(2);
      expect(requests[1]).toContain(voiceImage);
      settleCall('{"captureId":"after"}', budgetTestImage);
      send({ type: 'response.create' });
      await done(3);
      expect(errors()).toEqual([]);
      expect(requests[2]).toContain(budgetTestImage);
      expect(requests[2]).not.toContain(voiceImage);
      expect(requests[2]).toContain('before');
    });
});

it.each(['unsigned', 'signed', 'formatted'] as const)('preserves Gemini part boundaries after synthesis abort with %s speech first', async (first) => {
  const firstSentence = 'I can check.';
  const signedSentence = `The signed reply ${'includes the run details '.repeat(15)}and its outcome.`;
  const spoken = first === 'formatted' ? [firstSentence, signedSentence] : [firstSentence];
  const heard = spoken.join(' ');
  const unspoken = `The unspoken warning ${'requires careful review '.repeat(15)}before proceeding.`;
  const signedEmptyText = { text: '', thoughtSignature: 'ZW1wdHk=' };
  const heardSignature = { thoughtSignature: 'aGVhcmQ=' };
  const heardParts = first === 'formatted' ? [
    { text: firstSentence },
    { text: ` ${signedSentence}`, ...heardSignature },
  ] : [
    { text: 'I can', ...(first === 'signed' ? heardSignature : {}) },
    { text: ' check.', ...(first === 'unsigned' ? heardSignature : {}) },
  ];
  const streamedParts = first === 'formatted' ? [
    { text: 'I can **check**.' },
    { text: ` ${signedSentence} `, ...heardSignature },
  ] : heardParts;
  const signedUnspokenText = { text: ` ${unspoken} `, thoughtSignature: 'dW5zcG9rZW4=' };
  const functionCall = { id: 'check-run', name: 'getExecutionRun', args: { runId: 'run-1' } };
  const saidMeanwhile = 'Checking the run.';
  const thoughtSignature = 'b3BhcXVlLWNvbnRpbnVhdGlvbg==';
  const usageMetadata = { promptTokenCount: 12, candidatesTokenCount: 5 };
  const leaseId = `native-speech-abort-${first}`;
  const leaseUrl = `${env.VOICE_BRIDGE_SERVER_INTERNAL_URL}/internal/voice/leases/${leaseId}`;
  const requests: unknown[] = [];
  const speechInputs: string[] = [];
  let releaseTool: (() => void) | undefined;
  let synthesisAborted = false;
  let reportedClosed = false;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === `${leaseUrl}/claim`) return Response.json({ ok: true, reservedSeconds: 30 });
    if (url.href === `${leaseUrl}/close`) {
      reportedClosed = true;
      return Response.json({ ok: true });
    }
    if (url.hostname === 'api.openai.com' && url.pathname.endsWith('/audio/speech')) {
      speechInputs.push(JSON.parse(String(init?.body)).input);
      if (speechInputs.length <= spoken.length || speechInputs.at(-1) === saidMeanwhile) return new Response(Buffer.from([1, 0]));
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            synthesisAborted = true;
            controller.error(init.signal?.reason);
          }, { once: true });
        },
      }));
    }
    if (url.hostname !== 'generativelanguage.googleapis.com' || !url.pathname.endsWith(':streamGenerateContent')) {
      throw new Error(`Unexpected upstream request to ${url.origin}${url.pathname}`);
    }
    requests.push(JSON.parse(String(init?.body)));
    const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
    if (requests.length > 1) {
      return new Response(frame({
        candidates: [{ content: { parts: [{ text: 'Ready.' }] }, finishReason: 'STOP' }], usageMetadata,
      }));
    }
    return new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(frame({
          candidates: [{ content: { parts: [signedEmptyText, ...streamedParts, signedUnspokenText] } }],
        })));
        releaseTool = () => {
          controller.enqueue(encoder.encode(frame({
            candidates: [{ content: { parts: [{ functionCall, thoughtSignature }] }, finishReason: 'STOP' }], usageMetadata,
          })));
          controller.close();
        };
      },
    }));
  });

  const bridge = createVoiceRealtimeBridgeFromEnv(fundedGeminiEnv);
  let socket: WebSocket | undefined;
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const token = mint.mintLease(leaseId, new Date(Date.now() + 30_000));
    const connection = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    socket = connection;
    const completions: unknown[] = [];
    connection.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'response.done') completions.push(event.response);
    });
    await once(connection, 'open');
    connection.send(JSON.stringify({ type: 'session.update', session: {
      tools: [{ type: 'function', name: functionCall.name, parameters: { type: 'object' } }],
    } }));
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Check the run.' }],
    } }));
    connection.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(speechInputs).toEqual([...spoken, expect.stringContaining('The unspoken warning')]));
    releaseTool!();
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    expect(synthesisAborted).toBe(true);
    expect(completions[0]).toMatchObject({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_audio', transcript: heard }] },
      { type: 'function_call', call_id: functionCall.id, name: functionCall.name },
    ] });

    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      id: 'said-meanwhile', type: 'force_message', content: [{ type: 'output_text', text: saidMeanwhile }],
    } }));
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    connection.send(JSON.stringify({ type: 'conversation.item.create', item: {
      type: 'function_call_output', call_id: functionCall.id, output: JSON.stringify({ state: 'ready' }),
    } }));
    connection.send(JSON.stringify({ type: 'response.create', response: { output_modalities: ['text'] } }));
    await vi.waitFor(() => expect(completions).toHaveLength(3));
    expect(completions[2]).toMatchObject({ status: 'completed' });
    // The result follows its call and ends the request; what Voice said meanwhile belongs to the turn of the call.
    expect((requests[1] as { contents: unknown[] }).contents.slice(1)).toEqual([
      { role: 'model', parts: [
        { text: saidMeanwhile }, signedEmptyText, ...heardParts, { ...signedUnspokenText, text: '' }, { functionCall, thoughtSignature },
      ] },
      { role: 'user', parts: [{ functionResponse: { id: functionCall.id, name: functionCall.name, response: { output: { state: 'ready' } } } }] },
    ]);

    const closed = once(connection, 'close');
    connection.close();
    await closed;
    await vi.waitFor(() => expect(reportedClosed).toBe(true));
  } finally {
    socket?.terminate();
    bridge.close();
    vi.unstubAllGlobals();
  }
});

it.each([
  'before response creation', 'before a matching tool result', 'after a matching tool result', 'when speech starts',
  'during the native stream', 'when provider usage is missing', 'when context bytes are exhausted',
  'when final output usage is missing', 'when final output usage arrives after a prompt-only snapshot',
] as const)('scopes image retirement %s', async (when) => {
  const duringToolTurn = when === 'before a matching tool result' || when === 'after a matching tool result';
  const speechStarts = when === 'when speech starts';
  const duringStream = when === 'during the native stream';
  const missingUsage = when === 'when provider usage is missing';
  const missingOutput = when === 'when final output usage is missing';
  const lateOutput = when === 'when final output usage arrives after a prompt-only snapshot';
  const functionCall = { id: 'check-run', name: 'getExecutionRun', args: {} };
  const requests: string[] = [];
  const reports: unknown[] = [];
  let upstreamAborted = false;
  const leaseId = `native-image-${when.replaceAll(' ', '-')}`;
  const leaseUrl = `${env.VOICE_BRIDGE_SERVER_INTERNAL_URL}/internal/voice/leases/${leaseId}`;
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === `${leaseUrl}/claim`) return Response.json({ ok: true, reservedSeconds: 30, supportsImageInput: true });
    if (url.href === `${leaseUrl}/close`) {
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/audio/speech')) return new Response(Buffer.from([1, 0]));
    if (url.hostname !== 'generativelanguage.googleapis.com') return nativeFetch(input, init);

    requests.push(String(init?.body));
    if (requests.length === 1 && duringStream) {
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            upstreamAborted = true;
            controller.error(init.signal?.reason);
          }, { once: true });
        },
      }));
    }
    const firstToolRequest = duringToolTurn && requests.length === 1;
    const imageTokens = requests.at(-1)?.includes(voiceImage) ? 4 : 0;
    const promptUsage = {
      promptTokenCount: 12,
      ...(missingUsage ? {} : {
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 12 - imageTokens }, { modality: 'IMAGE', tokenCount: imageTokens }],
      }),
    };
    const frame = {
      candidates: [{
        content: { role: 'model', parts: firstToolRequest ? [{ functionCall }] : [{ text: 'Ready.' }] },
        finishReason: 'STOP',
      }],
      usageMetadata: { ...promptUsage, ...(missingOutput || lateOutput ? {} : { candidatesTokenCount: 5 }) },
    };
    const frames = lateOutput ? [frame, { usageMetadata: { ...promptUsage, candidatesTokenCount: 5, thoughtsTokenCount: 1 } }] : [frame];
    return new Response(frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  });

  const recognition = speechStarts ? createServer() : undefined;
  const recognizers = recognition && new WebSocketServer({ server: recognition });
  let recognitionAudio: unknown;
  if (recognition && recognizers) {
    recognizers.on('connection', socket => socket.once('message', (data, isBinary) => {
      if (isBinary) recognitionAudio = data;
      socket.send(JSON.stringify({ type: 'SpeechStarted' }));
      socket.send(JSON.stringify({
        type: 'Results', is_final: true, speech_final: true,
        channel: { alternatives: [{ transcript: 'Question from the same turn' }] },
      }));
    }));
    recognition.listen(0, '127.0.0.1');
    await once(recognition, 'listening');
  }
  const bridge = createVoiceRealtimeBridgeFromEnv({
    ...fundedGeminiEnv,
    ...(recognition ? { VOICE_BRIDGE_STT_URL: `ws://127.0.0.1:${(recognition.address() as AddressInfo).port}/listen` } : {}),
  });
  let socket: WebSocket | undefined;
  try {
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
    const mint = createHostedRealtimeBridge({ ...env, VOICE_BRIDGE_WS_URL: endpointUrl })!;
    const token = mint.mintLease(leaseId, new Date(Date.now() + 30_000));
    const connection = new WebSocket(endpointUrl, { headers: { authorization: `Bearer ${token}` } });
    socket = connection;
    const completions: Array<{ id: string; status: string; output: Array<{ call_id?: string }> }> = [];
    connection.on('message', data => {
      const event = JSON.parse(String(data));
      if (event.type === 'response.done') completions.push(event.response);
    });
    await once(connection, 'open');

    const send = (type: string, fields: object = {}) => connection.send(JSON.stringify({ type, ...fields }));
    const waitForReport = () => vi.waitFor(() => expect(reports).toHaveLength(1));
    const closeAndReport = async () => {
      const closed = once(connection, 'close');
      connection.close();
      await closed;
      await waitForReport();
    };
    send('session.update', { session: {
      tools: [{ type: 'function', name: functionCall.name, parameters: { type: 'object' } }],
    } });
    if (when === 'when context bytes are exhausted') {
      const closed = once(connection, 'close');
      for (let i = 0; i < 5; i++) send('conversation.item.create', { item: {
        type: 'message', role: 'user',
        content: [{ type: 'input_image', image_url: `data:image/png;base64,${budgetTestImage}` }],
      } });
      send('response.create');
      expect((await closed).map(String)).toEqual(['1008', 'voice_context_limit']);
      expect(requests).toEqual([]);
      await waitForReport();
      return;
    }
    send('conversation.item.create', { item: {
      type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Check the image.' },
        { type: 'input_image', image_url: `data:image/png;base64,${voiceImage}` },
      ],
    } });
    if (missingUsage || missingOutput) {
      const closed = once(connection, 'close');
      send('response.create');
      if (missingOutput) await vi.waitFor(() => expect(reports.length + completions.length).toBeGreaterThan(0));
      if (missingOutput) expect(completions).toEqual([]);
      expect((await closed).map(String)).toEqual(['1008', 'voice_provider_usage_unavailable']);
      expect(requests).toHaveLength(1);
      await vi.waitFor(() => expect(reports).toEqual([expect.objectContaining({
        providerUsage: expect.objectContaining({ inputTokens: 12, llmUsageIncomplete: true }),
      })]));
      return;
    }
    if (lateOutput) {
      send('response.create');
      await vi.waitFor(() => expect(completions).toMatchObject([{ status: 'completed' }]));
      expect(requests).toHaveLength(1);
      await closeAndReport();
      expect(reports).toEqual([expect.objectContaining({ providerUsage: expect.objectContaining({
        inputTokens: 12, imageInputTokens: 4, outputTokens: 6, llmUsageIncomplete: false,
      }) })]);
      return;
    }
    if (speechStarts) {
      const pcm = Buffer.alloc(4_800, 1);
      send('input_audio_buffer.append', { audio: pcm.toString('base64') });
      await vi.waitFor(() => expect(completions).toHaveLength(1));
      expect(completions[0]?.status).toBe('completed');
      expect(recognitionAudio).toEqual(pcm);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain('Question from the same turn');
      expect(requests[0]).toContain(voiceImage);
      expect(requests[0]).not.toContain('audio/wav');
      await closeAndReport();
      return;
    }
    if (duringToolTurn) {
      send('response.create');
      await vi.waitFor(() => expect(completions).toHaveLength(1));
      expect(completions[0]?.output).toMatchObject([{ type: 'function_call', call_id: functionCall.id }]);
      expect(requests[0]).toContain(voiceImage);
      if (when === 'before a matching tool result') send('response.cancel', { response_id: completions[0]!.id });
      send('conversation.item.create', { item: {
        type: 'function_call_output', call_id: functionCall.id, output: '{"state":"ready"}',
        image: { type: 'input_image', image_url: `data:image/png;base64,${voiceImage}` },
      } });
      if (when === 'after a matching tool result') send('response.cancel', { response_id: completions[0]!.id });
    } else if (duringStream) {
      send('response.create');
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]).toContain(voiceImage);
      send('response.cancel');
      await vi.waitFor(() => expect(completions).toMatchObject([{ status: 'cancelled' }]));
      expect(upstreamAborted).toBe(true);
    } else {
      send('response.cancel');
    }

    send('conversation.item.create', { item: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue without the screenshot.' }],
    } });
    send('response.create');
    const calls = duringToolTurn || duringStream ? 2 : 1;
    await vi.waitFor(() => expect(completions).toHaveLength(calls));
    expect(completions.at(-1)?.status).toBe('completed');
    expect(requests).toHaveLength(calls);
    expect(requests.at(-1)).toContain('Continue without the screenshot.');
    if (duringToolTurn) expect(requests.at(-1)).toContain('"state":"ready"');
    expect(requests.at(-1)).not.toContain(voiceImage);
    await closeAndReport();
  } finally {
    socket?.terminate();
    bridge.close();
    if (recognizers) {
      for (const socket of recognizers.clients) socket.terminate();
      recognizers.close();
    }
    recognition?.close();
    vi.unstubAllGlobals();
  }
});
