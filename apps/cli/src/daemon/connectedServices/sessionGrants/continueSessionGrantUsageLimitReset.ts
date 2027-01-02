import type { ConnectedAccountEstablishedRuntimeRegistry } from '@happier-dev/cli-common/connectedAccounts';
import { projectQualifiedConnectedAccountQuotaMeters, type QualifiedConnectedAccountQuotaObservation } from '@happier-dev/protocol/connect/qualifiedConnectedAccountQuotaObservation';
import { ConnectedServicesBindingsIngressSchema } from '../parseConnectedServicesBindings';

import type { RestrictedDaemonSessionConnectedServiceGrant } from '../../spawn/readRestrictedDaemonSessionEnvironment';
import { createScopedConnectedAccountGrantRefusal, readScopedSessionGrants } from '../../spawn/readScopedSessionGrants';
import { canPickScopedSessionConnectedAccount, readScopedConnectedAccountChoices } from '../../spawn/scopedSessionLaunch';
import { continueSingleAccountUsageLimitReset } from '../continuation/continueSessionAfterUsageLimitReset';
import type { ConnectedServiceAccountLimitAnswer } from '../quotas/ConnectedServiceQuotasCoordinator';
import { isQuotaSignInRefused } from '../quotas/invokeQuota';
import { readQuotaLimitState } from '../usageLimitRecovery/readQuotaRecoveryTrigger';
import { createSessionGrantConnectedAccountRuntime } from './sessionGrantConnectedAccounts';

export async function continueSessionGrantUsageLimitReset<
  TRegistry extends ConnectedAccountEstablishedRuntimeRegistry<QualifiedConnectedAccountQuotaObservation>,
>(input: Omit<Parameters<typeof continueSingleAccountUsageLimitReset>[0], 'checkAccount' | 'readAccount' | 'isBindingCurrent' | 'readActiveBinding'> & Readonly<{
  home: Omit<Parameters<typeof readScopedSessionGrants>[0], 'token'>;
  reloadController: Parameters<typeof createSessionGrantConnectedAccountRuntime<QualifiedConnectedAccountQuotaObservation, TRegistry>>[1];
  signal: AbortSignal;
}>) {
  const { intent, home, reloadController, signal, ...continuation } = input;
  const { profileId } = intent;
  const { readKeptScopedSession, readKeptScopedSessionConnectedServices } = await import('../../sessionRegistry');
  const requester = continuation.scopedRequester ?? (await readKeptScopedSession(intent.sessionId))?.scopedSessionRequester;
  if (!profileId || !requester) return { status: 'recovery_superseded' as const, reason: 'usage_limit_reset_account_changed' };

  // Check the loan a reopen would use, including a retained Automatic choice.
  let selectedGrant: RestrictedDaemonSessionConnectedServiceGrant | undefined;
  const readAccount = async () => {
    selectedGrant = undefined;
    const kept = await readKeptScopedSession(intent.sessionId);
    if (!kept) return null;
    const retained = kept.scopedSessionRequester;
    const bindings = ConnectedServicesBindingsIngressSchema.safeParse(readKeptScopedSessionConnectedServices(kept));
    const choices = bindings.success
      ? readScopedConnectedAccountChoices(bindings.data,
        canPickScopedSessionConnectedAccount(retained) ? retained.automaticConnectedServices : undefined)
      : null;
    if (!choices) return null;
    const signed = await readScopedSessionGrants({ ...home, token: continuation.credentials.token },
      intent.sessionId, retained, choices, signal);
    const refusal = createScopedConnectedAccountGrantRefusal(signed);
    if (refusal) throw refusal;
    const grant = signed && 'grants' in signed ? signed.grants.connectedServices.get(intent.serviceId) : undefined;
    if (!grant || grant.account.accountId !== profileId) return null;
    selectedGrant = grant;
    return { scopedCredentialRevision: grant.content.credentialRevision };
  };
  const checkAccount = async (): Promise<ConnectedServiceAccountLimitAnswer> => {
    const grant = selectedGrant;
    if (!grant) return 'unavailable';
    const owner = createSessionGrantConnectedAccountRuntime<QualifiedConnectedAccountQuotaObservation, TRegistry>(
      () => grant, reloadController, requester.attribution.accountId,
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
