import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import * as React from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/auth/context/AuthContext';
import { isLegacyAuthCredentials, type RecoveryKeyReminderTarget } from '@/auth/storage/tokenStorage';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { recordRecoveryKeyHandled } from '@/components/account/useRecoveryKeyReminder';
import { Modal } from '@/modal';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { t } from '@/text';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Whose recovery key is opened. `home` (the default) is the signed-in Home Account: its local secret,
 * else the Home's password unlock. `account_service` is an Account on an account service: this device
 * never holds that key, so it is only ever unlocked with that Account's email and password against the
 * service itself, and saving it answers that service's own reminder.
 */
export type RecoveryKeySource =
    | Readonly<{ kind: 'home' }>
    | Readonly<{
        kind: 'account_service';
        request: ServerFetch;
        reminderTarget: RecoveryKeyReminderTarget;
    }>;

const HOME_SOURCE: RecoveryKeySource = Object.freeze({ kind: 'home' as const });

/**
 * Check before showing or copying the recovery key. `recoveryEmail` is the
 * enrolled password's email from the Account Security projection. `triggerRef`
 * receives focus again when the modal closes.
 */
export function useRecoveryKeyDisclosure(
    recoveryEmail: string | null,
    triggerRef: FocusReturnRef,
    source: RecoveryKeySource = HOME_SOURCE,
): Readonly<{
    canDisclose: boolean;
    /** Opens the backup disclosure (the key, copy, download/share, "I saved it"). */
    open: () => void;
    /**
     * Runs `use` after the Home's password, phone unlock, or desktop confirmation.
     * The caller owns the secret it receives and must not keep it.
     */
    withRecoveryKey: (use: (secret: string | Uint8Array) => void | Promise<void>) => Promise<void>;
}> {
    const auth = useAuth();
    // An account-service Account's key is never the Home credential's secret.
    const credentials = source.kind === 'home' && auth.credentials && isLegacyAuthCredentials(auth.credentials)
        ? auth.credentials
        : null;
    const secret = credentials?.secret ?? null;
    const reminderTarget = source.kind === 'account_service' ? source.reminderTarget : undefined;
    const canDisclose = source.kind === 'account_service' || Boolean(secret || recoveryEmail);

    const showDisclosure = React.useCallback((value: string | Uint8Array) => {
        const target = reminderTarget ?? getActiveServerSnapshot();
        Modal.show({
            component: SecretKeyBackupModal,
            props: {
                secret: value,
                onSaved: () => recordRecoveryKeyHandled(target),
            },
            focusReturnRef: triggerRef,
        });
    }, [reminderTarget, triggerRef]);

    const withRecoveryKey = React.useCallback(async (use: (secret: string | Uint8Array) => void | Promise<void>) => {
        const useHomeKey = async (value: string) => {
            if (!credentials?.recoveryLocator) return await use(value);
            const bytes = decodeBase64(value);
            try {
                await use(formatRecoveryKey(bytes, decodeBase64(credentials.recoveryLocator)));
            } finally {
                bytes.fill(0);
            }
        };
        if (source.kind === 'account_service') {
            const controller = new AbortController();
            const request: ServerFetch = async (path, init, options) => {
                if (controller.signal.aborted) throw new Error('recovery_key_unlock_closed');
                return await source.request(path, { ...init, signal: controller.signal }, options);
            };
            Modal.show({
                component: RecoveryKeyUnlockModal,
                props: {
                    // The service does not disclose its login email; the person types it.
                    email: null,
                    request,
                    onUnlocked: async (recovered) => { await use(recovered.slice()); },
                },
                focusReturnRef: triggerRef,
                onHostUnmount: () => controller.abort(),
            });
            return;
        }
        const unlockOnPhone = secret !== null && (Platform.OS === 'ios' || Platform.OS === 'android');
        const lifetime = captureActiveServerAccountScopeCurrentness();
        const phoneLifetime = unlockOnPhone ? captureActiveServerAccountScopeLifetime() : null;
        const unlockWithPhone = unlockOnPhone ? async (
            signal?: AbortSignal,
            close?: () => void,
        ): Promise<'cancelled' | 'failed' | 'unlocked'> => {
            if (!phoneLifetime?.isCurrent() || signal?.aborted) return 'cancelled';
            let unlocked = false;
            try {
                const { authenticateAsync } = await import('expo-local-authentication');
                if (!phoneLifetime.isCurrent() || signal?.aborted) return 'cancelled';
                const result = await authenticateAsync({ promptMessage: t('settingsAccount.showRecoveryKey') });
                if (!result.success && (result.error === 'user_cancel' || result.error === 'system_cancel' || result.error === 'app_cancel')) {
                    return 'cancelled';
                }
                unlocked = result.success;
            } catch {
                // A development build without the module cannot unlock the key.
            }
            if (!phoneLifetime.isCurrent() || signal?.aborted) return 'cancelled';
            if (!unlocked) return 'failed';
            close?.();
            await useHomeKey(secret);
            return 'unlocked';
        } : undefined;
        if (!recoveryEmail) {
            if (!secret) {
                Modal.alert(t('settingsAccount.secretKey'), t('settingsAccount.secretKeyMissing'));
                return;
            }
            if (unlockWithPhone) {
                if (await unlockWithPhone() === 'failed') {
                    Modal.alert(t('settingsAccount.secretKey'), t('settingsAccount.phoneUnlockFailed'));
                }
                return;
            }
            const controller = new AbortController();
            const retirement = lifetime.onRetire(() => controller.abort());
            try {
                const confirmed = await Modal.confirm(t('settingsAccount.showRecoveryKey'), t('settingsAccount.backupDescription'), {
                    confirmText: t('settingsAccount.showRecoveryKey'),
                    focusReturnRef: triggerRef,
                    signal: controller.signal,
                });
                if (confirmed && lifetime.isCurrent()) await useHomeKey(secret);
            } finally {
                retirement.dispose();
            }
            return;
        }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const request = async (...args: Parameters<ServerFetch>) => {
            if (!lifetime.isCurrent() || controller.signal.aborted) throw new Error('action_account_scope_changed');
            const [path, init, options] = args;
            const response = await serverFetch(path, { ...init, signal: controller.signal }, options);
            if (!lifetime.isCurrent() || controller.signal.aborted) throw new Error('action_account_scope_changed');
            return response;
        };
        Modal.show({
            component: RecoveryKeyUnlockModal,
            props: {
                email: recoveryEmail,
                request,
                unlockWithPhone,
                onUnlocked: async (recovered) => {
                    if (lifetime.isCurrent()) await use(recovered.slice());
                },
            },
            focusReturnRef: triggerRef,
            onHostUnmount: () => {
                controller.abort();
                retirement.dispose();
            },
        });
    }, [credentials, recoveryEmail, secret, source, triggerRef]);

    const open = React.useCallback(() => fireAndForget(withRecoveryKey(showDisclosure)), [showDisclosure, withRecoveryKey]);
    return React.useMemo(() => ({ canDisclose, open, withRecoveryKey }), [canDisclose, open, withRecoveryKey]);
}
