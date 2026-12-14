import { resolveModModifier } from '@/keyboard/bindings';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

let warningOpen = false;

export async function confirmPrimaryModifierConfirmationBypass(): Promise<boolean> {
    if (warningOpen) return false;
    if (storage.getState().localSettings?.primaryModifierConfirmationBypassAcknowledged) return true;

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
        if (acknowledged) storage.getState().applyLocalSettings({ primaryModifierConfirmationBypassAcknowledged: true });
        return acknowledged;
    } finally {
        warningOpen = false;
    }
}
