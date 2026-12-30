import type { SupporterOfferV1 } from '@happier-dev/protocol';

import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { canApplySupporterCode, loadSupporterStorePackages, supportsHostedCheckout, supportsStoreCheckout } from '@/sync/domains/purchases/purchaseFlow';

import { OfferSheet, type OfferSheetProps } from './OfferSheet';

/** Whether this device can pay for the Supporter offer: hosted checkout, or a store offering on native. */
export function canPurchaseSupporterOffer(offer: SupporterOfferV1): boolean {
    return supportsHostedCheckout() || (supportsStoreCheckout() && Boolean(offer.storeOfferingId));
}

/**
 * Opens the Supporter sheet. One opener for every entry point (Plans & Supporter, a locked app icon),
 * so the account, the code-paste rule and the greeting are decided in one place.
 */
export function showSupporterOfferSheet(params: Readonly<{
    offer: SupporterOfferV1;
    actions?: OfferSheetProps['actions'];
    prefilledCode?: string | null;
    initialInterval?: 'monthly' | 'once';
    initialAmountMinor?: number;
    previewIconId?: string;
}>): void {
    const scope = captureActiveServerAccountScopeLifetime();
    if (!scope?.isCurrent()) return;
    const { profile } = storage.getState();
    Modal.show({
        component: OfferSheet,
        webPlacement: 'top',
        props: {
            offer: params.offer,
            scope,
            actions: params.actions,
            ...(supportsHostedCheckout() ? {} : {
                loadStorePackages: () => loadSupporterStorePackages(params.offer, scope.scope.accountId),
            }),
            allowCodePaste: canApplySupporterCode(),
            prefilledCode: params.prefilledCode ?? null,
            profileName: profile.firstName,
            ...(params.initialInterval ? { initialInterval: params.initialInterval } : {}),
            ...(params.initialAmountMinor !== undefined ? { initialAmountMinor: params.initialAmountMinor } : {}),
            ...(params.previewIconId ? { previewIconId: params.previewIconId } : {}),
        },
    });
}
