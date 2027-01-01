import {
  DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1,
  isDirectSharedSignInWaitCodeV1,
  describeTeamCredentialBindingRejection,
} from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { formatHomeSignInAgain } from '@/auth/formatHomeSignInAgain';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const SHARED_SIGN_IN_WAITING = 'This shared sign-in is waiting for the computer of the person who shared it. Try again once that computer is online, or choose another account.';

export function describeDirectSharedSignInRefusal(code: unknown): string | undefined {
  if (isDirectSharedSignInWaitCodeV1(code)) return SHARED_SIGN_IN_WAITING;
  if (code === DIRECT_SHARED_SIGN_IN_ACCESS_REMOVED_V1) return describeTeamCredentialBindingRejection('access_removed');
  if (code === PAIRING_CONTENT_RELINK_REQUIRED) return formatHomeSignInAgain(readCliToolName());
  return undefined;
}

export { describeTeamCredentialBindingRejection, describeTeamCredentialRefusal } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
