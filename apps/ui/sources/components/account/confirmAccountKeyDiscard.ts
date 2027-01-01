import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { Modal } from '@/modal';
import type { IModal } from '@/modal/types';
import { t } from '@/text';
import { credentialsForAuthenticationRefresh, holdsAccountE2eeMaterial, isLegacyAuthCredentials, type AuthCredentials, type LegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { usesPhoneUnlock, withLocalHomeRecoveryKey } from '@/components/settings/account/useRecoveryKeyDisclosure';
import { readHomeCredentialsBeforeAdoption } from '@/sync/domains/server/adoptHomeProfile';
import { parseToken } from '@/utils/auth/parseToken';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { SecretKeyBackupModal } from './SecretKeyBackupModal';

type LocalRecoveryKey = Pick<LegacyAuthCredentials, 'secret' | 'recoveryLocator'>;

function saveLocalRecoveryKey(key: LocalRecoveryKey, isCurrent: () => boolean, signal: AbortSignal) {
    return withLocalHomeRecoveryKey(key, secret => new Promise<void>((resolve) => {
        Modal.show({
            component: SecretKeyBackupModal,
            props: { secret, onSaved: resolve, onDefer: resolve },
            onRequestClose: resolve,
            onHostUnmount: resolve,
        });
    }), isCurrent, signal);
}

/** Offer the backup in the removal question when this device holds a recovery key the person can save. */
export function confirmAccountKeyRemoval(params: Readonly<{
    credentials: AuthCredentials | null;
    title: string;
    message: string;
    options?: Parameters<IModal['confirm']>[2];
    isCurrent?: () => boolean;
}>): Promise<boolean> {
    const { credentials, title, message, options, isCurrent = () => true } = params;
    if (!credentials || !isLegacyAuthCredentials(credentials)) return Modal.confirm(title, message, options);
    const parsed = parseRecoveryKey(credentials.secret);
    if (!parsed.ok) return Modal.confirm(title, message, options);
    parsed.bytes.fill(0);
    const lifetime = new AbortController();
    const signal = options?.signal ?? lifetime.signal;
    return Modal.confirm(title, message, {
        ...options,
        messageParagraphs: [{ text: message, link: {
            label: t('settingsOverview.saveRecoveryKeyTitle'),
            onPress: () => fireAndForget(saveLocalRecoveryKey(credentials,
                () => !lifetime.signal.aborted && isCurrent(), signal), { tag: 'confirmAccountKeyRemoval.save' }),
        } }],
    }).finally(() => lifetime.abort());
}

/**
 * Offer the key itself first, when this device holds one a person can keep. Whoever answers may not own that key, so it
 * opens only behind the same check as in Settings. Without it no key is shown. Then ask with what is at stake.
 */
export async function confirmAccountKeyDiscard(params: Readonly<{
    recoveryKey: LocalRecoveryKey | undefined;
    title: string;
    message: string;
    confirmText: string;
}>): Promise<boolean> {
    if (params.recoveryKey) await saveLocalRecoveryKey(params.recoveryKey, () => true, new AbortController().signal);
    return await Modal.confirm(params.title, params.message,
        { cancelText: t('common.cancel'), confirmText: params.confirmText, destructive: true });
}

/** Another Account's sign-in, or the same Account's with a paired device's key in place of its recovery key. */
function findSavedKeyRemoval(previous: AuthCredentials, next: AuthCredentials | 'new_account'): 'other_account' | 'same_account' | null {
    if (!holdsAccountE2eeMaterial(previous)) return null;
    if (next === 'new_account') return 'other_account';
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
    next: AuthCredentials | 'new_account',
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

/**
 * Review the saved Home sign-in during creation. Re-read after the answer so a renewal can
 * use the current credential and a different sign-in gets its own question.
 */
export async function reviewSavedAccountKeyBeforeCreation(
    target: Parameters<typeof readHomeCredentialsBeforeAdoption>[0],
    isCurrent: () => boolean | Promise<boolean>,
): Promise<Readonly<{ reviewedCredentials: AuthCredentials | null }> | null> {
    let previous = await readHomeCredentialsBeforeAdoption(target, 'surface');
    while (await isCurrent()) {
        if (!await confirmSavedAccountKeyReplacement(previous, 'new_account') || !await isCurrent()) return null;
        const latest = await readHomeCredentialsBeforeAdoption(target, 'surface');
        if (!await isCurrent()) return null;
        if ((latest && resolveAuthCredentialsScopeKey(latest)) === (previous && resolveAuthCredentialsScopeKey(previous))) {
            return { reviewedCredentials: latest };
        }
        previous = latest;
    }
    return null;
}

/** The person decides whether to continue signing in with a key on a Plain Account. */
export async function confirmUnencryptedAccountSignIn(): Promise<boolean> {
    return await Modal.confirm(t('server.homes.accountModeDowngradeUnverifiedTitle'),
        t('server.homes.accountModeDowngradeUnverifiedDescription'),
        { cancelText: t('common.cancel'), confirmText: t('settingsAccount.keepEncryptionKeyAction') });
}
