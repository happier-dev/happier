/** Compose lists split at the first "=". A bare name is the same as a null map entry. */
export function composeEnvironmentEntriesV1(value: unknown): Array<[string, unknown]> {
  if (Array.isArray(value)) return value.flatMap(entry => {
    if (typeof entry !== 'string') return [];
    const separator = entry.indexOf('=');
    return [[separator < 0 ? entry : entry.slice(0, separator), separator < 0 ? null : entry.slice(separator + 1)]];
  });
  return value !== null && typeof value === 'object' ? Object.entries(value) : [];
}
