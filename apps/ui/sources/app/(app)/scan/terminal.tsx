import * as React from 'react';

import { ScanAuthQrScreen } from '@/components/qr/ScanAuthQrScreen';
import { TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import { useAuth } from '@/auth/context/AuthContext';
import { readTerminalConnectQuestion, resolveTerminalConnectAccount } from '@/auth/terminal/terminalConnectContinuation';
import { t } from '@/text';

export default function ScanTerminalQrScreen() {
    const { credentials } = useAuth();
    const [hasQuestion, setHasQuestion] = React.useState(() =>
        readTerminalConnectQuestion(resolveTerminalConnectAccount(credentials))?.source === 'inline');
    if (hasQuestion) {
        return <TerminalConnectRouteBody source="inline" onScan={() => setHasQuestion(false)} />;
    }

    return (
        // The machine stays faint until a code is read; the Connect sheet then takes its place.
        <ScanAuthQrScreen
            allowedUrlKind="terminal"
            onTerminalPresentation={() => setHasQuestion(true)}
            fallbackHref="/"
            testIDPrefix="scan-terminal"
            end="machine"
            title={t('terminal.scanTitle')}
            subtitle={t('terminal.scanBody')}
            pasteTitle={t('terminal.pasteTitle')}
            permissionRequiredMessage={t('modals.cameraPermissionsRequiredToConnectTerminal')}
            manualEntryPlaceholder={t('connect.terminalUrlPlaceholder')}
        />
    );
}
