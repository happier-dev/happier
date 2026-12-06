import * as React from 'react';

import { resolveHomeKeyChallengeExpectedAudience } from '@/auth/flows/resolveHomeAuthenticationTarget';
import type { useAuth } from '@/auth/context/AuthContext';
import { isLegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { type useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { completeApiTokenSettingsSignOutEverywhere } from '@/components/settings/apiTokens/apiTokenSettingsSignOutLifecycle';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { t, type TranslationKeyNoParams } from '@/text';
import { AccountRecoveryRotationError, prepareAccountRecoveryKeyRotation } from './prepareAccountRecoveryKeyRotation';

const rotationErrorMessages = {
    invalid_backup: 'settingsAccount.rotateRecoveryKeyBackupInvalid',
    stale_binding: 'settingsAccount.rotateRecoveryKeyBackupStale',
    credential_revision_conflict: 'settingsAccount.rotateRecoveryKeyCredentialsChanged',
    invalid_proof: 'settingsAccount.rotateRecoveryKeyProofRejected',
    challenge_unavailable: 'settingsAccount.rotateRecoveryKeyTryAgain',
    history_unavailable: 'settingsAccount.rotateRecoveryKeyHistoryUnavailable',
    not_found: 'settingsAccount.rotateRecoveryKeyUnavailable',
    present_user_required: 'settingsApiTokens.errors.presentUserRequired',
    rotation_password_required: 'settingsAccount.nativePassword.currentPasswordRequired',
} as const satisfies Record<AccountRecoveryRotationError['code'], TranslationKeyNoParams>;

type RecoveryKeyDisclosure = (use: (backup: string | Uint8Array) => Promise<void>) => Promise<void>;

export function useAccountRecoveryKeyRotation(input: Readonly<{
    auth: ReturnType<typeof useAuth>;
    router: Pick<ReturnType<typeof useRouter>, 'replace'>;
    isAvailable: boolean;
    recoveryEmail: string | null;
    withRecoveryKey: RecoveryKeyDisclosure;
}>): (() => Promise<void>) | undefined {
    const { auth, router, isAvailable, recoveryEmail, withRecoveryKey } = input;
    const pending = React.useRef(false);

    const rotate = React.useCallback(async () => {
        if (pending.current) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !auth.credentials || (!recoveryEmail && !isLegacyAuthCredentials(auth.credentials))) return;
        const active = getActiveServerSnapshot();
        const audience = resolveHomeKeyChallengeExpectedAudience({ kind: 'saved_profile', profileRef: active.serverId });
        if (!audience) {
            Modal.alert(t('common.error'), t('settingsAccount.rotateRecoveryKeyFailed'));
            return;
        }
        const { serverIdentityId: homeId, origin: homeOrigin } = audience;

        pending.current = true;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const finish = () => {
            pending.current = false;
            retirement.dispose();
        };
        let openedNextModal = false;
        const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
        const alertFailure = (error?: unknown) => {
            if (!isCurrent()) return;
            const message = error instanceof AccountRecoveryRotationError
                ? rotationErrorMessages[error.code]
                : 'settingsAccount.rotateRecoveryKeyFailed';
            Modal.alert(t('common.error'), t(message));
        };
        const request: ServerFetch = async (path, init, options) => {
            if (!isCurrent()) throw new Error('action_account_scope_changed');
            const response = await serverFetch(path, { ...init, signal: controller.signal }, {
                ...options, expectedActiveServer: { serverId: active.serverId, generation: active.generation },
            });
            if (!isCurrent()) throw new Error('action_account_scope_changed');
            return response;
        };

        const prepare = async (backup: string, password: Parameters<typeof prepareAccountRecoveryKeyRotation>[0]['password']) => {
            let committed = false;
            try {
                const candidate = await prepareAccountRecoveryKeyRotation({
                    request, currentBackup: backup, password, homeId, homeOrigin, accountId: lifetime.scope.accountId,
                });
                if (!isCurrent()) return false;
                Modal.show({
                    component: SecretKeyBackupModal,
                    props: {
                        secret: candidate.backup,
                        onSaved: async () => {
                            if (committed || !isCurrent()) return;
                            committed = true;
                            try {
                                if (!await completeApiTokenSettingsSignOutEverywhere({
                                    signOutEverywhere: candidate.commit,
                                    logout: auth.logout,
                                    replace: (path) => router.replace(path),
                                })) alertFailure();
                            } catch (error) {
                                alertFailure(error);
                            } finally {
                                finish();
                            }
                        },
                    },
                    onHostUnmount: () => {
                        if (committed) return;
                        controller.abort();
                        finish();
                    },
                });
                return true;
            } catch (error) {
                alertFailure(error);
            }
            return false;
        };

        try {
            const decision = await Modal.confirm(t('settingsAccount.rotateRecoveryKey'), t('settingsAccount.rotateRecoveryKeyDescription'), {
                cancelText: t('common.cancel'), confirmText: t('settingsAccount.rotateRecoveryKey'),
                destructive: true, signal: controller.signal,
            });
            if (!decision || !isCurrent()) return;
            if (recoveryEmail) {
                let passwordAccepted = false;
                Modal.show({
                    component: RecoveryKeyUnlockModal,
                    props: {
                        email: recoveryEmail,
                        request,
                        onPasswordVerified: async (backup, password, accountId) => {
                            if (accountId !== lifetime.scope.accountId) throw new Error('action_account_scope_changed');
                            passwordAccepted = true;
                            if (!await prepare(backup, password)) finish();
                        },
                    },
                    onHostUnmount: () => {
                        if (passwordAccepted) return;
                        controller.abort();
                        finish();
                    },
                });
                openedNextModal = true;
            } else {
                // Use the canonical Home recovery-key confirmation (including phone unlock).
                await withRecoveryKey(async (backup) => {
                    if (!isCurrent() || typeof backup !== 'string') return;
                    openedNextModal = await prepare(backup, null);
                });
            }
        } catch (error) {
            alertFailure(error);
        } finally {
            if (!openedNextModal) finish();
        }
    }, [auth.credentials, auth.logout, recoveryEmail, router, withRecoveryKey]);

    return isAvailable ? rotate : undefined;
}
