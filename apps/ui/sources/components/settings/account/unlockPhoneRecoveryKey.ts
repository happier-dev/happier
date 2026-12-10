import { t } from '@/text';

export async function unlockPhoneRecoveryKey(isCurrent: () => boolean): Promise<'cancelled' | 'failed' | 'unlocked'> {
    if (!isCurrent()) return 'cancelled';
    let unlocked = false;
    try {
        const { authenticateAsync } = await import('expo-local-authentication');
        if (!isCurrent()) return 'cancelled';
        const result = await authenticateAsync({ promptMessage: t('settingsAccount.showRecoveryKey') });
        if (!result.success && (result.error === 'user_cancel' || result.error === 'system_cancel' || result.error === 'app_cancel')) {
            return 'cancelled';
        }
        unlocked = result.success;
    } catch {
        // A development build without the module cannot unlock the key.
    }
    if (!isCurrent()) return 'cancelled';
    return unlocked ? 'unlocked' : 'failed';
}
