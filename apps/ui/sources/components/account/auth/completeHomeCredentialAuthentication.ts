import type { AuthCredentialLifecycleResult, HomeCredentialTarget } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials, type RecoveryKeyReminderTarget } from '@/auth/storage/tokenStorage';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { Modal } from '@/modal';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import { describeHomeNotAnswering } from './accountServiceFailurePresentation';

export type HomeCredentialAuthenticationCompletion = 'completed' | 'retired';

export async function discloseProvisionedRecoveryKey(
    recoverySecret: Uint8Array,
    target: RecoveryKeyReminderTarget,
    /** This device didn't keep the sign-in, so nothing could show the key later. */
    onlyCopy = false,
    description?: string,
): Promise<'saved' | 'later' | 'interrupted'> {
    const disclosureSecret = recoverySecret.slice();
    recoverySecret.fill(0);

    return await new Promise((resolve) => {
        let settled = false;
        let modalId = '';
        const settle = (result: 'saved' | 'later' | 'interrupted') => {
            if (settled) return;
            settled = true;
            // The decision is captured before resuming any destination. The
            // modal also clears on unmount, but this owner must not depend on
            // navigation successfully unmounting it to retire the bytes.
            disclosureSecret.fill(0);
            resolve(result);
        };

        try {
            modalId = Modal.show({
                component: SecretKeyBackupModal,
                props: {
                    secret: disclosureSecret,
                    ...(description ? { description } : {}),
                    onSaved: async () => {
                        await TokenStorage.setRecoveryKeyReminderDismissed(true, target).catch(() => false);
                        settle('saved');
                    },
                    onDefer: async () => {
                        if (onlyCopy && !await Modal.confirm(
                            t('settingsAccount.firstKeyRecovery.abandonConfirmTitle'), t('settingsAccount.backupDescription'),
                            { cancelText: t('settingsAccount.firstKeyRecovery.keep'), confirmText: t('settingsAccount.firstKeyRecovery.abandon'), destructive: true },
                        )) return false;
                        await TokenStorage.setRecoveryKeyReminderDismissed(false, target).catch(() => false);
                        settle('later');
                    },
                },
                // This may be the only copy of the key. The two explicit actions
                // are the truthful exits; an accidental backdrop/back dismissal
                // must not discard the one process-held disclosure before a choice.
                dismissible: false,
                closeOnBackdrop: false,
                onHostUnmount: () => settle('interrupted'),
            });
        } catch {
            settle('interrupted');
            return;
        }
        if (!modalId) {
            disclosureSecret.fill(0);
            settle('interrupted');
            return;
        }
    });
}

export async function discloseUnconfirmedProvisionedRecoveryKey(
    secret: Uint8Array, target: RecoveryKeyReminderTarget, homeUrl: string,
): Promise<void> {
    await discloseProvisionedRecoveryKey(secret, target, true, [
        describeHomeNotAnswering(homeUrl).body, t('settingsAccount.backupDescription'),
    ].join('\n\n'));
}

/**
 * Shared credential adoption and recovery-key disclosure for native Home authentication.
 *
 * A provisioned Account already exists when this runs, so credentials are
 * persisted first. Fresh E2EE creation then pauses the caller's destination
 * until the canonical recovery-key modal records Saved or Later. Process loss
 * does not invent durable secret custody: the exact existing credentials stay
 * stored, the reminder remains available, and this invocation does not finish
 * a stale destination. A credential lifecycle that does not complete raises a
 * typed refusal rather than returning a value both hosts would have to branch
 * on identically; `retired` is the one outcome a host may ignore.
 */
export async function completeHomeCredentialAuthentication(params: Readonly<{
    outcome: Readonly<{
        credentials: AuthCredentials;
        recoverySecret?: Uint8Array | null;
        reviewedCredentials?: AuthCredentials | null;
    }>;
    signInMethodId: string;
    target: HomeCredentialTarget;
    /**
     * Whose recovery key the reminder is about. Defaults to the Home `target`; an Account created on
     * an account service names that service, so the Home's own reminder is never touched.
     */
    reminderTarget?: RecoveryKeyReminderTarget;
    signal?: AbortSignal;
    loginWithCredentials: (
        credentials: AuthCredentials,
        options: Readonly<{ target: HomeCredentialTarget; signInMethodId: string; reviewedCredentials?: AuthCredentials | null }>,
    ) => Promise<AuthCredentialLifecycleResult>;
    onCompleted: () => void | Promise<void>;
}>): Promise<HomeCredentialAuthenticationCompletion> {
    const reminderTarget: RecoveryKeyReminderTarget = params.reminderTarget ?? params.target;
    // With a password the Home holds this key too, wrapped by it.
    const onlyCopy = params.signInMethodId !== 'email_password';
    const { reviewedCredentials } = params.outcome;
    const persistenceOptions = {
        target: params.target,
        signInMethodId: params.signInMethodId,
        ...(reviewedCredentials !== undefined ? { reviewedCredentials } : {}),
    };
    let persistence: AuthCredentialLifecycleResult;
    let adopted = false;
    try {
        persistence = await params.loginWithCredentials(params.outcome.credentials, persistenceOptions);
        if (persistence.kind === 'finish_encryption_setup') {
            // Keep the exact custody handle and let the existing presenter own
            // Finish/Abandon/Keep. Its retry still enters canonical adoption.
            const pending = persistence;
            let initial = true;
            await presentFirstKeyCredentialLifecycle({
                run: async () => {
                    if (initial) {
                        initial = false;
                        return pending;
                    }
                    if (params.signal?.aborted) return { kind: 'recovery_failed' };
                    return await params.loginWithCredentials(params.outcome.credentials, persistenceOptions);
                },
                onCompleted: () => { adopted = true; },
            });
        }
    } catch (cause) {
        // The Account already exists. Offer its key before propagating the adoption failure.
        if (params.outcome.recoverySecret) {
            await discloseProvisionedRecoveryKey(params.outcome.recoverySecret, reminderTarget, onlyCopy).catch(() => undefined);
        }
        throw cause;
    }
    if (persistence.kind !== 'completed' && !adopted) {
        if (params.outcome.recoverySecret) {
            await TokenStorage.setRecoveryKeyReminderDismissed(false, reminderTarget).catch(() => false);
            await discloseProvisionedRecoveryKey(params.outcome.recoverySecret, reminderTarget, onlyCopy);
        }
        if (persistence.kind === 'kept' || persistence.kind === 'finish_encryption_setup') return 'retired';
        throw new HappyError('Native credentials did not complete their lifecycle on this device', false, {
            kind: 'auth',
            code: 'operation_failed',
        });
    }

    if (params.outcome.recoverySecret) {
        // Once native provision returned a recovery key, the Account already
        // exists. A host transition caused by publishing its credentials must
        // not cancel the one canonical disclosure. Only Save/Later completes
        // the intended destination; process/modal-host loss retires it while
        // the persisted Account remains recoverable through existing Settings.
        await TokenStorage.setRecoveryKeyReminderDismissed(false, reminderTarget).catch(() => false);
        const decision = await discloseProvisionedRecoveryKey(params.outcome.recoverySecret, reminderTarget);
        if (decision === 'interrupted') return 'retired';
    } else if (params.signal?.aborted) {
        return 'retired';
    }

    await params.onCompleted();
    return 'completed';
}
