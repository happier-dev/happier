import { Modal } from '@/modal';
import { t } from '@/text';
import { credentialsForAuthenticationRefresh, holdsAccountE2eeMaterial, isLegacyAuthCredentials, type AuthCredentials, type LegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { usesPhoneUnlock, withLocalHomeRecoveryKey } from '@/components/settings/account/useRecoveryKeyDisclosure';
import { readHomeCredentialsBeforeAdoption } from '@/sync/domains/server/adoptHomeProfile';
import { parseToken } from '@/utils/auth/parseToken';
import { SecretKeyBackupModal } from './SecretKeyBackupModal';

/**
 * Offer the key itself first, when this device holds one a person can keep. Whoever answers may not own that key, so it
 * opens only behind the same check as in Settings. Without it no key is shown. Then ask with what is at stake.
 */
export async function confirmAccountKeyDiscard(params: Readonly<{
    recoveryKey: Pick<LegacyAuthCredentials, 'secret' | 'recoveryLocator'> | undefined;
    title: string;
    message: string;
    confirmText: string;
}>): Promise<boolean> {
    const { recoveryKey } = params;
    if (recoveryKey) await withLocalHomeRecoveryKey(recoveryKey, secret => new Promise<void>((resolve) => {
        Modal.show({
            component: SecretKeyBackupModal,
            props: { secret, onSaved: resolve, onDefer: resolve },
            onRequestClose: () => resolve(),
            onHostUnmount: () => resolve(),
        });
    }), () => true, new AbortController().signal);
    return await Modal.confirm(params.title, params.message,
        { cancelText: t('common.cancel'), confirmText: params.confirmText, destructive: true });
}

/** Another Account's sign-in, or the same Account's with a paired device's key in place of its recovery key. */
function findSavedKeyRemoval(previous: AuthCredentials, next: AuthCredentials): 'other_account' | 'same_account' | null {
    if (!holdsAccountE2eeMaterial(previous)) return null;
    const saved = credentialsForAuthenticationRefresh(previous, next);
    // A refused write removes nothing.
    if (!saved) return null;
    let sameAccount = false;
    try { sameAccount = parseToken(previous.token) === parseToken(next.token); } catch { /* Unknown Account: ask. */ }
    if (!sameAccount) return 'other_account';
    return isLegacyAuthCredentials(previous) && !isLegacyAuthCredentials(saved) ? 'same_account' : null;
}

/** One Home keeps one sign-in on this device. Ask before a new one removes the key saved with the present one. */
export async function confirmAccountKeyReplacement(
    target: Readonly<{ serverUrl: string; serverId?: string }>,
    next: AuthCredentials,
): Promise<boolean> {
    return await confirmSavedAccountKeyReplacement(await readHomeCredentialsBeforeAdoption(target), next);
}

export async function confirmSavedAccountKeyReplacement(
    previous: AuthCredentials | null,
    next: AuthCredentials,
): Promise<boolean> {
    if (!previous) return true;
    const removal = findSavedKeyRemoval(previous, next);
    if (!removal) return true;
    const recoveryKey = isLegacyAuthCredentials(previous) ? previous : undefined;
    // Someone else may be signing in. Without a device lock to check, their own Account must not open this one's key.
    const withholdsKey = recoveryKey !== undefined && removal === 'other_account' && !usesPhoneUnlock();
    const message = t('settingsAccount.accountKeyReplacement.message');
    return await confirmAccountKeyDiscard({
        recoveryKey: withholdsKey ? undefined : recoveryKey,
        title: t('settingsAccount.accountKeyReplacement.title'),
        message: withholdsKey ? `${message}\n\n${t('settingsAccount.accountKeyReplacement.saveLater')}` : message,
        confirmText: t('settingsAccount.accountKeyReplacement.confirm'),
    });
}

/** The person decides whether to continue signing in with a key on a Plain Account. */
export async function confirmUnencryptedAccountSignIn(): Promise<boolean> {
    return await Modal.confirm(t('server.homes.accountModeDowngradeUnverifiedTitle'),
        t('server.homes.accountModeDowngradeUnverifiedDescription'),
        { cancelText: t('common.cancel'), confirmText: t('settingsAccount.keepEncryptionKeyAction') });
}
