import { selectReportedReconciliationFailure } from './reconcileConnectedServiceAuthGroupGenerations';

/** Failures of one projection pass, kept per domain so that each domain can be retried on its own. */
export type ConnectedServiceProjectionReconciliationFailures = Readonly<{
  group: unknown[];
  credential: unknown[];
}>;

/** Report a failed pass after every domain and recipient had its turn. */
export function throwConnectedServiceProjectionReconciliationFailure(
  failures: ConnectedServiceProjectionReconciliationFailures,
): void {
  const all = [...failures.credential, ...failures.group];
  if (all.length === 0) return;
  throw selectReportedReconciliationFailure(all);
}
