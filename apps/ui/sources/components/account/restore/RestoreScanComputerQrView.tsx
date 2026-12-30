import * as React from 'react';
import { confirmAccountKeyReplacement } from '@/components/account/confirmAccountKeyDiscard';
import { useFirstRunRouteMove, useFirstRunWorkflowMotion } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { holdFirstArrivalStep } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useStepFocal } from '@/components/ui/motion/stepMotion/useStepFocal';
import { Platform, ScrollView, View } from 'react-native';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useHomeArrivalPhase } from '@/components/hub/homeArrival';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { useIsFocused, usePreventRemove } from 'expo-router/build/react-navigation/native/index';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { generateAuthKeyPair, authQRStart } from '@/auth/flows/qrStart';
import { NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE } from '@/sync/encryption/nativeCryptoWorker/types';
import { PAIRING_CONTENT_RELINK_REQUIRED, PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { authQRWait, waitForQrPollOrVisibilityChange, type AuthQrWaitOptions } from '@/auth/flows/qrWait';
import { isRuntimeActive, waitForRuntimeActive } from '@/utils/runtime/isRuntimeActive';
import { classifyPairingLink } from '@/auth/pairing/classifyPairingLink';
import { openTerminalConnectApproval } from '@/auth/terminal/terminalConnectContinuation';
import { useAuth } from '@/auth/context/AuthContext';
import { t, type TranslationKeyNoParams } from '@/text';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { pairingConsume, pairingRequest, pairingStart, type PairingRequestResult } from '@/sync/api/account/apiPairingAuth';
import {
    adoptHomeProfileWithCredentials,
    finalizeRetainedHomeProfileAdoption,
    HomeProfileAdoptionPartialCommitError,
    isHomeProfileAdoptionPartialCommitFailure,
    type HomeProfileAdoptionPartialCommitFailure,
} from '@/sync/domains/server/adoptHomeProfile';
import {
    computeHomeQrBindingProofV2,
    deriveHomeQrRendezvousSecretV2,
    deriveHomeQrRendezvousVerifierV2,
    type HomeQrInviteV2,
} from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import type { HomeQrEnrollmentTarget, QRAuthKeyPair } from '@/auth/flows/qrStart';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { Modal } from '@/modal';
import { confirmLinkedHomeHttpAddress } from '@/auth/flows/homeAddressTrust';
import { resolveHomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { Text } from '@/components/ui/text/Text';
import { resolveLocalDeviceLabel } from '@/utils/platform/resolveLocalDeviceLabel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Typography } from '@/constants/Typography';
import { QrCodeScannerView } from '@/components/qr/QrCodeScannerView';
import { useHostedScannerPreviewHeight } from '@/components/qr/useHostedScannerPreviewHeight';
import { PairingStatusPill, PairingStatusWaitingDot, pairingStatusStyles } from '@/components/auth/pairing/PairingStatusPill';
import { StepPrimaryButton, useStepRowBack } from '@/components/onboarding/unauthShell/stepBack';
import { stepRowBackWay, type StepWay } from '@/components/onboarding/unauthShell/StepWayWells';
import { StepActions, StepProblemHeading } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { StepFieldHelp, StepQuietAction, StepWaysRow } from '@/components/onboarding/unauthShell/StepFormParts';
import { HomeContextLine } from '@/components/onboarding/ui/ActiveRelaySummary';
import type { IconName } from '@/components/ui/icons/Icon';
import { trackAccountRestored, trackAuthEnrollmentTransientRetry } from '@/track';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { promptAccountConnectApprovalRequired } from './accountConnectApprovalGuidance';
import { admitDirectHomeQrV2, PresentUserApprovalRequiredError, resolveDescriptorApplicationOrigin, runDirectHomeQrCompletion } from '@happier-dev/cli-common/homeEnrollment';
import {
    formatEnrollmentExpiry,
    formatHomeEnrollmentTargetLabel,
    resolveHomeEnrollmentPresentation,
    resolveRequesterApprovalProblem,
    type HomeEnrollmentScannerResult,
} from '@/auth/pairing/pairingPresentation';
import { readHomeTransportFailure } from '@/sync/http/client';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { log } from '@/log';
import {
    probeServerFeaturesAtUrl, readKnownServerFeaturesSnapshot, readServerFeaturesCertificateFailure, type ServerFeaturesSnapshot,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { cancelHomeClientCertificateAttempt, commitVerifiedHomeClientCertificate } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeCertificateAttempt, type HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { readHomeCertificateConnectionFailure, type HomeClientCertificateFailure, type HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { readActiveHomeTransport } from '@/sync/domains/server/serverRuntime';
import { isServerFeaturesProbeRetryable } from '@/sync/api/capabilities/serverFeaturesProbeRetryability';
import { enrollmentPollingBackoffMs } from '@/auth/enrollment/enrollmentPollingBackoff';
import { createTrustedHomeQrCompletionAdapters } from '@/auth/pairing/trustedHomeQrCompletionAdapters';
import {
    buildHomeConnectionDescriptorForProfile,
    HomeProfileAdoptionConflictError,
    preflightHomeProfileAdoption,
    resolveLinkOnlyHomeDescriptor,
    resolveServerProfileForPortableIdentity,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { resolveHttpsHomeAddressForUnselectedHttp } from '@/sync/domains/server/homeAddressSelection';
import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { openEnrolledHomeOrReturnToShell, type OpenEnrolledHomeResult } from '@/auth/pairing/openEnrolledHome';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { EnrolledComputerSetup } from './EnrolledComputerSetup';
import type { RestoreQrViewProps } from './RestoreQrView';
import { RequesterApprovalQuestion, requesterDeviceNotAddedSentence, type RequesterApprovalStage } from './RequesterApprovalQuestion';
import { useConnectFamilyGoHome } from '@/components/connectFamily/useConnectFamilyGoHome';
import { resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';

const DESKTOP_QR_SCAN_FEATURE_ID = 'auth.pairing.boundQrV2' as const;

export type HomeQrCertificateRepair = HomeClientCertificateRepair & Readonly<{
    fallback: HomeEnrollmentScannerResult;
    signal: AbortSignal;
    dismiss: () => void;
    retryWithCertificate: (attempt: HomeCertificateAttempt) => Promise<void>;
}>;

type ScannedHomeEnrollmentPartialCommit = Readonly<{
    kind: 'partial_commit';
    error: HomeProfileAdoptionPartialCommitFailure;
}>;

function classifyScannedHomeEnrollmentPartialCommit(
    error: unknown,
): ScannedHomeEnrollmentPartialCommit | null {
    return isHomeProfileAdoptionPartialCommitFailure(error)
        ? { kind: 'partial_commit', error }
        : null;
}

function isTransientEnrollmentStatus(status: number): boolean {
    return status === 0 || status === 408 || status === 429 || status >= 500;
}

async function waitForEnrollmentRetry(params: Readonly<{
    expiresAtMs: number;
    failureCount: number;
    signal: AbortSignal;
}>): Promise<boolean> {
    const retryAtMs = Math.min(Date.now() + enrollmentPollingBackoffMs(params.failureCount), params.expiresAtMs);
    while (!params.signal.aborted && Date.now() < params.expiresAtMs) {
        if (!isRuntimeActive()) {
            await waitForRuntimeActive(params.signal);
            continue;
        }
        const remainingMs = retryAtMs - Date.now();
        if (remainingMs <= 0) return true;
        await waitForQrPollOrVisibilityChange(true, remainingMs, params.signal);
    }
    return false;
}

/**
 * Best-effort cleanup of a pending reverse-QR rendezvous row through the existing
 * pairing consume owner. Runs without the aborted attempt signal so a cancel or
 * unmount consume is not itself aborted.
 */
async function consumeReversePairingRow(pairId: string, target: HomeQrEnrollmentTarget): Promise<void> {
    await pairingConsume({ pairId, intent: 'cancel' }, target).catch(() => null);
}

const stylesheet = StyleSheet.create((theme) => ({
    scrollView: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
    },
    container: {
        flex: 1,
        alignItems: 'center',
        paddingHorizontal: theme.space.s24,
    },
    embeddedContainer: {
        flex: 0,
        paddingHorizontal: 0,
    },
    contentWrapper: {
        width: '100%',
        maxWidth: 560,
        paddingVertical: 28,
    },
    embeddedContentWrapper: {
        paddingVertical: 0,
    },
    title: {
        ...Typography.variant('display'),
        color: theme.colors.text.primary,
        marginBottom: theme.space.s8,
        textAlign: 'center',
    },
    subtitle: {
        fontSize: 16,
        color: theme.colors.text.secondary,
        lineHeight: 24,
        textAlign: 'center',
        ...Typography.default(),
    },
    statusCard: {
        marginTop: theme.space.s12,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 14,
        paddingHorizontal: theme.space.s16,
        paddingVertical: 14,
        backgroundColor: theme.colors.surface.base,
    },
    embeddedStatusCard: {
        marginTop: theme.space.s10,
    },
    detailLabel: {
        marginTop: theme.space.s12,
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    identityValue: {
        marginTop: theme.space.s4,
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
    },
    footer: {
        marginTop: theme.space.s12,
        alignItems: 'center',
        width: '100%',
        gap: theme.space.s12,
    },
    // Embedded, the view is a step on its host's column: copy and actions start at the column's
    // edge under the host's heading, and the other ways in are quiet text actions.
    embeddedSubtitle: {
        textAlign: 'left',
    },
    cameraStep: {
        width: '100%',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    embeddedFooter: {
        marginTop: theme.space.s16,
        alignItems: 'flex-start',
        gap: theme.space.s16,
    },
    footerButton: {
        width: '100%',
        maxWidth: 360,
    },
    // On a step column an action spans the column, at the pane's one action height.
    embeddedFooterButton: {
        width: '100%',
    },
    // The problem step's heading, then its actions a section below (the step frame's rhythm).
    resultStep: {
        width: '100%',
        gap: theme.space.s24,
    },
}));

/** Each terminal answer's own heading and mark when it stands as a problem step. */
const SCANNER_RESULT_HEADINGS: Readonly<Record<HomeEnrollmentScannerResult, Readonly<{
    titleKey: TranslationKeyNoParams;
    iconName: IconName;
}>>> = {
    succeeded: { titleKey: 'connect.pairingAddedTitle', iconName: 'check' },
    partial_commit: { titleKey: 'connect.pairingPartialTitle', iconName: 'warning' },
    retryable_error: { titleKey: 'connect.pairingUnfinishedTitle', iconName: 'warning' },
    home_unreachable: { titleKey: 'connect.pairingUnfinishedTitle', iconName: 'warning' },
    relays_missing: { titleKey: 'welcome.serverUnavailableTitle', iconName: 'warning' },
    expired: { titleKey: 'connect.pairingExpiredTitle', iconName: 'clock' },
    invalid_proposed_expiry: { titleKey: 'connect.pairingInvalidTitle', iconName: 'link-break' },
    pair_id_conflict: { titleKey: 'connect.pairingInvalidTitle', iconName: 'link-break' },
    present_user_required: { titleKey: 'connect.approveFromDeviceTitle', iconName: 'hand' },
    invalid_request: { titleKey: 'connect.pairingInvalidTitle', iconName: 'link-break' },
    already_requested: { titleKey: 'connect.pairingUsedTitle', iconName: 'qr-code' },
    rejected: { titleKey: 'connect.pairingRejectedTitle', iconName: 'hand' },
    account_key_kept: { titleKey: 'connect.pairingUnfinishedTitle', iconName: 'hand' },
    [PAIRING_CONTENT_RELINK_REQUIRED]: { titleKey: 'settingsAccount.restoreRequiredTitle', iconName: 'warning' },
    wrong_target: { titleKey: 'connect.pairingWrongHomeTitle', iconName: 'house' },
    unknown_pairing_envelope: { titleKey: 'connect.updateRequiredTitle', iconName: 'arrow-clockwise' },
    wrong_pairing_transcript: { titleKey: 'connect.pairingInvalidTitle', iconName: 'link-break' },
    malformed_response: { titleKey: 'connect.updateRequiredTitle', iconName: 'arrow-clockwise' },
    legacy_pairing: { titleKey: 'connect.updateRequiredTitle', iconName: 'arrow-clockwise' },
    update_required: { titleKey: 'connect.updateRequiredTitle', iconName: 'arrow-clockwise' },
};

function resolveDeviceLabel(): string | null {
    return resolveLocalDeviceLabel({ deviceName: Constants.deviceName, platform: Platform.OS });
}

export type RestoreScanComputerQrViewProps = Readonly<{
    entryIntent: HomeQrEntryIntent;
    returnTo?: string;
    embedded?: boolean;
    initialPairingLink?: string | null;
    /** Also told which Home this view or its question calls not encrypted, for `renderAdditionalSignInWays`. */
    renderPairingLinkEntry?: (submit: (link: string) => Promise<true | 'cancelled'>, plainHttpProfileId?: string) => React.ReactNode;
    /** The person cancelled the address question of `initialPairingLink`; without it this view goes on with its camera. */
    onInitialLinkCancelled?: () => void;
    renderCertificateRepair?: (repair: HomeQrCertificateRepair) => React.ReactNode;
    onBack?: () => void;
    onRequesterApproved?: () => void;
    /**
     * A host that asks a new device's question on its own route (the restore route's connect family sheet) takes a
     * requester code scanned or pasted here. Without one, this view asks it itself.
     */
    onRequesterInvite?: (rawLink: string) => void;
    /** False when the host already draws the way back (the welcome pane's chevron, the setup card's back). */
    showBack?: boolean;
    onOpenSecretKeyLogin?: () => void;
    onOpenLostAccess?: () => void;
    /**
     * The step's other ways in (the model's ways row). Called with this view's own leading way (the recovery key, whose
     * view also takes a pairing link) for the live camera's row, and with none under the unavailable state.
     */
    renderAdditionalSignInWays?: RestoreQrViewProps['renderAdditionalSignInWays'];
    /**
     * The host's heading follows this view: `camera` while the camera is live ("Point at your computer"), `result`
     * while this view draws a terminal answer as its own problem step (mark, heading, its one way on), so the host
     * draws none, and `null` otherwise. A host that passes this yields a result's heading to the view.
     */
    /** `camera_refused`: the camera step with the camera refused (lab No camera), titled for that. */
    onHeadingChange?: (heading: 'camera' | 'camera_refused' | 'result' | null) => void;
    onOpenPairingLinkEntry?: () => void;
    onShowQrInstead?: () => void;
    /** `expired_requester`: a new device's code that expired before it was read, said on its question's sheet. */
    initialResult?: 'legacy_pairing' | 'expired' | 'expired_link' | 'expired_requester';
    onNavigationLockChange?: (locked: boolean) => void;
    expectedHomeServerIdentityId?: string;
    onCredentials?: (input: Readonly<{ credentials: AuthCredentials; homeServerIdentityId: string }>) => Promise<void>;
    onAuthenticated?: (input: Readonly<{ credentials: AuthCredentials; homeServerIdentityId: string }>) => Promise<void>;
}>;

type RequesterApproval = Readonly<{
    invite: Extract<HomeQrInviteV2, { direction: 'requester_displays' }>;
    profile: ServerProfile;
    descriptor: HomeQrInviteV2['home'];
    decline?: true;
}>;

/** The device the code names (its admitted invite), or none: the question then uses its unnamed words. */
function requesterDeviceLabel(invite: HomeQrInviteV2 | null | undefined): string | null {
    if (!invite || invite.direction !== 'requester_displays') return null;
    const label = invite.requestedDeviceLabel?.trim();
    return label ? label : null;
}

export const RestoreScanComputerQrView = React.memo(function RestoreScanComputerQrView(props: RestoreScanComputerQrViewProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const signInEntry = React.useContext(WizardAuthReturnRouteContext);
    const moveToRoute = useFirstRunRouteMove();
    const auth = useAuth();
    const isFocused = useIsFocused();
    const embedded = props.embedded === true;
    const retainFirstRunStep = useFirstRunWorkflowMotion() && embedded && props.entryIntent === 'enter_home';
    const holdWebArrival = retainFirstRunStep && !props.onAuthenticated && !isDesktopHost();
    const currentPairingDecision = useFeatureDecision(DESKTOP_QR_SCAN_FEATURE_ID);
    // Signing in on this step reads the Home again; the camera stays as it was until Home is there.
    const arriving = useHomeArrivalPhase(phase => phase !== 'none');
    const pressedPairingDecision = React.useRef(currentPairingDecision);
    if (!arriving) pressedPairingDecision.current = currentPairingDecision;
    const pairingDecision = pressedPairingDecision.current;
    // The focused Home may decide only its own server capability. Keep its
    // server-axis result out of local scanner admission; after parsing, the
    // exact QR target is probed and decides whether enrollment is supported.
    const pairingState = pairingDecision === null
        ? 'unknown'
        : pairingDecision.blockedBy === 'server'
            ? 'enabled'
            : pairingDecision.state;

    const [phase, setPhase] = React.useState<'idle' | 'requesting' | 'securing'>('idle');
    const scannerFocal = useStepFocal();
    const rowBack = useStepRowBack();
    // The camera takes about a third of the screen (lab), so its status and the ways stay above the planet.
    const cameraPreviewHeight = useHostedScannerPreviewHeight();
    const [enrollmentOutcome, setEnrollmentResult] = React.useState<HomeEnrollmentScannerResult | HomeQrCertificateRepair | null>(
        props.initialResult === 'expired_requester' || props.initialResult === 'expired_link' ? 'expired' : props.initialResult ?? null);
    const certificateRepair = typeof enrollmentOutcome === 'object' ? enrollmentOutcome : null;
    React.useEffect(() => certificateRepair?.dismiss, [certificateRepair]);
    const enrollmentResult = typeof enrollmentOutcome === 'string' ? enrollmentOutcome : certificateRepair?.fallback ?? null;
    const [expiredRequesterCode, setExpiredRequesterCode] = React.useState(props.initialResult === 'expired_requester');
    // How the code being processed arrived; an expired one is replaced by the same route.
    const [inviteOrigin, setInviteOrigin] = React.useState<'scanned' | 'link'>(props.initialResult === 'expired_link' ? 'link' : 'scanned');
    const [activeInvite, setActiveInvite] = React.useState<HomeQrInviteV2 | null>(null);
    // The plain HTTP Home this device joins, and whether the page says so or the question about its link already did.
    const [plainHttpHome, setPlainHttpHome] = React.useState<Readonly<{ profileId?: string; saidBy: 'question' | 'page' }> | null>(null);
    const [contactRetry, setContactRetry] = React.useState<Readonly<{
        attemptId: number;
        run: () => Promise<void>;
    }> | null>(null);
    const [pendingRequesterApproval, setPendingRequesterApproval] = React.useState<RequesterApproval | null>(null);
    // The question being answered: kept from the ask through Adding and its outcome, so Try again reuses the admitted
    // requester and Home instead of reading the link again.
    const [requesterApproval, setRequesterApproval] = React.useState<RequesterApproval | null>(null);
    const goHome = useConnectFamilyGoHome();
    const [navigationLocked, setNavigationLocked] = React.useState(false);
    const [shellNavigationRequested, setShellNavigationRequested] = React.useState<Exclude<OpenEnrolledHomeResult, 'cancelled'> | null>(null);
    const [desktopEnrollment, setDesktopEnrollment] = React.useState<Readonly<{
        profileId: string;
        targetLabel: string;
        credentials: AuthCredentials;
        homeServerIdentityId: string;
    }> | null>(null);
    const desktopCompletionGenerationRef = React.useRef(0);
    React.useEffect(() => () => { desktopCompletionGenerationRef.current += 1; }, []);
    usePreventRemove(navigationLocked, () => undefined);
    const nextAttemptIdRef = React.useRef(0);
    type EnrollmentAttempt = {
        id: number;
        controller: AbortController;
        cancellable: boolean;
    };
    const activeAttemptRef = React.useRef<EnrollmentAttempt | null>(null);
    const retainedAdoptionRef = React.useRef<Readonly<{
        invite: HomeQrInviteV2;
        credentials: AuthCredentials;
        finish: () => ReturnType<typeof finalizeRetainedHomeProfileAdoption>;
    }> | null>(null);

    const isCurrentAttempt = React.useCallback((attemptId: number) => (
        activeAttemptRef.current?.id === attemptId
        && activeAttemptRef.current.controller.signal.aborted === false
    ), []);

    const beginEnrollmentAttempt = React.useCallback((invite: HomeQrInviteV2) => {
        if (activeAttemptRef.current) return null;
        const attempt: EnrollmentAttempt = {
            id: nextAttemptIdRef.current + 1,
            controller: new AbortController(),
            cancellable: true,
        };
        nextAttemptIdRef.current = attempt.id;
        activeAttemptRef.current = attempt;
        setContactRetry(null);
        setEnrollmentResult(null);
        setPhase('requesting');
        setActiveInvite(invite);
        return attempt;
    }, []);

    const cancelEnrollmentAttempt = React.useCallback(async () => {
        const attempt = activeAttemptRef.current;
        if (!attempt || !attempt.cancellable) return;
        // Aborting hands a started pairing row's cancel consume to its
        // completion loop, which owns that row.
        attempt.controller.abort();
        activeAttemptRef.current = null;
        setPhase('idle');
        setRequesterApproval(null);
        if (contactRetry?.attemptId === attempt.id) {
            setEnrollmentResult('retryable_error');
            return;
        }
        setActiveInvite(null);
    }, [contactRetry]);

    const resetEnrollmentResult = React.useCallback(() => {
        nextAttemptIdRef.current += 1;
        retainedAdoptionRef.current = null;
        setContactRetry(null);
        setRequesterApproval(null);
        setEnrollmentResult(null);
        setActiveInvite(null);
        setPhase('idle');
    }, []);

    const handleBack = React.useCallback(() => {
        if (props.onBack) {
            props.onBack();
            return;
        }
        router.back();
    }, [props.onBack, router]);

    const showBack = props.showBack !== false;
    const subtitleStyle: StyleProp<TextStyle> = embedded ? [styles.subtitle, styles.embeddedSubtitle] : styles.subtitle;
    const renderAlternative = (testID: string, title: string, onPress: () => void) => (
        embedded ? (
            <TextLinkButton key={testID} testID={testID} label={title} onPress={onPress} />
        ) : (
            <View key={testID} style={styles.footerButton}>
                <RoundButton
                    testID={testID}
                    size="small"
                    title={title}
                    display="inverted"
                    action={async () => {
                        onPress();
                    }}
                />
            </View>
        )
    );

    const canOpenSecretKeyLogin = props.entryIntent !== 'add_home' || Boolean(embedded && props.onOpenSecretKeyLogin);
    const openSecretKeyLogin = React.useCallback(() => {
        if (embedded && props.onOpenSecretKeyLogin) {
            props.onOpenSecretKeyLogin();
            return;
        }
        moveToRoute(() => router.push('/restore/manual'));
    }, [embedded, moveToRoute, props.onOpenSecretKeyLogin, router]);

    const openShowQrInstead = React.useCallback(() => {
        props.onShowQrInstead?.();
    }, [props.onShowQrInstead]);

    const scrollViewStyle: StyleProp<ViewStyle> = props.embedded
        ? [styles.scrollView, { backgroundColor: 'transparent' }]
        : styles.scrollView;
    const containerStyle: StyleProp<ViewStyle> = [styles.container, embedded ? styles.embeddedContainer : null];
    const contentWrapperStyle: StyleProp<ViewStyle> = [styles.contentWrapper, embedded ? styles.embeddedContentWrapper : null];

    const classifyScannedLink = React.useCallback((rawUrl: string) => classifyPairingLink(
        rawUrl,
        props.expectedHomeServerIdentityId
            ? { expectedInvite: { homeServerIdentityId: props.expectedHomeServerIdentityId, direction: 'trusted_home_displays' } }
            : undefined,
    ), [props.expectedHomeServerIdentityId]);

    React.useEffect(() => {
        props.onNavigationLockChange?.(navigationLocked);
        return () => props.onNavigationLockChange?.(false);
    }, [navigationLocked, props.onNavigationLockChange]);

    const activeInviteDirection = activeInvite?.direction ?? null;
    const requesterApproved = activeInviteDirection === 'requester_displays' && enrollmentResult === 'succeeded';
    const leaveRequesterApproval = props.onRequesterApproved ?? handleBack;
    React.useEffect(() => {
        if (!requesterApproved || navigationLocked || phase !== 'idle') return;
        setEnrollmentResult(null);
        // The name the person just approved. The Home's copy is no better proven: the requester's proof covers its key.
        const label = requesterDeviceLabel(activeInvite);
        const added = label ? t('connect.requesterDeviceAddedNamed', { device: label }) : t('connect.requesterDeviceAddedUnnamed');
        publishPresentationNotice({
            key: 'requester-device-added',
            severity: 'info',
            message: `${added} ${t('connect.requesterDeviceInDevices')}`,
            emphasis: added,
        });
        leaveRequesterApproval();
    }, [activeInvite, leaveRequesterApproval, navigationLocked, phase, requesterApproved]);

    React.useEffect(() => {
        if (!shellNavigationRequested || navigationLocked) return;
        if (signInEntry && shellNavigationRequested === 'opened') return;
        resolvePostAuthLanding({
            replace: router.replace,
            returnTo: props.returnTo,
            resumePendingTerminal: shellNavigationRequested === 'opened',
        });
    }, [navigationLocked, props.returnTo, router, shellNavigationRequested, signInEntry]);

    /** Persist the enrollment result under the explicit target Home without touching focus. */
    const completeEnrollment = React.useCallback(async (
        credentials: AuthCredentials,
        enrolledIdentity: string | null,
        observedDescriptor: HomeQrInviteV2['home'],
        reachedApplicationOrigin: string | undefined,
    ): Promise<
        | Readonly<{ kind: 'completed'; profile: ServerProfile }>
        | ScannedHomeEnrollmentPartialCommit
        | Readonly<{ kind: 'failed' }>
        | Readonly<{ kind: 'kept' }>
    > => {
        try {
            const descriptor = observedDescriptor;
            // A QR credential is authority-bearing. Persist only after the target Home
            // identity has been bound either by the V2 invite or the Home response.
            if (!enrolledIdentity || enrolledIdentity !== descriptor.homeServerIdentityId) return { kind: 'failed' };
            // Lane 04 owns the complete credential/profile transaction, including
            // same-identity canonical URL migration and obsolete-scope cleanup.
            if (!await confirmAccountKeyReplacement({ serverUrl: descriptor.canonicalServerUrl, serverId: descriptor.homeServerIdentityId }, credentials)) {
                return { kind: 'kept' };
            }
            const profile = await adoptHomeProfileWithCredentials({
                descriptor,
                source: 'qr',
                preserveUserLabel: true,
                reachedApplicationOrigin,
                credentials,
            });
            return { kind: 'completed', profile };
        } catch (error) {
            return classifyScannedHomeEnrollmentPartialCommit(error) ?? { kind: 'failed' };
        }
    }, []);

    const openRetainedHomeOrReturnToShell = React.useCallback(async (
        profileId: string,
        targetLabel: string,
        attemptId: number,
    ): Promise<boolean> => {
        const result = await openEnrolledHomeOrReturnToShell({
            profileId,
            targetLabel,
            isCurrent: () => isCurrentAttempt(attemptId),
            refreshAuth: auth.refreshFromActiveServer,
        });
        if (result !== 'cancelled' && isCurrentAttempt(attemptId)) {
            setShellNavigationRequested(result);
        }
        return result === 'opened';
    }, [auth.refreshFromActiveServer, isCurrentAttempt]);

    const finishEnrolledHome = React.useCallback(async (params: Readonly<{
        profileId: string;
        credentials: AuthCredentials;
        homeServerIdentityId: string;
        targetLabel: string;
        attemptId: number;
    }>): Promise<'succeeded' | 'handoff' | null> => {
        if (isDesktopHost()) {
            const { profileId, targetLabel, credentials, homeServerIdentityId } = params;
            setDesktopEnrollment({ profileId, targetLabel, credentials, homeServerIdentityId });
            return null;
        }
        if (props.onAuthenticated) {
            await props.onAuthenticated({ credentials: params.credentials, homeServerIdentityId: params.homeServerIdentityId });
            return null;
        }
        trackAccountRestored();
        if (props.entryIntent === 'add_home') return 'succeeded';
        return await openRetainedHomeOrReturnToShell(params.profileId, params.targetLabel, params.attemptId) ? 'handoff' : null;
    }, [openRetainedHomeOrReturnToShell, props.entryIntent, props.onAuthenticated]);

    const retryRetainedHome = React.useCallback(async () => {
        const retry = retainedAdoptionRef.current;
        if (!retry) return;
        const attempt = beginEnrollmentAttempt(retry.invite);
        if (!attempt) return;
        retainedAdoptionRef.current = null;
        attempt.cancellable = false;
        setNavigationLocked(true);
        setPhase('securing');
        let releaseArrival = holdWebArrival ? holdFirstArrivalStep() : undefined;
        let profileCommitted = false;
        try {
            const profile = await retry.finish();
            if (!isCurrentAttempt(attempt.id)) {
                // Successful adoption may retire this route before its next render.
                // The root arrival still owns the held frame through the Home paint.
                if (profile) releaseArrival = undefined;
                return;
            }
            if (!profile) {
                setEnrollmentResult('partial_commit');
                return;
            }
            profileCommitted = true;
            const result = await finishEnrolledHome({
                profileId: profile.id,
                credentials: retry.credentials,
                homeServerIdentityId: retry.invite.home.homeServerIdentityId,
                targetLabel: formatHomeEnrollmentTargetLabel(retry.invite.home),
                attemptId: attempt.id,
            });
            if (result === 'handoff') releaseArrival = undefined;
            if (isCurrentAttempt(attempt.id)) setEnrollmentResult(result === 'handoff' ? null : result);
        } catch {
            if (!isCurrentAttempt(attempt.id)) return;
            if (!profileCommitted) retainedAdoptionRef.current = retry;
            setEnrollmentResult(profileCommitted ? 'retryable_error' : 'partial_commit');
        } finally {
            releaseArrival?.();
            if (activeAttemptRef.current === attempt) {
                activeAttemptRef.current = null;
                setPhase('idle');
                setNavigationLocked(false);
            }
        }
    }, [beginEnrollmentAttempt, finishEnrolledHome, holdWebArrival, isCurrentAttempt]);

    type AcceptedQrWait = Readonly<{
        keypair: QRAuthKeyPair;
        context: NonNullable<AuthQrWaitOptions['v2Context']>;
        destination: HomeQrEnrollmentTarget['authenticatedCredentialDestination'];
    }>;

    const processHomeQrInvite = React.useCallback(
        async function processInvite(
            link: RequesterApproval | Readonly<{ invite: Extract<HomeQrInviteV2, { direction: 'trusted_home_displays' }> }>,
            retry = false,
            selected?: Readonly<{ address: string; attempt: HomeCertificateAttempt }>,
            resumeWait?: AcceptedQrWait,
        ) {
            const attempt = beginEnrollmentAttempt(link.invite);
            if (!attempt) return;

            let target: HomeQrEnrollmentTarget | null = null;
            let terminalResult: HomeEnrollmentScannerResult | null = null;
            let releaseArrival: (() => void) | undefined;
            let acceptedWait = resumeWait;
            const publishTerminalResult = (result: HomeEnrollmentScannerResult) => {
                terminalResult = result;
                setEnrollmentResult(result);
            };
            const signal = attempt.controller.signal;
            const certificate = { attempt: selected?.attempt, signal };
            const retainContactRetry = () => {
                setContactRetry({
                    attemptId: attempt.id,
                    async run() {
                        if (nextAttemptIdRef.current !== attempt.id) return;
                        if (activeAttemptRef.current === attempt) {
                            attempt.controller.abort();
                            activeAttemptRef.current = null;
                        }
                        await processInvite(link, true, undefined, acceptedWait);
                    },
                });
            };
            const publishCertificateRepair = (repair: HomeClientCertificateRepair, fallback: HomeEnrollmentScannerResult = 'retryable_error') => {
                terminalResult = fallback;
                setContactRetry(null);
                setEnrollmentResult({
                    ...repair, fallback, signal,
                    dismiss: () => attempt.controller.abort(),
                    async retryWithCertificate(candidate) {
                        try {
                            const origin = resolveHomeClientCertificateOrigin(repair.address);
                            if (!origin || !readHomeCertificateAttempt(candidate, origin)) return;
                            if (!signal.aborted && nextAttemptIdRef.current === attempt.id && !activeAttemptRef.current) {
                                await processInvite(link, true, { address: repair.address, attempt: candidate }, acceptedWait);
                            }
                        } finally {
                            await cancelHomeClientCertificateAttempt(repair.address, candidate).catch(() => {
                                log.log('[homeClientCertificate] Could not release a QR certificate trial');
                            });
                        }
                    },
                });
            };
            const repairAtTarget = (transport: HomeQrEnrollmentTarget, failure: HomeClientCertificateFailure | undefined) => {
                const destination = transport.authenticatedCredentialDestination;
                if (!failure || destination?.kind !== 'https' || !resolveHomeClientCertificateOrigin(destination.applicationUrl)) {
                    return false;
                }
                publishCertificateRepair({ address: destination.applicationUrl, failure },
                    failure.code === 'http_bad_request' ? 'invalid_request' : 'retryable_error');
                return true;
            };
            const saveSelectedCertificate = async (transport: HomeQrEnrollmentTarget) => {
                if (!selected) return true;
                if (Date.now() >= link.invite.expiresAtMs) {
                    publishTerminalResult('expired');
                    return false;
                }
                if (!transport.certificateEndpoint) {
                    publishCertificateRepair({ address: selected.address, failure: { code: 'client_certificate_unavailable' } });
                    return false;
                }
                const failure = await commitVerifiedHomeClientCertificate(selected.address, selected.attempt);
                if (failure && isCurrentAttempt(attempt.id)) publishCertificateRepair({ address: selected.address, failure });
                return !failure && isCurrentAttempt(attempt.id);
            };
            try {
                if (Date.now() >= link.invite.expiresAtMs) {
                    publishTerminalResult('expired');
                    return;
                }

                if ('profile' in link) {
                    const runRequesterDecision = async () => {
                        const active = readActiveHomeTransport({
                            serverIdentityId: link.descriptor.homeServerIdentityId,
                            canonicalServerUrl: link.descriptor.canonicalServerUrl,
                        });
                        const transportResolution = await resolveHomeEnrollmentTransport(link.descriptor, {
                            runtimeOrigin: active?.runtimeOrigin,
                            runtimeCarrier: active?.carrier,
                            homeCarrier: active?.homeCarrier,
                            certificate,
                        });
                        if (!isCurrentAttempt(attempt.id)) {
                            if (transportResolution.ok) await transportResolution.transport.close().catch(() => {});
                            return;
                        }
                        if (!transportResolution.ok) {
                            if (transportResolution.certificateRepair) publishCertificateRepair(transportResolution.certificateRepair);
                            else publishTerminalResult(transportResolution.reason === 'relays_missing' ? transportResolution.reason : 'home_unreachable');
                            return;
                        }
                        const approvalTarget = { ...transportResolution.transport, serverId: link.profile.id };
                        target = approvalTarget;
                        const knownFeatures = retry || approvalTarget.certificateEndpoint
                            ? null : readKnownServerFeaturesSnapshot({ serverId: link.profile.id });
                        const targetFeatureSnapshot = knownFeatures?.status === 'ready' ? knownFeatures : await probeServerFeaturesAtUrl({
                            endpointUrl: approvalTarget.endpointUrl,
                            runtimeOrigin: approvalTarget.runtimeOrigin,
                            homeCarrier: approvalTarget.homeCarrier ?? undefined,
                            certificateEndpoint: approvalTarget.certificateEndpoint,
                            serverId: link.profile.id,
                            signal: attempt.controller.signal,
                            force: retry,
                        });
                        if (!isCurrentAttempt(attempt.id)) return;
                        if (repairAtTarget(approvalTarget, readServerFeaturesCertificateFailure(targetFeatureSnapshot))) return;
                        if (targetFeatureSnapshot.status === 'error') {
                            publishTerminalResult(targetFeatureSnapshot.reason === 'identity_conflict'
                                ? 'wrong_target'
                                : isServerFeaturesProbeRetryable(targetFeatureSnapshot)
                                    ? 'home_unreachable'
                                    : 'invalid_request');
                            return;
                        }
                        if (targetFeatureSnapshot.status === 'unsupported') {
                            publishTerminalResult('update_required');
                            return;
                        }
                        if (targetFeatureSnapshot.serverIdentityId !== link.descriptor.homeServerIdentityId) {
                            publishTerminalResult('wrong_target');
                            return;
                        }
                        if (admitDirectHomeQrV2(targetFeatureSnapshot.features).kind !== 'admitted') {
                            publishTerminalResult('update_required');
                            return;
                        }

                        if (!await saveSelectedCertificate(approvalTarget)) return;
                        if (selected) {
                            if (Date.now() >= link.invite.expiresAtMs) publishTerminalResult('expired');
                            else {
                                const { invite, profile, descriptor } = link;
                                const approval = { invite, profile, descriptor };
                                setRequesterApproval(approval);
                                setPendingRequesterApproval(approval);
                            }
                            return;
                        }
                        const qrSecret = decodeBase64(link.invite.qrSecretBase64Url, 'base64url');
                        let startFailures = 0;
                        while (true) {
                            const started = await pairingStart({
                                direction: 'requester_displays',
                                secretHash: encodeBase64(deriveHomeQrRendezvousVerifierV2(qrSecret), 'base64url'),
                                pairId: link.invite.pairId,
                                expiresAtMs: link.invite.expiresAtMs,
                            }, approvalTarget, { signal: attempt.controller.signal }).finally(async () => {
                                // A transport abort can hide a start that reached the Home.
                                // Reuse the same best-effort cancellation of this known pair id.
                                if (!isCurrentAttempt(attempt.id)) {
                                    await consumeReversePairingRow(link.invite.pairId, approvalTarget);
                                }
                            });
                            if (!isCurrentAttempt(attempt.id)) {
                                return;
                            }
                            if (started.ok) break;
                            if (started.reason === 'invalid_proposed_expiry'
                                || started.reason === 'present_user_required'
                                || started.reason === 'pair_id_conflict') {
                                publishTerminalResult(started.reason);
                                return;
                            }
                            if (!isTransientEnrollmentStatus(started.status)) {
                                publishTerminalResult('retryable_error');
                                return;
                            }
                            startFailures += 1;
                            if (!await waitForEnrollmentRetry({
                                expiresAtMs: link.invite.expiresAtMs,
                                failureCount: startFailures,
                                signal: attempt.controller.signal,
                            })) {
                                if (isCurrentAttempt(attempt.id)) {
                                    publishTerminalResult('expired');
                                }
                                return;
                            }
                        }

                        if (link.decline) {
                            const decision = await pairingConsume({ pairId: link.invite.pairId, intent: 'reject' }, approvalTarget, { signal });
                            if (!isCurrentAttempt(attempt.id)) return;
                            if (!decision.ok) {
                                publishTerminalResult(decision.reason === 'already_decided' ? 'already_requested'
                                    : Date.now() >= link.invite.expiresAtMs ? 'expired' : 'retryable_error');
                                return;
                            }
                            setRequesterApproval(null);
                            const message = requesterDeviceNotAddedSentence(requesterDeviceLabel(link.invite));
                            publishPresentationNotice({
                                key: 'requester-device-not-added', severity: 'info', message, emphasis: message,
                            });
                            handleBack();
                            return;
                        }

                        // The one approver completion loop (shared with the Home-displayed
                        // QR): poll the row, verify the requester's proof against the key
                        // this QR pinned, complete on the Home, reject what fails. It owns
                        // the row's cancel consume through this attempt's signal.
                        const outcome = await runDirectHomeQrCompletion({
                            direction: link.invite.direction,
                            pairId: link.invite.pairId,
                            homeServerIdentityId: link.invite.home.homeServerIdentityId,
                            qrSecret,
                            issuedAtMs: link.invite.issuedAtMs,
                            expiresAtMs: link.invite.expiresAtMs,
                            ...('requesterKeyCommitmentBase64Url' in link.invite
                                ? { expectedRequesterKeyCommitment: decodeBase64(link.invite.requesterKeyCommitmentBase64Url, 'base64url') }
                                : { expectedRequesterPublicKey: decodeBase64(link.invite.requesterPublicKeyBase64Url, 'base64url') }),
                            adapters: {
                                ...createTrustedHomeQrCompletionAdapters({
                                    target: approvalTarget,
                                    // Home-authority commit boundary: no cancel past this point.
                                    onCompleting: () => {
                                        if (!isCurrentAttempt(attempt.id)) return;
                                        attempt.cancellable = false;
                                        setNavigationLocked(true);
                                        setPhase('securing');
                                    },
                                }),
                                // This attempt's `finally` owns the transport.
                                close: async () => undefined,
                            },
                            signal: attempt.controller.signal,
                        }).completion;
                        if (!isCurrentAttempt(attempt.id)) return;
                        switch (outcome.kind) {
                            case 'completed':
                                terminalResult = 'succeeded';
                                return;
                            case 'already_completed':
                                publishTerminalResult('already_requested');
                                return;
                            case 'expired':
                            case 'invalid_request':
                                publishTerminalResult(outcome.kind);
                                return;
                            case 'failed':
                                publishTerminalResult('retryable_error');
                                return;
                            case 'cancelled':
                                return;
                        }
                    };
                    // This executor owns only this press. Pairing material stays in the
                    // attempt closure, outside the Action input and observations.
                    if (selected || link.decline) {
                        await runRequesterDecision();
                        return;
                    }
                    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
                    if (!isCurrentAttempt(attempt.id)) return;
                    const executor = createActionExecutor({
                        accountDevicesApproveAction: async () => {
                            try {
                                await runRequesterDecision();
                            } catch (error) {
                                const result = error instanceof PresentUserApprovalRequiredError || error instanceof PairingContentRelinkRequiredError
                                    ? error.code
                                    : readHomeTransportFailure(error) ? 'home_unreachable' : null;
                                if (!result) throw error;
                                if (isCurrentAttempt(attempt.id)) publishTerminalResult(result);
                            }
                            return terminalResult === 'succeeded';
                        },
                    });
                    const approval = await executor.execute(ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1, {}, {
                        surface: 'ui',
                        authority: 'present_user',
                        // This screen just obtained the person's Approve press.
                        bypassApprovals: true,
                        signal: attempt.controller.signal,
                    });
                    if (!approval.ok && terminalResult === null && isCurrentAttempt(attempt.id)) {
                        publishTerminalResult('retryable_error');
                    }
                    return;
                }

                const offered = link.invite.home;
                const route = resolveDescriptorApplicationOrigin(offered);
                const saved = resolveServerProfileForPortableIdentity(offered.homeServerIdentityId);
                const profile = saved.kind === 'resolved' ? saved.profile : null;
                const secureAddress = profile && route ? resolveHttpsHomeAddressForUnselectedHttp(profile, route) : null;
                if (secureAddress) {
                    Modal.alert(t('common.error'), t('errors.homeUseSavedHttpsAddress', { address: secureAddress }));
                    return;
                }
                const plainHttp = route !== null && isPrivateHttpHomeApplicationUrl(route);
                setPlainHttpHome(plainHttp ? { profileId: profile?.id, saidBy: profile ? 'question' : 'page' } : null);
                if (route && profile) {
                    const decision = await confirmLinkedHomeHttpAddress(profile, route, attempt.controller.signal);
                    if (decision === 'declined') {
                        // The person's own cancel, not an answer by the other device: `finally` clears the attempt.
                        return 'cancelled' as const;
                    }
                    if (plainHttp && decision === 'not_asked') setPlainHttpHome({ profileId: profile.id, saidBy: 'page' });
                }
                let transportFailureCount = 0;
                while (!target) {
                    const transportResolution = await resolveHomeEnrollmentTransport(link.invite.home, { certificate });
                    const resolvedTarget = transportResolution.ok
                        ? transportResolution.transport
                        : null;
                    if (!isCurrentAttempt(attempt.id)) {
                        await resolvedTarget?.close().catch(() => {});
                        return;
                    }
                    if (transportResolution.ok) {
                        target = transportResolution.transport;
                        break;
                    }
                    if (transportResolution.certificateRepair) {
                        publishCertificateRepair(transportResolution.certificateRepair);
                        return;
                    }
                    if (transportResolution.reason !== 'iroh_transport_unavailable') {
                        publishTerminalResult(transportResolution.reason === 'relays_missing' ? transportResolution.reason : 'retryable_error');
                        return;
                    }

                    transportFailureCount += 1;
                    trackAuthEnrollmentTransientRetry();
                    const shouldRetry = await waitForEnrollmentRetry({
                        expiresAtMs: link.invite.expiresAtMs,
                        failureCount: transportFailureCount,
                        signal: attempt.controller.signal,
                    });
                    if (!shouldRetry) {
                        if (isCurrentAttempt(attempt.id)) {
                            publishTerminalResult('expired');
                        }
                        return;
                    }
                }

                if (acceptedWait) {
                    const accepted = acceptedWait.destination;
                    const destination = target.authenticatedCredentialDestination;
                    const sameDestination = accepted?.kind === 'https' && destination?.kind === 'https'
                        ? accepted.applicationUrl === destination.applicationUrl
                        : accepted?.kind === 'iroh' && destination?.kind === 'iroh' && accepted.endpointId === destination.endpointId;
                    if (!sameDestination) {
                        publishTerminalResult('wrong_target');
                        return;
                    }
                }

                let featureProbeFailureCount = 0;
                let observedHomeDescriptor: HomeQrInviteV2['home'] | null = null;
                while (true) {
                    const targetFeatureSnapshot = await probeServerFeaturesAtUrl({
                        endpointUrl: target.endpointUrl,
                        runtimeOrigin: target.runtimeOrigin,
                        ...(target.homeCarrier ? { homeCarrier: target.homeCarrier } : {}),
                        certificateEndpoint: target.certificateEndpoint,
                        serverId: target.serverId ?? link.invite.home.homeServerIdentityId,
                        force: true,
                        signal: attempt.controller.signal,
                    });
                    if (!isCurrentAttempt(attempt.id)) return;

                    if (repairAtTarget(target, readServerFeaturesCertificateFailure(targetFeatureSnapshot))) return;
                    if (isServerFeaturesProbeRetryable(targetFeatureSnapshot)) {
                        featureProbeFailureCount += 1;
                        if (featureProbeFailureCount === 1) retainContactRetry();
                        trackAuthEnrollmentTransientRetry();
                        const shouldRetry = await waitForEnrollmentRetry({
                            expiresAtMs: link.invite.expiresAtMs,
                            failureCount: featureProbeFailureCount,
                            signal: attempt.controller.signal,
                        });
                        if (!shouldRetry) {
                            if (isCurrentAttempt(attempt.id)) {
                                publishTerminalResult('expired');
                            }
                            return;
                        }
                        continue;
                    }

                    if (featureProbeFailureCount > 0) setContactRetry(null);
                    if (targetFeatureSnapshot.status === 'unsupported') {
                        publishTerminalResult('update_required');
                        return;
                    }
                    if (targetFeatureSnapshot.status === 'error') {
                        publishTerminalResult(targetFeatureSnapshot.reason === 'identity_conflict'
                            ? 'wrong_target'
                            : 'invalid_request');
                        return;
                    }
                    if (targetFeatureSnapshot.serverIdentityId !== link.invite.home.homeServerIdentityId) {
                        publishTerminalResult('wrong_target');
                        return;
                    }
                    if (admitDirectHomeQrV2(targetFeatureSnapshot.features).kind !== 'admitted') {
                        publishTerminalResult('update_required');
                        return;
                    }
                    // The unauthenticated feature projection is advisory. The V2 QR
                    // possession/binding path owns the exact descriptor: transport
                    // selection has already reached that descriptor's endpoint and
                    // the observed stable Home identity above must match it before
                    // the bound request can proceed.
                    observedHomeDescriptor = link.invite.home;
                    break;
                }

                const destination = target.authenticatedCredentialDestination;
                const reachedApplicationOrigin = destination?.kind === 'https' ? destination.applicationUrl : undefined;
                if (!acceptedWait && !props.onCredentials && observedHomeDescriptor) {
                    preflightHomeProfileAdoption({
                        descriptor: observedHomeDescriptor,
                        source: 'qr',
                        reachedApplicationOrigin,
                    });
                }
                if (!await saveSelectedCertificate(target)) return;
                if (!acceptedWait) {
                    const keypair = await generateAuthKeyPair();
                    if (!isCurrentAttempt(attempt.id)) return;
                    const qrSecret = decodeBase64(link.invite.qrSecretBase64Url, 'base64url');
                    const bindingProof = computeHomeQrBindingProofV2({
                        direction: link.invite.direction,
                        qrSecret,
                        pairId: link.invite.pairId,
                        homeServerIdentityId: link.invite.home.homeServerIdentityId,
                        requesterPublicKey: keypair.publicKey,
                        expiresAtMs: link.invite.expiresAtMs,
                    });
                    const v2RequestContext = {
                        pairId: link.invite.pairId,
                        homeServerIdentityId: link.invite.home.homeServerIdentityId,
                        expiresAtMs: link.invite.expiresAtMs,
                        bindingProof,
                    };
                    let startFailureCount = 0;
                    while (true) {
                        const startResult = await authQRStart(keypair, target, { signal: attempt.controller.signal });
                        if (!isCurrentAttempt(attempt.id)) return;
                        if (startResult.ok) break;
                        if (startResult.reason === 'cancelled') return;
                        if (startResult.reason === 'client_certificate' && repairAtTarget(target, startResult.failure)) return;
                        if (startResult.reason !== 'transient') {
                            publishTerminalResult('invalid_request');
                            return;
                        }
                        startFailureCount += 1;
                        trackAuthEnrollmentTransientRetry();
                        const shouldRetry = await waitForEnrollmentRetry({
                            expiresAtMs: link.invite.expiresAtMs,
                            failureCount: startFailureCount,
                            signal: attempt.controller.signal,
                        });
                        if (!shouldRetry) {
                            if (isCurrentAttempt(attempt.id)) {
                                publishTerminalResult('expired');
                            }
                            return;
                        }
                    }

                    // V2 joins derive the rendezvous secret from QR-only material; V1 links
                    // keep their released reader semantics.
                    const rendezvousSecret = encodeBase64(deriveHomeQrRendezvousSecretV2(qrSecret), 'base64url');

                    // Submitting the bound request is the direct-QR authorization boundary.
                    // From here, the trusted Home may complete automatically, so local Cancel
                    // must not claim the enrollment was revoked.
                    attempt.cancellable = false;
                    setNavigationLocked(true);
                    setPhase('securing');
                    const pairingParams = {
                        pairId: link.invite.pairId,
                        secret: rendezvousSecret,
                        publicKey: encodeBase64(keypair.publicKey),
                        deviceLabel: resolveDeviceLabel() ?? undefined,
                        homeServerIdentityId: v2RequestContext.homeServerIdentityId,
                        expiresAtMs: v2RequestContext.expiresAtMs,
                        bindingProof: v2RequestContext.bindingProof,
                    };
                    let pairingFailureCount = 0;
                    let pairingRes: PairingRequestResult;
                    while (true) {
                        try {
                            pairingRes = await pairingRequest(pairingParams, target, { signal });
                        } catch (error) {
                            if (!isCurrentAttempt(attempt.id)) return;
                            if (repairAtTarget(target, readHomeCertificateConnectionFailure(error))) return;
                            throw error;
                        }
                        if (!isCurrentAttempt(attempt.id)) return;
                        if (pairingRes.ok) break;
                        if (pairingRes.reason !== 'http_error' || !isTransientEnrollmentStatus(pairingRes.status)) break;
                        pairingFailureCount += 1;
                        trackAuthEnrollmentTransientRetry();
                        const shouldRetry = await waitForEnrollmentRetry({
                            expiresAtMs: link.invite.expiresAtMs,
                            failureCount: pairingFailureCount,
                            signal: attempt.controller.signal,
                        });
                        if (!shouldRetry) {
                            if (isCurrentAttempt(attempt.id)) {
                                publishTerminalResult('expired');
                            }
                            return;
                        }
                    }

                    if (!pairingRes.ok) {
                        if (pairingRes.reason === 'not_found') {
                            publishTerminalResult('expired');
                        } else if (pairingRes.reason === 'already_requested') {
                            publishTerminalResult('already_requested');
                        } else {
                            publishTerminalResult('retryable_error');
                        }
                        return;
                    }

                    acceptedWait = {
                        destination: target.authenticatedCredentialDestination,
                        keypair,
                        context: {
                            direction: link.invite.direction,
                            pairId: link.invite.pairId,
                            homeServerIdentityId: link.invite.home.homeServerIdentityId,
                            qrSecret,
                            bindingProof,
                            issuedAtMs: link.invite.issuedAtMs,
                            expiresAtMs: link.invite.expiresAtMs,
                        },
                    };
                } else {
                    attempt.cancellable = false;
                    setNavigationLocked(true);
                    setPhase('securing');
                }

                const result = await authQRWait(acceptedWait.keypair, target, {
                    shouldCancel: () => !isCurrentAttempt(attempt.id),
                    signal,
                    v2Context: acceptedWait.context,
                });

                if (!isCurrentAttempt(attempt.id)) return;

                if (result.ok) {
                    // Credential persistence/profile adoption cannot be rolled back as one unit.
                    // Once authorization succeeds, stop presenting Cancel before entering that
                    // commit boundary so a late press cannot claim the attempt was cancelled.
                    attempt.cancellable = false;
                    setNavigationLocked(true);
                    setPhase('securing');
                    if (!observedHomeDescriptor) return;
                    if (props.onCredentials) {
                        if (!result.homeServerIdentityId || result.homeServerIdentityId !== props.expectedHomeServerIdentityId) return;
                        await props.onCredentials({ credentials: result.credentials, homeServerIdentityId: result.homeServerIdentityId });
                        return;
                    }
                    // The exact Home's adoption can remount the workflow inside the signed-in pane.
                    if (holdWebArrival) releaseArrival = holdFirstArrivalStep();
                    const stored = await completeEnrollment(
                        result.credentials,
                        result.homeServerIdentityId,
                        observedHomeDescriptor,
                        reachedApplicationOrigin,
                    );
                    if (!isCurrentAttempt(attempt.id)) {
                        // Profile adoption can retire this route as it publishes the credentials.
                        // Keep the original frame for the root's Home arrival in that case.
                        if (stored.kind === 'completed') releaseArrival = undefined;
                        return;
                    }
                    if (stored.kind === 'partial_commit') {
                        const failure = stored.error;
                        if (failure instanceof HomeProfileAdoptionPartialCommitError && failure.canRetry) {
                            const credentials = result.credentials;
                            retainedAdoptionRef.current = {
                                invite: link.invite,
                                credentials,
                                finish: () => finalizeRetainedHomeProfileAdoption({
                                    descriptor: observedHomeDescriptor, source: 'qr', preserveUserLabel: true, reachedApplicationOrigin, credentials,
                                }, failure),
                            };
                        }
                        publishTerminalResult('partial_commit');
                        return;
                    }
                    if (stored.kind === 'kept') {
                        publishTerminalResult('account_key_kept');
                        return;
                    }
                    if (stored.kind === 'failed') {
                        publishTerminalResult('retryable_error');
                        return;
                    }
                    const outcome = await finishEnrolledHome({
                        profileId: stored.profile.id,
                        targetLabel: formatHomeEnrollmentTargetLabel(link.invite.home),
                        credentials: result.credentials,
                        homeServerIdentityId: observedHomeDescriptor.homeServerIdentityId,
                        attemptId: attempt.id,
                    });
                    if (outcome === 'handoff') releaseArrival = undefined;
                    else if (outcome) publishTerminalResult(outcome);
                } else {
                    if (result.reason === 'cancelled') {
                        return;
                    }
                    if (result.reason === 'client_certificate' && repairAtTarget(target, result.failure)) return;
                    if (result.reason === 'expired') {
                        publishTerminalResult('expired');
                    } else if (result.reason === 'malformed_response') {
                        retainContactRetry();
                        publishTerminalResult(result.reason);
                    } else if (result.reason === NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE) {
                        publishTerminalResult('update_required');
                    } else if (
                        result.reason === 'rejected'
                        || result.reason === PAIRING_CONTENT_RELINK_REQUIRED
                        || result.reason === 'wrong_target'
                        || result.reason === 'unknown_pairing_envelope'
                        || result.reason === 'wrong_pairing_transcript'
                        || result.reason === 'update_required'
                    ) {
                        publishTerminalResult(result.reason);
                    } else {
                        publishTerminalResult('invalid_request');
                    }
                }
            } catch (error) {
                if (isCurrentAttempt(attempt.id)) {
                    if (error instanceof HomeProfileAdoptionConflictError) {
                        publishTerminalResult(error.code === 'identity_mismatch' ? 'wrong_target' : 'invalid_request');
                    } else {
                        publishTerminalResult('retryable_error');
                    }
                }
            } finally {
                releaseArrival?.();
                await target?.close().catch(() => {});
                if (activeAttemptRef.current?.id === attempt.id) {
                    setNavigationLocked(false);
                    activeAttemptRef.current = null;
                    setPhase('idle');
                    if ('profile' in link && terminalResult === 'succeeded') {
                        setEnrollmentResult('succeeded');
                    }
                    if (!terminalResult) setActiveInvite(null);
                }
            }
        },
        [beginEnrollmentAttempt, completeEnrollment, finishEnrolledHome, handleBack, holdWebArrival,
            isCurrentAttempt, props.expectedHomeServerIdentityId, props.onCredentials],
    );

    const processPairingLink = React.useCallback(
        async (rawUrl: string) => {
            if (!activeAttemptRef.current) nextAttemptIdRef.current += 1;
            const link = classifyScannedLink(rawUrl);
            setExpiredRequesterCode(link.kind === 'expired_home_qr_invite' && link.direction === 'requester_displays');
            if (link.kind === 'account_connect') {
                const action = await promptAccountConnectApprovalRequired({ showQr: Boolean(props.onShowQrInstead) });
                if (action === 'showQr') {
                    openShowQrInstead();
                }
                return;
            }
            if (link.kind === 'legacy_pairing') {
                setEnrollmentResult('legacy_pairing');
                return;
            }
            if (link.kind === 'expired_home_qr_invite') {
                if (link.direction === 'requester_displays' && props.onRequesterInvite) {
                    props.onRequesterInvite(rawUrl);
                    return;
                }
                setEnrollmentResult('expired');
                return;
            }
            if (link.kind === 'team_join' || link.kind === 'source_setup') {
                // A pasted Team join link is a way into a Home too; its join screen owns the rest.
                router.push(link.path);
                return;
            }
            if (link.kind === 'terminal_connect') {
                await openTerminalConnectApproval(link.terminal, {
                    credentials: auth.credentials,
                    navigate: router.push,
                    refreshAuth: auth.refreshFromActiveServer,
                    isAuthenticated: auth.isAuthenticated,
                });
                return;
            }
            if (link.kind !== 'home_qr_invite') {
                setEnrollmentResult('invalid_request');
                return;
            }

            const invite = link.invite;
            if (invite.direction === 'requester_displays' && props.onRequesterInvite) {
                props.onRequesterInvite(rawUrl);
                return;
            }
            if (invite.direction === 'requester_displays') {
                // Show the Home this device already trusts. The link names its identity
                // but cannot choose the transport or the account receiving the approval.
                const resolution = resolveServerProfileForPortableIdentity(invite.home.homeServerIdentityId);
                const profile = resolution.kind === 'resolved' ? resolution.profile : null;
                const descriptor = profile ? buildHomeConnectionDescriptorForProfile(profile) : null;
                setActiveInvite(invite);
                if (!profile || !descriptor || resolveLinkOnlyHomeDescriptor(profile) || profile.serverIdentityId !== invite.home.homeServerIdentityId
                    || descriptor.homeServerIdentityId !== invite.home.homeServerIdentityId) {
                    setEnrollmentResult('wrong_target');
                    return;
                }
                setEnrollmentResult(null);
                const approval = { invite, profile, descriptor };
                setRequesterApproval(approval);
                setPendingRequesterApproval(approval);
                return;
            }
            return await processHomeQrInvite({ invite });
        },
        [auth.credentials, auth.isAuthenticated, auth.refreshFromActiveServer, classifyScannedLink, openShowQrInstead, processHomeQrInvite,
            props.onRequesterInvite, props.onShowQrInstead, router],
    );

    // The code whose question the person just cancelled is still in front of the camera; it doesn't ask again by itself.
    const cancelledScanRef = React.useRef<string | null>(null);
    const processScan = async (data: unknown) => {
        const link = typeof data === 'string' ? data.trim() : '';
        if (!link || link === cancelledScanRef.current) return;
        setInviteOrigin('scanned');
        cancelledScanRef.current = await processPairingLink(link) === 'cancelled' ? link : null;
    };

    const approveRequester = React.useCallback(async () => {
        if (!pendingRequesterApproval) return;
        setPendingRequesterApproval(null);
        await processHomeQrInvite(pendingRequesterApproval);
    }, [pendingRequesterApproval, processHomeQrInvite]);

    const declineRequester = React.useCallback(async () => {
        if (!pendingRequesterApproval) return;
        const decision = { ...pendingRequesterApproval, decline: true } as const;
        setPendingRequesterApproval(null);
        setRequesterApproval(decision);
        await processHomeQrInvite(decision);
    }, [pendingRequesterApproval, processHomeQrInvite]);

    // Closing the sheet leaves; an approval still waiting on the new device stops with it.
    const closeRequesterApproval = React.useCallback(() => {
        void cancelEnrollmentAttempt();
        handleBack();
    }, [cancelEnrollmentAttempt, handleBack]);

    const retryRequesterApproval = React.useCallback(async () => {
        if (!requesterApproval) return;
        await processHomeQrInvite(requesterApproval, true);
    }, [processHomeQrInvite, requesterApproval]);

    // A routed requester code is asked about once it is read; until then the sheet stands with its picture only.
    const initialRequesterLink = React.useMemo(() => {
        const link = typeof props.initialPairingLink === 'string' ? props.initialPairingLink.trim() : '';
        const invite = link ? classifyScannedLink(link) : null;
        return (invite?.kind === 'home_qr_invite' ? invite.invite : invite?.kind === 'expired_home_qr_invite' ? invite : null)
            ?.direction === 'requester_displays';
    }, [classifyScannedLink, props.initialPairingLink]);

    const processedInitialPairingLinkRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        const initialPairingLink = typeof props.initialPairingLink === 'string'
            ? props.initialPairingLink.trim()
            : '';
        if (
            !initialPairingLink
            || !isFocused
            || pairingState !== 'enabled'
            || phase !== 'idle'
            || pendingRequesterApproval
            || processedInitialPairingLinkRef.current === initialPairingLink
        ) {
            return;
        }
        processedInitialPairingLinkRef.current = initialPairingLink;
        setInviteOrigin('link');
        void processPairingLink(initialPairingLink).then(result => {
            if (result === 'cancelled') props.onInitialLinkCancelled?.();
        });
    }, [isFocused, pairingState, pendingRequesterApproval, phase, processPairingLink, props.initialPairingLink, props.onInitialLinkCancelled]);

    React.useEffect(() => {
        return () => {
            nextAttemptIdRef.current += 1;
            const attempt = activeAttemptRef.current;
            activeAttemptRef.current = null;
            // Irreversible Home-side completion may continue after unmount, but
            // clearing local ownership prevents stale UI/navigation dispatch.
            if (!attempt?.cancellable) return;
            // A started pairing row's completion loop consumes it on abort.
            attempt.controller.abort();
        };
    }, []);

    const enrollmentPresentation = resolveHomeEnrollmentPresentation({
        kind: 'scanner',
        phase,
        ...(activeInvite ? { direction: activeInvite.direction } : {}),
        ...(enrollmentResult ? { result: enrollmentResult } : {}),
        inviteOrigin,
        linkEntryAvailable: typeof props.onOpenPairingLinkEntry === 'function',
        canRetryRetainedHome: retainedAdoptionRef.current !== null,
    });
    const openNewPairingLinkEntry = React.useCallback(() => {
        resetEnrollmentResult();
        props.onOpenPairingLinkEntry?.();
    }, [props.onOpenPairingLinkEntry, resetEnrollmentResult]);
    // The result's one way on: the same code again, a new code by the route the old one came, or done.
    const resultAction = enrollmentPresentation.recoveryAction === 'retry_retained_home' && activeInvite
        ? {
            testID: 'restore-enrollment-retry-retained-home',
            title: t('connect.retryRetainedHome', { home: formatHomeEnrollmentTargetLabel(activeInvite.home) }),
            onPress: retryRetainedHome,
        }
        : enrollmentPresentation.recoveryAction === 'retry'
            ? { testID: 'restore-enrollment-retry', title: t('common.retry'), onPress: contactRetry?.run ?? resetEnrollmentResult }
            : enrollmentPresentation.recoveryAction === 'scan_new_code'
                ? { testID: 'restore-enrollment-scan-new', title: t('connect.scanNewQr'), onPress: resetEnrollmentResult }
                : enrollmentPresentation.recoveryAction === 'enter_new_link'
                    ? { testID: 'restore-enrollment-paste-new', title: t('connect.pasteNewLink'), onPress: openNewPairingLinkEntry }
                    : { testID: 'restore-enrollment-done', title: t('common.done'), onPress: handleBack };
    const certificateProblem = certificateRepair ? describeHomeCertificateFailure(certificateRepair.failure.code) : null;
    const statusText = certificateProblem && certificateRepair
        ? `${certificateRepair.address}\n${certificateProblem.body}`
        : t(enrollmentPresentation.primaryTranslationKey);
    // The card holds progress or the Home being joined; with neither (a link that never named a
    // Home) there is nothing to frame, so no empty capsule is drawn.
    const showStatusCard = enrollmentPresentation.activity
        || (enrollmentPresentation.contextualFacts !== 'none' && activeInvite != null);
    // The scanner says when the camera is refused; the step is then titled for it and Paste becomes its action.
    const [cameraRefused, setCameraRefused] = React.useState(false);
    // The same conditions that draw the live camera below (no desktop or requester result in front of it).
    const cameraLive = (pairingState === 'enabled' || pairingState === 'unknown') && !enrollmentResult
        && !desktopEnrollment && !pendingRequesterApproval && !props.renderPairingLinkEntry
        && (phase === 'idle' || retainFirstRunStep);
    const onHeadingChange = props.onHeadingChange;
    const resultStep = embedded && onHeadingChange !== undefined && enrollmentResult != null && !requesterApproved;
    const heading = cameraLive ? (cameraRefused ? 'camera_refused' : 'camera') : resultStep ? 'result' : null;
    React.useEffect(() => {
        onHeadingChange?.(heading);
    }, [heading, onHeadingChange]);

    // A new device's question and everything after it until the person leaves: one connect family sheet.
    const requesterInvite = requesterApproval?.invite
        ?? (activeInvite?.direction === 'requester_displays' ? activeInvite : null);
    const requesterProblem = (requesterInvite || expiredRequesterCode) && enrollmentResult ? resolveRequesterApprovalProblem(enrollmentResult) : null;
    const requesterStage: RequesterApprovalStage | null = requesterInvite || requesterProblem
        ? pendingRequesterApproval ? { kind: 'ready' }
            : requesterProblem ? { kind: 'problem', problem: requesterProblem, reason: statusText, title: certificateProblem?.title }
                : phase !== 'idle' ? { kind: requesterApproval?.decline ? 'checking' : 'adding' } : null
        : initialRequesterLink && !enrollmentResult && phase === 'idle' && (pairingState === 'enabled' || pairingState === 'unknown')
            ? { kind: 'checking' } : null;
    // A new question replaces the previous device's outcome notice: one message per state.
    const requesterQuestionOpen = requesterStage !== null;
    React.useEffect(() => {
        if (!requesterQuestionOpen) return;
        retirePresentationNotice('requester-device-added');
        retirePresentationNotice('requester-device-not-added');
    }, [requesterQuestionOpen]);

    if (requesterApproved) return null;

    const chooseCertificate = createHomeCertificateRepairAction(certificateRepair, 'restore-enrollment-use-client-certificate');
    const renderedRepair = certificateRepair ? props.renderCertificateRepair?.(certificateRepair) : null;
    const repairAction = renderedRepair ?? (chooseCertificate && (
        <StepPrimaryButton testID={chooseCertificate.testID} title={chooseCertificate.label} onPress={chooseCertificate.onPress} />
    ));

    // Said on the page this device joins from. A new device's code never leads this device anywhere.
    const joiningPlainHttp = activeInvite && activeInvite.direction !== 'requester_displays' ? plainHttpHome : null;
    const plainHttpNotice = joiningPlainHttp?.saidBy === 'page'
        ? <StepFieldHelp>{t('errors.privateHomeHttpNotice')}</StepFieldHelp> : null;

    if (requesterStage) {
        return (
            <RequesterApprovalQuestion
                stage={requesterStage}
                deviceLabel={requesterDeviceLabel(requesterInvite)}
                homeLabel={requesterApproval
                    ? resolveHomeSentenceLabel(requesterApproval.profile, requesterApproval.profile.id)
                    : t('common.homeProductName')}
                expiresAtMs={requesterInvite?.expiresAtMs ?? null}
                onAdd={approveRequester}
                onDontAdd={declineRequester}
                onClose={navigationLocked ? undefined : closeRequesterApproval}
                onTryAgain={retryRequesterApproval}
                repairAction={chooseCertificate}
                repairContent={renderedRepair}
                onScanAgain={() => router.replace('/scan/account')}
                onOpenDevices={() => router.replace('/settings/account')}
                onGoHome={goHome}
            />
        );
    }

    if (props.renderPairingLinkEntry && pairingState === 'enabled'
        && !enrollmentResult && !desktopEnrollment && !pendingRequesterApproval) {
        return (
            <>
                {props.renderPairingLinkEntry(async link => {
                    setInviteOrigin('link');
                    return await processPairingLink(link) ?? true;
                }, joiningPlainHttp?.profileId)}
                {plainHttpNotice}
                {contactRetry ? renderAlternative('restore-enrollment-cancel', t('common.cancel'), cancelEnrollmentAttempt) : null}
            </>
        );
    }

    if (pairingState === 'unknown' && !enrollmentResult) {
        const frame = (
            <View style={containerStyle}>
                <View style={contentWrapperStyle}>
                    {embedded ? null : <Text style={styles.title}>{t('connect.restoreAccount')}</Text>}
                    <Text style={subtitleStyle}>{t('common.loading')}</Text>

                    <View style={[styles.statusCard, embedded ? styles.embeddedStatusCard : null]}>
                        <ActivitySpinner size="small" color={theme.colors.text.primary} />
                    </View>

                    <View style={[styles.footer, embedded ? styles.embeddedFooter : null]}>
                        {canOpenSecretKeyLogin ? renderAlternative('restore-open-manual', t('connect.restoreWithSecretKeyInstead'), openSecretKeyLogin) : null}
                        {props.onShowQrInstead ? renderAlternative('restore-show-qr-instead', t('connect.showQrInstead'), openShowQrInstead) : null}
                        {props.renderAdditionalSignInWays?.(undefined, undefined, undefined, undefined, undefined, joiningPlainHttp?.profileId)}
                        {showBack ? renderAlternative('restore-scan-cancel', t('common.back'), handleBack) : null}
                    </View>
                </View>
            </View>
        );

        return embedded ? frame : (
            <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>
                {frame}
            </ScrollView>
        );
    }

    if (pairingState !== 'enabled' && !enrollmentResult) {
        const frame = (
            <View style={containerStyle}>
                <View style={contentWrapperStyle}>
                    {embedded ? null : <Text style={styles.title}>{t('connect.restoreAccount')}</Text>}
                    <SurfaceStateCard
                        testID="restore-scan-unavailable"
                        size="line"
                        lineLayout="notice"
                        kind="unavailable"
                        title={t('connect.scanComputerQrUnavailableTitle')}
                        reason={t('connect.scanComputerQrUnavailableBody')}
                        accessibilitySemantics="status"
                    />

                    <View style={[styles.footer, embedded ? styles.embeddedFooter : null]}>
                        {canOpenSecretKeyLogin ? renderAlternative('restore-open-manual', t('connect.restoreWithSecretKeyInstead'), openSecretKeyLogin) : null}
                        {props.onShowQrInstead ? renderAlternative('restore-show-qr-instead', t('connect.showQrInstead'), openShowQrInstead) : null}
                        {showBack ? renderAlternative('restore-scan-cancel', t('common.back'), handleBack) : null}
                    </View>
                </View>
            </View>
        );

        return embedded ? frame : (
            <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>
                {frame}
            </ScrollView>
        );
    }

    if (desktopEnrollment) {
        const frame = <View style={containerStyle}><View style={contentWrapperStyle}>
            <EnrolledComputerSetup profileId={desktopEnrollment.profileId} onBack={handleBack} onContinue={() => {
                const generation = desktopCompletionGenerationRef.current;
                void (async () => {
                    if (props.onAuthenticated) {
                        await props.onAuthenticated({ credentials: desktopEnrollment.credentials,
                            homeServerIdentityId: desktopEnrollment.homeServerIdentityId });
                        return;
                    }
                    trackAccountRestored();
                    if (props.entryIntent === 'add_home') {
                        setEnrollmentResult('succeeded');
                        setDesktopEnrollment(null);
                        return;
                    }
                    const result = await openEnrolledHomeOrReturnToShell({
                        profileId: desktopEnrollment.profileId,
                        targetLabel: desktopEnrollment.targetLabel,
                        isCurrent: () => desktopCompletionGenerationRef.current === generation,
                        refreshAuth: auth.refreshFromActiveServer,
                    });
                    if (result !== 'cancelled' && desktopCompletionGenerationRef.current === generation) {
                        setShellNavigationRequested(result);
                    }
                })();
            }} />
        </View></View>;
        return embedded ? frame : <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>{frame}</ScrollView>;
    }

    if (cameraLive && embedded && (props.renderAdditionalSignInWays || props.onHeadingChange)) {
        // The camera step (lab "Point at your computer"): the camera as a window on the column, its one status line,
        // then the same ways row as Approve, with this view's own ways leading it. A step host without the model's
        // ways (the standalone restore route) gets this view's own ways on the shared row.
        const leading: StepWay[] = [
            ...(rowBack ? [stepRowBackWay(rowBack)] : []),
            // The recovery key opens its own step (lab direction A), as Approve's key does.
            ...(canOpenSecretKeyLogin ? [{
                testID: 'restore-open-manual', title: t('connect.secretKeyInputLabel'), iconName: 'key', onPress: openSecretKeyLogin,
            } satisfies StepWay] : []),
            // A refused camera makes Paste the step's action, so the row doesn't offer it twice.
            ...(props.onOpenPairingLinkEntry && !cameraRefused ? [{
                testID: 'restore-enter-pairing-link', title: t('connect.pairingLinkPlaceholder'), iconName: 'link',
                onPress: props.onOpenPairingLinkEntry,
            } satisfies StepWay] : []),
        ];
        const ownWays: StepWay[] = [
            ...leading,
            ...(props.onShowQrInstead ? [{
                testID: 'restore-show-qr-instead', title: t('connect.signInShowQr'), iconName: 'qr-code', onPress: openShowQrInstead,
            } satisfies StepWay] : []),
        ];
        return (
            <View style={styles.cameraStep}>
                <QrCodeScannerView
                    previewRef={scannerFocal}
                    active={isFocused}
                    testIDPrefix="restore-scan"
                    title={t('connect.pointAtComputerTitle')}
                    permissionRequiredMessage={t('modals.cameraPermissionsRequiredToScanQr')}
                    embedded
                    previewHeight={cameraPreviewHeight}
                    onCameraRefusedChange={setCameraRefused}
                    refusedAction={props.onOpenPairingLinkEntry
                        ? { testID: 'restore-scan-paste-link', label: t('connect.pasteTheLink'), onPress: props.onOpenPairingLinkEntry }
                        : undefined}
                    onScan={async (data) => {
                        if (phase === 'idle') await processScan(data);
                    }}
                    liveStatus={
                        <PairingStatusPill testID="restore-scan-status">
                            <View style={pairingStatusStyles.line}>
                                <PairingStatusWaitingDot />
                                <Text style={pairingStatusStyles.text}>{t('connect.lookingForCode')}</Text>
                            </View>
                        </PairingStatusPill>
                    }
                />
                {plainHttpNotice}
                {props.renderAdditionalSignInWays
                    ? props.renderAdditionalSignInWays(undefined, leading, undefined, undefined, undefined, joiningPlainHttp?.profileId)
                    : <StepWaysRow ways={ownWays} />}
            </View>
        );
    }

    if (phase === 'idle' && !enrollmentResult) {
        return (
            <QrCodeScannerView
                previewRef={scannerFocal}
                active={isFocused}
                testIDPrefix="restore-scan"
                title={t('connect.scanExistingHomeQrTitle')}
                subtitle={t('connect.scanComputerQrInstructions')}
                permissionRequiredMessage={t('modals.cameraPermissionsRequiredToScanQr')}
                embedded={props.embedded}
                onCancel={showBack ? handleBack : undefined}
                onScan={processScan}
                footer={
                    <>
                        {/* On a step column the scanner's own state (Retry) is the one primary and link entry is
                            one more quiet way in, like the others; standalone it stays the filled action. */}
                        {props.onOpenPairingLinkEntry ? (embedded
                            ? renderAlternative('restore-enter-pairing-link', t('connect.pairingLinkPlaceholder'), props.onOpenPairingLinkEntry)
                            : <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-enter-pairing-link"
                                    size="normal"
                                    title={t('connect.pairingLinkPlaceholder')}
                                    onPress={props.onOpenPairingLinkEntry}
                                />
                            </View>) : null}
                        {canOpenSecretKeyLogin ? renderAlternative('restore-open-manual', t('connect.restoreWithSecretKeyInstead'), openSecretKeyLogin) : null}
                        {props.onShowQrInstead ? renderAlternative('restore-show-qr-instead', t('connect.showQrInstead'), openShowQrInstead) : null}
                    </>
                }
            />
        );
    }

    if (resultStep) {
        // A terminal answer on a step column is its own problem step (lab direction A): its mark and heading, what to
        // do, then its one way on beside the step's Back.
        const resultHeading = SCANNER_RESULT_HEADINGS[enrollmentResult];
        return (
            <View style={styles.resultStep}>
                <StepProblemHeading
                    iconName={resultHeading.iconName}
                    title={certificateProblem?.title ?? t(resultHeading.titleKey)}
                    subtitle={statusText}
                    subtitleTestID="restore-enrollment-result"
                    context={enrollmentPresentation.contextualFacts !== 'none' && activeInvite
                        ? <HomeContextLine testID="restore-enrollment-home" label={formatHomeEnrollmentTargetLabel(activeInvite.home)} />
                        : undefined}
                />
                <StepActions>
                    {repairAction ?? <StepPrimaryButton
                        testID={resultAction.testID}
                        title={resultAction.title}
                        onPress={resultAction.onPress}
                        iconName={enrollmentPresentation.recoveryAction === 'scan_new_code' ? 'qr-code'
                            : enrollmentPresentation.recoveryAction === 'enter_new_link' ? 'link' : null}
                    />}
                    {props.entryIntent === 'enter_home' ? (
                        <StepQuietAction
                            testID="restore-open-lost-access"
                            label={t('connect.lostAccessLink')}
                            onPress={props.onOpenLostAccess ?? (() => moveToRoute(() => router.push('/restore/lost-access')))}
                        />
                    ) : null}
                </StepActions>
            </View>
        );
    }

    const frame = (
        <View style={containerStyle}>
            <View style={contentWrapperStyle}>
                {embedded ? null : <Text style={styles.title}>{certificateProblem?.title ?? t('connect.restoreAccount')}</Text>}
                <Text
                    testID={phase === 'securing' ? 'restore-enrollment-securing' : undefined}
                    style={subtitleStyle}
                    accessibilityLiveRegion={enrollmentPresentation.liveRegion}
                >
                    {statusText}
                </Text>

                {showStatusCard ? <View style={[styles.statusCard, embedded ? styles.embeddedStatusCard : null]}>
                    {enrollmentPresentation.activity ? (
                        <ActivitySpinner size="small" color={theme.colors.text.primary} />
                    ) : null}
                    {enrollmentPresentation.contextualFacts !== 'none' && activeInvite ? (
                        <>
                            <Text style={styles.detailLabel}>{t('common.homeProductName')}</Text>
                            <Text style={styles.identityValue} numberOfLines={2}>
                                {formatHomeEnrollmentTargetLabel(activeInvite.home)}
                            </Text>
                            <Text style={styles.detailLabel}>
                                {/* A new device's code is asked about on its own sheet; here this device is the one joining. */}
                                {t('connect.requestingDeviceLabel')}: {resolveDeviceLabel() ?? t('connect.thisDevice')}
                            </Text>
                            <Text style={styles.detailLabel}>
                                {t('connect.expiresAtLabel')}: {formatEnrollmentExpiry(activeInvite.expiresAtMs)}
                            </Text>
                        </>
                    ) : null}
                    {plainHttpNotice}
                </View> : null}

                {enrollmentResult ? (
                    <View style={[styles.footer, embedded ? styles.embeddedFooter : null]}>
                        {/* Embedded, the result's one way on is the step's primary, the same height as the
                            Continue that led here; standalone it keeps the dialog-sized quiet button. */}
                        {repairAction ?? <View style={embedded ? styles.embeddedFooterButton : styles.footerButton}>
                            <RoundButton
                                testID={resultAction.testID}
                                size={embedded ? 'large' : 'small'}
                                title={resultAction.title}
                                display={embedded ? 'default' : 'inverted'}
                                onPress={resultAction.onPress}
                            />
                        </View>}
                    </View>
                ) : phase !== 'securing' ? (
                    <View style={[styles.footer, embedded ? styles.embeddedFooter : null]}>
                        {embedded ? renderAlternative('restore-enrollment-cancel', t('common.cancel'), cancelEnrollmentAttempt) : (
                            <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-enrollment-cancel"
                                    size="small"
                                    title={t('common.cancel')}
                                    display="inverted"
                                    onPress={cancelEnrollmentAttempt}
                                />
                            </View>
                        )}
                    </View>
                ) : null}
            </View>
        </View>
    );

    return embedded ? frame : (
        <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>
            {frame}
        </ScrollView>
    );
});
