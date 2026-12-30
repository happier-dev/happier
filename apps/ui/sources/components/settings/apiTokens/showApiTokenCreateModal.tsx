import type { CustomModalDismissReason, IModal } from '@/modal';
import type { ReactNode } from 'react';
import { Modal } from '@/modal';
import { t } from '@/text';

import {
    createApiTokenSettingsController,
    type ApiTokenSettingsController,
    type ApiTokenSettingsToken,
} from './apiTokenSettingsController';
import { ApiTokenCreateModal } from './ApiTokenCreateModal';
import type { ApiTokenRevealCopy } from './ApiTokenReveal';

type ApiTokenCreateModalHost = Pick<IModal, 'show' | 'confirm'>;

export function showApiTokenCreateModal(
    controller: ApiTokenSettingsController,
    modal: ApiTokenCreateModalHost = Modal,
    onHostUnmount?: () => void,
    options?: Readonly<{ revealAccessory?: ReactNode; revealCopy?: ApiTokenRevealCopy }>,
): string {
    return modal.show({
        component: ApiTokenCreateModal,
        props: { controller, ...options },
        closeOnBackdrop: true,
        ...createApiTokenModalLifecycle(controller, modal, onHostUnmount),
    });
}

/**
 * Present a single newly minted API token through the existing one-time reveal modal and settle
 * `true` only after the user explicitly dismisses it (after copying or confirming they saved it).
 * Returns `false` when no modal host is mounted, the signal aborts, or the host unmounts early.
 */
export function presentApiTokenRevealModal(input: Readonly<{
    token: string;
    apiToken: ApiTokenSettingsToken;
    revealCopy?: ApiTokenRevealCopy;
    modal?: ApiTokenCreateModalHost & Pick<IModal, 'hide'>;
    signal?: AbortSignal;
}>): Promise<boolean> {
    if (input.signal?.aborted) return Promise.resolve(false);
    const modal = input.modal ?? Modal;
    const controller = createApiTokenSettingsController(undefined, undefined, {
        token: input.token,
        apiToken: input.apiToken,
    });
    return new Promise<boolean>((resolve) => {
        let settled = false;
        let userDismissed = false;
        let modalId = '';
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            input.signal?.removeEventListener('abort', onAbort);
            controller.clearReveal();
            controller.retire();
            resolve(value);
        };
        const onAbort = () => {
            if (modalId) modal.hide(modalId);
            finish(false);
        };
        const lifecycle = createApiTokenModalLifecycle(controller, modal, () => finish(userDismissed));
        modalId = modal.show({
            component: ApiTokenCreateModal,
            props: { controller, ...(input.revealCopy ? { revealCopy: input.revealCopy } : {}) },
            closeOnBackdrop: true,
            onDismissRequest: async (reason) => {
                const allowed = await lifecycle.onDismissRequest(reason);
                if (allowed) userDismissed = true;
                return allowed;
            },
            onHostUnmount: lifecycle.onHostUnmount,
        });
        if (!modalId) {
            finish(false);
            return;
        }
        input.signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** Domain-specific token sheets retain the same one-time reveal dismissal and cleanup. */
export function createApiTokenModalLifecycle(
    controller: ApiTokenSettingsController,
    modal: Pick<IModal, 'confirm'>,
    onHostUnmount?: () => void,
): Readonly<{ onDismissRequest(reason: CustomModalDismissReason): Promise<boolean>; onHostUnmount(): void }> {
    if (!controller.getState().reveal) void controller.refreshEncryptionAvailability();
    const confirmRevealDismiss = async (): Promise<boolean> => {
        try {
            return await modal.confirm(
                t('settingsApiTokens.reveal.dismissTitle'),
                t('settingsApiTokens.reveal.dismissBody'),
                {
                    cancelText: t('settingsApiTokens.reveal.copyFirst'),
                    confirmText: t('settingsApiTokens.reveal.savedIt'),
                },
            );
        } catch {
            // The one-time secret warning must never become an inescapable modal if its host fails.
            return true;
        }
    };
    return {
        onDismissRequest: async (reason: CustomModalDismissReason) => await controller.requestRevealDismiss(
            confirmRevealDismiss,
            reason,
        ),
        onHostUnmount: () => {
            controller.clearReveal();
            onHostUnmount?.();
        },
    };
}

/**
 * Edit an existing token's access in the same modal. Nothing opens when the token is no longer
 * listed; closing without saving discards the edit.
 */
export function showApiTokenEditAccessModal(
    controller: ApiTokenSettingsController,
    tokenId: string,
    modal: Pick<IModal, 'show'> = Modal,
): string | null {
    if (!controller.beginAccessEdit(tokenId)) return null;
    return modal.show({
        component: ApiTokenCreateModal,
        props: { controller, mode: 'editAccess' as const },
        closeOnBackdrop: true,
        onDismissRequest: async () => {
            controller.cancelAccessEdit();
            return true;
        },
        onHostUnmount: controller.cancelAccessEdit,
    });
}
