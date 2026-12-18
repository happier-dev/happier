import * as React from 'react';

import { ScanAuthQrScreen } from '@/components/qr/ScanAuthQrScreen';
import { TerminalConnectRouteBody } from '@/components/terminalConnect/TerminalConnectRouteBody';
import type { TerminalConnectPresentation } from '@/auth/terminal/terminalConnectContinuation';
import type { ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';
import { t } from '@/text';

export default function ScanTerminalQrScreen() {
    const [entry, setEntry] = React.useState<{
        presentation: TerminalConnectPresentation;
        request: ParsedTerminalConnectUrl | null;
    } | null>(null);
    if (entry) {
        return <TerminalConnectRouteBody request={entry.request} initialPresentation={entry.presentation} onScan={() => setEntry(null)} />;
    }

    return (
        // The machine stays faint until a code is read; the Connect sheet then takes its place.
        <ScanAuthQrScreen
            allowedUrlKind="terminal"
            onTerminalPresentation={(presentation, request) => setEntry({ presentation, request })}
            fallbackHref="/"
            testIDPrefix="scan-terminal"
            end="machine"
            title={t('terminal.scanTitle')}
            subtitle={t('terminal.scanBody')}
            pasteTitle={t('terminal.pasteTitle')}
            permissionRequiredMessage={t('modals.cameraPermissionsRequiredToConnectTerminal')}
            manualEntryPlaceholder={t('connect.terminalUrlPlaceholder')}
            manualEntrySubmitText={t('common.authenticate')}
        />
    );
}
