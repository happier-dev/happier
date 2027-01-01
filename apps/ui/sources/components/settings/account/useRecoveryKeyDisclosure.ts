import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { AccountSecurityGetResponseV1 } from '@happier-dev/protocol/auth/accountSecurity';
import * as React from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/auth/context/AuthContext';
import { isLegacyAuthCredentials, type AuthCredentials, type LegacyAuthCredentials, type RecoveryKeyReminderTarget } from '@/auth/storage/tokenStorage';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { recordRecoveryKeyHandled } from '@/components/account/useRecoveryKeyReminder';
import { Modal } from '@/modal';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import { t } from '@/text';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveHomePasswordUnlockAddress, type PasswordUnlockAddress } from '@/auth/password/recoverPasswordEnvelopeSecret';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { accountSecurityProjectionScopeKey, getCurrentAccountSecurityProjection, getLastKnownAccountSecurityProjection } from './accountSecurityProjectionStore';
import { unlockPhoneRecoveryKey } from './unlockPhoneRecoveryKey';

/**
 * Whose recovery key is opened. `home` (the default) is the signed-in Home Account: its local secret,
 * else the Home's password unlock. `account_service` is an Account on an account service: this device
 * never holds that key, so it is only ever unlocked with that Account's email and password against the
 * service itself.
 */
export type RecoveryKeySource =
    | Readonly<{ kind: 'home' }>
    | Readonly<{
        kind: 'account_service';
        request: ServerFetch;
        address: PasswordUnlockAddress;
    }>;

/** Where a request to the focused Home goes now. */
export function readFocusedHomeUnlockAddress(): PasswordUnlockAddress {
    const snapshot = getActiveServerSnapshot();
    return resolveHomePasswordUnlockAddress({
        serverUrl: snapshot.serverUrl, runtimeOrigin: resolveServerRuntimeOrigin(snapshot), homeCarrier: getActiveServerHomeCarrier(),
    });
}

/**
 * Whether this Account has a recovery key to show here, and the email whose password unlocks it. A plain
 * Account's key only signs in: no password wraps it, so just the device that holds it can show it.
 */
export function describeHomeRecoveryKey(
    projection: Pick<AccountSecurityGetResponseV1, 'encryptionMode' | 'nativeEmail' | 'password'> | null,
    credentials: AuthCredentials | null,
): Readonly<{ applicable: boolean; unlockEmail: string | null }> {
    if (projection?.encryptionMode === 'e2ee') {
        return { applicable: true, unlockEmail: projection.password.status === 'enrolled' ? projection.nativeEmail : null };
    }
    return { applicable: projection !== null && credentials !== null && isLegacyAuthCredentials(credentials), unlockEmail: null };
}

const HOME_SOURCE: RecoveryKeySource = Object.freeze({ kind: 'home' as const });

type LocalRecoveryKey = Pick<LegacyAuthCredentials, 'secret' | 'recoveryLocator'>;

async function useFormattedLocalRecoveryKey(credentials: LocalRecoveryKey, use: (key: string) => void | Promise<void>) {
    if (!credentials.recoveryLocator) return await use(credentials.secret);
    const bytes = decodeBase64(credentials.secret, 'base64url');
    try {
        await use(formatRecoveryKey(bytes, decodeBase64(credentials.recoveryLocator, 'base64url')));
    } finally {
        bytes.fill(0);
    }
}

/** Whether a key here opens only behind the device's own lock. A computer or browser has none to ask. */
export function usesPhoneUnlock() {
    return Platform.OS === 'ios' || Platform.OS === 'android';
}

/** Keeps the present-device unlock common to disclosure and recovery rotation. */
export async function withLocalHomeRecoveryKey(
    credentials: LocalRecoveryKey,
    use: (key: string) => void | Promise<void>,
    isCurrent: () => boolean,
    signal: AbortSignal,
): Promise<boolean> {
    const current = () => !signal.aborted && isCurrent();
    if (!current()) return false;
    if (usesPhoneUnlock()) {
        const outcome = await unlockPhoneRecoveryKey(current);
        if (outcome === 'failed') Modal.alert(t('settingsAccount.secretKey'), t('settingsAccount.phoneUnlockFailed'));
        if (outcome !== 'unlocked') return false;
    }
    await useFormattedLocalRecoveryKey(credentials, use);
    return true;
}

type RecoveryKeyUse = (secret: string | Uint8Array) => void | Promise<void>;

/** The backup disclosure of an opened key; "I saved it" answers `target`'s reminder. */
function showRecoveryKeyBackup(value: string | Uint8Array, target: RecoveryKeyReminderTarget) {
    Modal.show({
        component: SecretKeyBackupModal,
        props: {
            secret: value,
            onSaved: () => recordRecoveryKeyHandled(target),
        },
    });
}

/** The Home reported a change to this Account's security that this App has not read yet. */
function isShownSecurityOld(): boolean {
    const scope = getActiveServerAccountScope();
    if (!scope) return false;
    const scopeKey = accountSecurityProjectionScopeKey(scope.serverId, scope.accountId);
    return getLastKnownAccountSecurityProjection(scopeKey) !== null && getCurrentAccountSecurityProjection(scopeKey) === null;
}

/** The signed-in Home Account's key after its one check: the Home's password when it has one, else this device's own. */
async function withHomeRecoveryKey(
    credentials: LegacyAuthCredentials | null,
    recoveryEmail: string | null,
    triggerRef: FocusReturnRef | undefined,
    use: RecoveryKeyUse,
): Promise<void> {
    const lifetime = captureActiveServerAccountScopeCurrentness();
    if (!recoveryEmail) {
        if (!credentials) {
            Modal.alert(t('settingsAccount.secretKey'), t('settingsAccount.secretKeyMissing'));
            return;
        }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        try {
            await withLocalHomeRecoveryKey(credentials, use, () => lifetime.isCurrent(), controller.signal);
        } finally {
            retirement.dispose();
        }
        return;
    }
    const phoneLifetime = credentials && usesPhoneUnlock() ? captureActiveServerAccountScopeLifetime() : null;
    const unlockWithPhone = credentials && phoneLifetime ? async (signal?: AbortSignal, close?: () => void) => {
        const outcome = await unlockPhoneRecoveryKey(() => phoneLifetime.isCurrent() && !signal?.aborted);
        if (outcome === 'unlocked') {
            close?.();
            await useFormattedLocalRecoveryKey(credentials, use);
        }
        return outcome;
    } : undefined;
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
            readAddress: readFocusedHomeUnlockAddress,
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
}

/** Opens the Home Account's key without its settings page, for the reminders to save it. */
export async function discloseHomeRecoveryKey(credentials: LegacyAuthCredentials, recoveryEmail: string | null): Promise<void> {
    const target = getActiveServerSnapshot();
    await withHomeRecoveryKey(credentials, recoveryEmail, undefined, (value) => showRecoveryKeyBackup(value, target));
}

/** Whether the Home Account's key can be shown here: this device holds it, or the Home's password unlocks it. */
export function canDiscloseHomeRecoveryKey(credentials: AuthCredentials | null, recoveryEmail: string | null): boolean {
    return Boolean(recoveryEmail || (credentials && isLegacyAuthCredentials(credentials) && credentials.secret));
}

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
    /**
     * Runs `use` after the Home's password or phone unlock; at once on a computer that holds the key itself.
     * The caller owns the secret it receives and must not keep it.
     */
    withRecoveryKey: (use: RecoveryKeyUse) => Promise<void>;
}> {
    const auth = useAuth();
    // An account-service Account's key is never the Home credential's secret.
    const credentials = source.kind === 'home' && auth.credentials && isLegacyAuthCredentials(auth.credentials)
        ? auth.credentials
        : null;
    const canDisclose = source.kind === 'account_service' || canDiscloseHomeRecoveryKey(credentials, recoveryEmail);

    const withRecoveryKey = React.useCallback(async (use: RecoveryKeyUse) => {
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
                    readAddress: () => source.address,
                    onUnlocked: async (recovered) => { await use(recovered.slice()); },
                },
                focusReturnRef: triggerRef,
                onHostUnmount: () => controller.abort(),
            });
            return;
        }
        let unlockEmail = recoveryEmail;
        // On a computer an old "no password" would open the key without the check a password added elsewhere asks for.
        if (credentials && !unlockEmail && !usesPhoneUnlock() && isShownSecurityOld()) {
            const lifetime = captureActiveServerAccountScopeCurrentness();
            const check = await import('./openHomeRecoveryKey')
                .then(({ readHomeRecoveryKeyCheck }) => readHomeRecoveryKeyCheck(credentials)).catch(() => null);
            if (!lifetime.isCurrent()) return;
            if (!check?.applicable) {
                Modal.alert(t('settingsAccount.secretKey'), t('settingsAccount.nativePassword.securityFactUnavailable'));
                return;
            }
            unlockEmail = check.unlockEmail;
        }
        await withHomeRecoveryKey(credentials, unlockEmail, triggerRef, use);
    }, [credentials, recoveryEmail, source, triggerRef]);

    return React.useMemo(() => ({ canDisclose, withRecoveryKey }), [canDisclose, withRecoveryKey]);
}
