import type { AccountErasureResponseV1 } from '@happier-dev/protocol/auth/accountErasure';
import type { AccountErasureRepairCleanupV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import type { AccountErasureDeploymentBlockerV1 } from '@happier-dev/protocol/home/governance';
import type { ManagedResourceDependencyV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import { readAccountErasureProviderResourceBlockerV1 } from '@happier-dev/deployments';
import type { AuthCredentialLifecycleResult } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { AccountErasureManagedResourcesReviewRequiredError, type DeleteCurrentAccountOptions } from '@/sync/api/account/deleteCurrentAccount';
import { accountErasureReviewLead, reviewManagedResourceRemoval } from '@/components/settings/machines/managed/reviewManagedResourceRemoval';
import { forgetStoredAccounts, storedHomeIds } from '@/sync/domains/state/forgetStoredAccounts';
import { forgetLastSignInMethod } from '@/sync/domains/state/onboardingUiState';
import { removeRunnerCreatorCustodyForAccount } from '@/sync/domains/ephemeralRunner/runnerCreatorDraftRemoval';

export type AccountDeletionLifecycleResult = AuthCredentialLifecycleResult & Readonly<{
    erasure: AccountErasureResponseV1 | null;
    manualRevokeRequired?: true;
}>;

export class AccountDeletedLocalCleanupError extends Error {
    readonly retryLocalCleanup: () => Promise<AccountDeletionLifecycleResult>;
    readonly manualRevokeRequired: boolean;

    constructor(
        retryLocalCleanup: () => Promise<AccountDeletionLifecycleResult>,
        readonly erasure: AccountErasureResponseV1,
        manualRevokeRequired: boolean,
        options?: ErrorOptions,
    ) {
        super('account_deleted_local_cleanup_failed', options);
        this.name = 'AccountDeletedLocalCleanupError';
        this.retryLocalCleanup = retryLocalCleanup;
        this.manualRevokeRequired = manualRevokeRequired;
    }
}

export async function completeAccountDeletion(params: Readonly<{
    target: ServerAccountScopeLifetime;
    deleteCurrentAccount(options?: DeleteCurrentAccountOptions): Promise<AccountErasureResponseV1>;
    revokeOauthConnectedAccounts?: () => Promise<boolean>;
    readManagedResourcePreview?: () => Promise<Readonly<{
        resources: readonly ManagedResourceDependencyV1[];
        erasureBlocked: boolean;
        repairCleanup?: AccountErasureRepairCleanupV1;
    }> | null>;
    /** Withdraws each Repair binding with the installed signer; false when the person stops at the leftover-key warning. */
    withdrawRepairAccess?: (cleanup: AccountErasureRepairCleanupV1) => Promise<boolean>;
    detachAbsentDeploymentTargets?: (blocker: AccountErasureDeploymentBlockerV1) => Promise<Readonly<{ detachedCount: number }>>;
    logout(options?: Readonly<{ beforeMutation?: () => void | Promise<void>; localOnly?: true }>): Promise<AuthCredentialLifecycleResult>;
    replace(path: '/'): void | Promise<void>;
    confirmManagedResourceRemoval?: boolean;
    /** Runs a question to the person; its caller owns what else is on screen. Null means they stopped. */
    askPerson?: <T>(question: () => Promise<T | null>) => Promise<T | null>;
}>): Promise<AccountDeletionLifecycleResult> {
    let erasure: AccountErasureResponseV1 | null = null;
    let manualRevokeRequired = false;
    const abortError = () => {
        const error = new Error('account_deletion_canceled');
        error.name = 'AbortError';
        return error;
    };
    const reviewManagedResources = (resources: readonly ManagedResourceDependencyV1[]) => {
        const confirmationRequired = params.confirmManagedResourceRemoval !== false;
        const review = () => reviewManagedResourceRemoval(resources, undefined, { confirmationRequired, lead: accountErasureReviewLead() });
        return confirmationRequired && params.askPerson ? params.askPerson(review) : review();
    };
    const attempt = async (deleteRemotely: boolean): Promise<AccountDeletionLifecycleResult> => {
        try {
            if (deleteRemotely && !params.target.isCurrent()) throw abortError();
            const lifecycle = await params.logout({
                localOnly: true,
                beforeMutation: async () => {
                    if (deleteRemotely) {
                        let managedResourceDispositions: DeleteCurrentAccountOptions['managedResourceDispositions'];
                        if (params.revokeOauthConnectedAccounts) {
                            const preview = await params.readManagedResourcePreview?.().catch(() => null) ?? null;
                            if (preview) {
                                if (!params.target.isCurrent()) throw abortError();
                                if (preview.resources.length && !preview.erasureBlocked) {
                                    const reviewed = await reviewManagedResources(preview.resources);
                                    if (!reviewed || !params.target.isCurrent()) throw abortError();
                                    managedResourceDispositions = reviewed;
                                }
                                // While the Machines can still answer: erasure leaves no signer to remove the key later.
                                if (preview.repairCleanup?.machines.length && !preview.erasureBlocked && params.withdrawRepairAccess) {
                                    if (!await params.withdrawRepairAccess(preview.repairCleanup) || !params.target.isCurrent()) {
                                        throw abortError();
                                    }
                                }
                                manualRevokeRequired = preview.erasureBlocked
                                    || !await params.revokeOauthConnectedAccounts().catch(() => false);
                            } else {
                                manualRevokeRequired = true;
                            }
                        }
                        let retriedAbsentDeploymentTargets = false;
                        while (true) {
                            if (!params.target.isCurrent()) throw abortError();
                            try {
                                erasure = await params.deleteCurrentAccount({
                                    ...(managedResourceDispositions ? { managedResourceDispositions } : {}),
                                });
                                break;
                            } catch (cause) {
                                if (cause instanceof AccountErasureManagedResourcesReviewRequiredError) {
                                    if (!params.target.isCurrent()) throw abortError();
                                    const reviewed = await reviewManagedResources(cause.resources);
                                    if (!reviewed || !params.target.isCurrent()) throw abortError();
                                    managedResourceDispositions = reviewed;
                                    continue;
                                }
                                if (!retriedAbsentDeploymentTargets && params.detachAbsentDeploymentTargets) {
                                    const blocker = readAccountErasureProviderResourceBlockerV1(cause);
                                    if (blocker) {
                                        if (!params.target.isCurrent()) throw abortError();
                                        const detached = await params.detachAbsentDeploymentTargets(blocker).catch(() => ({ detachedCount: 0 }));
                                        if (!params.target.isCurrent()) throw abortError();
                                        if (detached.detachedCount > 0) {
                                            retriedAbsentDeploymentTargets = true;
                                            continue;
                                        }
                                    }
                                }
                                throw cause;
                            }
                        }
                    }
                    if (erasure) await TokenStorage.rememberNativeConfirmedAccountErasure(params.target.scope);
                    await removeRunnerCreatorCustodyForAccount(params.target.scope);
                    await params.replace('/');
                },
            });
            if (erasure && lifecycle.kind === 'completed') {
                const { serverId, accountId } = params.target.scope;
                await forgetStoredAccounts({ homeIds: storedHomeIds(serverId), accountId });
                forgetLastSignInMethod();
                await TokenStorage.forgetNativeConfirmedAccountErasure(params.target.scope);
            }
            return { ...lifecycle, erasure, ...(manualRevokeRequired ? { manualRevokeRequired: true as const } : {}) };
        } catch (cause) {
            if (erasure) throw new AccountDeletedLocalCleanupError(() => attempt(false), erasure, manualRevokeRequired, { cause });
            throw cause;
        }
    };
    return await attempt(true);
}
