import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import { isMachineContentPublicKeyMismatchError, isMachineSignInRePairRequiredError } from '@/api/machine/machineRegistrationErrors';

export function readMachineRegistrationTerminalFailure(error: unknown): Readonly<{ message: string; reason?: string }> | null {
  if (isMachineSignInRePairRequiredError(error) || error instanceof PairingContentRelinkRequiredError) {
    return { message: error.message };
  }
  const message = 'Machine registration rejected (non-retryable); giving up';
  if (isMachineContentPublicKeyMismatchError(error)) return { message, reason: error.reason };
  if (isAuthenticationError(error)) return { message };
  return null;
}
