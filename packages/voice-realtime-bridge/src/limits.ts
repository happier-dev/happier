export const defaultVoiceBridgeLimits = {
  maxPayloadBytes: 256 * 1024,
  maxInstructionsBytes: 32 * 1024,
  maxTools: 64,
  maxToolSchemaBytes: 128 * 1024,
  maxUserMessageBytes: 32 * 1024,
  maxToolResultBytes: 128 * 1024,
  maxContextBytes: 256 * 1024,
  maxAudioBytesPerSecond: 96 * 1024,
  maxBufferedAudioBytes: 48_000 * 120,
  maxMessagesPerSecond: 60,
  maxTurnsPerSession: 120,
  maxLlmOutputTokens: 1024,
  maxTtsCharsPerTurn: 4000,
  maxConcurrentSessions: 200,
  maxSocketBufferedBytes: 2 * 1024 * 1024,
};

export type VoiceBridgeLimits = typeof defaultVoiceBridgeLimits;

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
