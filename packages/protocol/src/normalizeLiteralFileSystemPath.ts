export function isAbsoluteWindowsFileSystemPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^(?:\\\\|\/\/)[^/\\]+[/\\]+[^/\\]/.test(path);
}

export function normalizeLiteralFileSystemPath(path: string): string {
  const raw = typeof path === 'string' ? path : '';
  // Only Windows drive and UNC paths use backslashes as separators. POSIX filenames may contain them.
  const isWindowsPath = isAbsoluteWindowsFileSystemPath(raw);
  const normalized = isWindowsPath ? raw.replace(/\\/g, '/') : raw;
  const stripped = normalized.replace(/\/+$/, '');
  if (stripped === normalized) return normalized;
  if (stripped === '' || /^[A-Za-z]:$/.test(stripped)) return `${stripped}/`;
  return stripped;
}
