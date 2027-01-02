const segmentsOf = (path: string) => path.trim().split('/').filter(Boolean);

/**
 * The shortest run of trailing folders that tells `path` apart from every other path with the same
 * file name, the way editor tabs do ('' when the name is already unique, or when no folder can
 * separate them).
 */
export function resolveHappierDistinguishingFolders(path: string, otherPaths: readonly string[]): string {
  const own = segmentsOf(path);
  const name = own.pop();
  const folder = own.join('/');
  const rivals = otherPaths.map(segmentsOf).filter((other) => other.pop() === name && other.join('/') !== folder);
  if (rivals.length === 0) return '';
  const tail = (segments: readonly string[], count: number) => segments.slice(Math.max(0, segments.length - count)).join('/');
  for (let count = 1; count <= own.length; count += 1) {
    const candidate = tail(own, count);
    if (rivals.every((rival) => tail(rival, count) !== candidate)) return candidate;
  }
  return folder;
}
