import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createVoiceRealtimeProvidersFromEnv } from '../serve.js';
import { corpus, expectedTools } from './corpus.js';
import { estimateBenchmarkModelCost, runCorpus } from './measure.js';

it.each([true, false])('prices final usage only when the benchmark measures recordings (realtime: %s)', async realtime => {
  let requests = 0;
  let scenarioId = 0;
  let barge = false;
  const fetchProvider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toContain('/models/gemini-3.5-flash-lite:streamGenerateContent');
    requests++;
    const request = JSON.parse(String(init?.body));
    const tools = barge ? undefined : expectedTools[scenarioId];
    const responses = request.contents.flatMap((item: { parts: Array<{ functionResponse?: { name: string } }> }) =>
      item.parts.flatMap(part => part.functionResponse ? [part.functionResponse] : []));
    if (responses.length) expect(responses.map((response: { name: string }) => response.name).sort()).toEqual([...tools!].sort());
    const parts = tools && !responses.length
      ? tools.map(name => ({ functionCall: { id: name, name, args: {} } }))
      : [{ text: 'Here is the first sentence. This is the spoken confirmation.' }];
    return new Response([
      { usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2, cachedContentTokenCount: 3 } },
      { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, cachedContentTokenCount: 3 } },
    ].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
  });
  try {
    const { llm, model, ttsProvider, nativeGemini } = createVoiceRealtimeProvidersFromEnv({
      DEEPGRAM_API_KEY: 'fixture', GEMINI_API_KEY: 'fixture', CARTESIA_API_KEY: 'fixture',
    });
    expect(ttsProvider).toBe('cartesia');
    expect(nativeGemini).toBe(true);
    const report = await runCorpus({
      audio: new Map(corpus.map(item => [item.id, Buffer.alloc(48, realtime ? 1 : 0)])),
      providers(scenario, interrupt) {
        scenarioId = scenario.id;
        barge = interrupt;
        return {
          llm,
          nativeGemini,
          stt: emit => ({
            append: () => emit({ type: 'start' }),
            commit: () => emit({ type: 'final', text: scenario.text }),
            close() {},
          }),
          tts: { async *synthesize() { yield Buffer.alloc(48_000); } },
        };
      },
      realtime, concurrency: 1, rounds: 1, timeoutMs: 5_000,
      estimateCost: usage => ({ stt: 0, tts: 0, cpuBandwidth: 0, llm: estimateBenchmarkModelCost(model, usage)! }),
    });
    expect(report.failures).toEqual([]);
    expect(requests).toBeGreaterThan(corpus.length);
    expect(report.usage).toMatchObject({ input: requests * 20, output: requests * 8, cached: requests * 3 });
    if (realtime) {
      expect(report.costsPerMinute!.llm * report.sessionMinutes)
        .toBeCloseTo(requests * (17 * 0.30 + 8 * 2.50 + 3 * 0.03) / 1_000_000, 10);
    } else {
      expect(report.costsPerMinute).toBeUndefined();
      expect(report.gateResult.cost).toBe('unverified');
    }
  } finally {
    fetchProvider.mockRestore();
  }
}, 10_000);

it('refuses to reconcile an invoice when a saved report contains no measured corpus audio', async () => {
  const directory = await mkdtemp(join(tmpdir(), '343-voice-benchmark-'));
  const report = join(directory, 'report.json');
  const invoice = join(directory, 'invoice.json');
  try {
    await Promise.all([
      writeFile(report, JSON.stringify({ mode: 'live', sessionMinutes: 10, failures: [], gateResult: { cost: 'unverified' },
        usage: { audioInputMs: 0, ttsAudioMs: 0 } })),
      writeFile(invoice, JSON.stringify({ stt: 0.01, llm: 0.02, tts: 0.03, cpuBandwidth: 0.01 })),
    ]);
    const launcher = fileURLToPath(new URL('../../../cli-common/registerSourceRuntime.mjs', import.meta.url));
    const cli = fileURLToPath(new URL('./runBenchmark.ts', import.meta.url));
    await expect(promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', launcher, cli, '--report-json', report, '--invoice-json', invoice,
    ])).rejects.toMatchObject({ code: 1, stderr: 'benchmark_requires_complete_live_report\n', stdout: '' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
