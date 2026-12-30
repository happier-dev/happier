export function isMcpOAuthInvalidClientError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause.name === 'InvalidClientError') return true;
  return ('code' in cause && cause.code === 'invalid_client') || ('errorCode' in cause && cause.errorCode === 'invalid_client');
}
