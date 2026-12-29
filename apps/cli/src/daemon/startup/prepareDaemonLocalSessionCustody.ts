import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';

import { readSavedHttpHomeIdentityIds } from '@/api/client/savedHttpHomeAnswer';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { readMachineRegistration, resolveRegisteredMachineId } from '../machineIdentity/machineRegistrationStore';
import { reattachTrackedSessionsFromMarkers } from '../sessions/reattachFromMarkers';

export async function prepareDaemonLocalSessionCustody(params: Readonly<{
  credentials: StoredCredentials;
  trackedSessionsByKey: Parameters<typeof reattachTrackedSessionsFromMarkers>[0]['trackedSessionsByKey'];
  loadTerminalHostAdapters: Parameters<typeof reattachTrackedSessionsFromMarkers>[0]['loadTerminalHostAdapters'];
}>) {
  const accountId = readAccountIdFromToken(params.credentials.token);
  if (!accountId || params.credentials.requesterSessionCredentialScope || readRestrictedMachineCredentialScope(params.credentials.token)) return null;
  const serverId = configuration.activeServerId;
  const registration = await readMachineRegistration(serverId);
  const machineId = resolveRegisteredMachineId(registration, accountId);
  if (!machineId || !registration.confirmedByServer || registration.accountId !== accountId
    || registration.machineId !== machineId) return null;
  const { target, applicationUrl } = await resolveCurrentCliHomeTargetWithProfile();
  const retainedIds = readSavedHttpHomeIdentityIds(serverId, applicationUrl);
  const serverIdentityId = target.homeServerIdentityId ?? (retainedIds.length === 1 ? retainedIds[0] : undefined);
  if (!serverIdentityId) return null;
  const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
  const reattached = await reattachTrackedSessionsFromMarkers({ ...params, deviceLocalSecretStorage });
  return { credentials: params.credentials, accountId, serverId, serverIdentityId, applicationUrl,
    machineId, deviceLocalSecretStorage, reattached };
}

export type DaemonLocalSessionCustody = NonNullable<Awaited<ReturnType<typeof prepareDaemonLocalSessionCustody>>>;
