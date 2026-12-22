import * as React from 'react';
import { Platform, View } from 'react-native';
import { useNavigation, useRouter } from 'expo-router';
import type { Href } from 'expo-router';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { useAuth } from '@/auth/context/AuthContext';
import { useStorage } from '@/sync/domains/state/storageStore';
import { socketPresentsHomeOnline } from '@/sync/api/session/socketStatusPresentation';
import { PairingLinkEntryForm } from '@/components/account/restore/PairingLinkEntryForm';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import type { ConnectFamilyEnd } from '@/components/connectFamily/ConnectFamilyHead';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

import { useScannedAuthUrlProcessor } from '@/hooks/auth/useScannedAuthUrlProcessor';
import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { QrCodeScannerView } from './QrCodeScannerView';
import { useHostedScannerPreviewHeight } from './useHostedScannerPreviewHeight';

type ScanAuthQrScreenBaseProps = Readonly<{
    fallbackHref: Href;
    /** The far end of the connect family picture: what the code connects. */
    end: ConnectFamilyEnd;
    /** The question while scanning, and its lead. */
    title: string;
    subtitle: string;
    permissionRequiredMessage: string;
    /** The question while pasting the link instead. */
    pasteTitle: string;
    manualEntryPlaceholder?: string;
    manualEntrySubmitText: string;
    testIDPrefix: string;
}>;

type ScanAuthQrScreenProps = ScanAuthQrScreenBaseProps & (
    | Readonly<{
        allowedUrlKind: 'account';
        homeQrEntryIntent: HomeQrEntryIntent;
    }>
    | Readonly<{
        allowedUrlKind: 'terminal';
        homeQrEntryIntent?: never;
        onTerminalPresentation?: NonNullable<Parameters<typeof useScannedAuthUrlProcessor>[0] & {
            allowedUrlKind: 'terminal';
        }>['onPresentation'];
    }>
);

function PairingConnectionWarning(props: Readonly<{ testID: string }>) {
    const { isAuthenticated } = useAuth();
    const showWarning = useStorage((state) => state.endpointStatus === 'offline'
        || state.endpointStatus === 'auth_failed'
        || (isAuthenticated && !socketPresentsHomeOnline(state.socketStatus)));
    if (!showWarning) return null;

    return (
        <AttentionBanner
            testID={props.testID}
            title={t('connect.pairingConnectionWarningTitle')}
            description={t('connect.pairingConnectionWarningBody')}
            tone="warning"
            placement="inline"
            presentation="strip"
            announce="alert"
            accessibilityLiveRegion="polite"
        />
    );
}

export function ScanAuthQrScreen(props: ScanAuthQrScreenProps) {
    const router = useRouter();
    const navigation = useNavigation();
    const handleBack = React.useCallback(() => {
        safeRouterBack({ router, navigation, fallbackHref: props.fallbackHref });
    }, [navigation, props.fallbackHref, router] satisfies readonly [typeof navigation, Href, typeof router]);
    const showQrInstead = React.useCallback(() => {
        router.replace('/settings/add-phone');
    }, [router]);
    const [view, setView] = React.useState<'scanner' | 'paste'>('scanner');
    const [scannerPaused, setScannerPaused] = React.useState(false);
    // A refused camera titles the step plainly and makes Paste its action, the same as Restore's scanner (lab No camera).
    const [cameraRefused, setCameraRefused] = React.useState(false);
    const previewHeight = useHostedScannerPreviewHeight();
    const showScanner = React.useCallback(() => {
        setScannerPaused(false);
        setView('scanner');
    }, []);
    const processorOptions = props.allowedUrlKind === 'account'
        ? {
            allowedUrlKind: props.allowedUrlKind,
            homeQrEntryIntent: props.homeQrEntryIntent,
            onScanNewQr: showScanner,
            // A legacy account link cannot be approved here; this device's own
            // QR is the recovery the signed-in scanner can actually offer.
            onShowQrInstead: showQrInstead,
            // Add phone and Don't add close to where the person was, not back to this camera.
            navigateToApproval: router.replace,
        } as const
        : {
            allowedUrlKind: props.allowedUrlKind,
            onScanNewQr: showScanner,
            navigateToApproval: router.replace,
            onPresentation: props.onTerminalPresentation,
        } as const;
    const { processAuthUrl } = useScannedAuthUrlProcessor(processorOptions);

    // Camera and paste share one processor: the restore flow's link form is the
    // canonical manual-entry surface, so this screen switches views instead of
    // owning a second entry presentation.
    // Scanning and pasting each ask their own connect family question; the code's far end stays faint until it is read.
    const frame = (children: React.ReactNode) => (
        <ConnectFamilyFrame
            end={props.end}
            phase="checking"
            testID={`${props.testIDPrefix}-wizard`}
            title={view === 'paste' ? props.pasteTitle : cameraRefused ? t('connect.cameraRefusedTitle') : props.title}
            subtitle={view === 'paste' ? undefined : cameraRefused
                ? t(Platform.OS === 'web' ? 'connect.cameraRefusedWeb' : 'connect.cameraRefusedNative')
                : props.subtitle}
            onBack={handleBack}
        >
            {children}
        </ConnectFamilyFrame>
    );
    if (view === 'paste') {
        return frame(
            <View style={{ alignSelf: 'stretch' }}>
                <PairingConnectionWarning testID={`${props.testIDPrefix}-connection-warning`} />
                <PairingLinkEntryForm
                    onBack={showScanner}
                    onSubmit={processAuthUrl}
                    title={null}
                    placeholder={props.manualEntryPlaceholder}
                    submitLabel={props.manualEntrySubmitText}
                    backLabel={t('connect.scanItsCodeInstead')}
                />
            </View>,
        );
    }

    const manualEntryButton = (
        <RoundButton
            testID={`${props.testIDPrefix}-enter-url`}
            size="normal"
            display="inverted"
            title={t('connect.pasteLinkInstead')}
            onPress={() => setView('paste')}
        />
    );

    return frame(
        <View style={{ alignSelf: 'stretch' }}>
            <PairingConnectionWarning testID={`${props.testIDPrefix}-connection-warning`} />
            <QrCodeScannerView
                active={!scannerPaused}
                embedded
                // The question keeps its camera window in every state; a refused camera says why inside it.
                previewHeight={previewHeight}
                testIDPrefix={props.testIDPrefix}
                title={props.title}
                subtitle={props.subtitle}
                permissionRequiredMessage={props.permissionRequiredMessage}
                caption={t('connect.pointCameraAtCode')}
                onCameraRefusedChange={setCameraRefused}
                refusedAction={{ testID: `${props.testIDPrefix}-paste-link`, label: t('connect.pasteTheLink'), onPress: () => setView('paste') }}
                onScan={async (data) => {
                    if (!data.trim()) return;
                    // Pause until the person chooses a recovery action. The older-format
                    // prompt can resume the scanner before processing returns.
                    setScannerPaused(true);
                    await processAuthUrl(data.trim());
                }}
                footer={cameraRefused ? undefined : (
                    // The quiet way out spans the sheet's column, under the camera or its state.
                    <View style={{ width: '100%' }}>
                        {manualEntryButton}
                    </View>
                )}
            />
            {scannerPaused ? (
                <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, paddingHorizontal: 24, alignItems: 'center', justifyContent: 'center' }}>
                    <View style={{ width: '100%', maxWidth: 360, gap: 10 }}>
                        <RoundButton
                            testID={`${props.testIDPrefix}-scan-again`}
                            size="normal"
                            title={t('connect.scanNewQr')}
                            onPress={showScanner}
                        />
                        {manualEntryButton}
                        <RoundButton
                            testID={`${props.testIDPrefix}-cancel`}
                            size="normal"
                            display="inverted"
                            title={t('common.back')}
                            onPress={handleBack}
                        />
                    </View>
                </View>
            ) : null}
        </View>
    );
}
