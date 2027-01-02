import React, { useState, useEffect } from 'react';
import { useFirstRunRouteMove, useFirstRunWorkflowMotion } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { Platform, View, ScrollView } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { useHomeArrivalPhase } from '@/components/hub/homeArrival';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getAuthProvider } from '@/auth/providers/registry';
import type { RestoreRedirectReason, RestoreRedirectNotice } from '@/auth/providers/types';
import { Text } from '@/components/ui/text/Text';
import { canUseCurrentDeviceQrScanner } from '@/utils/platform/qrScannerSupport';
import { useReversePairingSession } from '@/hooks/auth/useReversePairingSession';
import { useHomeCertificateProblem } from '@/components/navigation/connectionStatus/useHomeCertificateProblem';
import { resolveLinkOnlyHomeDisplayAddress } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import {
    formatHomeEnrollmentTargetLabel,
    resolveHomeEnrollmentPresentation,
} from '@/auth/pairing/pairingPresentation';
import { usePreventRemove } from 'expo-router/build/react-navigation/native/index';
import { RequesterCodeCard } from './RequesterCodeCard';
import { PairingLinkDisclosure } from '@/components/auth/pairing/PairingLinkDisclosure';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { openEnrolledHomeOrReturnToShell, type OpenEnrolledHomeResult } from '@/auth/pairing/openEnrolledHome';
import { cancelFirstArrivalStep, holdFirstArrivalStep } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useAuth } from '@/auth/context/AuthContext';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { EnrolledComputerSetup } from './EnrolledComputerSetup';
import { STEP_DOOR_WIDTH_PX, StepFieldHelp, StepWaysRow } from '@/components/onboarding/unauthShell/StepFormParts';
import { useStepRowBack } from '@/components/onboarding/unauthShell/stepBack';
import { stepRowBackWay, type StepWay } from '@/components/onboarding/unauthShell/StepWayWells';

const RESTORE_MANUAL_TEST_ID = 'restore-open-manual';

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
    embeddedRequesterNotice: {
        alignSelf: 'center',
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
    },
    embeddedPlainHttpNotice: {
        marginTop: theme.space.s12,
    },
    noticeCard: {
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 14,
        paddingHorizontal: theme.space.s16,
        paddingVertical: 14,
        backgroundColor: theme.colors.surface.base,
    },
    noticeTitle: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
        marginBottom: theme.space.s6,
    },
    noticeBody: {
        fontSize: 14,
        color: theme.colors.text.secondary,
        lineHeight: 20,
        ...Typography.default(),
    },
    sectionLead: {
        fontSize: 16,
        color: theme.colors.text.secondary,
        marginTop: theme.space.s12,
        marginBottom: theme.space.s12,
        textAlign: 'center',
        lineHeight: 24,
        ...Typography.default(),
    },
    // Embedded, the view is a step on its host's column (like the scanner and link entry beside
    // it): copy, the QR and the actions start at the column's edge under the host's heading, the
    // QR stands on the pane without a card, and the other ways in are quiet text actions.
    embeddedNoticeCard: {
        marginBottom: theme.space.s16,
    },
    embeddedWayName: {
        alignSelf: 'center',
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
        marginBottom: theme.space.s16,
        gap: theme.space.s4,
    },
    embeddedWayTitle: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
        textAlign: 'center',
    },
    embeddedWayHelp: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    embeddedStatusCard: {
        marginTop: 0,
        borderWidth: 0,
        paddingHorizontal: 0,
        paddingVertical: 0,
        alignItems: 'center',
        backgroundColor: 'transparent',
        gap: theme.space.s12,
    },
    embeddedQrBlockInner: {
        alignItems: 'center',
        paddingVertical: 0,
    },
    embeddedRequesterCode: {
        alignItems: 'center',
    },
    embeddedLinkSurface: {
        width: '100%',
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: theme.borderRadius.lg,
    },
    // The Home the code is for, one quiet line over the code (direction A keeps the step's heading as its title).
    embeddedTargetName: {
        marginTop: 0,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    embeddedActions: {
        width: '100%',
        marginTop: theme.space.s24,
        alignItems: 'center',
        gap: theme.space.s16,
    },
    embeddedPrimary: {
        width: '100%',
    },
    embeddedNamedWay: {
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
    },
    qrBlock: {
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        paddingVertical: theme.space.s10,
    },
    statusCard: {
        marginTop: theme.space.s12,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 14,
        paddingHorizontal: theme.space.s16,
        paddingVertical: 14,
        alignItems: 'center',
        backgroundColor: theme.colors.surface.base,
    },
    targetName: {
        marginTop: theme.space.s8,
        ...Typography.variant('heading'),
        textAlign: 'center',
        color: theme.colors.text.primary,
    },
    footer: {
        marginTop: theme.space.s16,
        alignItems: 'center',
        width: '100%',
    },
    footerButton: {
        width: '100%',
        maxWidth: 320,
    },
    footerButtonSpacer: {
        height: 10,
    },
    textInput: {
        backgroundColor: theme.colors.input.background,
        padding: theme.space.s16,
        borderRadius: 8,
        marginBottom: theme.space.s24,
        fontFamily: 'IBMPlexMono-Regular',
        fontSize: 14,
        minHeight: 120,
        textAlignVertical: 'top',
        color: theme.colors.input.text,
    },
}));

function paramString(params: Record<string, unknown>, key: string): string | null {
    const value = params[key];
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : null;
    return typeof value === 'string' ? value : null;
}

function parseRestoreRedirectReason(value: unknown): RestoreRedirectReason | null {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw === 'provider_already_linked') return raw;
    return null;
}

export type RestoreQrViewProps = Readonly<{
    entryIntent: HomeQrEntryIntent;
    targetProfileId?: string | null;
    repairAccountId?: string;
    /** Where the sign-in that led here started; both this approval and the recovery key go on there. */
    returnTo?: string;
    embedded?: boolean;
    /** A certificate was recognized and only the encryption key is missing: this code and the recovery key are each named. */
    certificateVerified?: boolean;
    onBack?: () => void;
    onExit?: () => void;
    onOpenSecretKeyLogin?: () => void;
    onOpenLostAccess?: () => void;
    /** The welcome model's ways for this step, following the controls for the active pairing. */
    renderAdditionalSignInWays?: (
        onLeave?: () => void,
        leading?: readonly StepWay[],
        onOpenTerminalLink?: () => void,
        approvalVisible?: boolean,
        pairingCertificateRepairProfileId?: string,
        pairingPlainHttpProfileId?: string,
    ) => React.ReactNode;
    onOpenScanQr?: () => void;
    onOpenPairingLinkEntry?: () => void;
    onOpenTerminalLink?: () => void;
    onNavigationLockChange?: (locked: boolean) => void;
}>;

export const RestoreQrView = React.memo(function RestoreQrView(props: RestoreQrViewProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const signInEntry = React.useContext(WizardAuthReturnRouteContext);
    const moveToRoute = useFirstRunRouteMove();
    const firstRun = useFirstRunWorkflowMotion();
    const auth = useAuth();
    const params = useLocalSearchParams() as Readonly<Record<string, string | string[] | undefined>>;
    const [providerResetEnabled, setProviderResetEnabled] = useState(false);
    const embedded = props.embedded === true;
    const canOpenScanner = typeof props.onOpenScanQr === 'function' && canUseCurrentDeviceQrScanner();
    const approvalPaint = React.useRef<((release?: () => void) => void) | null>(null);
    const beforeAdoption = React.useCallback((signal: AbortSignal) => {
        return new Promise<(() => void) | undefined>(resolve => {
            if (signal.aborted || document.hidden) return resolve(undefined);
            const abandon = () => finish();
            const onVisibility = () => { if (document.hidden) abandon(); };
            const finish = (release?: () => void) => {
                approvalPaint.current = null;
                document.removeEventListener('visibilitychange', onVisibility);
                signal.removeEventListener('abort', abandon);
                resolve(release);
            };
            approvalPaint.current = finish;
            document.addEventListener('visibilitychange', onVisibility);
            signal.addEventListener('abort', abandon, { once: true });
        });
    }, []);
    const reversePairing = useReversePairingSession({
        enabled: true,
        targetProfileId: props.targetProfileId ?? null,
        repairAccountId: props.repairAccountId,
        beforeAdoption: firstRun && Platform.OS === 'web' && props.entryIntent === 'enter_home' ? beforeAdoption : undefined,
    });
    const pairing = reversePairing.presentation;
    const [shellNavigationRequested, setShellNavigationRequested] = React.useState<Exclude<OpenEnrolledHomeResult, 'cancelled'> | null>(null);
    const [setupCompletedProfileId, setSetupCompletedProfileId] = React.useState<string | null>(null);
    const requiresComputerSetup = !props.repairAccountId && isDesktopHost() && pairing.phase === 'succeeded'
        && setupCompletedProfileId !== pairing.profileId;
    // Keep the approved code in place until the visible entrance has settled and adoption has finished.
    const shownCodeRef = React.useRef<Readonly<{ link: string; qrAvailable: boolean }> | null>(null);
    if (pairing.phase === 'ready') {
        if (shownCodeRef.current?.link !== pairing.link) {
            shownCodeRef.current = { link: pairing.link, qrAvailable: pairing.qrAvailable };
        }
    } else if (pairing.phase !== 'adding' && pairing.phase !== 'succeeded') shownCodeRef.current = null;
    const approvedCode = pairing.phase === 'adding' || pairing.phase === 'succeeded' ? shownCodeRef.current : null;
    const [settledCode, setSettledCode] = React.useState<typeof approvedCode>(null);
    const onApprovedSettled = React.useCallback(() => {
        if (shownCodeRef.current === approvedCode) setSettledCode(approvedCode);
    }, [approvedCode]);
    const approvalVisible = approvedCode !== null;
    const canLeaveApproved = !approvalVisible || approvedCode === settledCode;
    React.useLayoutEffect(() => {
        if (pairing.phase === 'adding' && canLeaveApproved && approvalPaint.current) {
            approvalPaint.current(holdFirstArrivalStep());
        }
    }, [canLeaveApproved, pairing.phase]);
    React.useLayoutEffect(() => () => approvalPaint.current?.(), []);
    const openGenerationRef = React.useRef(0);
    const handledProfileIdRef = React.useRef<string | null>(null);
    const presentation = resolveHomeEnrollmentPresentation(pairing.phase === 'target_failure'
        ? { kind: 'requester_display', phase: pairing.phase, reason: pairing.reason }
        : {
            kind: 'requester_display',
            phase: pairing.phase,
            ...(pairing.phase === 'retryable_error' ? { partialCommit: pairing.partialCommit !== null } : {}),
            ...(pairing.phase === 'invalid' ? { failure: pairing.reason } : {}),
            canRetryRetainedHome: reversePairing.canRetryRetainedHome,
        });
    // Once adoption succeeds, leaving is safe: the Home is already retained. Keeping the
    // removal guard active during the explicit open would also block the intentional route
    // replacement after a successful exact-profile switch.
    const claimOwnsNavigation = presentation.phase === 'verifying'
        || presentation.phase === 'adding';
    // "New account" on this step: the code it cancelled needs no replacement while the Account is made.
    const makingAccount = useHomeArrivalPhase(phase => phase === 'waiting' || phase === 'moving') && pairing.phase === 'cancelled';
    const showEmbeddedActions = embedded && (approvalVisible || (!claimOwnsNavigation && pairing.phase !== 'succeeded'));
    const chooseHome = showEmbeddedActions && presentation.phase === 'no_target' && !props.repairAccountId ? {
        testID: 'restore-choose-home',
        label: t('connect.addPhoneChooseHomeTitle'),
        onPress: () => router.push('/server'),
    } : undefined;
    usePreventRemove(claimOwnsNavigation, () => undefined);
    const targetProfile = props.targetProfileId ? getServerProfileById(props.targetProfileId) : null;
    const linkedAddress = targetProfile ? resolveLinkOnlyHomeDisplayAddress(targetProfile) : null;
    const targetLabel = 'descriptor' in pairing && pairing.descriptor !== undefined
        ? linkedAddress ?? formatHomeEnrollmentTargetLabel(pairing.descriptor)
        : null;
    const certificate = useHomeCertificateProblem(
        targetProfile,
        pairing.phase === 'target_failure' ? pairing.certificateFailure?.code : null,
        () => { void reversePairing.start(); },
        'reason',
        pairing.phase === 'target_failure' ? pairing.certificateRepair?.address : undefined,
    );
    const certificateButton = certificate?.action ? {
        testID: certificate.action.testID,
        title: certificate.action.label,
        action: certificate.action.onPress,
    } : null;
    const repairAlongsideRetry = certificate?.retryAlongsideRepair === true;
    const recoveryButton = certificateButton && !repairAlongsideRetry ? certificateButton : presentation.recoveryAction === 'retry_retained_home' && targetLabel
        ? {
            testID: 'restore-requester-retry-retained-home',
            title: linkedAddress ? t('common.retry') : t('connect.retryRetainedHome', { home: targetLabel }),
            action: reversePairing.retryRetainedHome,
        }
        : presentation.recoveryAction === 'retry'
            ? { testID: 'restore-requester-retry', title: t('common.retry'), action: reversePairing.start }
            : presentation.recoveryAction === 'create_new_qr' && !makingAccount
                ? { testID: 'restore-requester-create-new-qr', title: t('connect.generateNewQrCode'), action: reversePairing.start }
                : null;
    const recoveryButtons = [...(recoveryButton ? [recoveryButton] : []),
        ...(repairAlongsideRetry && certificateButton ? [certificateButton] : [])];
    const scrollViewStyle: StyleProp<ViewStyle> = embedded
        ? [styles.scrollView, { backgroundColor: 'transparent' }]
        : styles.scrollView;

    React.useEffect(() => {
        props.onNavigationLockChange?.(claimOwnsNavigation);
        return () => props.onNavigationLockChange?.(false);
    }, [claimOwnsNavigation, props.onNavigationLockChange]);

    React.useEffect(() => {
        if (pairing.phase !== 'succeeded' || props.entryIntent !== 'enter_home' || requiresComputerSetup || !canLeaveApproved) return;
        if (handledProfileIdRef.current === pairing.profileId) return;
        handledProfileIdRef.current = pairing.profileId;
        const generation = openGenerationRef.current + 1;
        openGenerationRef.current = generation;
        void openEnrolledHomeOrReturnToShell({
            profileId: pairing.profileId,
            targetLabel: formatHomeEnrollmentTargetLabel(pairing.descriptor),
            isCurrent: () => openGenerationRef.current === generation,
            refreshAuth: auth.refreshFromActiveServer,
        }).then((result) => {
            if (result !== 'opened' && firstRun) cancelFirstArrivalStep();
            if (result !== 'cancelled' && openGenerationRef.current === generation) {
                setShellNavigationRequested(result);
            }
        });
    }, [auth.refreshFromActiveServer, canLeaveApproved, firstRun, pairing, props.entryIntent, requiresComputerSetup]);

    React.useEffect(() => {
        if (!shellNavigationRequested || claimOwnsNavigation) return;
        if (props.repairAccountId) {
            router.replace('/settings/account');
            return;
        }
        if (signInEntry && shellNavigationRequested === 'opened') return;
        resolvePostAuthLanding({ replace: router.replace, returnTo: props.returnTo, resumePendingTerminal: shellNavigationRequested === 'opened' });
    }, [claimOwnsNavigation, props.repairAccountId, props.returnTo, router, shellNavigationRequested, signInEntry]);

    React.useEffect(() => () => {
        openGenerationRef.current += 1;
    }, []);

    const restoreRedirectNotice: RestoreRedirectNotice | null = React.useMemo(() => {
        const providerId = (paramString(params, 'provider') ?? '').trim().toLowerCase();
        const reason = parseRestoreRedirectReason(paramString(params, 'reason'));
        if (!providerId || !reason) return null;

        // A Team's own sign-in is known here only by the name it carried from the Home.
        const displayName = paramString(params, 'providerName')?.trim();
        const provider = getAuthProvider(providerId, displayName ? { displayName } : undefined);
        if (!provider?.getRestoreRedirectNotice) return null;
        return provider.getRestoreRedirectNotice({ reason });
    }, [params]);

    useEffect(() => {
        if (embedded) return;
        let mounted = true;
        fireAndForget((async () => {
            const features = await getReadyServerFeatures();
            const enabled = features?.features?.auth?.recovery?.providerReset?.enabled === true;
            if (mounted) setProviderResetEnabled(enabled);
        })(), { tag: 'RestoreQrView.loadProviderResetEnabled' });
        return () => {
            mounted = false;
        };
    }, [embedded]);

    const rowBack = useStepRowBack();
    const [pairingLinkShown, setPairingLinkShown] = React.useState(false);
    // Leaving for another way cancels the code: its card keeps its place while that way opens.
    const pendingCode = embedded && props.entryIntent === 'enter_home' && (pairing.phase === 'generating' || pairing.phase === 'cancelled');
    const code = pairing.phase === 'ready' ? pairing : approvedCode;
    const visibleTargetLabel = presentation.contextualFacts !== 'none' ? targetLabel : null;
    const hasStatusContent = pendingCode || code !== null || presentation.activity || visibleTargetLabel !== null;
    const plainHttp = hasStatusContent && targetProfile !== null
        && isPrivateHttpHomeApplicationUrl(linkedAddress ?? resolveHomeConnectionAddress(targetProfile));
    const openSecretKeyLogin = () => {
        if (embedded && props.onOpenSecretKeyLogin) {
            props.onOpenSecretKeyLogin();
            return;
        }
        const target = props.targetProfileId
            ? resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: props.targetProfileId })
            : null;
        const manualParams = {
            ...(props.targetProfileId ? {
                targetServerId: props.targetProfileId,
                targetServerUrl: target?.canonicalServerUrl ?? '',
            } : {}),
            ...(props.returnTo ? { returnTo: props.returnTo } : {}),
        };
        moveToRoute(() => router.push(Object.keys(manualParams).length > 0
            ? { pathname: '/restore/manual', params: manualParams }
            : '/restore/manual'));
    };

    if (requiresComputerSetup && pairing.phase === 'succeeded' && canLeaveApproved) {
        const frame = <View style={[styles.container, embedded ? styles.embeddedContainer : null]}>
            <View style={[styles.contentWrapper, embedded ? styles.embeddedContentWrapper : null]}>
                <EnrolledComputerSetup profileId={pairing.profileId}
                    onContinue={() => setSetupCompletedProfileId(pairing.profileId)}
                    onContinueWithoutSetup={props.entryIntent === 'add_home' ? props.onExit ?? props.onBack ?? router.back : undefined}
                    onBack={() => { if (props.onBack) props.onBack(); else router.back(); }} />
            </View>
        </View>;
        return embedded ? frame : <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>{frame}</ScrollView>;
    }

    const content = (
        <View style={[styles.container, embedded ? styles.embeddedContainer : null]}>
            <View style={[styles.contentWrapper, embedded ? styles.embeddedContentWrapper : null]}>
                {restoreRedirectNotice ? (
                    <View style={[styles.noticeCard, embedded ? styles.embeddedNoticeCard : null]}>
                        <Text style={styles.noticeTitle}>{restoreRedirectNotice.title}</Text>
                        <Text style={styles.noticeBody}>{restoreRedirectNotice.body}</Text>
                    </View>
                ) : null}

                {/* Embedded, the step's own heading says what to do with the code (Approve from a device you use). Signing
                    in, it stays through Approved: the code's check and pill say it, so nothing above them moves. Adding a
                    Home, the outcome line says what changed (the Home was added; the focused one did not change). */}
                {embedded && (pendingCode || pairing.phase === 'ready' || (approvedCode !== null && props.entryIntent === 'enter_home')) ? null : embedded ? (
                    // On the step a state that is not the code (a failure, a disabled way) is the door-width notice line.
                    <View style={styles.embeddedRequesterNotice}>
                        <HappierBodyEdgeContext.Provider value>
                            <SurfaceStateCard
                                testID="restore-requester-status"
                                size="line"
                                lineLayout="notice"
                                kind={presentation.activity ? 'loading' : presentation.liveRegion === 'assertive' ? 'warning' : 'empty'}
                                title={certificate?.title ?? t(presentation.primaryTranslationKey)}
                                reason={certificate?.body}
                                accessibilitySemantics={presentation.liveRegion === 'assertive' ? 'alert' : 'status'}
                                action={chooseHome}
                                actionGlyph={chooseHome ? 'forward' : undefined}
                            />
                        </HappierBodyEdgeContext.Provider>
                    </View>
                ) : (
                    <Text style={styles.sectionLead}>
                        {certificate ? `${certificate.title}\n${certificate.body}`
                            : t(pendingCode ? 'connect.showRequesterQrInstructions' : presentation.primaryTranslationKey)}
                    </Text>
                )}

                {props.certificateVerified && (pendingCode || code) ? (
                    <View style={styles.embeddedWayName}>
                        <Text accessibilityRole="header" aria-level={2} style={styles.embeddedWayTitle}>{t('connect.approveFromDeviceTitle')}</Text>
                        <Text style={styles.embeddedWayHelp}>{t('connect.approveFromDeviceSubtitle')}</Text>
                    </View>
                ) : null}

                {/* On the step column an empty status block (no progress, Home or QR) draws nothing. */}
                {embedded && !hasStatusContent ? null : <View
                    style={[styles.statusCard, embedded ? styles.embeddedStatusCard : null]}
                    accessibilityLiveRegion={presentation.liveRegion}
                >
                    {presentation.activity && approvedCode === null && !pendingCode ? (
                        <ActivitySpinner size="small" />
                    ) : null}
                    {/* On the step the heading already says where to approve; the raw host line is the card's only. */}
                    {!embedded && (pendingCode || visibleTargetLabel) ? (
                        <Text testID="restore-requester-host" aria-hidden={pendingCode || undefined} style={[styles.targetName, embedded ? styles.embeddedTargetName : null]}>
                            {visibleTargetLabel ?? '\u00a0'}
                        </Text>
                    ) : null}
                    {pendingCode || code ? (
                        <View style={[styles.qrBlock, embedded ? styles.embeddedQrBlockInner : null]}>
                            <RequesterCodeCard
                                link={code?.link ?? null}
                                pendingLabel={makingAccount ? t('welcome.welcomeMakingKeyTitle') : undefined}
                                qrAvailable={code?.qrAvailable ?? false}
                                expiresAtMs={pairing.phase === 'ready' ? pairing.invite.expiresAtMs : null}
                                approved={approvedCode !== null}
                                onApprovedSettled={onApprovedSettled}
                                style={embedded ? styles.embeddedRequesterCode : undefined}
                            />
                        </View>
                    ) : null}
                    {pairing.phase === 'ready' && !embedded ? (
                        <PairingLinkDisclosure testIDPrefix="restore-requester-link" link={pairing.link} />
                    ) : null}
                    {/* Embedded, the link opens from its mark on the ways row (lab Approve has no Details block). The
                        step column may run over the planet (owner 2026-11-27), so the opened link stands on the
                        column's glass as its other Elements do. */}
                    {pairing.phase === 'ready' && embedded && pairingLinkShown ? (
                        <GlassSurface surfaceGroup="card" nested finishRole={null} solidColor={theme.colors.surface.base}
                            style={[styles.embeddedLinkSurface, { borderColor: theme.colors.border.default }]}>
                            <PairingLinkDisclosure testIDPrefix="restore-requester-link" link={pairing.link} open />
                        </GlassSurface>
                    ) : null}
                </View>}
                {!plainHttp ? null : embedded ? (
                    <View style={[styles.embeddedRequesterNotice, styles.embeddedPlainHttpNotice]}>
                        <HappierBodyEdgeContext.Provider value>
                            <SurfaceStateCard testID="restore-home-plain-http" size="line" lineLayout="notice" kind="warning"
                                title={t('errors.privateHomeHttpNotice')} accessibilitySemantics="status" />
                        </HappierBodyEdgeContext.Provider>
                    </View>
                ) : <StepFieldHelp>{t('errors.privateHomeHttpNotice')}</StepFieldHelp>}

                {showEmbeddedActions ? (
                    // Approved keeps the ways visible during credential adoption and the exit animation.
                    <View style={styles.embeddedActions} pointerEvents={approvalVisible ? 'none' : 'auto'}
                        aria-hidden={approvalVisible || undefined} accessibilityElementsHidden={approvalVisible}
                        importantForAccessibility={approvalVisible ? 'no-hide-descendants' : 'auto'}>
                        {recoveryButtons.map((button) => (
                            <View key={button.testID} style={styles.embeddedPrimary}>
                                <RoundButton {...button} size="large" />
                            </View>
                        ))}
                        {props.certificateVerified ? (
                            <View style={styles.embeddedNamedWay}>
                                <RoundButton testID={RESTORE_MANUAL_TEST_ID} size="large" display="secondary"
                                    title={t('connect.secretKeyInputLabel')} disabled={approvalVisible} onPress={openSecretKeyLogin} />
                            </View>
                        ) : null}
                        {/* The ways row (owner 2026-11-19): Back on a computer, the recovery key (its own step), the
                            code's pairing link, then the model's ways with "New account" last. Leaving cancels the code. */}
                        {(() => {
                            const onLeave = () => { void reversePairing.cancel(); };
                            const leading: StepWay[] = [
                                ...(rowBack ? [stepRowBackWay(() => { onLeave(); rowBack(); }, approvalVisible)] : []),
                                ...(!props.repairAccountId && !props.certificateVerified ? [{
                                    testID: RESTORE_MANUAL_TEST_ID,
                                    title: t('connect.secretKeyInputLabel'),
                                    iconName: 'key',
                                    disabled: approvalVisible,
                                    onPress: openSecretKeyLogin,
                                } satisfies StepWay] : []),
                                // Reserve the way during generation. The secret is only available while the code is ready.
                                ...(pendingCode || pairing.phase === 'ready' ? [{
                                    testID: 'restore-requester-link-details',
                                    title: t('connect.showPairingLink'),
                                    iconName: 'link',
                                    expanded: pairingLinkShown,
                                    disabled: pendingCode,
                                    onPress: () => setPairingLinkShown((shown) => !shown),
                                } satisfies StepWay] : []),
                            ];
                            if (props.renderAdditionalSignInWays) {
                                return props.renderAdditionalSignInWays(
                                    onLeave,
                                    leading,
                                    props.onOpenTerminalLink,
                                    approvalVisible,
                                    certificateButton ? targetProfile?.id : undefined,
                                    plainHttp ? targetProfile?.id : undefined,
                                );
                            }
                            const openScan = canOpenScanner ? props.onOpenScanQr : undefined;
                            const openPaste = props.onOpenPairingLinkEntry;
                            return <StepWaysRow ways={[
                                ...leading,
                                ...(openScan ? [{
                                    testID: 'restore-open-scan-qr', title: t('homesJourneys.useCamera'), iconName: 'camera',
                                    disabled: approvalVisible, onPress: () => { onLeave(); openScan(); },
                                } satisfies StepWay] : []),
                                ...(openPaste ? [{
                                    testID: 'restore-enter-pairing-link', title: t('connect.pairingLinkPlaceholder'), iconName: 'link',
                                    disabled: approvalVisible, onPress: () => { onLeave(); openPaste(); },
                                } satisfies StepWay] : []),
                            ]} />;
                        })()}
                    </View>
                ) : null}
                {!claimOwnsNavigation && !embedded ? (
                <View style={styles.footer}>
                    {reversePairing.canCancel ? (
                        <>
                            <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-requester-cancel"
                                    size="small"
                                    title={t('common.cancel')}
                                    display="inverted"
                                    onPress={reversePairing.cancel}
                                />
                            </View>
                            <View style={styles.footerButtonSpacer} />
                        </>
                    ) : null}
                    {recoveryButtons.map((button) => (
                        <React.Fragment key={button.testID}>
                            <View style={styles.footerButton}>
                                <RoundButton {...button} size="small" display="inverted" />
                            </View>
                            <View style={styles.footerButtonSpacer} />
                        </React.Fragment>
                    ))}
                    {canOpenScanner ? (
                        <>
                            <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-open-scan-qr"
                                    size="small"
                                    title={t('connect.scanQrCodeOnDevice')}
                                    display="inverted"
                                    onPress={props.onOpenScanQr}
                                />
                            </View>
                            <View style={styles.footerButtonSpacer} />
                        </>
                    ) : null}
                    {props.onOpenPairingLinkEntry ? (
                        <>
                            <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-enter-pairing-link"
                                    size="small"
                                    title={t('connect.pairingLinkPlaceholder')}
                                    display="inverted"
                                    onPress={props.onOpenPairingLinkEntry}
                                />
                            </View>
                            <View style={styles.footerButtonSpacer} />
                        </>
                    ) : null}
                    <View style={styles.footerButton}>
                        <RoundButton
                            testID={RESTORE_MANUAL_TEST_ID}
                            size="normal"
                            title={t('connect.restoreWithSecretKeyInstead')}
                            display="inverted"
                            onPress={openSecretKeyLogin}
                        />
                    </View>
                    {providerResetEnabled ? (
                        <>
                            <View style={styles.footerButtonSpacer} />
                            <View style={styles.footerButton}>
                                <RoundButton
                                    testID="restore-open-lost-access"
                                    size="small"
                                    title={t('connect.lostAccessLink')}
                                    display="inverted"
                                    onPress={props.onOpenLostAccess ?? (() => moveToRoute(() => router.push('/restore/lost-access')))}
                                />
                            </View>
                        </>
                    ) : null}
                </View>
                ) : null}
            </View>
        </View>
    );

    if (embedded) {
        return content;
    }

    return (
        <ScrollView style={scrollViewStyle} contentContainerStyle={{ flexGrow: 1 }}>
            {content}
        </ScrollView>
    );
});
