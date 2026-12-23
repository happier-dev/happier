import { Modal } from '@/modal';
import { t } from '@/text';
import { credentialsForAuthenticationRefresh, holdsAccountE2eeMaterial, isLegacyAuthCredentials, TokenStorage, type AuthCredentials, type LegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { withLocalHomeRecoveryKey } from '@/components/settings/account/useRecoveryKeyDisclosure';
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
function removesSavedKey(previous: AuthCredentials, next: AuthCredentials): boolean {
    if (!holdsAccountE2eeMaterial(previous)) return false;
    const saved = credentialsForAuthenticationRefresh(previous, next);
    // A refused write removes nothing.
    if (!saved) return false;
    let sameAccount = false;
    try { sameAccount = parseToken(previous.token) === parseToken(next.token); } catch { /* Unknown Account: ask. */ }
    return !sameAccount || (isLegacyAuthCredentials(previous) && !isLegacyAuthCredentials(saved));
}

/** One Home keeps one sign-in on this device. Ask before a new one removes the key saved with the present one. */
export async function confirmAccountKeyReplacement(
    target: Readonly<{ serverUrl: string; serverId?: string }>,
    next: AuthCredentials,
): Promise<boolean> {
    const previous = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
    if (!previous || !removesSavedKey(previous, next)) return true;
    return await confirmAccountKeyDiscard({
        recoveryKey: isLegacyAuthCredentials(previous) ? previous : undefined,
        title: t('settingsAccount.accountKeyReplacement.title'),
        message: t('settingsAccount.accountKeyReplacement.message'),
        confirmText: t('settingsAccount.accountKeyReplacement.confirm'),
    });
}
