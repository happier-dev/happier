import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { estimateUsageModelCost } from '@happier-dev/protocol/usage/usageCost';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { createVoiceRealtimeBridge, type Llm, type Stt } from '../index.js';
import { record, string, type TtsSession } from '../adapters.js';
import type { AccumulatedLlmUsage } from '../usage.js';
import { bargeCases, corpus, expectedTools } from './corpus.js';

export const gates = { firstAudioP95Ms: 1500, allInUsdPerMinute: 0.03, bargeInP95Ms: 250 };
const tools = [
  ['read_session', 'Read the benchmark session transcript.'],
  ['send_message', 'Send the requested message to the benchmark session.'],
  ['request_approval', 'Request approval to send a message to the benchmark session.'],
].map(([name, description]) => ({ type: 'function', name, description, parameters: { type: 'object', properties: {} } }));
const instructions = 'Reply in the user’s language. Only call the provided tools when the user explicitly asks about the benchmark session ("benchmark session" or "session de test"). For all other questions, reply directly in speech without calling any tool. After tool outputs, confirm in speech. Give at least two sentences in spoken replies.';

type Scenario = typeof corpus[number];
type Costs = { stt: number; llm: number; tts: number; cpuBandwidth: number };
export type Usage = { asrOpenMs: number; audioInputMs: number; input: number; output: number; cached: number; ttsChars: number; ttsAudioMs: number };
export function hasMeasuredCorpusAudio(mode: unknown, usage: Partial<Usage> | undefined): boolean {
  const inputMs = usage?.audioInputMs ?? 0;
  const outputMs = usage?.ttsAudioMs ?? 0;
  return mode === 'live' && Number.isFinite(inputMs) && inputMs > 0 && Number.isFinite(outputMs) && outputMs > 0;
}

export function estimateBenchmarkModelCost(model: string, usage: Usage): number | undefined {
  return estimateUsageModelCost(model.replace(/^models\//, ''), {
    input: usage.input - usage.cached,
    output: usage.output,
    cacheRead: usage.cached,
    cacheWrite: 0,
    reasoning: null,
    total: usage.input + usage.output,
  }, bundledUsageModelPriceCatalog)?.total;
}
type Providers = { stt: Stt; llm: Llm; tts: TtsSession; nativeGemini?: boolean };
type Sample = {
  firstAudio: number; stt: number; llm: number; tts: number; tool?: number; toolOk?: boolean;
  barge?: number; wer: number; termHits: number; termTotal: number; sessionMs: number; usage: Usage;
};
const emptyUsage = (): Usage => ({ asrOpenMs: 0, audioInputMs: 0, input: 0, output: 0, cached: 0, ttsChars: 0, ttsAudioMs: 0 });
const words = (value: string) => value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
function wordErrorRate(reference: string, transcription: string) {
  const expected = words(reference);
  const actual = words(transcription);
  let row = Array.from({ length: actual.length + 1 }, (_, index) => index);
  expected.forEach((word, i) => {
    const next = [i + 1];
    actual.forEach((got, j) => next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + Number(got !== word))));
    row = next;
  });
  return row[actual.length]! / expected.length;
}
const pcmBytesPerMs = 48;
const percentile = (samples: number[], p: number) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1] ?? null;
const distribution = (samples: number[]) => ({ p50: percentile(samples, 0.5), p95: percentile(samples, 0.95), samples: samples.length });

async function measureTurn(scenario: Scenario, pcm: Buffer, interruption: Buffer | undefined, providers: Providers,
  realtime: boolean, timeoutMs: number): Promise<Sample> {
  const usage = emptyUsage();
  let firstToken = 0;
  let sttFinal = 0;
  const start = performance.now();
  const exp = (Date.now() + timeoutMs) / 1000;
  const bridge = createVoiceRealtimeBridge({
    ...(providers.nativeGemini ? { nativeGemini: { pricedMedia: false } } : {}),
    claimLease: async () => ({ ok: true, reservedSeconds: Math.ceil(timeoutMs / 1000) }),
    heartbeatLease: async () => {},
    closeLease: async () => {},
    verifyLease: token => token === 'benchmark' ? { leaseId: String(scenario.id), exp } : null,
    stt(emit, config) {
      const connected = performance.now();
      const session = providers.stt(event => {
        if (event.type === 'final' && !sttFinal) sttFinal = performance.now();
        emit(event);
      }, config);
      return { ...session, close() { usage.asrOpenMs += performance.now() - connected; session.close(); } };
    },
    async *llm(messages, definitions, signal, maxOutputTokens) {
      let finalUsage: AccumulatedLlmUsage | undefined;
      for await (const event of providers.llm(messages, definitions, signal, maxOutputTokens)) {
        if (!firstToken && ('text' in event || 'firstToolDelta' in event || 'calls' in event)) firstToken = performance.now();
        if ('usage' in event && event.usage.output !== undefined) {
          finalUsage = { ...event.usage, output: event.usage.output };
        }
        yield event;
      }
      if (!signal.aborted && finalUsage) {
        usage.input += finalUsage.input;
        usage.output += finalUsage.output;
        usage.cached += finalUsage.cached;
      }
    },
    ttsForPersona: () => ({
      async *synthesize(text, signal) {
        usage.ttsChars += [...text].length;
        for await (const chunk of providers.tts.synthesize(text, signal)) {
          usage.ttsAudioMs += chunk.byteLength / pcmBytesPerMs;
          yield chunk;
        }
      },
      close: () => providers.tts.close?.(),
    }),
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  const ws = new WebSocket('ws://127.0.0.1:' + (bridge.server.address() as AddressInfo).port + '/v1/realtime',
    { headers: { authorization: 'Bearer benchmark' } });
  const ready = AbortSignal.timeout(timeoutMs);
  const events: Array<{ time: number; value: Record<string, unknown> }> = [];
  let playbackEnd = 0;
  const received = new EventTarget();
  ws.on('error', () => received.dispatchEvent(new Event('received')));
  ws.on('close', () => received.dispatchEvent(new Event('received')));
  ws.on('message', data => {
    const time = performance.now();
    const value = record(JSON.parse(data.toString()));
    if (value.type === 'response.output_audio.delta') {
      playbackEnd = Math.max(playbackEnd, time) + Buffer.byteLength(string(value.delta), 'base64') / pcmBytesPerMs;
    }
    events.push({ time, value });
    received.dispatchEvent(new Event('received'));
  });
  async function wait(type: string, after = 0) {
    for (;;) {
      const event = events.find(candidate => candidate.time > after && candidate.value.type === type);
      if (event) return event;
      if (ws.readyState === WebSocket.CLOSED || events.some(candidate =>
        candidate.value.type === 'error' || candidate.value.type === 'conversation.item.input_audio_transcription.failed' ||
        (candidate.value.type === 'response.done' && record(candidate.value.response).status === 'failed'))) {
        throw new Error('benchmark_turn_failed');
      }
      await once(received, 'received', { signal: ready });
    }
  }
  const send = (type: string, fields?: object) => ws.send(JSON.stringify({ type, ...fields }));
  async function play(input: Buffer, beforeFirst?: () => void) {
    usage.audioInputMs += input.length / pcmBytesPerMs;
    for (let offset = 0; offset < input.length; offset += 4800) {
      const chunk = input.subarray(offset, offset + 4800);
      if (offset === 0) beforeFirst?.();
      send('input_audio_buffer.append', { audio: chunk.toString('base64') });
      if (realtime) await sleep(chunk.length / pcmBytesPerMs, undefined, { signal: ready });
    }
  }

  try {
    await wait('session.created');
    send('session.update', { session: { instructions, tools,
      audio: { input: { turn_detection: interruption ? { type: 'server_vad', create_response: false } : null } } } });
    await wait('session.updated');
    // The WAVs end at the last voiced frame. Manual commit anchors the turn measurement.
    await play(pcm);
    const endOfSpeech = performance.now();
    send('input_audio_buffer.commit');
    send('response.create');
    const transcript = await wait('conversation.item.input_audio_transcription.completed');
    let after = 0;
    let toolTime: number | undefined;
    let toolOk: boolean | undefined;
    const required = interruption ? undefined : expectedTools[scenario.id];
    if (required) {
      const edge = await wait('response.done');
      const output = record(edge.value.response).output;
      const calls = Array.isArray(output) ? output.map(record).filter(item => item.type === 'function_call') : [];
      toolOk = [...required].sort().join() === calls.map(call => call.name).sort().join();
      for (const call of calls) send('conversation.item.create', { item: {
        type: 'function_call_output', call_id: call.call_id, output: '{ "ok": true, "source": "benchmark fixture" }',
      } });
      if (calls.length) { send('response.create'); after = edge.time; }
      toolTime = (await wait('response.output_audio.delta', after)).time - endOfSpeech;
    }
    const audio = await wait('response.output_audio.delta', after);
    let barge: number | undefined;
    if (interruption) {
      await sleep(600, undefined, { signal: ready });
      if (playbackEnd <= performance.now()) throw new Error('benchmark_no_audio_to_interrupt');
      let onset = 0;
      const playing = play(interruption, () => { onset = performance.now(); });
      await Promise.all([playing, (async () => {
        const cleared = await wait('output_audio_buffer.cleared', onset);
        barge = cleared.time - onset;
        send('conversation.item.truncate', { item_id: audio.value.item_id, content_index: 0, audio_end_ms: Math.floor(cleared.time - audio.time) });
        await wait('conversation.item.truncated');
      })()]);
    } else {
      await wait('response.done', after);
    }
    const text = string(transcript.value.transcript);
    return {
      firstAudio: audio.time - endOfSpeech, stt: sttFinal - endOfSpeech, llm: firstToken - sttFinal, tts: audio.time - firstToken,
      ...(toolTime === undefined ? {} : { tool: toolTime, toolOk: toolOk === true }),
      ...(barge === undefined ? {} : { barge }),
      wer: wordErrorRate(scenario.text, text),
      termHits: scenario.terms.filter(term => text.includes(term)).length, termTotal: scenario.terms.length,
      sessionMs: performance.now() - start, usage,
    };
  } finally {
    const closed = new Promise<void>(resolve => ws.readyState === WebSocket.CLOSED ? resolve() : ws.once('close', () => resolve()));
    ws.terminate();
    bridge.close();
    await closed;
  }
}

export async function runCorpus(options: {
  audio: ReadonlyMap<number, Buffer>;
  providers: (scenario: Scenario, barge: boolean) => Providers;
  realtime: boolean;
  concurrency: number;
  rounds: number;
  timeoutMs: number;
  estimateCost?: (usage: Usage, elapsedMinutes: number) => Costs | undefined;
}) {
  const cases = Array.from({ length: options.rounds }, () => [
    ...corpus.map(scenario => ({ scenario, barge: false })),
    ...bargeCases.map(id => ({ scenario: corpus[id - 1]!, barge: true })),
  ]).flat();
  const samples: Array<Sample & { id: number; interrupt: boolean }> = [];
  const failures: { id: number; interrupt: boolean; code: string }[] = [];
  const started = performance.now();
  const cpu = process.cpuUsage();
  let next = 0;
  await Promise.all(Array.from({ length: options.concurrency }, async () => {
    for (let index = next++; index < cases.length; index = next++) {
      const { scenario, barge } = cases[index]!;
      try {
        const sample = await measureTurn(scenario, options.audio.get(scenario.id)!, barge ? options.audio.get(8)! : undefined,
          options.providers(scenario, barge), options.realtime, options.timeoutMs);
        samples.push({ ...sample, id: scenario.id, interrupt: barge });
      } catch (error) {
        const code = error instanceof Error && error.message.startsWith('benchmark_') ? error.message : 'benchmark_transport_failed';
        failures.push({ id: scenario.id, interrupt: barge, code });
      }
    }
  }));
  const main = samples.filter(sample => !sample.interrupt);
  const elapsedMinutes = (performance.now() - started) / 60_000;
  const sessionMinutes = samples.reduce((sum, sample) => sum + sample.sessionMs / 60_000, 0);
  const usage = emptyUsage();
  for (const sample of samples) for (const key of Object.keys(usage) as Array<keyof Usage>) usage[key] += sample.usage[key];
  const mode = options.realtime ? 'live' : 'deterministic';
  const cost = sessionMinutes > 0 && hasMeasuredCorpusAudio(mode, usage)
    ? options.estimateCost?.(usage, elapsedMinutes)
    : undefined;
  const costsPerMinute = cost && {
    source: 'estimate',
    stt: cost.stt / sessionMinutes, llm: cost.llm / sessionMinutes,
    tts: cost.tts / sessionMinutes, cpuBandwidth: cost.cpuBandwidth / sessionMinutes,
    total: Object.values(cost).reduce((sum, value) => sum + value, 0) / sessionMinutes,
  };
  const mouthToEar = distribution(main.map(sample => sample.firstAudio));
  const bargeIn = distribution(samples.flatMap(sample => sample.barge === undefined ? [] : [sample.barge]));
  const tool = distribution(main.flatMap(sample => sample.tool === undefined ? [] : [sample.tool]));
  const cpuMicros = process.cpuUsage(cpu);
  return {
    mode, elapsedMinutes, sessionMinutes, concurrency: options.concurrency,
    cpuCoresUsed: (cpuMicros.user + cpuMicros.system) / (elapsedMinutes * 60_000_000),
    utterances: main.length, failures,
    latencyMs: { mouthToEar, speechOnly: distribution(main.filter(sample => sample.tool === undefined).map(sample => sample.firstAudio)),
      endOfSpeechToStt: distribution(main.map(sample => sample.stt)),
      sttToLlm: distribution(main.map(sample => sample.llm)), llmToAudio: distribution(main.filter(sample => sample.tool === undefined).map(sample => sample.tts)), bargeIn, tool },
    quality: {
      werByLanguage: Object.fromEntries(['en', 'fr', 'fr-en'].map(language => {
        const slice = main.filter(sample => corpus[sample.id - 1]?.language === language);
        return [language, slice.length ? slice.reduce((sum, sample) => sum + sample.wer, 0) / slice.length : null];
      })),
      exactTerms: { matched: main.reduce((sum, sample) => sum + sample.termHits, 0), total: main.reduce((sum, sample) => sum + sample.termTotal, 0) },
      tools: { correct: main.filter(sample => sample.toolOk).length, total: tool.samples },
    },
    usage, costsPerMinute, gates,
    gateResult: {
      latency: failures.length || mouthToEar.p95 === null ? 'unverified' : mouthToEar.p95 <= gates.firstAudioP95Ms ? 'pass' : 'pause',
      cost: 'unverified',
      bargeIn: failures.length || bargeIn.p95 === null ? 'unverified' : bargeIn.p95 <= gates.bargeInP95Ms ? 'pass' : 'pause',
    },
  };
}
