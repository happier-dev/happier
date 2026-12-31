export const defaultVoiceBridgeLimits = {
  maxPayloadBytes: 256 * 1024,
  maxContextBytes: 256 * 1024,
  maxAudioBytesPerSecond: 96 * 1024,
  // The longest recording the App keeps and sends again (VOICE_DICTATION_LIMITS.recordedAudioBytes).
  maxBufferedAudioBytes: 8 * 1024 * 1024,
  maxMessagesPerSecond: 60,
  maxLlmOutputTokens: 1024,
  maxTtsCharsPerTurn: undefined as number | undefined,
  maxConcurrentSessions: 200,
  maxSocketBufferedBytes: 2 * 1024 * 1024,
};

export type VoiceBridgeLimits = typeof defaultVoiceBridgeLimits;

// Gemini 3 image token estimates are independent of their encoded byte lengths.
// https://ai.google.dev/gemini-api/docs/media-resolution#token-counts
export const geminiFlashLiteModel = 'gemini-3.5-flash-lite';
export const geminiHighImageResolution = { level: 'MEDIA_RESOLUTION_HIGH', tokens: 1120 } as const;

/** The rate holds over time. A line that stood still may deliver at once what the audio buffer can hold. */
export function createIngressBudget(perSecond: number, limits: Pick<VoiceBridgeLimits, 'maxBufferedAudioBytes'>) {
  const capacity = perSecond * Math.max(2, limits.maxBufferedAudioBytes / 48_000);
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
