import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';

/** A Run start spends the Session Account's Provider sign-in, which sharing a Session does not lend. */
export function refuseSharedSessionRunStart() {
  return {
    ok: false as const, errorCode: 'execution_run_not_allowed',
    error: "Runs aren't available in a shared Session yet; start the Run from a Session on your own Machine.",
    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
  };
}
