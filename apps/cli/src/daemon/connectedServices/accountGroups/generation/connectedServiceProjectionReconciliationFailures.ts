import { isConnectedServiceGenerationReconciliationNotAcknowledgeableError } from './reconcileConnectedServiceAuthGroupGenerations';

/** Failures of one projection pass, kept per domain so that each domain can be retried on its own. */
export type ConnectedServiceProjectionReconciliationFailures = Readonly<{
  group: unknown[];
  credential: unknown[];
}>;

/**
 * Report a failed pass after every domain and recipient had its turn. A not-acknowledgeable outcome only
 * waits for another domain event, so any other failure takes precedence and keeps its retry semantics.
 */
export function throwConnectedServiceProjectionReconciliationFailure(
  failures: ConnectedServiceProjectionReconciliationFailures,
): void {
  const all = [...failures.credential, ...failures.group];
  if (all.length === 0) return;
  throw all.find((error) => !isConnectedServiceGenerationReconciliationNotAcknowledgeableError(error)) ?? all[0];
}
