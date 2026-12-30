import { readRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountE2eeCustody, startedWithoutAccountKey, type StoredCredentials } from '@/persistence';
import type { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';

/**
 * The Account got its new key and this daemon started without it. A trusted device hands the key over, and the
 * fresh daemon that follows has it. An Account that has no new key yet, or no encryption, needs none.
 */
export async function isWaitingForAccountKey(started: StoredCredentials, serverBaseUrl: string): Promise<boolean> {
  if (!startedWithoutAccountKey(started) || readAccountE2eeCustody(started) !== 'active') return false;
  try {
    const account = await readRequesterAccountEncryptionCurrentness({ accountId: readAccountIdFromToken(started.token) ?? undefined,
      token: started.token, serverBaseUrl });
    return account.mode === 'e2ee' && account.pqEnrollmentAvailable === true;
  } catch {
    // The start has already failed with its own reason; without the Home's answer that reason stands.
    return false;
  }
}

/** After a timeout the Session process may already run, so a second start could make a second Session. A cancelled start stays cancelled. */
export function mayStartAgain(result: SpawnSessionResult): boolean {
  return result.type === 'error' && result.errorCode !== SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT
    && result.errorCode !== SPAWN_SESSION_ERROR_CODES.CANCELLED;
}

/**
 * The start needed the Account key, by the refusal's own typed cause: it could not open its launch profile or that
 * profile's saved secret, or could not seal a new Session's key.
 */
export function neededAccountKey(result: SpawnSessionResult): boolean {
  const detail = result.type === 'error' ? result.errorDetail : undefined;
  const noRecipientKey: AccountRecipientKeyUnavailableError['code'] = 'recipient_key_unavailable';
  if (detail?.kind === 'launch_error') {
    const refused = detail.profileRefusal?.reason;
    // A changed, incompatible or missing program path needs the person's correction.
    return detail.code === noRecipientKey
      || refused !== undefined && refused !== 'profile_changed' && refused !== 'profile_target_incompatible'
        && refused !== 'profile_program_path_missing';
  }
  return detail?.kind === 'provider_error' && detail.providerError.sourceProfileId !== undefined
    && detail.providerError.savedSecretReason === 'reference_unavailable';
}
