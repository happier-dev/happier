import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import { createStoppableSpeech } from '@/voice/output/stoppableSpeech';
import { batchSpeechForSynthesis } from '@/voice/output/TtsChunker';
import type { VoicePlaybackStopperRegistrar } from '@/voice/runtime/VoicePlaybackController';

export async function speakBufferedSpeech(opts: {
  input: string;
  format: 'mp3' | 'wav';
  readAloudChunkChars?: number;
  maxInputUtf8Bytes?: number;
  registerPlaybackStopper: VoicePlaybackStopperRegistrar;
  fetchAudio: (input: string, signal: AbortSignal) => Promise<ArrayBuffer>;
}): Promise<void> {
  const speech = createStoppableSpeech(opts.registerPlaybackStopper);
  // Requests are cancelled by a stop and also when this call ends early (for example playback
  // fails), so an unused request does not keep a single-listener server busy.
  const requests = new AbortController();
  const cancelRequests = () => requests.abort();
  speech.signal.addEventListener('abort', cancelRequests);
  try {
    const batches = batchSpeechForSynthesis(opts.input, {
      maxInputUtf8Bytes: opts.maxInputUtf8Bytes,
      grouping: opts.readAloudChunkChars === undefined
        ? undefined
        : { maxChars: opts.readAloudChunkChars, mode: 'early-start' },
    });
    // Providers return a whole audio file per request, so rendering the next piece is what makes
    // the listener wait. Request piece N+1 as soon as piece N's audio has arrived and let it render
    // while piece N plays; at most one request is ahead of playback.
    const request = (input: string) => {
      const pending = opts.fetchAudio(input, requests.signal);
      // A failure is reported when playback reaches this piece, not as an unhandled rejection.
      pending.catch(() => {});
      return pending;
    };
    let upcoming = batches.length > 0 ? request(batches[0]!) : null;
    for (let index = 0; upcoming; index += 1) {
      if (speech.signal.aborted) return;
      const bytes = await upcoming;
      if (speech.signal.aborted) return;
      const nextInput = batches[index + 1];
      upcoming = nextInput === undefined ? null : request(nextInput);
      await playAudioBytesWithStopper({
        bytes,
        format: opts.format,
        registerPlaybackStopper: speech.registerPlayback,
      });
    }
  } catch (error) {
    if (!speech.signal.aborted) throw error;
  } finally {
    speech.signal.removeEventListener('abort', cancelRequests);
    requests.abort();
    speech.dispose();
  }
}
