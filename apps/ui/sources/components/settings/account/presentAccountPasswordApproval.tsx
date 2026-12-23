import React from 'react';

import { Modal, type CustomModalInjectedProps } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { AccountEmailPasswordSection, type PasswordApprovalForm } from './AccountEmailPasswordSection';

type PasswordApprovalResult = Readonly<{ status: Parameters<PasswordApprovalForm['onComplete']>[0] }>;

function PasswordApprovalDialog(props: CustomModalInjectedProps & Readonly<{
    accountId: string;
    passwordApproval: PasswordApprovalForm;
}>) {
    return <AccountEmailPasswordSection accountId={props.accountId} passwordApproval={props.passwordApproval} />;
}

export function presentAccountPasswordApproval(
    operation: PasswordApprovalForm['operation'],
    scope: ServerAccountScope,
    signal?: AbortSignal,
): Promise<PasswordApprovalResult | ActionExecuteFailure> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const scopeChanged = { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as const;
    const cancelled = { ok: false, errorCode: 'cancelled', error: 'cancelled' } as const;
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return Promise.resolve(scopeChanged);
    if (signal?.aborted) return Promise.resolve(cancelled);

    return new Promise(resolve => {
        let settled = false;
        let modalId: string | undefined;
        const abort = () => finish(cancelled);
        const retirement = lifetime.onRetire(() => finish(scopeChanged));
        function finish(result: PasswordApprovalResult | ActionExecuteFailure) {
            if (settled) return;
            settled = true;
            retirement.dispose();
            signal?.removeEventListener('abort', abort);
            resolve(result);
            if (modalId !== undefined) Modal.hide(modalId);
        }

        signal?.addEventListener('abort', abort, { once: true });
        modalId = Modal.show({
            component: PasswordApprovalDialog,
            props: {
                accountId: scope.accountId,
                passwordApproval: {
                    operation,
                    onComplete: status => finish({ status }),
                    onCancel: abort,
                    onUnavailable: () => finish({
                        ok: false, errorCode: 'credential_revision_conflict', error: 'credential_revision_conflict',
                    }),
                },
            },
            chrome: {
                kind: 'card',
                title: operation === 'remove' ? t('settingsAccount.nativePassword.removePassword')
                    : operation === 'change' ? t('settingsAccount.nativePassword.changePassword')
                        : t('settingsAccount.nativePassword.setNewPassword'),
                testID: 'account-password-approval-dialog',
                bodyScroll: 'auto',
            },
            dismissible: false,
            onHostUnmount: abort,
        });
    });
}
