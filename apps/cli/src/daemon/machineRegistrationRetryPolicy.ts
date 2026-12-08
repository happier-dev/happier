import { isAuthenticationError } from '@/api/client/httpStatusError';
import { isMachineContentPublicKeyMismatchError, isMachineSignInRePairRequiredError } from '@/api/machine/machineRegistrationErrors';

export function shouldRetryMachineRegistrationError(error: unknown): boolean {
  if (isMachineContentPublicKeyMismatchError(error) || isMachineSignInRePairRequiredError(error)) return false;
  if (isAuthenticationError(error)) return false;
  return true;
}
