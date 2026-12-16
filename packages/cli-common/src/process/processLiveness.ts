import { observeProcessGroupLivenessSync, observeProcessLivenessSync, type ProcessLivenessObservation } from '../../processInstance.mjs';

/**
 * Canonical answer to "is this pid still there?".
 *
 * Before this owner existed the repository carried **more than a dozen hand-rolled `isPidAlive`
 * helpers implementing four different decision rules**, and every one of them collapsed a state
 * that must not be collapsed:
 *
 *  - bare `catch { return false }` — any error means dead;
 *  - `code === 'EPERM'` — access denied means alive on POSIX, but **EACCES was missed**, and
 *    libuv maps the Windows `OpenProcess` access denial to EACCES;
 *  - `code !== 'ESRCH'` — anything that is not "no such process" means alive;
 *  - `EPERM || EACCES` — the corrected rule.
 *
 * They were not four requirements. They were one question answered with four degrees of
 * correctness about a single case: **a process we may not signal still exists.** Reading that as
 * dead fails open, and the consumers where it fails open are the dangerous ones — a Windows
 * custody check reporting `stopped` for a process still running, and a replication lease or a
 * plugin-store lock being stolen from a live holder.
 *
 * So the contract is three-valued, because the two honest answers to "is it gone?" are yes and
 * no, and the third answer — *we were not allowed to look* — is neither. Both sides of it are
 * already consumed today: a lease may only be stolen from a process **provably absent**
 * (`isPidProvablyAbsent`), while a termination may only be reported complete when the process is
 * **not present** in any sense (`isPidPresent`). Those are different questions and they need
 * different helpers; a boolean forces one of them to be wrong.
 *
 * This owner lives in `@happier-dev/cli-common` rather than in the CLI because the family spans
 * `apps/cli`, `apps/server`, `packages/plugin-sdk` and `packages/tests`; a CLI-local owner is
 * unreachable from three of those and the divergent rules survived there.
 */
export type ProcessLiveness =
  /** Signalable: the process exists and we may signal it. */
  | 'alive'
  /** ESRCH, a PID that cannot name a process, or an observed Linux zombie. Proven gone. */
  | 'absent'
  /** EPERM/EACCES, or an errno we cannot interpret: it exists, or we could not find out. */
  | 'access_denied';

export type ProcessSignalProbe = (pid: number, signal: 0) => void;

/* The shared observation keeps Stack's distinction between POSIX EPERM and inconclusive
 * probes. Both project to access_denied unless the OS supplied affirmative proof of death.
 */
function toProcessLiveness(observation: ProcessLivenessObservation): ProcessLiveness {
  if (observation.status === 'dead') return 'absent';
  return observation.status === 'alive' && observation.reason === 'signal_probe' ? 'alive' : 'access_denied';
}

/**
 * `signal 0` performs no kill but reports whether the pid can be addressed.
 *
 * Pids that cannot name a process are refused rather than probed: `kill(0, …)` addresses the
 * caller's whole process **group**, so passing an unvalidated pid here would ask a question about
 * ourselves and read the answer as being about the target.
 */
export function probeProcessLiveness(
  pid: number,
  probe?: ProcessSignalProbe,
): ProcessLiveness {
  return toProcessLiveness(observeProcessLivenessSync(pid, { killImpl: probe }));
}

/**
 * Tri-state POSIX process-group presence using the same fail-closed errno policy as pid probes.
 *
 * A positive `processGroupId` is deliberately required and translated to the negative `kill(2)`
 * address. This keeps callers from accidentally passing `0`, which addresses their own process
 * group, and prevents process supervisors from disagreeing about whether EPERM means an owned
 * group disappeared.
 */
export function probeProcessGroupLiveness(
  processGroupId: number,
  probe?: ProcessSignalProbe,
): ProcessLiveness {
  return toProcessLiveness(observeProcessGroupLivenessSync(processGroupId, { killImpl: probe }));
}

/**
 * True unless the process is proven gone. Use for "may I report this terminated / may I treat
 * this slot as free" — the safe direction is to say it is still present.
 */
export function isPidPresent(pid: number, probe?: ProcessSignalProbe): boolean {
  return probeProcessLiveness(pid, probe) !== 'absent';
}

/**
 * True only when the process is proven gone. Use for "may I take something away from this pid" —
 * stealing a lease, reclaiming an owner slot. Access-denied is deliberately **not** enough.
 */
export function isPidProvablyAbsent(pid: number, probe?: ProcessSignalProbe): boolean {
  return probeProcessLiveness(pid, probe) === 'absent';
}
