export function readProcessInstanceFingerprintSync(
  pid: number,
  options?: Readonly<{
    platform?: NodeJS.Platform;
    spawnSyncImpl?: typeof import('node:child_process').spawnSync;
    readFileSyncImpl?: typeof import('node:fs').readFileSync;
    /** Read `ps` start times in one fixed locale and time zone instead of the caller's. */
    fixedPsEnvironment?: boolean;
  }>,
): string | null;

export function processInstanceFingerprintMatches(expected: unknown, observed: unknown): boolean;
