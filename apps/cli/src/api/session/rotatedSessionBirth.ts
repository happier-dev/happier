import { SESSION_CONTENT_ROOT_UPGRADE_COMMAND, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { AccountRecipientKeyUnavailableError, readResourceBirthRecipientStateV1, resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { createHttpStatusError, HttpStatusError } from '@/api/client/httpStatusError';
import { readPublishedMachineRow } from '@/api/machine/readPublishedMachineRow';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { StoredCredentials } from '@/persistence';
import { requireOwnAccountSelfBirthRoot } from '@/api/encryption/resourceDataKey';
import { SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';

/** Home's refusal of a Session prepared in an older format, with the key format that Session had. */
export type OlderSessionFormatRefusal = Readonly<{ format: 'plain' | 'legacy' | 'self' | 'other'; error: HttpStatusError }>;

/**
 * The Account moves to the current formats in two steps, first new Session keys, then its own content such as the
 * Session's private metadata, and either can happen while a start prepares a Session. Home then refuses that Session
 * and stores nothing, so the creator may read the Account again and prepare it once more, once for each step.
 */
export function readOlderSessionFormatRefusal(prepared: Readonly<{
  format: OlderSessionFormatRefusal['format'];
  writePolicy: AdmittedAccountWritePolicy;
  previous: OlderSessionFormatRefusal | undefined;
}>, error: unknown): OlderSessionFormatRefusal | null {
  const { format, writePolicy, previous } = prepared;
  if ((format !== 'legacy' && writePolicy.writeRule !== 'predecessor') || previous?.format === format) return null;
  return error instanceof HttpStatusError && 'code' in error && error.code === SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE
    ? { format, error } : null;
}

export async function resolveSessionBirthEncryption(params: Readonly<{
  credentials: StoredCredentials;
  mode: 'plain' | 'e2ee';
  currentness: AccountEncryptionCurrentnessResponse;
  homeId: string | null | undefined;
  custody: 'local-root' | 'public-recipient';
  predecessorRejoinCandidate?: boolean;
  /** The next preparation uses the current key format or reports this. */
  olderFormatRefusal?: OlderSessionFormatRefusal;
  signal?: AbortSignal;
}>) {
  const { currentness } = params;
  const format = resolveResourceBirthEnvelopeV1({
    mode: params.mode,
    accountRecipient: readResourceBirthRecipientStateV1(currentness),
    custody: params.custody,
  });
  if (format.kind === 'unavailable') throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  const keepsOlderKey = format.kind === 'self' && params.predecessorRejoinCandidate && !currentness.rotatedContentKeyFingerprint;
  if (params.olderFormatRefusal && params.olderFormatRefusal.format !== 'plain'
    && (format.kind === 'plain' || format.kind === 'legacy' || keepsOlderKey)) throw params.olderFormatRefusal.error;
  if (format.kind !== 'self') return { format: format.kind, credentials: params.credentials } as const;
  if (keepsOlderKey) {
    // The existing tag route can rejoin retained rows with a predecessor candidate.
    // Home applies the fresh birth rule before inserting a new envelope.
    return { format: 'legacy', credentials: params.credentials } as const;
  }
  const rotated = await resolveRotatedSessionBirthCredentials(params);
  if (rotated) return { format: 'self', credentials: rotated } as const;
  const { credentials } = params;
  await requireOwnAccountSelfBirthRoot({ credentials, currentness, homeId: params.homeId });
  params.signal?.throwIfAborted();
  return { format: 'self', credentials } as const;
}

/**
 * The sign-in that can seal a new encrypted Session once recovery rotation has
 * retired the Account's older key, or null while that key is still current.
 * Its content root must match the one Home published for the rotated Account.
 */
export async function resolveRotatedSessionBirthCredentials(params: Readonly<{
  credentials: StoredCredentials;
  currentness: AccountEncryptionCurrentnessResponse;
  signal?: AbortSignal;
}>): Promise<StoredCredentials | null> {
  if (!params.currentness.rotatedContentKeyFingerprint) return null;
  const { credentials } = params;
  if (credentials.encryption?.type === 'dataKey' && !credentials.encryption.contentRoot) throw new PairingContentRelinkRequiredError();
  await resolveCliAccountContentStorageForIdentity({ currentness: params.currentness, credentials, signal: params.signal });
  return credentials;
}

export function createSessionContentRootUpgradePendingError(reason?: 'local-registration-missing'): Error {
  // Home uses the same refusal for an installation mismatch and a pending upgrade.
  const message = reason === 'local-registration-missing'
    ? "This computer isn't connected to Happier for this Account yet. Start Happier on this computer and try again."
    : "Happier can't start this Session yet. Make sure Happier is running on the computer selected for this Session, open the Happier app signed in to this Account once, then try again. "
      + `If this is your own computer and it keeps happening, run ${SESSION_CONTENT_ROOT_UPGRADE_COMMAND} on it.`;
  return createHttpStatusError(409, message, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE);
}

/** Home admits a current-format Session key only for the exact Machine installation that will open it. */
export async function resolveSessionLaunchInstallation(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  launchMachineId?: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ launchMachineId: string; launchInstallationId: string }>> {
  const accountId = readAccountIdFromToken(params.credentials.token);
  const localMachineId = await readRegisteredMachineId(params.serverId, accountId);
  const launchMachineId = params.launchMachineId ?? localMachineId;
  if (!launchMachineId) {
    throw createSessionContentRootUpgradePendingError(
      accountId && params.launchMachineId === undefined ? 'local-registration-missing' : undefined,
    );
  }
  const launchInstallationId = launchMachineId === localMachineId
    ? readInstallationIdentityIfExistsSync()?.installationId
    : (await readPublishedMachineRow(launchMachineId, params.credentials, { signal: params.signal }))?.installationId;
  if (!launchInstallationId) throw createSessionContentRootUpgradePendingError();
  return { launchMachineId, launchInstallationId };
}
