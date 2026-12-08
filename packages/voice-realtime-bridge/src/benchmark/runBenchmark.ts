import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  createCartesiaTts, createDeepgramStt, createOpenAiCompatibleLlm, createOpenAiTts, type Llm, type Stt, type Tts,
} from '../index.js';
import { record } from '../adapters.js';
import { corpus, expectedTools, terms } from './corpus.js';
import { gates, runCorpus } from './measure.js';

type Scenario = typeof corpus[number];
function deterministicProviders(scenario: Scenario, barge: boolean) {
  const stt: Stt = emit => ({
    append: () => emit({ type: 'start' }),
    commit: () => emit({ type: 'final', text: scenario.text }),
    close: () => {},
  });
  const llm: Llm = async function* (messages) {
    const requested = barge ? undefined : expectedTools[scenario.id];
    if (requested && !messages.some(item => item.role === 'tool')) {
      yield { calls: requested.map(name => ({ id: name, type: 'function', function: { name, arguments: '{}' } })) };
    } else {
      yield { text: 'Here is the first sentence. ' };
      yield { text: 'This is the spoken confirmation.' };
    }
  };
  const tts: Tts = async function* () { yield Buffer.alloc(48_000); };
  return { stt, llm, tts: { synthesize: tts } };
}

function monoPcm24k(wav: Buffer) {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('benchmark_invalid_wav');
  }
  let rate = 0;
  let audio: Buffer | undefined;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const kind = wav.toString('ascii', offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    offset += 8;
    if (length > wav.length - offset) throw new Error('benchmark_invalid_wav');
    if (kind === 'fmt ' && length >= 16) {
      if (wav.readUInt16LE(offset) !== 1 || wav.readUInt16LE(offset + 2) !== 1 || wav.readUInt16LE(offset + 14) !== 16) {
        throw new Error('benchmark_wav_must_be_mono_pcm16');
      }
      rate = wav.readUInt32LE(offset + 4);
    } else if (kind === 'data') audio = wav.subarray(offset, offset + length);
    offset += length + length % 2;
  }
  if (!audio?.length || audio.length % 2 || (rate !== 16_000 && rate !== 24_000)) throw new Error('benchmark_invalid_wav_sample_rate');
  if (rate === 24_000) return audio;
  const samples = audio.length / 2;
  const output = Buffer.alloc(Math.floor(samples * 1.5) * 2);
  for (let i = 0; i < output.length / 2; i++) {
    const position = i * 2 / 3;
    const left = Math.floor(position);
    const a = audio.readInt16LE(2 * left);
    const b = audio.readInt16LE(2 * Math.min(left + 1, samples - 1));
    output.writeInt16LE(Math.round(a + (b - a) * (position - left)), i * 2);
  }
  return output;
}

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error('benchmark_requires_' + name);
  return value;
};
function positiveInteger(value: string) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('benchmark_expected_positive_integer');
  return number;
}
function dollars(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('benchmark_expected_usd_amount');
  return value;
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, 'wav-dir': { type: 'string' }, llm: { type: 'string', default: 'openai' },
    tts: { type: 'string', default: 'openai' }, concurrency: { type: 'string', default: '1' },
    rounds: { type: 'string', default: '1' }, 'scenario-timeout-ms': { type: 'string', default: '60000' },
    'cpu-bandwidth-usd-hour': { type: 'string' }, 'invoice-json': { type: 'string' }, 'report-json': { type: 'string' },
  } });
  if (values['invoice-json'] || values['report-json']) {
    if (values.live || !values['invoice-json'] || !values['report-json']) throw new Error('benchmark_requires_invoice_and_completed_report');
    const report = JSON.parse(await readFile(values['report-json'], 'utf8')) as Awaited<ReturnType<typeof runCorpus>> & { mode?: string };
    if (report.mode !== 'live' || !Number.isFinite(report.sessionMinutes) || report.sessionMinutes <= 0 ||
      !Array.isArray(report.failures) || report.failures.length) throw new Error('benchmark_requires_complete_live_report');
    const invoice = record(JSON.parse(await readFile(values['invoice-json'], 'utf8')));
    const perMinute = (key: string) => dollars(invoice[key]) / report.sessionMinutes;
    const cost = { stt: perMinute('stt'), llm: perMinute('llm'), tts: perMinute('tts'), cpuBandwidth: perMinute('cpuBandwidth') };
    const total = Object.values(cost).reduce((sum, value) => sum + value, 0);
    return { ...report, costsPerMinute: { ...cost, total, source: 'invoice' },
      gateResult: { ...report.gateResult, cost: total <= gates.allInUsdPerMinute ? 'pass' : 'pause' } };
  }
  const concurrency = positiveInteger(values.concurrency);
  const rounds = positiveInteger(values.rounds);
  const timeoutMs = positiveInteger(values['scenario-timeout-ms']);
  if (!values.live) {
    const report = await runCorpus({ audio: new Map(corpus.map(item => [item.id, Buffer.alloc(4800)])), providers: deterministicProviders,
      realtime: false, concurrency, rounds, timeoutMs });
    return { mode: 'deterministic', ...report };
  }

  if (!values['wav-dir']) throw new Error('benchmark_requires_wav_dir');
  if (values.llm !== 'openai' && values.llm !== 'gemini') throw new Error('benchmark_invalid_llm_selection');
  if (values.tts !== 'openai' && values.tts !== 'cartesia') throw new Error('benchmark_invalid_tts_selection');
  const gemini = values.llm === 'gemini';
  const cartesia = values.tts === 'cartesia';
  const stt = createDeepgramStt({ apiKey: env('DEEPGRAM_API_KEY'), keyterms: terms });
  const llm = createOpenAiCompatibleLlm({
    url: gemini ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' : 'https://api.openai.com/v1/chat/completions',
    model: gemini ? 'gemini-3.5-flash-lite' : 'gpt-4.1-mini', apiKey: env(gemini ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY'), includeUsage: true,
  });
  const ttsKey = env(cartesia ? 'CARTESIA_API_KEY' : 'OPENAI_API_KEY');
  const voice = cartesia ? env('CARTESIA_VOICE_ID') : 'alloy';
  const createTts = () => cartesia
    ? createCartesiaTts({ apiKey: ttsKey, voiceId: voice })
    : { synthesize: createOpenAiTts({ apiKey: ttsKey, voice }) };

  // Validate all input and expense configuration before opening a single provider connection.
  const path = values['wav-dir'];
  const audio = new Map(await Promise.all(corpus.map(async ({ id }) =>
    [id, monoPcm24k(await readFile(join(path, String(id).padStart(2, '0') + '.wav')))] as const)));
  const cpu = values['cpu-bandwidth-usd-hour'] === undefined ? undefined : dollars(Number(values['cpu-bandwidth-usd-hour']));
  const report = await runCorpus({ audio, providers: () => ({ stt, llm, tts: createTts() }), realtime: true, concurrency, rounds, timeoutMs,
    ...(cpu === undefined ? {} : {
      // Rate assumptions from PLAN.md r2. Only explicit invoice totals can pass the measured cost gate.
      estimateCost: (usage, elapsedMinutes) => ({
        stt: usage.audioInputMs / 60_000 * 0.0092,
        llm: (usage.input * (gemini ? 0.10 : 0.40) + usage.output * (gemini ? 0.40 : 1.60)
          - usage.cached * (gemini ? 0 : 0.30)) / 1_000_000,
        tts: cartesia ? usage.ttsChars / 1000 * 0.0374 : usage.ttsAudioMs / 60_000 * 0.015,
        cpuBandwidth: cpu * elapsedMinutes / 60,
      }),
    }),
  });
  return { mode: 'live', providers: { stt: 'deepgram', llm: values.llm, tts: values.tts }, ...report };
}

main().then(result => {
  console.log(JSON.stringify(result, null, 2));
  if (result.failures.length || result.quality.tools.correct !== result.quality.tools.total ||
    Object.values(result.gateResult).includes('pause')) process.exitCode = 1;
}).catch(error => {
  console.error(error instanceof Error && error.message.startsWith('benchmark_') ? error.message : 'benchmark_input_or_runtime_failed');
  process.exitCode = 1;
});
