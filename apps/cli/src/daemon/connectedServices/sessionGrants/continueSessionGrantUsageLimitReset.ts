import type { ConnectedAccountEstablishedRuntimeRegistry } from '@happier-dev/cli-common/connectedAccounts';
import { projectQualifiedConnectedAccountQuotaMeters, type QualifiedConnectedAccountQuotaObservation } from '@happier-dev/protocol/connect/qualifiedConnectedAccountQuotaObservation';
import { readRestrictedSpawnConnectedServiceSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import type { RestrictedDaemonSessionConnectedServiceGrant } from '../../spawn/readRestrictedDaemonSessionEnvironment';
import { createScopedConnectedAccountGrantRefusal, readScopedSessionGrants } from '../../spawn/readScopedSessionGrants';
import { continueSingleAccountUsageLimitReset } from '../continuation/continueSessionAfterUsageLimitReset';
import type { ConnectedServiceAccountLimitAnswer } from '../quotas/ConnectedServiceQuotasCoordinator';
import { isQuotaSignInRefused } from '../quotas/invokeQuota';
import { readQuotaLimitState } from '../usageLimitRecovery/readQuotaRecoveryTrigger';
import { createSessionGrantConnectedAccountRuntime } from './sessionGrantConnectedAccounts';

export async function continueSessionGrantUsageLimitReset<
  TRegistry extends ConnectedAccountEstablishedRuntimeRegistry<QualifiedConnectedAccountQuotaObservation>,
>(input: Omit<Parameters<typeof continueSingleAccountUsageLimitReset>[0], 'checkAccount' | 'readAccount'> & Readonly<{
  home: Omit<Parameters<typeof readScopedSessionGrants>[0], 'token'>;
  reloadController: Parameters<typeof createSessionGrantConnectedAccountRuntime<QualifiedConnectedAccountQuotaObservation, TRegistry>>[1];
  signal: AbortSignal;
}>) {
  const { intent, home, reloadController, signal, ...continuation } = input;
  const { profileId } = intent;
  const { readScopedSessionRequester } = await import('../../sessionRegistry');
  const requester = continuation.scopedRequester ?? await readScopedSessionRequester(intent.sessionId);
  if (!profileId || !requester) return { status: 'recovery_superseded' as const };
  const connectedSelection = readRestrictedSpawnConnectedServiceSelectionV1({
    connectedServices: { v: 2, bindingsByServiceId: {
      [intent.serviceId]: { source: 'connected', selection: 'profile', profileId },
    } },
  });
  if (!connectedSelection) return { status: 'recovery_superseded' as const };

  // The account check consumes the same signed grant whose revision the dispatcher just qualified.
  let selectedGrant: RestrictedDaemonSessionConnectedServiceGrant | undefined;
  const readAccount = async () => {
    const signed = await readScopedSessionGrants({ ...home, token: continuation.credentials.token },
      intent.sessionId, requester, { connectedSelection }, signal);
    const refusal = createScopedConnectedAccountGrantRefusal(signed);
    if (refusal) throw refusal;
    selectedGrant = signed && 'grants' in signed ? signed.grants.connectedServices.get(intent.serviceId) : undefined;
    return selectedGrant ? { scopedCredentialRevision: selectedGrant.content.credentialRevision } : null;
  };
  const checkAccount = async (): Promise<ConnectedServiceAccountLimitAnswer> => {
    const grant = selectedGrant;
    if (!grant) return 'unavailable';
    const owner = createSessionGrantConnectedAccountRuntime<QualifiedConnectedAccountQuotaObservation, TRegistry>(
      () => grant, reloadController,
    );
    try {
      const reading = await owner.invokeWithReceipt({
        account: grant.account, operation: { kind: 'quota' }, signal,
      });
      if (!reading.basis.isCurrent()) return 'unavailable';
      if (!reading.result) return 'cannot_check';
      return readQuotaLimitState(projectQualifiedConnectedAccountQuotaMeters(reading.result.limits),
        intent.classification.providerLimitId ?? null) ?? 'cannot_check';
    } catch (error) {
      signal.throwIfAborted();
      if (error && typeof error === 'object' && 'status' in error && error.status === 403) return 'cannot_check';
      return isQuotaSignInRefused(error) ? 'reconnect_required' : 'unavailable';
    }
  };
  return await continueSingleAccountUsageLimitReset({ ...continuation, intent, scopedRequester: requester, readAccount, checkAccount, signal });
}
