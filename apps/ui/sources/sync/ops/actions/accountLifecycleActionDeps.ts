import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1, AccountErasurePreviewResponseV1Schema,
    accountErasureReviewUnavailable, openAccountErasureReviewV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { isApprovalRequiredByActionsSettings } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { qualifiedConnectedAccountMayHoldOauthGrantV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentListResultV1Schema, DeploymentTargetUnlinkResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { detachConfirmedAbsentDeploymentTargetsForAccountErasureV1, listDeploymentTargetsFromManifestsV1, selectDeploymentTargetObserveActionIdV1 } from '@happier-dev/deployments';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { AccountDeletedLocalCleanupError, completeAccountDeletion, type AccountDeletionLifecycleResult } from '@/components/settings/account/accountDeletionLifecycle';
import { openAccountDeletionProgress } from '@/components/settings/account/openAccountDeletionProgress';
import { presentAccountErasureWarning } from '@/components/settings/account/presentAccountErasureWarning';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { deleteCurrentAccount } from '@/sync/api/account/deleteCurrentAccount';
import { runConnectedAccountControlCommand } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { createUiDeploymentActionDeps, isDeploymentActionFailure } from '@/sync/api/deployments/deploymentActions';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import type { LazyActionAccountContext } from './actionAccountContext';

export function createUiAccountErasureReviewReader(account: LazyActionAccountContext):
    NonNullable<ActionExecutorDeps['readAccountErasureReview']> {
    return async ({ accountId, context: { signal } }) => {
        if (accountId !== account.accountId) return null;
        try {
            account.assertCurrent();
            const response = await account.request(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, { signal });
            const preview = response.ok && AccountErasurePreviewResponseV1Schema.safeParse(await response.json());
            if (!preview || !preview.success) return accountErasureReviewUnavailable();
            const review = await openAccountErasureReviewV1(preview.data, async ids => {
                const headers = await account.readArtifactHeaders(ids, { signal, fresh: true });
                return headers.flatMap(result => {
                    const artifact = result.status === 'fulfilled' ? result.value : null;
                    return artifact?.isDecrypted && artifact.rawHeader && typeof artifact.bodyVersion === 'number'
                        ? [{ artifactId: artifact.id, header: artifact.rawHeader,
                            revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }] : [];
                });
            });
            account.assertCurrent();
            return review;
        } catch {
            signal?.throwIfAborted();
            account.assertCurrent();
            return accountErasureReviewUnavailable();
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
            // Auth invokes this only after its first-key custody guard allows
            // leaving; retire the signed-in page before removing credentials.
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
        const detachAbsentDeploymentTargets = async (blocker: Parameters<typeof detachConfirmedAbsentDeploymentTargetsForAccountErasureV1>[0]['blocker']) => {
            const deploymentAction = createUiDeploymentActionDeps(account).deploymentAction;
            if (!deploymentAction) return { detachedCount: 0 };
            let targetsPromise: Promise<ReturnType<typeof listDeploymentTargetsFromManifestsV1> | null> | undefined;
            const readTargets = () => targetsPromise ??= readPluginAccountAvailability(account.accountLifetime.scope)
                .ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' })
                .then(read => read.kind === 'available' ? listDeploymentTargetsFromManifestsV1(read.declarations) : null)
                .catch(() => null);
            return detachConfirmedAbsentDeploymentTargetsForAccountErasureV1({
                blocker,
                eraserAccountId: account.accountId,
                createRequestKey: () => randomUUID(),
            }, {
                assertCurrent: () => {
                    account.assertCurrent();
                    context.signal?.throwIfAborted();
                },
                listEnvironments: async () => {
                    const result = await deploymentAction('deployments.environments.list', { serverId: account.serverId }, context);
                    return isDeploymentActionFailure(result) ? result : DeploymentEnvironmentListResultV1Schema.parse(result);
                },
                readEnvironment: async environmentId => {
                    const result = await deploymentAction('deployments.environments.get', { serverId: account.serverId, environmentId }, context);
                    return isDeploymentActionFailure(result) ? result : DeploymentEnvironmentGetResultV1Schema.parse(result);
                },
                readTargetLinkContent: contentArtifactId => account.readArtifactContent(contentArtifactId, { signal: context.signal }),
                readObserveActionId: async (source, targetKind, role) => {
                    const targets = await readTargets();
                    return targets ? selectDeploymentTargetObserveActionIdV1(targets, source, targetKind, role) : null;
                },
                observeProviderResource: async ({ machineId, actionId: observeActionId, input: observeInput }) => {
                    const needsInvocation = context.surface !== undefined && context.surface !== 'plugin';
                    const invocation = needsInvocation ? projectExternalActionRequesterInvocationV1({
                        actionId: observeActionId,
                        context,
                        account,
                        target: { kind: 'machine', machineId },
                    }) : null;
                    if (needsInvocation && !invocation) return { ok: false, errorCode: 'admission_unavailable' };
                    return executeOriginalAccountMachineAction({
                        account,
                        actionId: observeActionId,
                        machineId,
                        requestId: randomUUID(),
                        input: observeInput,
                        actionCaller: context.actionCaller,
                        authority: context.authority,
                        ...(invocation ? { invocation } : {}),
                        signal: context.signal,
                    });
                },
                unlinkTarget: async unlinkInput => {
                    const result = await deploymentAction('deployments.targets.unlink', unlinkInput, context);
                    return isDeploymentActionFailure(result) ? result : DeploymentTargetUnlinkResultV1Schema.parse(result);
                },
            });
        };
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
        let run = () => completeAccountDeletion({ target: account.accountLifetime, confirmManagedResourceRemoval, askPerson,
            readManagedResourcePreview: async () => {
                const response = await account.request(`${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}?${ACCOUNT_ERASURE_PREVIEW_REPAIR_CLEANUP_QUERY_V1}=true`,
                    { signal: context.signal });
                const preview = response.ok && AccountErasurePreviewResponseV1Schema.safeParse(await response.json());
                return preview && preview.success && preview.data.managedResources && preview.data.erasureBlocked !== undefined
                    ? { resources: preview.data.managedResources, erasureBlocked: preview.data.erasureBlocked,
                        ...(preview.data.repairCleanup ? { repairCleanup: preview.data.repairCleanup } : {}) } : null;
            },
            withdrawRepairAccess: async ({ machines }) => {
                // The same signed withdrawal the Machine page runs; only an installed app holds the Account signer.
                const { bindMachineRepairBrokerAction } = await import('@/sync/api/machines/privateRepairBroker');
                const withdraw = bindMachineRepairBrokerAction(account);
                const remaining = (await Promise.all(machines.map(async ({ machineId, state }) => {
                    const result = await withdraw({ actionId: MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1,
                        input: { machineId, ...(state === 'cleanup_pending' ? { retryCleanup: true } : {}) } }, context.signal)
                        .catch(() => null);
                    const removed = result && 'kind' in result
                        && (result.kind === 'not_enrolled' || result.remoteCleanup.kind === 'removed');
                    return removed ? [] : [machineId];
                }))).flat();
                if (remaining.length === 0) return true;
                account.assertCurrent();
                const names = resolveMachineDisplayNames(storage.getState().machineListByServerId[account.serverId] ?? []);
                // The app dialog, like the managed-resource review: it closes with the admitted deletion's signal.
                return await askPerson(async () => await Modal.confirm(t('settingsAccount.deleteAccountRepairKeyRemainsTitle'), undefined, {
                    messageParagraphs: [{ text: t('settingsAccount.deleteAccountRepairKeyRemains', {
                        machines: remaining.map(id => names.get(id) ?? id).join(', ') }) }],
                    confirmText: t('settingsAccount.deleteAccount'), cancelText: t('common.cancel'), destructive: true,
                    signal: context.signal,
                }) || null) !== null;
            },
            revokeOauthConnectedAccounts: async () => {
                const response = await account.request('/v1/account/profile', {
                    headers: { Accept: 'application/json;happier-account-profile-projection=connected-accounts-v1' },
                    signal: context.signal,
                });
                const profile = response.ok && AccountProfileSchema.safeParse(await response.json());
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
                ...(context.presentUserConfirmation?.accountErasureStoreCancellationReviewed
                    ? { storeCancellationAcknowledged: true } : {}),
                request: account.request,
            }),
            detachAbsentDeploymentTargets,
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
