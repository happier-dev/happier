import { getCurrentAuth } from '@/auth/context/currentAuth';
import type { AuthCredentialLifecycleResult } from '@/auth/context/AuthContext';
import {
    abandonAccountEncryptionFirstKeyExternalAuth,
    recoverAccountEncryptionFirstKeyRejectedCredential,
    retryPendingAccountEncryptionFirstKeyExternalAuth,
} from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { Modal } from '@/modal';
import { presentSharedReadersEncryptionNotice } from '@/components/settings/account/presentSharedReadersEncryptionNotice';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { t } from '@/text';
import { confirmAccountKeyDiscard } from './confirmAccountKeyDiscard';
import {
    FirstKeyRecoveryModal,
    type FirstKeyRecoveryActionResult,
} from './FirstKeyRecoveryModal';

/** The Home may be gone for good. */
const confirmUnreachableHomeDiscard = (secret: string | undefined) => confirmAccountKeyDiscard({
    recoveryKey: secret ? { secret } : undefined,
    title: t('settingsAccount.firstKeyRecovery.abandonConfirmTitle'),
    message: t('settingsAccount.firstKeyRecovery.homeUnreachableWarning'),
    confirmText: t('settingsAccount.firstKeyRecovery.abandon'),
});

export async function presentFirstKeyCredentialLifecycle(
    params: Readonly<{
        /** `kept`: the mutation deliberately did not go ahead (it already told the person why). */
        run: () => Promise<AuthCredentialLifecycleResult | Readonly<{ kind: 'kept' }>>;
        finish?: () => Promise<FirstKeyRecoveryActionResult>;
        afterAbandon?: () => Promise<AuthCredentialLifecycleResult>;
        onFinishCompleted?: () => void | Promise<void>;
        onCompleted?: () => void | Promise<void>;
    }>,
): Promise<void> {
    const result = await params.run();
    if (result.kind === 'completed') {
        await params.onCompleted?.();
        return;
    }
    if (result.kind === 'recovery_failed' || result.kind === 'kept') return;

    let exactCustodyAbandoned = false;
    const outcome = await new Promise<
        'finish' | 'abandon' | 'keep'
    >((resolve) => {
        let settled = false;
        const settle = (
            nextOutcome: 'finish' | 'abandon' | 'keep',
        ) => {
            if (settled) return;
            settled = true;
            resolve(nextOutcome);
        };
        // Signing out closes this dialog while its own action is still running. That action's result decides then.
        let running = false;
        let closed = false;
        const close = () => {
            closed = true;
            if (!running) settle('keep');
        };
        const decides = (choice: 'finish' | 'abandon', action: () => Promise<FirstKeyRecoveryActionResult>) => async () => {
            running = true;
            let completed = false;
            try {
                const answer = await action();
                completed = answer.kind === 'completed';
                return answer;
            } finally {
                running = false;
                if (closed) settle(completed ? choice : 'keep');
            }
        };
        Modal.show({
            component: FirstKeyRecoveryModal,
            props: {
                finish: decides('finish', params.finish ?? (async (): Promise<
                    FirstKeyRecoveryActionResult
                > => {
                    const targetServerId =
                        result.recovery.serverId;
                    const targetServerUrl =
                        result.recovery.serverUrl;
                    if (
                        !targetServerId
                        || !targetServerUrl
                    ) {
                        return {
                            kind:
                                'recovery_failed',
                        };
                    }
                    const auth = getCurrentAuth();
                    if (!auth) {
                        return { kind: 'recovery_failed' };
                    }
                    const target = { serverId: targetServerId, serverUrl: targetServerUrl };
                    const recovered =
                        await recoverAccountEncryptionFirstKeyRejectedCredential({
                            recovery:
                                result.recovery,
                            target,
                            persistCredentials: auth.loginWithCredentials,
                        });
                    if (
                        recovered.kind
                        === 'recovery_failed'
                    ) {
                        return {
                            kind:
                                'recovery_failed',
                        };
                    }
                    if (recovered.kind === 'completed') {
                        if (recovered.sharedReadersAwaitingEncryption) presentSharedReadersEncryptionNotice();
                        return { kind: 'completed' };
                    }
                    const currentCredentials = await TokenStorage.getCredentialsForServerUrl(targetServerUrl, { serverId: targetServerId });
                    if (!currentCredentials) return { kind: 'recovery_failed' };
                    const replayed = await retryPendingAccountEncryptionFirstKeyExternalAuth({
                        currentCredentials, target, persistCredentials: auth.loginWithCredentials,
                    });
                    if (!replayed) return { kind: 'recovery_failed' };
                    if (replayed.sharedReadersAwaitingEncryption) presentSharedReadersEncryptionNotice();
                    return { kind: 'completed' };
                })),
                abandon: decides('abandon', async (): Promise<
                    FirstKeyRecoveryActionResult
                > => {
                    if (!exactCustodyAbandoned) {
                        let abandoned =
                            await abandonAccountEncryptionFirstKeyExternalAuth(
                                result.recovery,
                            );
                        if (abandoned.kind === 'home_unreachable' && await confirmUnreachableHomeDiscard(result.recovery.pending.secret)) {
                            abandoned = await abandonAccountEncryptionFirstKeyExternalAuth(result.recovery, { acceptUnreachableHome: true });
                        }
                        if (abandoned.kind !== 'abandoned') return abandoned;
                        exactCustodyAbandoned = true;
                    }
                    const mutation = await (
                        params.afterAbandon
                            ? params.afterAbandon()
                            : params.run()
                    );
                    return mutation.kind === 'completed'
                        ? { kind: 'completed' }
                        : { kind: 'recovery_failed' };
                }),
                onSettled: (outcome) => {
                    void settle(outcome);
                },
            },
            onRequestClose: close,
            onHostUnmount: close,
        });
    });
    if (outcome === 'finish') {
        if (params.onFinishCompleted) await params.onFinishCompleted();
        else if ((await params.run()).kind === 'completed') await params.onCompleted?.();
    } else if (outcome === 'abandon') {
        await params.onCompleted?.();
    }
}
