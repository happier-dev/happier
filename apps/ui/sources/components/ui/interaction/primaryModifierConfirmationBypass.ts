import { MMKV } from 'react-native-mmkv';

import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { Modal } from '@/modal';
import { t } from '@/text';

const mmkv = new MMKV();
const ACKNOWLEDGED_KEY = 'primary-modifier-confirmation-bypass-acknowledged-v1';
const ACKNOWLEDGED_VALUE = '1';
let acknowledgementInFlight: Promise<boolean> | null = null;

/**
 * The first Ctrl/Cmd+click that would bypass a confirmation must be explicit on this device.
 * The acknowledgement is device-local rather than account-synced: a new browser, phone or install
 * has not seen the warning merely because another device did.
 */
export async function confirmPrimaryModifierConfirmationBypass(): Promise<boolean> {
    if (mmkv.getString(ACKNOWLEDGED_KEY) === ACKNOWLEDGED_VALUE) return true;

    acknowledgementInFlight ??= (async () => {
        const modifier = resolveKeyboardPlatform() === 'macos' ? 'CMD' : 'CTRL';
        const acknowledged = await Modal.confirm(
            t('common.primaryModifierBypassWarning.title'),
            t('common.primaryModifierBypassWarning.body', { modifier }),
            {
                cancelText: t('common.primaryModifierBypassWarning.abort'),
                confirmText: t('common.primaryModifierBypassWarning.acknowledge'),
                destructive: true,
            },
        );
        if (!acknowledged) return false;

        mmkv.set(ACKNOWLEDGED_KEY, ACKNOWLEDGED_VALUE);
        return true;
    })().finally(() => {
        acknowledgementInFlight = null;
    });

    return acknowledgementInFlight;
}
