import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierPressable, happierPageTextMetrics, useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_APP_STORE_SHORT_URL, HAPPIER_GOOGLE_PLAY_SHORT_URL } from '@happier-dev/protocol/server/urls';

import { useAuth } from '@/auth/context/AuthContext';
import {
    resolveHomeEnrollmentPresentation,
    type HomeEnrollmentPresentationModel,
} from '@/auth/pairing/pairingPresentation';
import { PairingLinkDisclosure } from '@/components/auth/pairing/PairingLinkDisclosure';
import { resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import {
    HAPPIER_APP_STORE_URL,
    HAPPIER_DESKTOP_DOWNLOAD_URL,
    HAPPIER_GOOGLE_PLAY_URL,
} from '@/constants/downloadUrls';
import { QRCode } from '@/components/qr/QRCode';
import { Typography } from '@/constants/Typography';
import { usePairingSession, type PairingContext, type PairingFailureCause, type PairingPresentation } from '@/hooks/auth/usePairingSession';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { ModalCardHeader } from '@/modal/components/card/ModalCardHeader';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { ConnectFamilyHead, type ConnectFamilyPhase } from '@/components/connectFamily/ConnectFamilyHead';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { useDeviceType } from '@/utils/platform/responsive';
import { isTextSharingAvailable, shareTextSafe } from '@/utils/ui/shareText';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';

import { useSetupBlockPanelWidth } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupSteps, type SetupStep } from '@/components/ui/setupBlocks/SetupSteps';

import { PairingQrCode } from './PairingQrCode';
import { PairingCountdown } from './PairingCountdown';
import { PairingQrMomentCanvas } from './PairingQrMoment';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { usePairingQrMoment, type PairingQrMomentSource } from './usePairingQrMoment';
import { PAIRING_QR_PALETTE } from './pairingQrPalette';

/** Who the code is for: a phone scans it; another computer opens (or pastes) its link. */
export type HomePairingPurpose = 'phone' | 'computer';
/**
 * `inline`: inside Home's Get set up row, drawn on the morph frame's surface (QR beside the text when
 * there is room). `modal`: centred, for entry points with no tile to grow. `page`: the Add your phone
 * page, which also lets the person see the link and cancel the code. `section`: one step of a page that
 * names it itself (Add a machine's Another computer): no heading or lead of its own and no inset, so the
 * code starts at the page's content edge.
 */
export type HomePairingPanelLayout = 'inline' | 'modal' | 'page' | 'section';

/** Default paper size before layout and for computer pairing. */
const QR_PAPER_PX = 240;
/** Narrower than this, the text goes under the code instead of beside it. */
const SIDE_BY_SIDE_MIN_WIDTH_PX = 560;

type PanelState =
    | Readonly<{ kind: 'making' }>
    | Readonly<{ kind: 'ready'; link: string; qrAvailable: boolean; expiresAtMs: number }>
    | Readonly<{ kind: 'adding'; device: string; retrying: boolean }>
    | Readonly<{ kind: 'joined'; device: string }>
    | Readonly<{ kind: 'failed'; cause: PairingFailureCause | null }>
    | Readonly<{ kind: 'expired' }>
    | Readonly<{ kind: 'updateRequired' }>
    | Readonly<{ kind: 'stopped' }>;

function resolvePanelState(presentation: PairingPresentation, isStarting: boolean, stopped: boolean): PanelState {
    switch (presentation.phase) {
        case 'ready':
            return { kind: 'ready', link: presentation.deepLink, qrAvailable: presentation.qrAvailable, expiresAtMs: presentation.context.expiresAtMs };
        case 'adding':
        case 'retryable_error':
            return {
                kind: 'adding',
                device: presentation.requestedDeviceLabel ?? t('homeDeviceApproval.deviceFallback'),
                retrying: presentation.phase === 'retryable_error',
            };
        case 'succeeded':
            return { kind: 'joined', device: presentation.requestedDeviceLabel ?? t('homeDeviceApproval.deviceFallback') };
        case 'invalid_request':
            return { kind: 'failed', cause: presentation.cause ?? null };
        case 'update_required':
            return { kind: 'updateRequired' };
        // A code that ran its course is replaced at once (the panel asks for a new one); one the Home
        // gave up on early is not renewed behind the person's back.
        case 'expired':
            return isRenewableExpiry(presentation.context.expiresAtMs) ? { kind: 'making' } : { kind: 'expired' };
        case 'generating':
            return stopped && !isStarting ? { kind: 'stopped' } : { kind: 'making' };
    }
}

/**
 * Whether an expired code reached the end of its life (and "New code in 0:00" is due), as opposed to
 * the Home forgetting it early. The slack covers the lifecycle noticing expiry a poll after the fact
 * seen from a clock a little ahead of the Home's.
 */
const EXPIRY_CLOCK_SLACK_MS = 1_000;
function isRenewableExpiry(expiresAtMs: number): boolean {
    return Date.now() >= expiresAtMs - EXPIRY_CLOCK_SLACK_MS;
}

function readHomeName(profileId: string | null): string {
    const profile = profileId ? getServerProfileById(profileId) : null;
    return resolveHomeDisplayName(profile) ?? t('settingsAccount.thisHome');
}

/**
 * The one surface that adds a device to a Home with a code: the QR (with the Happier mark), what to
 * do, the store links, the link itself, and the live state ("Waiting for your phone…", "New code in
 * 4:32", then who joined). It runs on the canonical pairing owner (`usePairingSession`): the code
 * exists only while this panel is mounted, a code that expires is replaced while it stays open, and
 * unmounting it cancels the live code. Home's Get set up tile grows into it, the modal shows it for
 * entry points with no tile, and the Add your phone page is built on it.
 */
export const HomePairingPanel = React.memo(function HomePairingPanel(props: Readonly<{
    purpose: HomePairingPurpose;
    layout: HomePairingPanelLayout;
    testIDPrefix: string;
    /** The saved Home the code adds a device to; the focused Home when omitted. */
    targetProfileId?: string | null;
    onClose?: () => void;
    onCompleted?: (context: PairingContext) => void;
}>) {
    const { theme } = useUnistyles();
    const auth = useAuth();
    const presented = useLayoutPresentationActive();
    const prefix = props.testIDPrefix;
    const writeClipboard = useClipboardWrite(props.targetProfileId ?? undefined);
    // Focused-Home authentication is only an admission hint. A retained Home's actual
    // credentials and identity are checked by the pairing owner, never borrowed from focus.
    const canRequestPairing = auth.isAuthenticated || Boolean(props.targetProfileId);
    const { presentation, isStarting, startPairing, cancelPairing } = usePairingSession({
        enabled: canRequestPairing,
        isAuthenticated: canRequestPairing,
        targetProfileId: props.targetProfileId ?? null,
        onCompleted: props.onCompleted,
    });
    // The phone panel's body and actions stand on the flow sheet's one gutter, as its question head does.
    const flowGutter = useFlowSheetGutterPx();
    const stackPhoneActions = useDeviceType() === 'phone';
    const [stopped, setStopped] = React.useState(false);
    const [cancelling, setCancelling] = React.useState(false);
    const [width, setWidth] = React.useState(0);
    // Inside a growing set-up block the row's width is known before this panel measures itself.
    const hintedWidth = useSetupBlockPanelWidth();

    const start = React.useCallback(async () => {
        setStopped(false);
        await startPairing();
    }, [startPairing]);

    const startOnPresent = React.useEffectEvent(() => {
        if (!stopped && presentation.phase === 'generating') void start();
    });
    React.useEffect(() => {
        if (canRequestPairing && presented) startOnPresent();
    }, [canRequestPairing, presented, startPairing]);

    // "New code in m:ss" is a promise: when the code runs out, the next one is made while the panel
    // stays open. Once per expired code, so a failure to make one ends in the failed state, not a loop.
    const expiredPairId = presented && presentation.phase === 'expired' && isRenewableExpiry(presentation.context.expiresAtMs)
        ? presentation.context.pairId
        : null;
    React.useEffect(() => {
        if (expiredPairId) void start();
    }, [expiredPairId, start]);

    const cancel = React.useCallback(async () => {
        setCancelling(true);
        try {
            const cancelled = await cancelPairing();
            if (!cancelled.ok) throw new Error(`Failed to cancel pairing session: ${cancelled.status}`);
            setStopped(true);
        } catch {
            await Modal.alertAsync(t('common.error'), t('errors.operationFailed'));
        } finally {
            setCancelling(false);
        }
    }, [cancelPairing]);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width;
        if (Number.isFinite(next) && next > 0) setWidth((current) => (current === next ? current : next));
    }, []);

    const state = resolvePanelState(presentation, isStarting, stopped);
    const invitedHomeId = 'context' in presentation ? presentation.context.target.serverId : null;
    const namedTargetId = invitedHomeId ?? (props.targetProfileId?.trim() || null);
    const focusedHome = useActiveServerSnapshot(namedTargetId === null);
    const targetHomeId = namedTargetId ?? (focusedHome.serverId || null);
    const homeName = readHomeName(targetHomeId);
    const laidOutWidth = width > 0 ? width : hintedWidth ?? 0;
    const sideBySide = props.layout !== 'modal' && laidOutWidth >= SIDE_BY_SIDE_MIN_WIDTH_PX;
    const centred = !sideBySide;
    const phone = props.purpose === 'phone';
    const link = state.kind === 'ready' ? state.link : null;
    const enrollment = resolveHomeEnrollmentPresentation({
        kind: 'trusted_home_display',
        phase: presentation.phase,
    });
    const status = (
        <View testID={`${prefix}-status`} accessibilityLiveRegion="polite" style={styles.stepStatus}>
            <PairingStatusLine
                testIDPrefix={prefix}
                state={state}
                purpose={props.purpose}
                homeName={homeName}
                phaseBodyKey={enrollment.primaryTranslationKey}
                centred
                accent={theme.colors.accent.blue}
                onNewCode={start}
                starting={isStarting}
            />
        </View>
    );

    const close = props.onClose ? (
        <View style={styles.close}>
            <IconButton
                testID={`${prefix}-close`}
                iconName="x"
                variant="plain"
                size={24}
                accessibilityLabel={t('homeSetup.close')}
                onPress={props.onClose}
            />
        </View>
    ) : null;

    if (props.layout === 'section' && !phone) {
        return (
            <View testID={`${prefix}-panel`} onLayout={onLayout}>
                <ComputerPairingSections
                    testIDPrefix={prefix}
                    state={state}
                    homeName={homeName}
                    targetHomeId={targetHomeId}
                    link={link}
                    writeClipboard={writeClipboard}
                    status={status}
                />
            </View>
        );
    }

    if (phone) {
        const actionableLink = cancelling ? null : link;
        const head = resolvePhonePanelHead(state, homeName, enrollment.primaryTranslationKey);
        const page = props.layout === 'page';
        const codeCardInset = 2 * (theme.space.s16 + StyleSheet.hairlineWidth);
        const paperSize = width > codeCardInset
            ? Math.min(PHONE_QR_PAPER_MAX_PX, Math.floor(width - codeCardInset))
            : QR_PAPER_PX;
        // The working states share one pair of steps. Terminal states use the outcome footer.
        const working = state.kind === 'making' || state.kind === 'ready' || state.kind === 'adding';
        const stepState = state.kind === 'adding' ? 'done' as const : undefined;
        const steps: readonly SetupStep[] = [
            {
                key: 'install',
                title: t('homeSetup.pairingPhoneStepInstall'),
                detail: t('homeSetup.pairingPhoneStepInstallDetail'),
                ...(stepState ? { state: stepState } : {}),
                body: (
                    <View style={styles.stores}>
                        <StoreQr testID={`${prefix}-app-store`} store={t('homeSetup.appStore')}
                            qrLink={HAPPIER_APP_STORE_SHORT_URL} listingUrl={HAPPIER_APP_STORE_URL} />
                        <StoreQr testID={`${prefix}-google-play`} store={t('homeSetup.googlePlay')}
                            qrLink={HAPPIER_GOOGLE_PLAY_SHORT_URL} listingUrl={HAPPIER_GOOGLE_PLAY_URL} />
                    </View>
                ),
            },
            {
                key: 'scan',
                testID: `${prefix}-scan-step`,
                title: t('homeSetup.pairingPhoneStepScan'),
                ...(stepState ? { state: stepState } : {}),
                body: (
                    <View style={styles.phoneScan}>
                        <View testID={`${prefix}-code-card`} onLayout={onLayout} style={styles.codeTile}>
                            <PairingCodeBlock testIDPrefix={prefix} state={state} homeName={homeName} targetHomeId={targetHomeId} paperSize={paperSize} />
                            <View testID={`${prefix}-status`} accessibilityLiveRegion="polite" style={styles.tileStatus}>
                                <PairingStatusLine
                                    testIDPrefix={prefix}
                                    state={state}
                                    purpose={props.purpose}
                                    homeName={homeName}
                                    phaseBodyKey={enrollment.primaryTranslationKey}
                                    centred
                                    presentation="tile"
                                    accent={theme.colors.accent.blue}
                                    onNewCode={start}
                                    starting={isStarting}
                                />
                            </View>
                        </View>
                        <RoundButtonSizeScope size="normal" presentation="uniform" fixed>
                            <View style={[styles.phonePair, stackPhoneActions && styles.phonePairStacked]}>
                                <View style={!stackPhoneActions && styles.phoneAction}>
                                    <CopyLinkButton testIDPrefix={prefix} link={actionableLink} writeClipboard={writeClipboard} align="fill" />
                                </View>
                                <View style={!stackPhoneActions && styles.phoneAction}>
                                    <RoundButton
                                        testID={`${prefix}-cancel`}
                                        display="ghost"
                                        title={t('homeSetup.cancelCode')}
                                        action={cancel}
                                        disabled={!actionableLink}
                                        loading={cancelling}
                                    />
                                </View>
                            </View>
                        </RoundButtonSizeScope>
                    </View>
                ),
            },
        ];
        const outcome = working ? null : (
            <PhonePanelOutcomeAction testIDPrefix={prefix} state={state} starting={isStarting} onNewCode={start}
                onClose={props.onClose} />
        );
        return (
            <View testID={`${prefix}-panel`} style={[styles.phoneRoot, page ? styles.phoneRootPage : null]}>
                <ModalCardHeader
                    presentation="question"
                    testID={head.testID ? `${prefix}-${head.testID}` : undefined}
                    top={<ConnectFamilyHead end="phone" phase={head.phase} />}
                    // One message per state: on the Settings page its header already says "Add your phone", so the
                    // panel names only the states that differ from it (Making a code, Adding…, Joined, the problems).
                    title={page && (state.kind === 'ready' || state.kind === 'stopped') ? undefined : head.title}
                    subtitle={head.subtitle}
                    titleTestID={`${prefix}-title`}
                    onClose={props.onClose}
                    closeButtonTestID={`${prefix}-close`}
                />
                {working ? (
                    <View style={[styles.phoneBody, { paddingHorizontal: page ? 0 : flowGutter }]}>
                        <SetupSteps align="centre" steps={steps} testID={`${prefix}-steps`} />
                    </View>
                ) : null}
                {outcome ? (
                    <View style={[styles.phoneFoot, { paddingHorizontal: page ? 0 : flowGutter }]}>
                        <ModalCardFooterActions>{outcome}</ModalCardFooterActions>
                    </View>
                ) : null}
                {page && link ? (
                    <PairingLinkDisclosure testIDPrefix={`${prefix}-pairing-link`} link={link} homeProfileId={props.targetProfileId ?? undefined} />
                ) : null}
            </View>
        );
    }

    return (
        <View
            testID={`${prefix}-panel`}
            onLayout={onLayout}
            style={[styles.root, props.layout === 'page' || props.layout === 'section' ? styles.rootPage : null, props.layout === 'modal' ? styles.rootModal : null]}
        >
            {close}
            <View style={sideBySide ? styles.sideBySide : styles.stacked}>
                <PairingCodeBlock testIDPrefix={prefix} state={state} homeName={homeName} targetHomeId={targetHomeId} />
                <View style={sideBySide ? styles.bodySide : styles.bodyStacked}>
                    {props.layout !== 'section' ? (
                        <>
                            <Text style={[styles.title, centred ? styles.centredText : null]}>
                                {t('homeSetup.pairingComputerTitle')}
                            </Text>
                            <Text style={[styles.body, centred ? styles.centredText : null]}>
                                {t('homeSetup.pairingComputerBody', { home: homeName })}
                            </Text>
                        </>
                    ) : null}
                    {props.layout !== 'modal' ? <ComputerPairingSteps /> : null}
                    <View style={[styles.actions, centred ? styles.actionsCentred : null]}>
                        <RoundButton
                            testID={`${prefix}-desktop-download`}
                            size="small"
                            display="secondary"
                            title={t('homeSetup.getDesktopApp')}
                            onPress={() => { void requestOpenExternalUrl(HAPPIER_DESKTOP_DOWNLOAD_URL); }}
                        />
                        {sideBySide ? <View style={styles.grow} /> : null}
                        {props.layout !== 'page' ? <CopyLinkButton testIDPrefix={prefix} link={link} writeClipboard={writeClipboard} /> : null}
                    </View>
                    <View
                        testID={`${prefix}-status`}
                        accessibilityLiveRegion="polite"
                        style={[styles.status, centred ? styles.statusCentred : null]}
                    >
                        <PairingStatusLine
                            testIDPrefix={prefix}
                            state={state}
                            purpose={props.purpose}
                            homeName={homeName}
                            phaseBodyKey={enrollment.primaryTranslationKey}
                            centred={centred}
                            accent={theme.colors.accent.blue}
                            onNewCode={start}
                            starting={isStarting}
                        />
                        {props.layout === 'page' && state.kind === 'ready' ? (
                            <RoundButton
                                testID={`${prefix}-cancel`}
                                size="small"
                                display="secondary"
                                title={t('homeSetup.cancelCode')}
                                action={cancel}
                                disabled={cancelling}
                                loading={cancelling}
                            />
                        ) : null}
                    </View>
                    {props.layout === 'page' && link ? (
                        <PairingLinkDisclosure testIDPrefix={`${prefix}-pairing-link`} link={link} homeProfileId={props.targetProfileId ?? undefined} />
                    ) : null}
                </View>
            </View>
        </View>
    );
});

/** Why no code could be made, said after "Couldn't make a code for this Home." */
function describePairingFailure(cause: PairingFailureCause, home: string): string {
    if (typeof cause !== 'string') {
        const fallback = t('homeSetup.codeFailedUnexpected');
        return resolveActionExecutionFailureMessage(cause, fallback, { closedCodesOnly: true }) ?? fallback;
    }
    switch (cause) {
        case 'home_unreachable': return t('homeSetup.codeFailedUnreachable', { home });
        case 'home_address_missing': return t('homeSetup.codeFailedNoAddress', { home });
        case 'home_identity_unverified': return t('homeSetup.codeFailedIdentity', { home });
        case 'signed_out': return t('homeSetup.codeFailedSignedOut', { home });
        case 'invite_too_large': return t('homeSetup.codeFailedTooLarge');
        case 'home_refused': return t('homeSetup.codeFailedRefused', { home });
        case 'present_user_required': return t('approvals.decisionAuthorityError');
        case 're_link_required': return t('connect.restoreWithSecretKeyInstead');
        case 'unexpected': return t('homeSetup.codeFailedUnexpected');
    }
}

type PhonePanelHead = Readonly<{ title: string; subtitle?: string; phase: ConnectFamilyPhase; testID?: string }>;

function resolvePhonePanelHead(
    state: PanelState,
    home: string,
    phaseBodyKey: HomeEnrollmentPresentationModel['primaryTranslationKey'],
): PhonePanelHead {
    switch (state.kind) {
        case 'making':
            return { title: t('homeSetup.makingCode'), phase: 'checking' };
        case 'ready':
        case 'stopped':
            return { title: t('settings.addYourPhone'), phase: 'ready' };
        case 'adding':
            return { title: t('homeSetup.addingDevice', { device: state.device }), phase: 'running' };
        case 'joined':
            return { title: t('homeSetup.deviceJoined', { device: state.device, home }), subtitle: t('homeSetup.phoneJoinedBody'),
                phase: 'joined', testID: 'complete' };
        case 'expired':
            return { title: t('homeSetup.codeExpiredTitle'), phase: 'problem', testID: 'expired' };
        case 'failed':
            return { title: state.cause === 'home_unreachable' ? t('homeSetup.homeUnreachableTitle', { home }) : t('homeSetup.codeFailed'),
                ...(state.cause ? { subtitle: describePairingFailure(state.cause, home) } : {}),
                phase: 'problem', testID: 'invalid-request' };
        case 'updateRequired':
            return { title: t('connect.updateRequiredTitle'), subtitle: t(phaseBodyKey), phase: 'problem', testID: 'update-required' };
    }
}

/** The one way on once there is no code to scan: a new one, or Done after the phone joined. */
function PhonePanelOutcomeAction(props: Readonly<{
    testIDPrefix: string;
    state: PanelState;
    starting: boolean;
    onNewCode: () => Promise<void>;
    onClose?: () => void;
}>) {
    const prefix = props.testIDPrefix;
    switch (props.state.kind) {
        case 'joined':
            return props.onClose ? <RoundButton testID={`${prefix}-done`} title={t('common.done')} onPress={props.onClose} /> : null;
        case 'expired':
        case 'stopped':
        case 'failed':
            return (
                <RoundButton
                    testID={`${prefix}-generate`}
                    title={props.state.kind === 'failed' ? t('surfaceState.tryAgain') : t('homeSetup.newCode')}
                    action={props.onNewCode}
                    disabled={props.starting}
                />
            );
        default:
            return null;
    }
}

const STORE_QR_PX = 72;

/** Width shared by the code card and its two actions on a wide screen. */
const PHONE_SCAN_MAX_WIDTH_PX = 400;
const PHONE_QR_PAPER_MAX_PX = 352;

/** A store listing as a small code the phone's camera opens, with the store's name under it. */
function StoreQr(props: Readonly<{ testID: string; store: string; qrLink: string; listingUrl: string }>) {
    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="link"
            accessibilityLabel={t('homeSetup.storeQrLabel', { store: props.store })}
            onPress={() => { void requestOpenExternalUrl(props.listingUrl); }}
            style={styles.store}
        >
            <View style={styles.storePaper}>
                <QRCode data={props.qrLink} size={STORE_QR_PX} />
            </View>
            <Text style={styles.storeLabel}>{props.store}</Text>
        </HappierPressable>
    );
}

/** The facts of the panel's state that the QR and pairing moments answer. */
function pairingQrMomentSource(state: PanelState): PairingQrMomentSource {
    switch (state.kind) {
        case 'making':
            return state;
        case 'ready':
            return { kind: 'ready', link: state.link, qrAvailable: state.qrAvailable };
        case 'adding':
            return { kind: 'adding', device: state.device };
        case 'joined':
            return { kind: 'joined', device: state.device };
        default:
            return { kind: 'other' };
    }
}

/** The code on its paper, or what stands in its place while there is none. */
function PairingCodeBlock(props: Readonly<{ testIDPrefix: string; state: PanelState; homeName: string; paperSize?: number; targetHomeId: string | null }>) {
    const { theme } = useUnistyles();
    const { state, paperSize = QR_PAPER_PX } = props;
    const moment = usePairingQrMoment(pairingQrMomentSource(state), props.targetHomeId);
    const showsCode = state.kind === 'making' || state.kind === 'ready';
    const label = state.kind === 'ready'
        ? state.qrAvailable
            ? t('homeSetup.qrLabel', { home: props.homeName })
            : `${t('connect.pairingQrTooLargeTitle')}. ${t('connect.pairingQrTooLargeBody')}`
        : undefined;
    return (
        <View
            testID={showsCode ? `${props.testIDPrefix}-qr` : `${props.testIDPrefix}-qr-placeholder`}
            accessible={label !== undefined}
            accessibilityRole={label !== undefined ? 'image' : undefined}
            accessibilityLabel={label}
            style={[styles.codeSlot, { width: paperSize, height: paperSize }]}
        >
            {moment.drawing ? (
                <PairingQrMomentCanvas
                    size={paperSize}
                    scene={moment.scene}
                    theme={moment.theme}
                    reducedMotion={moment.reducedMotion}
                    pairing={moment.pairing}
                    machines={moment.machines}
                />
            ) : state.kind === 'ready' && state.qrAvailable ? (
                <PairingQrCode link={state.link} size={paperSize} />
            ) : (
                <View style={styles.codeStandIn}>
                    {state.kind === 'ready' ? (
                        <>
                            <Text style={styles.standInTitle}>{t('connect.pairingQrTooLargeTitle')}</Text>
                            <Text style={styles.standInBody}>{t('connect.pairingQrTooLargeBody')}</Text>
                        </>
                    ) : state.kind === 'making' || state.kind === 'adding' ? (
                        <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    ) : state.kind === 'joined' ? (
                        <Icon name="check-circle" size={40} color={theme.colors.state.success.foreground} />
                    ) : (
                        <Icon name="qr-code" size={40} color={theme.colors.text.tertiary} />
                    )}
                </View>
            )}
        </View>
    );
}

function ComputerPairingSteps() {
    const steps: readonly SetupStep[] = [
        { key: 'install', title: t('homeSetup.pairingComputerStepInstall') },
        { key: 'open', title: t('homeSetup.pairingComputerStepOpen') },
        { key: 'join', title: t('homeSetup.pairingComputerStepJoin') },
    ];
    return (
        <View style={styles.steps}>
            <SetupSteps plain steps={steps} />
        </View>
    );
}

/**
 * Another machine joins by its link (lab p5 pair): three worded steps (install there, open this link
 * on it, it shows up), the link and its handover inside step 2, the live state under step 3, and the
 * same code in its own section for a device with a camera.
 */
function ComputerPairingSections(props: Readonly<{
    testIDPrefix: string;
    state: PanelState;
    homeName: string;
    targetHomeId: string | null;
    link: string | null;
    writeClipboard: ReturnType<typeof useClipboardWrite>;
    status: React.ReactNode;
}>) {
    const prefix = props.testIDPrefix;
    const link = props.link;
    // Asked per render, as the Team link handover does: a Share that does nothing is worse than none.
    const sharingAvailable = isTextSharingAvailable();
    const steps: readonly SetupStep[] = [
        {
            key: 'install',
            title: t('homeSetup.pairingComputerStepInstallTitle'),
            detail: t('homeSetup.pairingComputerStepInstallDetail'),
            action: (
                <RoundButton
                    testID={`${prefix}-desktop-download`}
                    size="small"
                    display="secondary"
                    title={t('homeSetup.getDesktopApp')}
                    onPress={() => { void requestOpenExternalUrl(HAPPIER_DESKTOP_DOWNLOAD_URL); }}
                />
            ),
        },
        {
            key: 'open',
            title: t('homeSetup.pairingComputerStepOpenTitle'),
            detail: t('homeSetup.pairingComputerBody', { home: props.homeName }),
            body: (
                <View style={styles.handover}>
                    {link ? (
                        <View style={styles.linkBox}>
                            <Text testID={`${prefix}-link`} numberOfLines={1} ellipsizeMode="middle" style={styles.linkText}>{link}</Text>
                        </View>
                    ) : null}
                    <View style={styles.handoverActions}>
                        <CopyLinkButton testIDPrefix={prefix} link={link} writeClipboard={props.writeClipboard} align="start" />
                        {sharingAvailable ? (
                            <RoundButton
                                testID={`${prefix}-share-link`}
                                size="small"
                                display="secondary"
                                title={t('homeSetup.shareLink')}
                                disabled={!link}
                                action={async () => {
                                    if (link) await shareTextSafe(link);
                                }}
                            />
                        ) : null}
                    </View>
                </View>
            ),
        },
        {
            key: 'join',
            title: t('homeSetup.pairingComputerStepJoinTitle'),
            detail: t('homeSetup.pairingComputerStepJoin'),
            body: props.status,
        },
    ];
    return (
        <>
            <ItemGroup testID={`${prefix}-steps`}>
                <SectionContentRow>
                    <SetupSteps steps={steps} />
                </SectionContentRow>
            </ItemGroup>
            <ItemGroup testID={`${prefix}-scan`} title={t('homeSetup.pairingScanTitle')} description={t('homeSetup.pairingScanBody')}>
                <SectionContentRow>
                    <View style={styles.scanCode}>
                        <PairingCodeBlock testIDPrefix={prefix} state={props.state} homeName={props.homeName} targetHomeId={props.targetHomeId} />
                    </View>
                </SectionContentRow>
            </ItemGroup>
        </>
    );
}

/**
 * Copies the code's link (the same token as the QR, so it expires with it). The link is a secret
 * that adds a device, so copying it says so right there.
 */
function CopyLinkButton(props: Readonly<{
    testIDPrefix: string;
    link: string | null;
    writeClipboard: ReturnType<typeof useClipboardWrite>;
    /** `start` inside a step, under its words; `fill` in a footer, as wide as the footer gives it; the default sits at the end of the panel's action row. */
    align?: 'start' | 'end' | 'fill';
}>) {
    const { theme } = useUnistyles();
    const feedback = useHappierCopyFeedback(4000);
    const link = props.link;
    const start = props.align === 'start';
    return (
        <View style={[styles.copy, start ? styles.copyStart : null, props.align === 'fill' ? styles.copyFill : null]}>
            <RoundButton
                testID={`${props.testIDPrefix}-copy-link`}
                size="small"
                display="secondary"
                title={t('homeSetup.copyLink')}
                leading={<Icon name="copy" size={14} color={theme.colors.text.secondary} />}
                disabled={!link}
                action={async () => {
                    if (!link) return;
                    const copied = await props.writeClipboard(link);
                    if (!copied) {
                        await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
                        return;
                    }
                    feedback.markCopied();
                }}
            />
            <CopiedPill visible={feedback.isCopied()} testID={`${props.testIDPrefix}-copy-link-feedback`} />
            {feedback.isCopied() ? (
                <Text testID={`${props.testIDPrefix}-copy-link-warning`} style={[styles.copyWarning, start ? styles.copyWarningStart : null]}>
                    {t('connect.pairingLinkSecurityWarning')}
                </Text>
            ) : null}
        </View>
    );
}

/** The live line under the actions: what the panel is doing right now. */
function PairingStatusLine(props: Readonly<{
    testIDPrefix: string;
    state: PanelState;
    purpose: HomePairingPurpose;
    homeName: string;
    /** What the lifecycle owner says for this phase (the update requirement, the retry). */
    phaseBodyKey: HomeEnrollmentPresentationModel['primaryTranslationKey'];
    centred: boolean;
    /** `tile`: under the phone code on its tile, the live line is one centred line that wraps only when it must. */
    presentation?: 'tile';
    accent: string;
    starting: boolean;
    onNewCode: () => Promise<void>;
}>) {
    const { theme } = useUnistyles();
    const prefix = props.testIDPrefix;
    const { state } = props;
    switch (state.kind) {
        case 'ready':
            if (props.presentation === 'tile') {
                return (
                    <View style={styles.statusTile}>
                        <PairingCountdown testID={`${prefix}-countdown`} expiresAtMs={state.expiresAtMs} style={[styles.countdown, styles.tileLine]}
                            formatLabel={(time) => t('homeSetup.waitingForPhoneNewCodeIn', { time })} />
                    </View>
                );
            }
            // Two quiet lines, the countdown under the sentence: side by side they overflow a phone's step
            // column and the sentence broke mid-phrase.
            return (
                <View style={styles.statusColumn}>
                    <View style={styles.statusRow}>
                        <View style={[styles.pulse, { backgroundColor: props.accent, boxShadow: `0 0 0 4px ${theme.colors.state.active.background}` }]} />
                        <Text style={styles.statusText}>
                            {t(props.purpose === 'phone' ? 'homeSetup.waitingForPhone' : 'homeSetup.waitingForComputer')}
                        </Text>
                    </View>
                    <PairingCountdown testID={`${prefix}-countdown`} expiresAtMs={state.expiresAtMs}
                        style={[styles.countdown, styles.underStatusText]} />
                </View>
            );
        case 'making':
            return (
                <View style={styles.statusRow}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    {props.presentation !== 'tile' ? <Text style={styles.statusText}>{t('homeSetup.makingCode')}</Text> : null}
                </View>
            );
        case 'adding':
            return (
                <View testID={`${prefix}-request-card`} style={styles.statusRow}>
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    <Text style={styles.statusText}>
                        {state.retrying ? t(props.phaseBodyKey) : t('homeSetup.addingDevice', { device: state.device })}
                    </Text>
                </View>
            );
        case 'joined':
            return (
                <View testID={`${prefix}-complete`} style={styles.statusRow}>
                    <Icon name="check-circle" size={16} color={theme.colors.state.success.foreground} />
                    <Text style={styles.statusStrong}>
                        {t('homeSetup.deviceJoined', { device: state.device, home: props.homeName })}
                    </Text>
                </View>
            );
        case 'failed':
            return (
                <View testID={`${prefix}-invalid-request`} style={styles.statusRow}>
                    <Text style={[styles.statusText, props.centred ? null : styles.grow]}>
                        {state.cause ? `${t('homeSetup.codeFailed')} ${describePairingFailure(state.cause, props.homeName)}` : t('homeSetup.codeFailed')}
                    </Text>
                    <RoundButton
                        testID={`${prefix}-generate`}
                        size="small"
                        display="secondary"
                        title={t('surfaceState.tryAgain')}
                        action={props.onNewCode}
                        disabled={props.starting}
                    />
                </View>
            );
        case 'expired':
            return (
                <View testID={`${prefix}-expired`} style={styles.statusRow}>
                    <Text style={[styles.statusText, props.centred ? null : styles.grow]}>{t('connect.pairingQrExpired')}</Text>
                    <RoundButton
                        testID={`${prefix}-generate`}
                        size="small"
                        display="secondary"
                        title={t('homeSetup.newCode')}
                        action={props.onNewCode}
                        disabled={props.starting}
                    />
                </View>
            );
        case 'stopped':
            return (
                <View style={styles.statusRow}>
                    {props.centred ? null : <View style={styles.grow} />}
                    <RoundButton
                        testID={`${prefix}-generate`}
                        size="small"
                        display="secondary"
                        title={t('homeSetup.newCode')}
                        action={props.onNewCode}
                        disabled={props.starting}
                    />
                </View>
            );
        case 'updateRequired':
            return (
                <View testID={`${prefix}-update-required`} style={styles.statusColumn}>
                    <Text style={styles.statusStrong}>{t('connect.updateRequiredTitle')}</Text>
                    <Text style={styles.statusText}>{t(props.phaseBodyKey)}</Text>
                </View>
            );
    }
}

const PAIRING_PULSE_SIZE_PX = 8;

const styles = StyleSheet.create((theme) => ({
    root: {
        position: 'relative',
        paddingTop: 22,
        paddingBottom: 22,
        paddingLeft: 22,
        paddingRight: theme.space.s24,
    },
    rootPage: {
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: theme.space.s4,
    },
    rootModal: {
        paddingTop: 26,
        paddingBottom: 22,
        paddingHorizontal: 28,
    },
    close: {
        position: 'absolute',
        top: 10,
        right: 10,
        zIndex: 1,
    },
    sideBySide: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 30,
    },
    stacked: {
        alignItems: 'center',
        gap: theme.space.s20,
    },
    bodySide: {
        flex: 1,
        minWidth: 0,
    },
    bodyStacked: {
        width: '100%',
        alignItems: 'center',
    },
    codeSlot: {
        flexShrink: 0,
    },
    codeStandIn: {
        flex: 1,
        borderRadius: 18,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
        alignItems: 'center',
        justifyContent: 'center',
        padding: theme.space.s16,
        gap: theme.space.s6,
    },
    standInTitle: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowTitle'),
        color: theme.colors.text.primary,
        textAlign: 'center',
    },
    standInBody: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    title: {
        ...Typography.default('semiBold'),
        fontSize: 18,
        lineHeight: 24,
        letterSpacing: -0.2,
        color: theme.colors.text.primary,
        paddingRight: 28,
    },
    body: {
        ...Typography.default(),
        ...happierPageTextMetrics('pageDescription'),
        marginTop: theme.space.s4,
        maxWidth: 460,
        color: theme.colors.text.secondary,
    },
    centredText: {
        textAlign: 'center',
        paddingRight: 0,
        alignSelf: 'center',
    },
    steps: {
        // The centred panel must give flex-based step words a width on native.
        alignSelf: 'stretch',
        marginTop: theme.space.s16,
    },
    stepText: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.primary,
    },
    stores: {
        flexDirection: 'row',
        gap: 14,
    },
    phoneRoot: {
        alignSelf: 'stretch',
    },
    phoneRootPage: {
        paddingTop: theme.space.s4,
    },
    phoneBody: {
        paddingTop: theme.space.s24,
    },
    phoneFoot: {
        paddingTop: theme.space.s24,
        paddingBottom: theme.space.s20,
    },
    phoneScan: {
        width: '100%',
        maxWidth: PHONE_SCAN_MAX_WIDTH_PX,
        alignSelf: 'center',
        gap: HAPPIER_PAGE_METRICS.sectionGapPx,
    },
    phonePair: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: HAPPIER_PAGE_METRICS.actionGapPx,
    },
    phonePairStacked: {
        flexDirection: 'column',
        alignItems: 'stretch',
    },
    phoneAction: {
        flex: 1,
    },
    tileStatus: {
        alignSelf: 'stretch',
        alignItems: 'center',
    },
    // The pairing code's tile: the hero of step 2, its live line under the code.
    codeTile: {
        alignSelf: 'stretch',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingVertical: theme.space.s20,
        paddingHorizontal: theme.space.s16,
        borderRadius: theme.borderRadius.lg,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
    },
    store: {
        alignItems: 'center',
        gap: theme.space.s6,
    },
    storePaper: {
        padding: theme.space.s4,
        borderRadius: 10,
        backgroundColor: PAIRING_QR_PALETTE.paper,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
    },
    storeLabel: {
        ...Typography.default('medium'),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.secondary,
    },
    actions: {
        marginTop: 18,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    actionsCentred: {
        justifyContent: 'center',
    },
    grow: {
        flex: 1,
    },
    copy: {
        alignItems: 'flex-end',
        gap: theme.space.s6,
    },
    copyStart: {
        alignItems: 'flex-start',
    },
    copyFill: {
        alignItems: 'stretch',
    },
    copyWarningStart: {
        textAlign: 'left',
    },
    /** Step 2's handover: the link on its own line, then Copy and Share beneath it. */
    /** A step's body lays its parts in a wrapping row: the handover takes the whole line. */
    handover: {
        width: '100%',
        minWidth: 0,
        gap: theme.space.s8,
    },
    stepStatus: {
        width: '100%',
        minWidth: 0,
    },
    linkBox: {
        alignSelf: 'stretch',
        overflow: 'hidden',
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s6,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    linkText: {
        ...Typography.mono(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.primary,
    },
    handoverActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    /** The code stands centred in its section's sheet. */
    scanCode: {
        alignItems: 'center',
        paddingVertical: theme.space.s8,
    },
    copyWarning: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        maxWidth: 280,
        color: theme.colors.text.secondary,
        textAlign: 'right',
    },
    status: {
        marginTop: theme.space.s16,
        paddingTop: 14,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
        alignSelf: 'stretch',
        gap: theme.space.s10,
    },
    statusCentred: {
        alignItems: 'center',
    },
    statusRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
    },
    statusColumn: {
        gap: theme.space.s2,
    },
    statusTile: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        columnGap: theme.space.s6,
        rowGap: theme.space.s2,
    },
    // Under the sentence, past the pulse and the row's gap.
    underStatusText: {
        marginLeft: PAIRING_PULSE_SIZE_PX + theme.space.s10,
    },
    pulse: {
        width: PAIRING_PULSE_SIZE_PX,
        height: PAIRING_PULSE_SIZE_PX,
        borderRadius: PAIRING_PULSE_SIZE_PX / 2,
    },
    statusText: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    statusStrong: {
        ...Typography.default('medium'),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    // The tile's whole sentence, which may wrap under the code.
    tileLine: {
        flexShrink: 1,
        textAlign: 'center',
    },
    countdown: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
        // The countdown is one figure: on a narrow row the sentence beside it wraps, never the time.
        flexShrink: 0,
    },
}));
