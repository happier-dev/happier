export function isPidAliveBySignal(pid: number, onProbeFailure?: () => void): boolean;

export type ProcessTreeTerminationResult = Readonly<{ rootObservedAlive: boolean }>;

type ChildProcessRoot = Readonly<{ pid?: number; exitCode?: number | null; signalCode?: NodeJS.Signals | null }>;
type RetainedProcessRoot = Readonly<{ pid: number; processInstanceFingerprint: string }>;
export type RetainedProcessDescendant =
  | (RetainedProcessRoot & Readonly<{ ancestryUnverified?: true }>)
  | Readonly<{ pid: number; processInstanceFingerprint: null; ancestryUnverified?: never }>;
export type ProcessTreeRoot = ChildProcessRoot | RetainedProcessRoot;
export type ProcessTreeOptions = Readonly<{
  graceMs?: number;
  readProcessInstanceFingerprint?: (pid: number) => string | null;
  retainedDescendants?: readonly RetainedProcessDescendant[];
  /** Store observed identities before signaling or returning failure. */
  retainDescendants?: (descendants: readonly RetainedProcessDescendant[]) => Promise<boolean>;
}>;

export function killProcessTree(
  proc: ProcessTreeRoot,
  opts?: ProcessTreeOptions,
  enumerate?: () => Promise<ReadonlyArray<Readonly<{ pid: number; ppid: number }>>>,
): Promise<ProcessTreeTerminationResult>;
