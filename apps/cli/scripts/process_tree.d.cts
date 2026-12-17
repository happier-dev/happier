export function isPidAliveBySignal(pid: number, onProbeFailure?: () => void): boolean;

export type ProcessTreeTerminationResult = Readonly<{ rootObservedAlive: boolean }>;

type ChildProcessRoot = Readonly<{ pid?: number; exitCode?: number | null; signalCode?: NodeJS.Signals | null }>;
type RetainedProcessRoot = Readonly<{ pid: number; processInstanceFingerprint: string }>;
export type ProcessTreeRoot = ChildProcessRoot | RetainedProcessRoot;
export type ProcessTreeOptions = Readonly<{
  graceMs?: number;
  readProcessInstanceFingerprint?: (pid: number) => string | null;
  retainedDescendants?: readonly RetainedProcessRoot[];
  /** Store admitted identities before signaling. Return true when storage awaited a change. */
  retainDescendants?: (descendants: readonly RetainedProcessRoot[]) => Promise<boolean>;
}>;

export function killProcessTree(
  proc: ProcessTreeRoot,
  opts?: ProcessTreeOptions,
  enumerate?: () => Promise<ReadonlyArray<Readonly<{ pid: number; ppid: number }>>>,
): Promise<ProcessTreeTerminationResult>;
