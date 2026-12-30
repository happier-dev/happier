export function vitestDurationKey(file: string, root?: string): string;
export function loadVitestFileDurations(file: string): Map<string, number>;
export function partitionVitestFilesIntoShards(
  files: Iterable<string> | null | undefined,
  shardCount: number,
  weights?: ReadonlyMap<string, number>,
  root?: string,
): string[][];
