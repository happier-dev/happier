import * as React from 'react';
import { Platform, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { useRouter } from 'expo-router';

import { isRunningOnMac } from '@/utils/platform/platform';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { canUseCurrentDeviceQrScanner } from '@/utils/platform/qrScannerSupport';
import { isWebMobileLikeQrScannerHost } from '@/utils/platform/webMobileHeuristics';
import { useHomeArrivalPhase } from '@/components/hub/homeArrival';
import { StepEntranceBody } from '@/components/ui/motion/stepMotion/StepEntranceBody';
import { StepMotionLayer, useFirstRunRouteMove, useFirstRunWorkflowMotion } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { StepTransitionFrame, type StepTransitionDirection } from '@/components/ui/motion/StepTransitionFrame';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';

import { RestoreQrView, type RestoreQrViewProps } from '@/components/account/restore/RestoreQrView';
import { PairingLinkEntryForm } from '@/components/account/restore/PairingLinkEntryForm';
import {
    RestoreScanComputerQrView,
    type RestoreScanComputerQrViewProps,
} from '@/components/account/restore/RestoreScanComputerQrView';
import { classifyPairingLink } from '@/auth/pairing/classifyPairingLink';
import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { useOpenRequesterApprovalRoute } from '@/components/account/restore/useOpenRequesterApprovalRoute';

import { activeHomeNamesAnotherAddress, resolveRequestedQrTargetProfileId, resolveReverseQrTargetProfileId, useLoginLeadsWithLink } from './loginWays';
import { UnauthenticatedStepHeading } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { useStepBackOverride } from '@/components/onboarding/unauthShell/stepBack';
import type { StepWay } from '@/components/onboarding/unauthShell/StepWayWells';
import { StepWaysRow } from '@/components/onboarding/unauthShell/StepFormParts';
import { t } from '@/text';

type RestoreView = 'qr' | 'scanner' | 'paste';
type RestoreWay = RestoreView | 'terminal_link';
const RESTORE_WAY_LAYER = 'restore-way';
/** Each way is its own step: its heading, then its body a section below (the step frame's rhythm). */
const VIEW_STYLE: ViewStyle = { width: '100%', gap: 24 };

export type RestoreIndexEmbeddedProps = Readonly<{
    entryIntent: HomeQrEntryIntent;
    /** `paste` when the entry the person chose promised link entry (a device that cannot scan). */
    initialView?: RestoreView;
    reverseTargetProfileId?: string | null;
    repairAccountId?: string;
    /** The person's certificate was recognized; the step says so and why this device still needs the key. */
    certificateVerified?: boolean;
    onBack: () => void;
    onOpenSecretKeyLogin?: () => void;
    returnTo?: RestoreQrViewProps['returnTo'];
    renderAdditionalSignInWays?: RestoreQrViewProps['renderAdditionalSignInWays'];
    initialPairingLink?: string | null;
    initialResult?: RestoreScanComputerQrViewProps['initialResult'];
    onNavigationLockChange?: (locked: boolean) => void;
    onOpenLostAccess?: () => void;
    /** Takes a new device's code scanned or pasted here; by default it opens on the restore route's own sheet. */
    onRequesterInvite?: RestoreScanComputerQrViewProps['onRequesterInvite'];
}>;

export const RestoreIndexEmbedded = React.memo(function RestoreIndexEmbedded(props: RestoreIndexEmbeddedProps) {
    const { width, height } = useWindowDimensions();
    const isDesktopShell = React.useMemo(() => isDesktopHost(), []);
    const canUseScanner = canUseCurrentDeviceQrScanner();
    const isNativePhone = (Platform.OS === 'ios' || Platform.OS === 'android') && !isRunningOnMac();
    const heuristicViewport = React.useMemo(() => {
        if (Platform.OS !== 'web') {
            return { width, height };
        }
        if (!isDesktopShell) {
            return { width, height };
        }
        const screen =
            (globalThis as unknown as { screen?: unknown }).screen
            ?? (typeof window !== 'undefined' ? window.screen : null);
        const screenWidth = typeof (screen as { availWidth?: unknown } | null)?.availWidth === 'number'
            ? Number((screen as { availWidth: number }).availWidth)
            : (typeof (screen as { width?: unknown } | null)?.width === 'number' ? Number((screen as { width: number }).width) : 0);
        const screenHeight = typeof (screen as { availHeight?: unknown } | null)?.availHeight === 'number'
            ? Number((screen as { availHeight: number }).availHeight)
            : (typeof (screen as { height?: unknown } | null)?.height === 'number' ? Number((screen as { height: number }).height) : 0);
        if (Number.isFinite(screenWidth) && Number.isFinite(screenHeight) && screenWidth > 0 && screenHeight > 0) {
            return { width: screenWidth, height: screenHeight };
        }
        return { width, height };
    }, [height, isDesktopShell, width]);
    const isWebPhoneWithCamera =
        Platform.OS === 'web' && canUseScanner && isWebMobileLikeQrScannerHost(heuristicViewport);
    // Production entry point for the requester-displayed direction: an explicit caller target wins; a requested
    // Approve step is for the active Home; otherwise this device's own unambiguous observed Home.
    const offeredTargetProfileId = React.useMemo(
        () => props.reverseTargetProfileId !== undefined
            ? props.reverseTargetProfileId
            : props.repairAccountId ? null : props.initialView === 'qr' ? resolveRequestedQrTargetProfileId() : resolveReverseQrTargetProfileId(),
        [props.initialView, props.repairAccountId, props.reverseTargetProfileId],
    );
    const showScannerFirst =
        Boolean(props.initialPairingLink)
        || Boolean(props.initialResult)
        || props.entryIntent === 'add_home'
        || !offeredTargetProfileId
        || isNativePhone
        || isWebPhoneWithCamera;
    const offeredView = props.initialView ?? (showScannerFirst ? 'scanner' : 'qr');
    const firstRun = useFirstRunWorkflowMotion();
    const [ways, setWays] = React.useState<Readonly<{ history: readonly RestoreWay[]; direction: StepTransitionDirection; pastedLink?: string }>>({
        history: [], direction: 'replace',
    });
    // The camera says where to point it while it is live; a scan's result titles itself as a problem step.
    const [scannerHeading, setScannerHeading] = React.useState<'camera' | 'camera_refused' | 'result' | null>(() => (
        props.initialResult ? 'result' : props.initialPairingLink ? null : 'camera'
    ));
    // Signing in changes what this device could offer; the step stays what was pressed until Home is there.
    const arriving = useHomeArrivalPhase(phase => phase !== 'none');
    const pressed = React.useRef({ defaultView: offeredView, reverseTargetProfileId: offeredTargetProfileId });
    if (!arriving) pressed.current = { defaultView: offeredView, reverseTargetProfileId: offeredTargetProfileId };
    const { defaultView, reverseTargetProfileId } = pressed.current;
    const selectedView = ways.history.at(-1) ?? defaultView;
    const activeView = selectedView === 'qr' && props.reverseTargetProfileId === null && reverseTargetProfileId === null
        ? 'scanner' : selectedView;
    const move = (kind: 'step' | 'back', history: readonly RestoreWay[], pastedLink?: string) => {
        const commit = () => setWays({ history, direction: kind === 'step' ? 'forward' : 'backward', pastedLink });
        if (firstRun) runStepMove({ layer: RESTORE_WAY_LAYER, kind, commit });
        else commit();
    };
    const openWay = (view: RestoreWay, link?: string) => {
        if (view !== activeView || link) move('step', [...ways.history, view], link);
    };
    const previousWay = ways.history.length > 0 ? () => move('back', ways.history.slice(0, -1)) : undefined;
    const backSlot = useStepBackOverride(previousWay);
    const onBack = backSlot?.onBack ?? previousWay ?? props.onBack;
    const openPasteEntry = () => openWay('paste');
    const phone = useLoginLeadsWithLink();
    const router = useRouter();
    const moveToRoute = useFirstRunRouteMove();
    // The recovery key is its own step: the wizard's, or the standalone key route.
    const openSecretKeyLogin = props.onOpenSecretKeyLogin ?? (() => moveToRoute(() => router.push(
        props.returnTo ? { pathname: '/restore/manual', params: { returnTo: props.returnTo } } : '/restore/manual',
    )));
    const openScanner = canUseScanner ? () => openWay('scanner') : undefined;
    const openQr = reverseTargetProfileId ? () => openWay('qr') : undefined;

    // A new device's code is asked about on the restore route's family sheet, the same page a scanner hands it to.
    const openRequesterApprovalRoute = useOpenRequesterApprovalRoute(props.entryIntent);
    const openRequesterInvite = props.onRequesterInvite ?? openRequesterApprovalRoute;

    // The embedded scanner remains the owner of scanned and pasted link enrollment.
    const submitPastedPairingLink = async (link: string) => {
        openWay('scanner', link);
        return true;
    };

    const firstOpenEntry = firstRun && props.entryIntent === 'enter_home';
    const renderPasteEntry = (submit: (link: string) => Promise<boolean | 'cancelled'>, plainHttpProfileId?: string) => {
        // What to paste, in one line (lab CN_PASTE); the ways under the form name the other ways in themselves.
        const help = t('connect.signInPairingLinkHelp');
        const subtitle = firstOpenEntry && !openQr && resolveRequestedQrTargetProfileId()
            ? `${help}\n\n${t(activeHomeNamesAnotherAddress() ? 'connect.requesterHomeAddressDiffersBody' : 'connect.signInPairingLinkNeedsHttps')}`
            : help;
        return (
            <View style={VIEW_STYLE}>
                <UnauthenticatedStepHeading title={t('connect.pairingLinkPlaceholder')} subtitle={subtitle} />
                <PairingLinkEntryForm
                    embedded
                    onSubmit={submit}
                    initialLink={ways.pastedLink}
                    onBack={backSlot ? undefined : onBack}
                    // A phone focuses nothing: its keyboard would cover the ways beneath.
                    autoFocus={!phone}
                />
                {(() => {
                    const ways: StepWay[] = [
                        ...(props.entryIntent === 'enter_home' ? [{
                            testID: 'restore-open-manual', title: t('connect.secretKeyInputLabel'), iconName: 'key', onPress: openSecretKeyLogin,
                        } satisfies StepWay] : []),
                        ...(openScanner ? [{
                            testID: 'restore-sign-in-use-camera', title: t('homesJourneys.useCamera'), iconName: 'camera', onPress: openScanner,
                        } satisfies StepWay] : []),
                        ...(openQr ? [{
                            testID: 'restore-sign-in-show-qr', title: t('connect.signInShowQr'), iconName: 'qr-code', onPress: openQr,
                        } satisfies StepWay] : []),
                    ];
                    return props.renderAdditionalSignInWays
                        ? props.renderAdditionalSignInWays(undefined, ways, undefined, undefined, undefined, plainHttpProfileId)
                        : ways.length > 0 ? <StepWaysRow ways={ways} /> : null;
                })()}
            </View>
        );
    };
    const renderScanner = (renderPairingLinkEntry?: RestoreScanComputerQrViewProps['renderPairingLinkEntry']) => (
        <RestoreScanComputerQrView
            entryIntent={props.entryIntent}
            returnTo={props.returnTo}
            embedded
            initialPairingLink={ways.pastedLink ?? props.initialPairingLink}
            // A link pasted here goes back into its field.
            onInitialLinkCancelled={ways.pastedLink ? () => move('back', ways.history.slice(0, -1), ways.pastedLink) : undefined}
            initialResult={ways.history.length === 0 ? props.initialResult : undefined}
            renderPairingLinkEntry={renderPairingLinkEntry}
            onBack={onBack}
            onRequesterApproved={props.onBack}
            showBack={false}
            onOpenSecretKeyLogin={props.entryIntent === 'enter_home' ? openSecretKeyLogin : props.onOpenSecretKeyLogin}
            renderAdditionalSignInWays={props.renderAdditionalSignInWays}
            onOpenLostAccess={props.onOpenLostAccess}
            onHeadingChange={setScannerHeading}
            onOpenPairingLinkEntry={openPasteEntry}
            onShowQrInstead={openQr}
            onNavigationLockChange={props.onNavigationLockChange}
            onRequesterInvite={openRequesterInvite}
        />
    );

    const content = <>
        {activeView === 'terminal_link' ? (
            <View style={VIEW_STYLE}>
                <UnauthenticatedStepHeading title={t('terminal.connectTerminal')} />
                <PairingLinkEntryForm
                    embedded
                    fieldLabel={t('connect.enterUrlManually')}
                    placeholder={t('connect.terminalUrlPlaceholder')}
                    // A link the terminal did not finish is answered here, in the words of the page a full one opens.
                    refusedLinkMessage={`${t('terminal.invalidConnectionLink')}. ${t('terminal.incompleteLinkBody')}`}
                    onSubmit={async (link) => classifyPairingLink(link).kind === 'terminal_connect' && submitPastedPairingLink(link)}
                    onBack={backSlot ? undefined : onBack}
                />
            </View>
        ) : activeView === 'paste' ? (
            firstOpenEntry
                ? renderScanner(renderPasteEntry)
                : renderPasteEntry(submitPastedPairingLink)
        ) : activeView === 'scanner' ? (
            <View style={VIEW_STYLE}>
            {scannerHeading === 'result' ? null : scannerHeading === 'camera_refused'
                // Lab No camera: say plainly that Happier can't use the camera, and how to let it.
                ? <UnauthenticatedStepHeading title={t('connect.cameraRefusedTitle')}
                    subtitle={t(Platform.OS === 'web' ? 'connect.cameraRefusedWeb' : 'connect.cameraRefusedNative')} />
                : scannerHeading === 'camera' && props.entryIntent === 'enter_home'
                ? <UnauthenticatedStepHeading title={t('connect.pointAtComputerTitle')} subtitle={t('connect.pointAtComputerSubtitle')} />
                // Adding a Home keeps the page's own title; the sign-in words don't apply there.
                : firstOpenEntry || props.entryIntent === 'add_home' ? null
                    : <UnauthenticatedStepHeading title={t('setupOnboarding.authRestoreTitle')} subtitle={t('setupOnboarding.authRestoreSubtitle')} />}
            <StepEntranceBody>
                {renderScanner()}
            </StepEntranceBody>
            </View>
        ) : (
            <View style={VIEW_STYLE}>
            {props.certificateVerified
                ? <UnauthenticatedStepHeading title={t('welcome.certificateUnlockTitle')} subtitle={t('welcome.certificateUnlockBody')} />
                : <UnauthenticatedStepHeading title={t('connect.approveFromDeviceTitle')} subtitle={t('connect.approveFromDeviceSubtitle')} />}
            <StepEntranceBody>
                <RestoreQrView
                    entryIntent={props.entryIntent}
                    targetProfileId={reverseTargetProfileId}
                    repairAccountId={props.repairAccountId}
                    certificateVerified={props.certificateVerified}
                    returnTo={props.returnTo}
                    embedded
                    onBack={onBack}
                    onExit={props.onBack}
                    onOpenSecretKeyLogin={props.onOpenSecretKeyLogin}
                    renderAdditionalSignInWays={props.renderAdditionalSignInWays}
                    onOpenScanQr={props.repairAccountId ? undefined : openScanner}
                    onOpenPairingLinkEntry={props.repairAccountId ? undefined : openPasteEntry}
                    onNavigationLockChange={props.onNavigationLockChange}
                    onOpenLostAccess={props.onOpenLostAccess}
                    onOpenTerminalLink={props.repairAccountId ? undefined : () => openWay('terminal_link')}
                />
            </StepEntranceBody>
            </View>
        )}
    </>;

    return firstRun
        ? <StepMotionLayer layerKey={RESTORE_WAY_LAYER} stepKey={activeView} shareFocalWithParent>{content}</StepMotionLayer>
        : <StepTransitionFrame transitionKey={activeView} direction={ways.direction}>{content}</StepTransitionFrame>;
});
