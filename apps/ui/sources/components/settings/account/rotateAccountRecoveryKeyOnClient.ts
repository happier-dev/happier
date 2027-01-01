import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { AuthContextType } from '@/auth/context/AuthContext';
import { resolveHomeKeyChallengeExpectedAudience } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { isLegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { completeApiTokenSettingsSignOutEverywhere } from '@/components/settings/apiTokens/apiTokenSettingsSignOutLifecycle';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fetchAccountSecurity } from '@/sync/api/auth/accountSecurity';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { isAbortError } from '@/sync/http/abortError';
import type { ServerFetch } from '@/sync/http/client';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { accountSecurityProjectionScopeKey, getLastKnownAccountSecurityProjection, readAccountSecurityProjection } from './accountSecurityProjectionStore';
import { AccountRecoveryRotationError, prepareAccountRecoveryKeyRotation } from './prepareAccountRecoveryKeyRotation';
import { chooseStandingPermissions } from './standingPermissions/chooseStandingPermissions';
import { describeKeyChangeOutcome } from './standingPermissions/describeKeyChangeOutcome';
import { readSavedSignIns, type SavedSignIns } from './standingPermissions/savedSignInNames';
import { readFocusedHomeUnlockAddress, withLocalHomeRecoveryKey } from './useRecoveryKeyDisclosure';

const cancelled = { ok: true, result: { status: 'cancelled' } } as const;
const rotated = { ok: true, result: { status: 'rotated' } } as const;
let rotationPending = false;

function refuse(code: string): ActionExecuteResult {
    return { ok: false, errorCode: code, error: code };
}

/** Completes an admitted rotation entirely on the client holding the person's recovery proof. */
export async function rotateAccountRecoveryKeyOnClient(
    account: LazyActionAccountContext,
    auth: Pick<AuthContextType, 'logout'>,
    openRoute: (path: string) => void | Promise<void>,
    signal?: AbortSignal,
): Promise<ActionExecuteResult> {
    const active = getActiveServerSnapshot();
    if (!areServerProfileIdentifiersEquivalent(active.serverId, account.serverId)) return refuse('action_account_scope_changed');
    const audience = resolveHomeKeyChallengeExpectedAudience({ kind: 'saved_profile', profileRef: active.serverId });
    if (!audience) return refuse('target_unavailable');
    if (rotationPending) return refuse('action_in_progress');

    rotationPending = true;
    const retired = new AbortController();
    const retirement = account.accountLifetime.onRetire(() => retired.abort());
    const operation = mergeAbortSignals([retired.signal, signal]);
    const isCurrent = () => !operation.signal.aborted && account.accountLifetime.isCurrent();
    const request: ServerFetch = (path, init, options) => account.request(path, { ...init, signal: operation.signal }, options);
    const rotationFailure = (error: unknown) => error instanceof AccountRecoveryRotationError
        ? refuse(error.code)
        : refuse('account_recovery_rotation_failed');
    try {
        if (!isCurrent()) return cancelled;
        const scopeKey = accountSecurityProjectionScopeKey(active.serverId, account.accountId);
        const projection = getLastKnownAccountSecurityProjection(scopeKey)
            ?? await readAccountSecurityProjection(scopeKey, readSignal =>
                fetchAccountSecurity(request, readSignal, { includeEncryptionOffPreview: true }));
        if (!isCurrent()) return cancelled;
        const email = projection.password.status === 'enrolled' ? projection.nativeEmail : null;
        const localKey = isLegacyAuthCredentials(account.credentials) ? account.credentials : null;
        if (projection.recoveryKeyRotation !== 'available' || (!email && !localKey)) return refuse('not_found');

        const broker = bindUiBrokerAccount(account, operation.signal);
        return await new Promise<ActionExecuteResult>(resolve => {
            let modalId: string | undefined;
            let saving = false;
            let backupPresented = false;
            const finish = (result: ActionExecuteResult) => {
                operation.signal.removeEventListener('abort', abort);
                resolve(result);
            };
            const abort = () => {
                if (saving) return;
                if (modalId) Modal.hide(modalId);
                finish(cancelled);
            };
            const dismiss = () => {
                modalId = undefined;
                retired.abort();
            };
            operation.signal.addEventListener('abort', abort, { once: true });
            if (!isCurrent()) {
                abort();
                return;
            }
            // Read while the person is still signed in: the result names them after every sign-in has ended.
            let signIns: Promise<SavedSignIns> | undefined;
            const readSignIns = () => signIns ??= readSavedSignIns(account, operation.signal).catch(() => new Map());
            let stopped = false;
            const prepare = async (backup: string, password: Parameters<typeof prepareAccountRecoveryKeyRotation>[0]['password']) => {
                try {
                    const candidate = await prepareAccountRecoveryKeyRotation({ request, currentBackup: backup, password,
                        homeId: audience.serverIdentityId, homeOrigin: audience.origin, accountId: account.accountId,
                        ...(broker.kind === 'bound' ? {
                            broker: broker.broker,
                            chooseBrokerPermissions: async permissions => {
                                const names = await readSignIns();
                                return isCurrent() ? await chooseStandingPermissions({
                                    permissions, signIns: names, lifetime: account.accountLifetime, signal: operation.signal,
                                }) : null;
                            },
                            continueWithoutBroker: async () => {
                                if (!isCurrent()) return false;
                                const goOn = await Modal.confirm(t('standingPermissions.rotateUnreachableTitle'), t('standingPermissions.rotateUnreachableBody'),
                                    { cancelText: t('common.cancel'), confirmText: t('standingPermissions.continueAnyway'), destructive: true });
                                stopped = !goOn;
                                return goOn && isCurrent();
                            },
                        } : {}) });
                    if (!isCurrent()) return finish(cancelled);
                    if (broker.kind === 'bound') void readSignIns();
                    backupPresented = true;
                    const dismissBackup = () => { if (!saving) dismiss(); };
                    modalId = Modal.show({
                        component: SecretKeyBackupModal,
                        props: {
                            secret: candidate.backup,
                            description: t('settingsAccount.rotateRecoveryKeyBackupDescription'),
                            secondaryLabel: t('common.cancel'),
                            onSaved: async () => {
                                if (saving || !isCurrent()) return;
                                saving = true;
                                try {
                                    const completed = await completeApiTokenSettingsSignOutEverywhere({
                                        signOutEverywhere: async () => {
                                            const committed = await candidate.commit();
                                            const notice = committed === true ? null : await describeKeyChangeOutcome(committed, readSignIns);
                                            // The person is signed out next, so this is where they can still read it.
                                            if (notice) await Modal.alertAsync(t('standingPermissions.keyReplacedTitle'),
                                                `${notice.message}\n\n${t('standingPermissions.signInFirst')}`);
                                            return true;
                                        },
                                        logout: auth.logout,
                                        replace: openRoute,
                                    });
                                    finish(completed ? rotated : cancelled);
                                } catch (error) {
                                    finish(rotationFailure(error));
                                }
                            },
                        },
                        onRequestClose: dismissBackup,
                        onHostUnmount: dismissBackup,
                    });
                    if (!modalId) finish(refuse('target_unavailable'));
                } catch (error) {
                    finish(isCurrent() && !stopped && !isAbortError(error) ? rotationFailure(error) : cancelled);
                }
            };
            if (email) {
                const dismissUnlock = () => { if (!backupPresented) dismiss(); };
                modalId = Modal.show({
                    component: RecoveryKeyUnlockModal,
                    props: {
                        email,
                        request,
                        readAddress: readFocusedHomeUnlockAddress,
                        onPasswordVerified: async (backup, password, accountId) => {
                            if (accountId !== account.accountId) throw new Error('action_account_scope_changed');
                            await prepare(backup, password);
                        },
                    },
                    onRequestClose: dismissUnlock,
                    onHostUnmount: dismissUnlock,
                });
                if (!modalId) finish(refuse('target_unavailable'));
            } else if (localKey) {
                // The same phone unlock as in Settings gates the saved key.
                void withLocalHomeRecoveryKey(localKey, backup => prepare(backup, null), isCurrent, operation.signal)
                    .then(used => { if (!used) finish(cancelled); }, error => finish(rotationFailure(error)));
            }
        });
    } finally {
        operation.dispose();
        retirement.dispose();
        rotationPending = false;
    }
}
