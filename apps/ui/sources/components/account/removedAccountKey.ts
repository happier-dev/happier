import { holdsAccountE2eeMaterial, isLegacyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { t } from '@/text';

/** One recovery key among the departing sign-ins is what a person must have saved. */
export function readRemovedAccountKey(signIns: readonly (AuthCredentials | null)[]): 'recovery' | 'device' | null {
    const keys = signIns.filter(signIn => signIn !== null && holdsAccountE2eeMaterial(signIn));
    return keys.length === 0 ? null : keys.some(isLegacyAuthCredentials) ? 'recovery' : 'device';
}

export function describeRemovedAccountKey(key: ReturnType<typeof readRemovedAccountKey> | 'device_or_password'): string | null {
    return key === 'recovery' ? t('settingsAccount.deviceSignIns.logoutRemovesRecoveryKey')
        : key === 'device_or_password' ? t('settingsAccount.deviceSignIns.logoutRemovesDeviceKeyPassword')
        : key === 'device' ? t('settingsAccount.deviceSignIns.logoutRemovesDeviceKey') : null;
}
