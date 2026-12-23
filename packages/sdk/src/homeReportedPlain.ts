import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';

import { HappierTransportError } from './errors.js';

export { admitMachineRowPlainMode, admitReportedAccountMode, admitReportedSessionMode } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

export const PLAIN_ACCOUNT_KEYS_HELD_REFUSAL = 'The Home reports this Account as unencrypted, but this API token holds its encryption keys, so nothing was sent. If you turned encryption off, create a new API token.';

/** Give the shared admission owner's refusal as the SDK's typed error. `message` replaces device wording a token cannot act on. */
export function refuseUnverifiedPlain<T>(admit: () => T, message?: string): T {
  try {
    return admit();
  } catch (error) {
    if (!(error instanceof Error) || !isAccountModeDowngradeUnverifiedError(error)) throw error;
    throw new HappierTransportError(message ?? error.message, { code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, cause: error });
  }
}
