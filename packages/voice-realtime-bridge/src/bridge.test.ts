import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyHostedVoiceProviderUsage, voiceHeartbeatGraceMs, type HostedVoiceDeadlineCause } from '@happier-dev/protocol/voice/hostedVoice';
import * as bridgeModule from './index.js';
import { defaultVoiceBridgeLimits } from './limits.js';
import { openVoiceSession } from './session.js';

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

it.each(['fenced', 'network loss'] as const)('closes a live socket after heartbeat %s before the server may admit a replacement', async (failure) => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  cleanup.push(() => vi.useRealTimers());
  const bridge = bridgeModule.createVoiceRealtimeBridge({
    verifyLease: () => ({ leaseId: 'stale-lease', exp: (Date.now() + 120_000) / 1000 }),
    claimLease: async () => ({ ok: true, reservedSeconds: 120 }),
    heartbeatLease: async () => failure === 'fenced' ? 'not_found' as const : await new Promise<never>(() => {}),
    closeLease: async () => {},
    stt() { throw new Error('No audio requested'); },
    async *llm() { throw new Error('No reply requested'); },
    async *tts() { throw new Error('No synthesis requested'); },
  });
  cleanup.push(() => bridge.close());
  const url = await listen(bridge.server);
  const socket = new WebSocket(url.replace('http', 'ws') + '/v1/realtime', { headers: { authorization: 'Bearer test-lease' } });
  cleanup.push(() => socket.terminate());
  await once(socket, 'message');
  const deadline = failure === 'fenced' ? bridgeModule.voiceHeartbeatIntervalMs : voiceHeartbeatGraceMs;
  const closed = once(socket, 'close');
  for (let waited = 0; waited < deadline; waited += 15_000) await pass(15_000); // The App answers in between.
  expect(await closed).toEqual([4001, Buffer.from('voice_lease_expired')]);
});

it('keeps a live socket through a 44-second Home restart that starts just before a report, and closes it at the grace of a longer one', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  cleanup.push(() => vi.useRealTimers());
  let homeAnswers = true;
  const confirmed: number[] = [];
  const bridge = bridgeModule.createVoiceRealtimeBridge({
    verifyLease: () => ({ leaseId: 'restart-lease', exp: (Date.now() + 600_000) / 1000 }),
    claimLease: async () => ({ ok: true, reservedSeconds: 600 }),
    heartbeatLease: async ({ durationSeconds }) => {
      if (!homeAnswers) throw new Error('connect ECONNREFUSED');
      confirmed.push(durationSeconds);
    },
    closeLease: async () => {},
    stt() { throw new Error('No audio requested'); },
    async *llm() { throw new Error('No reply requested'); },
    async *tts() { throw new Error('No synthesis requested'); },
  });
  cleanup.push(() => bridge.close());
  const url = await listen(bridge.server);
  const socket = new WebSocket(url.replace('http', 'ws') + '/v1/realtime', { headers: { authorization: 'Bearer test-lease' } });
  cleanup.push(() => socket.terminate());
  await once(socket, 'message');
  const closed = once(socket, 'close');

  await vi.advanceTimersByTimeAsync(29_999);
  homeAnswers = false;
  for (const ms of [14_000, 15_000, 15_000]) await pass(ms); // The App answers in between.
  homeAnswers = true;
  await vi.advanceTimersByTimeAsync(1_001);
  // The first report after the restart carries the seconds the Home missed.
  expect(confirmed).toEqual([15, 75]);

  homeAnswers = false;
  for (let waited = 0; waited < voiceHeartbeatGraceMs - 15_000; waited += 15_000) await pass(15_000);
  await pass(14_999);
  expect(socket.readyState).toBe(WebSocket.OPEN);
  await vi.advanceTimersByTimeAsync(1);
  expect(await closed).toEqual([4001, Buffer.from('voice_lease_expired')]);
});

// Keeps one lease by the rules of the Home's claim, heartbeat and close routes, the 30 seconds to come back included.
async function lostNetworkFixture(limits?: Partial<bridgeModule.VoiceBridgeLimits>) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  cleanup.push(() => vi.useRealTimers());
  const exp = (Date.now() + 600_000) / 1000;
  const home = { socket: null as string | null, endedAt: null as number | null, seconds: 0, claims: 0, claimAttempts: 0, closes: [] as number[],
    answersCloses: Promise.resolve() };
  // Another bridge process of the same Home.
  const another = async () => {
    const bridge = bridgeModule.createVoiceRealtimeBridge({
      limits,
      verifyLease: token => token === 'lease-token' ? { leaseId: 'lease', exp }
        : token === 'other-token' ? { leaseId: 'other-lease', exp }
        : token === 'expired-token' ? { leaseId: 'lease', exp: Date.now() / 1000 - 1 } : null,
      async claimLease({ sessionId }) {
        home.claimAttempts++;
        if (home.socket !== null && home.endedAt === null) return { ok: false, reason: 'already_claimed' };
        if (home.endedAt !== null && home.endedAt + 30_000 <= Date.now()) return { ok: false, reason: 'not_found' };
        Object.assign(home, { socket: sessionId, endedAt: null, claims: home.claims + 1 });
        return { ok: true, reservedSeconds: 600, attestedDurationSeconds: home.seconds };
      },
      async heartbeatLease({ sessionId, durationSeconds }) {
        if (sessionId !== home.socket || home.endedAt !== null) return 'not_found';
        home.seconds = Math.max(home.seconds, durationSeconds);
      },
      async closeLease({ sessionId, endedAtMs, durationSeconds }) {
        await home.answersCloses;
        await realTurns(); // The Home answers later; a claim sent before that is refused.
        if (sessionId !== home.socket || home.endedAt !== null) return;
        home.endedAt = endedAtMs;
        home.seconds = Math.max(home.seconds, durationSeconds);
        home.closes.push(durationSeconds);
      },
      stt() { throw new Error('No audio requested'); },
      async *llm() { throw new Error('No reply requested'); },
      async *tts() { throw new Error('No synthesis requested'); },
    });
    cleanup.push(() => bridge.close());
    return (await listen(bridge.server)).replace('http', 'ws') + '/v1/realtime';
  };
  const url = await another();
  const dial = (token = 'lease-token', at = url) => {
    const socket = new WebSocket(at, { headers: { authorization: 'Bearer ' + token } });
    cleanup.push(() => socket.terminate());
    socket.on('error', () => {});
    return socket;
  };
  return { home, dial, another, async open(at = url) { const socket = dial('lease-token', at); await once(socket, 'message'); return socket; } };
}
const realTurns = async () => { for (let turn = 0; turn < 40; turn++) await new Promise(resolve => setImmediate(resolve)); };
const pass = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await realTurns(); };

it('lets the App back into its call at capacity when its network was lost without a close', async () => {
  const { home, dial, open } = await lostNetworkFixture({ maxConcurrentSessions: 1 });
  const lost = await open();
  await pass(4_000);
  lost.send('{"type":"input_audio_buffer.clear"}');
  await realTurns();
  lost.pause(); // Reads and answers nothing from here on, and says no goodbye.
  await pass(3_000);

  await expect(once(dial('other-token'), 'open')).rejects.toThrow('503');
  await open();
  expect(home.closes).toEqual([7]);
  await pass(5_000);
  const current = await open();
  expect(home).toMatchObject({ claims: 3, endedAt: null, seconds: 12 });

  let settlePrevious!: () => void;
  home.answersCloses = new Promise<void>(resolve => { settlePrevious = resolve; });
  const closed = once(current, 'close');
  const both = [dial(), dial()].map(socket => once(socket, 'message').then(() => 'in', () => 'refused'));
  try {
    expect(await closed).toEqual([4001, Buffer.from('voice_lease_expired')]);
    await expect(once(dial('other-token'), 'open')).rejects.toThrow('503');
    expect(home.claimAttempts).toBe(3);
  } finally {
    settlePrevious();
  }
  expect((await Promise.all(both)).sort()).toEqual(['in', 'refused']);
  expect(home).toMatchObject({ claims: 4, claimAttempts: 4, endedAt: null, closes: [7, 12, 12] });
});

it('tells a replaced App that is still there with the final close, so that it does not come back in turn', async () => {
  const { home, open } = await lostNetworkFixture();
  const first = await open();
  const closed = once(first, 'close');
  await open();
  expect(await closed).toEqual([4001, Buffer.from('voice_lease_expired')]);
  expect(home).toMatchObject({ claims: 2, endedAt: null });
});

it.each(['wrong-token', 'expired-token'])('leaves the call alone when a connection comes with a %s', async token => {
  const { home, dial, open } = await lostNetworkFixture();
  const first = await open();
  expect(String((await once(dial(token), 'error'))[0])).toContain('401');
  await realTurns();
  expect(first.readyState).toBe(WebSocket.OPEN);
  expect(home).toMatchObject({ claims: 1, endedAt: null, closes: [] });
});

it('ends a call nobody answers at the second report, and leaves the App its time to come back', async () => {
  const { home, open } = await lostNetworkFixture();
  const lost = await open();
  lost.pause();
  await pass(15_000);
  expect(home.endedAt).toBeNull();
  await pass(15_000);
  // The Home counts the time to come back from this end.
  expect(home).toMatchObject({ endedAt: Date.now(), closes: [30], seconds: 30 });
  await pass(29_000);
  await open();
  expect(home).toMatchObject({ claims: 2, endedAt: null, seconds: 30 });
});

it('never counts more than 30 seconds without a sign of life', async () => {
  const worst = await lostNetworkFixture();
  const lost = await worst.open();
  await pass(15_001);
  lost.send('{"type":"input_audio_buffer.clear"}');
  await realTurns();
  lost.pause(); // Last heard just after a report: the longest silence there can be.
  await pass(29_999);
  expect(worst.home.closes).toEqual([45]);

  const late = await lostNetworkFixture();
  (await late.open()).pause();
  await pass(15_000);
  vi.setSystemTime(Date.now() + 20_000); // The bridge itself stood still.
  await pass(15_000);
  expect(late.home.closes).toEqual([30]);

  // The first report itself comes late: it may not count more than the close does.
  const lateReport = await lostNetworkFixture();
  (await lateReport.open()).pause();
  vi.setSystemTime(Date.now() + 25_000);
  await pass(15_000);
  expect(lateReport.home).toMatchObject({ endedAt: null, seconds: 30 });
  await pass(15_000);
  expect(lateReport.home).toMatchObject({ closes: [30], seconds: 30 });
});

it.each(['before', 'after'] as const)('counts no second twice when the old bridge settles late, %s another one has the call', async settles => {
  const { home, dial, another, open } = await lostNetworkFixture();
  const second = await another();
  let answer = () => {};
  home.answersCloses = new Promise<void>(resolve => { answer = resolve; });
  const startedAt = Date.now();
  (await open()).pause();
  await pass(30_000); // The old bridge drops the socket, and its settlement is under way.
  expect(String((await once(dial('lease-token', second), 'error'))[0])).toContain('409');
  if (settles === 'before') answer();
  else {
    await pass(60_000);
    home.endedAt = Date.now(); // The Home itself ends a call it heard nothing of for 75 seconds.
  }
  await realTurns();
  const back = await open(second);
  answer();
  await realTurns();
  await pass(10_000);
  back.close();
  await once(back, 'close');
  await realTurns();
  const passed = (Date.now() - startedAt) / 1_000;
  // Reported by the old bridge: 15 seconds, and 30 with its settlement. The new one adds its own ten.
  expect(home.seconds).toBe(settles === 'after' ? 25 : 40);
  expect(home.seconds).toBeLessThanOrEqual(passed);
  expect(home.claims).toBe(2);
});

it.each([14, 29])('counts a call that only listens and comes back every %i seconds by the clock', async seconds => {
  const { home, open } = await lostNetworkFixture();
  for (let turn = 0; turn < 4; turn++) {
    (await open()).pause(); // A changed App: it takes the sound and answers nothing.
    await pass(seconds * 1_000);
  }
  await open();
  expect(home).toMatchObject({ claims: 5, seconds: 4 * seconds });
});

it('keeps the call of a person who says nothing, as long as the App answers', async () => {
  const { home, open } = await lostNetworkFixture();
  const quiet = await open();
  let pings = 0;
  quiet.on('ping', () => { pings++; });
  for (let tick = 0; tick < 3; tick++) await pass(15_000);
  expect(quiet.readyState).toBe(WebSocket.OPEN);
  expect(pings).toBe(3);
  expect(home).toMatchObject({ claims: 1, endedAt: null, seconds: 45 });
});

async function fixture(expiresInMs = 10_000, alternateSpeech = false, limits: Partial<bridgeModule.VoiceBridgeLimits> = {}, silence = false,
  budget?: bridgeModule.VoiceProviderBudget, initialUsage?: bridgeModule.VoiceProviderUsage, omitUsage = false,
  options: { measurePrompt?: boolean; allowReconnect?: boolean; llmFailureStatus?: number; ttsFailure?: {
    transport: 'http' | 'cartesia_message' | 'cartesia_upgrade'; status: number; code?: string;
  }; interruptCartesia?: boolean; deadlineCause?: HostedVoiceDeadlineCause;
    textStart?: string; textTail?: string; speechPcm?: (text: string) => Buffer; textFinishReason?: 'length'; cutoffToolArguments?: string; holdToolSpeech?: boolean;
    partialUsageEnd?: 'provider error' | 'provider EOF' | 'client disconnect';
    streamTurns?: boolean; stallSttUpgrade?: boolean; emptyReplies?: number; emptyReplyEnd?: Record<string, string>;
    sttTranscripts?: readonly string[]; mediaModel?: bridgeModule.Llm; toolAnswer?: 'complete' | 'interrupted' | 'empty' } = {}) {
  const requests: Array<{ messages: unknown[]; tools?: unknown[]; max_tokens?: number }> = [];
  const synthesis: string[] = [];
  const closed = { llm: false, tts: false };
  const cartesia = { upgrades: 0, sockets: new Set<WebSocket>(), contexts: [] as string[], cancelled: [] as string[] };
  let mode: 'text' | 'tools' | 'interrupt' = 'text';
  let releaseText: (() => void) | undefined;
  const upstream = createServer(async (req, res) => {
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    const body = JSON.parse(Buffer.concat(buffers).toString());
    if (req.url === '/speech') {
      synthesis.push(body.input);
      if (options.ttsFailure?.transport === 'http' && body.input !== 'control' && synthesis.length === 1) {
        res.writeHead(options.ttsFailure.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { param: options.ttsFailure.code, message: providerText } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'audio/pcm' });
      if (options.toolAnswer === 'empty' && body.input !== 'control') {
        res.end();
        return;
      }
      const optionalSpeechPending = options.holdToolSpeech && body.input !== 'control' && synthesis.length === 1;
      res.write(options.speechPcm?.(body.input) ?? Buffer.alloc(optionalSpeechPending ? 480 : 4800));
      if ((mode === 'interrupt' && body.input.startsWith('Second')) ||
          (options.toolAnswer === 'interrupted' && body.input === 'Next sentence.') ||
          optionalSpeechPending) {
        res.on('close', () => { closed.tts = true; });
      } else res.end();
      return;
    }
    requests.push(body);
    if (options.llmFailureStatus) {
      res.writeHead(options.llmFailureStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: providerText } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = (value: object) => res.write('data: ' + JSON.stringify({ choices: [{ delta: value }] }) + '\n\n');
    const end = () => {
      const promptTokens = options.measurePrompt ? Math.ceil(Buffer.byteLength(JSON.stringify(body.messages)) / 4) : 10;
      if (!omitUsage) res.write('data: ' + JSON.stringify({ usage: { prompt_tokens: promptTokens, completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 2 } }, choices: [] }) + '\n\n');
      res.end('data: [DONE]\n\n');
    };
    if (requests.length <= (options.emptyReplies ?? 0)) {
      if (options.emptyReplyEnd) res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, ...options.emptyReplyEnd }] }) + '\n\n');
      end();
    } else if (options.partialUsageEnd) {
      res.write('data: ' + JSON.stringify({ usage: {
        prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 1 },
      }, choices: [] }) + '\n\n');
      delta({ content: 'First sentence. Next' });
      releaseText = () => {
        res.end(options.partialUsageEnd === 'provider error'
          ? 'data: {"error":{"message":"stream failed"}}\n\n' : undefined);
      };
    } else if (mode === 'tools' && requests.length === 1) {
      const finishTools = () => {
        delta({ tool_calls: [
          { index: 0, id: 'a', function: { name: 'lookup', arguments: '{"id":' } },
          { index: 1, id: 'b', function: { name: 'summarize', arguments: '{}' } },
        ] });
        delta({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] });
        end();
      };
      if (options.holdToolSpeech) {
        delta({ content: 'I can check. Starting now' });
        releaseText = finishTools;
      } else finishTools();
    } else if (options.toolAnswer && requests.length === 2) {
      delta({ content: "I've started a new Codex session." });
      releaseText = () => {
        if (options.toolAnswer === 'interrupted') delta({ content: ' Next sentence.' });
        end();
      };
    } else if (mode === 'interrupt' && requests.length === 1) {
      delta({ content: 'First sentence. Second sentence includes ' + 'several words '.repeat(24) + 'and an ending. Unheard tail' });
      res.on('close', () => { closed.llm = true; });
    } else {
      delta({ content: options.textStart ?? (alternateSpeech ? 'First clause, N' : 'First sentence. N') });
      releaseText = () => {
        delta({ content: options.textTail ?? 'ext sentence.' });
        if (options.cutoffToolArguments !== undefined) {
          delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'lookup', arguments: options.cutoffToolArguments } }] });
        }
        if (options.textFinishReason) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: options.textFinishReason }] }) + '\n\n');
        }
        end();
      };
    }
  });
  const stt = new WebSocketServer({ noServer: true });
  let audioFrames = 0;
  let finalizedTurns = 0;
  upstream.on('upgrade', (request, socket, head) => {
    if (request.url === '/cartesia' && options.ttsFailure?.transport === 'cartesia_upgrade') {
      socket.end(`HTTP/1.1 ${options.ttsFailure.status} Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    if (options.stallSttUpgrade) {
      cleanup.push(() => socket.destroy());
      return;
    }
    stt.handleUpgrade(request, socket, head, client => stt.emit('connection', client, request));
  });
  const sttUrls: string[] = [];
  stt.on('connection', (socket, request) => {
    if (request.url && request.url !== '/cartesia') sttUrls.push(request.url);
    if (request.url === '/cartesia') {
      cartesia.upgrades++;
      cartesia.sockets.add(socket);
      socket.once('close', () => cartesia.sockets.delete(socket));
    }
    socket.on('message', (message, binary) => {
      if (request.url === '/cartesia') {
        const requestBody = JSON.parse(message.toString());
        const context_id = requestBody.context_id;
        if (requestBody.cancel === true) {
          cartesia.cancelled.push(context_id);
          return;
        }
        if (request.headers['x-api-key'] !== 'fake' || requestBody.voice?.mode !== 'id' || requestBody.voice?.id !== 'fake-voice' ||
            requestBody.output_format?.sample_rate !== 24000 || requestBody.output_format?.encoding !== 'pcm_s16le') {
          socket.send(JSON.stringify({ type: 'error' }));
          return;
        }
        synthesis.push(requestBody.transcript);
        cartesia.contexts.push(context_id);
        if (options.ttsFailure?.transport === 'cartesia_message' && synthesis.length === 1) {
          socket.once('close', () => { closed.tts = true; });
          socket.send(JSON.stringify({ type: 'error', context_id, done: true, status_code: options.ttsFailure.status,
            error_code: options.ttsFailure.code, message: 'Provider detail' }));
          return;
        }
        if (options.interruptCartesia && cartesia.contexts.length > 1) {
          const staleContextId = cartesia.contexts[0];
          socket.send(JSON.stringify({ type: 'chunk', context_id: staleContextId, data: Buffer.alloc(4800, 99).toString('base64') }));
          socket.send(JSON.stringify({ type: 'done', context_id: staleContextId }));
          socket.send(JSON.stringify({ type: 'error', context_id: staleContextId, status_code: 404 }));
        }
        socket.send(JSON.stringify({ type: 'chunk', context_id, data: (options.speechPcm?.(requestBody.transcript) ?? Buffer.alloc(4800)).toString('base64') }));
        if (options.interruptCartesia && cartesia.contexts.length === 1) return;
        socket.send(JSON.stringify({ type: 'done', context_id }));
        return;
      }
      if (binary) audioFrames++;
      if (binary && options.streamTurns) {
        const marker = (message as Buffer)[0];
        if (marker === 0) return; // A healthy provider can consume silence without emitting a result.
        if (marker !== 5) socket.send(JSON.stringify({ type: 'SpeechStarted' }));
        if (marker === 4 || marker === 5) {
          socket.send(JSON.stringify({
            type: 'Results', is_final: true, speech_final: false, channel: { alternatives: [{ transcript: 'approve order' }] },
          }));
          socket.send(JSON.stringify({ type: 'UtteranceEnd' }));
        } else if (marker !== 2) {
          socket.send(JSON.stringify({
            type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: marker === 1 ? 'check vitest' : '' }] },
          }));
          if (marker === 1) socket.send(JSON.stringify({ type: 'UtteranceEnd' }));
        }
      } else if (binary && !silence) {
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
          socket.send(JSON.stringify({ type: 'Turn', end_of_turn: true, transcript: silence ? '' : 'check vitest' }));
          return;
        }
        socket.send(JSON.stringify({
          type: 'Results', is_final: true, from_finalize: true, channel: { alternatives: [{
            transcript: options.sttTranscripts?.[finalizedTurns++] ?? 'check vitest',
          }] },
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
      ? { leaseId: token, exp, purpose: token === 'dictation-token' ? 'dictation' as const : 'conversation' as const,
        ...(options.deadlineCause === undefined ? {} : { deadlineCause: options.deadlineCause }) } : null,
    async claimLease({ leaseId }) {
      if (claimed.has(leaseId)) return { ok: false, reason: 'already_claimed' };
      claimed.add(leaseId);
      const previous = closedLeases.findLast(lease => lease.leaseId === leaseId);
      const providerUsage = previous?.providerUsage ?? initialUsage
        ?? { ...emptyHostedVoiceProviderUsage, modelRequestCount: 0 };
      return {
        ok: true, reservedSeconds: Math.ceil(expiresInMs / 1000),
        ...(options.mediaModel ? { supportsImageInput: true } : {}),
        ...(previous ? { attestedDurationSeconds: previous.durationSeconds } : {}),
        ...(providerUsage ? { providerUsage } : {}),
      };
    },
    async heartbeatLease() {},
    async closeLease(lease) {
      closedLeases.push(lease);
      if (options.allowReconnect) claimed.delete(lease.leaseId);
    },
    limits,
    providerBudget: budget,
    stt: (alternateSpeech ? bridgeModule.createAssemblyAiStt : bridgeModule.createDeepgramStt)({
      apiKey: 'fake', url: url.replace('http', 'ws'),
    }),
    ...(options.mediaModel ? { nativeGemini: { pricedMedia: true } } : {}),
    llm: options.mediaModel ?? bridgeModule.createOpenAiCompatibleLlm({ url: url + '/chat', model: 'fake' }),
    ttsForPersona: () => alternateSpeech
      ? bridgeModule.createCartesiaTts({ url: url.replace('http', 'ws') + '/cartesia', apiKey: 'fake', voiceId: 'fake-voice' })
      : { synthesize: bridgeModule.createOpenAiTts({ url: url + '/speech', apiKey: 'fake', voice: 'alloy' }) },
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
  return { connect, endpoint, exp, requests, synthesis, cartesia, closed, closedLeases,
    audioFrames: () => audioFrames, sttUrls, mode: (value: typeof mode) => { mode = value; }, release: () => releaseText?.() };
}

const append = { type: 'input_audio_buffer.append', audio: Buffer.alloc(4800).toString('base64') };
const commit = { type: 'input_audio_buffer.commit' };
const create = { type: 'response.create' };
const providerText = 'fixture-provider-quote';
const user = { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run checks' }] } };

it.each([401, 402, 403])('ends the call when the model provider refuses the request (%i)', async llmFailureStatus => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const f = await fixture(120_000, false, {}, false, undefined, undefined, false, { llmFailureStatus });
  const client = f.connect();
  await client.event('session.created');
  const closed = once(client.ws, 'close');
  client.send(user);
  client.send(create);

  expect(await Promise.race([client.event('error'), client.event('response.done')])).toMatchObject({
    type: 'error', error: { code: 'voice_llm_provider_unavailable' },
  });
  expect(await closed).toEqual([1008, Buffer.from('voice_llm_provider_unavailable')]);
  expect(f.closedLeases).toHaveLength(1);
  // The refused reply is counted once, like a reply whose connection was cut.
  expect(f.closedLeases[0]?.providerUsage.interruptedOutputTokens).toBe(f.requests[0]?.max_tokens);
  expect(f.requests).toHaveLength(1);
  expect(f.synthesis).toEqual([]);
  expect(warn.mock.calls).toEqual([['[voice-bridge] call ended:', 'voice_llm_provider_unavailable', { status: llmFailureStatus }]]);
});

it.each([
  { transport: 'cartesia_message', status: 404, expected: 'voice_tts_provider_configuration_invalid' },
  { transport: 'cartesia_message', status: 400, code: 'voice_model_mismatch', expected: 'voice_tts_provider_configuration_invalid' },
  { transport: 'cartesia_upgrade', status: 401, expected: 'voice_tts_provider_unauthorized' },
  { transport: 'http', status: 402, expected: 'voice_tts_provider_payment_required' },
  { transport: 'http', status: 400, code: 'voice', expected: 'voice_tts_provider_configuration_invalid' },
] as const)('settles a permanent TTS $transport refusal ($status) before the model or client finishes', async ({ expected, ...ttsFailure }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const f = await fixture(120_000, ttsFailure.transport !== 'http', {}, false, { maxTokens: 10_000 }, undefined, false, { ttsFailure });
  const client = f.connect();
  await client.event('session.created');
  const closed = once(client.ws, 'close');
  // The provider sends its first clause but withholds model usage. Hold the client's close handshake too.
  client.ws.pause();
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.closedLeases).toHaveLength(1));
  expect(f.closedLeases[0]).toMatchObject({
    leaseId: 'lease-token',
    providerUsage: { llmUsageIncomplete: false, interruptedInputTokens: expect.any(Number) },
  });
  expect(f.closedLeases[0]!.durationSeconds).toBeLessThan(120);
  client.ws.resume();
  expect(await closed).toEqual([1008, Buffer.from(expected)]);
  expect(await client.event('error')).toMatchObject({ error: { code: expected } });
  expect(client.events.some(event => event.type === 'response.output_audio.delta')).toBe(false);
  if (ttsFailure.transport === 'cartesia_message') {
    await vi.waitFor(() => expect(f.cartesia.sockets.size).toBe(0));
  }
  // The Home's operator reads why the call ended: the code once, nothing the provider or the person said.
  expect(warn.mock.calls).toEqual([['[voice-bridge] call ended:', expected, { status: ttsFailure.status }]]);
});

it('logs a failed reply without quoting an unreadable model frame', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: private words\n\n');
  });
  const chatUrl = await listen(upstream);
  const bridge = bridgeModule.createVoiceRealtimeBridge({
    verifyLease: () => ({ leaseId: 'test-lease', exp: Date.now() / 1000 + 60, purpose: 'conversation' }),
    async claimLease() { return { ok: true, reservedSeconds: 60 }; },
    async heartbeatLease() {},
    async closeLease() {},
    stt: () => ({ append() {}, commit() {}, close() {} }),
    llm: bridgeModule.createOpenAiCompatibleLlm({ url: chatUrl, model: 'fake' }),
    async *tts() { throw new Error('No synthesis requested'); },
  });
  cleanup.push(() => bridge.close());
  const url = await listen(bridge.server);
  const socket = new WebSocket(url.replace('http', 'ws') + '/v1/realtime', { headers: { authorization: 'Bearer test-lease' } });
  cleanup.push(() => socket.terminate());
  const events: Wire[] = [];
  socket.on('message', data => events.push(JSON.parse(data.toString())));
  await vi.waitFor(() => expect(events.some(event => event.type === 'session.created')).toBe(true));
  socket.send(JSON.stringify(user));
  socket.send(JSON.stringify(create));
  await vi.waitFor(() => expect(events.find(event => event.type === 'response.done')).toMatchObject({ response: { status: 'failed' } }));
  expect(warn.mock.calls).toEqual([['[voice-bridge] reply failed:', 'voice_upstream_failed']]);
});

it.each([
  { refusal: 'a refused connection', diagnostic: { status: 402 } },
  { refusal: 'a closed connection', diagnostic: { closeStatus: 1011 } },
])('logs why speech recognition gave up after $refusal and keeps the call open', async ({ diagnostic }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const recognizer = new WebSocketServer({ noServer: true });
  const upstream = createServer();
  upstream.on('upgrade', (request, socket, head) => {
    if ('status' in diagnostic) {
      socket.end(`HTTP/1.1 402 ${providerText}\r\nConnection: close\r\nContent-Length: ${providerText.length}\r\n\r\n${providerText}`);
      return;
    }
    recognizer.handleUpgrade(request, socket, head, client => client.once('message', () => client.close(1011, providerText)));
  });
  const sttUrl = await listen(upstream);
  const bridge = bridgeModule.createVoiceRealtimeBridge({
    verifyLease: () => ({ leaseId: 'test-lease', exp: Date.now() / 1000 + 60, purpose: 'conversation' }),
    async claimLease() { return { ok: true, reservedSeconds: 60 }; },
    async heartbeatLease() {},
    async closeLease() {},
    stt: bridgeModule.createDeepgramStt({ apiKey: 'fake', url: sttUrl.replace('http', 'ws') }),
    async *llm() { throw new Error('No reply requested'); },
    async *tts() { throw new Error('No synthesis requested'); },
  });
  cleanup.push(() => bridge.close());
  const url = await listen(bridge.server);
  const socket = new WebSocket(url.replace('http', 'ws') + '/v1/realtime', { headers: { authorization: 'Bearer test-lease' } });
  cleanup.push(() => socket.terminate());
  const events: Wire[] = [];
  socket.on('message', data => events.push(JSON.parse(data.toString())));
  await vi.waitFor(() => expect(events.some(event => event.type === 'session.created')).toBe(true));
  socket.send(JSON.stringify(append));
  await vi.waitFor(() => expect(events.find(event => event.type === 'conversation.item.input_audio_transcription.failed'))
    .toMatchObject({ error: { code: 'voice_stt_failed' } }));
  expect(warn.mock.calls).toEqual([['[voice-bridge] speech recognition failed:', 'voice_stt_failed', diagnostic]]);
  expect(socket.readyState).toBe(WebSocket.OPEN);
});

it.each(['http', 'cartesia_message'] as const)('logs only the status of a transient %s synthesis refusal and reports model usage', async transport => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const f = await fixture(10_000, transport === 'cartesia_message', {}, false, { maxTokens: 10_000 }, undefined, false, {
    ttsFailure: { transport, status: 429, code: providerText },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.synthesis).toHaveLength(1));
  f.release();
  expect(await client.event('response.done')).toMatchObject({ response: { status: 'failed' } });
  expect(f.synthesis).toHaveLength(1);
  expect(f.closedLeases).toHaveLength(0);
  expect(warn.mock.calls).toEqual([['[voice-bridge] reply failed:', 'voice_upstream_failed', { status: 429 }]]);

  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  await client.event('response.done', event => event.response.status === 'completed');
  client.ws.close();
  expect(await client.closed).toBe(1005);
  expect(f.closedLeases[0]?.providerUsage).toMatchObject({ llmUsageIncomplete: false, inputTokens: 20, outputTokens: 10 });
});

it.each([false, true])('finalizes dictation without starting a conversation, including silence (%s)', async (silence) => {
  const f = await fixture(10_000, true, {}, silence);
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
  expect(f.cartesia.upgrades).toBe(0);
  expect(socket.events.some(event => event.type === 'response.created')).toBe(false);
  socket.ws.close();
  await socket.closed;
  await vi.waitFor(() => expect(f.closedLeases).toHaveLength(1));
});

it('keeps a dictation that is longer than the audio buffer while its sound is passed on', async () => {
  const f = await fixture(10_000, false, { maxBufferedAudioBytes: 9600 });
  const socket = f.connect('dictation-token');
  await socket.event('session.created');
  for (let frame = 1; frame <= 6; frame++) {
    socket.send({ ...append, audio: Buffer.alloc(4800, 1).toString('base64') });
    await vi.waitFor(() => expect(f.audioFrames() === frame || socket.events.some(event => event.type === 'error')).toBe(true));
  }
  expect(socket.events.find(event => event.type === 'error')).toBeUndefined();
  socket.send(commit);
  await socket.event('conversation.item.input_audio_transcription.completed');
});

it.each([false, true])('reuses Cartesia across clauses and turns, reconnecting only after a provider drop (%s)', async (drop) => {
  const f = await fixture(10_000, true);
  const client = f.connect();
  await client.event('session.created');
  expect(f.cartesia.upgrades).toBe(0);
  for (const turn of [1, 2]) {
    const after = client.events.length;
    client.send(user);
    client.send(create);
    await client.event('response.output_audio.delta', event => client.events.indexOf(event) >= after);
    f.release();
    await client.event('response.done', event => client.events.indexOf(event) >= after && event.response.status === 'completed');
    expect(f.synthesis).toHaveLength(turn * 2);
    expect(f.cartesia.upgrades).toBe(drop ? turn : 1);
    expect(f.cartesia.sockets.size).toBe(1);
    if (drop && turn === 1) {
      const upstream = [...f.cartesia.sockets][0]!;
      const closed = once(upstream, 'close');
      upstream.terminate();
      await closed;
    }
  }
  expect(new Set(f.cartesia.contexts).size).toBe(4);
  const upstreamClosed = once([...f.cartesia.sockets][0]!, 'close');
  client.ws.close();
  await upstreamClosed;
  expect(f.cartesia.sockets.size).toBe(0);
});

it('cancels the Cartesia context on barge-in and discards late audio, done, and error frames', async () => {
  const f = await fixture(10_000, true, {}, false, undefined, undefined, false, { interruptCartesia: true });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  const first = await client.event('response.output_audio.delta');
  client.send({ type: 'response.cancel', response_id: first.response_id });
  await client.event('response.done', event => event.response.status === 'cancelled');
  const after = client.events.length;
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta', event => client.events.indexOf(event) >= after);
  f.release();
  const completed = await client.event('response.done', event => event.response.status === 'completed');
  expect(client.events.slice(after).filter(event => event.type === 'response.output_audio.delta').map(event => ({
    responseId: event.response_id, audio: Buffer.from(event.delta, 'base64'),
  }))).toEqual(Array.from({ length: 2 }, () => ({ responseId: completed.response.id, audio: Buffer.alloc(4800) })));
  expect(client.events.filter(event => event.type === 'error')).toEqual([]);
  expect(f.cartesia.cancelled).toEqual([f.cartesia.contexts[0]]);
  expect(f.cartesia.upgrades).toBe(1);
  expect(client.ws.readyState).toBe(WebSocket.OPEN);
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

it('preserves the Home claim refusal when it denies reclaim after disconnect', async () => {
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

it('answers only fresh Hold speech after replaying a completed exchange on a replacement socket', async () => {
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { allowReconnect: true });
  const first = f.connect('lease-token', true);
  const { session: originalSession } = await first.event('session.created');
  first.send(user);
  first.send(create);
  await first.event('response.output_audio.delta');
  f.release();
  const answer = await first.event('response.output_audio_transcript.done');
  expect((await first.event('response.done')).response.status).toBe('completed');
  first.ws.terminate();
  expect(await first.closed).toBe(1006);
  await vi.waitFor(() => expect(f.closedLeases).toHaveLength(1));

  const resumed = f.connect('lease-token', true);
  const { session: replacementSession } = await resumed.event('session.created');
  expect(replacementSession.id).not.toBe(originalSession.id);
  resumed.send({ type: 'session.update', session: { turn_detection: null } });
  resumed.send(user);
  resumed.send({ type: 'conversation.item.create', item: {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer.transcript }],
  } });
  resumed.send({ type: 'input_audio_buffer.clear' });
  resumed.send(commit);
  resumed.send(create);
  // A later control acknowledges that the bridge has already processed the empty Hold.
  resumed.send({ type: 'output_audio_buffer.clear' });
  await resumed.event('output_audio_buffer.cleared');
  // The empty Hold settles without an answer, so the App stops waiting for one.
  expect(resumed.events.filter(event => event.type === 'response.done').map(event => event.response))
    .toEqual([expect.objectContaining({ status: 'cancelled', output: [] })]);
  expect(f.requests).toHaveLength(1);

  resumed.send({ type: 'input_audio_buffer.clear' });
  resumed.send(append);
  resumed.send(commit);
  resumed.send(create);
  await resumed.event('response.output_audio.delta');
  f.release();
  await resumed.event('response.done', event => event.response.status === 'completed');
  expect(f.requests.map(request => request.messages)).toEqual([
    [{ role: 'user', content: user.item.content[0]!.text }],
    [
      { role: 'user', content: user.item.content[0]!.text },
      { role: 'assistant', content: answer.transcript },
      { role: 'user', content: 'check vitest' },
    ],
  ]);
  expect(resumed.events.filter(event => event.type === 'response.created')).toHaveLength(2);
});

it('reserves an interrupted reply on WebSocket loss and counts it on same-token reconnect', async () => {
  const maxLlmOutputTokens = 128;
  const maxTokens = 220;
  const f = await fixture(10_000, false, { maxLlmOutputTokens }, false, { maxTokens }, undefined, false,
    { allowReconnect: true });
  f.mode('interrupt');
  const first = f.connect('lease-token', true);
  const { session: initialSession } = await first.event('session.created');
  first.send(user);
  first.send(create);
  await first.event('response.output_audio.delta');
  expect(f.requests[0]?.max_tokens).toBe(maxLlmOutputTokens);

  first.ws.terminate();
  expect(await first.closed).toBe(1006);
  await vi.waitFor(() => {
    expect(f.closed.llm).toBe(true);
    expect(f.closedLeases).toHaveLength(1);
  });
  const reconnected = f.connect('lease-token', true);
  const { session: resumedSession } = await reconnected.event('session.created');
  expect(resumedSession.id).not.toBe(initialSession.id);
  const interruptedUsage = f.closedLeases[0]?.providerUsage;
  expect(interruptedUsage).toMatchObject({
    inputTokens: 0, outputTokens: 0, llmUsageIncomplete: false,
    interruptedInputTokens: expect.any(Number), interruptedOutputTokens: maxLlmOutputTokens,
  });
  const interruptedInputTokens = interruptedUsage?.interruptedInputTokens ?? 0;
  expect(interruptedInputTokens).toBeGreaterThan(0);

  f.mode('text');
  reconnected.send(user);
  reconnected.send(create);
  await reconnected.event('response.output_audio.delta');
  expect(f.requests[1]?.max_tokens).toBe(maxTokens - maxLlmOutputTokens - 2 * interruptedInputTokens);
  f.release();
  expect((await reconnected.event('response.done')).response.status).toBe('completed');
  expect(reconnected.events.filter(event => event.type === 'error')).toEqual([]);
  reconnected.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[1]).toMatchObject({
    leaseId: 'lease-token',
    providerUsage: {
      inputTokens: 10, outputTokens: 5, llmUsageIncomplete: false,
      interruptedInputTokens,
      interruptedOutputTokens: maxLlmOutputTokens,
    },
  }));
});

it.each(['provider error', 'provider EOF', 'client disconnect'] as const)(
  'settles a partial usage frame when the stream ends with %s',
  async partialUsageEnd => {
    const maxLlmOutputTokens = 128;
    const f = await fixture(10_000, false, { maxLlmOutputTokens }, false, undefined, undefined, false,
      { partialUsageEnd });
    const client = f.connect();
    await client.event('session.created');
    client.send(user);
    client.send(create);
    // Audio becomes observable only after the bridge consumes the earlier usage frame.
    await client.event('response.output_audio.delta');
    if (partialUsageEnd === 'client disconnect') {
      client.ws.terminate();
    } else {
      f.release();
      expect((await client.event('response.done')).response.status).toBe('failed');
      client.ws.close();
    }
    await client.closed;
    await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
      inputTokens: 10, outputTokens: 2, cachedInputTokens: 1,
      llmUsageIncomplete: false, interruptedOutputTokens: maxLlmOutputTokens - 2,
    }));
  },
);

it('keeps a budgeted call open after one failed reply and answers the next turn', async () => {
  const maxLlmOutputTokens = 128;
  const options: { partialUsageEnd?: 'provider error' } = { partialUsageEnd: 'provider error' };
  const f = await fixture(10_000, false, { maxLlmOutputTokens }, false, { maxTokens: 10_000 }, undefined, false, options);
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  const failed = await client.event('response.done');
  expect(failed.response.status).toBe('failed');

  delete options.partialUsageEnd;
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  f.release();
  const answered = await client.event('response.done', event => event.response.id !== failed.response.id);
  expect(answered.response.status).toBe('completed');
  expect(client.events.filter(event => event.type === 'error')).toEqual([]);
  client.ws.close();
  // The failed reply still counts against the budget at its authorized output.
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    llmUsageIncomplete: false, interruptedOutputTokens: maxLlmOutputTokens - 2,
  }));
});

it('finalizes a requested text-only response without synthesis and keeps its text in model history', async () => {
  const f = await fixture();
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send({ type: 'response.create', response: { output_modalities: ['text'] } });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.release();
  const first = await client.event('response.done');
  expect(first.response).toMatchObject({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: 'First sentence. Next sentence.' }] },
  ] });
  expect(client.events).toContainEqual(expect.objectContaining({
    type: 'response.output_text.done', text: 'First sentence. Next sentence.',
  }));
  expect(f.synthesis).toEqual([]);
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  expect(f.requests[1]?.messages).toContainEqual({ role: 'assistant', content: 'First sentence. Next sentence.' });
  f.release();
  await client.event('response.done', event => event.response.id !== first.response.id);
});

it('speaks no reply while the session asks for text, and speaks again once it does not', async () => {
  const f = await fixture();
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { output_modalities: ['text'] } });
  await client.event('session.updated');
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.release();
  const first = await client.event('response.done');
  expect(f.synthesis).toEqual([]);
  client.send({ type: 'session.update', session: { output_modalities: ['audio'] } });
  await vi.waitFor(() => expect(client.events.filter(event => event.type === 'session.updated')).toHaveLength(2));
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  f.release();
  await client.event('response.done', event => event.response.id !== first.response.id);
  expect(f.synthesis.length).toBeGreaterThan(0);
});

it('delivers the complete tool group without recording unfinished optional speech', async () => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 10_000 }, undefined, false, {
    holdToolSpeech: true,
  });
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({
    type: 'function', name, parameters: { type: 'object' },
  })) } });
  client.send(user);
  client.send(create);
  const audio = await client.event('response.output_audio.delta');
  expect(Buffer.from(audio.delta, 'base64')).toHaveLength(480); // 10 ms of 24 kHz mono PCM16.
  expect(f.closed.tts).toBe(false);

  f.release();
  const first = await client.event('response.done', event => event.response.id === audio.response_id);
  expect(first.response.output[0]?.content?.[0]?.transcript).toBe('');
  expect(first.response).toMatchObject({
    status: 'completed',
    output: [
      expect.objectContaining({ type: 'message' }),
      expect.objectContaining({ type: 'function_call', call_id: 'a', name: 'lookup', arguments: '{"id":1}' }),
      expect.objectContaining({ type: 'function_call', call_id: 'b', name: 'summarize', arguments: '{}' }),
    ],
  });
  const transcript = await client.event('response.output_audio_transcript.done', event => event.response_id === audio.response_id);
  expect(transcript.transcript).toBe('');
  expect(f.synthesis).toEqual(['I can check.']);
  await vi.waitFor(() => expect(f.closed.tts).toBe(true));
  for (const call_id of ['a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  client.send(create);
  await client.event('response.output_audio.delta', event => event.response_id !== audio.response_id);
  f.release();
  await client.event('response.done', event => event.response.id !== audio.response_id);
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1]?.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'assistant', content: '', tool_calls: expect.any(Array) }),
    { role: 'tool', tool_call_id: 'a', content: 'ok-a' },
    { role: 'tool', tool_call_id: 'b', content: 'ok-b' },
  ]));
  expect(client.events.slice(client.events.indexOf(first) + 1)).not.toContainEqual(
    expect.objectContaining({ type: 'response.output_audio.delta', response_id: audio.response_id }),
  );
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage?.ttsCharacters)
    .toBe(f.synthesis.reduce((characters, speech) => characters + speech.length, 0)));
});

it('publishes the whole tool group after a transient optional speech failure', async () => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 10_000 }, undefined, false, {
    holdToolSpeech: true, ttsFailure: { transport: 'http', status: 500 },
  });
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.synthesis).toHaveLength(1));
  f.release();

  const first = await client.event('response.done');
  expect(first.response).toMatchObject({ status: 'completed', output: [
    { type: 'function_call', call_id: 'a' }, { type: 'function_call', call_id: 'b' },
  ] });
  client.send(create);
  for (const call_id of ['b', 'a']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  await client.event('response.output_audio.delta');
  f.release();
  await client.event('response.done', event => event.response.id !== first.response.id);
  expect(f.requests).toHaveLength(2);
});

it('keeps both tool results together when the user speaks before the tools finish', async () => {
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
  client.send(append);
  await client.event('input_audio_buffer.speech_started');
  client.send(commit);
  expect(await client.event('conversation.item.input_audio_transcription.completed')).toMatchObject({ transcript: 'check vitest' });
  expect(f.requests).toHaveLength(1);
  for (const call_id of ['b', 'a']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: call_id === 'a' ? 'ok-a' : '' },
  });
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  await client.event('response.done', event => event.response.id !== result.response.id);
  expect(f.requests[1]?.messages).toEqual([
    { role: 'user', content: 'Run checks' },
    expect.objectContaining({ role: 'assistant', tool_calls: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })] }),
    { role: 'tool', tool_call_id: 'a', content: 'ok-a' },
    { role: 'tool', tool_call_id: 'b', content: '' },
    { role: 'user', content: 'check vitest' },
  ]);
});

it.each([
  { heardMs: 200, trigger: 'speech onset', budget: { maxTokens: 4096 } },
  { heardMs: 100, trigger: 'response.cancel', budget: { maxTokens: 4096 } },
  { heardMs: 100, trigger: 'response.cancel', budget: undefined },
])('aborts both upstream transports on $trigger with budget $budget and keeps only complete speech in $heardMs ms of heard audio', async ({ trigger, budget, heardMs }) => {
  const maxLlmOutputTokens = 1024;
  const f = await fixture(10_000, false, { maxLlmOutputTokens }, false, budget);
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
  expect(client.ws.readyState).toBe(WebSocket.OPEN);
  expect(client.events.filter(event => event.type === 'error')).toEqual([]);
  client.send({ type: 'response.cancel', response_id: audio.response_id });
  client.send({ type: 'conversation.item.truncate', item_id: audio.item_id, content_index: 0, audio_end_ms: heardMs });
  expect(await client.event('conversation.item.truncated')).toMatchObject({ transcript: 'First sentence.' });
  f.mode('text');
  if (trigger === 'speech onset') client.send(commit);
  else client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta', event => event.response_id !== audio.response_id);
  f.release();
  expect((await client.event('response.done', event => event.response.id !== audio.response_id)).response.status).toBe('completed');
  expect(f.requests[1]?.messages.filter(message => (message as { role: string }).role === 'assistant'))
    .toEqual([{ role: 'assistant', content: 'First sentence.' }]);
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    inputTokens: 10, outputTokens: 5, llmUsageIncomplete: false,
    interruptedOutputTokens: maxLlmOutputTokens,
  }));
  expect(f.closedLeases[0]?.providerUsage?.interruptedInputTokens).toBeGreaterThan(0);
});

it.each([
  { transport: 'OpenAI fallback', alternateSpeech: false, heard: 2 },
  { transport: 'OpenAI fallback', alternateSpeech: false, heard: 4 },
  { transport: 'OpenAI fallback', alternateSpeech: false, heard: 6 },
  { transport: 'Cartesia', alternateSpeech: true, heard: 2 },
  { transport: 'Cartesia', alternateSpeech: true, heard: 4 },
  { transport: 'Cartesia', alternateSpeech: true, heard: 6 },
])('retains $heard complete heard sentences from a fast reply with $transport', async ({ alternateSpeech, heard }) => {
  const sentences = [
    'First sentence.',
    'Next sentence.', 'Here is another one.', 'This comes next.', 'Can you hear this?', 'Nearly there.', 'All done!',
  ];
  const f = await fixture(10_000, alternateSpeech, {}, false, undefined, undefined, false, {
    textStart: sentences[0] + ' N',
    speechPcm: text => Buffer.alloc(4800 * Math.max(1, sentences.filter(sentence => text.includes(sentence)).length)),
    textTail: sentences.slice(1).join(' ').slice(1),
  });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  const firstAudio = await client.event('response.output_audio.delta');
  expect(f.synthesis).toEqual(sentences.slice(0, 1));
  f.release();
  await client.event('response.done', event => event.response.id === firstAudio.response_id);

  // The provider fixtures send 100 ms of PCM per sentence, even for a request
  // containing several. Stop inside the next sentence after the heard prefix.
  client.send({ type: 'response.cancel' });
  client.send({
    type: 'conversation.item.truncate', item_id: firstAudio.item_id, content_index: 0, audio_end_ms: heard * 100 + 50,
  });
  const transcript = sentences.slice(0, heard).join(' ');
  expect.soft(await client.event('conversation.item.truncated')).toMatchObject({ transcript });
  expect.soft(f.synthesis).toEqual(sentences);
  if (alternateSpeech) {
    expect(f.cartesia.upgrades).toBe(1);
    expect.soft(f.cartesia.contexts).toHaveLength(sentences.length);
  }

  client.send({ ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'What did you just say?' }] } });
  client.send(create);
  await client.event('response.output_audio.delta', event => event.response_id !== firstAudio.response_id);
  f.release();
  await client.event('response.done', event => event.response.id !== firstAudio.response_id);
  expect(f.requests[1]?.messages).toContainEqual({ role: 'assistant', content: transcript });
});

it.each([undefined, 'voice_session_cap_reached', 'voice_daily_cap_reached', 'voice_balance_depleted'] as const)(
  'closes the live socket with its signed deadline cause (%s), and attests the elapsed duration', async deadlineCause => {
  const f = await fixture(1350, false, {}, false, undefined, undefined, false, { deadlineCause });
  const denied = f.connect('invalid');
  await denied.closed;
  expect(denied.events).toEqual([]);
  const client = f.connect();
  const { session } = await client.event('session.created');
  const cause = deadlineCause ?? 'voice_lease_expired';
  expect(await once(client.ws, 'close')).toEqual([4001, Buffer.from(cause)]);
  expect((await client.event('error')).error.code).toBe(cause);
  expect(f.closedLeases).toHaveLength(1);
  const attested = f.closedLeases[0]!;
  expect(attested).toMatchObject({ sessionId: session.id, leaseId: 'lease-token', startedAtMs: expect.any(Number),
    endedAtMs: Math.floor(f.exp * 1000), durationSeconds: expect.any(Number) });
  expect(attested.durationSeconds).toBe(Math.ceil((attested.endedAtMs - attested.startedAtMs) / 1000));
  const expired = f.connect();
  await expired.closed;
  expect(expired.events).toEqual([]);
});

it('rejects a response when the instructions and tools exceed its aggregate context budget', async () => {
  const f = await fixture(10_000, false, { maxContextBytes: 150 });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { instructions: 'i'.repeat(80), tools: [{ type: 'function', name: 'lookup' }] } });
  client.send(user);
  client.send(create);
  expect((await client.event('error')).error.code).toBe('voice_context_limit');
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(0);
});

it('passes all valid advertised tools in one provider request within the transport and lease budget', async () => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 50_000 });
  const client = f.connect();
  await client.event('session.created');
  const tools = Array.from({ length: 65 }, (_, index) => ({
    type: 'function', name: `valid_tool_${index}`, parameters: { type: 'object' },
  }));
  client.send({ type: 'session.update', session: { tools } });
  client.send(user);
  client.send(create);
  await vi.waitFor(() => {
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]?.tools).toHaveLength(tools.length);
  });
});

it('passes large instructions and tool schemas within the aggregate context budget', async () => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 1_000_000 });
  const client = f.connect();
  await client.event('session.created');
  const instructions = 'i'.repeat(33 * 1024);
  const description = 'd'.repeat(129 * 1024);
  client.send({ type: 'session.update', session: { instructions, tools: [{ type: 'function', name: 'lookup', description }] } });
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  const first = f.requests[0]?.messages[0] as { role: string; content: string } | undefined;
  expect([first?.role, first?.content === instructions]).toEqual(['system', true]);
  const tool = f.requests[0]?.tools?.[0] as { function: { name: string; description: string } } | undefined;
  expect([tool?.function.name, tool?.function.description === description]).toEqual(['lookup', true]);
});

it('passes a large user message and tool result within the aggregate context budget', async () => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 1_000_000 });
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  const text = 'u'.repeat(33 * 1024);
  client.send({ type: user.type, item: { ...user.item, content: [{ type: 'input_text', text }] } });
  client.send(create);
  await client.event('response.done');
  const output = 'r'.repeat(129 * 1024);
  for (const call_id of ['a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: call_id === 'a' ? output : 'ok' },
  });
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  expect(f.requests[0]?.messages[0]).toEqual({ role: 'user', content: text });
  expect(f.requests[1]?.messages).toContainEqual({ role: 'tool', tool_call_id: 'a', content: output });
});

it.each([
  [{ maxAudioBytesPerSecond: 100, maxBufferedAudioBytes: 96_000 }, append, 1, 'voice_audio_rate_limit'],
  [{ maxBufferedAudioBytes: 100 }, append, 1, 'voice_audio_buffer_limit'],
  [{ maxMessagesPerSecond: 1, maxBufferedAudioBytes: 96_000 }, { type: 'output_audio_buffer.clear' }, 3, 'voice_message_rate_limit'],
] as const)('stops clients exceeding an ingress limit', async (limits, event, count, code) => {
  const f = await fixture(10_000, false, limits);
  const client = f.connect();
  await client.event('session.created');
  for (let i = 0; i < count; i++) client.send(event);
  expect((await client.event('error')).error.code).toBe(code);
  expect(await client.closed).toBe(1008);
});

it('keeps the call when a line that stood still delivers the held sound at once', async () => {
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { streamTurns: true });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { turn_detection: { create_response: false } } });
  await client.event('session.updated');
  // Twenty seconds of PCM16 at 24 kHz in frames of 20 ms.
  const frame = { ...append, audio: Buffer.alloc(960).toString('base64') };
  for (let i = 0; i < 1000; i++) client.send(frame);
  await vi.waitFor(() => expect(f.audioFrames() === 1000 || client.events.some(event => event.type === 'error')).toBe(true));
  expect(client.events.find(event => event.type === 'error')).toBeUndefined();
});

it('keeps processing multiple speech turns across a silent stretch longer than the audio-buffer budget', async () => {
  const f = await fixture(10_000, false, { maxBufferedAudioBytes: 9600 }, false, undefined, undefined, false, {
    streamTurns: true,
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { turn_detection: { create_response: false } } });
  await client.event('session.updated');
  const speech = { ...append, audio: Buffer.alloc(4800, 1).toString('base64') };
  client.send(speech);
  const first = await client.event('conversation.item.input_audio_transcription.completed');
  async function sendSilence() {
    const lastFrame = f.audioFrames() + 6;
    for (let frame = f.audioFrames() + 1; frame <= lastFrame; frame++) {
      client.send(append);
      await vi.waitFor(() => expect(f.audioFrames() === frame || client.events.some(event => event.type === 'error')).toBe(true));
      expect(client.events.find(event => event.type === 'error')).toBeUndefined();
    }
  }
  await sendSilence();
  client.send({ ...append, audio: Buffer.alloc(4800, 3).toString('base64') });
  const empty = await client.event('conversation.item.input_audio_transcription.completed', event => event.item_id !== first.item_id);
  expect(empty.transcript).toBe('');
  await sendSilence();
  client.send(speech);
  const second = await client.event('conversation.item.input_audio_transcription.completed',
    event => event.item_id !== first.item_id && event.item_id !== empty.item_id);
  expect(second.transcript).toBe('check vitest');
  expect(f.audioFrames()).toBe(15);
});

it('finalizes Deepgram turns on UtteranceEnd when speech_final is absent and keeps draining silence', async () => {
  const f = await fixture(10_000, false, { maxBufferedAudioBytes: 9600 }, false, undefined, undefined, false, {
    streamTurns: true,
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { turn_detection: { create_response: false } } });
  await client.event('session.updated');
  client.send({ ...append, audio: Buffer.alloc(4800, 4).toString('base64') });
  const completed = await client.event('conversation.item.input_audio_transcription.completed');
  expect(completed.transcript).toBe('approve order');
  expect(new URL(f.sttUrls[0]!, 'http://localhost').searchParams.get('utterance_end_ms')).toBe('1000');
  for (let frame = f.audioFrames() + 1; frame <= 6; frame++) {
    client.send(append);
    await vi.waitFor(() => expect(f.audioFrames() === frame || client.events.some(event => event.type === 'error')).toBe(true));
    expect(client.events.find(event => event.type === 'error')).toBeUndefined();
  }
  expect(client.events.filter(event => event.type === 'conversation.item.input_audio_transcription.completed')).toHaveLength(1);
});

it('brackets a transcribed utterance with speech edges when Deepgram reports no speech start', async () => {
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { streamTurns: true });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { turn_detection: { create_response: false } } });
  await client.event('session.updated');
  client.send({ ...append, audio: Buffer.alloc(4800, 5).toString('base64') });
  await client.event('input_audio_buffer.speech_stopped');
  // The App already knows the words when it decides whether to ask for a reply.
  expect(client.events.map(event => event.type).filter(type => type.startsWith('input_audio_buffer.')
    || type === 'conversation.item.input_audio_transcription.completed')).toEqual([
    'input_audio_buffer.speech_started', 'input_audio_buffer.committed',
    'conversation.item.input_audio_transcription.completed', 'input_audio_buffer.speech_stopped',
  ]);
});

it.each(['stalled STT upgrade', 'uncommitted speech'] as const)('caps an audio burst with %s', async (scenario) => {
  const f = await fixture(10_000, false, { maxBufferedAudioBytes: 9600 }, false, undefined, undefined, false, {
    streamTurns: true, stallSttUpgrade: scenario === 'stalled STT upgrade',
  });
  const client = f.connect();
  await client.event('session.created');
  if (scenario === 'uncommitted speech') {
    client.send({ ...append, audio: Buffer.alloc(4800, 2).toString('base64') });
    await client.event('input_audio_buffer.speech_started');
    client.send(append);
    await vi.waitFor(() => expect(f.audioFrames()).toBe(2));
  } else {
    client.send(append);
    client.send(append);
  }
  client.send(append);
  client.send(append);
  expect((await client.event('error')).error.code).toBe('voice_audio_buffer_limit');
  expect(await client.closed).toBe(1008);
});

it('keeps an explicit speech budget and reports when it cuts off a reply', async () => {
  const f = await fixture(10_000, false, { maxLlmOutputTokens: 7, maxTtsCharsPerTurn: 5 });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.release();
  const done = await client.event('response.done');
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]?.max_tokens).toBe(7);
  expect(f.synthesis.join('')).toBe('First');
  expect(done.response).toMatchObject({
    status: 'incomplete',
    status_details: { type: 'incomplete', reason: 'max_speech_characters' },
  });
});

it.each([
  { name: 'partial JSON', cutoffToolArguments: '{"id":' },
  { name: 'complete JSON', cutoffToolArguments: '{"id":1}' },
])('preserves the spoken prefix and discards a tool at the Hosted model output limit ($name)', async ({ cutoffToolArguments }) => {
  const f = await fixture(10_000, false, {}, false, { maxTokens: 50_000 }, undefined, false, {
    textFinishReason: 'length', cutoffToolArguments,
  });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  const done = await client.event('response.done');
  expect(f.requests).toHaveLength(1);
  expect(f.synthesis.join(' ')).toBe('First sentence. Next sentence.');
  expect(client.events.filter(event => event.type === 'response.function_call_arguments.done')).toHaveLength(0);
  expect(done.response).toMatchObject({
    status: 'incomplete',
    status_details: { type: 'incomplete', reason: 'max_output_tokens' },
    output: [{ content: [{ transcript: 'First sentence. Next sentence.' }] }],
  });
});

it('synthesizes the whole reply across bounded provider requests after 4,000 code units', async () => {
  const textTail = 'ext ' + 'voice output '.repeat(350) + 'finished.';
  const text = 'First sentence. N' + textTail;
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { textTail });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  const done = await client.event('response.done');
  expect(f.requests).toHaveLength(1);
  expect(f.synthesis).toHaveLength(4);
  expect(f.synthesis.every(chunk => chunk.length <= 4_000)).toBe(true);
  expect(f.synthesis.join(' ')).toBe(text);
  expect(done.response).toMatchObject({ status: 'completed', output: [{ content: [{ transcript: text }] }] });
});

it('serves the 121st model request inside the signed lease and provider output bound', async () => {
  const f = await fixture(30_000, false, { maxMessagesPerSecond: 1000, maxLlmOutputTokens: 7 });
  const client = f.connect();
  await client.event('session.created');
  for (let turn = 1; turn <= 121; turn++) {
    const start = client.events.length;
    client.send(user);
    client.send(create);
    await vi.waitFor(() => {
      expect(client.events.slice(start).filter(event => event.type === 'error')).toEqual([]);
      expect(f.requests).toHaveLength(turn);
    }, { interval: 5 });
    f.release();
    await vi.waitFor(() => {
      expect(client.events.slice(start).filter(event => event.type === 'response.done')).toHaveLength(1);
    }, { interval: 5 });
  }
  expect(f.requests).toHaveLength(121);
  expect(f.requests.every(request => request.max_tokens === 7)).toBe(true);
});

it('asks the model once more when a reply has neither words nor a tool call', async () => {
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { emptyReplies: 1 });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  expect((await client.event('response.done')).response).toMatchObject({ status: 'completed', output: [{ type: 'message' }] });
  expect(client.events.filter(event => event.type === 'response.created')).toHaveLength(1);
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1]?.messages).toEqual(f.requests[0]?.messages);
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    inputTokens: 20, outputTokens: 10, modelRequestCount: f.requests.length,
  }));
});

it.each([[1, 1], [1.5, 2]])('accounts empty and retried text replies toward the $%s budget', async (maxDollars, attempts) => {
  const prices = { inputPerMillionTokens: 100_000, cachedInputPerMillionTokens: 100_000,
    outputPerMillionTokens: 0, sttPerMinute: 0, ttsPerMillionCharacters: 0 };
  const f = await fixture(10_000, false, {}, false, { maxDollars, prices }, undefined, false, { emptyReplies: 1 });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send({ type: 'response.create', response: { output_modalities: ['text'] } });
  if (attempts === 2) {
    await vi.waitFor(() => expect(f.requests).toHaveLength(2));
    f.release();
  }
  expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(attempts);
  expect(f.synthesis).toEqual([]);
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    inputTokens: 10 * attempts, outputTokens: 5 * attempts, llmUsageIncomplete: false,
  }));
});

const picture = { type: 'input_image', image_url: 'data:image/png;base64,AA==' };
const mediaPrices = { inputPerMillionTokens: 1_000, cachedInputPerMillionTokens: 1_000,
  outputPerMillionTokens: 0, sttPerMinute: 0, ttsPerMillionCharacters: 0 };
const createText = { type: 'response.create', response: { output_modalities: ['text'] } };

it.each([
  ['recognition fails', 'before commit'],
  ['input is cleared', 'before commit'],
  ['reply is cancelled', 'before commit'],
  ['recognition is silent', 'before commit'],
  ['recognition is silent', 'after the final'],
  ['recognition is silent', 'while waiting for the final'],
] as const)('retires the picture when %s (picture sent %s)', async (ending, timing) => {
  const socket = new EventEmitter();
  const send = (event: object) => socket.emit('message', Buffer.from(JSON.stringify(event)));
  const requests: bridgeModule.Message[][] = [];
  const events: Array<{ type: string; fields?: object }> = [];
  const recognizers: Array<(event: bridgeModule.SttEvent) => void> = [];
  const unrelated = 'How many minutes are in an hour?';
  const dispose = openVoiceSession(socket as unknown as WebSocket, 'spoken-picture', 'conversation', {
    stt(emit) {
      recognizers.push(emit);
      return { append() {}, commit() {}, close() {} };
    },
    async *llm(messages) {
      requests.push(structuredClone(messages));
      yield { text: 'There are sixty.' };
    },
    tts: { async *synthesize() {} },
  }, defaultVoiceBridgeLimits, (type, fields) => events.push({ type, fields }), code => {
    throw new Error(code);
  }, undefined, {}, { imageInput: true });
  const sendPicture = () => send({ ...user, event_id: 'picture', item: { ...user.item, content: [picture] } });
  try {
    send({ type: 'session.update', session: { turn_detection: null } });
    send(append);
    const abandoned = recognizers[0]!;
    if (timing === 'before commit') sendPicture();
    send(commit);
    if (ending === 'recognition fails') {
      send(createText);
      abandoned({ type: 'error' });
      expect(events).toContainEqual({ type: 'conversation.item.input_audio_transcription.failed',
        fields: { item_id: expect.any(String), error: { code: 'voice_stt_failed' } } });
    } else if (ending === 'input is cleared') {
      send(createText);
      send({ type: 'input_audio_buffer.clear' });
      expect(events).toContainEqual({ type: 'input_audio_buffer.cleared', fields: undefined });
    } else if (ending === 'reply is cancelled') {
      send(createText);
      send({ type: 'response.cancel' });
      abandoned({ type: 'final', text: 'What is in this picture?' });
    } else {
      if (timing === 'while waiting for the final') {
        sendPicture();
        send(createText);
      }
      abandoned({ type: 'final', text: '' });
      if (timing === 'after the final') sendPicture();
      if (timing !== 'while waiting for the final') send(createText);
    }
    expect(events).toContainEqual({ type: 'conversation.item.created', fields: { client_event_id: 'picture' } });
    await new Promise(resolve => setImmediate(resolve));
    expect.soft(requests, 'model runs for the abandoned input').toEqual([]);
    if (ending === 'recognition is silent') {
      expect.soft(events.filter(event => event.type === 'response.done').map(event => event.fields))
        .toEqual([{ response: { id: expect.any(String), status: 'cancelled', output: [] } }]);
    }

    send(append);
    send(commit);
    send(createText);
    recognizers.at(-1)!({ type: 'final', text: unrelated });
    await vi.waitFor(() => expect(requests.at(-1)?.at(-1)).toEqual({ role: 'user', content: unrelated }));
    expect(requests).toEqual([[{ role: 'user', content: unrelated }]]);
  } finally {
    dispose();
  }
});

it.each(['typed question', 'tool result', 'picture continuation', 'picture continuation before empty recognition'] as const)(
  'answers a %s without new spoken words',
  async kind => {
    const socket = new EventEmitter();
    const send = (event: object) => socket.emit('message', Buffer.from(JSON.stringify(event)));
    const requests: bridgeModule.Message[][] = [];
    const events: Array<{ type: string; fields?: object }> = [];
    let recognize: ((event: bridgeModule.SttEvent) => void) | undefined;
    const call = { id: 'check', type: 'function' as const, function: { name: 'lookup', arguments: '{}' } };
    const dispose = openVoiceSession(socket as unknown as WebSocket, 'wordless-speech', 'conversation', {
      stt(emit) {
        recognize = emit;
        return { append() {}, commit() {}, close() {} };
      },
      async *llm(messages) {
        requests.push(structuredClone(messages));
        if (kind === 'tool result' && requests.length === 1) yield { calls: [call] };
        else yield { text: 'Here is the answer.' };
      },
      tts: { async *synthesize() {} },
    }, defaultVoiceBridgeLimits, (type, fields) => events.push({ type, fields }), code => {
      throw new Error(code);
    }, undefined, {}, { imageInput: true });
    const text = 'Where is the red warning?';
    try {
      send({ type: 'session.update', session: { turn_detection: null, tools: [{ type: 'function', name: call.function.name }] } });
      if (kind === 'tool result') {
        send(user);
        send(createText);
        await vi.waitFor(() => expect(events).toContainEqual({
          type: 'response.done',
          fields: expect.objectContaining({ response: expect.objectContaining({
            output: [expect.objectContaining({ type: 'function_call', call_id: call.id })],
          }) }),
        }));
      }
      if (kind !== 'picture continuation') {
        send(append);
        send(commit);
      }
      if (kind === 'tool result') {
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.id, output: text } });
      }
      if (kind !== 'picture continuation') {
        send({ ...user, event_id: 'spoken-picture', item: { ...user.item, content: [picture] } });
        expect(events).toContainEqual({ type: 'conversation.item.created', fields: { client_event_id: 'spoken-picture' } });
      }
      if (kind === 'typed question') {
        send({ ...user, item: { ...user.item, content: [{ type: 'input_text', text }] } });
      } else if (kind !== 'tool result') {
        const updatedPicture = { ...picture, image_url: 'data:image/png;base64,AQ==' };
        send({ ...user, item: { ...user.item, happier_continuation: true, content: [updatedPicture, { type: 'input_text', text }] } });
      }
      send(createText);
      if (kind !== 'picture continuation') recognize!({ type: 'final', text: '' });
      await new Promise(resolve => setImmediate(resolve));

      expect(requests).toHaveLength(kind === 'tool result' ? 2 : 1);
      expect(requests.at(-1)).toContainEqual(kind === 'typed question' ? { role: 'user', content: text }
        : kind === 'tool result' ? { role: 'tool', tool_call_id: call.id, name: call.function.name, content: text }
          : { role: 'user', content: '', parts: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }, { type: 'text', text }] });
      expect(requests.at(-1)?.flatMap(message => message.role === 'user' ? message.parts ?? [] : []))
        .not.toContainEqual({ type: 'image', mimeType: 'image/png', data: 'AA==' });
    } finally {
      dispose();
    }
  },
);

it.each(['before', 'after'] as const)('drops a requested Hold cancelled %s the final words', async timing => {
  const socket = new EventEmitter();
  const send = (event: object) => socket.emit('message', Buffer.from(JSON.stringify(event)));
  const events: Array<{ type: string; fields: object | undefined }> = [];
  const requests: bridgeModule.Message[][] = [];
  let recognize: ((event: bridgeModule.SttEvent) => void) | undefined;
  let finishCancelledReply!: () => void;
  const cancelledReply = new Promise<void>(resolve => { finishCancelledReply = resolve; });
  const firstAnswer = 'The first reply.';
  const cancelledQuestion = 'Where is the mark?';
  const nextQuestion = 'What time is it?';
  const dispose = openVoiceSession(socket as unknown as WebSocket, 'hold-cancellation', 'conversation', {
    stt(emit) {
      recognize = emit;
      return { append() {}, commit() {}, close() {} };
    },
    async *llm(messages) {
      requests.push(structuredClone(messages));
      if (messages.some(message => message.content === cancelledQuestion)) {
        await cancelledReply;
        yield { text: 'It is in the corner.' };
      } else {
        yield { text: firstAnswer };
      }
    },
    tts: { async *synthesize() { yield Buffer.alloc(4800); } },
  }, defaultVoiceBridgeLimits, (type, fields) => events.push({ type, fields }), code => {
    throw new Error(code);
  }, undefined, {}, { imageInput: true });
  const done = (status: string) => events.filter(event => event.type === 'response.done'
    && (event.fields as { response: { status: string } }).response.status === status);
  try {
    send({ type: 'session.update', session: { turn_detection: null } });
    send(user);
    send(create);
    await vi.waitFor(() => expect(done('completed')).toHaveLength(1));

    send(append);
    send(commit);
    send({ ...user, event_id: 'picture', item: { ...user.item, content: [picture] } });
    expect(events).toContainEqual({ type: 'conversation.item.created', fields: { client_event_id: 'picture' } });
    send(create);
    const final = () => recognize!({ type: 'final', text: cancelledQuestion });
    if (timing === 'after') {
      final();
      await vi.waitFor(() => expect(requests).toHaveLength(2));
    }
    send({ type: 'response.cancel' });
    if (timing === 'before') final();
    finishCancelledReply();
    await new Promise(resolve => setImmediate(resolve));

    expect.soft(done('cancelled')).toHaveLength(1);
    expect.soft(requests).toHaveLength(timing === 'before' ? 1 : 2);
    expect.soft(done('completed')).toHaveLength(1);

    send(append);
    send(commit);
    send(createText);
    recognize!({ type: 'final', text: nextQuestion });
    await vi.waitFor(() => expect(done('completed')).toHaveLength(2));
    expect(requests.at(-1)).toEqual([
      { role: 'user', content: user.item.content[0]!.text },
      { role: 'assistant', content: firstAnswer },
      { role: 'user', content: nextQuestion },
    ]);
  } finally {
    finishCancelledReply();
    dispose();
  }
});

it('answers committed speech when the App cancels the reply it interrupted', async () => {
  const socket = new EventEmitter();
  const send = (event: object) => socket.emit('message', Buffer.from(JSON.stringify(event)));
  const events: Array<{ type: string; fields?: object }> = [];
  const requests: bridgeModule.Message[][] = [];
  let recognize: ((event: bridgeModule.SttEvent) => void) | undefined;
  const dispose = openVoiceSession(socket as unknown as WebSocket, 'committed-interruption', 'conversation', {
    stt(emit) {
      recognize = emit;
      return { append() {}, commit() {}, close() {} };
    },
    async *llm(messages) {
      requests.push(structuredClone(messages));
      yield { text: 'I can help with that.' };
    },
    tts: { async *synthesize() { yield Buffer.alloc(4800); } },
  }, defaultVoiceBridgeLimits, (type, fields) => events.push({ type, fields }), code => {
    throw new Error(code);
  });
  const question = { role: 'user', content: 'Wait, read the warning first.' };
  try {
    send({ type: 'session.update', session: { turn_detection: { type: 'server_vad', create_response: false, interrupt_response: false } } });
    send(user);
    send(create);
    await vi.waitFor(() => expect(events).toContainEqual({
      type: 'response.output_audio.delta', fields: expect.objectContaining({ response_id: expect.any(String) }),
    }));

    send(append);
    recognize!({ type: 'start' });
    send(commit);
    expect(events.some(event => event.type === 'input_audio_buffer.committed')).toBe(true);
    send({ type: 'response.cancel' });
    expect(events).toContainEqual({ type: 'output_audio_buffer.cleared',
      fields: { response_id: expect.any(String) } });
    send(createText);
    recognize!({ type: 'final', text: question.content });
    await new Promise(resolve => setImmediate(resolve));

    expect(requests).toHaveLength(2);
    expect(requests.at(-1)?.at(-1)).toEqual(question);
  } finally {
    dispose();
  }
});

it.each(['spoken first', 'picture first', 'typed'] as const)('keeps the %s question and both pictures together at the context limit', async kind => {
  const questions = ['Do not click Save. Read the red warning only.', 'Which button is next to that warning?'];
  const image = {
    type: 'image' as const, mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0TcAAAAASUVORK5CYII=',
  };
  const sharedPicture = { type: 'input_image', image_url: `data:${image.mimeType};base64,${image.data}` };
  const call = { id: 'look', type: 'function' as const, function: { name: 'lookup', arguments: '{}' } };
  const tool = { role: 'tool' as const, tool_call_id: call.id, content: 'Warning read', name: call.function.name, image };
  const called = { role: 'assistant' as const, content: '', tool_calls: [call] };
  const tools = [{ type: 'function' as const, function: { name: call.function.name, parameters: {} } }];
  const maxContextBytes = 256 * 1024;
  const requests: bridgeModule.Message[][] = [];
  const f = await fixture(10_000, false, { maxContextBytes }, false, undefined, undefined, false, {
    sttTranscripts: questions,
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      if (requests.length === 2 || requests.length === 4) yield { calls: [call] };
      else yield { text: 'I read the warning.' };
      yield { usage: { input: 20, output: 5, cached: 0 } };
    },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(createText);
  await client.event('response.done');

  for (const [index, question] of questions.entries()) {
    const person = { role: 'user' as const, content: question };
    const visual: bridgeModule.Message = { role: 'user', content: '', parts: [image] };
    const opening: bridgeModule.Message[] = kind === 'typed'
      ? [{ ...person, parts: [{ type: 'text', text: question }, image] }]
      : kind === 'picture first' ? [visual, person] : [person, visual];
    const system = { role: 'system' as const, content: '' };
    const emptySize = Buffer.byteLength(JSON.stringify({ messages: [system, ...opening, called, tool], tools }));
    system.content = 'i'.repeat(maxContextBytes - emptySize + index);
    client.send({ type: 'session.update', session: { instructions: system.content, turn_detection: null,
      tools: [{ type: 'function', name: call.function.name }] } });

    const eventId = `picture-${index + 1}`;
    const sendPicture = async () => {
      client.send({ ...user, event_id: eventId, item: { ...user.item, content: [
        ...(kind === 'typed' ? [{ type: 'input_text', text: question }] : []), sharedPicture,
      ] } });
      await client.event('conversation.item.created', event => event.client_event_id === eventId);
    };
    if (kind === 'picture first') await sendPicture();
    if (kind !== 'typed') {
      client.send(append);
      client.send(commit);
      await client.event('conversation.item.input_audio_transcription.completed', event => event.transcript === question);
    }
    if (kind !== 'picture first') await sendPicture();
    const replies = client.events.filter(event => event.type === 'response.done');
    client.send(createText);
    const last = await vi.waitFor(() => {
      expect(client.events.find(event => event.type === 'error')?.error.code).toBeUndefined();
      const reply = client.events.find(event => event.type === 'response.done' && !replies.includes(event));
      expect(reply).toBeDefined();
      return reply!;
    });
    expect(last.response.output).toContainEqual(expect.objectContaining({ call_id: call.id }));
    expect(requests[2 * index + 1]?.slice(-opening.length)).toEqual(opening);
    client.send({ type: 'conversation.item.create', item: {
      type: 'function_call_output', call_id: call.id, output: tool.content, image: sharedPicture,
    } });
    client.send(createText);
    const count = index === 0 ? 3 : 4;
    await vi.waitFor(() => {
      const error = client.events.find(event => event.type === 'error');
      const startedContinuation = requests.length === 2 * index + 3;
      expect(error !== undefined || startedContinuation).toBe(true);
    });
    if (index === 0) {
      expect(requests[2]).toEqual([system, ...opening, called, tool]);
      await client.event('response.done', event => !replies.includes(event) && event !== last);
      // The next tool reply needs its own question even when it uses the same picture.
    } else {
      expect(client.events.find(event => event.type === 'error')?.error.code).toBe('voice_context_limit');
      expect(await client.closed).toBe(1008);
    }
    expect(requests).toHaveLength(count);
  }
});

it('sends picture failure context only on the affected Hosted turn', async () => {
  const f = await fixture();
  const client = f.connect();
  const diagnostic = 'The current shared picture is unavailable.';
  const context = (text: string) => ({
    ...user, item: { ...user.item, role: 'system', content: [{ type: 'input_text', text }] },
  });
  const retained = 'The workspace is Cedar.';
  await client.event('session.created');
  client.send(context(retained));
  client.send(user);
  const note = context(diagnostic);
  client.send({ ...note, item: { ...note.item, happier_continuation: true } });
  client.send(createText);
  await client.event('response.output_text.delta');
  f.release();
  const first = await client.event('response.done');
  client.send({ ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'What next?' }] } });
  client.send(createText);
  await client.event('response.output_text.delta', event => event.response_id !== first.response.id);
  f.release();
  await client.event('response.done', event => event.response.id !== first.response.id);
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[0])).toContain(diagnostic);
  expect(JSON.stringify(f.requests[1])).toContain(retained);
  expect(JSON.stringify(f.requests[1])).not.toContain(diagnostic);
});

it('checks the remaining budget before repeating a media request', async () => {
  const requests: bridgeModule.Message[][] = [];
  const f = await fixture(10_000, false, {}, false, { maxDollars: 2, prices: mediaPrices }, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      yield { usage: { input: 1_200, output: 0, cached: 0, imageInputTokens: 1_120 } };
    },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'Context '.repeat(35) }, picture] } });
  client.send(createText);
  expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
  expect(await client.closed).toBe(1008);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toEqual([expect.objectContaining({ parts: expect.arrayContaining([expect.objectContaining({ type: 'image' })]) })]);
  await vi.waitFor(() => expect(f.closedLeases).toEqual([expect.objectContaining({
    leaseId: 'lease-token',
    providerUsage: expect.objectContaining({ inputTokens: 1_200, imageInputTokens: 1_120, outputTokens: 0, llmUsageIncomplete: false }),
  })]));
  expect(f.closedLeases[0]?.providerUsage?.interruptedInputTokens ?? 0).toBe(0);
  expect(f.closedLeases[0]?.providerUsage?.interruptedOutputTokens ?? 0).toBe(0);
});

it.each([25, 26])('budgets %i exact speech characters while a picture belongs to a running tool', async length => {
  const requests: bridgeModule.Message[][] = [];
  const f = await fixture(10_000, false, {}, false, {
    maxDollars: 2, prices: { ...mediaPrices, ttsPerMillionCharacters: 31_000 },
  }, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      yield { usage: { input: 1_200, output: 5, cached: 0, imageInputTokens: 1_120 } };
      yield { calls: [{ id: 'check', type: 'function', function: { name: 'lookup', arguments: '{}' } }] };
    },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: [{ type: 'function', name: 'lookup' }] } });
  client.send({ ...user, item: { ...user.item, content: [...user.item.content, picture] } });
  client.send(createText);
  const first = await client.event('response.done');
  expect(first.response.output).toMatchObject([{ type: 'function_call', name: 'lookup' }]);
  expect(requests[0]?.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: 'image' }));
  const text = 'a'.repeat(length);
  client.send({ type: 'conversation.item.create', item: {
    id: 'exact-budget', type: 'force_message', content: [{ type: 'output_text', text }],
  } });
  if (length === 25) {
    const outcome = await Promise.race([
      client.event('response.done', event => event.response.id !== first.response.id), client.event('error'),
    ]);
    expect(outcome).toMatchObject({ type: 'response.done', response: {
      status: 'completed', output: [{ id: 'exact-budget', content: [{ transcript: text }] }],
    } });
    expect(f.synthesis).toEqual([text]);
    client.ws.close();
  } else {
    expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
    expect(await client.closed).toBe(1008);
    expect(f.synthesis).toEqual([]);
  }
  expect(requests).toHaveLength(1);
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    inputTokens: 1_200, outputTokens: 5, ttsCharacters: length === 25 ? length : 0,
  }));
});

it.each([1.18, 1.26])('estimates the complete media request within the $%s budget', async maxDollars => {
  const requests: bridgeModule.Message[][] = [];
  const detail = 'é'.repeat(200);
  const f = await fixture(10_000, false, {}, false, { maxDollars, prices: mediaPrices }, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      yield { text: 'Ready.' };
      yield { usage: requests.length === 1
        ? { input: 1_230, output: 2, cached: 0, imageInputTokens: 1_120 }
        : { input: 24, output: 2, cached: 0 } };
    },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ ...user, item: { ...user.item, content: [...user.item.content, picture, { type: 'input_text', text: detail }] } });
  client.send(createText);
  if (maxDollars === 1.18) {
    expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
    expect(await client.closed).toBe(1008);
    expect(requests).toHaveLength(0);
    await vi.waitFor(() => expect(f.closedLeases).toEqual([expect.objectContaining({
      leaseId: 'lease-token',
      providerUsage: expect.objectContaining({ inputTokens: 0, outputTokens: 0, llmUsageIncomplete: false }),
    })]));
  } else {
    const first = await client.event('response.done');
    expect(first.response.status).toBe('completed');
    expect(requests[0]?.[0]).toMatchObject({ parts: [
      { type: 'text', text: user.item.content[0]!.text }, { type: 'image' }, { type: 'text', text: detail },
    ] });
    client.send(user);
    client.send(createText);
    expect((await client.event('response.done', event => event.response.id !== first.response.id)).response.status).toBe('completed');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.[0]).toEqual({ role: 'user', content: user.item.content[0]!.text });
    client.ws.close();
    await vi.waitFor(() => expect(f.closedLeases).toEqual([expect.objectContaining({
      leaseId: 'lease-token',
      providerUsage: expect.objectContaining({ inputTokens: 1_254, imageInputTokens: 1_120, outputTokens: 4, llmUsageIncomplete: false }),
    })]));
  }
});

it.each([
  { end: undefined, diagnostic: { finishReason: 'unknown' } },
  { end: { finish_reason: 'stop' }, diagnostic: { finishReason: 'stop' } },
  { end: { finish_reason: 'error', native_finish_reason: 'MALFORMED_FUNCTION_CALL' },
    diagnostic: { finishReason: 'error', nativeFinishReason: 'MALFORMED_FUNCTION_CALL' } },
  { end: { finish_reason: `stop ${providerText}`, native_finish_reason: providerText },
    diagnostic: { finishReason: 'unknown', nativeFinishReason: 'unknown' } },
])('reports a reply that stays empty after the second try as failed ($diagnostic.finishReason)', async ({ end, diagnostic }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { emptyReplies: 2, emptyReplyEnd: end });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  expect((await client.event('response.done')).response).toMatchObject({ status: 'failed', output: [] });
  expect(f.requests).toHaveLength(2);
  expect(warn.mock.calls).toEqual([['[voice-bridge] reply failed:', 'voice_upstream_failed', diagnostic]]);
  // The call goes on, and both requests count at what the provider reported.
  const start = client.events.length;
  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(3));
  await vi.waitFor(() => expect(client.events.slice(start).some(event => event.type === 'response.output_audio.delta')).toBe(true));
  f.release();
  await vi.waitFor(() => expect(client.events.slice(start).find(event => event.type === 'response.done')).toMatchObject({ response: { status: 'completed' } }));
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({ inputTokens: 30, outputTokens: 15 }));
  expect(f.closedLeases[0]?.providerUsage.interruptedInputTokens ?? 0).toBe(0);
});

it.each([
  { finish: 'MALFORMED_FUNCTION_CALL', diagnostic: { finishReason: 'MALFORMED_FUNCTION_CALL' } },
  { finish: `STOP ${providerText}`, diagnostic: { finishReason: 'unknown' } },
  { finish: undefined, diagnostic: { status: 502 } },
])('logs only documented Gemini finish reasons and HTTP status ($finish)', async ({ finish, diagnostic }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const fetchProvider = globalThis.fetch;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (!String(input).startsWith('https://generativelanguage.googleapis.com/')) return fetchProvider(input, init);
    if (!finish) return Promise.resolve(new Response(providerText, { status: 502 }));
    const frame = {
      candidates: [{ finishReason: finish, finishMessage: providerText }],
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 0 },
    };
    return Promise.resolve(new Response(`data: ${JSON.stringify(frame)}\n\n`));
  });
  cleanup.push(() => { warn.mockRestore(); fetch.mockRestore(); });
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, {
    mediaModel: bridgeModule.createGeminiLlm({ apiKey: 'fixture', model: 'fake' }),
  });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  expect((await client.event('response.done')).response).toMatchObject({
    status: 'failed', status_details: { error: { code: 'voice_upstream_failed' } },
  });
  expect(warn.mock.calls).toEqual([['[voice-bridge] reply failed:', 'voice_upstream_failed', diagnostic]]);
});

it.each(['chat', 'speech'] as const)('does not log the message or cause of a %s transport error', async endpoint => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  const f = await fixture();
  const fetchProvider = globalThis.fetch;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => String(input).endsWith('/' + endpoint)
    ? Promise.reject(new Error(providerText, { cause: providerText }))
    : fetchProvider(input, init));
  cleanup.push(() => fetch.mockRestore());
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  if (endpoint === 'speech') {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.release();
  }
  expect((await client.event('response.done')).response).toMatchObject({
    status: 'failed', status_details: { error: { code: 'voice_upstream_failed' } },
  });
  expect(warn.mock.calls).toEqual([['[voice-bridge] reply failed:', 'voice_upstream_failed']]);
});

it('completes a silent Session reply wait and gives the next question historical context after Stop', async () => {
  const requests: bridgeModule.Message[][] = [];
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      if (requests.length === 1) {
        yield { calls: [{ id: 'send', function: { name: 'sendSessionMessage', arguments: '{}' } }] };
      } else if (requests.length === 2) {
        yield { finish: 'stop STOP' };
      } else {
        yield { text: 'It is sunny.' };
      }
      yield { usage: { input: 20, output: 0, cached: 0 } };
    },
  });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: [{ type: 'function', name: 'sendSessionMessage' }] } });
  client.send(user);
  client.send(create);
  const first = await client.event('response.done');
  client.send({ type: 'conversation.item.create', item: {
    type: 'function_call_output', call_id: 'send',
    output: JSON.stringify({ status: 'awaiting_reply', guidance: 'Emit zero text tokens on this continuation.' }),
  } });
  client.send(create);
  const pending = await client.event('response.done', event => event.response.id !== first.response.id);
  expect(pending.response).toMatchObject({ status: 'completed', output: [] });
  expect(requests).toHaveLength(2);
  expect(requests[1]?.at(-1)).toMatchObject({
    role: 'tool', content: expect.stringContaining('awaiting_reply'),
  });
  expect(f.synthesis).toEqual([]);

  client.send({ type: 'response.cancel' });
  client.send({ ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'What is the weather like?' }] } });
  client.send(create);
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[2]?.at(-1)).toMatchObject({ role: 'user', content: 'What is the weather like?' });
  const retainedTool = requests[2]?.find(message => message.role === 'tool' && message.tool_call_id === 'send');
  expect(retainedTool).toBeDefined();
  expect(retainedTool?.content).not.toContain('awaiting_reply');
  expect(retainedTool?.content).not.toContain('Emit zero text tokens');
  client.ws.close();
});

it.each([
  { ok: true, output: '{"ok":true,"status":"accepted"}', readout: 'The message was queued.' },
  { ok: false, output: '{"ok":false,"errorCode":"target_unavailable"}', readout: 'The message could not be sent.' },
])('answers a new question before relaying the pending send result once (ok: $ok)', async ({ ok, output, readout }) => {
  const requests: bridgeModule.Message[][] = [];
  const args = { message: 'Send the message.', sessionTitle: null, reply: 'none' };
  const call = {
    id: 'send', providerId: 'provider-send', type: 'function' as const,
    function: { name: 'sendSessionMessage', arguments: JSON.stringify(args) },
  };
  const providerParts = [{ functionCall: { id: call.providerId, name: call.function.name, args } }];
  const send = { ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'Send the message.' }] } };
  const question = { ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'What is the weather like?' }] } };
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      if (requests.length === 1) yield { calls: [call], providerParts };
      else if (requests.length === 2) yield { text: 'It is sunny.' };
      else if (!ok && requests.length === 3) yield { text: readout };
      else yield { text: 'Ready to run the checks.' };
      yield { usage: { input: 20, output: 5, cached: 0 } };
    },
  });
  const client = f.connect();
  try {
    await client.event('session.created');
    client.send({ type: 'session.update', session: { tools: [{ type: 'function', name: call.function.name }] } });
    client.send(send);
    client.send(create);
    const sent = await client.event('response.done');
    expect(sent.response.output).toEqual([expect.objectContaining({ type: 'function_call', call_id: call.id })]);

    client.send(question);
    client.send(create);
    const weather = await client.event('response.done', event => event.response.id !== sent.response.id);
    expect(weather.response.output[0]?.content?.[0]?.transcript).toBe('It is sunny.');
    expect(f.synthesis).toEqual(['It is sunny.']);
    const toolResult = { role: 'tool', tool_call_id: call.id, name: call.function.name, providerId: call.providerId };
    expect(requests[1]?.slice(-4)).toEqual([
      { role: 'user', content: 'Send the message.' },
      { role: 'assistant', content: '', tool_calls: [call], providerParts },
      { ...toolResult, content: 'Still running.' },
      { role: 'user', content: 'What is the weather like?' },
    ]);

    client.send({ type: 'conversation.item.create', item: {
      type: 'function_call_output', call_id: call.id, output,
    } });
    if (ok) {
      client.send({ type: 'conversation.item.create', item: {
        id: 'receipt', type: 'force_message', role: 'assistant',
        content: [{ type: 'output_text', text: readout }],
      } });
    } else {
      client.send(create);
    }
    const receipt = await client.event('response.done', event => ![sent.response.id, weather.response.id].includes(event.response.id));
    expect(receipt.response.output[0]?.content?.[0]?.transcript).toBe(readout);
    expect(f.synthesis).toEqual(['It is sunny.', readout]);
    client.send(create);
    client.send({ type: 'output_audio_buffer.clear' });
    await client.event('output_audio_buffer.cleared');
    expect(requests).toHaveLength(ok ? 2 : 3);
    expect(f.synthesis).toEqual(['It is sunny.', readout]);

    client.send(user);
    client.send(create);
    await client.event('response.done', event => event.response.status === 'completed'
      && ![sent.response.id, weather.response.id, receipt.response.id].includes(event.response.id));
    expect(requests.at(-1)?.filter(message => message.role === 'tool')).toEqual([{ ...toolResult, content: output }]);
    expect(requests.at(-1)?.slice(0, 4)).toEqual([
      ...requests[1]!.slice(0, 2),
      { ...toolResult, content: output },
      { role: 'user', content: 'What is the weather like?' },
    ]);
  } finally {
    client.ws.close();
  }
});

it.each(['sendSessionMessage', 'action_execute'].flatMap(name =>
  ['plain', 'picture', 'same turn', 'stop sharing'].map(next => ({ name, next })),
))('scopes a picture across an open $name and the next $next', async ({ name, next }) => {
  const requests: bridgeModule.Message[][] = [];
  const input = { message: 'Please run the checks.', sessionTitle: null, reply: 'none' };
  const args = name === 'action_execute' ? { actionId: 'session.message.send', input } : input;
  const call = {
    id: 'send', providerId: 'provider-send', type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  };
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      if (requests.length === 1) yield { calls: [call], providerParts: [{ functionCall: { id: call.providerId, name, args } }] };
      else yield { text: 'Here is the answer.' };
      yield { usage: { input: 20, output: 5, cached: 0 } };
    },
  });
  const imageQuestion = (eventId: string, text: string, image: typeof picture) => ({
    ...user, event_id: eventId, item: { ...user.item, content: [{ type: 'input_text', text }, image] },
  });
  const imagesInRequest = (index: number) => requests[index]?.flatMap(message => message.role === 'user'
    ? (message.parts ?? []).flatMap(part => part.type === 'image' ? [part.data] : [])
    : message.role === 'tool' && message.image ? [message.image.data] : []);
  const client = f.connect();
  try {
    await client.event('session.created');
    client.send({ type: 'session.update', session: { tools: [{ type: 'function', name }] } });
    client.send(imageQuestion('picture-a', 'Send this.', picture));
    await client.event('conversation.item.created', event => event.client_event_id === 'picture-a');
    client.send(create);
    const sent = await client.event('response.done');
    expect(sent.response.output).toEqual([expect.objectContaining({ type: 'function_call', call_id: call.id })]);
    expect(imagesInRequest(0)).toEqual(['AA==']);

    const toolOutput = {
      type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.id, output: '{"ok":true}' },
    };
    if (next === 'plain' || next === 'picture') {
      client.send(next === 'plain' ? user : imageQuestion('picture-b', 'What is in this picture?', {
        ...picture, image_url: 'data:image/png;base64,AQ==',
      }));
      if (next === 'picture') await client.event('conversation.item.created', event => event.client_event_id === 'picture-b');
    } else {
      if (next === 'same turn') client.send({ ...user, item: { ...user.item, happier_continuation: true } });
      if (next === 'stop sharing') client.send({ type: 'conversation.image.clear' });
      client.send(next === 'same turn' ? toolOutput : { ...toolOutput, item: { ...toolOutput.item, image: picture } });
    }
    client.send(create);
    await client.event('response.done', event => event.response.id !== sent.response.id);
    expect(imagesInRequest(1)).toEqual(next === 'picture' ? ['AQ=='] : next === 'same turn' ? ['AA=='] : []);
    expect(requests[1]?.filter(message => message.role === 'user').at(-1)?.content).toBe(
      next === 'plain' ? user.item.content[0]?.text : next === 'picture' ? 'What is in this picture?' : next === 'same turn' ? user.item.content[0]?.text : 'Send this.',
    );
    expect(requests[1]?.filter(message => message.role === 'tool')).toEqual([
      expect.objectContaining({ tool_call_id: call.id, providerId: call.providerId,
        content: next === 'plain' || next === 'picture' ? 'Still running.' : toolOutput.item.output }),
    ]);
    if (next === 'plain' || next === 'picture') client.send(toolOutput);
    client.send({ type: 'output_audio_buffer.clear' });
    await client.event('output_audio_buffer.cleared');
    expect(client.events.filter(event => event.type === 'response.created')).toHaveLength(2);
    expect(requests).toHaveLength(2);
  } finally {
    client.ws.close();
  }
});

it.each(['sendSessionMessage', 'action_execute'].flatMap(name =>
  ['wait', 'return'].map(reply => ({ name, reply })),
))('refuses the whole picture turn during a $name reply:$reply and accepts a retry after it settles', async ({ name, reply }) => {
  const requests: bridgeModule.Message[][] = [];
  const input = { message: 'Please run the checks.', sessionTitle: null, reply };
  const args = name === 'action_execute' ? { actionId: 'session.message.send', input } : input;
  const call = { id: 'send', function: { name, arguments: JSON.stringify(args) } };
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, {
    async *mediaModel(messages) {
      requests.push(structuredClone(messages));
      if (requests.length === 1) yield { calls: [call] };
      else yield { text: 'Here is the answer.' };
      yield { usage: { input: 20, output: 5, cached: 0 } };
    },
  });
  const question = { ...user, item: { ...user.item, content: [{ type: 'input_text', text: 'What is in this picture?' }, picture] } };
  const client = f.connect();
  try {
    await client.event('session.created');
    client.send({ type: 'session.update', session: { tools: [{ type: 'function', name }] } });
    client.send(user);
    client.send(create);
    const sent = await client.event('response.done');
    client.send({ ...question, event_id: 'during-wait' });
    expect((await client.event('error')).error).toMatchObject({ event_id: 'during-wait', code: 'voice_image_turn_started' });
    expect(requests).toHaveLength(1);
    client.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.id, output: '{"ok":true}' } });
    client.send({ ...question, event_id: 'retry' });
    await client.event('conversation.item.created', event => event.client_event_id === 'retry');
    client.send(create);
    await client.event('response.done', event => event.response.id !== sent.response.id);
    expect(requests[1]?.filter(message => message.role === 'user' && message.content === 'What is in this picture?')).toEqual([
      { role: 'user', content: 'What is in this picture?', parts: [
        { type: 'text', text: 'What is in this picture?' }, { type: 'image', data: 'AA==', mimeType: 'image/png' },
      ] },
    ]);
  } finally {
    client.ws.close();
  }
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

it.each(['complete', 'interrupted', 'empty'] as const)(
  'retains only the played Voice answer after tool results and interleaved context (%s)', async toolAnswer => {
    const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { toolAnswer });
    f.mode('tools');
    const client = f.connect();
    await client.event('session.created');
    client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
    client.send(user);
    client.send(create);
    const first = await client.event('response.done');
    for (const call_id of ['a', 'b']) client.send({
      type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
    });
    client.send(create);
    const answer = await client.event('response.created', event => event.response.id !== first.response.id);
    const context = '[Context update]\nCURRENT UI CONTEXT';
    client.send({ type: 'conversation.item.create', item: {
      type: 'message', role: 'system', content: [{ type: 'input_text', text: context }],
    } });
    await vi.waitFor(() => expect(f.requests).toHaveLength(2));
    f.release();
    if (toolAnswer === 'interrupted') {
      const audio = await client.event('response.output_audio.delta', event => event.response_id === answer.response.id);
      await vi.waitFor(() => expect(client.events.filter(event => event.type === 'response.output_audio.delta'
        && event.response_id === answer.response.id)).toHaveLength(2));
      client.send({ type: 'response.cancel', response_id: answer.response.id });
      client.send({ type: 'conversation.item.truncate', item_id: audio.item_id, content_index: 0, audio_end_ms: 100 });
      await client.event('conversation.item.truncated');
    }
    const done = await client.event('response.done', event => event.response.id === answer.response.id);
    if (toolAnswer === 'empty') {
      expect(done.response).toMatchObject({
        status: 'failed', output: [], status_details: { error: { code: 'voice_upstream_failed' } },
      });
    } else {
      expect(done.response.status).toBe(toolAnswer === 'interrupted' ? 'cancelled' : 'completed');
    }
    client.send(user);
    client.send(create);
    await vi.waitFor(() => expect(f.requests).toHaveLength(3));
    expect(f.requests[2]?.messages).toEqual([
      ...f.requests[1]!.messages,
      ...(toolAnswer === 'empty' ? [] : [{ role: 'assistant', content: "I've started a new Codex session." }]),
      { role: 'system', content: context },
      { role: 'user', content: 'Run checks' },
    ]);
    f.release();
  },
);

it('says exact words after the tool results without asking the model, and the model knows them in the next turn', async () => {
  const f = await fixture();
  f.mode('tools');
  const client = f.connect();
  expect((await client.event('session.created')).session).toMatchObject({ happier_exact_speech: true });
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(user);
  client.send(create);
  const first = await client.event('response.done');
  for (const call_id of ['a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  const text = 'Ready to send. Goes to: example.test/request. Name: Anna.  Say yes to go ahead.';
  client.send({ type: 'conversation.item.create', item: {
    id: 'exact-1', type: 'force_message', role: 'assistant', interruptible: true, content: [{ type: 'output_text', text }],
  } });
  const spoken = await client.event('response.done', event => event.response.id !== first.response.id);
  expect(spoken.response).toMatchObject({ status: 'completed', output: [{ id: 'exact-1', content: [{ type: 'output_audio', transcript: text }] }] });
  expect(client.events).toContainEqual(expect.objectContaining({ type: 'response.output_audio.delta', item_id: 'exact-1' }));
  expect(client.events).toContainEqual(expect.objectContaining({ type: 'response.output_audio_transcript.done', item_id: 'exact-1', transcript: text }));
  expect(f.requests).toHaveLength(1);

  client.send(user);
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  expect(f.requests[1]?.messages.slice(-4)).toMatchObject([
    { role: 'tool', content: 'ok-a' }, { role: 'tool', content: 'ok-b' }, { role: 'assistant', content: text }, { role: 'user' },
  ]);
  f.release();
});

it('says exact words while a tool still runs, and the model answers with its result afterwards', async () => {
  const f = await fixture();
  f.mode('tools');
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'session.update', session: { tools: ['lookup', 'summarize'].map(name => ({ type: 'function', name })) } });
  client.send(user);
  client.send(create);
  const first = await client.event('response.done');
  client.send({ type: 'conversation.item.create', item: {
    id: 'exact-1', type: 'force_message', content: [{ type: 'output_text', text: 'This deletes the Session.' }],
  } });
  const spoken = await client.event('response.done', event => event.response.id !== first.response.id);
  expect(spoken.response).toMatchObject({ status: 'completed', output: [{ id: 'exact-1' }] });
  expect(f.requests).toHaveLength(1);

  for (const call_id of ['a', 'b']) client.send({
    type: 'conversation.item.create', item: { type: 'function_call_output', call_id, output: 'ok-' + call_id },
  });
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  // The model refuses a request that ends with Voice's own words, so what was said meanwhile stands before the calls.
  expect(f.requests[1]?.messages.slice(-5)).toMatchObject([
    { role: 'user' }, { role: 'assistant', content: 'This deletes the Session.' }, { role: 'assistant', tool_calls: [{ id: 'a' }, { id: 'b' }] },
    { role: 'tool', content: 'ok-a' }, { role: 'tool', content: 'ok-b' },
  ]);
  f.release();
});

it('lets the model answer when exact words could not be spoken', async () => {
  const f = await fixture(10_000, false, {}, false, undefined, undefined, false, { ttsFailure: { transport: 'http', status: 503 } });
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'conversation.item.create', item: { id: 'exact-1', type: 'force_message', content: [{ type: 'output_text', text: 'Say yes to go ahead.' }] } });
  const failed = await client.event('response.done');
  expect(failed.response).toMatchObject({ status: 'failed' });
  client.send(create);
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  f.release();
});

it('trims oldest complete turns before sending the bounded context', async () => {
  const f = await fixture(10_000, false, { maxContextBytes: 200 });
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

it('retains complete earlier turns until the context or lease budget requires trimming', async () => {
  const maxLlmOutputTokens = 256;
  const maxContextBytes = 2100;
  const maxTokens = 6000;
  const f = await fixture(15_000, false, { maxLlmOutputTokens, maxContextBytes }, false, { maxTokens }, undefined, false,
    { measurePrompt: true });
  const client = f.connect();
  await client.event('session.created');
  const firstTurn = { role: 'user', content: `Turn 0: ${'context '.repeat(34)}` };

  for (let turn = 0; turn < 12; turn++) {
    const text = `Turn ${turn}: ${'context '.repeat(34)}`;
    client.send({ type: user.type, item: { ...user.item, content: [{ type: 'input_text', text }] } });
    client.send(create);
    await client.event('response.output_audio.delta', event =>
      client.events.filter(item => item.type === 'response.done' && item.response.status === 'completed').length === turn
      && !client.events.some(item => item.type === 'response.done' && item.response.id === event.response_id));
    const messages = f.requests[turn]!.messages;
    expect(messages.at(-1)).toEqual({ role: 'user', content: text });
    const contextBytes = Buffer.byteLength(JSON.stringify({ messages, tools: f.requests[turn]!.tools ?? [] }));
    expect(contextBytes).toBeLessThanOrEqual(maxContextBytes);
    if (turn === 3) expect(messages).toContainEqual(firstTurn);
    if (turn === 11) expect(messages).not.toContainEqual(firstTurn);
    f.release();
    await vi.waitFor(() => expect(client.events.filter(event =>
      event.type === 'response.done' && event.response.status === 'completed')).toHaveLength(turn + 1));
  }
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage?.inputTokens).toBeGreaterThan(0));
  expect(f.closedLeases[0]!.providerUsage!.inputTokens + f.closedLeases[0]!.providerUsage!.outputTokens).toBeLessThan(maxTokens);
});

it('trims complete replayed exchanges and still limits ordinary control messages', async () => {
  const now = performance.now();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
  cleanup.push(() => clock.mockRestore());
  const f = await fixture(10_000, false, { maxContextBytes: 220, maxMessagesPerSecond: 2, maxBufferedAudioBytes: 96_000 });
  const client = f.connect();
  await client.event('session.created');
  const latest = [
    { role: 'user', content: 'Keep my latest question with every word intact.' },
    { role: 'assistant', content: 'This is the newest complete answer to that question.' },
  ];
  for (const exchange of [
    [{ role: 'user', content: 'This earlier question should fall out of the model window.' },
      { role: 'assistant', content: 'Its paired answer should leave with the question.' }],
    [{ role: 'user', content: 'This middle question should also fall out of the model window.' },
      { role: 'assistant', content: 'Its paired answer should also leave with the question.' }],
    latest,
  ]) {
    for (const { role, content } of exchange) {
      client.send({ type: 'conversation.item.create', item: {
        type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: content }],
      } });
    }
  }
  client.send(create);
  await vi.waitFor(() => {
    expect(client.events.find(event => event.type === 'error')).toBeUndefined();
    expect(f.requests[0]?.messages).toEqual(latest);
  });
  const clear = { type: 'output_audio_buffer.clear' };
  for (let i = 0; i < 3; i++) client.send(clear);
  await vi.waitFor(() => expect(client.events.filter(event => event.type === 'output_audio_buffer.cleared')).toHaveLength(3));
  client.send(clear);
  expect((await client.event('error')).error.code).toBe('voice_message_rate_limit');
  expect(await client.closed).toBe(1008);
});

it.each([
  { limits: { maxContextBytes: 200 }, closeCode: 1008, errorCode: 'voice_context_limit' },
  { limits: { maxPayloadBytes: 200 }, closeCode: 1009, errorCode: undefined },
])('bounds a single queued text item ($closeCode)', async ({ limits, closeCode, errorCode }) => {
  const f = await fixture(10_000, false, limits);
  const client = f.connect();
  await client.event('session.created');
  client.send({ type: 'conversation.item.create', item: {
    type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a'.repeat(201) }],
  } });
  if (errorCode) expect((await client.event('error')).error.code).toBe(errorCode);
  expect(await client.closed).toBe(closeCode);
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

it.each([false, true])('enforces cumulative provider token budgets and fails closed on absent usage (%s)', async omitUsage => {
  const initialUsage = { inputTokens: 10, outputTokens: 4, cachedInputTokens: 2, sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false };
  const f = await fixture(10_000, false, {}, false, { maxTokens: 29 }, initialUsage, omitUsage, { allowReconnect: true });
  const client = f.connect();
  const close = once(client.ws, 'close');
  const cause = omitUsage ? 'voice_provider_usage_unavailable' : 'voice_provider_token_limit';
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  expect((await client.event('error')).error.code).toBe(cause);
  expect(await close).toEqual([1008, Buffer.from(cause)]);
  expect(f.requests[0]?.max_tokens).toBe(5);
  await vi.waitFor(() => expect(f.closedLeases).toHaveLength(1));
  expect(f.closedLeases[0]?.providerUsage).toMatchObject(omitUsage
    ? { ...initialUsage, ttsCharacters: 15, llmUsageIncomplete: true }
    : { inputTokens: 20, outputTokens: 9, cachedInputTokens: 4, llmUsageIncomplete: false });
  const reconnected = f.connect();
  const reconnectedClose = once(reconnected.ws, 'close');
  expect((await reconnected.event('error')).error.code).toBe(cause);
  expect(await reconnectedClose).toEqual([1008, Buffer.from(cause)]);
  expect(f.requests).toHaveLength(1);
});

it('completes a reply without provider usage when no budget is set and attests incomplete usage', async () => {
  const maxLlmOutputTokens = 1024;
  const f = await fixture(10_000, false, { maxLlmOutputTokens }, false, undefined, undefined, true, { allowReconnect: true });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta');
  f.release();
  expect((await client.event('response.done')).response.status).toBe('completed');
  expect(client.events.filter(event => event.type === 'error')).toEqual([]);
  client.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[0]?.providerUsage).toMatchObject({
    inputTokens: 0, outputTokens: 0, llmUsageIncomplete: true,
  }));

  const reconnected = f.connect();
  await reconnected.event('session.created');
  reconnected.send(user);
  reconnected.send(create);
  await reconnected.event('response.output_audio.delta');
  expect(f.requests).toHaveLength(2);
  reconnected.ws.close();
  await vi.waitFor(() => expect(f.closedLeases[1]?.providerUsage).toMatchObject({
    inputTokens: 0, outputTokens: 0, llmUsageIncomplete: true,
    interruptedOutputTokens: maxLlmOutputTokens,
  }));
  expect(f.closedLeases[1]?.providerUsage?.interruptedInputTokens).toBeGreaterThan(0);
});

it('refuses exhausted or incomplete usage after reconnect without another provider request', async () => {
  for (const llmUsageIncomplete of [false, true]) {
    const f = await fixture(10_000, false, {}, false, { maxTokens: 15 }, {
      inputTokens: 10, outputTokens: 3, cachedInputTokens: 0, interruptedOutputTokens: 2,
      sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete,
    });
    const client = f.connect();
    expect((await client.event('error')).error.code).toBe(llmUsageIncomplete ? 'voice_provider_usage_unavailable' : 'voice_provider_token_limit');
    expect(await client.closed).toBe(1008);
    expect(f.requests).toHaveLength(0);
  }
});

it('counts STT bytes and TTS characters toward an explicitly priced dollar ceiling', async () => {
  const prices = { inputPerMillionTokens: 0, outputPerMillionTokens: 0, cachedInputPerMillionTokens: 0,
    sttPerMinute: 60, ttsPerMillionCharacters: 1_000_000 };
  const f = await fixture(10_000, false, {}, false, { maxDollars: 0.05, prices });
  const client = f.connect();
  await client.event('session.created');
  client.send(append);
  expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(0);
  const speech = await fixture(10_000, false, {}, false, { maxDollars: 2, prices });
  const second = speech.connect();
  await second.event('session.created');
  second.send(user);
  second.send(create);
  expect((await second.event('error')).error.code).toBe('voice_provider_dollar_limit');
  expect(await second.closed).toBe(1008);
  expect(speech.synthesis).toEqual([]);
});

it('prices cached input separately and accumulates LLM cost across turns', async () => {
  const f = await fixture(10_000, false, {}, false, { maxDollars: 1.9, prices: {
    inputPerMillionTokens: 100_000, outputPerMillionTokens: 200_000, cachedInputPerMillionTokens: 10_000,
    sttPerMinute: 0, ttsPerMillionCharacters: 0,
  } });
  const client = f.connect();
  await client.event('session.created');
  client.send(user);
  client.send(create);
  const first = await client.event('response.output_audio.delta');
  f.release();
  expect((await client.event('response.done')).response.status).toBe('completed');
  client.send(user);
  client.send(create);
  await client.event('response.output_audio.delta', event => event.response_id !== first.response_id);
  f.release();
  expect((await client.event('error')).error.code).toBe('voice_provider_dollar_limit');
  expect(await client.closed).toBe(1008);
  expect(f.requests).toHaveLength(2);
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
