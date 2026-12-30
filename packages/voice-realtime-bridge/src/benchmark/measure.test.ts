import { expect, it, vi } from 'vitest';
import { createVoiceRealtimeProvidersFromEnv } from '../serve.js';
import { corpus, expectedTools } from './corpus.js';
import { estimateBenchmarkModelCost, runCorpus } from './measure.js';

it('counts only the final usage snapshot of each benchmark request', async () => {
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
      audio: new Map(corpus.map(item => [item.id, Buffer.alloc(4800)])),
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
      realtime: false, concurrency: 1, rounds: 1, timeoutMs: 5_000,
      estimateCost: usage => ({ stt: 0, tts: 0, cpuBandwidth: 0, llm: estimateBenchmarkModelCost(model, usage)! }),
    });
    expect(report.failures).toEqual([]);
    expect(requests).toBeGreaterThan(corpus.length);
    expect(report.usage).toMatchObject({ input: requests * 20, output: requests * 8, cached: requests * 3 });
    expect(report.costsPerMinute!.llm * report.sessionMinutes).toBeCloseTo(requests * (17 * 0.30 + 8 * 2.50 + 3 * 0.03) / 1_000_000, 10);
  } finally {
    fetchProvider.mockRestore();
  }
});
