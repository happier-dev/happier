import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { getPersistenceStorage } from './persistenceStorage';
import { createPersistentUiState } from './persistentUiState';

export type SupporterAsk = 'star' | 'supporter_prompt' | 'rate';

const isDismissed = (value: unknown) => value === true;
const dismissals = createPersistentUiState('plan-offer-dismissals-v1', isDismissed);

export function isSupporterAskClosedOnDevice(ask: SupporterAsk, accountId: string): boolean {
    if (dismissals.readStrict(`supporter.ask.${ask}`, isDismissed)) return true;
    if (ask === 'rate') return false;

    // Retain a 0.2 close for the Account that made it. New closes apply to the whole device.
    const legacyKey = `supporter.ask.${accountId}.${ask}`;
    if (dismissals.readStrict(legacyKey, isDismissed)) return true;
    if (getPersistenceStorage().getBoolean(legacyKey) !== true) return false;
    dismissals.set(legacyKey, true);
    return true;
}

export function rememberSupporterAskCloseOnDevice(ask: SupporterAsk): void {
    dismissals.set(`supporter.ask.${ask}`, true);
}

function backupVaultOfferKey(scope: ServerAccountScope, checkoutId: string): string {
    return `vault-checkout-email-offered:${serverAccountScopedResourceKey(scope, checkoutId)}`;
}

export function hasOfferedBackupVaultCheckoutEmailOnDevice(scope: ServerAccountScope, checkoutId: string): boolean {
    return dismissals.readStrict(backupVaultOfferKey(scope, checkoutId), isDismissed) === true;
}

export function rememberBackupVaultCheckoutEmailOfferOnDevice(scope: ServerAccountScope, checkoutId: string): void {
    dismissals.set(backupVaultOfferKey(scope, checkoutId), true);
}
