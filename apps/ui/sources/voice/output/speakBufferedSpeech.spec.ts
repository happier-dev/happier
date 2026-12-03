import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWebAudioBoundary } from '@/dev/testkit/harness/webAudio';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

// Three sentences, grouped into three requests by the small read-aloud chunk size.
const text = 'First sentence here. Second sentence follows it. Third sentence ends.';
const chunkChars = 32;

let audio: ReturnType<typeof createWebAudioBoundary>;
beforeEach(() => {
  vi.resetModules();
  audio = createWebAudioBoundary();
  audio.holdPlayback();
  vi.stubGlobal('AudioContext', audio.AudioContext);
});
afterEach(() => { vi.unstubAllGlobals(); });

// The provider network request is the boundary: `fetchAudio` is injected by each provider.
function createFetchAudio() {
  const inputs: string[] = [];
  const signals: AbortSignal[] = [];
  const fetchAudio = vi.fn((input: string, signal: AbortSignal) => {
    inputs.push(input);
    signals.push(signal);
    return Promise.resolve(new TextEncoder().encode(input).buffer as ArrayBuffer);
  });
  return { fetchAudio, inputs, signals };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('speakBufferedSpeech', () => {
  it('requests the next piece while the current one is playing, one piece ahead', async () => {
    const { fetchAudio, inputs } = createFetchAudio();
    const { speakBufferedSpeech } = await import('./speakBufferedSpeech');

    const done = speakBufferedSpeech({ input: text, format: 'mp3', readAloudChunkChars: chunkChars, registerPlaybackStopper: () => () => {}, fetchAudio });
    await settle();

    expect(audio.sources).toHaveLength(1);
    expect(audio.sources[0]?.started).toBe(true);
    // The first piece is still playing, so only one more request may be in flight.
    expect(inputs).toHaveLength(2);

    audio.sources[0]!.finish();
    await settle();
    expect(audio.sources).toHaveLength(2);
    expect(inputs).toHaveLength(3);

    audio.sources[1]!.finish();
    await settle();
    audio.sources[2]!.finish();
    await done;
    expect(inputs.join(' ')).toBe(text);
  });

  // The first request resolves; every later one stays pending until its signal aborts.
  function createFetchAudioWithPendingRest() {
    const signals: AbortSignal[] = [];
    const fetchAudio = vi.fn((input: string, signal: AbortSignal) => {
      signals.push(signal);
      if (signals.length === 1) return Promise.resolve(new TextEncoder().encode(input).buffer as ArrayBuffer);
      return new Promise<ArrayBuffer>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });
    return { fetchAudio, signals };
  }

  it('stops without failing, and cancels the next piece, when stopped while it is still being fetched', async () => {
    const { fetchAudio, signals } = createFetchAudioWithPendingRest();
    let stop: (() => void) | null = null;
    const { speakBufferedSpeech } = await import('./speakBufferedSpeech');

    const done = speakBufferedSpeech({
      input: text,
      format: 'mp3',
      readAloudChunkChars: chunkChars,
      registerPlaybackStopper: (stopper) => { stop = stopper; return () => {}; },
      fetchAudio,
    });
    await settle();
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    stop!();

    await expect(done).resolves.toBeUndefined();
    expect(signals[1]!.aborted).toBe(true);
    expect(audio.sources).toHaveLength(1);
  });

  it('cancels the next piece when playback of the current one fails, and reports the playback error', async () => {
    const { fetchAudio, signals } = createFetchAudioWithPendingRest();
    class FailingDecodeAudioContext extends audio.AudioContext {
      override async decodeAudioData(): Promise<never> { throw new Error('decode_failed'); }
    }
    vi.stubGlobal('AudioContext', FailingDecodeAudioContext);
    const { speakBufferedSpeech } = await import('./speakBufferedSpeech');

    await expect(
      speakBufferedSpeech({ input: text, format: 'mp3', readAloudChunkChars: chunkChars, registerPlaybackStopper: () => () => {}, fetchAudio }),
    ).rejects.toThrow('decode_failed');
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(true);
  });

  it('reports a failed next piece only after the current one has played', async () => {
    let calls = 0;
    const fetchAudio = vi.fn((input: string) => (
      ++calls === 2 ? Promise.reject(new Error('tts_failed:500')) : Promise.resolve(new TextEncoder().encode(input).buffer as ArrayBuffer)
    ));
    const { speakBufferedSpeech } = await import('./speakBufferedSpeech');

    let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
    const done = speakBufferedSpeech({ input: text, format: 'mp3', readAloudChunkChars: chunkChars, registerPlaybackStopper: () => () => {}, fetchAudio })
      .then(() => { outcome = 'resolved'; }, (error: Error) => { outcome = 'rejected'; return error; });
    await settle();
    expect(audio.sources[0]?.started).toBe(true);
    expect(outcome).toBe('pending');

    audio.sources[0]!.finish();
    await expect(done).resolves.toMatchObject({ message: 'tts_failed:500' });
    expect(outcome).toBe('rejected');
  });
});
