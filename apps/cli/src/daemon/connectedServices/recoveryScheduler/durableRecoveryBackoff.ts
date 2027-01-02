export function resolveDurableRecoveryBackoffDelayMs(baseMs: number, attemptCount: number): number {
  return baseMs * (2 ** attemptCount);
}
