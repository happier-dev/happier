import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

export function resolveAgentProbeRuntimeCacheKey(
  occurrenceKey: string | undefined,
  credentials: StoredCredentials | null | undefined,
  guestCacheKey: string | null = null,
): string | undefined {
  return credentials || guestCacheKey
    ? JSON.stringify([
      occurrenceKey ?? null,
      credentials ? resolveAccountSettingsScopeKey(credentials) : null,
      ...(guestCacheKey ? [guestCacheKey] : []),
    ])
    : occurrenceKey;
}

/**
 * Explicitly closed work and another requester's work cannot use the installed Account. Without an admission,
 * only a requester's credentials carry the Home they were admitted for; the installed Account's own don't.
 */
export function resolveAgentProbeAccountScope(input: Readonly<{
  machineAdmission?: SavedSecretOperationContextV1['machineAdmission'];
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  withholdAccount?: boolean;
}>) {
  const operation = input.savedSecretOperationContext;
  const machineAdmission = input.machineAdmission ?? operation?.machineAdmission;
  const withholdAccount = input.withholdAccount === true
    || (machineAdmission ? !isCustodianMachineAdmission(machineAdmission)
      : operation?.credentials.requesterSessionCredentialScope !== undefined);
  const guestCacheKey = withholdAccount ? JSON.stringify(
    machineAdmission ? ['account', machineAdmission.actorAccountId]
      : operation ? ['scope', resolveAccountSettingsScopeKey(operation.credentials)] : ['closed'],
  ) : null;
  return { machineAdmission, withholdAccount, guestCacheKey };
}
