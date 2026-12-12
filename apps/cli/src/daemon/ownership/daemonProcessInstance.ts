import { processInstanceFingerprintMatches, readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';

/** What a daemon records about its own process when it publishes state. */
export type DaemonProcessInstanceRecord = Readonly<{ processInstanceFingerprint?: string }>;

/** The daemon (service environment) and every reader (terminal environments) must read the same string. */
export function readDaemonProcessInstanceFingerprint(pid: number): string | null {
  return readProcessInstanceFingerprintSync(pid, { fixedPsEnvironment: true });
}

/**
 * Whether the live process at `pid` is provably not the process that made `record`. A missing record
 * (older CLIs) or an unreadable process proves nothing.
 */
export function isDaemonProcessInstanceReplaced(pid: number, record: DaemonProcessInstanceRecord): boolean {
  if (!record.processInstanceFingerprint) return false;
  const observed = readDaemonProcessInstanceFingerprint(pid);
  return observed !== null && !processInstanceFingerprintMatches(record.processInstanceFingerprint, observed);
}
