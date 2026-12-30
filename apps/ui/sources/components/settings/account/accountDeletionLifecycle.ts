import type { AccountErasureResponseV1 } from '@happier-dev/protocol/auth/accountErasure';
import type { ManagedResourceDependencyV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { AuthCredentialLifecycleResult } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { AccountErasureManagedResourcesReviewRequiredError, AccountErasureTeamItemsReviewRequiredError, type DeleteCurrentAccountOptions } from '@/sync/api/account/deleteCurrentAccount';
import { reviewManagedResourceRemoval } from '@/components/settings/machines/managed/reviewManagedResourceRemoval';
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
    readManagedResourcePreview?: (reviewedTeamArtifactIds?: readonly string[]) => Promise<Readonly<{
        resources: readonly ManagedResourceDependencyV1[];
        erasureBlocked: boolean;
        hasUnreviewedTeamItems?: boolean;
        prepareRentalPress?: () => Promise<NonNullable<DeleteCurrentAccountOptions['rentalPress']>>;
    }> | null>;
    logout(options?: Readonly<{ beforeMutation?: () => void | Promise<void>; localOnly?: true }>): Promise<AuthCredentialLifecycleResult>;
    replace(path: '/'): void | Promise<void>;
    confirmManagedResourceRemoval?: boolean;
    reviewedTeamArtifactIds?: readonly string[];
    reviewTeamItems?: (items: readonly TeamArtifactCustodyLossV1[]) => Promise<readonly string[] | null>;
    /** Runs a question to the person; its caller owns what else is on screen. Null means they stopped. */
    askPerson?: <T>(question: () => Promise<T | null>) => Promise<T | null>;
}>): Promise<AccountDeletionLifecycleResult> {
    let erasure: AccountErasureResponseV1 | null = null;
    let manualRevokeRequired = false;
    /** Set once this device has signed out; a retry then repeats only what it could not remove. */
    let signedOut: AuthCredentialLifecycleResult | null = null;
    const abortError = () => {
        const error = new Error('account_deletion_canceled');
        error.name = 'AbortError';
        return error;
    };
    const reviewManagedResources = (resources: readonly ManagedResourceDependencyV1[]) => {
        const confirmationRequired = params.confirmManagedResourceRemoval !== false;
        const review = () => reviewManagedResourceRemoval(resources, undefined, { confirmationRequired, accountErasure: true });
        return confirmationRequired && params.askPerson ? params.askPerson(review) : review();
    };
    const attempt = async (deleteRemotely: boolean): Promise<AccountDeletionLifecycleResult> => {
        try {
            if (deleteRemotely && !params.target.isCurrent()) throw abortError();
            const lifecycle = signedOut ?? await params.logout({
                localOnly: true,
                beforeMutation: async () => {
                    if (deleteRemotely) {
                        let reviewedTeamArtifactIds = params.reviewedTeamArtifactIds;
                        let managedResourceDispositions: DeleteCurrentAccountOptions['managedResourceDispositions'];
                        let rentalPress: DeleteCurrentAccountOptions['rentalPress'];
                        let revocationPending = true;
                        while (true) {
                            if (revocationPending && params.revokeOauthConnectedAccounts) {
                                const preview = await params.readManagedResourcePreview?.(reviewedTeamArtifactIds).catch(() => null) ?? null;
                                if (preview && !preview.erasureBlocked) {
                                    if (!params.target.isCurrent()) throw abortError();
                                    if (!managedResourceDispositions && preview.resources.length) {
                                        const reviewed = await reviewManagedResources(preview.resources);
                                        if (!reviewed || !params.target.isCurrent()) throw abortError();
                                        managedResourceDispositions = reviewed;
                                    }
                                    rentalPress ??= await preview.prepareRentalPress?.();
                                }
                                revocationPending = preview?.erasureBlocked === false && preview.hasUnreviewedTeamItems === true;
                                manualRevokeRequired = revocationPending || !preview || preview.erasureBlocked
                                    || !await params.revokeOauthConnectedAccounts().catch(() => false);
                            }
                            if (!params.target.isCurrent()) throw abortError();
                            try {
                                erasure = await params.deleteCurrentAccount({
                                    ...(reviewedTeamArtifactIds?.length ? { reviewedTeamArtifactIds } : {}),
                                    ...(managedResourceDispositions ? { managedResourceDispositions } : {}),
                                    ...(rentalPress ? { rentalPress } : {}),
                                });
                                break;
                            } catch (cause) {
                                const reviewTeamItems = params.reviewTeamItems;
                                if (cause instanceof AccountErasureTeamItemsReviewRequiredError && reviewTeamItems) {
                                    if (!params.target.isCurrent()) throw abortError();
                                    const question = () => reviewTeamItems(cause.items);
                                    const reviewed = await (params.askPerson ? params.askPerson(question) : question());
                                    if (!reviewed || !params.target.isCurrent()) throw abortError();
                                    reviewedTeamArtifactIds = reviewed;
                                    continue;
                                }
                                if (cause instanceof AccountErasureManagedResourcesReviewRequiredError) {
                                    if (!params.target.isCurrent()) throw abortError();
                                    const reviewed = await reviewManagedResources(cause.resources);
                                    if (!reviewed || !params.target.isCurrent()) throw abortError();
                                    managedResourceDispositions = reviewed;
                                    continue;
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
                signedOut = lifecycle;
                forgetLastSignInMethod();
                const { serverId, accountId } = params.target.scope;
                await forgetStoredAccounts({ homeIds: storedHomeIds(serverId), accountId });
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
