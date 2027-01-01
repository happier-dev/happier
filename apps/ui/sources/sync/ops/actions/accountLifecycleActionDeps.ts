import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_SHARED_ENVIRONMENTS_DETAIL_V1,
    ACCOUNT_ERASURE_TEAM_COMPUTER_LOSS_DETAIL_V1,
    ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1, ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1,
    AccountErasurePreviewResponseV1Schema, openAccountErasureReviewV1, type OpenedAccountErasureReviewV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { isApprovalRequiredByActionsSettings } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { qualifiedConnectedAccountMayHoldOauthGrantV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { AccountDeletedLocalCleanupError, completeAccountDeletion, type AccountDeletionLifecycleResult } from '@/components/settings/account/accountDeletionLifecycle';
import { openAccountDeletionProgress } from '@/components/settings/account/openAccountDeletionProgress';
import { presentAccountErasureWarning } from '@/components/settings/account/presentAccountErasureWarning';
import { Modal } from '@/modal';
import { deleteCurrentAccount } from '@/sync/api/account/deleteCurrentAccount';
import { runConnectedAccountControlCommand } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { SavedListsRemovalError } from '@/sync/domains/state/forgetStoredAccounts';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { prepareInstalledBrokerRentalClosePress } from './actionAccountAutomationArming';
import type { LazyActionAccountContext } from './actionAccountContext';

const accountProfileAnswer = answerReader(AccountProfileSchema);

export function createUiAccountErasureReviewReader(
    account: Pick<LazyActionAccountContext, 'accountId' | 'serverId' | 'assertCurrent' | 'request' | 'readArtifactHeaders'>,
):
    NonNullable<ActionExecutorDeps['readAccountErasureReview']> {
    return async ({ accountId, context: { signal } }) => {
        if (accountId !== account.accountId) return null;
        const unavailable: OpenedAccountErasureReviewV1 = {
            sharedEnvironments: [], sharedEnvironmentDetails: { unavailable: true, environments: [] },
        };
        try {
            account.assertCurrent();
            // Whoever can still take a Team item's key gets it first, so the review names only what really locks.
            await sync.deliverArtifactKeysAfterShare({ serverId: account.serverId, accountId });
            const query = new URLSearchParams({
                detail: ACCOUNT_ERASURE_SHARED_ENVIRONMENTS_DETAIL_V1,
                teamComputerLoss: ACCOUNT_ERASURE_TEAM_COMPUTER_LOSS_DETAIL_V1,
                teamContentLoss: ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1,
                teamContentItems: ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1,
            });
            const response = await account.request(`${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?${query}`, { signal });
            const preview = response.ok && AccountErasurePreviewResponseV1Schema.safeParse(await response.json());
            if (!preview || !preview.success) {
                signal?.throwIfAborted();
                account.assertCurrent();
                return unavailable;
            }
            const review = await openAccountErasureReviewV1({
                ...preview.data, sharedEnvironmentsUnavailable: preview.data.sharedEnvironmentsUnavailable ?? true,
            }, async ids => {
                const headers = await account.readArtifactHeaders(ids, { signal, fresh: true }).catch(() => {
                    signal?.throwIfAborted();
                    account.assertCurrent();
                    return [];
                });
                return headers.flatMap(result => {
                    const artifact = result.status === 'fulfilled' ? result.value : null;
                    return artifact?.isDecrypted && artifact.rawHeader && typeof artifact.bodyVersion === 'number'
                        ? [{ artifactId: artifact.id, header: artifact.rawHeader,
                            revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }] : [];
                });
            });
            signal?.throwIfAborted();
            account.assertCurrent();
            return review;
        } catch {
            signal?.throwIfAborted();
            account.assertCurrent();
            return unavailable;
        }
    };
}

/** Admission supplies the original Account; Auth still owns credential custody and teardown. */
export function createUiAccountLifecycleAction(account: LazyActionAccountContext,
    openRoute: (path: string) => void | Promise<void>): NonNullable<ActionExecutorDeps['accountLifecycleAction']> {
    return async ({ actionId, input, context }) => {
        account.assertCurrent();
        if (input.accountId !== account.accountId || !areServerProfileIdentifiersEquivalent(input.serverId, account.serverId)) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        const auth = getCurrentAuth();
        if (!auth) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        if (actionId === ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1) {
            const { rotateAccountRecoveryKeyOnClient } = await import('@/components/settings/account/rotateAccountRecoveryKeyOnClient');
            return await rotateAccountRecoveryKeyOnClient(account, auth, openRoute, context.signal);
        }
        const target = { serverId: account.serverId, serverUrl: account.endpointUrl };
        const leave = async () => {
            if (areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, account.serverId)) await openRoute('/');
        };
        const beforeCredentialRemoval = async () => {
            account.assertCurrent();
            context.signal?.throwIfAborted();
            // The mounted workspace or router replaces the page inside the current App.
            await leave();
        };
        let completed = false;
        if (actionId !== 'account.delete') {
            let homeSignOut: 'unconfirmed' | undefined;
            await presentFirstKeyCredentialLifecycle({
                run: async () => {
                    const result = actionId === 'account.credentials.forgetAll'
                        ? await auth.logout({ scope: 'all-credentials', beforeMutation: beforeCredentialRemoval })
                        : await auth.logout({ target, expectedCredentials: account.credentials, beforeMutation: beforeCredentialRemoval });
                    if (result.kind === 'completed') homeSignOut = result.homeSignOut;
                    return result;
                },
                onCompleted: () => { completed = true; },
            });
            if (homeSignOut === 'unconfirmed') {
                await Modal.alertAsync(t('settingsAccount.deviceSignIns.logoutPartialTitle'), t('settingsAccount.deviceSignIns.logoutPartialBody', {
                    path: [t('settings.title'), t('settings.account'), t('settingsAccount.devices')].join(' → '),
                    everyHome: actionId === 'account.credentials.forgetAll',
                }))
                    .catch(() => undefined);
            }
            return { ok: true, result: { status: completed
                ? actionId === 'account.signOut' ? 'signed_out' : 'forgotten' : 'cancelled',
            // Forget-all reports a partial Home sign-out through the alert above; its output has no such field.
            ...(homeSignOut && actionId === 'account.signOut' ? { homeSignOut } : {}) } };
        }
        // The Action front door already confirmed or waived this exact deletion.
        // Newly discovered resource responsibility uses that same user's policy.
        const confirmManagedResourceRemoval = isApprovalRequiredByActionsSettings('account.delete',
            normalizeActionsSettingsV1(context.actionsSettings), { surface: context.surface });
        account.assertCurrent();
        context.signal?.throwIfAborted();
        let progress: ReturnType<typeof openAccountDeletionProgress> | undefined;
        // A question stands alone: the progress card closes for it and returns once the person goes on.
        let stoppedByPerson = false;
        const askPerson = async <T>(question: () => Promise<T | null>): Promise<T | null> => {
            progress?.close();
            progress = undefined;
            const answer = await question();
            if (answer !== null) progress = openAccountDeletionProgress();
            else stoppedByPerson = !context.signal?.aborted;
            return answer;
        };
        const consent = context.accountErasureConsent;
        const storeCancellationReviewed = consent?.accountErasureStoreCancellationReviewed
            || context.presentUserConfirmation?.accountErasureStoreCancellationReviewed;
        let run = () => completeAccountDeletion({ target: account.accountLifetime, confirmManagedResourceRemoval, askPerson,
            reviewedTeamArtifactIds: consent?.reviewedTeamArtifactIds,
            reviewTeamItems: async items => {
                const refreshed = await createUiAccountErasureReviewReader(account)({ accountId: input.accountId, context });
                const { sharedEnvironmentDetails, ...review } = refreshed && !('ok' in refreshed) ? refreshed : { sharedEnvironments: [], sharedEnvironmentDetails: undefined, teamItemsEnding: undefined };
                const labels = new Map((review.teamItemsEnding ?? []).map(({ artifactId, name }) => [artifactId, name]));
                const teamItemsEnding = items.map(({ artifactId, teamId }) => ({
                    artifactId, name: labels.get(artifactId) ?? `${teamId} · ${artifactId}`,
                }));
                const { presentActionApproval } = await import('@/components/approvals/actionApprovalPresentation');
                const presentation = presentActionApproval({ kind: 'confirmation', actionId, actionArgs: input, serverId: account.serverId,
                    preview: { accountErasure: { ...review, teamItemsEnding }, accountErasureSharedEnvironmentDetails: sharedEnvironmentDetails },
                });
                context.signal?.throwIfAborted();
                account.assertCurrent();
                const confirmed = await Modal.confirm(presentation.title ?? t('homeGovernance.erasureDeleteAnyway'), presentation.summary ?? undefined, {
                    confirmText: t('homeGovernance.erasureDeleteAnyway'), destructive: true,
                });
                return confirmed ? teamItemsEnding.map(({ artifactId }) => artifactId) : null;
            },
            readManagedResourcePreview: async reviewedTeamArtifactIds => {
                const teamContentQuery = new URLSearchParams({
                    teamContentLoss: ACCOUNT_ERASURE_TEAM_CONTENT_LOSS_DETAIL_V1,
                    teamContentItems: ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1,
                });
                const path = confirmManagedResourceRemoval
                    ? `${ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1}&${teamContentQuery}`
                    : ACCOUNT_ERASURE_RENTAL_CLOSE_PREVIEW_HTTP_PATH_V1;
                const response = await account.request(path, { signal: context.signal });
                const preview = response.ok && AccountErasurePreviewResponseV1Schema.safeParse(await response.json());
                if (!preview || !preview.success || !preview.data.managedResources || preview.data.erasureBlocked === undefined) return null;
                // The Home refuses an unreviewed store subscription, so nothing may be revoked before that refusal.
                const storeReviewMissing = Boolean(preview.data.storeCancellations?.length)
                    && !storeCancellationReviewed;
                const { rentalClose, teamEnvironmentsLosingContent } = preview.data;
                const hasUnreviewedTeamItems = confirmManagedResourceRemoval && teamEnvironmentsLosingContent?.some(
                    row => 'artifactId' in row && !reviewedTeamArtifactIds?.includes(row.artifactId),
                );
                return { resources: preview.data.managedResources, erasureBlocked: preview.data.erasureBlocked || storeReviewMissing,
                    hasUnreviewedTeamItems,
                    ...(rentalClose ? { prepareRentalPress: async () => {
                        const refuse = (errorCode: string) => createActionExecuteFailureError({
                            ok: false, errorCode, error: errorCode, effectAttempted: false,
                        });
                        if (rentalClose.kind === 'unavailable') throw refuse(rentalClose.errorCode);
                        const rentalPress = await prepareInstalledBrokerRentalClosePress({
                            homeId: account.serverIdentityId, accountId: account.accountId, credentials: account.credentials,
                            isCurrent: account.accountLifetime.isCurrent, encryptionMode: await account.resolveAccountMode(context.signal),
                            signal: context.signal,
                        }, rentalClose);
                        if (!rentalPress) throw refuse('broker_signer_unavailable');
                        return rentalPress;
                    } } : {}) };
            },
            revokeOauthConnectedAccounts: async () => {
                const response = await account.request('/v1/account/profile', {
                    headers: { Accept: 'application/json;happier-account-profile-projection=connected-accounts-v1' },
                    signal: context.signal,
                });
                const profile = response.ok && accountProfileAnswer.safeParse(await response.json());
                if (!profile || !profile.success || profile.data.id !== account.accountId) return false;
                const oauthAccounts = profile.data.connectedAccountsV4.filter(qualifiedConnectedAccountMayHoldOauthGrantV4);
                if (oauthAccounts.length === 0) return true;
                const machineIds = storage.getState().machineListByServerId[account.serverId]?.map(machine => machine.id) ?? [];
                const confirmations = await Promise.all(oauthAccounts.map(async (connected: (typeof oauthAccounts)[number]) => {
                    for (const machineId of machineIds) {
                        const result = await runConnectedAccountControlCommand({
                            serverId: account.serverId, machineId, assertCurrent: () => account.assertCurrent(),
                            command: { operation: 'revokeAccount', account: connected.ref,
                                cleanupGroupReferences: false, remoteOnlyForErasure: true },
                            signal: context.signal,
                        }).catch(() => null);
                        if (result?.status === 'remoteOnly' && result.remoteStatus === 'remoteRevoked') {
                            return true;
                        }
                    }
                    return false;
                }));
                return confirmations.every(Boolean);
            },
            deleteCurrentAccount: options => deleteCurrentAccount(account.credentials, {
                ...options,
                ...(storeCancellationReviewed
                    ? { storeCancellationAcknowledged: true } : {}),
                request: account.request,
            }),
            logout: options => auth.logout({ ...options, target, expectedCredentials: account.credentials,
                beforeMutation: async () => {
                    // Auth has admitted the mutation; first-key recovery is already resolved.
                    if (progress) progress.pending();
                    else progress = openAccountDeletionProgress();
                    await options?.beforeMutation?.();
                },
            }),
            replace: () => leave(),
        });
        const deletion: { erasure: AccountDeletionLifecycleResult['erasure']; manualRevokeRequired: boolean } = { erasure: null,
            manualRevokeRequired: false };
        while (true) {
            try {
                await presentFirstKeyCredentialLifecycle({ run: async () => {
                    const result = await run();
                    deletion.erasure = result.erasure;
                    deletion.manualRevokeRequired = result.manualRevokeRequired === true;
                    return result;
                }, onCompleted: () => { completed = true; } });
                const erasure = completed ? deletion.erasure : null;
                if (!erasure) {
                    progress?.close();
                    return { ok: true, result: { status: 'cancelled' } };
                }
                const warning = presentAccountErasureWarning(erasure);
                const pending = erasure.status === 'disabled_pending_completion';
                progress?.update({
                    kind: pending || warning || deletion.manualRevokeRequired ? 'warning' : 'success',
                    title: t(pending ? 'homeGovernance.deleteIncompleteTitle' : 'settingsAccount.deleteAccountDeletedTitle'),
                    reason: [pending ? t('settingsAccount.deleteAccountFinishing') : t('settingsAccount.deleteAccountCompletedBody'),
                        ...(warning ? [warning] : []),
                        ...(deletion.manualRevokeRequired ? [t('settingsAccount.deleteAccountOauthRevokeUnconfirmed')] : [])].join('\n\n'),
                    action: { label: t('common.ok'), invitation: true, onPress: () => progress?.close() },
                    secondaryAction: undefined,
                });
                return { ok: true, result: { ...erasure,
                    ...(deletion.manualRevokeRequired ? { manualRevokeNotice: t('settingsAccount.deleteAccountOauthRevokeUnconfirmed') } : {}) } };
            } catch (error) {
                if (!(error instanceof AccountDeletedLocalCleanupError)) {
                    progress?.close();
                    if (stoppedByPerson) return { ok: true, result: { status: 'cancelled' } };
                    throw error;
                }
                deletion.manualRevokeRequired ||= error.manualRevokeRequired;
                const deletionPending = error.erasure.status === 'disabled_pending_completion';
                const warning = presentAccountErasureWarning(error.erasure);
                const retry = await new Promise<boolean>(resolve => {
                    progress?.update({ kind: 'warning',
                        title: t(deletionPending ? 'homeGovernance.deleteIncompleteTitle' : 'settingsAccount.deleteAccountCleanupFailedTitle'),
                        reason: [t(deletionPending && warning ? 'settingsAccount.accountErasureDeviceSignOutPending'
                            : deletionPending ? 'settingsAccount.deleteAccountFinishingCleanupFailed' : 'settingsAccount.deleteAccountCleanupFailed'),
                            ...(error.cause instanceof SavedListsRemovalError ? [t('settingsAccount.savedListsKeptBody')] : []),
                            ...(warning ? [warning] : []),
                            ...(deletion.manualRevokeRequired ? [t('settingsAccount.deleteAccountOauthRevokeUnconfirmed')] : [])].join('\n\n'),
                        action: { label: t('common.retry'), invitation: true, onPress: () => resolve(true) },
                        secondaryAction: { label: t('common.cancel'), onPress: () => { progress?.close(); resolve(false); } },
                    });
                });
                if (!retry) return { ok: true, result: {
                    ...(error.erasure.status === 'deleted' ? { ...error.erasure, status: 'deleted_cleanup_pending' } : error.erasure),
                    ...(deletion.manualRevokeRequired ? { manualRevokeNotice: t('settingsAccount.deleteAccountOauthRevokeUnconfirmed') } : {}) } };
                run = error.retryLocalCleanup;
            }
        }
    };
}
