/** Only an explicit refusal or an explicit absence of effects permits giving a Take back. */
export function isSessionInputClearlyRefusedV1(outcome: unknown): boolean {
  if (typeof outcome !== 'object' || outcome === null) return false;
  if ('status' in outcome) return outcome.status === 'rejected';
  return (!('ok' in outcome) || outcome.ok === false)
    && 'effectAttempted' in outcome && outcome.effectAttempted === false;
}
