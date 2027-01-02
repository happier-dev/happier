import { readStoredCredentialCustodyForServerId } from '@/persistence';

import { readRestrictedMachineCredentialScope } from './readRestrictedMachineCredentialScope';

export class RestrictedMachineRecoveryKeySignInError extends Error {
  static readonly code = 'restricted_machine_recovery_key_login_unavailable';
  static readonly message = "This is a Restricted Machine, so it can't sign in with your recovery key. Nothing changed: this CLI stays signed in as before. To approve something, use the Happier app. To give this Machine your whole Account, pair it again as Full.";

  readonly code = RestrictedMachineRecoveryKeySignInError.code;

  constructor() {
    super(RestrictedMachineRecoveryKeySignInError.message);
  }
}

/** Refuse recovery-key custody before requesting credentials for the active installation. */
export async function assertRecoveryKeySignInAllowed(serverId: string): Promise<void> {
  const installed = await readStoredCredentialCustodyForServerId(serverId);
  if (installed && readRestrictedMachineCredentialScope(installed.token) !== undefined) {
    throw new RestrictedMachineRecoveryKeySignInError();
  }
}
