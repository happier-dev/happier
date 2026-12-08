export function normalizeLiteralFileSystemPath(path: string): string {
  const raw = typeof path === 'string' ? path : '';
  // Only Windows drive and UNC paths use backslashes as separators. POSIX filenames may contain them.
  const isWindowsPath = /^[A-Za-z]:[\\/]/.test(raw) || /^(?:\\\\|\/\/)[^/\\]+[/\\]+[^/\\]/.test(raw);
  const normalized = isWindowsPath ? raw.replace(/\\/g, '/') : raw;
  const stripped = normalized.replace(/\/+$/, '');
  if (stripped === normalized) return normalized;
  if (stripped === '' || /^[A-Za-z]:$/.test(stripped)) return `${stripped}/`;
  return stripped;
}
