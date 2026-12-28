import type { TerminalConnectHomeFailure, TerminalConnectLinkState } from '@/auth/terminal/terminalConnectContinuation';
import type { ImperativeRouter } from 'expo-router';
import { t } from '@/text';
import { homeConnectFailureMessage } from '@/components/homes/add/homeConnectPresentation';
import { MACHINES_RAIL_ROOT } from '@/components/machines/page/machinePageHref';

import type { TerminalConnectSurfaceState } from './TerminalConnectSurface';

export const RESTORE_LINK_ENTRY_HREF = '/restore?view=link';
const SCAN_TERMINAL_HREF = '/scan/terminal';

export function terminalLinkProblemMessage(params: Readonly<{
    linkState: TerminalConnectLinkState | 'refused';
    homeFailure?: TerminalConnectHomeFailure | null;
    serverUrl?: string;
    code?: string;
    reason?: string;
    terminalApproved?: true;
    signedIn: boolean;
    navigate: ImperativeRouter['replace'];
    onRetry?: () => void;
    onScan?: () => void;
    /** Repairs this device's key for the link's Home, when that is what's missing. */
    onRepairKey?: () => void;
    onHome: () => void;
}>): TerminalConnectSurfaceState {
    const goHome = {
        testID: 'terminal-connect-go-home',
        label: t('terminal.goToHome'),
        onPress: params.onHome,
    };
    if (params.code === 'relays_missing') {
        return {
            kind: 'message',
            title: t('welcome.serverUnavailableTitle'),
            description: t('connect.browserHomeUnreachable'),
            tone: 'critical',
            action: goHome,
        };
    }
    if (params.linkState === 'refused' && params.code === 'present_user_required') {
        return {
            kind: 'message',
            title: t('connect.approveFromDeviceTitle'),
            description: t('approvals.decisionAuthorityError'),
            tone: 'critical',
            action: goHome,
        };
    }

    if (params.linkState === 'declined') {
        // The person's own answer, so it says what it did and leaves; connecting after all starts on that computer.
        return {
            kind: 'message',
            title: t('terminal.connectDeclined'),
            description: t(params.code === 'link_open' ? 'terminal.connectDeclinedLinkOpen' : 'terminal.connectDeclinedBody'),
            action: goHome,
            secondaryAction: params.onScan
                ? { testID: 'terminal-connect-next', label: t('connect.scanNewQr'), onPress: params.onScan } : undefined,
        };
    }

    // This device can't hand over the Account's keys; no other code changes that.
    if (params.linkState === 'refused' && (params.code === 'encryption_inconsistent'
        || (params.code === 'recipient_key_unavailable' && params.reason === 'encryption_inconsistent'))) {
        return {
            kind: 'message',
            title: t('modals.failedToConnectTerminal'),
            description: params.onRepairKey ? t('status.encryptedRepairNeeded') : t('settingsAccount.restoreRequiredBody'),
            tone: 'critical',
            action: params.onRepairKey
                ? { testID: 'terminal-connect-next', label: t('connect.signInShowQr'), onPress: params.onRepairKey } : goHome,
            secondaryAction: params.onRepairKey ? goHome : undefined,
        };
    }

    const linkState = params.linkState === 'refused' && params.code === 'iroh_transport_unavailable'
        ? 'unavailable' : params.linkState;
    const retry = linkState === 'unavailable' ? params.onRetry : undefined;
    const copy = (() => {
        switch (linkState) {
            case 'update_required':
                return { title: t('terminal.olderLinkTitle'), description: t('terminal.olderLinkBody') };
            case 'expired':
                return { title: t('modals.authRequestExpired'), description: t('modals.authRequestExpiredDescription') };
            case 'unavailable':
                return {
                    title: t(params.terminalApproved ? 'terminal.connectedStep.title' : 'welcome.serverUnavailableTitle'),
                    description: (params.homeFailure && homeConnectFailureMessage(params.homeFailure))
                        || t('welcome.serverUnavailableBody', { serverUrl: params.serverUrl ?? '' }),
                };
            case 'used':
                return { title: t('terminal.linkUsed'), description: t('modals.terminalConnectionAlreadyUsedDescription') };
            case 'gone':
                return { title: t('terminal.linkGone'), description: t('modals.authRequestExpiredDescription') };
            case 'refused':
                return {
                    title: t('modals.failedToConnectTerminal'),
                    description: params.code === 'plain_pairing_disabled' ? t('modals.terminalPlainPairingDisabled') : undefined,
                };
            case 'invalid':
                return { title: t('terminal.invalidConnectionLink'), description: t('terminal.incompleteLinkBody') };
        }
    })();
    // A used link was already spent on a machine: signed in, the way on is that machine in Machines. Every other problem
    // keeps its one recovery (retry, or a new link to scan or paste), named for what it gives back.
    const openMachines = linkState === 'used' && params.signedIn;
    return {
        kind: 'message',
        ...copy,
        tone: 'critical',
        action: {
            testID: 'terminal-connect-next',
            label: retry ? t('common.retry') : openMachines ? t('terminal.openMachines')
                : !params.signedIn ? t('connect.pasteTheLink')
                : params.linkState === 'expired' || params.linkState === 'gone' ? t('terminal.useNewLink')
                : params.linkState === 'invalid' ? t('terminal.scanCode') : t('connect.scanNewQr'),
            onPress: retry ?? (openMachines ? () => params.navigate(MACHINES_RAIL_ROOT) : undefined) ?? params.onScan
                ?? (() => params.navigate(params.signedIn ? SCAN_TERMINAL_HREF : RESTORE_LINK_ENTRY_HREF)),
        },
        secondaryAction: goHome,
    };
}
