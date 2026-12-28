import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import { isMachineContentPublicKeyMismatchError, isMachineLimitReachedError, isMachineSignInRePairRequiredError } from '@/api/machine/machineRegistrationErrors';

export const machineRegistrationRejected = 'Machine registration rejected (non-retryable); giving up';

export function readMachineRegistrationTerminalFailure(error: unknown): Readonly<{ message: string; reason?: string }> | null {
  if (isMachineSignInRePairRequiredError(error) || isMachineLimitReachedError(error) || error instanceof PairingContentRelinkRequiredError) {
    return { message: error.message };
  }
  const message = machineRegistrationRejected;
  if (isMachineContentPublicKeyMismatchError(error)) return { message, reason: error.reason };
  if (isAuthenticationError(error)) return { message };
  return null;
}
