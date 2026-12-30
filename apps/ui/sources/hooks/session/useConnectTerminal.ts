import * as React from 'react';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useAuth } from '@/auth/context/AuthContext';
import { openTerminalConnectApproval } from '@/auth/terminal/terminalConnectContinuation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { parseTerminalConnectUrl, type ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';
import { canUseCurrentDeviceQrScanner } from '@/utils/platform/qrScannerSupport';

type EntryOptions = Parameters<typeof openTerminalConnectApproval>[1];
type UseConnectTerminalOptions = Readonly<{
    navigateToApproval?: EntryOptions['navigate'];
    onPresentation?: EntryOptions['onPresentation'];
    onApprovalOpened?: () => void;
}>;

export function useConnectTerminal(options?: UseConnectTerminalOptions) {
    const router = useDestinationRouter();
    const auth = useAuth();
    const [isLoading, setIsLoading] = React.useState(false);

    const openApproval = React.useCallback(async (parsed: ParsedTerminalConnectUrl | null) => {
        setIsLoading(true);
        try {
            await openTerminalConnectApproval(parsed, {
                navigate: options?.navigateToApproval ?? router.push,
                refreshAuth: auth.refreshFromActiveServer,
                isAuthenticated: auth.isAuthenticated,
                credentials: auth.credentials,
                onPresentation: options?.onPresentation,
            });
            options?.onApprovalOpened?.();
            return true;
        } finally {
            setIsLoading(false);
        }
    }, [auth.credentials, auth.isAuthenticated, auth.refreshFromActiveServer, options, router]);

    const connectTerminal = React.useCallback(async () => {
        if (!canUseCurrentDeviceQrScanner()) {
            await Modal.alertAsync(t('common.error'), t('modals.qrScannerUnavailable'), [{ text: t('common.ok') }]);
            return;
        }
        router.push('/scan/terminal');
    }, [router]);

    const connectWithUrl = React.useCallback((url: string) => openApproval(parseTerminalConnectUrl(url)), [openApproval]);
    return { connectTerminal, connectWithUrl, isLoading, openApproval };
}
