/** Account and plugin hosts have no bound Session; their labels are not selectors. */
export function readCliActionBoundSessionId(value: string): string | null {
  const sessionId = value.trim();
  return sessionId && sessionId !== 'cli-global' && sessionId !== 'plugin-global' ? sessionId : null;
}
