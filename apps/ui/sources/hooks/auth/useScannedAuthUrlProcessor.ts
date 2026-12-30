import * as React from 'react';
import { useRouter, type Href } from 'expo-router';
import type { HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';

import { classifyPairingLink } from '@/auth/pairing/classifyPairingLink';
import { buildExpiredHomeQrRestoreRoutePath, buildHomeQrInviteRestoreRoutePath } from '@/auth/pairing/pairingUrl';
import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { promptLegacyPairingUpdateRequired } from '@/auth/pairing/legacyPairingUpdateRequired';
import { promptAccountConnectApprovalRequired } from '@/components/account/restore/accountConnectApprovalGuidance';
import { useConnectTerminal } from '@/hooks/session/useConnectTerminal';
import { Modal } from '@/modal';
import { t } from '@/text';

type UseScannedAuthUrlProcessorCallbacks = Readonly<{
    onError?: (error: unknown) => void;
    onScanNewQr?: () => void;
}>;

type UseScannedAuthUrlProcessorOptions = UseScannedAuthUrlProcessorCallbacks & (
    | Readonly<{
        allowedUrlKind: 'account';
        homeQrEntryIntent: HomeQrEntryIntent;
        /** Offered from the account-connect guidance only when provided. */
        onShowQrInstead?: () => void;
        /** How an approval question opens when the scanner gives up its place. */
        navigateToApproval?: (href: Href) => void;
    }>
    | Readonly<{
        allowedUrlKind: 'terminal';
        homeQrEntryIntent?: never;
        onShowQrInstead?: never;
        navigateToApproval?: NonNullable<Parameters<typeof useConnectTerminal>[0]>['navigateToApproval'];
        onPresentation?: NonNullable<Parameters<typeof useConnectTerminal>[0]>['onPresentation'];
        onApprovalOpened?: () => void;
    }>
);

export function useScannedAuthUrlProcessor(options: UseScannedAuthUrlProcessorOptions) {
    const router = useRouter();
    const terminalConnect = useConnectTerminal(options);

    const processAuthUrl = React.useCallback(async (rawUrl: string, entry: 'scan' | 'paste' = 'scan') => {
        const url = String(rawUrl ?? '').trim();
        if (!url) return false;

        const rejectAsInvalid = async () => {
            if (entry === 'scan') {
                await Modal.alertAsync(t('connect.pairingInvalidTitle'), t('modals.invalidAuthUrl'), [{ text: t('common.ok') }]);
            }
            return false;
        };

        try {
            if (options.allowedUrlKind === 'terminal') return await terminalConnect.connectWithUrl(url);
            const link = classifyPairingLink(url);
            const openPairing = (direction: HomeQrInviteV2['direction'], href: Href) => {
                (direction === 'requester_displays' ? options.navigateToApproval ?? router.push : router.push)(href);
            };
            switch (link.kind) {
                case 'home_qr_invite': {
                    const restorePath = buildHomeQrInviteRestoreRoutePath(link.rawLink, options.homeQrEntryIntent);
                    if (!restorePath) return await rejectAsInvalid();
                    openPairing(link.invite.direction, restorePath);
                    return true;
                }
                case 'expired_home_qr_invite':
                    openPairing(link.direction, buildExpiredHomeQrRestoreRoutePath(options.homeQrEntryIntent, link.direction, entry));
                    return true;
                case 'terminal_connect':
                    return await terminalConnect.openApproval(link.terminal);
                case 'account_connect': {
                    const onShowQrInstead = options.onShowQrInstead;
                    const action = await promptAccountConnectApprovalRequired({ showQr: Boolean(onShowQrInstead) });
                    if (action !== 'showQr' || !onShowQrInstead) return false;
                    onShowQrInstead();
                    return true;
                }
                case 'team_join':
                case 'source_setup':
                    // A Team join link joins a Home through its Team; the join screen owns the rest.
                    router.push(link.path);
                    return true;
                case 'legacy_pairing':
                    if (await promptLegacyPairingUpdateRequired() === 'scan_new_qr') options.onScanNewQr?.();
                    return true;
                case 'unknown':
                    return await rejectAsInvalid();
            }
        } catch (error) {
            options.onError?.(error);
            throw error;
        }
    }, [options, router, terminalConnect]);

    return {
        processAuthUrl,
        isLoading: terminalConnect.isLoading,
    };
}
