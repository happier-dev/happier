export const defaultVoiceBridgeLimits = {
  maxPayloadBytes: 256 * 1024,
  maxContextBytes: 256 * 1024,
  maxAudioBytesPerSecond: 96 * 1024,
  maxBufferedAudioBytes: 48_000 * 120,
  maxMessagesPerSecond: 60,
  maxLlmOutputTokens: 1024,
  maxTtsCharsPerTurn: undefined as number | undefined,
  maxConcurrentSessions: 200,
  maxSocketBufferedBytes: 2 * 1024 * 1024,
};

export type VoiceBridgeLimits = typeof defaultVoiceBridgeLimits;

export const conversationPcmSampleRate = 24_000;
export const conversationPcmBytesPerSecond = conversationPcmSampleRate * 2;

// Gemini 3 image and audio estimates are independent of their encoded byte lengths.
// https://ai.google.dev/gemini-api/docs/media-resolution#token-counts
export const geminiFlashLiteModel = 'gemini-3.5-flash-lite';
export const geminiHighImageResolution = { level: 'MEDIA_RESOLUTION_HIGH', tokens: 1120 } as const;
export const geminiAudioTokensPerSecond = 25;

export function createIngressBudget(perSecond: number) {
  const capacity = perSecond * 2;
  let available = capacity;
  let last = performance.now();
  return (units: number) => {
    const now = performance.now();
    available = Math.min(capacity, available + (now - last) * perSecond / 1000);
    last = now;
    if (units > available) return false;
    available -= units;
    return true;
  };
}
