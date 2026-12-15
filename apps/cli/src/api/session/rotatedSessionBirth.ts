import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { readPublishedMachineRow } from '@/api/machine/readPublishedMachineRow';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readCurrentMachineContentRootCredential, type StoredCredentials } from '@/persistence';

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

export function createSessionContentRootUpgradePendingError(): Error {
  return createHttpStatusError(409, 'The launch Machine is waiting for its Account content root', SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE);
}

/** Home admits a current-format Session key only for the exact Machine installation that will open it. */
export async function resolveSessionLaunchInstallation(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  launchMachineId?: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ launchMachineId: string; launchInstallationId: string }>> {
  const localMachineId = await readRegisteredMachineId(params.serverId, readAccountIdFromToken(params.credentials.token));
  const launchMachineId = params.launchMachineId ?? localMachineId;
  if (!launchMachineId) throw createSessionContentRootUpgradePendingError();
  const launchInstallationId = launchMachineId === localMachineId
    ? readInstallationIdentityIfExistsSync()?.installationId
    : (await readPublishedMachineRow(launchMachineId, params.credentials, { signal: params.signal }))?.installationId;
  if (!launchInstallationId) throw createSessionContentRootUpgradePendingError();
  return { launchMachineId, launchInstallationId };
}
