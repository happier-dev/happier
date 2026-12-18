import * as React from 'react';

import { ScanAuthQrScreen } from '@/components/qr/ScanAuthQrScreen';
import { t } from '@/text';

export default function ScanAccountQrScreen() {
    return (
        // Approving a new device asks the connect family's question, the phone still faint at the end of the line.
        <ScanAuthQrScreen
            allowedUrlKind="account"
            homeQrEntryIntent="add_home"
            fallbackHref="/"
            testIDPrefix="scan-account"
            end="phone"
            title={t('connect.linkNewDeviceTitle')}
            subtitle={t('connect.linkNewDeviceSubtitle')}
            pasteTitle={t('connect.pasteDeviceLinkTitle')}
            permissionRequiredMessage={t('modals.cameraPermissionsRequiredToScanQr')}
            manualEntryPlaceholder={t('connect.accountUrlPlaceholder')}
            manualEntrySubmitText={t('common.continue')}
        />
    );
}
