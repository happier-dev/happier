import type { RequesterSessionRuntimeContext } from '../../sessionEncryption/requesterSessionCredentials';
import type { ConnectedAccountRequestAuthSubject } from './ConnectedAccountRequestAuthService';

/**
 * Whose renewal, usage pause and pool act on a bound account. The binding decides, not the Session: a guest's
 * account never reaches the installed Account's, even under the same service and account id, and an account the
 * installed Account shares stays with it in another person's Session. `null` means nobody keeps them here.
 */
export function resolveBindingAccountRuntime(input: Readonly<{
    bindingAuthority: Pick<NonNullable<ConnectedAccountRequestAuthSubject['bindingAuthority']>, 'accountId' | 'readAccountRuntime'> | undefined;
    installedAccountId: string | null | undefined;
    /** The Session's own requester runtime, already admitted by its custody owner. */
    sessionContext: RequesterSessionRuntimeContext | null;
}>): Readonly<{ context: RequesterSessionRuntimeContext | null }> | null {
    const accountId = input.bindingAuthority?.accountId;
    const context = [input.sessionContext, input.bindingAuthority?.readAccountRuntime?.()]
        .find(candidate => candidate && (!accountId || candidate.bootstrap.attribution.accountId === accountId));
    if (context) return { context };
    // Someone else's binding never falls back to the installed Account, even when neither has an Account id.
    if (input.bindingAuthority?.readAccountRuntime) return null;
    return accountId === (input.installedAccountId ?? undefined) ? { context: null } : null;
}
