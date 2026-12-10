import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
      return Response.json({ ok: true, reservedSeconds: 30, attestedDurationSeconds: 0,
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
      events.push(event.error?.code ?? event.type);
    });
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: Buffer.alloc(4800).toString('base64') }));
    await vi.waitFor(() => expect(recognitionPaths).toHaveLength(1));
    const recognitionUrl = new URL(recognitionPaths[0]!, 'http://localhost');
    expect(recognitionUrl.pathname).toBe('/custom/listen');
    expect(recognitionUrl.searchParams.get('sample_rate')).toBe('24000');
    if (scenario === 'speech opt-out') expect(recognitionUrl.searchParams.get('mip_opt_out')).toBe('true');
    socket.send(JSON.stringify({ type: 'session.update', session: { voice: 'alloy', personaId: 'clara' } }));
    socket.send(JSON.stringify({
      type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
    }));
    socket.send(JSON.stringify({ type: 'response.create' }));
    await vi.waitFor(() => expect(events.find(event => event === 'response.done' || event === 'voice_provider_token_limit'))
      .toBe('response.done'));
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
