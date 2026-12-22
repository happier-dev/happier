import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { AccountRecipientKeyUnavailableError, readResourceBirthRecipientStateV1, resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { readPublishedMachineRow } from '@/api/machine/readPublishedMachineRow';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readCurrentMachineContentRootCredential, type StoredCredentials } from '@/persistence';
import { requireOwnAccountSelfBirthRoot } from '@/api/encryption/resourceDataKey';

export async function resolveSessionBirthEncryption(params: Readonly<{
  credentials: StoredCredentials;
  mode: 'plain' | 'e2ee';
  currentness: AccountEncryptionCurrentnessResponse;
  serverId: string;
  homeId: string | null | undefined;
  custody: 'local-root' | 'public-recipient';
  admittedLocalCustody?: boolean;
  predecessorRejoinCandidate?: boolean;
  signal?: AbortSignal;
}>) {
  const { currentness } = params;
  const format = resolveResourceBirthEnvelopeV1({
    mode: params.mode,
    accountRecipient: readResourceBirthRecipientStateV1(currentness),
    custody: params.custody,
  });
  if (format.kind === 'unavailable') throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  if (format.kind !== 'self') return { format: format.kind, credentials: params.credentials } as const;
  if (params.predecessorRejoinCandidate && !currentness.rotatedContentKeyFingerprint) {
    // The existing tag route can rejoin retained rows with a predecessor candidate.
    // Home applies the fresh birth rule before inserting a new envelope.
    return { format: 'legacy', credentials: params.credentials } as const;
  }
  const rotated = await resolveRotatedSessionBirthCredentials(params);
  if (rotated) return { format: 'self', credentials: rotated } as const;
  const credentials = params.admittedLocalCustody
    ? params.credentials
    : await readCurrentMachineContentRootCredential(params.serverId, params.credentials);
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
  serverId: string;
  signal?: AbortSignal;
}>): Promise<StoredCredentials | null> {
  if (!params.currentness.rotatedContentKeyFingerprint) return null;
  const credentials = await readCurrentMachineContentRootCredential(params.serverId, params.credentials);
  if (credentials.encryption?.type === 'dataKey' && !credentials.encryption.contentRoot) throw new PairingContentRelinkRequiredError();
  await resolveCliAccountContentStorageForIdentity({ currentness: params.currentness, credentials, signal: params.signal });
  return credentials;
}

export function createSessionContentRootUpgradePendingError(reason?: 'local-registration-missing'): Error {
  // Home uses the same refusal for an installation mismatch and a pending upgrade.
  const message = reason === 'local-registration-missing'
    ? "This computer isn't connected to Happier for this Account yet. Start Happier on this computer and try again."
    : "Happier can't start this Session yet. Make sure Happier is running on the computer selected for this Session, open the Happier app signed in to this Account once, then try again.";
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
