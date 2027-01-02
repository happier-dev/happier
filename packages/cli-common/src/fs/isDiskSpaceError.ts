const DISK_FULL_MESSAGE = /No space left|\bENOSPC\b|\berrno\s*28\b/iu;

export function isDiskSpaceError(error: unknown): boolean {
  const visited = new Set<object>();
  while (error && typeof error === 'object' && !visited.has(error)) {
    visited.add(error);
    if ('code' in error && error.code === 'ENOSPC') return true;
    if ('message' in error && typeof error.message === 'string' && DISK_FULL_MESSAGE.test(error.message)) return true;
    error = 'cause' in error ? error.cause : undefined;
  }
  return typeof error === 'string' && DISK_FULL_MESSAGE.test(error);
}
