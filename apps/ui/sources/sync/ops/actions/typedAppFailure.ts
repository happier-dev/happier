import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';

/** The App's own typed refusal. The executor does not trust the code of a thrown error, so its owner returns it. */
export function readTypedAppFailure(error: unknown) {
  const failure = parseActionExecuteFailure(error);
  if (failure) return failure;
  if (!(error instanceof HappyError) || !error.code) return null;
  return {
    ok: false as const, errorCode: error.code, error: error.message,
    ...(error.details === undefined ? {} : { details: error.details }),
    ...(error.failureCause ? { failureCause: error.failureCause } : {}),
    ...(error.requestId ? { requestId: error.requestId } : {}),
    ...(error.effectAttempted === undefined ? {} : { effectAttempted: error.effectAttempted }),
  };
}

export async function settleTypedAppFailure<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    const failure = readTypedAppFailure(error);
    if (failure) return failure;
    // Not reaching the Home is its own typed outcome. Left untyped it would settle as a generic
    // failure, which the form copy could not tell apart from a refusal of the person's credentials.
    // An issued mutation never reaches here as a transport error: it settles as `outcome_unknown`.
    if (isTransientConnectivityError(error)) {
      return { ok: false as const, errorCode: 'server_unreachable', error: 'server_unreachable' };
    }
    throw error;
  }
}
