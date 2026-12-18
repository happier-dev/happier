import { resolveModModifier } from '@/keyboard/bindings';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { Modal } from '@/modal';
import { acknowledgePrimaryModifierConfirmationBypass, readPrimaryModifierConfirmationBypassAcknowledgment } from '@/sync/domains/state/primaryModifierConfirmationBypassUiState';
import { t } from '@/text';

let warningOpen = false;

export async function confirmPrimaryModifierConfirmationBypass(): Promise<boolean> {
    if (warningOpen) return false;
    if (readPrimaryModifierConfirmationBypassAcknowledgment()) return true;

    warningOpen = true;
    try {
        const modifier = resolveModModifier(resolveKeyboardPlatform()) === 'meta' ? 'CMD' : 'CTRL';
        const acknowledged = await Modal.confirm(
            t('common.primaryModifierBypassWarning.title'),
            t('common.primaryModifierBypassWarning.body', { modifier }),
            {
                cancelText: t('common.cancel'),
                confirmText: t('common.primaryModifierBypassWarning.acknowledge'),
                destructive: true,
            },
        );
        if (acknowledged) acknowledgePrimaryModifierConfirmationBypass();
        return acknowledged;
    } finally {
        warningOpen = false;
    }
}
