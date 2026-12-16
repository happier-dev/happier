export function isPidAliveBySignal(pid: number, onProbeFailure?: () => void): boolean;

export type ProcessTreeTerminationResult = Readonly<{ rootObservedAlive: boolean }>;

export function listProcessAncestry(signal?: AbortSignal): Promise<ReadonlyArray<Readonly<{ pid: number; ppid: number }>>>;

export function killProcessTree(
  proc: Readonly<{ pid?: number; exitCode?: number | null; signalCode?: NodeJS.Signals | null }>,
  opts?: Readonly<{ graceMs?: number }>,
  enumerate?: typeof listProcessAncestry,
): Promise<ProcessTreeTerminationResult>;
