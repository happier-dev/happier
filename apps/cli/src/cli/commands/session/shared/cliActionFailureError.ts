import type { ActionExecuteFailure } from '@happier-dev/protocol';

export class CliActionFailureError extends Error {
  constructor(readonly actionFailure: ActionExecuteFailure, message: string) {
    super(message);
  }
}

/** Retain the owning failure intact until the command's single output boundary. */
export function throwCliActionFailure(failure: ActionExecuteFailure, message = failure.error): never {
  throw new CliActionFailureError(failure, message);
}
